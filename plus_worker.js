// ZonTijd Plus and Plus Live: self-service subscriptions on Cloudflare's free Workers plan.
//
// What it does, so the owner has nothing to do per customer:
//   - The payment service tells it (webhook, signature checked) when someone subscribes, changes or
//     cancels. Creem (merchant of record: it is the seller, handles VAT, receipts and refunds) is the
//     default; Stripe still works when the Worker has Stripe keys instead of a Creem key.
//   - Back from paying, the customer's browser swaps the checkout id for a personal link
//     (a random token; only its SHA-256 is stored, so a leaked database can't log anyone in).
//   - Plus: the customer's browser uploads a small YEAR SUMMARY (average day per month, gas, contract)
//     and their ntfy topic. Never raw meter data. The daily GitHub job (plus_cloud.py) reads the
//     active subscribers with JOB_TOKEN, reruns the checks and sends the alerts.
//   - Plus Live: the home device (old phone or Raspberry Pi) asks /api/me once a day whether the
//     subscription is still active. Live data never comes here.
//   - No credit card? A "year pass" (plus_once / live_once) is a one-time payment (iDEAL possible;
//     Creem allows iDEAL for one-time payments only) for 365 days that never renews. Buying another
//     one adds a year.
//   - Cancel, withdraw (14 days, full refund) and "delete my data" are buttons, all automatic.
//     When a subscription or year pass ends, everything about that customer here is deleted.
//
// Bindings (set by plus_cloud.py setup): PLUS (KV), JOB_TOKEN, and either
//   CREEM_KEY + CREEM_WEBHOOK_SECRET (+ CREEM_MODE test/live, PRODUCTS = {product id: key}), or
//   STRIPE_SECRET + STRIPE_WEBHOOK_SECRET (secrets); LINKS (the payment links, JSON) and MODE
// (test/live); optional RESEND_KEY + MAIL_FROM (email the personal link), OWNER_TOPIC (ntfy, refunds to
// do by hand), SITE, ORIGINS, PORTAL_CONFIG (Stripe only).
// Nothing set = "not open yet" (503) on every route.
//
// Email alerts (each household picks ntfy, email or both): POST /api/mail sends one alert email via
// Resend, with a one-click unsubscribe link (/u). Works as soon as PLUS + RESEND_KEY + MAIL_FROM and
// MAIL_TOKEN or JOB_TOKEN are set, even before Plus is open for sale (sh setup_mail.sh):
//   MAIL_TOKEN or JOB_TOKEN  the daily GitHub jobs (friends' daily plan, Plus alerts): any address
//   a Plus personal link      a Plus Live device: only to the address chosen on My Plus, 20 a day
// Unsubscribed addresses are kept only as SHA-256 (u:<hash>), and are never mailed again until that
// person picks email again on My Plus or clicks "mail me again".
//
// Cancelling the 2027 report (withdrawal button on /rapport/): POST /api/report/withdraw emails the request
// to the owner and a confirmation with date and time to the buyer. The refund itself is done by hand in Creem.
//
// Free daily tips (FREE = "on"): self sign-up for the daily plan by email, see "free daily tips" below.
//
// Gift years (GIFT = "on"): one year of Plus that somebody else gives, with a code on a card, see "gift years" below.
//
// Straatdeal (STREET = "on" or "test"): neighbours who share one contractor, see "Straatdeal" below.

const STRIPE = "https://api.stripe.com/v1";
const STRIPE_VERSION = "2024-06-20";          // pinned, so invoice.payment_intent keeps its shape
const WITHDRAW_DAYS = 14;
const CLAIM_HOURS = 24;                       // a checkout id can be swapped for a link this long
const MAX_SUMMARY = 24000;                    // bytes; a real summary is about 6 KB
const ACTIVE = ["active", "trialing", "past_due"];
const BASE = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text) => hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const newToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const now = () => Math.floor(Date.now() / 1000);

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ------------------------------------------------------------------ responses and CORS

function origins(env) {
  return (env.ORIGINS || "https://zontijd.nl,https://www.zontijd.nl,https://sunil-babu.github.io").split(",").map((s) => s.trim());
}
function cors(req, env) {
  const o = req.headers.get("Origin");
  if (!o || !origins(env).includes(o)) return {};
  return { "Access-Control-Allow-Origin": o, "Vary": "Origin", "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS", "Access-Control-Max-Age": "86400" };
}
function json(req, env, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE, ...cors(req, env), "Content-Type": "application/json" } });
}
const fail = (req, env, code, status) => json(req, env, { error: code }, status);

// ------------------------------------------------------------------ Stripe

export async function verifyStripe(raw, header, secret, tolerance = 300, at = now()) {
  if (!header || !secret) return false;
  const parts = {};
  for (const kv of header.split(",")) {
    const [k, v] = kv.split("=");
    (parts[k] = parts[k] || []).push(v);
  }
  const t = Number((parts.t || [])[0]);
  if (!t || Math.abs(at - t) > tolerance) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${raw}`)));
  return (parts.v1 || []).some((sig) => same(sig, want));
}

function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v && typeof v === "object") form(v, key, out);
    else if (v !== undefined && v !== null) out.append(key, String(v));
  }
  return out;
}

async function stripe(env, method, path, body) {
  const r = await fetch(STRIPE + path, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET}`, "Stripe-Version": STRIPE_VERSION,
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body: body ? form(body).toString() : undefined,
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`stripe ${r.status}: ${(out.error && out.error.message) || "error"}`);
  return out;
}

// ------------------------------------------------------------------ Creem (merchant of record)

const CREEM_API = { live: "https://api.creem.io/v1", test: "https://test-api.creem.io/v1" };
const YEAR = 365 * 86400;
const CREEM_ACTIVE = ["active", "trialing", "past_due", "scheduled_cancel"];

const usesCreem = (env) => !!env.CREEM_KEY;
const ready = (env) => !!(env.PLUS && env.JOB_TOKEN &&
  ((env.CREEM_KEY && env.CREEM_WEBHOOK_SECRET) || (env.STRIPE_SECRET && env.STRIPE_WEBHOOK_SECRET)));
const creemMode = (env) => (env.CREEM_MODE === "live" ? "live" : "test");
const payMode = (env) => usesCreem(env) ? creemMode(env) : (String(env.STRIPE_SECRET || "").includes("_live_") ? "live" : "test");
const provider = (env) => (usesCreem(env) ? "creem" : "stripe");

// Creem signs the raw body: "creem-signature: <hex HMAC-SHA256 with the webhook secret>".
export async function verifyCreem(raw, sig, secret) {
  if (!sig || !secret) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return same(sig.trim().toLowerCase(), hex(await crypto.subtle.sign("HMAC", key, enc.encode(raw))));
}

async function creem(env, method, path, body) {
  const r = await fetch(CREEM_API[creemMode(env)] + path, {
    method,
    headers: { "x-api-key": env.CREEM_KEY, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`creem ${r.status}: ${String((out && (out.message || out.error)) || "error").slice(0, 200)}`);
  return out;
}
const iso = (x) => { const t = x ? Date.parse(x) : NaN; return isNaN(t) ? null : Math.floor(t / 1000); };
const idOf = (x) => (typeof x === "string" ? x : (x && x.id) || null);

// Which ZonTijd product: PRODUCTS (set by setup) maps Creem product ids to plus_month, live_year,
// plus_once, ... The buy links also carry ?metadata[zontijd]=<key> as a second source.
export function creemPlan(env, o) {
  let map = {};
  try { map = JSON.parse(env.PRODUCTS || "{}"); } catch (e) {}
  const prod = idOf(o && o.product) || (o && o.product_id);
  const key = String(map[prod] || (o && o.metadata && o.metadata.zontijd) || "");
  const recurring = o && o.product && typeof o.product === "object" ? o.product.billing_type === "recurring" : null;
  const once = key ? key.endsWith("_once") : recurring === false;
  return {
    key, once, plan: key.startsWith("live") ? "live" : "plus",
    interval: once ? "year" : (key.endsWith("year") || /year/.test((o && o.product && o.product.billing_period) || "") ? "year" : "month"),
  };
}

async function newRec(env, customer) {
  const sid = await sidOf(customer);
  return { sid, rec: (await bySid(env, sid)) || { created: now(), customer, topic: "zontijd-plus-" + randomHex(5), ths: [] } };
}

async function upsertCreemSub(env, sub, extra = {}) {
  const customer = idOf(sub.customer);
  if (!customer) return null;
  const { sid, rec } = await newRec(env, customer);
  const { plan, interval } = creemPlan(env, sub);
  Object.assign(rec, {
    provider: "creem", once: false, subscription: sub.id,
    status: sub.status === "scheduled_cancel" ? "active" : sub.status, plan, interval,
    period_end: iso(sub.current_period_end_date) || rec.period_end || null,
    cancel_at_period_end: sub.status === "scheduled_cancel",
    transaction: sub.last_transaction_id || rec.transaction || null,
    started: rec.started || iso(sub.created_at) || now(),
  }, extra);
  await save(env, sid, rec);
  return { sid, rec };
}

// A year pass (one-time payment, iDEAL possible). `keys` (checkout and order id) make it idempotent:
// the webhook and the browser's claim both arrive for the same purchase, and it must add one year only.
async function upsertCreemOnce(env, { customer, keys, transaction, paidAt, o }, extra = {}) {
  keys = (keys || []).filter(Boolean);
  if (!customer || !keys.length) return null;
  const { sid, rec } = await newRec(env, customer);
  const { plan } = creemPlan(env, o);
  rec.passes = rec.passes || [];
  if (!keys.some((k) => rec.passes.includes(k))) {
    const from = rec.once && rec.period_end > now() ? rec.period_end : (paidAt || now());
    Object.assign(rec, { provider: "creem", once: true, subscription: null, status: "active", plan, interval: "year",
      period_end: from + YEAR, cancel_at_period_end: true, started: rec.once ? rec.started : (paidAt || now()),
      paid_at: paidAt || now(), transaction: transaction || null });
  }
  rec.passes = [...new Set([...rec.passes, ...keys])].slice(-20);
  if (transaction && !rec.transaction) rec.transaction = transaction;
  Object.assign(rec, extra);
  await save(env, sid, rec);
  return { sid, rec };
}

// Creem only refunds whole payments (POST /refunds with the transaction id).
async function creemRefund(env, transaction) {
  if (!transaction) return false;
  await creem(env, "POST", "/refunds", { transaction_id: transaction });
  return true;
}

// Part-refunds (stopping a yearly plan that renewed itself) can't go through Creem's API, so the owner
// gets a message to do it by hand in the Creem dashboard.
async function tellOwner(env, text, title = "ZonTijd Plus: refund to do", tags = ["moneybag"]) {
  if (!env.OWNER_TOPIC) return false;
  const r = await fetch("https://ntfy.sh/", { method: "POST",
    body: JSON.stringify({ topic: env.OWNER_TOPIC, title, message: text, tags }) });
  return r.ok;
}

// Plus or Plus Live, from the price's lookup key (set by plus_cloud.py setup: plus_month, live_year, ...).
export function planOf(sub) {
  const item = sub && sub.items && sub.items.data && sub.items.data[0];
  const price = item && item.price;
  const key = (price && (price.lookup_key || (price.metadata && price.metadata.zontijd))) || "";
  return {
    plan: key.startsWith("live") ? "live" : "plus",
    interval: (price && price.recurring && price.recurring.interval) || (key.endsWith("year") ? "year" : "month"),
  };
}

// ------------------------------------------------------------------ storage
// s:<sid> subscriber record, t:<sha256(token)> → sid, cs:<checkout id> → sid, e:<sha256(email)> → sid
// (only when emailing links is on). The job only ever sees sid, never a token.

const get = async (env, key) => { const v = await env.PLUS.get(key); return v ? JSON.parse(v) : null; };
const put = (env, key, val) => env.PLUS.put(key, JSON.stringify(val));

async function bySid(env, sid) { return sid ? get(env, "s:" + sid) : null; }
async function byToken(env, token) {
  if (!token || token.length < 20 || token.length > 100) return null;
  const sid = await env.PLUS.get("t:" + await sha256(token));
  const rec = await bySid(env, sid);
  return rec ? { sid, rec } : null;
}
async function save(env, sid, rec) { rec.updated = now(); await put(env, "s:" + sid, rec); }
// A year pass whose year is over (subscriptions end through the payment service's own events).
const passOver = (rec) => !!(rec && rec.once && rec.period_end && rec.period_end < now());

async function forget(env, sid, rec) {
  const keys = ["s:" + sid, ...(rec.ths || []).map((h) => "t:" + h)];
  if (rec.session) keys.push("cs:" + rec.session);
  // The email lookup may point to a newer record by now (a year bought while a gift year ran): leave that one alone.
  if (rec.eh && (await env.PLUS.get("e:" + rec.eh)) === sid) keys.push("e:" + rec.eh);
  for (const c of rec.claims || []) keys.push("cs:" + c);
  await Promise.all(keys.map((k) => env.PLUS.delete(k)));
}

// One customer = one record, at an address derived from the Stripe customer id, so two Stripe events
// arriving at the same moment can't create two records.
const sidOf = async (customer) => (await sha256("sid:" + customer)).slice(0, 32);

async function upsertFromSubscription(env, sub, extra = {}) {
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer && sub.customer.id;
  if (!customer) return null;
  const sid = await sidOf(customer);
  const rec = (await bySid(env, sid)) || { created: now(), customer, topic: "zontijd-plus-" + randomHex(5), ths: [] };
  const { plan, interval } = planOf(sub);
  Object.assign(rec, {
    subscription: sub.id, status: sub.status, plan, interval,
    period_end: sub.current_period_end || rec.period_end || null,
    cancel_at_period_end: !!sub.cancel_at_period_end,
    started: rec.started || sub.start_date || now(),
  }, extra);
  await save(env, sid, rec);
  return { sid, rec };
}

// ------------------------------------------------------------------ email (optional, Resend free plan)

// kind: "" = bought, "gift" = a gift year, "code" = has Plus already and tried a gift code without the link.
async function mailLink(env, to, token, lang, kind = "") {
  if (!env.RESEND_KEY || !env.MAIL_FROM || !to) return false;
  const link = `${site(env)}/plus/mijn/#${token}`;
  const nl = lang !== "en";
  const subject = nl ? "Je persoonlijke ZonTijd Plus-link" : "Your personal ZonTijd Plus link";
  const text = kind ? giftMailText(env, link, nl, kind) : nl
    ? `Welkom bij ZonTijd Plus!\n\nJe persoonlijke link (bewaar hem goed, hij werkt als wachtwoord):\n${link}\n\n` +
      `Daar zet je je seintjes aan, stop je je abonnement of wis je je gegevens.\nVragen? Antwoord op deze mail of mail ${contact(env)}.`
    : `Welcome to ZonTijd Plus!\n\nYour personal link (keep it safe, it works like a password):\n${link}\n\n` +
      `There you switch on your alerts, stop your subscription or delete your data.\nQuestions? Reply to this email or write to ${contact(env)}.`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, reply_to: contact(env) }),
  });
  return r.ok;
}
function giftMailText(env, link, nl, kind) {
  const ask = nl ? `Vragen? Antwoord op deze mail of mail ${contact(env)}.` : `Questions? Reply to this email or write to ${contact(env)}.`;
  if (kind === "code") {
    return nl
      ? `Iemand vulde op zontijd.nl een cadeaucode in met dit e-mailadres. Je hebt al Plus, dus de code is nog niet gebruikt.\n\n` +
        `Zo voeg je hem toe: open je persoonlijke link hieronder, tik op Mijn Plus op "Cadeaucode?" en vul de code daar in.\n${link}\n\n` +
        `Bewaar de link goed, hij werkt als wachtwoord. Was jij dit niet? Dan hoef je niets te doen.\n${ask}`
      : `Someone entered a gift code on zontijd.nl with this email address. You already have Plus, so the code has not been used yet.\n\n` +
        `To add it: open your personal link below, tap "Gift code?" on My Plus and enter the code there.\n${link}\n\n` +
        `Keep the link safe, it works like a password. Wasn't this you? Then there's nothing to do.\n${ask}`;
  }
  return nl
    ? `Welkom bij ZonTijd Plus!\n\nJe persoonlijke link (bewaar hem goed, hij werkt als wachtwoord):\n${link}\n\n` +
      `Daar zet je je seintjes aan en zie je tot wanneer je cadeaujaar loopt. Het stopt vanzelf; je betaalt niets.\n${ask}`
    : `Welcome to ZonTijd Plus!\n\nYour personal link (keep it safe, it works like a password):\n${link}\n\n` +
      `There you switch on your alerts and see how long your gift year runs. It ends by itself; you pay nothing.\n${ask}`;
}
const site = (env) => (env.SITE || "https://zontijd.nl").replace(/\/$/, "");
const contact = (env) => env.CONTACT || "hallo@zontijd.nl";

