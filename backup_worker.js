// ZonTijd cloud backup: an optional, end-to-end encrypted copy of the browser vault (/apparaten/) and the
// house passport (/huispaspoort/), so a cleared browser or a dead laptop doesn't lose them, and phone and
// laptop stay in step. Runs on Cloudflare's free Workers plan with a D1 database created in the EU
// jurisdiction (data stored and processed in the EU only).
//
// What the server knows, and what it doesn't:
//   - Login is a 6-digit code sent by email (no password). The email address itself is NOT stored:
//     accounts are keyed by an HMAC of the address with a secret pepper, so a leaked database can't be
//     matched to a list of addresses. The address is only used for the moment it takes to send the code.
//   - Everything stored is encrypted in the browser first (AES-GCM, 256 bit) with a key derived from the
//     user's recovery code. The recovery code never reaches this Worker, so ZonTijd can't read the vault,
//     and a lost recovery code means the cloud copy can't be opened (the browser copy still can).
//   - Stored per account: the encrypted objects, their sizes and dates, hashed login tokens. Nothing else.
//   - "Delete everything in the cloud" removes the account and all of its objects at once. Accounts
//     nobody has opened for 3 years are deleted by the daily clean-up.
//
// Free, Plus and Plus Live (the device vault part):
//   - Free: as many devices as you like in the browser; the cloud copy keeps up to FREE_DEVICES of them.
//     The vault is encrypted, so the server can't count devices itself: the browser tells it how many
//     the vault holds (X-Devices on the "m-vault" object) and the Worker refuses a bigger vault. It is a
//     fair-use limit, not a lock; the real hard limit is the space (QUOTA_MB).
//   - Nobody loses what they have: an account that already had a vault in the cloud before the limit
//     keeps room for the devices it had then ("allow").
//   - Plus / Plus Live (checked with the Plus Worker, PLUS_API): no device limit, PLUS_QUOTA_MB of space,
//     and warranty/service reminders by email. The browser hands over its Plus personal link once; the
//     Worker asks the Plus Worker /api/me, keeps only the plan and its end date, never the link.
//   - Email reminders (Plus): the person switches them on, which stores their login address and a short
//     list of dates with device names (NOT encrypted: needed to send the mail). Daily cron sends what is
//     due (warranty 90 and 30 days before, upkeep 30 days before and on the day; switched on per device: "has the
//     shop replied?" on its date, "ask your street" 60 days before a service, "a good age"
//     180 days before replacing is due on average), one email a day at most.
//     Off, unsubscribe or Plus ended = the address and list are deleted.
//
// Bindings (set by backup_setup.py): DB (D1), PEPPER (secret), RESEND_KEY (secret), MAIL_FROM;
// optional SITE, ORIGINS, CONTACT, QUOTA_MB (per account, default 50), MAX_MB (per object, default 15),
// MAIL_DAY (mails a day for everyone together, default 90: Resend's free plan sends 100 a day),
// FREE_DEVICES (default below), PLUS_API (the Plus Worker; none = nobody can link Plus yet),
// SELF (this Worker's own address, for the stop link in reminder mails), PLUS_QUOTA_MB (default 500), DB_MB (all accounts together, default 450: D1's free plan stops at 500 MB).
// Nothing set = "not open yet" (503) on every route but /config.

const BASE = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const CODE_MINUTES = 15;
const CODE_TRIES = 5;
const CODES_PER_DAY = 6;            // per address
const CODE_GAP = 45;                // seconds between two codes to one address
const MAX_SESSIONS = 10;            // devices logged in at once, per account
const SESSION_DAYS = 400;           // a login nobody used this long stops working
const ACCOUNT_YEARS = 3;            // an account nobody opened this long is deleted
const PART = 1900000;
export const FREE_DEVICES = 3;      // the one place to change it: devices a free account keeps in the cloud
const PLUS_GRACE = 3 * 86400;       // Plus counts this long after its paid period, for a late renewal
const REMIND_MAX = 300;             // dates on one reminder list
const WARN = [90, 30];              // warranty mails, days before (same as the phone vault)
const TASK_WARN = 30;               // upkeep mail this many days before, and one on the day               // D1 keeps a value up to 2 MB; bigger objects are split in parts
const NAME = /^(m-[a-z]{2,20}|f-[0-9a-f]{16,40})$/;
const EMAIL = /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]{2,}$/;

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text) => hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
const now = () => Math.floor(Date.now() / 1000);
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export const normEmail = (e) => String(e || "").trim().toLowerCase();
export const validEmail = (e) => e.length <= 200 && EMAIL.test(e);
export const validName = (n) => NAME.test(n);

// ------------------------------------------------------------------ responses and CORS

