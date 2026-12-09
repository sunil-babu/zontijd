// ZonTijd Plus and Plus Live: self-service subscriptions on Cloudflare's free Workers plan.
//
// What it does, so the owner has nothing to do per customer:
//   - Stripe tells it (webhook, signature checked) when someone subscribes, changes or cancels.
//   - Back from paying, the customer's browser swaps the Stripe checkout id for a personal link
//     (a random token; only its SHA-256 is stored, so a leaked database can't log anyone in).
//   - Plus: the customer's browser uploads a small YEAR SUMMARY (average day per month, gas, contract)
//     and their ntfy topic. Never raw meter data. The daily GitHub job (plus_cloud.py) reads the
//     active subscribers with JOB_TOKEN, reruns the checks and sends the alerts.
//   - Plus Live: the home device (old phone or Raspberry Pi) asks /api/me once a day whether the
//     subscription is still active. Live data never comes here.
//   - Cancel, withdraw (14 days, full refund) and "delete my data" are buttons, all automatic.
//     When a subscription ends, everything about that customer here is deleted.
//
// Bindings (set by plus_cloud.py setup): PLUS (KV), STRIPE_SECRET, STRIPE_WEBHOOK_SECRET, JOB_TOKEN
// (secrets); LINKS (the payment links, JSON) and MODE (test/live); optional RESEND_KEY + MAIL_FROM
// (email the personal link), SITE, ORIGINS, PORTAL_CONFIG.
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

async function forget(env, sid, rec) {
  const keys = ["s:" + sid, ...(rec.ths || []).map((h) => "t:" + h)];
  if (rec.session) keys.push("cs:" + rec.session);
  if (rec.eh) keys.push("e:" + rec.eh);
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
  const paidAt = rec.started || rec.created;
  return {
    status: ACTIVE.includes(rec.status) ? "active" : rec.status || "pending",
    plan: rec.plan || "plus", interval: rec.interval || "month",
    period_end: rec.period_end || null, cancel_at_period_end: !!rec.cancel_at_period_end,
    withdraw_until: paidAt ? paidAt + WITHDRAW_DAYS * 86400 : null,
    topic: rec.topic, alerts_on: !!(rec.summary && rec.topic), summary_at: rec.summary_at || null,
    lang: rec.lang || "nl", device_seen: rec.device_seen || null,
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

async function claim(req, env) {
  const body = await req.json().catch(() => ({}));
  const id = String(body.session_id || "");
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

async function job(req, env, url) {
  if (!env.JOB_TOKEN || !same(bearer(req), env.JOB_TOKEN)) return fail(req, env, "forbidden", 403);
  if (url.pathname === "/api/job/subscribers" && req.method === "GET") {
    const list = await env.PLUS.list({ prefix: "s:", cursor: url.searchParams.get("cursor") || undefined, limit: 200 });
    const subs = [];
    for (const k of list.keys) {
      const rec = await get(env, k.name);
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
      const open = !!(env.PLUS && env.STRIPE_SECRET && env.STRIPE_WEBHOOK_SECRET && env.JOB_TOKEN && Object.keys(links).length);
      return json(req, env, { open, mode: env.MODE || "test", links: open ? links : {}, mail: !!env.RESEND_KEY });
    }
    if (!env.PLUS || !env.STRIPE_SECRET || !env.STRIPE_WEBHOOK_SECRET || !env.JOB_TOKEN) return fail(req, env, "not_open", 503);
    try {
      if (url.pathname === "/" || url.pathname === "/health") return json(req, env, { ok: true, mail: !!env.RESEND_KEY, mode: env.STRIPE_SECRET.startsWith("sk_live") || env.STRIPE_SECRET.startsWith("rk_live") ? "live" : "test" });
      if (url.pathname === "/stripe" && req.method === "POST") return await webhook(req, env);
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