// A new personal link. The last few stay valid (the emailed one and the one in the browser), older
// ones stop working.
const MAX_LINKS = 4;
async function newLink(env, sid, rec) {
  const token = newToken();
  const th = await sha256(token);
  rec.ths = [...(rec.ths || []), th];
  while (rec.ths.length > MAX_LINKS) await env.PLUS.delete("t:" + rec.ths.shift());
  await env.PLUS.put("t:" + th, sid);
  await save(env, sid, rec);
  return token;
}

// ------------------------------------------------------------------ the year summary

const n = (x, lo, hi) => typeof x === "number" && isFinite(x) && x >= lo && x <= hi;
export function validSummary(s) {
  if (!s || typeof s !== "object" || s.v !== 1 || !Array.isArray(s.days)) return false;
  if (s.days.length < 1 || s.days.length > 36) return false;
  for (const d of s.days) {
    if (!d || !n(d.m, 1, 12) || !n(d.w, 0, 31) || !Array.isArray(d.imp) || !Array.isArray(d.exp)) return false;
    if (d.imp.length !== 24 || d.exp.length !== 24) return false;
    if (![...d.imp, ...d.exp].every((x) => n(x, 0, 60))) return false;
  }
  if (s.gasM3 != null && !n(s.gasM3, 0, 20000)) return false;
  if (s.house_m2 != null && !n(s.house_m2, 10, 2000)) return false;
  if (s.insulated != null && !(Array.isArray(s.insulated) && s.insulated.every((x) => ["roof", "wall", "floor", "glass"].includes(x)))) return false;
  if (s.contract != null) {                                  // from the contract check: end date + bill date
    const k = s.contract, day = (d) => typeof d === "string" && /^20\d\d-\d\d-\d\d$/.test(d);
    if (typeof k !== "object" || Array.isArray(k) || Object.keys(k).some((x) => !["kind", "end", "bill"].includes(x))) return false;
    if (k.kind != null && !["fixed", "tou", "variable", "dynamic", "unknown"].includes(k.kind)) return false;
    if ((k.end != null && !day(k.end)) || (k.bill != null && !day(k.bill))) return false;
  }
  const c = s.current;
  if (typeof c === "string") return /^[a-z0-9_]{1,40}$/.test(c);
  if (c && typeof c === "object") {
    if (!["fixed", "tou", "dynamic"].includes(c.type)) return false;
    return ["kwh", "high", "low", "lowFrom", "lowTo", "markup", "feed", "gas", "fees"].every((k) => c[k] == null || n(c[k], -5, 500))
      && Object.keys(c).every((k) => ["type", "kwh", "high", "low", "lowFrom", "lowTo", "markup", "feed", "gas", "fees"].includes(k));
  }
  return false;
}
// The Bill Guard (zontijd.nl/rekening/): only the outcome of the last check, for the monthly reminder:
// date, monthly payment, advised payment, expected end balance (> 0 = to pay) and when the bill year ends.
export function validGuard(g) {
  const day = (d) => typeof d === "string" && /^20\d\d-\d\d-\d\d$/.test(d);
  return !!g && typeof g === "object" && !Array.isArray(g) && Object.keys(g).every((k) => ["at", "to", "pay", "set", "balance"].includes(k))
    && day(g.at) && day(g.to) && n(g.pay, 0, 5000) && n(g.set, 0, 5000) && n(g.balance, -50000, 50000);
}
const validTopic = (t) => typeof t === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(t);

const isGift = (rec) => rec.provider === "gift";
function publicView(rec) {
  const paidAt = isGift(rec) ? null : rec.paid_at || rec.started || rec.created;   // a gift: nothing paid, nothing to refund
  return {
    status: ACTIVE.includes(rec.status) ? "active" : rec.status || "pending",
    plan: rec.plan || "plus", interval: rec.interval || "month",
    period_end: rec.period_end || null, cancel_at_period_end: !!rec.cancel_at_period_end,
    withdraw_until: paidAt ? paidAt + WITHDRAW_DAYS * 86400 : null,
    topic: rec.topic, alerts_on: !!(rec.summary && rec.topic), summary_at: rec.summary_at || null,
    lang: rec.lang || "nl", device_seen: rec.device_seen || null,
    once: !!rec.once, provider: rec.provider || "stripe",
    alerts: rec.alerts || "ntfy", email: rec.email || "",
    guard: rec.guard || null, paid_at: paidAt || null,
    gift: isGift(rec), gift_from: rec.gift_from || "", gift_years: (rec.gifts || []).length,
  };
}

// ------------------------------------------------------------------ email alerts (ntfy, email or both)

const ALERT_CHOICES = ["ntfy", "email", "both"];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DEVICE_MAILS_A_DAY = 20;
const mailReady = (env) => !!(env.PLUS && env.RESEND_KEY && env.MAIL_FROM && (env.MAIL_TOKEN || env.JOB_TOKEN));
const signKey = (env) => env.JOB_TOKEN || env.MAIL_TOKEN;
const cleanEmail = (e) => String(e || "").trim().toLowerCase();

async function hmacHex(key, text) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
}
export async function unsubLink(env, origin, email) {
  const e = cleanEmail(email);
  const sig = (await hmacHex(signKey(env), "unsub:" + e)).slice(0, 32);
  return `${origin}/u?e=${encodeURIComponent(b64url(enc.encode(e)))}&s=${sig}`;
}
const isUnsubbed = async (env, email) => !!(await env.PLUS.get("u:" + await sha256(cleanEmail(email))));

// Sends one alert email. Returns {sent} or {sent: false, reason}.
export async function sendAlert(env, origin, to, subject, text, lang) {
  const email = cleanEmail(to);
  if (!EMAIL_RE.test(email) || email.length > 200) return { sent: false, reason: "bad_email" };
  if (await isUnsubbed(env, email)) return { sent: false, reason: "unsubscribed" };
  const link = await unsubLink(env, origin, email);
  const foot = lang === "en"
    ? `\n\n—\nZonTijd · ${site(env)}\nNo more ZonTijd emails? One click: ${link}\nRather get them in the ntfy app? Change it where you set ZonTijd up.`
    : `\n\n—\nZonTijd · ${site(env)}\nGeen ZonTijd-mails meer? Eén klik: ${link}\nLiever in de ntfy-app? Pas het aan waar je ZonTijd instelde.`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [email], subject: String(subject || "ZonTijd").slice(0, 150),
      text: String(text || "").slice(0, 20000) + foot, reply_to: contact(env),
      headers: { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } }),
  });
  return r.ok ? { sent: true } : { sent: false, reason: "mail_service_" + r.status };
}

// ------------------------------------------------------------------ cancelling the 2027 report
// The page only calls it "done" when the owner's email went out; anything else makes it offer a normal
// email instead. The buyer's text is fixed (nothing the visitor typed), so it can't be used to send spam.

const WITHDRAWALS_A_DAY = 25;                 // each is two emails; Resend's free plan has 100 a day

async function reportWithdraw(req, env) {
  if (!mailReady(env)) return fail(req, env, "mail_off", 503);
  if (!origins(env).includes(req.headers.get("Origin"))) return fail(req, env, "forbidden", 403);
  const body = await req.json().catch(() => null);
  const line = (x, n) => String(x || "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n);
  const name = line(body && body.name, 100), email = line(body && body.email, 201).toLowerCase();
  if (!name || email.length > 200 || !/^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(email)) return fail(req, env, "bad_request", 400);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || "") ? body.date : "";
  const order = /^(ch|ord)_\w{6,80}$/.test(body.order || "") ? body.order : "";
  const nl = body.lang !== "en";
  const once = "rw:" + await sha256(email), today = "rwd:" + new Date().toISOString().slice(0, 10);
  const earlier = await env.PLUS.get(once);
  if (earlier) return json(req, env, JSON.parse(earlier));          // pressed twice: same answer, no new emails
  const n = Number(await env.PLUS.get(today)) || 0;
  if (n >= WITHDRAWALS_A_DAY) return fail(req, env, "too_many", 429);
  await env.PLUS.put(today, String(n + 1), { expirationTtl: 2 * 86400 });

  const at = new Date();
  const when = at.toLocaleString(nl ? "nl-NL" : "en-GB", { timeZone: "Europe/Amsterdam", dateStyle: "long", timeStyle: "short" });
  const send = async (to, subject, text, replyTo) => {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, reply_to: replyTo }),
      });
      return r.ok;
    } catch (e) { return false; }
  };
  const told = await send(contact(env), "ZonTijd 2027 report: cancellation, refund to do",
    `A buyer cancelled the 2027 report on zontijd.nl.\n\nName: ${name}\nEmail paid with: ${email}\nBought on: ${date || "not given"}\n` +
    `Creem number: ${order || "not known (search on the email address)"}\nReceived: ${at.toISOString()}\n\n` +
    "They state they have not opened the report. Check the purchase in Creem (Transactions), and refund it within 14 days of this message.", email);
  if (!told) return fail(req, env, "server", 502);
  const confirmed = await send(email,
    nl ? "Bevestiging: je annulering van het ZonTijd 2027-rapport" : "Confirmation: you cancelled the ZonTijd 2027 report",
    nl
      ? `We hebben je herroeping ontvangen.\n\nAankoop: ZonTijd 2027-rapport${date ? `, gekocht op ${date}` : ""}\nOntvangen op: ${when} (Nederlandse tijd)\n${order ? `Betaalnummer: ${order}\n` : ""}\n` +
        `We zoeken je aankoop op. Klopt alles, dan krijg je je geld binnen 14 dagen terug via Creem, op dezelfde manier als je betaalde.\n\nHeb jij dit niet gevraagd, of heb je een vraag? Antwoord op deze mail of mail ${contact(env)}.`
      : `We received your withdrawal.\n\nPurchase: ZonTijd 2027 report${date ? `, bought on ${date}` : ""}\nReceived on: ${when} (Dutch time)\n${order ? `Payment number: ${order}\n` : ""}\n` +
        `We will look up your purchase. If everything is right, you get your money back within 14 days through Creem, the same way you paid.\n\nDidn't ask for this, or have a question? Reply to this email or write to ${contact(env)}.`,
    contact(env));
  const answer = { ok: true, at: at.toISOString(), confirmed };
  await env.PLUS.put(once, JSON.stringify(answer), { expirationTtl: 600 });
  return json(req, env, answer);
}

async function mailRoute(req, env, url) {
  if (!mailReady(env)) return fail(req, env, "mail_off", 503);
  let body; try { body = await req.json(); } catch (e) { return fail(req, env, "bad_json", 400); }
  const tok = bearer(req), lang = body.lang === "en" ? "en" : "nl";
  if ((env.MAIL_TOKEN && same(tok, env.MAIL_TOKEN)) || (env.JOB_TOKEN && same(tok, env.JOB_TOKEN))) {
    return json(req, env, await sendAlert(env, url.origin, body.to, body.subject, body.text, lang));
  }
  const me = await byToken(env, tok);                        // a Plus Live device, with its personal link
  if (!me || !ACTIVE.includes(me.rec.status)) return fail(req, env, "forbidden", 403);
  const { sid, rec } = me;
  if (!["email", "both"].includes(rec.alerts) || !rec.email) return json(req, env, { sent: false, reason: "email_off" });
  const day = new Date().toISOString().slice(0, 10);
  rec.mails = rec.mails && rec.mails.day === day ? rec.mails : { day, n: 0 };
  if (rec.mails.n >= DEVICE_MAILS_A_DAY) return json(req, env, { sent: false, reason: "too_many_today" });
  rec.mails.n += 1;
  await save(env, sid, rec);
  return json(req, env, await sendAlert(env, url.origin, rec.email, body.subject, body.text, body.lang ? lang : rec.lang || "nl"));
}

// The unsubscribe link. GET shows a button (mail scanners open links, so GET changes nothing),
// POST does it: from that button or from the mail app's own "unsubscribe" (RFC 8058 one-click).
async function unsubRoute(req, env, url) {
  const raw = url.searchParams.get("e") || "", sig = url.searchParams.get("s") || "";
  let email = "";
  try { email = cleanEmail(new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))); } catch (e) {}
  const ok = EMAIL_RE.test(email) && signKey(env) && same(sig, (await hmacHex(signKey(env), "unsub:" + email)).slice(0, 32));
  const back = !!url.searchParams.get("on");
  let state = "ask";
  if (ok && req.method === "POST") {
    const key = "u:" + await sha256(email);
    if (back) { await env.PLUS.delete(key); state = "on"; } else { await env.PLUS.put(key, "1"); state = "off"; }
  }
  const self = `${url.pathname}?e=${encodeURIComponent(raw)}&s=${encodeURIComponent(sig)}`;
  const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const who = esc(email);
  const msg = !ok ? ["Deze afmeldlink klopt niet (meer).", "This unsubscribe link isn't valid.", ""]
    : state === "off" ? ["Klaar: je krijgt geen ZonTijd-mails meer op " + who + ".", "Done: no more ZonTijd emails to " + who + ".",
      `<form method="post" action="${self}&on=1"><button>Toch weer mailen / Mail me again</button></form>`]
    : state === "on" ? ["Je krijgt de ZonTijd-mails weer op " + who + ".", "You'll get ZonTijd emails again at " + who + ".", ""]
    : ["Geen ZonTijd-mails meer naar " + who + "?", "No more ZonTijd emails to " + who + "?",
      `<form method="post" action="${self}"><button>Afmelden / Unsubscribe</button></form>`];
  const html = `<!doctype html><html lang="nl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>ZonTijd</title><body style="font:17px/1.5 system-ui,sans-serif;max-width:32em;margin:12vh auto;padding:0 20px;color:#222">` +
    `<h1 style="font-size:22px">ZonTijd</h1><p><b>${msg[0]}</b><br>${msg[1]}</p>${msg[2]}` +
    `<p style="color:#777;font-size:14px">Seintjes in de ntfy-app lopen gewoon door. / Alerts in the ntfy app carry on.<br>` +
    `<a href="${site(env)}">zontijd.nl</a></p>` +
    `<style>button{font:inherit;padding:10px 18px;border-radius:10px;border:1px solid #2a7;background:#2a7;color:#fff;cursor:pointer}</style></body></html>`;
  return new Response(html, { status: ok ? 200 : 400, headers: { ...BASE, "Content-Type": "text/html; charset=utf-8" } });
}