function origins(env) {
  return (env.ORIGINS || "https://zontijd.nl,https://www.zontijd.nl,https://sunil-babu.github.io").split(",").map((s) => s.trim());
}
function cors(req, env) {
  const o = req.headers.get("Origin");
  if (!o || !origins(env).includes(o)) return {};
  return { "Access-Control-Allow-Origin": o, "Vary": "Origin",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-If-Ver, X-Devices",
    "Access-Control-Expose-Headers": "X-Ver", "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Max-Age": "86400" };
}
function json(req, env, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE, ...cors(req, env), "Content-Type": "application/json" } });
}
const fail = (req, env, code, status, extra = {}) => json(req, env, { error: code, ...extra }, status);

const ready = (env) => !!(env.DB && env.PEPPER && env.RESEND_KEY && env.MAIL_FROM);
const mb = (x, d) => { const n = Number(x); return isFinite(n) && n > 0 ? n : d; };
const quota = (env) => Math.round(mb(env.QUOTA_MB, 50) * 1048576);
const maxObj = (env) => Math.round(mb(env.MAX_MB, 15) * 1048576);
const site = (env) => (env.SITE || "https://zontijd.nl").replace(/\/$/, "");
const contact = (env) => env.CONTACT || "hallo@zontijd.nl";
const freeDevices = (env) => Math.round(mb(env.FREE_DEVICES, FREE_DEVICES));
const plusQuota = (env) => Math.round(mb(env.PLUS_QUOTA_MB, 500) * 1048576);
const dbCap = (env) => Math.round(mb(env.DB_MB, 450) * 1048576);
const plusApi = (env) => String(env.PLUS_API || "").replace(/\/$/, "");

// ------------------------------------------------------------------ the database (schema made by setup)

export const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS codes (eh TEXT PRIMARY KEY, ch TEXT, exp INTEGER, tries INTEGER, last INTEGER, day TEXT, n INTEGER)",
  "CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER)",
  "CREATE TABLE IF NOT EXISTS users (uid TEXT PRIMARY KEY, created INTEGER, seen INTEGER, bytes INTEGER DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS sessions (th TEXT PRIMARY KEY, uid TEXT, created INTEGER, seen INTEGER)",
  "CREATE INDEX IF NOT EXISTS sessions_uid ON sessions (uid)",
  "CREATE TABLE IF NOT EXISTS objects (uid TEXT, name TEXT, ver INTEGER, size INTEGER, parts INTEGER, updated INTEGER, PRIMARY KEY (uid, name))",
  "CREATE TABLE IF NOT EXISTS parts (uid TEXT, name TEXT, i INTEGER, data TEXT, PRIMARY KEY (uid, name, i))",
  "CREATE TABLE IF NOT EXISTS plans (uid TEXT PRIMARY KEY, devices INTEGER, allow INTEGER DEFAULT 0, plan TEXT, plus_until INTEGER DEFAULT 0, checked INTEGER DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS reminders (uid TEXT PRIMARY KEY, email TEXT, lang TEXT, items TEXT, sent TEXT, updated INTEGER, mailed TEXT)",
];

const one = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results || [];
const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();
const st = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);

// ------------------------------------------------------------------ email

async function mailCode(env, to, code, lang) {
  const nl = lang !== "en";
  const subject = nl ? `ZonTijd inlogcode: ${code}` : `ZonTijd login code: ${code}`;
  const text = nl
    ? `Je inlogcode voor de ZonTijd cloud-backup is:\n\n    ${code}\n\nHij werkt ${CODE_MINUTES} minuten. Niet zelf aangevraagd? Dan kun je deze mail negeren.\n\n` +
      `ZonTijd bewaart je e-mailadres niet en kan je kluis niet lezen: die is versleuteld met jouw herstelcode.\n${site(env)}/apparaten/`
    : `Your login code for the ZonTijd cloud backup is:\n\n    ${code}\n\nIt works for ${CODE_MINUTES} minutes. Didn't ask for it? Then ignore this email.\n\n` +
      `ZonTijd doesn't keep your email address and can't read your vault: it is encrypted with your recovery code.\n${site(env)}/apparaten/`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, reply_to: contact(env) }),
  });
  if (!r.ok) console.log("resend", r.status, (await r.text().catch(() => "")).slice(0, 200));
  return r.ok;
}

// ------------------------------------------------------------------ login with an emailed code

