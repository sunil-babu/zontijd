// ZonTijd Plus and Plus Live: self-service subscriptions on Cloudflare's free Workers plan.
//
// What it does, so the owner has nothing to do per customer:
//   - The payment service tells it (webhook, signature checked) when someone subscribes, changes or
//     cancels. Polar (merchant of record: it is the seller, handles VAT, receipts and refunds) is the
//     default; Stripe still works when the Worker has Stripe keys instead of a Polar token.
//   - Back from paying, the customer's browser swaps the checkout id for a personal link
//     (a random token; only its SHA-256 is stored, so a leaked database can't log anyone in).
//   - Plus: the customer's browser uploads a small YEAR SUMMARY (average day per month, gas, contract)
//     and their ntfy topic. Never raw meter data. The daily GitHub job (plus_cloud.py) reads the
//     active subscribers with JOB_TOKEN, reruns the checks and sends the alerts.
//   - Plus Live: the home device (old phone or Raspberry Pi) asks /api/me once a day whether the
//     subscription is still active. Live data never comes here.
//   - No credit card? With Polar a "year pass" (plus_once / live_once) is a one-time iDEAL payment for
//     365 days that never renews. Buying another one adds a year.
//   - Cancel, withdraw (14 days, full refund) and "delete my data" are buttons, all automatic.
//     When a subscription or year pass ends, everything about that customer here is deleted.
//
// Bindings (set by plus_cloud.py setup): PLUS (KV), JOB_TOKEN, and either
//   POLAR_TOKEN + POLAR_WEBHOOK_SECRET (+ POLAR_MODE sandbox/live), or STRIPE_SECRET + STRIPE_WEBHOOK_SECRET
// (secrets); LINKS (the payment links, JSON) and MODE (test/live); optional RESEND_KEY + MAIL_FROM
// (email the personal link), SITE, ORIGINS, PORTAL_CONFIG (Stripe only).
// Nothing set = "not open yet" (503) on every route.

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

// ------------------------------------------------------------------ Polar (merchant of record)

const POLAR_API = { live: "https://api.polar.sh/v1", sandbox: "https://sandbox-api.polar.sh/v1" };
const POLAR_VERSION = "2026-10";
const YEAR = 365 * 86400;

const usesPolar = (env) => !!env.POLAR_TOKEN;
const ready = (env) => !!(env.PLUS && env.JOB_TOKEN &&
  ((env.POLAR_TOKEN && env.POLAR_WEBHOOK_SECRET) || (env.STRIPE_SECRET && env.STRIPE_WEBHOOK_SECRET)));
const payMode = (env) => usesPolar(env) ? (env.POLAR_MODE === "live" ? "live" : "test")
  : (String(env.STRIPE_SECRET || "").includes("_live_") ? "live" : "test");

function b64decode(s) {
  try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch (e) { return null; }
}
function b64encode(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))); }