// ------------------------------------------------------------------ free daily tips (self sign-up)
//
// Anyone can sign up on zontijd.nl/setup/ for the free daily plan by email: no GitHub, no code to send.
//   POST /api/free/signup   email + settings (the same keys as a friends/*.json file). Mails a link.
//   POST /api/free/confirm  opening that link (zontijd.nl/tips/#<token>) confirms the address.
//   GET/PUT/DELETE /api/free/me   see, change, pause or delete (the link works like a password).
//   POST /api/free/link     "mail me my link again" (says nothing about whether the address exists).
//   GET  /api/free/active   the daily job (MAIL_TOKEN or JOB_TOKEN): confirmed, not paused, not unsubscribed.
// Stored per person in a D1 database in Cloudflare's EU jurisdiction (binding FREEDB, made by
// setup_free.sh): email, language, settings (location rounded to 0.1°, about 10 km) and the dates.
// Links are kept only as SHA-256. KV holds just the per-IP rate counters (hashed IP, 2 hours).
// Off until the Worker has FREE = "on" and FREEDB; switched off again, every route returns 503.
const freeReady = (env) => mailReady(env) && env.FREE === "on" && !!env.FREEDB;
const FREE_PENDING_DAYS = 7;          // unconfirmed sign-ups are removed after this
const FREE_RESEND_SECONDS = 600;      // at most one link mail per address per 10 minutes
const FREE_IP_PER_HOUR = 6;           // sign-ups and link requests per IP address per hour
export const FREE_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS free_users (id TEXT PRIMARY KEY, email_hash TEXT NOT NULL UNIQUE, email TEXT NOT NULL, lang TEXT NOT NULL, cfg TEXT NOT NULL, pending_cfg TEXT, status TEXT NOT NULL, created INTEGER NOT NULL, confirmed INTEGER, mailed INTEGER, updated INTEGER)",
  "CREATE TABLE IF NOT EXISTS free_links (th TEXT PRIMARY KEY, id TEXT NOT NULL, created INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS free_links_id ON free_links (id)",
];
const NUM = /^-?\d{1,6}(\.\d{1,4})?$/;
const FREE_KEYS = {
  ALERTS: /^(email|ntfy|both)$/, NTFY_TOPIC: /^zontijd-[a-z0-9]{6,24}$/, LANGUAGE: /^(nl|en)$/,
  SUPPLIER: /^[a-z0-9_-]{1,30}$/, CONTRACT: /^(dynamic|dayNight|fixed)$/, SUPPLIER_MARKUP: NUM,
  TOU_RATES: /^[0-9=,.*-]{3,80}$/, FIXED_PRICE: NUM, DYNAMIC_FROM: /^\d{4}-\d{2}-\d{2}$/,
  APPLIANCES: /^[a-z_]{1,20}(,[a-z_]{1,20}){0,11}$/, EV_KWH: NUM, EV_HOURS: NUM,
  YEAR_GAS_M3: NUM, HOUSE_M2: NUM, YEAR_IMPORT_KWH: NUM, YEAR_EXPORT_KWH: NUM,
  LAT: NUM, LON: NUM, KWP: NUM, AZIMUTH: /^-?\d{1,3}$/, TILT: /^\d{1,2}$/,
};

// Only known settings, each in its own shape; the location is rounded to 0.1° here too.
export function cleanFreeCfg(cfg) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return null;
  const out = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (!FREE_KEYS[k]) return null;
    const s = String(v).trim();
    if (!FREE_KEYS[k].test(s)) return null;
    out[k] = s;
  }
  for (const k of ["LAT", "LON"]) if (out[k] != null) out[k] = (Math.round(Number(out[k]) * 10) / 10).toFixed(1);
  if (out.LAT != null && !(Math.abs(Number(out.LAT)) <= 90 && Math.abs(Number(out.LON)) <= 180)) return null;
  if ((out.ALERTS === "ntfy" || out.ALERTS === "both") && !out.NTFY_TOPIC) return null;
  out.ALERTS = out.ALERTS || "email";
  return out;
}

const fq = (env, sql, ...args) => env.FREEDB.prepare(sql).bind(...args);
const fromRow = (r) => r && { ...r, cfg: JSON.parse(r.cfg), pending_cfg: r.pending_cfg ? JSON.parse(r.pending_cfg) : null };
const freeView = (rec) => ({ email: rec.email, lang: rec.lang, status: rec.status, cfg: rec.cfg,
  created: rec.created, confirmed: rec.confirmed || null, changes_waiting: !!rec.pending_cfg });
async function freeSave(env, rec) {
  await fq(env, "UPDATE free_users SET lang = ?, cfg = ?, pending_cfg = ?, status = ?, confirmed = ?, mailed = ?, updated = ? WHERE id = ?",
    rec.lang, JSON.stringify(rec.cfg), rec.pending_cfg ? JSON.stringify(rec.pending_cfg) : null, rec.status,
    rec.confirmed || null, rec.mailed || null, now(), rec.id).run();
}
async function freeByToken(env, token) {
  if (!token || token.length < 20) return null;
  return fromRow(await fq(env, "SELECT u.* FROM free_links l JOIN free_users u ON u.id = l.id WHERE l.th = ?", await sha256(token)).first());
}
async function freeNewLink(env, rec) {
  const token = newToken();
  await env.FREEDB.batch([
    fq(env, "INSERT INTO free_links (th, id, created) VALUES (?, ?, ?)", await sha256(token), rec.id, now()),
    // the last few links stay valid (the mailed one and the one in the browser), older ones stop
    fq(env, "DELETE FROM free_links WHERE id = ? AND th NOT IN (SELECT th FROM free_links WHERE id = ? ORDER BY created DESC, rowid DESC LIMIT ?)",
      rec.id, rec.id, MAX_LINKS),
  ]);
  return token;
}
const freeForget = (env, id) => env.FREEDB.batch([
  fq(env, "DELETE FROM free_links WHERE id = ?", id), fq(env, "DELETE FROM free_users WHERE id = ?", id)]);
async function freeMail(env, rec, token) {
  const link = `${site(env)}/tips/#${token}`, nl = rec.lang !== "en";
  const first = rec.status === "pending";
  const subject = first ? (nl ? "Bevestig je gratis ZonTijd-tips" : "Confirm your free ZonTijd tips")
    : (nl ? "Je ZonTijd-link" : "Your ZonTijd link");
  const text = nl
    ? (first ? "Fijn dat je ZonTijd wilt proberen! Klik op deze link om je e-mailadres te bevestigen:\n"
             : "Hier is je persoonlijke ZonTijd-link. Open hem om je instellingen te zien of te wijzigen:\n") +
      `${link}\n\nVia dezelfde link pauzeer je de tips of wis je je gegevens. Bewaar hem goed: hij werkt als wachtwoord.\n` +
      `Heb je dit niet aangevraagd? Dan hoef je niets te doen; zonder bevestiging gebeurt er niets.\nVragen? Antwoord op deze mail.`
    : (first ? "Great that you want to try ZonTijd! Click this link to confirm your email address:\n"
             : "Here is your personal ZonTijd link. Open it to see or change your settings:\n") +
      `${link}\n\nThe same link pauses the tips or deletes your data. Keep it safe: it works like a password.\n` +
      `Didn't ask for this? Then do nothing; without confirming, nothing happens.\nQuestions? Reply to this email.`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [rec.email], subject, text, reply_to: contact(env) }),
  });
  return r.ok;
}
async function freeTooMany(env, req) {
  const ip = req.headers.get("CF-Connecting-IP") || "none";
  const key = "fr:" + (await sha256("ip:" + ip)).slice(0, 24) + ":" + Math.floor(now() / 3600);
  const count = Number(await env.PLUS.get(key)) || 0;
  if (count >= FREE_IP_PER_HOUR) return true;
  await env.PLUS.put(key, String(count + 1), { expirationTtl: 7200 });
  return false;
}
// Mails a (new) link unless one went out in the last 10 minutes. Never says whether it did.
async function freeSendLink(env, rec) {
  if (rec.mailed && now() - rec.mailed < FREE_RESEND_SECONDS) { await freeSave(env, rec); return; }
  const token = await freeNewLink(env, rec);
  rec.mailed = now();
  await freeSave(env, rec);
  await freeMail(env, rec, token);
}

async function freeRoute(req, env, url) {
  if (!freeReady(env)) return fail(req, env, "free_off", 503);
  const path = url.pathname;
  if (path === "/api/free/active" && req.method === "GET") {
    const tok = bearer(req);
    if (!((env.MAIL_TOKEN && same(tok, env.MAIL_TOKEN)) || (env.JOB_TOKEN && same(tok, env.JOB_TOKEN)))) return fail(req, env, "forbidden", 403);
    const old = now() - FREE_PENDING_DAYS * 86400;
    await env.FREEDB.batch([
      fq(env, "DELETE FROM free_links WHERE id IN (SELECT id FROM free_users WHERE status = 'pending' AND created < ?)", old),
      fq(env, "DELETE FROM free_users WHERE status = 'pending' AND created < ?", old),
    ]);
    const after = /^[0-9a-f]{32}$/.test(url.searchParams.get("cursor") || "") ? url.searchParams.get("cursor") : "";
    const rows = (await fq(env, "SELECT id, email, lang, cfg FROM free_users WHERE status = 'active' AND id > ? ORDER BY id LIMIT 500", after).all()).results || [];
    const users = [];
    let unsubscribed = 0;
    for (const r of rows) {
      const cfg = JSON.parse(r.cfg);
      if (cfg.ALERTS === "email" && await isUnsubbed(env, r.email)) { unsubscribed += 1; continue; }
      users.push({ id: r.id, email: r.email, lang: r.lang, cfg });
    }
    const counts = {};
    if (!after) for (const c of (await fq(env, "SELECT status, COUNT(*) AS n FROM free_users GROUP BY status").all()).results || []) counts[c.status] = c.n;
    return json(req, env, { users, unsubscribed, pending: counts.pending || 0, paused: counts.paused || 0,
      cursor: rows.length === 500 ? rows[rows.length - 1].id : null });
  }
  let body = {};
  if (req.method === "POST" || req.method === "PUT") {
    const raw = await req.text();
    if (raw.length > 8000) return fail(req, env, "too_big", 413);
    try { body = raw ? JSON.parse(raw) : {}; } catch (e) { return fail(req, env, "bad_json", 400); }
    if (!body || typeof body !== "object") return fail(req, env, "bad_json", 400);
  }
  const lang = body.lang === "en" ? "en" : "nl";
  if (path === "/api/free/signup" && req.method === "POST") {
    const email = cleanEmail(body.email), cfg = cleanFreeCfg(body.cfg);
    if (!EMAIL_RE.test(email) || email.length > 200) return fail(req, env, "bad_email", 400);
    if (!cfg) return fail(req, env, "bad_settings", 400);
    if (body.consent !== true) return fail(req, env, "consent", 400);
    if (await freeTooMany(env, req)) return fail(req, env, "slow_down", 429);
    const eh = await sha256(email);
    let rec = fromRow(await fq(env, "SELECT * FROM free_users WHERE email_hash = ?", eh).first());
    if (rec) {
      rec.pending_cfg = cfg;      // someone else could type this address: applied only via the mailed link
      if (rec.status === "pending") rec.lang = lang;
    } else {
      rec = { id: randomHex(16), email, lang, cfg, status: "pending", created: now() };
      await fq(env, "INSERT INTO free_users (id, email_hash, email, lang, cfg, status, created) VALUES (?, ?, ?, ?, ?, ?, ?)",
        rec.id, eh, email, lang, JSON.stringify(cfg), "pending", rec.created).run();
    }
    await freeSendLink(env, rec);
    return json(req, env, { ok: true });
  }
  if (path === "/api/free/link" && req.method === "POST") {
    const email = cleanEmail(body.email);
    if (!EMAIL_RE.test(email)) return fail(req, env, "bad_email", 400);
    if (await freeTooMany(env, req)) return fail(req, env, "slow_down", 429);
    const rec = fromRow(await fq(env, "SELECT * FROM free_users WHERE email_hash = ?", await sha256(email)).first());
    if (rec) await freeSendLink(env, rec);
    return json(req, env, { ok: true });
  }
  const rec = await freeByToken(env, bearer(req));
  if (!rec) return fail(req, env, "unknown_link", 404);
  if (path === "/api/free/confirm" && req.method === "POST") {
    if (rec.pending_cfg) { rec.cfg = rec.pending_cfg; rec.pending_cfg = null; }
    if (rec.status === "pending") { rec.status = "active"; rec.confirmed = now(); }
    await env.PLUS.delete("u:" + await sha256(rec.email));   // confirming = they want these mails
    await freeSave(env, rec);
    return json(req, env, freeView(rec));
  }
  if (path === "/api/free/me" && req.method === "GET") return json(req, env, freeView(rec));
  if (path === "/api/free/me" && req.method === "PUT") {
    if (body.cfg != null) {
      const cfg = cleanFreeCfg(body.cfg);
      if (!cfg) return fail(req, env, "bad_settings", 400);
      rec.cfg = cfg; rec.pending_cfg = null;
    }
    if (body.lang) rec.lang = lang;
    if (typeof body.paused === "boolean" && rec.status !== "pending") rec.status = body.paused ? "paused" : "active";
    await freeSave(env, rec);
    return json(req, env, freeView(rec));
  }
  if (path === "/api/free/me" && req.method === "DELETE") {
    await freeForget(env, rec.id);
    return json(req, env, { deleted: true });
  }
  return fail(req, env, "not_found", 404);
}