async function sendCode(req, env) {
  const body = await req.json().catch(() => ({}));
  const email = normEmail(body.email);
  const lang = body.lang === "en" ? "en" : "nl";
  if (!validEmail(email)) return fail(req, env, "bad_email", 400);
  const eh = await hmac(env.PEPPER, "email:" + email);
  const t = now(), day = new Date(t * 1000).toISOString().slice(0, 10);
  const row = await one(env, "SELECT * FROM codes WHERE eh = ?", eh);
  const sentToday = row && row.day === day ? row.n : 0;
  if (row && t - row.last < CODE_GAP) return fail(req, env, "wait", 429, { wait: CODE_GAP - (t - row.last) });
  if (sentToday >= CODES_PER_DAY) return fail(req, env, "too_many", 429);
  const k = "mail:" + day;
  const count = await one(env, "SELECT n FROM counters WHERE k = ?", k);
  if (count && count.n >= mb(env.MAIL_DAY, 90)) return fail(req, env, "busy", 503);
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  const ch = await hmac(env.PEPPER, `code:${eh}:${code}`);
  await env.DB.batch([
    st(env, "INSERT OR REPLACE INTO codes (eh, ch, exp, tries, last, day, n) VALUES (?, ?, ?, 0, ?, ?, ?)",
      eh, ch, t + CODE_MINUTES * 60, t, day, sentToday + 1),
    st(env, "INSERT INTO counters (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1", k),
  ]);
  if (!(await mailCode(env, email, code, lang))) return fail(req, env, "mail_failed", 502);
  return json(req, env, { ok: true, minutes: CODE_MINUTES });
}

async function login(req, env) {
  const body = await req.json().catch(() => ({}));
  const email = normEmail(body.email);
  const code = String(body.code || "").replace(/\D/g, "");
  if (!validEmail(email) || code.length !== 6) return fail(req, env, "bad_code", 400);
  const eh = await hmac(env.PEPPER, "email:" + email);
  const row = await one(env, "SELECT * FROM codes WHERE eh = ?", eh);
  const t = now();
  if (!row || !row.ch || row.exp < t || row.tries >= CODE_TRIES) return fail(req, env, "code_expired", 401);
  if (!same(row.ch, await hmac(env.PEPPER, `code:${eh}:${code}`))) {
    await run(env, "UPDATE codes SET tries = tries + 1 WHERE eh = ?", eh);
    return fail(req, env, "bad_code", 401, { left: Math.max(0, CODE_TRIES - row.tries - 1) });
  }
  const uid = (await hmac(env.PEPPER, "uid:" + email)).slice(0, 40);
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const th = await sha256(token);
  await env.DB.batch([
    st(env, "UPDATE codes SET ch = NULL, exp = 0 WHERE eh = ?", eh),
    st(env, "INSERT INTO users (uid, created, seen, bytes) VALUES (?, ?, ?, 0) ON CONFLICT (uid) DO UPDATE SET seen = excluded.seen", uid, t, t),
    st(env, "INSERT INTO sessions (th, uid, created, seen) VALUES (?, ?, ?, ?)", th, uid, t, t),
  ]);
  // Only the newest logins stay valid.
  const old = await all(env, "SELECT th FROM sessions WHERE uid = ? ORDER BY seen DESC LIMIT -1 OFFSET ?", uid, MAX_SESSIONS);
  if (old.length) await env.DB.batch(old.map((s) => st(env, "DELETE FROM sessions WHERE th = ?", s.th)));
  return json(req, env, { token, ...(await usage(env, uid)) });
}

// ------------------------------------------------------------------ the account

