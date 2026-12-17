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
// Bindings (set by backup_setup.py): DB (D1), PEPPER (secret), RESEND_KEY (secret), MAIL_FROM;
// optional SITE, ORIGINS, CONTACT, QUOTA_MB (per account, default 50), MAX_MB (per object, default 15),
// MAIL_DAY (codes a day for everyone together, default 90: Resend's free plan sends 100 a day).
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
const PART = 1900000;               // D1 keeps a value up to 2 MB; bigger objects are split in parts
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
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-If-Ver",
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
const contact = (env) => env.CONTACT || "zontijdrapport@gmail.com";

// ------------------------------------------------------------------ the database (schema made by setup)

export const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS codes (eh TEXT PRIMARY KEY, ch TEXT, exp INTEGER, tries INTEGER, last INTEGER, day TEXT, n INTEGER)",
  "CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER)",
  "CREATE TABLE IF NOT EXISTS users (uid TEXT PRIMARY KEY, created INTEGER, seen INTEGER, bytes INTEGER DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS sessions (th TEXT PRIMARY KEY, uid TEXT, created INTEGER, seen INTEGER)",
  "CREATE INDEX IF NOT EXISTS sessions_uid ON sessions (uid)",
  "CREATE TABLE IF NOT EXISTS objects (uid TEXT, name TEXT, ver INTEGER, size INTEGER, parts INTEGER, updated INTEGER, PRIMARY KEY (uid, name))",
  "CREATE TABLE IF NOT EXISTS parts (uid TEXT, name TEXT, i INTEGER, data TEXT, PRIMARY KEY (uid, name, i))",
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
async function usage(env, uid) {
  const u = await one(env, "SELECT bytes FROM users WHERE uid = ?", uid);
  const n = await one(env, "SELECT COUNT(*) AS n FROM objects WHERE uid = ?", uid);
  return { used: (u && u.bytes) || 0, quota: quota(env), max: maxObj(env), count: (n && n.n) || 0 };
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
  const u = await one(env, "SELECT bytes FROM users WHERE uid = ?", uid);
  const after = ((u && u.bytes) || 0) - (old ? old.size : 0) + text.length;
  if (after > quota(env)) return fail(req, env, "quota", 413, { used: (u && u.bytes) || 0, quota: quota(env) });
  const t = now(), parts = [];
  for (let i = 0; i * PART < text.length; i++) parts.push(text.slice(i * PART, (i + 1) * PART));
  // One batch = one transaction: the object is replaced completely or not at all.
  await env.DB.batch([
    st(env, "DELETE FROM parts WHERE uid = ? AND name = ?", uid, name),
    ...parts.map((p, i) => st(env, "INSERT INTO parts (uid, name, i, data) VALUES (?, ?, ?, ?)", uid, name, i, p)),
    st(env, "INSERT OR REPLACE INTO objects (uid, name, ver, size, parts, updated) VALUES (?, ?, ?, ?, ?, ?)",
      uid, name, ver + 1, text.length, parts.length, t),
    st(env, "UPDATE users SET bytes = ?, seen = ? WHERE uid = ?", after, t, uid),
  ]);
  return json(req, env, { ver: ver + 1, size: text.length, used: after, quota: quota(env) }, 200);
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
  st(env, "DELETE FROM parts WHERE uid = ?", uid),
  st(env, "DELETE FROM objects WHERE uid = ?", uid),
  st(env, "DELETE FROM sessions WHERE uid = ?", uid),
  st(env, "DELETE FROM users WHERE uid = ?", uid),
]);

async function account(req, env, url) {
  const me = await who(env, req);
  if (!me) return fail(req, env, "logged_out", 401);
  const path = url.pathname;
  if (path === "/api/list" && req.method === "GET") return list(req, env, me.uid);
  if (path === "/api/logout" && req.method === "POST") {
    await run(env, "DELETE FROM sessions WHERE th = ?", me.th);
    return json(req, env, { ok: true });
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
    if (url.pathname === "/config") return json(req, env, { open: ready(env), quota: quota(env), max: maxObj(env) });
    if (!ready(env)) return fail(req, env, "not_open", 503);
    try {
      if (url.pathname === "/" || url.pathname === "/health") return json(req, env, { ok: true });
      if (url.pathname === "/api/code" && req.method === "POST") return await sendCode(req, env);
      if (url.pathname === "/api/login" && req.method === "POST") return await login(req, env);
      if (url.pathname.startsWith("/api/")) return await account(req, env, url);
      return fail(req, env, "not_found", 404);
    } catch (e) {
      console.log("error", e && e.message);
      return fail(req, env, "server", 502);
    }
  },
  async scheduled(event, env, ctx) {
    if (ready(env)) ctx.waitUntil(cleanup(env));
  },
};
