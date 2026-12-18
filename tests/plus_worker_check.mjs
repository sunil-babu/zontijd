// Runs plus_worker.js against a fake KV and a fake Stripe, signing webhooks like Stripe does.
// Prints one JSON object with what happened (used by test_plus_cloud.py).
import { pathToFileURL } from "node:url";
import { createHmac } from "node:crypto";

const worker = (await import(pathToFileURL(process.argv[2]).href));
const W = worker.default;
const SECRET = "whsec_test123", JOB = "job-token-abc";
const store = new Map();
const KV = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix, cursor, limit }) => {
    const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0, page = keys.slice(start, start + (limit || 1000));
    const done = start + page.length >= keys.length;
    return { keys: page.map((name) => ({ name })), list_complete: done, cursor: done ? undefined : String(start + page.length) };
  },
};
const env = { PLUS: KV, STRIPE_SECRET: "sk_test_x", STRIPE_WEBHOOK_SECRET: SECRET, JOB_TOKEN: JOB };

// ---- fake Stripe
const t0 = Math.floor(Date.now() / 1000);
const sub = (status = "active", key = "plus_month", extra = {}) => ({ id: "sub_1", customer: "cus_1", status, start_date: t0,
  current_period_end: t0 + 30 * 86400, cancel_at_period_end: false,
  items: { data: [{ price: { lookup_key: key, recurring: { interval: key.endsWith("year") ? "year" : "month" } } }] }, ...extra });
const stripeCalls = [];
let current = sub();
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  stripeCalls.push(`${init.method || "GET"} ${u.replace("https://api.stripe.com/v1", "")}`);
  const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
  if (u.includes("/checkout/sessions/cs_test_paid")) return ok({ id: "cs_test_paid0000000", mode: "subscription", status: "complete", created: t0, subscription: current });
  if (u.includes("/checkout/sessions/cs_test_open")) return ok({ id: "cs_test_open0000000", mode: "subscription", status: "open", created: t0, subscription: null });
  if (u.includes("/checkout/sessions/")) return new Response(JSON.stringify({ error: { message: "No such session" } }), { status: 404 });
  if (u.includes("/subscriptions/sub_1?expand")) return ok({ ...current, latest_invoice: { amount_paid: current.items.data[0].price.lookup_key.endsWith("year") ? 2900 : 299, payment_intent: { id: "pi_1" } } });
  if (u.includes("/subscriptions/sub_1") && init.method === "POST") { current = { ...current, cancel_at_period_end: String(init.body).includes("true") }; return ok(current); }
  if (u.includes("/subscriptions/sub_1")) return ok(current);
  if (u.endsWith("/refunds")) return ok({ id: "re_1" });
  if (u.endsWith("/billing_portal/sessions")) return ok({ url: "https://billing.stripe.com/p/session/x" });
  return new Response("{}", { status: 404 });
};