function bearer(req) {
  const h = req.headers.get("Authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}
async function who(env, req) {
  const token = bearer(req);
  if (token.length < 20 || token.length > 100) return null;
  const th = await sha256(token);
  const s = await one(env, "SELECT uid, seen FROM sessions WHERE th = ?", th);
  if (!s) return null;
  const t = now();
  if (t - s.seen > SESSION_DAYS * 86400) { await run(env, "DELETE FROM sessions WHERE th = ?", th); return null; }
  if (t - s.seen > 86400) {
    await env.DB.batch([st(env, "UPDATE sessions SET seen = ? WHERE th = ?", t, th), st(env, "UPDATE users SET seen = ? WHERE uid = ?", t, s.uid)]);
  }
  return { uid: s.uid, th };
}
// The account's plan: Plus while plus_until is ahead; "allow" = devices kept from before the limit.
async function planOf(env, uid, t = now()) {
  const p = await one(env, "SELECT * FROM plans WHERE uid = ?", uid);
  const plus = !!(p && p.plus_until > t);
  return { plus, plan: plus ? p.plan || "plus" : "free", plus_until: plus ? p.plus_until : 0,
    devices: (p && p.devices) || 0, allow: Math.max(freeDevices(env), (p && p.allow) || 0), row: p };
}
const quotaFor = (env, pl) => (pl.plus ? Math.max(plusQuota(env), quota(env)) : quota(env));

async function usage(env, uid) {
  const u = await one(env, "SELECT bytes FROM users WHERE uid = ?", uid);
  const n = await one(env, "SELECT COUNT(*) AS n FROM objects WHERE uid = ?", uid);
  const pl = await planOf(env, uid);
  const r = await one(env, "SELECT uid FROM reminders WHERE uid = ?", uid);
  return { used: (u && u.bytes) || 0, quota: quotaFor(env, pl), max: maxObj(env), count: (n && n.n) || 0,
    plan: pl.plan, plus_until: pl.plus_until, devices: pl.devices, limit: pl.plus ? null : pl.allow, reminders: !!r };
}

async function list(req, env, uid) {
  const rows = await all(env, "SELECT name, ver, size, updated FROM objects WHERE uid = ? ORDER BY name", uid);
  return json(req, env, { objects: rows, ...(await usage(env, uid)) });
}

async function getObj(req, env, uid, name) {
  const o = await one(env, "SELECT ver, parts FROM objects WHERE uid = ? AND name = ?", uid, name);
  if (!o) return fail(req, env, "not_found", 404);
  const parts = await all(env, "SELECT data FROM parts WHERE uid = ? AND name = ? ORDER BY i", uid, name);
  if (parts.length !== o.parts) return fail(req, env, "broken", 500);
  return new Response(parts.map((p) => p.data).join(""), { headers: { ...BASE, ...cors(req, env),
    "Content-Type": "text/plain; charset=us-ascii", "X-Ver": String(o.ver) } });
}

// The body is the encrypted object as base64 text (the browser encrypts and encodes it). The Worker
// never decodes it: it only checks the size and the characters, so it costs next to no CPU time.
async function putObj(req, env, uid, name) {
  const want = req.headers.get("X-If-Ver");
  const len = Number(req.headers.get("Content-Length") || 0);
  if (len > maxObj(env)) return fail(req, env, "too_big", 413, { max: maxObj(env) });
  const text = await req.text();
  if (!text.length) return fail(req, env, "empty", 400);
  if (text.length > maxObj(env)) return fail(req, env, "too_big", 413, { max: maxObj(env) });
  if (!/^[A-Za-z0-9+/=_-]+$/.test(text.slice(0, 64)) || !/^[A-Za-z0-9+/=_-]+$/.test(text.slice(-64))) return fail(req, env, "bad_body", 400);
  const old = await one(env, "SELECT ver, size FROM objects WHERE uid = ? AND name = ?", uid, name);
  const ver = old ? old.ver : 0;
  if (want != null && want !== "" && Number(want) !== ver) return fail(req, env, "changed", 409, { ver });
  const pl = await planOf(env, uid);
  const extra = [];
  if (name === "m-vault") {
    // How many devices the vault holds, as the browser counts them (the Worker can't read the vault).
    const raw = req.headers.get("X-Devices");
    const n = raw != null && /^\d{1,5}$/.test(raw) ? Number(raw) : null;
    if (n != null) {
      // First vault upload since the limit came: a vault that was already here keeps room for what it had.
      const first = !pl.row || pl.row.devices == null;
      const allow = first && old ? Math.max(pl.allow, n) : pl.allow;
      if (!pl.plus && n > allow) return fail(req, env, "device_limit", 402, { limit: allow, devices: n });
      const keep = allow > freeDevices(env) ? allow : 0;
      extra.push(st(env, "INSERT INTO plans (uid, devices, allow) VALUES (?, ?, ?) ON CONFLICT (uid) DO UPDATE SET devices = excluded.devices, allow = MAX(COALESCE(plans.allow, 0), excluded.allow)", uid, n, keep));
    }
  }
  const u = await one(env, "SELECT bytes FROM users WHERE uid = ?", uid);
  const after = ((u && u.bytes) || 0) - (old ? old.size : 0) + text.length;
  const q = quotaFor(env, pl);
  if (after > q) return fail(req, env, "quota", 413, { used: (u && u.bytes) || 0, quota: q, plan: pl.plan });
  // The whole database has a ceiling too (D1 free plan): stop growing before it is hit.
  const grow = text.length - (old ? old.size : 0);
  if (grow > 0) {
    const tot = await one(env, "SELECT COALESCE(SUM(bytes), 0) AS b FROM users");
    if (((tot && tot.b) || 0) + grow > dbCap(env)) return fail(req, env, "full", 507);
  }
  const t = now(), parts = [];
  for (let i = 0; i * PART < text.length; i++) parts.push(text.slice(i * PART, (i + 1) * PART));
  // One batch = one transaction: the object is replaced completely or not at all.
  await env.DB.batch([
    st(env, "DELETE FROM parts WHERE uid = ? AND name = ?", uid, name),
    ...parts.map((p, i) => st(env, "INSERT INTO parts (uid, name, i, data) VALUES (?, ?, ?, ?)", uid, name, i, p)),
    st(env, "INSERT OR REPLACE INTO objects (uid, name, ver, size, parts, updated) VALUES (?, ?, ?, ?, ?, ?)",
      uid, name, ver + 1, text.length, parts.length, t),
    st(env, "UPDATE users SET bytes = ?, seen = ? WHERE uid = ?", after, t, uid),
    ...extra,
  ]);
  return json(req, env, { ver: ver + 1, size: text.length, used: after, quota: q }, 200);
}

async function delObj(req, env, uid, name) {
  const old = await one(env, "SELECT size FROM objects WHERE uid = ? AND name = ?", uid, name);
  if (!old) return json(req, env, { ok: true });
  await env.DB.batch([
    st(env, "DELETE FROM parts WHERE uid = ? AND name = ?", uid, name),
    st(env, "DELETE FROM objects WHERE uid = ? AND name = ?", uid, name),
    st(env, "UPDATE users SET bytes = MAX(0, bytes - ?) WHERE uid = ?", old.size, uid),
  ]);
  return json(req, env, { ok: true });
}

const wipeUser = (env, uid) => env.DB.batch([
  st(env, "DELETE FROM reminders WHERE uid = ?", uid),
  st(env, "DELETE FROM plans WHERE uid = ?", uid),
  st(env, "DELETE FROM parts WHERE uid = ?", uid),
  st(env, "DELETE FROM objects WHERE uid = ?", uid),
  st(env, "DELETE FROM sessions WHERE uid = ?", uid),
  st(env, "DELETE FROM users WHERE uid = ?", uid),
]);

// ------------------------------------------------------------------ Plus (checked with the Plus Worker)

// The browser sends its Plus personal link; we ask the Plus Worker whether it is active and keep only
// the plan and until when. The link itself is not stored here.
async function linkPlus(req, env, uid) {
  if (!plusApi(env)) return fail(req, env, "plus_not_open", 503);
  const body = await req.json().catch(() => ({}));
  const token = String(body.token || "").trim();
  if (token.length < 20 || token.length > 100 || !/^[A-Za-z0-9_-]+$/.test(token)) return fail(req, env, "bad_link", 400);
  let r, me = {};
  try {
    r = await fetch(plusApi(env) + "/api/me", { headers: { Authorization: "Bearer " + token } });
    me = await r.json().catch(() => ({}));
  } catch (e) { return fail(req, env, "plus_offline", 502); }
  const t = now();
  if (!r.ok || me.status !== "active") {
    // Not (or no longer) active: Plus ends here now. Devices and files stay; the limit is back.
    await run(env, "UPDATE plans SET plus_until = 0, checked = ? WHERE uid = ?", t, uid);
    return fail(req, env, r.status === 401 ? "unknown_link" : "not_active", 402);
  }
  const end = Number(me.period_end) > t ? Number(me.period_end) : t + 31 * 86400;
  const plan = me.plan === "live" ? "live" : "plus";
  await run(env, "INSERT INTO plans (uid, plan, plus_until, checked) VALUES (?, ?, ?, ?) ON CONFLICT (uid) DO UPDATE SET plan = excluded.plan, plus_until = excluded.plus_until, checked = excluded.checked",
    uid, plan, end + PLUS_GRACE, t);
  return json(req, env, await usage(env, uid));
}

// ------------------------------------------------------------------ email reminders (Plus)

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOUSE_ID = "00000000";       // the house check belongs to no device; vault.js never gives a device this id
export function cleanItems(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const x of list.slice(0, REMIND_MAX)) {
    if (!x || typeof x !== "object") continue;
    const id = String(x.id || ""), k = String(x.k || ""), d = String(x.d || "");
    if (!/^[0-9a-f]{8}$/.test(id) || !/^[a-z_]{2,20}$/.test(k) || !DAY.test(d)) continue;
    if ((k === "homecheck") !== (id === HOUSE_ID)) continue;
    out.push({ id, k, d, n: String(x.n || "").replace(/[\r\n<>]/g, " ").slice(0, 80),
      ...(k === "warranty" && ["papers", "maker", "estimate"].includes(x.b) ? { b: x.b } : {}) });
  }
  return out;
}

async function setReminders(req, env, uid) {
  const pl = await planOf(env, uid);
  if (!pl.plus) return fail(req, env, "plus_needed", 402);
  const body = await req.json().catch(() => ({}));
  const email = normEmail(body.email);
  // Only the address this account logs in with: that proves it is the person's own.
  if (!validEmail(email) || (await hmac(env.PEPPER, "uid:" + email)).slice(0, 40) !== uid) return fail(req, env, "bad_email", 400);
  const items = cleanItems(body.items);
  if (!items) return fail(req, env, "bad_items", 400);
  const lang = body.lang === "en" ? "en" : "nl";
  await run(env, "INSERT INTO reminders (uid, email, lang, items, sent, updated) VALUES (?, ?, ?, ?, '[]', ?) ON CONFLICT (uid) DO UPDATE SET email = excluded.email, lang = excluded.lang, items = excluded.items, updated = excluded.updated",
    uid, email, lang, JSON.stringify(items), now());
  return json(req, env, { on: true, items: items.length });
}

const stopSig = (env, uid) => hmac(env.PEPPER, "stop:" + uid).then((h) => h.slice(0, 32));
const ymd = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const dayNum = (d) => Math.floor(Date.parse(d + "T00:00:00Z") / 86400000);

// Days before the date to mail, and the last day it still makes sense (a missed run is caught up until then).
// claim = "has the shop replied?", on the day; street = "ask your street again", once, 60 days before a
// service, and never in the last 30 days, because the service mail comes then. replace = "a good age", once, 180 days
// before replacing is due on average; switched on later it still comes, but not once that day is there.
// homecheck = the yearly house check, once, on the day a year after the last one.
const STEPS = { warranty: [WARN, 0], claim: [[0], -7], street: [[60], TASK_WARN + 1], replace: [[180], 1], homecheck: [[0], -7] };
const UPKEEP = [[TASK_WARN, 0], -7];
// What is due today for one list: [{item, w}] with w = days before (90/30 warranty, 30/0 upkeep).
export function dueToday(items, sent, today) {
  const done = new Set(sent || []), out = [], t = dayNum(today);
  for (const it of items) {
    const left = dayNum(it.d) - t;
    const [steps, last] = Object.hasOwn(STEPS, it.k) ? STEPS[it.k] : UPKEEP;
    // The nearest step reached (a missed day still sends, once): one mail per date, not a pile.
    const w = steps.filter((s) => left <= s).sort((a, b) => a - b)[0];
    if (w == null || left < last) continue;
    const key = `${it.id}:${it.k}:${it.d}:${w}`;
    if (!done.has(key)) out.push({ item: it, w, left, key });
  }
  return out;
}

const KIND = { warranty: ["Garantie loopt af", "Warranty ends"], service: ["Onderhoudsbeurt", "Service"], filters: ["Nieuwe filters", "New filters"],
  claim: ["Antwoord van de winkel", "Reply from the shop"], street: ["Je straat vragen", "Asking your street"],
  replace: ["Vooruitkijken", "Planning ahead"], homecheck: ["Huischeck", "House check"] };   // /config lists these, so the page only offers a mail this Worker can write
function longDate(d, en) {
  const [y, m, dd] = d.split("-").map(Number);
  const M = en ? ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
    : ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
  return `${dd} ${M[m - 1]} ${y}`;
}
export function reminderText(due, lang, site, stop) {
  const en = lang === "en";
  const lines = due.map(({ item, left }) => {
    const name = item.n || (en ? "A device" : "Een apparaat");
    const when = left <= 0 ? (en ? "today" : "vandaag") : en ? `in ${left} days (${longDate(item.d, en)})` : `over ${left} dagen (${longDate(item.d, en)})`;
    if (item.k === "warranty") {
      const sure = item.b === "papers" ? "" : item.b === "maker" ? (en ? " (maker's standard warranty)" : " (standaardgarantie van de fabrikant)") : (en ? " (an estimate: check your papers)" : " (een schatting: kijk in je papieren)");
      return en ? `- The warranty on ${name} ends ${when}${sure}. Anything not working well? Report it to the seller or maker before then.`
        : `- De garantie op ${name} loopt ${when} af${sure}. Werkt iets niet goed? Meld het vóór die tijd bij de verkoper of fabrikant.`;
    }
    if (item.k === "claim") {
      return en ? `- ${name}: has the shop replied yet? Heard nothing? This is what you can do now: ${site}/garantie/#nee`
        : `- ${name}: heeft de winkel al gereageerd? Niets gehoord? Dit kun je nu doen: ${site}/garantie/#nee`;
    }
    if (item.k === "street") {
      return en ? `- ${name}: the next service is ${when}. Ask your street to join in for a group price: ${site}/apparaten/#book-${item.id}`
        : `- ${name}: de volgende onderhoudsbeurt is ${when}. Vraag je straat mee voor een groepsprijs: ${site}/apparaten/#book-${item.id}`;
    }
    if (item.k === "replace") {
      return en ? `- ${name}: ${when} it reaches the age at which replacing is due on average. It can still last for years. This is a good time to compare calmly: ${site}/apparaten/#eerst`
        : `- ${name}: ${when} komt de leeftijd waarop vervangen gemiddeld aan de orde is. Hij kan nog jaren mee. Dit is een goed moment om rustig te vergelijken: ${site}/apparaten/#eerst`;
    }
    if (item.k === "homecheck") {
      return en ? `- Your last house check was a year ago. In about 15 minutes you go through everything again: ${site}/huischeck/`
        : `- Je vorige huischeck is een jaar geleden. In ongeveer 15 minuten loop je alles weer na: ${site}/huischeck/`;
    }
    const what = (KIND[item.k] || [item.k, item.k])[en ? 1 : 0].toLowerCase();
    return en ? `- ${name}: ${what} due ${when}. Book it with a ready-made email: ${site}/apparaten/#book-${item.id}`
      : `- ${name}: ${what} ${left <= 0 ? "vandaag" : when}. Plan het met een kant-en-klare e-mail: ${site}/apparaten/#book-${item.id}`;
  });
  const house = due.length === 1 && due[0].item.k === "homecheck";
  const subject = house ? (en ? "ZonTijd: time for your house check" : "ZonTijd: tijd voor je huischeck") : en ? (due.length === 1 ? `ZonTijd: ${(KIND[due[0].item.k] || ["", "Reminder"])[1].toLowerCase()} for ${due[0].item.n || "a device"}` : `ZonTijd: ${due.length} reminders for your devices`)
    : (due.length === 1 ? `ZonTijd: ${(KIND[due[0].item.k] || ["Herinnering"])[0].toLowerCase()} voor ${due[0].item.n || "een apparaat"}` : `ZonTijd: ${due.length} herinneringen voor je apparaten`);
  const log = due.some(({ item }) => !["replace", "homecheck"].includes(item.k));      // nothing to log for "a good age" or the house check
  const text = (en ? "Hi,\n\nA reminder from your ZonTijd device vault:\n\n" : "Hoi,\n\nEen seintje uit je ZonTijd-apparatenkluis:\n\n") + lines.join("\n") +
    (!log ? "" : en ? `\n\nDone? Log it in ${site}/apparaten/ and the next date moves along by itself.`
      : `\n\nGedaan? Zet het in ${site}/apparaten/, dan schuift de volgende datum vanzelf op.`) +
    (en ? `\n\nThese reminders come with ZonTijd Plus. Stop them: ${stop}\n`
      : `\n\nDeze herinneringen horen bij ZonTijd Plus. Stoppen: ${stop}\n`);
  return { subject, text };
}

async function sendMail(env, to, subject, text, stop) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, reply_to: contact(env),
      headers: stop ? { "List-Unsubscribe": `<${stop}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined }),
  });
  if (!r.ok) console.log("resend", r.status, (await r.text().catch(() => "")).slice(0, 200));
  return r.ok;
}

// Daily: send what is due. Plus ended = one last note, then the address and list are deleted.
export async function sendReminders(env, t = now()) {
  const today = ymd(t), k = "mail:" + today;
  const rows = await all(env, "SELECT r.uid, r.email, r.lang, r.items, r.sent, r.mailed, p.plus_until FROM reminders r LEFT JOIN plans p ON p.uid = r.uid");
  let sent = 0;
  for (const r of rows) {
    if (r.mailed === today) continue;
    const count = await one(env, "SELECT n FROM counters WHERE k = ?", k);
    if (count && count.n >= mb(env.MAIL_DAY, 90)) break;              // tomorrow is another day
    const en = r.lang === "en", home = site(env);
    const link = `${String(env.SELF || "").replace(/\/$/, "")}/stop?u=${r.uid}&s=${await stopSig(env, r.uid)}`;
    if (!(r.plus_until > t)) {
      await sendMail(env, r.email, en ? "ZonTijd: your device reminders have stopped" : "ZonTijd: je apparaat-herinneringen zijn gestopt",
        en ? `Hi,\n\nYour ZonTijd Plus has ended, so we no longer email reminders and have deleted your address and dates from our list.\nYour devices are still in ${home}/apparaten/, and the calendar file there keeps reminding you for free.\n`
          : `Hoi,\n\nJe ZonTijd Plus is afgelopen, dus we mailen geen herinneringen meer en hebben je adres en datums van onze lijst gewist.\nJe apparaten staan nog in ${home}/apparaten/, en het agendabestand daar herinnert je gratis.\n`, "");
      await run(env, "DELETE FROM reminders WHERE uid = ?", r.uid);
      continue;
    }
    let items = [], done = [];
    try { items = JSON.parse(r.items || "[]"); done = JSON.parse(r.sent || "[]"); } catch (e) { continue; }
    const due = dueToday(items, done, today);
    if (!due.length) continue;
    const m = reminderText(due, r.lang, home, link);
    if (!(await sendMail(env, r.email, m.subject, m.text, link))) continue;
    sent++;
    const keep = done.concat(due.map((d) => d.key)).slice(-600);
    await env.DB.batch([
      st(env, "UPDATE reminders SET sent = ?, mailed = ? WHERE uid = ?", JSON.stringify(keep), today, r.uid),
      st(env, "INSERT INTO counters (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1", k),
    ]);
  }
  return sent;
}

// One-click stop from the email (GET shows a button, POST stops: mail scanners only GET).
async function stopPage(req, env, url) {
  const uid = url.searchParams.get("u") || "", sig = url.searchParams.get("s") || "";
  const ok = /^[0-9a-f]{40}$/.test(uid) && same(sig, await stopSig(env, uid));
  const page = (msg) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ZonTijd</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:34em;margin:3em auto;padding:0 1em">${msg}</body>`,
    { status: ok ? 200 : 400, headers: { ...BASE, "Content-Type": "text/html; charset=utf-8" } });
  if (!ok) return page("<p>Deze link klopt niet. / This link isn't right.</p>");
  if (req.method === "POST") {
    await run(env, "DELETE FROM reminders WHERE uid = ?", uid);
    return page(`<p><b>Gestopt.</b> Je krijgt geen herinneringen meer per mail; je adres en datums zijn gewist.</p><p><b>Stopped.</b> No more reminder emails; your address and dates are deleted.</p><p><a href="${site(env)}/apparaten/">zontijd.nl/apparaten/</a></p>`);
  }
  return page(`<p>Geen herinneringen meer per mail? / No more reminder emails?</p><form method="post"><button style="font:inherit;padding:.6em 1.2em">Stop / Stoppen</button></form>`);
}