// ------------------------------------------------------------------ gift years (codes on a printed card)
//
// One code = one ordinary one-time Plus year that somebody else gave. The owner makes the codes (gift.py).
//   POST /api/gift/check     {code} → open (giver, last day), used, expired, void or unknown
//   POST /api/gift/redeem    {code, email, lang, consent}, with or without a Plus token
//   POST/GET /api/job/gift   JOB_TOKEN: make a batch (count, label) / list batches, or ?batch=<id> for its codes
//   POST /api/job/gift/void  JOB_TOKEN: {batch}: its unused codes stop working
// Stored in the FREEDB database (D1, EU), in tables of their own: D1 because a code must work once, also when
// two people press the button at the same moment. Only the SHA-256 of a code is stored. The code itself follows
// from GIFT_KEY, the batch and its number, so a lost card can be reprinted; GIFT_KEY must therefore never change.
// Codes travel in request bodies only, and are never logged.
// Off (503) until FREEDB, GIFT_KEY and GIFT = "on" are set (setup_gift.sh). Works without FREE, and doesn't touch it.
const giftReady = (env) => !!(ready(env) && env.FREEDB && env.GIFT_KEY && env.GIFT === "on");
const GIFT_VALID_YEARS = 2;           // rounded up to the end of the month; a Dutch gift card may not be shorter
const GIFT_KEEP_YEARS = 1;            // codes are deleted this long after their last valid day
const GIFT_MAX_BATCH = 50;
const GIFT_LABEL = 60;                // characters of the giver's name
const GIFT_RETRY_SECONDS = 600;       // the same person can finish a redemption that failed halfway
const GIFT_WRONG_PER_HOUR = 20;       // unknown codes per IP address (real codes don't count: a batch is printed in one go)
const GIFT_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const GIFT_NO_PAYMENT = ["/api/portal", "/api/cancel", "/api/resume", "/api/withdraw"];
export const GIFT_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS gift_batches (id TEXT PRIMARY KEY, created INTEGER NOT NULL, count INTEGER NOT NULL, label TEXT NOT NULL, source TEXT NOT NULL, valid_until TEXT NOT NULL, order_id TEXT, transaction_id TEXT)",
  "CREATE TABLE IF NOT EXISTS gift_codes (code_hash TEXT PRIMARY KEY, batch TEXT NOT NULL, num INTEGER NOT NULL, status TEXT NOT NULL, redeemed_at INTEGER, sid TEXT, who TEXT)",
  "CREATE INDEX IF NOT EXISTS gift_codes_batch ON gift_codes (batch)",
  "CREATE INDEX IF NOT EXISTS gift_codes_sid ON gift_codes (sid)",
];