const go = async (path, init = {}) => {
  const r = await W.fetch(new Request("https://zontijd-plus.x.workers.dev" + path, init), env);
  let body = null; try { body = await r.json(); } catch (e) {}
  return { status: r.status, body, headers: r.headers };
};
const sign = (raw, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
const hook = (event, sig) => {
  const raw = JSON.stringify(event);
  return go("/stripe", { method: "POST", body: raw, headers: { "Stripe-Signature": sig || sign(raw) } });
};
const auth = (tok, more = {}) => ({ headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json", ...(more.headers || {}) }, ...more });
const day = (m, k) => ({ m, w: k, imp: Array(24).fill(0.3), exp: Array.from({ length: 24 }, (_, h) => (h > 9 && h < 17 ? 0.8 : 0)) });
const summary = { v: 1, days: [day(1, 15), day(1, 16), day(6, 15), day(6, 15)], gasM3: 900, current: "vandebron_d" };

const out = {};
// Off until set up
out.closed = (await W.fetch(new Request("https://x/api/me"), {})).status;
out.configClosed = await (await W.fetch(new Request("https://x/config"), {})).json();
env.LINKS = JSON.stringify({ plus_month: "https://buy.stripe.com/test_a" }); env.MODE = "test";
out.config = await (await W.fetch(new Request("https://x/config"), env)).json();
// Webhook signatures
out.badSig = (await hook({ type: "x" }, "t=1,v1=00")).status;
const oldT = Math.floor(Date.now() / 1000) - 3600;
const raw0 = JSON.stringify({ type: "x" });
out.oldSig = (await go("/stripe", { method: "POST", body: raw0, headers: { "Stripe-Signature": sign(raw0, oldT) } })).status;
out.wrongSecret = (await go("/stripe", { method: "POST", body: raw0, headers: { "Stripe-Signature": sign(raw0, undefined, "whsec_other") } })).status;
// Paid: webhook first, then the browser claims a link
out.paidHook = (await hook({ type: "checkout.session.completed", data: { object: { id: "cs_test_paid0000000", mode: "subscription", customer: "cus_1", subscription: "sub_1", customer_details: { email: "a@b.nl" } } } })).status;
out.notPaid = (await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "cs_test_open0000000" }) })).status;
out.badSession = (await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "nonsense" }) })).status;
const c = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "cs_test_paid0000000" }), headers: { Origin: "https://zontijd.nl" } });
out.claim = { status: c.status, hasToken: !!(c.body && c.body.token), plan: c.body && c.body.plan, cors: c.headers.get("Access-Control-Allow-Origin") };
const tok = c.body.token;
out.tokenStoredPlain = [...store.values()].some((v) => String(v).includes(tok));
out.records = [...store.keys()].filter((k) => k.startsWith("s:")).length;
// Account
out.anon = (await go("/api/me")).status;
out.wrongTok = (await go("/api/me", auth("x".repeat(43)))).status;
let me = await go("/api/me", auth(tok));
out.me = { status: me.status, active: me.body.status, alerts: me.body.alerts_on, topic: /^zontijd-plus-/.test(me.body.topic) };
out.badSummary = (await go("/api/plus", auth(tok, { method: "PUT", body: JSON.stringify({ summary: { v: 1, days: [{ m: 1, w: 1, imp: [1], exp: [1] }] } }) }))).status;
out.rawData = (await go("/api/plus", auth(tok, { method: "PUT", body: JSON.stringify({ summary: { ...summary, hours: Array(9000).fill([0.1, 0.2]) } }) }))).status;
out.badTopic = (await go("/api/plus", auth(tok, { method: "PUT", body: JSON.stringify({ summary, topic: "has spaces!" }) }))).status;
me = await go("/api/plus", auth(tok, { method: "PUT", body: JSON.stringify({ summary, topic: "zontijd-plus-abcdef1234", lang: "en" }) }));
out.upload = { status: me.status, alerts: me.body.alerts_on };
// The daily job
out.jobNoAuth = (await go("/api/job/subscribers")).status;
out.jobUserToken = (await go("/api/job/subscribers", auth(tok))).status;
let j = await go("/api/job/subscribers", auth(JOB));
out.job = { status: j.status, n: j.body.subs.length, hasTokenField: JSON.stringify(j.body).includes(tok), topic: j.body.subs[0].topic, lang: j.body.subs[0].lang, plan: j.body.subs[0].plan };
const sid = j.body.subs[0].sid;
out.state = (await go("/api/job/state", auth(JOB, { method: "POST", body: JSON.stringify({ sid, state: { plus_base: { a: 1 } } }) }))).status;
j = await go("/api/job/subscribers", auth(JOB));
out.stateBack = j.body.subs[0].state.plus_base.a;
// Plan change to Plus Live (yearly)
current = sub("active", "live_year");
await hook({ type: "customer.subscription.updated", data: { object: current } });
me = await go("/api/me?device=1", auth(tok));
out.live = { plan: me.body.plan, interval: me.body.interval, seen: !!me.body.device_seen };
out.liveUpload = (await go("/api/plus", auth(tok, { method: "PUT", body: JSON.stringify({ summary }) }))).status;
current = sub("active", "plus_month");
await hook({ type: "customer.subscription.updated", data: { object: current } });
// Stop button, then resume
me = await go("/api/cancel", auth(tok, { method: "POST" }));
out.cancel = me.body.cancel_at_period_end;
me = await go("/api/resume", auth(tok, { method: "POST" }));
out.resume = me.body.cancel_at_period_end;
out.portal = (await go("/api/portal", auth(tok, { method: "POST" }))).body.url.startsWith("https://billing.stripe.com");
// Delete my data
me = await go("/api/plus", auth(tok, { method: "DELETE" }));
out.deleted = { alerts: me.body.alerts_on, jobSees: (await go("/api/job/subscribers", auth(JOB))).body.subs.length };
// Payment fails: alerts stop and data goes
await go("/api/plus", auth(tok, { method: "PUT", body: JSON.stringify({ summary }) }));
await hook({ type: "customer.subscription.updated", data: { object: sub("unpaid") } });
out.unpaid = { jobSees: (await go("/api/job/subscribers", auth(JOB))).body.subs.length, upload: (await go("/api/plus", auth(tok, { method: "PUT", body: JSON.stringify({ summary }) }))).status };
// Withdraw within 14 days: refund + cancel + everything deleted
current = sub("active");
await hook({ type: "customer.subscription.updated", data: { object: current } });
stripeCalls.length = 0;
const w = await go("/api/withdraw", auth(tok, { method: "POST" }));
out.withdraw = { status: w.status, refunded: w.body.refunded, calls: stripeCalls.slice(), left: [...store.keys()].filter((k) => !k.startsWith("cs:")).length };
out.afterWithdraw = (await go("/api/me", auth(tok))).status;
// New customer, then Stripe says the subscription is deleted: all gone
current = sub("active", "plus_year", { id: "sub_1" });
const c2 = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "cs_test_paid0000000" }) });
await go("/api/plus", auth(c2.body.token, { method: "PUT", body: JSON.stringify({ summary }) }));
await hook({ type: "customer.subscription.deleted", data: { object: current } });
out.cancelled = { me: (await go("/api/me", auth(c2.body.token))).status, keys: [...store.keys()].filter((k) => k.startsWith("s:") || k.startsWith("t:")).length };
// Withdraw too late
current = sub("active", "plus_month", { start_date: t0 - 20 * 86400 });
const c3 = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "cs_test_paid0000000" }) });
out.lateWithdraw = (await go("/api/withdraw", auth(c3.body.token, { method: "POST" }))).status;
// A yearly plan in its second year: stop = now, unused whole months back
await hook({ type: "customer.subscription.deleted", data: { object: current } });
current = sub("active", "plus_year", { start_date: t0 - 400 * 86400, current_period_end: t0 + 330 * 86400 });
const c4 = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "cs_test_paid0000000" }) });
stripeCalls.length = 0;
const yr = await go("/api/cancel", auth(c4.body.token, { method: "POST" }));
out.yearStop = { stopped: yr.body.stopped, cents: yr.body.refunded_cents, calls: stripeCalls.slice() };
out.validSummary = worker.validSummary(summary);
out.contractOk = worker.validSummary({ ...summary, contract: { kind: "tou", end: "2027-03-31", bill: "2027-01-14" } });
out.contractBad = [{ kind: "x" }, { end: "31-03-2027" }, { end: "2027-03-31", extra: 1 }, ["2027-03-31"]].map((c) => worker.validSummary({ ...summary, contract: c }));
console.log(JSON.stringify(out));