async function account(req, env, url) {
  const me = await who(env, req);
  if (!me) return fail(req, env, "logged_out", 401);
  const path = url.pathname;
  if (path === "/api/list" && req.method === "GET") return list(req, env, me.uid);
  if (path === "/api/logout" && req.method === "POST") {
    await run(env, "DELETE FROM sessions WHERE th = ?", me.th);
    return json(req, env, { ok: true });
  }
  if (path === "/api/plus" && req.method === "POST") return linkPlus(req, env, me.uid);
  if (path === "/api/reminders" && req.method === "PUT") return setReminders(req, env, me.uid);
  if (path === "/api/reminders" && req.method === "DELETE") {
    await run(env, "DELETE FROM reminders WHERE uid = ?", me.uid);
    return json(req, env, { on: false });
  }
  if (path === "/api/account" && req.method === "DELETE") {   // "Delete everything in the cloud"
    await wipeUser(env, me.uid);
    return json(req, env, { deleted: true });
  }
  const m = /^\/api\/o\/([^/]+)$/.exec(path);
  if (m) {
    const name = decodeURIComponent(m[1]);
    if (!validName(name)) return fail(req, env, "bad_name", 400);
    if (req.method === "GET") return getObj(req, env, me.uid, name);
    if (req.method === "PUT") return putObj(req, env, me.uid, name);
    if (req.method === "DELETE") return delObj(req, env, me.uid, name);
  }
  return fail(req, env, "not_found", 404);
}