// Standard Webhooks (what Polar signs with): HMAC-SHA256 over "<id>.<timestamp>.<body>", base64, in
// "webhook-signature: v1,<sig> v1,<sig>". Secrets made since 8 Sep 2026 are "whsec_<base64 key>"; older
// Polar secrets use the UTF-8 bytes of the whole secret as the key. Both are tried.
export async function verifyPolar(raw, headers, secret, tolerance = 300, at = now()) {
  const id = headers.get("webhook-id"), ts = headers.get("webhook-timestamp"), sig = headers.get("webhook-signature");
  if (!id || !ts || !sig || !secret) return false;
  const t = Number(ts);
  if (!t || Math.abs(at - t) > tolerance) return false;
  const keys = [enc.encode(secret)];
  if (secret.startsWith("whsec_")) { const k = b64decode(secret.slice(6)); if (k && k.length) keys.unshift(k); }
  const given = sig.split(" ").map((p) => p.split(",")).filter((p) => p[0] === "v1" && p[1]).map((p) => p[1]);
  for (const k of keys) {
    const key = await crypto.subtle.importKey("raw", k, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const want = b64encode(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${t}.${raw}`)));
    if (given.some((g) => same(g, want))) return true;
  }
  return false;
}

async function polar(env, method, path, body) {
  const base = POLAR_API[env.POLAR_MODE === "live" ? "live" : "sandbox"];
  const r = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${env.POLAR_TOKEN}`, "Polar-Version": POLAR_VERSION, Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 204) return {};
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`polar ${r.status}: ${(out && (out.detail && JSON.stringify(out.detail).slice(0, 200) || out.error)) || "error"}`);
  return out;
}
const iso = (x) => { const t = x ? Date.parse(x) : NaN; return isNaN(t) ? null : Math.floor(t / 1000); };

// Which ZonTijd product: the "zontijd" metadata (plus_month, live_year, plus_once, ...) that setup puts
// on the product and on the checkout link (Polar copies link metadata to the checkout, order and
// subscription). Without it: Live if the name says so, interval from the product.
export function polarPlan(o) {
  const meta = (o && o.metadata) || {}, prod = (o && o.product) || {}, pm = prod.metadata || {};
  const key = String(meta.zontijd || pm.zontijd || "");
  const once = key ? key.endsWith("_once") : (prod.recurring_interval == null && !o.subscription_id && !o.recurring_interval);
  const plan = key ? (key.startsWith("live") ? "live" : "plus") : (/live/i.test(prod.name || "") ? "live" : "plus");
  const interval = once ? "year" : (o.recurring_interval || prod.recurring_interval || (key.endsWith("year") ? "year" : "month"));
  return { plan, interval, once };
}

async function upsertPolarSub(env, sub, extra = {}) {
  const customer = sub.customer_id || (sub.customer && sub.customer.id);
  if (!customer) return null;
  const sid = await sidOf(customer);
  const rec = (await bySid(env, sid)) || { created: now(), customer, topic: "zontijd-plus-" + randomHex(5), ths: [] };
  const { plan, interval } = polarPlan(sub);
  Object.assign(rec, {
    provider: "polar", once: false, subscription: sub.id, status: sub.status, plan, interval,
    period_end: iso(sub.current_period_end) || rec.period_end || null,
    cancel_at_period_end: !!sub.cancel_at_period_end,
    started: rec.started || iso(sub.started_at) || iso(sub.created_at) || now(),
  }, extra);
  await save(env, sid, rec);
  return { sid, rec };
}

// A year pass (one-time payment, iDEAL possible). `keys` (checkout and order id) make it idempotent: the webhook and the
// browser's claim both arrive for the same purchase, and it must only add one year.
async function upsertPolarOnce(env, { customer, keys, order, paidAt, o }, extra = {}) {
  keys = (keys || []).filter(Boolean);
  if (!customer || !keys.length) return null;
  const sid = await sidOf(customer);
  const rec = (await bySid(env, sid)) || { created: now(), customer, topic: "zontijd-plus-" + randomHex(5), ths: [] };
  const { plan } = polarPlan(o);
  rec.passes = rec.passes || [];
  if (!keys.some((k) => rec.passes.includes(k))) {
    const from = rec.once && rec.period_end > now() ? rec.period_end : (paidAt || now());
    Object.assign(rec, { provider: "polar", once: true, subscription: null, status: "active", plan, interval: "year",
      period_end: from + YEAR, cancel_at_period_end: true, started: rec.once ? rec.started : (paidAt || now()),
      paid_at: paidAt || now() });
  }
  rec.passes = [...new Set([...rec.passes, ...keys])].slice(-20);
  if (order) rec.order = order;
  Object.assign(rec, extra);
  await save(env, sid, rec);
  return { sid, rec };
}

// The newest paid order of this subscription or pass (for refunds).
async function polarOrder(env, rec) {
  if (rec.order && !rec.subscription) {
    try { return await polar(env, "GET", `/orders/${rec.order}`); } catch (e) { /* fall through to the list */ }
  }
  const q = rec.subscription ? `subscription_id=${rec.subscription}` : `customer_id=${rec.customer}&product_billing_type=one_time`;
  const list = await polar(env, "GET", `/orders/?${q}&sorting=-created_at&limit=5`);
  return ((list && list.items) || []).find((o) => o.paid !== false && o.status !== "pending") || null;
}
const refundable = (o) => Math.max(0, ((o && (o.net_amount != null ? o.net_amount : o.subtotal_amount)) || 0) - ((o && o.refunded_amount) || 0));

async function polarRefund(env, order, amount, why) {
  if (!order || amount <= 0) return 0;
  await polar(env, "POST", "/refunds/", { order_id: order.id, reason: "customer_request", amount, metadata: { zontijd: why } });
  return amount;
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
  if (rec.eh) keys.push("e:" + rec.eh);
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

async function mailLink(env, to, token, lang) {
  if (!env.RESEND_KEY || !env.MAIL_FROM || !to) return false;
  const link = `${site(env)}/plus/mijn/#${token}`;
  const nl = lang !== "en";
  const subject = nl ? "Je persoonlijke ZonTijd Plus-link" : "Your personal ZonTijd Plus link";
  const text = nl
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
const site = (env) => (env.SITE || "https://zontijd.nl").replace(/\/$/, "");
const contact = (env) => env.CONTACT || "zontijdrapport@gmail.com";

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
  const c = s.current;
  if (typeof c === "string") return /^[a-z0-9_]{1,40}$/.test(c);
  if (c && typeof c === "object") {
    if (!["fixed", "tou", "dynamic"].includes(c.type)) return false;
    return ["kwh", "high", "low", "lowFrom", "lowTo", "markup", "feed", "gas", "fees"].every((k) => c[k] == null || n(c[k], -5, 500))
      && Object.keys(c).every((k) => ["type", "kwh", "high", "low", "lowFrom", "lowTo", "markup", "feed", "gas", "fees"].includes(k));
  }
  return false;
}
const validTopic = (t) => typeof t === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(t);

function publicView(rec) {
  const paidAt = rec.paid_at || rec.started || rec.created;
  return {
    status: ACTIVE.includes(rec.status) ? "active" : rec.status || "pending",
    plan: rec.plan || "plus", interval: rec.interval || "month",
    period_end: rec.period_end || null, cancel_at_period_end: !!rec.cancel_at_period_end,
    withdraw_until: paidAt ? paidAt + WITHDRAW_DAYS * 86400 : null,
    topic: rec.topic, alerts_on: !!(rec.summary && rec.topic), summary_at: rec.summary_at || null,
    lang: rec.lang || "nl", device_seen: rec.device_seen || null,
    once: !!rec.once, provider: rec.provider || "stripe",
  };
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
        Object.assign(rec, { status: o.status, summary: null, summary_at: null, state: null });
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
const polarLang = (o) => (String((o && (o.locale || (o.metadata && o.metadata.lang))) || "").startsWith("en") ? "en" : "nl");

async function polarWebhook(req, env) {
  const raw = await req.text();
  if (!(await verifyPolar(raw, req.headers, env.POLAR_WEBHOOK_SECRET))) {
    return new Response("bad signature", { status: 400, headers: BASE });
  }
  const ev = JSON.parse(raw);
  const o = ev.data || {};
  const type = ev.type || "";
  if (type === "subscription.revoked") {
    const sid = await sidOf(o.customer_id);
    const rec = await bySid(env, sid);
    if (rec && (!rec.subscription || rec.subscription === o.id) && !rec.once) await forget(env, sid, rec);
  } else if (type.startsWith("subscription.")) {
    if (ACTIVE.includes(o.status)) await upsertPolarSub(env, o);
    else if (o.status !== "incomplete") {
      const sid = await sidOf(o.customer_id);
      const rec = await bySid(env, sid);
      if (rec && rec.subscription === o.id) {   // unpaid / ended: alerts stop, data goes at "revoked"
        Object.assign(rec, { status: o.status, summary: null, summary_at: null, state: null });
        await save(env, sid, rec);
      }
    }
  } else if (type === "order.paid") {
    const email = o.customer && o.customer.email;
    if (!o.subscription_id) {
      if (!polarPlan(o).once) return new Response("ok", { headers: BASE });   // not ours (e.g. the 2027 report)
      const got = await upsertPolarOnce(env, { customer: o.customer_id, keys: [o.checkout_id, o.id], order: o.id,
        paidAt: iso(o.created_at), o }, { lang: polarLang(o) });
      if (o.checkout_id) await put(env, "cs:" + o.checkout_id, { sid: got.sid, at: now() });
      await emailNewLink(env, got, email, polarLang(o));
    } else if (o.billing_reason === "subscription_create") {
      const sub = await polar(env, "GET", `/subscriptions/${o.subscription_id}`);
      const got = await upsertPolarSub(env, sub, { lang: polarLang(o) });
      if (got && o.checkout_id) await put(env, "cs:" + o.checkout_id, { sid: got.sid, at: now() });
      await emailNewLink(env, got, email, polarLang(o));
    }
  } else if (type === "order.refunded" && !o.subscription_id && o.status === "refunded") {
    // A year pass refunded in full (also by hand in the Polar dashboard): it ends.
    const sid = await sidOf(o.customer_id);
    const rec = await bySid(env, sid);
    if (rec && rec.once && rec.order === o.id) await forget(env, sid, rec);
  }
  return new Response("ok", { headers: BASE });
}

const POLAR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function claimPolar(req, env, id, lang) {
  let co;
  try { co = await polar(env, "GET", `/checkouts/${id}`); }
  catch (e) { return fail(req, env, "unknown_session", 404); }
  if (co.status !== "succeeded" && co.status !== "confirmed") return fail(req, env, "not_paid", 402);
  if (now() - (iso(co.created_at) || 0) > CLAIM_HOURS * 3600) return fail(req, env, "claim_expired", 410);
  let got;
  if (co.subscription_id) {
    const sub = await polar(env, "GET", `/subscriptions/${co.subscription_id}`);
    if (!ACTIVE.includes(sub.status)) return fail(req, env, "not_paid", 402);
    got = await upsertPolarSub(env, sub, { session: id, lang });
  } else {
    if (co.status !== "succeeded") return fail(req, env, "not_paid", 402);
    const list = await polar(env, "GET", `/orders/?checkout_id=${id}&limit=1`).catch(() => ({}));
    const order = (list.items || [])[0];
    const o = { ...co, ...(order || {}), metadata: { ...(co.metadata || {}), ...((order && order.metadata) || {}) },
      product: (order && order.product) || co.product };
    if (!polarPlan(o).once) return fail(req, env, "not_plus", 400);
    got = await upsertPolarOnce(env, { customer: co.customer_id, keys: [id, order && order.id], order: order && order.id,
      paidAt: iso(co.created_at), o }, { lang });
  }
  if (!got) return fail(req, env, "no_customer", 400);
  got.rec.claims = [...new Set([...(got.rec.claims || []), id])].slice(-10);
  await put(env, "cs:" + id, { sid: got.sid, at: now() });
  const token = await newLink(env, got.sid, got.rec);
  return json(req, env, { token, ...publicView(got.rec), emailed: !!env.RESEND_KEY });
}

async function claim(req, env) {
  const body = await req.json().catch(() => ({}));
  const id = String(body.session_id || "");
  if (usesPolar(env)) {
    if (!POLAR_ID.test(id)) return fail(req, env, "bad_session", 400);
    return claimPolar(req, env, id, body.lang === "en" ? "en" : "nl");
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
  if (rec && ACTIVE.includes(rec.status)) await mailLink(env, email, await newLink(env, sid, rec), body.lang === "en" ? "en" : rec.lang);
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
  if (rec.provider === "polar") {
    const r = await polarAccount(req, env, path, sid, rec);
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
  if (path === "/api/plus" && req.method === "DELETE") {
    Object.assign(rec, { summary: null, summary_at: null, state: null });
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

// The payment buttons on My Plus, for Polar customers. Returns null for routes that work the same for
// both services (me, the year summary).
async function polarAccount(req, env, path, sid, rec) {
  if (path === "/api/portal" && req.method === "POST") {
    const p = await polar(env, "POST", "/customer-sessions/", { customer_id: rec.customer, return_url: `${site(env)}/plus/mijn/` });
    return json(req, env, { url: p.customer_portal_url });
  }
  if (path === "/api/cancel" && req.method === "POST") {
    if (rec.once) return fail(req, env, "pass_ends_by_itself", 409);   // a year pass never renews
    // Dutch law: a yearly plan that renewed by itself may be stopped any time. After the first year we
    // stop it now and refund the unused whole months.
    if (rec.interval === "year" && now() - (rec.started || rec.created) > YEAR) {
      const order = await polarOrder(env, rec);
      const months = Math.max(0, Math.floor(((rec.period_end || now()) - now()) / (30.44 * 86400)));
      const amount = await polarRefund(env, order, Math.floor(refundable(order) * Math.min(12, months) / 12), "renewed_year_stop");
      await polar(env, "DELETE", `/subscriptions/${rec.subscription}`);
      await forget(env, sid, rec);
      return json(req, env, { stopped: true, refunded_cents: amount });
    }
    const sub = await polar(env, "PATCH", `/subscriptions/${rec.subscription}`, { cancel_at_period_end: true });
    rec.cancel_at_period_end = true; rec.period_end = iso(sub.current_period_end) || rec.period_end;
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/resume" && req.method === "POST") {
    if (rec.once) return fail(req, env, "pass_ends_by_itself", 409);
    await polar(env, "PATCH", `/subscriptions/${rec.subscription}`, { cancel_at_period_end: false });
    rec.cancel_at_period_end = false;
    await save(env, sid, rec);
    return json(req, env, publicView(rec));
  }
  if (path === "/api/withdraw" && req.method === "POST") {    // 14 days, full refund of the last payment
    const paid = rec.paid_at || rec.started || rec.created;
    if (now() - paid > WITHDRAW_DAYS * 86400) return fail(req, env, "withdraw_expired", 409);
    const order = await polarOrder(env, rec);
    const refunded = (await polarRefund(env, order, refundable(order), "withdrawal")) > 0;
    if (rec.once && rec.period_end - YEAR > now()) {
      // A second year pass bought while the first still ran: only that extra year goes.
      Object.assign(rec, { period_end: rec.period_end - YEAR, paid_at: null, order: null });
      await save(env, sid, rec);
      return json(req, env, { withdrawn: true, refunded, kept_until: rec.period_end });
    }
    if (rec.subscription) await polar(env, "DELETE", `/subscriptions/${rec.subscription}`);
    await forget(env, sid, rec);
    return json(req, env, { withdrawn: true, refunded });
  }
  return null;
}

async function job(req, env, url) {
  if (!env.JOB_TOKEN || !same(bearer(req), env.JOB_TOKEN)) return fail(req, env, "forbidden", 403);
  if (url.pathname === "/api/job/subscribers" && req.method === "GET") {
    const list = await env.PLUS.list({ prefix: "s:", cursor: url.searchParams.get("cursor") || undefined, limit: 200 });
    const subs = [];
    for (const k of list.keys) {
      const rec = await get(env, k.name);
      if (passOver(rec)) { await forget(env, k.name.slice(2), rec); continue; }
      if (rec && ACTIVE.includes(rec.status) && rec.summary && rec.topic) {
        subs.push({ sid: k.name.slice(2), plan: rec.plan || "plus", topic: rec.topic, lang: rec.lang || "nl",
          summary: rec.summary, state: rec.state || {}, started: rec.started || rec.created });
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
      return json(req, env, { open, mode: env.MODE || payMode(env), provider: usesPolar(env) ? "polar" : "stripe",
        links: open ? links : {}, mail: !!env.RESEND_KEY });
    }
    if (!ready(env)) return fail(req, env, "not_open", 503);
    try {
      if (url.pathname === "/" || url.pathname === "/health") return json(req, env, { ok: true, mail: !!env.RESEND_KEY, mode: payMode(env), provider: usesPolar(env) ? "polar" : "stripe" });
      if (url.pathname === "/polar" && req.method === "POST" && env.POLAR_WEBHOOK_SECRET) return await polarWebhook(req, env);
      if (url.pathname === "/stripe" && req.method === "POST" && env.STRIPE_WEBHOOK_SECRET) return await webhook(req, env);
      if (url.pathname === "/api/claim" && req.method === "POST") return await claim(req, env);
      if (url.pathname === "/api/resend" && req.method === "POST") return await resend(req, env);
      if (url.pathname.startsWith("/api/job/")) return await job(req, env, url);
      if (url.pathname.startsWith("/api/")) return await account(req, env, url);
      return fail(req, env, "not_found", 404);
    } catch (e) {
      console.log("error", e && e.message);
      return fail(req, env, "server", 502);
    }
  },
};