const dutchDay = (at = now()) => new Date(at * 1000).toLocaleDateString("sv-SE", { timeZone: "Europe/Amsterdam" });
// Last valid day (YYYY-MM-DD): the end of the month, GIFT_VALID_YEARS from now.
export function giftValidUntil(day) {
  const [y, m] = day.split("-").map(Number);
  return new Date(Date.UTC(y + GIFT_VALID_YEARS, m, 0)).toISOString().slice(0, 10);
}
// 12 characters from HMAC bytes. Bytes of 240 and up are skipped, so all 30 characters are equally likely.
export async function giftCode(key, batch, num) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const most = 256 - (256 % GIFT_ALPHABET.length);
  let out = "";
  for (let block = 0; out.length < 12; block++) {
    for (const b of new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(`gift:${batch}:${num}:${block}`)))) {
      if (b < most && out.length < 12) out += GIFT_ALPHABET[b % GIFT_ALPHABET.length];
    }
  }
  return out;
}
const giftShow = (c) => c.match(/.{4}/g).join("-");
// What someone typed → the 12 characters, or null. Lower case, spaces and missing (or fancy) dashes are fine.
export function giftNormal(text) {
  const c = String(text || "").slice(0, 60).toUpperCase().replace(/[\s\-\u2010-\u2015\u2212]+/g, "");
  return c.length === 12 && [...c].every((x) => GIFT_ALPHABET.includes(x)) ? c : null;
}
const giftHash = (code) => sha256("gift:" + code);
const giftLabel = (t) => [...String(t || "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim()].slice(0, GIFT_LABEL).join("").trim();

const giftFind = (env, hash) => fq(env, "SELECT c.*, b.label, b.valid_until FROM gift_codes c JOIN gift_batches b ON b.id = c.batch WHERE c.code_hash = ?", hash).first();
const giftState = (row) => (!row ? "unknown" : row.status !== "open" ? row.status : row.valid_until < dutchDay() ? "expired" : "open");

async function giftWrongKey(req) {
  return "gc:" + (await sha256("ip:" + (req.headers.get("CF-Connecting-IP") || "none"))).slice(0, 24) + ":" + Math.floor(now() / 3600);
}
async function giftRoute(req, env, url) {
  if (!giftReady(env)) return fail(req, env, "gift_off", 503);
  const redeem = url.pathname === "/api/gift/redeem";
  if (req.method !== "POST" || !(redeem || url.pathname === "/api/gift/check")) return fail(req, env, "not_found", 404);
  const raw = await req.text();
  let body = null;
  try { body = raw.length <= 2000 ? JSON.parse(raw) : null; } catch (e) {}
  if (!body || typeof body !== "object") return fail(req, env, "bad_json", 400);
  const wrong = await giftWrongKey(req), tries = Number(await env.PLUS.get(wrong)) || 0;
  if (tries >= GIFT_WRONG_PER_HOUR) return fail(req, env, "slow_down", 429);
  const code = giftNormal(body.code), hash = code && await giftHash(code);
  const row = hash && await giftFind(env, hash);
  if (!row) {
    await env.PLUS.put(wrong, String(tries + 1), { expirationTtl: 7200 });
    return redeem ? fail(req, env, "gift_unknown", 404) : json(req, env, { state: "unknown" });
  }
  if (redeem) return giftRedeem(req, env, body, hash, row);
  const state = giftState(row);
  return json(req, env, state === "open" ? { state, from: row.label, valid_until: row.valid_until } : { state });
}

async function giftRedeem(req, env, body, hash, row) {
  if (body.consent !== true) return fail(req, env, "consent", 400);
  const lang = body.lang === "en" ? "en" : "nl";
  // This device's Plus, if it is still running; otherwise the code starts a new record, at an address that follows
  // from the code, so a second try finds the same one.
  let me = await byToken(env, bearer(req));
  if (me && (passOver(me.rec) || !ACTIVE.includes(me.rec.status))) me = null;
  const email = cleanEmail(body.email);
  if (!me && (!EMAIL_RE.test(email) || email.length > 200)) return fail(req, env, "bad_email", 400);
  const sid = me ? me.sid : await sidOf("gift:" + hash);
  // A failed try may only be finished by the person who made it; to anyone else with this code it is used.
  const who = await hmacHex(env.GIFT_KEY, me ? "sid:" + sid : "email:" + email);
  const mine = (r) => !!r && r.status === "used" && r.who === who && r.sid === sid && now() - r.redeemed_at < GIFT_RETRY_SECONDS;
  const closed = (r) => {
    const state = giftState(r);
    return fail(req, env, "gift_" + (state === "open" ? "used" : state), state === "expired" || state === "void" ? 410 : 409);
  };
  if (giftState(row) !== "open" && !mine(row)) return closed(row);

  // Cases where the code stays open.
  const stays = (error, more = {}) => json(req, env, { error, valid_until: row.valid_until, ...more }, 409);
  if (me && me.rec.plan === "live") return stays("has_live");
  if (me && !me.rec.once) return stays("has_subscription");
  const eh = me ? null : await sha256(email);
  if (!me) {
    const other = await env.PLUS.get("e:" + eh), rec = other && other !== sid ? await bySid(env, other) : null;
    if (rec && ACTIVE.includes(rec.status) && !passOver(rec)) {
      let mailed = !!env.RESEND_KEY;
      if (mailed && !(await env.PLUS.get("rl:" + eh))) {
        mailed = await mailLink(env, email, await newLink(env, other, rec), lang, "code").catch(() => false);
        if (mailed) await env.PLUS.put("rl:" + eh, "1", { expirationTtl: 600 });
      }
      return stays("has_plus", { mailed });
    }
  }

  // 1. Claim the code: only one request can change it from open to used.
  if (!mine(row)) {
    const done = await fq(env, "UPDATE gift_codes SET status = 'used', redeemed_at = ?, sid = ?, who = ? WHERE code_hash = ? AND status = 'open' " +
      "AND EXISTS (SELECT 1 FROM gift_batches b WHERE b.id = gift_codes.batch AND b.valid_until >= ?) RETURNING code_hash", now(), sid, who, hash, dutchDay()).all();
    const changed = (done.results || []).length === 1;
    row = await giftFind(env, hash);
    if (!changed && !mine(row)) return closed(row);
  }

  // 2. The Plus record. D1 knows which codes belong to it, the record which of those it has counted: so a retry
  //    adds nothing twice, and a year that KV was slow to show is caught up instead of lost.
  let rec = await bySid(env, sid);
  if (!rec) {
    rec = { created: row.redeemed_at, customer: null, topic: "zontijd-plus-" + randomHex(5), ths: [], provider: "gift", once: true,
      subscription: null, plan: "plus", interval: "year", started: now(), transaction: null, cancel_at_period_end: true };
  }
  const codes = (await fq(env, "SELECT code_hash FROM gift_codes WHERE sid = ? AND status = 'used' AND redeemed_at >= ? ORDER BY redeemed_at", sid, rec.created).all()).results || [];
  rec.gifts = rec.gifts || [];
  for (const c of codes) {
    if (rec.gifts.includes(c.code_hash)) continue;
    rec.gifts.push(c.code_hash);
    rec.period_end = Math.max(rec.period_end || 0, now()) + YEAR;
  }
  Object.assign(rec, { status: "active", gift_from: row.label, gift_consent: now() });
  if (me) {
    await save(env, sid, rec);
    return json(req, env, { ...publicView(rec), added: true });
  }
  Object.assign(rec, { lang, eh });
  await env.PLUS.put("e:" + eh, sid);
  const token = await newLink(env, sid, rec);          // saves the record too
  const emailed = await mailLink(env, email, token, lang, "gift").catch(() => false);
  return json(req, env, { token, ...publicView(rec), emailed });
}

// The owner's side (gift.py). job() has checked JOB_TOKEN already.
async function giftJob(req, env, url) {
  if (!giftReady(env)) return fail(req, env, "gift_off", 503);
  const show = async (b) => {
    const rows = (await fq(env, "SELECT num, status FROM gift_codes WHERE batch = ? ORDER BY num", b.id).all()).results || [];
    const codes = [];
    for (const r of rows) codes.push({ num: r.num, status: r.status, code: giftShow(await giftCode(env.GIFT_KEY, b.id, r.num)) });
    return json(req, env, { id: b.id, created: b.created, label: b.label, valid_until: b.valid_until, codes });
  };
  const find = (id) => (/^[0-9a-f]{12}$/.test(id) ? fq(env, "SELECT * FROM gift_batches WHERE id = ?", id).first() : null);
  if (req.method === "GET" && url.pathname === "/api/job/gift") {
    if (url.searchParams.has("batch")) {
      const b = await find(url.searchParams.get("batch"));
      return b ? show(b) : fail(req, env, "unknown_batch", 404);
    }
    const rows = (await fq(env, "SELECT b.id, b.created, b.count, b.label, b.source, b.valid_until, " +
      "SUM(c.status = 'used') AS used, SUM(c.status = 'void') AS void FROM gift_batches b JOIN gift_codes c ON c.batch = b.id " +
      "GROUP BY b.id ORDER BY b.created DESC, b.id LIMIT 500").all()).results || [];
    return json(req, env, { batches: rows });
  }
  if (req.method !== "POST") return fail(req, env, "not_found", 404);
  const body = (await req.json().catch(() => null)) || {};
  if (url.pathname === "/api/job/gift/void") {
    const b = await find(String(body.batch || ""));
    if (!b) return fail(req, env, "unknown_batch", 404);
    const done = await fq(env, "UPDATE gift_codes SET status = 'void' WHERE batch = ? AND status = 'open' RETURNING num", b.id).all();
    return json(req, env, { voided: (done.results || []).length });
  }
  if (!Number.isInteger(body.count) || body.count < 1 || body.count > GIFT_MAX_BATCH) return fail(req, env, "bad_count", 400);
  const b = { id: randomHex(6), created: now(), label: giftLabel(body.label), valid_until: giftValidUntil(dutchDay()) };
  const list = [fq(env, "INSERT INTO gift_batches (id, created, count, label, source, valid_until) VALUES (?, ?, ?, ?, 'owner', ?)",
    b.id, b.created, body.count, b.label, b.valid_until)];
  for (let i = 1; i <= body.count; i++) {
    list.push(fq(env, "INSERT INTO gift_codes (code_hash, batch, num, status) VALUES (?, ?, ?, 'open')", await giftHash(await giftCode(env.GIFT_KEY, b.id, i)), b.id, i));
  }
  await env.FREEDB.batch(list);                         // all or nothing
  return show(b);
}

// Runs with the daily job (also when gifts are off): the retry hash goes once it has no use any more, codes and
// batches go a year after their last valid day.
async function giftCleanup(env) {
  if (!env.FREEDB || !env.GIFT_KEY) return;
  const today = dutchDay(), before = `${Number(today.slice(0, 4)) - GIFT_KEEP_YEARS}${today.slice(4)}`;
  await env.FREEDB.batch([
    fq(env, "UPDATE gift_codes SET who = NULL WHERE who IS NOT NULL AND redeemed_at < ?", now() - GIFT_RETRY_SECONDS),
    fq(env, "DELETE FROM gift_codes WHERE batch IN (SELECT id FROM gift_batches WHERE valid_until < ?)", before),
    fq(env, "DELETE FROM gift_batches WHERE valid_until < ?", before),
  ]);
}

// ------------------------------------------------------------------ Straatdeal (neighbours share one contractor)
//
// Neighbours who want the same job join a group and pay the group price. ZonTijd only brings them and the
// contractor together: the agreement and the payment are between those two.
//   GET    /api/street/deals     the offers that are open (a real contractor, his prices, his area)
//   POST   /api/street/find      {deal, postcode, group?} → how many homes in this street joined
//   POST   /api/street/join      {deal, group?, name, email, phone?, message?, postcode, nr, lang, consent}; mails a link
//   POST   /api/street/confirm   opening that link: only now the home counts
//   GET/PUT/DELETE /api/street/me   see, answer the date (yes/no), change, or stop and be deleted
//   /api/job/street...           JOB_TOKEN: the owner (straatdeal.py) and the daily run
// A deal is what a contractor offers; a group is one street that wants it; a home is one sign-up. The first neighbour
// starts a group, the others join with its code. Groups are not made per postcode: two sides of one street often have
// different postcodes. A group: open → dated (a day was proposed) → set (enough people said yes) → done, or closed.
// Counts are the number of different addresses with a confirmed email address, never sign-ups.
// Stored in FREEDB (D1, EU), in tables of their own. The personal link follows from the home's id and the signing key, so
// nothing that opens it is stored. Nothing personal is logged, and the contractor's list holds only people who said yes.
// STREET = "on", "test" (works, but the page only shows it after opening it with ?test) or anything else: 503.
const streetMode = (env) => (["on", "test"].includes(env.STREET) && env.PLUS && env.FREEDB && env.RESEND_KEY && env.MAIL_FROM && signKey(env) ? env.STREET : "off");
const STREET_PENDING_DAYS = 7;        // unconfirmed sign-ups are removed after this
const STREET_WAIT_DAYS = 60;          // a group without enough homes is closed after this
const STREET_KEEP_DAYS = 60;          // names and addresses go this long after the job, or after a group closed
const STREET_RESEND_SECONDS = 600;
const STREET_IP_PER_HOUR = 10;        // sign-ups per IP address per hour (a family, or a street party on one wifi)
const STREET_WRONG_PER_HOUR = 20;     // unknown group codes per IP address per hour
const STREET_MAILS_PER_RUN = 10;      // Cloudflare's free plan allows 50 requests and queries per call; the job calls again
export const STREET_SERVICES = { panel: ["Zonnepanelen schoonmaken", "Solar panel cleaning"], goot: ["Dakgoten schoonmaken", "Gutter cleaning"],
  raam: ["Ramen wassen", "Window cleaning"], combi: ["Zonnepanelen en dakgoten schoonmaken", "Solar panel and gutter cleaning"] };
export const STREET_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS street_deals (id TEXT PRIMARY KEY, created INTEGER NOT NULL, status TEXT NOT NULL, service TEXT NOT NULL, contractor TEXT NOT NULL, contact TEXT NOT NULL, kvk TEXT NOT NULL, checked TEXT, area TEXT NOT NULL, p1 INTEGER NOT NULL, p3 INTEGER NOT NULL, p6 INTEGER NOT NULL, what_nl TEXT NOT NULL, what_en TEXT NOT NULL, not_nl TEXT NOT NULL, not_en TEXT NOT NULL, min_homes INTEGER NOT NULL, valid_until TEXT NOT NULL, fee INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS street_groups (id TEXT PRIMARY KEY, deal TEXT NOT NULL, pc4 TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL, day TEXT, slot TEXT, price INTEGER, answer_by TEXT, ended INTEGER, homes_done INTEGER, told INTEGER)",
  "CREATE TABLE IF NOT EXISTS street_homes (id TEXT PRIMARY KEY, deal TEXT NOT NULL, grp TEXT, created INTEGER NOT NULL, status TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, message TEXT NOT NULL, postcode TEXT NOT NULL, nr TEXT NOT NULL, lang TEXT NOT NULL, confirmed INTEGER, mailed INTEGER, due TEXT)",
  "CREATE INDEX IF NOT EXISTS street_homes_grp ON street_homes (grp)",
  "CREATE INDEX IF NOT EXISTS street_homes_email ON street_homes (email)",
];
const STREET_IN = "('joined', 'asked', 'yes')";              // homes that take part
const STREET_ADDR = "COUNT(DISTINCT h.postcode || ' ' || h.nr)";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const realDay = (d) => DAY_RE.test(d || "") && !isNaN(Date.parse(d + "T12:00:00Z")) && addDays(d, 0) === d;

export function streetPostcode(t) {
  const p = String(t || "").slice(0, 20).toUpperCase().replace(/\s+/g, "");
  return /^[1-9]\d{3}[A-Z]{2}$/.test(p) ? p : null;
}
export function streetNumber(t) {
  const n = String(t || "").slice(0, 20).toUpperCase().replace(/[\s-]+/g, "");
  return /^[1-9]\d{0,4}[A-Z0-9]{0,4}$/.test(n) ? n : null;
}
export const streetTier = (n) => (n >= 6 ? "p6" : n >= 3 ? "p3" : "p1");
export const streetEuro = (cents, lang) => "€" + (lang === "en" ? "" : " ") + (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100)).replace(".", lang === "en" ? "." : ",");
const streetGroupId = (t) => { const c = String(t || "").slice(0, 20).trim().toLowerCase(); return /^[2-9a-hjkmnp-z]{6}$/.test(c) ? c : null; };
const line = (t, max) => [...String(t || "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim()].slice(0, max).join("").trim();
function streetNewId() {
  let out = "";
  while (out.length < 6) for (const b of crypto.getRandomValues(new Uint8Array(12))) if (b < 240 && out.length < 6) out += GIFT_ALPHABET[b % 30].toLowerCase();
  return out;
}
const streetDealShow = (d) => ({ id: d.id, service: d.service, contractor: d.contractor, contact: d.contact, kvk: d.kvk, checked: d.checked || null,
  area: d.area.split(","), p1: d.p1, p3: d.p3, p6: d.p6, what_nl: d.what_nl, what_en: d.what_en, not_nl: d.not_nl, not_en: d.not_en,
  min_homes: d.min_homes, valid_until: d.valid_until, paid: d.fee > 0 });      // paid: the contractor pays ZonTijd, which the page must say
const streetDeal = (env, id) => fq(env, "SELECT * FROM street_deals WHERE id = ?", String(id || "")).first();
const streetOpen = (d) => !!d && d.status === "open" && d.valid_until >= dutchDay();
const streetGroup = (env, id) => fq(env, "SELECT * FROM street_groups WHERE id = ?", id).first();
const streetCount = async (env, grp, states = STREET_IN) =>
  (await fq(env, `SELECT ${STREET_ADDR} AS n FROM street_homes h WHERE h.grp = ? AND h.status IN ${states}`, grp).first()).n;
// The open group for this offer with a home at the same postcode; the biggest one when there are more.
const streetNear = (env, deal, postcode) => fq(env, `SELECT g.id, ${STREET_ADDR} AS n FROM street_groups g JOIN street_homes h ON h.grp = g.id AND h.status IN ${STREET_IN} ` +
  "WHERE g.deal = ? AND g.status = 'open' AND EXISTS (SELECT 1 FROM street_homes x WHERE x.grp = g.id AND x.postcode = ? AND x.status IN " + STREET_IN + ") " +
  "GROUP BY g.id ORDER BY n DESC, g.created LIMIT 1", deal, postcode).first();

async function streetSign(env, id) { return (await hmacHex(signKey(env), "street:" + id)).slice(0, 40); }
async function streetLink(env, id) { return `${site(env)}/straatdeal/#${id}.${await streetSign(env, id)}`; }
async function streetByToken(env, token) {
  const m = /^([0-9a-f]{32})\.([0-9a-f]{40})$/.exec(token || "");
  return m && same(m[2], await streetSign(env, m[1])) ? fq(env, "SELECT * FROM street_homes WHERE id = ?", m[1]).first() : null;
}

const streetDate = (d, lang) => new Date(d + "T12:00:00Z").toLocaleDateString(lang === "en" ? "en-GB" : "nl-NL", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
// Every email. The first one goes to an address nobody has confirmed yet, so it holds nothing the visitor typed.
export function streetMailText(kind, d, g, link, lang) {
  const nl = lang !== "en", job = STREET_SERVICES[d.service][nl ? 0 : 1], small = job.charAt(0).toLowerCase() + job.slice(1);
  const price = g && g.price != null ? streetEuro(g.price, lang) : "", when = g && g.day ? streetDate(g.day, lang) + (g.slot ? ", " + g.slot : "") : "";
  const by = g && g.answer_by ? streetDate(g.answer_by, lang) : "", who = `${d.contractor} (${d.contact})`;
  const T = {
    confirm: nl ? ["Bevestig je aanmelding voor de Straatdeal", `Klik op deze link. Pas daarna telt je huis mee.\n${link}\n\nJe zit nergens aan vast. Heb je dit niet aangevraagd? Dan hoef je niets te doen. We wissen de aanmelding na 7 dagen.`]
      : ["Confirm that you want to join the street deal", `Click this link. Only then your home counts.\n${link}\n\nThere is no obligation. Didn't ask for this? Then do nothing. We delete the sign-up after 7 days.`],
    link: nl ? ["Je link voor de Straatdeal", `Met deze link zie je hoeveel huizen meedoen. Je kunt er ook je gegevens wijzigen of stoppen.\n${link}`]
      : ["Your link for the street deal", `This link shows how many homes have joined. You can also change your details or stop.\n${link}`],
    date: nl ? [`Er is een datum: ${small}`, `Er doen genoeg huizen mee.\n\nWat: ${job}\nWanneer: ${when}\nPrijs: ${price} per huis, met btw\nWie: ${who}\n\nKun je dan? Zeg uiterlijk ${by} ja of nee:\n${link}\n\nZonder jouw ja doe je niet mee. Pas na jouw ja krijgt de vakman je naam en adres.`]
      : [`There is a date: ${small}`, `Enough homes have joined.\n\nWhat: ${job}\nWhen: ${when}\nPrice: ${price} per home, incl. VAT\nWho: ${who}\n\nCan you make it? Say yes or no by ${by}:\n${link}\n\nWithout your yes you don't take part. Only after your yes the contractor gets your name and address.`],
    again: nl ? ["De prijs verandert. Doe je nog mee?", `Er zeiden minder huizen ja. Daarom verandert de prijs.\n\nWat: ${job}\nWanneer: ${when}\nNieuwe prijs: ${price} per huis, met btw\n\nJe eerdere ja telt niet meer. Wil je nog meedoen? Zeg het uiterlijk ${by}:\n${link}\n\nDoe je niets? Dan doe je niet mee en betaal je niets.`]
      : ["The price changes. Are you still in?", `Fewer homes said yes. That changes the price.\n\nWhat: ${job}\nWhen: ${when}\nNew price: ${price} per home, incl. VAT\n\nYour earlier yes no longer counts. Still want to join? Tell us by ${by}:\n${link}\n\nDo nothing? Then you don't take part and pay nothing.`],
    set: nl ? [`Het gaat door: ${small}`, `De afspraak staat.\n\nWat: ${job}\nWanneer: ${when}\nPrijs: ${price} per huis, met btw\nWie: ${who}\n\nJe afspraak is met de vakman. Je betaalt hem, niet ZonTijd. Hij krijgt nu je naam, adres en contactgegevens.\nKun je toch niet, of heb je een vraag? Neem dan contact op met de vakman.\n\nJe gegevens bij ons: ${link}`]
      : [`It is going ahead: ${small}`, `The appointment is set.\n\nWhat: ${job}\nWhen: ${when}\nPrice: ${price} per home, incl. VAT\nWho: ${who}\n\nYour agreement is with the contractor. You pay him, not ZonTijd. He now gets your name, address and contact details.\nCan't make it after all, or have a question? Contact the contractor.\n\nYour details with us: ${link}`],
    late: nl ? ["Je doet deze keer niet mee", `We kregen op tijd geen ja van je. Daarom doe je nu niet mee met ${small}. Je betaalt niets.`]
      : ["You are not taking part this time", `We didn't get a yes from you in time. So you are not taking part in ${small} now. You pay nothing.`],
    nodate: nl ? ["De datum gaat niet door", `Te weinig huizen zeiden ja tegen de datum. ${job} gaat dan niet door. Je betaalt niets.\n\nJe aanmelding blijft staan. Je krijgt een mail als er een nieuwe datum is.\nVraag je buren of ze ook meedoen, of stop hier:\n${link}`]
      : ["The date is off", `Too few homes said yes to the date. So ${small} doesn't go ahead then. You pay nothing.\n\nYour sign-up stays. You get an email when there is a new date.\nAsk your neighbours to join, or stop here:\n${link}`],
    few: nl ? ["De Straatdeal is gestopt", `Er deden te weinig huizen mee met ${small}. Daarom stoppen we ermee. Je betaalt niets.\n\nWe wissen je gegevens binnen 60 dagen. Eerder kan ook:\n${link}`]
      : ["The street deal has stopped", `Too few homes joined for ${small}. So we stop. You pay nothing.\n\nWe delete your details within 60 days. Sooner is possible too:\n${link}`],
    cancel: nl ? ["De afspraak gaat niet door", `${job} op ${when} gaat niet door. Je betaalt niets.\n\nWe wissen je gegevens binnen 60 dagen. Eerder kan ook:\n${link}`]
      : ["The appointment is off", `${job} on ${when} is not going ahead. You pay nothing.\n\nWe delete your details within 60 days. Sooner is possible too:\n${link}`],
    gone: nl ? ["De Straatdeal is gestopt", `Het aanbod voor ${small} is gestopt. Je betaalt niets.\n\nWe wissen je gegevens binnen 60 dagen. Eerder kan ook:\n${link}`]
      : ["The street deal has stopped", `The offer for ${small} has stopped. You pay nothing.\n\nWe delete your details within 60 days. Sooner is possible too:\n${link}`],
  }[kind];
  const stop = nl ? "Stoppen of je gegevens wissen" : "Stop or delete your details", foot = nl ? "ZonTijd brengt buren en vakman bij elkaar. Wij doen het werk niet. Vragen? Antwoord op deze mail."
    : "ZonTijd brings neighbours and contractor together. We don't do the work. Questions? Reply to this email.";
  return { subject: T[0], text: `${T[1]}\n\n—\n${foot}\n${stop}: ${link}` };
}
async function streetSend(env, h, kind, d, g) {
  const m = streetMailText(kind, d, g, await streetLink(env, h.id), h.lang);
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [h.email], subject: m.subject, text: m.text, reply_to: contact(env) }),
  }).catch(() => null);
  return !!(r && r.ok);
}
// home.due = the email a home still has to get. It is written together with the change it tells about and cleared after
// sending, so a mail that fails goes out with the next run. Returns how many are left.
async function streetFlush(env, most = STREET_MAILS_PER_RUN) {
  const rows = (await fq(env, "SELECT * FROM street_homes WHERE due IS NOT NULL ORDER BY mailed, grp, id LIMIT ?", most).all()).results || [];
  const deals = {}, groups = {}, sent = [], failed = [];
  for (const h of rows) {
    const d = deals[h.deal] = deals[h.deal] || await streetDeal(env, h.deal);
    const g = h.grp ? groups[h.grp] = groups[h.grp] || await streetGroup(env, h.grp) : null;
    (await streetSend(env, h, h.due, d, g) ? sent : failed).push(h);
  }
  // One that failed keeps its due and moves to the back of the line, so a bad address can't hold up the others.
  if (rows.length) await env.FREEDB.batch([...sent.map((h) => fq(env, "UPDATE street_homes SET due = NULL, mailed = ? WHERE id = ? AND due = ?", now(), h.id, h.due)),
    ...failed.map((h) => fq(env, "UPDATE street_homes SET mailed = ? WHERE id = ?", now(), h.id))]);
  const left = (await fq(env, "SELECT COUNT(*) AS n FROM street_homes WHERE due IS NOT NULL").first()).n;
  return { sent: sent.length, failed: failed.length, left };
}

async function streetView(env, h) {
  const d = await streetDeal(env, h.deal), g = h.grp ? await streetGroup(env, h.grp) : null;
  return { status: h.status, deal: streetDealShow(d), open: streetOpen(d), name: h.name, email: h.email, phone: h.phone, message: h.message, postcode: h.postcode, nr: h.nr,
    group: g && { id: g.id, status: g.status, homes: await streetCount(env, g.id), day: g.day, slot: g.slot, price: g.price, answer_by: g.answer_by } };
}
async function streetTooMany(env, req, kind, most, add) {
  const key = kind + ":" + (await sha256("ip:" + (req.headers.get("CF-Connecting-IP") || "none"))).slice(0, 24) + ":" + Math.floor(now() / 3600);
  const n = Number(await env.PLUS.get(key)) || 0;
  if (n >= most) return true;
  if (add) await env.PLUS.put(key, String(n + 1), { expirationTtl: 7200 });
  return false;
}