// ------------------------------------------------------------------ daily clean-up (cron)

export async function cleanup(env, t = now()) {
  const day = new Date(t * 1000).toISOString().slice(0, 10);
  await env.DB.batch([
    st(env, "DELETE FROM codes WHERE exp < ? AND day < ?", t, day),
    st(env, "DELETE FROM counters WHERE k < ?", "mail:" + day),
    st(env, "DELETE FROM sessions WHERE seen < ?", t - SESSION_DAYS * 86400),
  ]);
  const gone = await all(env, "SELECT uid FROM users WHERE seen < ? LIMIT 50", t - ACCOUNT_YEARS * 365 * 86400);
  for (const u of gone) await wipeUser(env, u.uid);
  return gone.length;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: BASE });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...BASE, ...cors(req, env) } });
    if (url.pathname === "/config") return json(req, env, { open: ready(env), quota: quota(env), max: maxObj(env),
      free_devices: freeDevices(env), plus_quota: plusQuota(env), plus: !!plusApi(env), kinds: Object.keys(KIND) });
    if (!ready(env)) return fail(req, env, "not_open", 503);
    try {
      if (url.pathname === "/" || url.pathname === "/health") return json(req, env, { ok: true });
      if (url.pathname === "/api/code" && req.method === "POST") return await sendCode(req, env);
      if (url.pathname === "/api/login" && req.method === "POST") return await login(req, env);
      if (url.pathname === "/stop") return await stopPage(req, env, url);
      if (url.pathname.startsWith("/api/")) return await account(req, env, url);
      return fail(req, env, "not_found", 404);
    } catch (e) {
      console.log("error", e && e.message);
      return fail(req, env, "server", 502);
    }
  },
  async scheduled(event, env, ctx) {
    if (ready(env)) ctx.waitUntil(cleanup(env).then(() => sendReminders(env)));
  },
};