async function streetRoute(req, env, url) {
  if (streetMode(env) === "off") return fail(req, env, "street_off", 503);
  const path = url.pathname.slice("/api/street/".length), method = req.method;
  if (path === "deals" && method === "GET") {
    const rows = (await fq(env, "SELECT * FROM street_deals WHERE status = 'open' AND valid_until >= ? ORDER BY created, id", dutchDay()).all()).results || [];
    return json(req, env, { deals: rows.map(streetDealShow) });
  }
  let body = {};
  if (method === "POST" || method === "PUT") {
    const raw = await req.text();
    if (raw.length > 4000) return fail(req, env, "too_big", 413);
    try { body = raw ? JSON.parse(raw) : {}; } catch (e) { return fail(req, env, "bad_json", 400); }
    if (!body || typeof body !== "object") return fail(req, env, "bad_json", 400);
  }
  if ((path === "find" || path === "join") && method === "POST") {
    // The group code: does it exist, for which offer, and can this home join it?
    let group = null, deal = null;
    if (body.group) {
      if (await streetTooMany(env, req, "sw", STREET_WRONG_PER_HOUR)) return fail(req, env, "slow_down", 429);
      const id = streetGroupId(body.group);
      group = id && await streetGroup(env, id);
      if (!group) { await streetTooMany(env, req, "sw", STREET_WRONG_PER_HOUR, true); return fail(req, env, "unknown_group", 404); }
      deal = await streetDeal(env, group.deal);
    } else deal = await streetDeal(env, body.deal);
    if (!streetOpen(deal)) return fail(req, env, "deal_closed", 410);
    const postcode = streetPostcode(body.postcode);
    if (path === "find" && group && !body.postcode) {       // a shared link, before the visitor typed anything
      return json(req, env, { deal: streetDealShow(deal), group: group.status === "open" ? group.id : null, homes: group.status === "open" ? await streetCount(env, group.id) : 0, state: group.status });
    }
    if (!postcode) return fail(req, env, "bad_postcode", 400);
    if (!deal.area.split(",").includes(postcode.slice(0, 4))) return fail(req, env, "not_here", 409);
    // One round trip for the contractor: a group stays inside one 4-digit postcode. Its state goes back so the page can explain.
    let state = group ? (group.pc4 !== postcode.slice(0, 4) ? "far" : group.status) : "none";
    if (state !== "open") {
      const near = await streetNear(env, deal.id, postcode);
      group = near ? await streetGroup(env, near.id) : null;
      if (state === "none" && group) state = "open";
    }
    if (path === "find") return json(req, env, { deal: streetDealShow(deal), group: group ? group.id : null, homes: group ? await streetCount(env, group.id) : 0, state });

    const nr = streetNumber(body.nr), email = cleanEmail(body.email), name = line(body.name, 80), lang = body.lang === "en" ? "en" : "nl";
    if (!nr) return fail(req, env, "bad_number", 400);
    if (!name) return fail(req, env, "bad_name", 400);
    if (!EMAIL_RE.test(email) || email.length > 200) return fail(req, env, "bad_email", 400);
    const phone = line(body.phone, 30);
    if (phone && !/^[+()\d\s.-]{6,30}$/.test(phone)) return fail(req, env, "bad_phone", 400);
    if (body.consent !== true) return fail(req, env, "consent", 400);
    if (await streetTooMany(env, req, "sj", STREET_IP_PER_HOUR, true)) return fail(req, env, "slow_down", 429);
    const message = line(body.message, 300), grp = group ? group.id : null;
    // The answer is the same whether or not this address already joined; only the owner of the mailbox sees the difference.
    let h = await fq(env, `SELECT * FROM street_homes WHERE email = ? AND deal = ? AND status IN ('pending', 'joined', 'asked', 'yes') ORDER BY status = 'pending', created LIMIT 1`, email, deal.id).first();
    if (h && h.status === "pending") {
      await fq(env, "UPDATE street_homes SET grp = ?, name = ?, phone = ?, message = ?, postcode = ?, nr = ?, lang = ? WHERE id = ? AND status = 'pending'", grp, name, phone, message, postcode, nr, lang, h.id).run();
    } else if (!h) {
      h = { id: randomHex(16), email, lang, status: "pending", mailed: null };
      await fq(env, "INSERT INTO street_homes (id, deal, grp, created, status, email, name, phone, message, postcode, nr, lang) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)",
        h.id, deal.id, grp, now(), email, name, phone, message, postcode, nr, lang).run();
    }
    if (h.mailed && now() - h.mailed < STREET_RESEND_SECONDS) return json(req, env, { ok: true });
    const ok = await streetSend(env, { ...h, lang }, h.status === "pending" ? "confirm" : "link", deal, null);
    if (!ok) return fail(req, env, "mail_failed", 502);
    await fq(env, "UPDATE street_homes SET mailed = ? WHERE id = ?", now(), h.id).run();
    return json(req, env, { ok: true });
  }

  const h = await streetByToken(env, bearer(req));
  if (!h) return fail(req, env, "unknown_link", 404);
  if (path === "confirm" && method === "POST") {
    if (h.status !== "pending") return json(req, env, await streetView(env, h));
    const deal = await streetDeal(env, h.deal);
    if (!streetOpen(deal)) return fail(req, env, "deal_closed", 410);
    // The group may have got a date, or closed, since the sign-up. The update checks it once more, because the owner can
    // propose a date at this very moment; then the home goes to another group, or starts one.
    let id = null;
    for (let go = 0; go < 3 && !id; go++) {
      const own = go === 0 && h.grp ? await streetGroup(env, h.grp) : null;
      const g = own && own.status === "open" ? own : await streetNear(env, h.deal, h.postcode), to = g ? g.id : streetNewId();
      if (!g) await fq(env, "INSERT INTO street_groups (id, deal, pc4, created, status) VALUES (?, ?, ?, ?, 'open')", to, h.deal, h.postcode.slice(0, 4), now()).run();
      const done = await fq(env, "UPDATE street_homes SET status = 'joined', grp = ?, confirmed = ? WHERE id = ? AND status = 'pending' " +
        "AND EXISTS (SELECT 1 FROM street_groups WHERE id = ? AND status = 'open') RETURNING id", to, now(), h.id, to).all();
      if ((done.results || []).length) id = to;
      else if ((await fq(env, "SELECT status FROM street_homes WHERE id = ?", h.id).first() || {}).status !== "pending") break;
    }
    if (!id) {                                        // the button was pressed twice, or the sign-up was stopped meanwhile
      const again = await fq(env, "SELECT * FROM street_homes WHERE id = ?", h.id).first();
      return again && again.status !== "pending" ? json(req, env, await streetView(env, again)) : fail(req, env, "unknown_link", 404);
    }
    // The owner hears once that a group can get a date. No names: ntfy topics are not private.
    const n = await streetCount(env, id);
    if (n >= deal.min_homes) {
      const first = (await fq(env, "UPDATE street_groups SET told = 1 WHERE id = ? AND told IS NULL RETURNING id", id).all()).results || [];
      if (first.length) await tellOwner(env, `Straatdeal: group ${id} has ${n} homes (${deal.service}). Propose a date: python straatdeal.py date ${id} YYYY-MM-DD`, "ZonTijd Straatdeal", ["house"]).catch(() => {});
    }
    return json(req, env, await streetView(env, { ...h, status: "joined", grp: id }));
  }
  if (path !== "me") return fail(req, env, "not_found", 404);
  if (method === "GET") return json(req, env, await streetView(env, h));
  if (method === "DELETE") { await fq(env, "DELETE FROM street_homes WHERE id = ?", h.id).run(); return json(req, env, { deleted: true }); }
  if (method !== "PUT") return fail(req, env, "not_found", 404);
  if (body.answer !== undefined) {
    if (body.answer !== "yes" && body.answer !== "no") return fail(req, env, "bad_answer", 400);
    // Only while the question is open. price = what the visitor saw, so nobody says yes to a price that just changed.
    const done = (await fq(env, "UPDATE street_homes SET status = ? WHERE id = ? AND status IN ('asked', 'yes', 'no') AND EXISTS " +
      "(SELECT 1 FROM street_groups g WHERE g.id = street_homes.grp AND g.status = 'dated' AND g.answer_by >= ? AND g.price = ? AND g.day = ?) RETURNING id",
      body.answer, h.id, dutchDay(), Number(body.price) || 0, String(body.day || "")).all()).results || [];
    if (!done.length) return fail(req, env, "too_late", 409);
    return json(req, env, await streetView(env, { ...h, status: body.answer }));
  }
  const name = body.name === undefined ? h.name : line(body.name, 80), phone = body.phone === undefined ? h.phone : line(body.phone, 30);
  if (!name) return fail(req, env, "bad_name", 400);
  if (phone && !/^[+()\d\s.-]{6,30}$/.test(phone)) return fail(req, env, "bad_phone", 400);
  const message = body.message === undefined ? h.message : line(body.message, 300);
  await fq(env, "UPDATE street_homes SET name = ?, phone = ?, message = ? WHERE id = ?", name, phone, message, h.id).run();
  return json(req, env, await streetView(env, { ...h, name, phone, message }));
}

// Personal data that has no use any more. Also runs with the daily Plus job, so it goes on when Straatdeal is off.
async function streetCleanup(env) {
  if (!env.FREEDB) return;
  await env.FREEDB.batch([
    fq(env, "DELETE FROM street_homes WHERE status = 'pending' AND created < ?", now() - STREET_PENDING_DAYS * 86400),
    fq(env, "DELETE FROM street_homes WHERE grp IN (SELECT id FROM street_groups WHERE (status IN ('closed', 'done') AND ended < ?) OR (status = 'set' AND day < ?))",
      now() - STREET_KEEP_DAYS * 86400, addDays(dutchDay(), -STREET_KEEP_DAYS)),
  ]);
}

// The owner's side (straatdeal.py) and the daily run. job() has checked JOB_TOKEN already.
async function streetJob(req, env, url) {
  if (streetMode(env) === "off") return fail(req, env, "street_off", 503);
  const path = url.pathname.slice("/api/job/street".length).replace(/^\//, "");
  const body = req.method === "POST" ? (await req.json().catch(() => null)) || {} : {};
  const close = (where, args, kind) => [       // ends the groups that match, and tells everyone who takes part
    fq(env, `UPDATE street_homes SET status = 'closed', due = ? WHERE status IN ${STREET_IN} AND grp IN (SELECT id FROM street_groups g WHERE g.status IN ('open', 'dated') AND ${where})`, kind, ...args),
    fq(env, `UPDATE street_groups AS g SET status = 'closed', ended = ? WHERE g.status IN ('open', 'dated') AND ${where}`, now(), ...args)];

  if (req.method === "GET" && path === "") {
    const deals = (await fq(env, "SELECT * FROM street_deals ORDER BY created, id").all()).results || [];
    const groups = (await fq(env, `SELECT g.*, (SELECT ${STREET_ADDR} FROM street_homes h WHERE h.grp = g.id AND h.status IN ${STREET_IN}) AS homes, ` +
      `(SELECT ${STREET_ADDR} FROM street_homes h WHERE h.grp = g.id AND h.status = 'yes') AS yes FROM street_groups g ORDER BY g.created, g.id LIMIT 500`).all()).results || [];
    return json(req, env, { mode: streetMode(env), deals, groups });
  }
  if (req.method === "GET" && path === "export") {        // what the contractor may see: only homes that said yes, once the day is set
    const g = await streetGroup(env, String(url.searchParams.get("group") || ""));
    if (!g) return fail(req, env, "unknown_group", 404);
    if (g.status !== "set" && g.status !== "done") return fail(req, env, "not_set", 409);
    const homes = (await fq(env, "SELECT name, postcode, nr, email, phone, message FROM street_homes WHERE grp = ? AND status = 'yes' ORDER BY postcode, CAST(nr AS INTEGER), nr, created", g.id).all()).results || [];
    return json(req, env, { group: g, deal: await streetDeal(env, g.deal), homes });
  }
  if (req.method !== "POST") return fail(req, env, "not_found", 404);

  if (path === "deal") {
    const cents = (x) => Number.isInteger(x) && x > 0 && x <= 1000000, area = Array.isArray(body.area) ? [...new Set(body.area.map(String))] : [];
    const d = { service: String(body.service), contractor: line(body.contractor, 80), contact: line(body.contact, 120), kvk: line(body.kvk, 20), checked: body.checked || null,
      what_nl: line(body.what_nl, 300), what_en: line(body.what_en, 300), not_nl: line(body.not_nl, 300), not_en: line(body.not_en, 300), valid_until: String(body.valid_until || "") };
    const bad = !Object.hasOwn(STREET_SERVICES, d.service) ? "service" : !d.contractor ? "contractor" : !d.contact ? "contact" : !/^\d{8}$/.test(d.kvk) ? "kvk"
      : !area.length || area.length > 60 || !area.every((x) => /^[1-9]\d{3}$/.test(x)) ? "area"
      : ![body.p1, body.p3, body.p6].every(cents) || body.p3 > body.p1 || body.p6 > body.p3 ? "prices"
      : !d.what_nl || !d.what_en ? "what" : !d.not_nl || !d.not_en ? "not" : !Number.isInteger(body.min_homes) || body.min_homes < 1 || body.min_homes > 50 ? "min_homes"
      : !realDay(d.valid_until) || d.valid_until < dutchDay() ? "valid_until" : d.checked && (!realDay(d.checked) || d.checked > dutchDay()) ? "checked"
      : !Number.isInteger(body.fee) || body.fee < 0 || body.fee > 100000 ? "fee" : "";
    if (bad) return json(req, env, { error: "bad_deal", field: bad }, 400);
    const id = streetNewId();
    await fq(env, "INSERT INTO street_deals (id, created, status, service, contractor, contact, kvk, checked, area, p1, p3, p6, what_nl, what_en, not_nl, not_en, min_homes, valid_until, fee) VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, now(), d.service, d.contractor, d.contact, d.kvk, d.checked, area.join(","), body.p1, body.p3, body.p6, d.what_nl, d.what_en, d.not_nl, d.not_en, body.min_homes, d.valid_until, body.fee).run();
    return json(req, env, { deal: await streetDeal(env, id) });
  }
  if (path === "date") {
    const g = await streetGroup(env, String(body.group || ""));
    if (!g) return fail(req, env, "unknown_group", 404);
    const d = await streetDeal(env, g.deal), today = dutchDay(), n = await streetCount(env, g.id);
    const days = Number.isInteger(body.days) && body.days >= 1 && body.days <= 21 ? body.days : 5, by = addDays(today, days), day = String(body.day || "");
    if (g.status !== "open") return fail(req, env, "not_open", 409);
    if (n < d.min_homes) return json(req, env, { error: "too_few", homes: n, min_homes: d.min_homes }, 409);
    if (!realDay(day) || day <= by || day > d.valid_until) return json(req, env, { error: "bad_day", answer_by: by, valid_until: d.valid_until }, 400);
    const price = d[streetTier(n)];
    const done = await fq(env, "UPDATE street_groups SET status = 'dated', day = ?, slot = ?, price = ?, answer_by = ? WHERE id = ? AND status = 'open' RETURNING id", day, line(body.slot, 40), price, by, g.id).all();
    if (!(done.results || []).length) return fail(req, env, "not_open", 409);
    await fq(env, "UPDATE street_homes SET status = 'asked', due = 'date' WHERE grp = ? AND status = 'joined'", g.id).run();
    return json(req, env, { homes: n, price, answer_by: by, mail: await streetFlush(env) });
  }
  if (path === "close") {
    const id = String(body.id || ""), d = await streetDeal(env, id), g = d ? null : await streetGroup(env, id);
    if (!d && !g) return fail(req, env, "unknown_group", 404);
    if (g && g.status === "set") {                  // the contractor can't come after all
      await env.FREEDB.batch([fq(env, "UPDATE street_homes SET status = 'closed', due = 'cancel' WHERE grp = ? AND status = 'yes'", id),
        fq(env, "UPDATE street_groups SET status = 'closed', ended = ? WHERE id = ? AND status = 'set'", now(), id)]);
      return json(req, env, { closed: id, mail: await streetFlush(env) });
    }
    if (g && !["open", "dated"].includes(g.status)) return fail(req, env, "not_open", 409);
    await env.FREEDB.batch(d ? [fq(env, "UPDATE street_deals SET status = 'closed' WHERE id = ?", id), ...close("g.deal = ?", [id], "gone")] : close("g.id = ?", [id], "gone"));
    return json(req, env, { closed: id, mail: await streetFlush(env) });
  }
  if (path === "done") {
    const g = await streetGroup(env, String(body.group || ""));
    if (!g) return fail(req, env, "unknown_group", 404);
    if (g.status !== "set" || g.day > dutchDay()) return fail(req, env, "not_set", 409);
    const yes = await streetCount(env, g.id, "('yes')"), n = body.homes === undefined ? yes : body.homes, d = await streetDeal(env, g.deal);
    if (!Number.isInteger(n) || n < 0 || n > yes) return json(req, env, { error: "bad_count", yes }, 400);
    await fq(env, "UPDATE street_groups SET status = 'done', ended = ?, homes_done = ? WHERE id = ? AND status = 'set'", now(), n, g.id).run();
    return json(req, env, { homes: n, fee: d.fee, total: n * d.fee });
  }
  if (path === "run") {
    const today = dutchDay(), out = { set: 0, changed: 0, off: 0 };
    // 1. Dates whose answering time is over. A few per call; the job calls again while more is true.
    const over = (await fq(env, "SELECT * FROM street_groups WHERE status = 'dated' AND answer_by < ? ORDER BY answer_by, id LIMIT 2", today).all()).results || [];
    for (const g of over) {
      const d = await streetDeal(env, g.deal), n = await streetCount(env, g.id, "('yes')"), price = n ? d[streetTier(n)] : 0;
      const by = [addDays(today, 3), addDays(g.day, -1)].sort()[0], still = "AND EXISTS (SELECT 1 FROM street_groups g WHERE g.id = street_homes.grp AND g.status = 'dated' AND g.answer_by < ?)";
      if (n >= d.min_homes && price <= g.price) {
        await env.FREEDB.batch([
          fq(env, `UPDATE street_homes SET due = 'set' WHERE grp = ? AND status = 'yes' ${still}`, g.id, today),
          fq(env, `UPDATE street_homes SET status = 'late', due = 'late' WHERE grp = ? AND status = 'asked' ${still}`, g.id, today),
          fq(env, "UPDATE street_groups SET status = 'set' WHERE id = ? AND status = 'dated' AND answer_by < ?", g.id, today)]);
        out.set += 1;
      } else if (n >= d.min_homes && by > today) {      // fewer homes, so a higher price: everyone who said yes is asked again
        await env.FREEDB.batch([
          fq(env, `UPDATE street_homes SET status = 'late', due = 'late' WHERE grp = ? AND status = 'asked' ${still}`, g.id, today),
          fq(env, `UPDATE street_homes SET status = 'asked', due = 'again' WHERE grp = ? AND status = 'yes' ${still}`, g.id, today),
          fq(env, "UPDATE street_groups SET price = ?, answer_by = ? WHERE id = ? AND status = 'dated' AND answer_by < ?", price, by, g.id, today)]);
        out.changed += 1;
      } else {                                          // too few, or no time left to ask: the group waits for a new date
        await env.FREEDB.batch([
          fq(env, `UPDATE street_homes SET status = 'joined', due = 'nodate' WHERE grp = ? AND status IN ('yes', 'asked') ${still}`, g.id, today),
          fq(env, "UPDATE street_groups SET status = 'open', day = NULL, slot = NULL, price = NULL, answer_by = NULL, told = NULL WHERE id = ? AND status = 'dated' AND answer_by < ?", g.id, today)]);
        out.off += 1;
      }
    }
    // 2. Offers that ended, and groups that waited too long.
    const ended = "g.deal IN (SELECT id FROM street_deals WHERE status = 'closed' OR valid_until < ?)";
    await env.FREEDB.batch([...close(ended, [today], "gone"), ...close("g.status = 'open' AND g.created < ?", [now() - STREET_WAIT_DAYS * 86400], "few")]);
    // 3. Mails that are waiting, then personal data that has no use any more (never before its last mail went out).
    out.mail = await streetFlush(env);
    await streetCleanup(env);
    out.more = over.length === 2 || (out.mail.sent > 0 && out.mail.left > 0);
    return json(req, env, out);
  }
  return fail(req, env, "not_found", 404);
}

// ------------------------------------------------------------------ routes

async function webhook(req, env) {
  const raw = await req.text();
  if (!(await verifyStripe(raw, req.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET))) {
    return new Response("bad signature", { status: 400, headers: BASE });
  }
  const ev = JSON.parse(raw);
  const o = ev.data && ev.data.object;
  if (ev.type === "checkout.session.completed" && o.mode === "subscription") {
    const sub = typeof o.subscription === "string" ? await stripe(env, "GET", `/subscriptions/${o.subscription}`) : o.subscription;
    const email = o.customer_details && o.customer_details.email;
    const lang = (o.locale || "").startsWith("en") ? "en" : "nl";
    const got = await upsertFromSubscription(env, sub, { session: o.id, lang });
    if (got) {
      await put(env, "cs:" + o.id, { sid: got.sid, at: now() });
      if (env.RESEND_KEY && email) {
        got.rec.eh = await sha256(email.trim().toLowerCase());
        await env.PLUS.put("e:" + got.rec.eh, got.sid);
        const token = await newLink(env, got.sid, got.rec);
        await mailLink(env, email, token, lang);
      }
    }
  } else if (ev.type === "customer.subscription.created" || ev.type === "customer.subscription.updated") {
    if (ACTIVE.includes(o.status)) await upsertFromSubscription(env, o);
    else {
      const sid = await sidOf(o.customer);
      const rec = await bySid(env, sid);
      if (rec) {             // unpaid / incomplete: alerts stop, data goes
        Object.assign(rec, { status: o.status, summary: null, summary_at: null, state: null, guard: null });
        await save(env, sid, rec);
      }
    }
  } else if (ev.type === "customer.subscription.deleted") {
    const sid = await sidOf(o.customer);
    const rec = await bySid(env, sid);
    if (rec && (!rec.subscription || rec.subscription === o.id)) await forget(env, sid, rec);
  }
  return new Response("ok", { headers: BASE });
}

async function emailNewLink(env, got, email, lang) {
  if (!env.RESEND_KEY || !email || !got) return;
  got.rec.eh = await sha256(email.trim().toLowerCase());
  await env.PLUS.put("e:" + got.rec.eh, got.sid);
  const token = await newLink(env, got.sid, got.rec);
  await mailLink(env, email, token, lang);
}
const creemLang = (o) => (String((o && o.metadata && o.metadata.lang) || "").startsWith("en") ? "en" : "nl");

async function creemSub(env, x) {
  if (x && typeof x === "object" && x.status) return x;
  const id = idOf(x);
  return id ? creem(env, "GET", `/subscriptions?subscription_id=${encodeURIComponent(id)}`) : null;
}

// A finished checkout (webhook or the browser's claim) → the customer's record.
async function fromCheckout(env, co, extra = {}) {
  const plan = creemPlan(env, co);
  if (co.subscription) {
    const sub = await creemSub(env, co.subscription);
    if (!sub || !CREEM_ACTIVE.includes(sub.status)) return { error: "not_paid" };
    if (!sub.customer) sub.customer = co.customer;
    if (!sub.product) sub.product = co.product;
    if (!sub.metadata) sub.metadata = co.metadata;
    return upsertCreemSub(env, sub, extra);
  }
  if (!plan.once) return { error: "not_plus" };            // e.g. the 2027 report: not ours
  const order = co.order || {};
  if (order.status && order.status !== "paid") return { error: "not_paid" };
  return upsertCreemOnce(env, { customer: idOf(co.customer) || idOf(order.customer), keys: [co.id, order.id],
    transaction: idOf(order.transaction), paidAt: iso(order.created_at), o: co }, extra);
}

async function creemWebhook(req, env) {
  const raw = await req.text();
  if (!(await verifyCreem(raw, req.headers.get("creem-signature"), env.CREEM_WEBHOOK_SECRET))) {
    return new Response("bad signature", { status: 400, headers: BASE });
  }
  const ev = JSON.parse(raw);
  const o = ev.object || {};
  const type = ev.eventType || "";
  if (type === "checkout.completed") {
    const got = await fromCheckout(env, o, { lang: creemLang(o) });
    if (got && got.sid) {
      await put(env, "cs:" + o.id, { sid: got.sid, at: now() });
      got.rec.claims = [...new Set([...(got.rec.claims || []), o.id])].slice(-10);
      await save(env, got.sid, got.rec);
      await emailNewLink(env, got, o.customer && o.customer.email, creemLang(o));
    }
  } else if (type.startsWith("subscription.")) {
    const customer = idOf(o.customer);
    const sid = customer ? await sidOf(customer) : null;
    const rec = await bySid(env, sid);
    if (o.status === "canceled") {
      if (rec && rec.subscription === o.id) await forget(env, sid, rec);
    } else if (CREEM_ACTIVE.includes(o.status)) {
      if (rec || type !== "subscription.update") await upsertCreemSub(env, o);
    } else if (rec && rec.subscription === o.id) {   // paused / expired (unpaid): alerts stop
      Object.assign(rec, { status: o.status, summary: null, summary_at: null, state: null, guard: null });
      await save(env, sid, rec);
    }
  }
  return new Response("ok", { headers: BASE });
}

// The buy buttons: the site asks us for a Creem checkout instead of opening the bare product link, so
// the checkout carries the language, the moment the buyer ticked "I agree" (proof of consent), a launch
// code and our own return address. Creem documents metadata/discounts only for checkouts made this way.
const PLAN_KEY = /^(plus|live)_(month|year|once)$/;
const CODE = /^[A-Z0-9_-]{3,32}$/;
async function startCheckout(req, env) {
  if (!usesCreem(env)) return fail(req, env, "not_creem", 404);
  const body = await req.json().catch(() => ({}));
  const key = String(body.plan || "");
  if (!PLAN_KEY.test(key) || body.consent !== true) return fail(req, env, "bad_request", 400);
  // Plus Live opens later (LIVE_FROM, default 1 March 2027); until then only Plus is sold.
  if (key.startsWith("live") && new Date().toISOString().slice(0, 10) < String(env.LIVE_FROM || "2027-03-01")) {
    return fail(req, env, "not_for_sale", 404);
  }
  let map = {};
  try { map = JSON.parse(env.PRODUCTS || "{}"); } catch (e) {}
  const product = Object.keys(map).find((id) => map[id] === key);
  if (!product) return fail(req, env, "not_for_sale", 404);
  const lang = body.lang === "en" ? "en" : "nl";
  const co = { product_id: product, request_id: "zt_" + randomHex(8), success_url: site(env) + "/plus/mijn/",
    metadata: { zontijd: key, lang, consent_at: new Date().toISOString(), terms: "zontijd.nl/voorwaarden/#plus" } };
  const code = String(body.code || "").toUpperCase();
  if (CODE.test(code)) co.discount_code = code;
  let out, discount = !!co.discount_code;
  try { out = await creem(env, "POST", "/checkouts", co); }
  catch (e) {
    if (!co.discount_code) throw e;
    delete co.discount_code;                         // offer over or code unknown: sell at the normal price,
    discount = false;                                // and say so, so the site can warn before the buyer pays
    out = await creem(env, "POST", "/checkouts", co);
  }
  if (!out || !/^https:\/\//.test(out.checkout_url || "")) return fail(req, env, "server", 502);
  return json(req, env, { url: out.checkout_url, discount });
}

const CREEM_ID = /^ch_[A-Za-z0-9]{6,64}$/;

async function claimCreem(req, env, id, lang) {
  let co;
  try { co = await creem(env, "GET", `/checkouts?checkout_id=${encodeURIComponent(id)}`); }
  catch (e) { return fail(req, env, "unknown_session", 404); }
  if (co.status !== "completed") return fail(req, env, "not_paid", 402);
  const at = iso(co.order && co.order.created_at) || iso(co.subscription && co.subscription.created_at);
  if (at && now() - at > CLAIM_HOURS * 3600) return fail(req, env, "claim_expired", 410);
  const got = await fromCheckout(env, co, { lang });
  if (!got || got.error) return fail(req, env, (got && got.error) || "no_customer", got && got.error === "not_paid" ? 402 : 400);
  got.rec.claims = [...new Set([...(got.rec.claims || []), id])].slice(-10);
  await put(env, "cs:" + id, { sid: got.sid, at: now() });
  const token = await newLink(env, got.sid, got.rec);
  return json(req, env, { token, ...publicView(got.rec), emailed: !!env.RESEND_KEY });
}

async function claim(req, env) {
  const body = await req.json().catch(() => ({}));
  const id = String(body.session_id || "");
  if (usesCreem(env)) {
    if (!CREEM_ID.test(id)) return fail(req, env, "bad_session", 400);
    return claimCreem(req, env, id, body.lang === "en" ? "en" : "nl");
  }
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(id)) return fail(req, env, "bad_session", 400);
  // Ask Stripe ourselves: the redirect can arrive before the webhook does.
  let session;
  try { session = await stripe(env, "GET", `/checkout/sessions/${id}?expand[]=subscription`); }
  catch (e) { return fail(req, env, "unknown_session", 404); }
  if (session.mode !== "subscription" || session.status !== "complete" || !session.subscription) {
    return fail(req, env, "not_paid", 402);
  }
  if (now() - (session.created || 0) > CLAIM_HOURS * 3600) return fail(req, env, "claim_expired", 410);
  const lang = body.lang === "en" ? "en" : "nl";
  const got = await upsertFromSubscription(env, session.subscription, { session: id, lang });
  if (!got) return fail(req, env, "no_customer", 400);
  await put(env, "cs:" + id, { sid: got.sid, at: now() });
  const token = await newLink(env, got.sid, got.rec);
  return json(req, env, { token, ...publicView(got.rec), emailed: !!env.RESEND_KEY });
}

async function resend(req, env) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const answer = { ok: true };               // same answer whether or not we know the address
  if (!env.RESEND_KEY || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) return json(req, env, { ...answer, mail: !!env.RESEND_KEY });
  const eh = await sha256(email);
  if (await env.PLUS.get("rl:" + eh)) return json(req, env, answer);
  await env.PLUS.put("rl:" + eh, "1", { expirationTtl: 600 });
  const sid = await env.PLUS.get("e:" + eh);
  const rec = await bySid(env, sid);
  if (rec && ACTIVE.includes(rec.status)) await mailLink(env, email, await newLink(env, sid, rec), body.lang === "en" ? "en" : rec.lang, isGift(rec) ? "gift" : "");
  return json(req, env, answer);
}

function bearer(req) {
  const h = req.headers.get("Authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}

async function account(req, env, url) {
  const me = await byToken(env, bearer(req));
  if (!me) return fail(req, env, "unknown_link", 401);
  const { sid, rec } = me;
  const path = url.pathname;
  if (passOver(rec)) { await forget(env, sid, rec); return fail(req, env, "unknown_link", 401); }
  // A gift year has no payment behind it: these must never reach Stripe or Creem.
  if (isGift(rec) && GIFT_NO_PAYMENT.includes(path)) return fail(req, env, "gift_ends_by_itself", 409);
  if (rec.provider === "creem") {
    const r = await creemAccount(req, env, path, sid, rec);
    if (r) return r;
  }

  if (path === "/api/me" && req.method === "GET") {
    if (url.searchParams.get("device") === "1") {          // the home device's daily check
      const day = new Date().toISOString().slice(0, 10);
      if (rec.device_seen !== day) { rec.device_seen = day; await save(env, sid, rec); }
    }
    return json(req, env, publicView(rec));
  }
  if (path === "/api/plus" && req.method === "PUT") {
    if (!ACTIVE.includes(rec.status)) return fail(req, env, "not_active", 402);
    if (rec.plan === "live") return fail(req, env, "live_plan", 409);   // the home device runs Plus itself
    const raw = await req.text();
    if (raw.length > MAX_SUMMARY) return fail(req, env, "too_big", 413);
    let body; try { body = JSON.parse(raw); } catch (e) { return fail(req, env, "bad_json", 400); }
    if (!validSummary(body.summary)) return fail(req, env, "bad_summary", 400);
    if (body.topic != null && !validTopic(body.topic)) return fail(req, env, "bad_topic", 400);
    Object.assign(rec, { summary: body.summary, summary_at: now(), topic: body.topic || rec.topic,
      lang: body.lang === "en" ? "en" : "nl" });
    if (body.reset) rec.state = null;                         // new year of data: start the baseline again
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/alerts" && req.method === "PUT") {     // ntfy, email or both (+ the address)
    let body; try { body = await req.json(); } catch (e) { return fail(req, env, "bad_json", 400); }
    const alerts = String(body.alerts || "");
    if (!ALERT_CHOICES.includes(alerts)) return fail(req, env, "bad_choice", 400);
    const email = cleanEmail(body.email);
    if (alerts !== "ntfy" && (!EMAIL_RE.test(email) || email.length > 200)) return fail(req, env, "bad_email", 400);
    rec.alerts = alerts;
    rec.email = alerts === "ntfy" ? null : email;              // only kept while email is on
    if (rec.email) await env.PLUS.delete("u:" + await sha256(rec.email));   // picking email again = opting in again
    if (body.lang === "en" || body.lang === "nl") rec.lang = body.lang;
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/guard" && (req.method === "PUT" || req.method === "DELETE")) {   // the monthly Bill Guard reminder
    if (req.method === "PUT") {
      if (!ACTIVE.includes(rec.status)) return fail(req, env, "not_active", 402);
      let body; try { body = await req.json(); } catch (e) { return fail(req, env, "bad_json", 400); }
      if (!validGuard(body.guard)) return fail(req, env, "bad_guard", 400);
      rec.guard = body.guard;
      if (body.lang === "en" || body.lang === "nl") rec.lang = body.lang;
    } else rec.guard = null;
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/plus" && req.method === "DELETE") {
    Object.assign(rec, { guard: null, summary: null, summary_at: null, state: null });
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/portal" && req.method === "POST") {
    const p = await stripe(env, "POST", "/billing_portal/sessions", {
      customer: rec.customer, return_url: `${site(env)}/plus/mijn/`,
      ...(env.PORTAL_CONFIG ? { configuration: env.PORTAL_CONFIG } : {}) });
    return json(req, env, { url: p.url });
  }
  if (path === "/api/cancel" && req.method === "POST") {      // the "stop" button: ends at the period end
    // Dutch law: a yearly plan that renewed by itself may be stopped any time. After the first year we
    // stop it now and refund the unused whole months.
    if (rec.interval === "year" && now() - (rec.started || rec.created) > 365 * 86400) {
      const sub = await stripe(env, "GET", `/subscriptions/${rec.subscription}?expand[]=latest_invoice.payment_intent`);
      const inv = sub.latest_invoice, pi = inv && inv.payment_intent && (inv.payment_intent.id || inv.payment_intent);
      const months = Math.max(0, Math.floor(((sub.current_period_end || now()) - now()) / (30.44 * 86400)));
      const amount = inv ? Math.floor(inv.amount_paid * Math.min(12, months) / 12) : 0;
      if (pi && amount > 0) await stripe(env, "POST", "/refunds", { payment_intent: pi, amount, reason: "requested_by_customer", metadata: { zontijd: "renewed_year_stop" } });
      await stripe(env, "DELETE", `/subscriptions/${rec.subscription}`);
      await forget(env, sid, rec);
      return json(req, env, { stopped: true, refunded_cents: amount });
    }
    const sub = await stripe(env, "POST", `/subscriptions/${rec.subscription}`, { cancel_at_period_end: "true" });
    rec.cancel_at_period_end = true; rec.period_end = sub.current_period_end || rec.period_end;
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/resume" && req.method === "POST") {
    await stripe(env, "POST", `/subscriptions/${rec.subscription}`, { cancel_at_period_end: "false" });
    rec.cancel_at_period_end = false;
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/withdraw" && req.method === "POST") {    // the withdrawal button: 14 days, full refund
    const started = rec.started || rec.created;
    if (now() - started > WITHDRAW_DAYS * 86400) return fail(req, env, "withdraw_expired", 409);
    const sub = await stripe(env, "GET", `/subscriptions/${rec.subscription}?expand[]=latest_invoice.payment_intent`);
    const inv = sub.latest_invoice;
    const pi = inv && inv.payment_intent && (typeof inv.payment_intent === "string" ? inv.payment_intent : inv.payment_intent.id);
    let refunded = false;
    if (pi && inv.amount_paid > 0) {
      await stripe(env, "POST", "/refunds", { payment_intent: pi, reason: "requested_by_customer", metadata: { zontijd: "withdrawal" } });
      refunded = true;
    }
    await stripe(env, "DELETE", `/subscriptions/${rec.subscription}`);
    await forget(env, sid, rec);
    return json(req, env, { withdrawn: true, refunded });
  }
  return fail(req, env, "not_found", 404);
}

// The payment buttons on My Plus, for Creem customers. Returns null for routes that work the same for
// both services (me, the year summary).
async function creemAccount(req, env, path, sid, rec) {
  if (path === "/api/portal" && req.method === "POST") {
    const p = await creem(env, "POST", "/customers/billing", { customer_id: rec.customer });
    return json(req, env, { url: p.customer_portal_link });
  }
  if (path === "/api/cancel" && req.method === "POST") {
    if (rec.once) return fail(req, env, "pass_ends_by_itself", 409);   // a year pass never renews
    // Dutch law: a yearly plan that renewed by itself may be stopped any time. After the first year we
    // stop it now and refund the unused whole months (by hand: Creem's API refunds whole payments only).
    if (rec.interval === "year" && now() - (rec.started || rec.created) > YEAR) {
      const months = Math.max(0, Math.floor(((rec.period_end || now()) - now()) / (30.44 * 86400)));
      const cents = Math.floor((rec.plan === "live" ? 4900 : 2900) * Math.min(12, months) / 12);
      await creem(env, "POST", `/subscriptions/${rec.subscription}/cancel`, { mode: "immediate" });
      if (cents > 0) await tellOwner(env, `Refund €${(cents / 100).toFixed(2)} of transaction ${rec.transaction || "?"} ` +
        `(customer ${rec.customer}): renewed yearly plan stopped with ${months} months left. Creem dashboard > Transactions > Refund.`);
      await forget(env, sid, rec);
      return json(req, env, { stopped: true, refunded_cents: cents });
    }
    const sub = await creem(env, "POST", `/subscriptions/${rec.subscription}/cancel`, { mode: "scheduled", onExecute: "cancel" });
    rec.cancel_at_period_end = true; rec.period_end = iso(sub && sub.current_period_end_date) || rec.period_end;
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/resume" && req.method === "POST") {
    if (rec.once) return fail(req, env, "pass_ends_by_itself", 409);
    await creem(env, "POST", `/subscriptions/${rec.subscription}/resume`);
    rec.cancel_at_period_end = false;
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/withdraw" && req.method === "POST") {    // 14 days, full refund of the last payment
    const paid = rec.paid_at || rec.started || rec.created;
    if (now() - paid > WITHDRAW_DAYS * 86400) return fail(req, env, "withdraw_expired", 409);
    let transaction = rec.transaction;
    if (rec.subscription) {
      const sub = await creemSub(env, rec.subscription).catch(() => null);
      transaction = (sub && sub.last_transaction_id) || transaction;
    }
    const refunded = await creemRefund(env, transaction);
    if (rec.once && rec.period_end - YEAR > now()) {
      // A second year pass bought while the first still ran: only that extra year goes.
      Object.assign(rec, { period_end: rec.period_end - YEAR, paid_at: null, transaction: null });
      // Only gift years left? Then it is a gift from here on, with nothing left to refund.
      if (Math.ceil((rec.period_end - now()) / YEAR) <= (rec.gifts || []).length) rec.provider = "gift";
      await save(env, sid, rec);
      return json(req, env, { withdrawn: true, refunded, kept_until: rec.period_end });
    }
    if (rec.subscription) await creem(env, "POST", `/subscriptions/${rec.subscription}/cancel`, { mode: "immediate" });
    await forget(env, sid, rec);
    return json(req, env, { withdrawn: true, refunded });
  }
  return null;
}

async function job(req, env, url) {
  if (!env.JOB_TOKEN || !same(bearer(req), env.JOB_TOKEN)) return fail(req, env, "forbidden", 403);
  if (url.pathname === "/api/job/gift" || url.pathname === "/api/job/gift/void") return giftJob(req, env, url);
  if (url.pathname === "/api/job/street" || url.pathname.startsWith("/api/job/street/")) return streetJob(req, env, url);
  if (url.pathname === "/api/job/subscribers" && req.method === "GET") {
    if (!url.searchParams.get("cursor")) await giftCleanup(env).catch((e) => console.log("gift cleanup", e && e.message));
    if (!url.searchParams.get("cursor")) await streetCleanup(env).catch(() => {});     // no such tables: Straatdeal was never set up
    const list = await env.PLUS.list({ prefix: "s:", cursor: url.searchParams.get("cursor") || undefined, limit: 200 });
    const subs = [];
    for (const k of list.keys) {
      const rec = await get(env, k.name);
      if (passOver(rec)) { await forget(env, k.name.slice(2), rec); continue; }
      if (rec && ACTIVE.includes(rec.status) && rec.summary && rec.topic) {
        subs.push({ sid: k.name.slice(2), plan: rec.plan || "plus", topic: rec.topic, lang: rec.lang || "nl",
          alerts: rec.alerts || "ntfy", email: rec.email || "",
          summary: rec.summary, state: rec.state || {}, started: rec.started || rec.created,
          guard: rec.guard || null, once: !!rec.once, gift: isGift(rec), interval: rec.interval || "month" });
      }
    }
    return json(req, env, { subs, cursor: list.list_complete ? null : list.cursor, scanned: list.keys.length });
  }
  if (url.pathname === "/api/job/state" && req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    const sid = String(body.sid || "");
    const rec = /^[0-9a-f]{32}$/.test(sid) ? await bySid(env, sid) : null;
    if (!rec) return fail(req, env, "unknown", 404);
    const raw = JSON.stringify(body.state || {});
    if (raw.length > 60000) return fail(req, env, "too_big", 413);
    rec.state = body.state || {};
    await save(env, sid, rec);
    return json(req, env, { ok: true });
  }
  return fail(req, env, "not_found", 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: BASE });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...BASE, ...cors(req, env) } });
    if (url.pathname === "/config") {       // public: which payment links the website shows
      let links = {};
      try { links = JSON.parse(env.LINKS || "{}"); } catch (e) {}
      const open = ready(env) && Object.keys(links).length > 0;
      return json(req, env, { open, mode: env.MODE || payMode(env), provider: provider(env),
        links: open ? links : {}, mail: !!env.RESEND_KEY, free: freeReady(env), gift: giftReady(env), street: streetMode(env) });
    }
    try {
      if (url.pathname === "/api/mail" && req.method === "POST") return await mailRoute(req, env, url);
      if (url.pathname === "/api/report/withdraw" && req.method === "POST") return await reportWithdraw(req, env);
      if (url.pathname === "/u" && (req.method === "GET" || req.method === "POST")) return await unsubRoute(req, env, url);
      if (url.pathname.startsWith("/api/free/")) return await freeRoute(req, env, url);
      if (url.pathname.startsWith("/api/street/")) return await streetRoute(req, env, url);
    } catch (e) {
      console.log("mail error", e && e.message);
      return fail(req, env, "server", 502);
    }
    if (!ready(env)) return fail(req, env, "not_open", 503);
    try {
      if (url.pathname === "/" || url.pathname === "/health") return json(req, env, { ok: true, mail: !!env.RESEND_KEY, mode: payMode(env), provider: provider(env) });
      if (url.pathname === "/creem" && req.method === "POST" && env.CREEM_WEBHOOK_SECRET) return await creemWebhook(req, env);
      if (url.pathname === "/stripe" && req.method === "POST" && env.STRIPE_WEBHOOK_SECRET) return await webhook(req, env);
      if (url.pathname === "/api/checkout" && req.method === "POST") return await startCheckout(req, env);
      if (url.pathname === "/api/claim" && req.method === "POST") return await claim(req, env);
      if (url.pathname === "/api/resend" && req.method === "POST") return await resend(req, env);
      if (url.pathname.startsWith("/api/gift/")) return await giftRoute(req, env, url);
      if (url.pathname.startsWith("/api/job/")) return await job(req, env, url);
      if (url.pathname.startsWith("/api/")) return await account(req, env, url);
      return fail(req, env, "not_found", 404);
    } catch (e) {
      console.log("error", e && e.message);
      return fail(req, env, "server", 502);
    }
  },
};
