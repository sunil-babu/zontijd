// Runs plus_worker.js with Polar (merchant of record) against a fake KV and a fake Polar API, signing
// webhooks the Standard Webhooks way. Prints one JSON object (used by test_plus_cloud.py).
import { pathToFileURL } from "node:url";
import { createHmac } from "node:crypto";

const W = (await import(pathToFileURL(process.argv[2]).href)).default;
const KEYB64 = Buffer.from("polar-test-key-0123456789").toString("base64");
const SECRET = "whsec_" + KEYB64, JOB = "job-token-abc";
const store = new Map();
const KV = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }),
};
const env = { PLUS: KV, POLAR_TOKEN: "polar_oat_x", POLAR_WEBHOOK_SECRET: SECRET, POLAR_MODE: "sandbox", JOB_TOKEN: JOB,
  LINKS: JSON.stringify({ plus_month: "https://sandbox.polar.sh/checkout/x", plus_once: "https://sandbox.polar.sh/checkout/y" }) };

const nowIso = (d = 0) => new Date(Date.now() + d * 86400000).toISOString();
const CO_SUB = "11111111-1111-4111-8111-111111111111", CO_PASS = "22222222-2222-4222-8222-222222222222";
const CO_OPEN = "33333333-3333-4333-8333-333333333333", CUST = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CUST2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
let sub = { id: "sub-1", customer_id: CUST, status: "active", current_period_end: nowIso(30), cancel_at_period_end: false,
  started_at: nowIso(0), recurring_interval: "month", metadata: { zontijd: "plus_month" }, product: { name: "ZonTijd Plus", recurring_interval: "month", metadata: { zontijd: "plus_month" } } };
const passOrder = { id: "order-pass", checkout_id: CO_PASS, customer_id: CUST2, subscription_id: null, status: "paid", paid: true,
  billing_reason: "purchase", net_amount: 2397, refunded_amount: 0, created_at: nowIso(0), metadata: { zontijd: "plus_once" },
  product: { name: "ZonTijd Plus, 1 jaar", recurring_interval: null, metadata: { zontijd: "plus_once" } }, customer: { email: "b@c.nl" } };
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url).replace("https://sandbox-api.polar.sh/v1", "");
  const m = init.method || "GET";
  calls.push(`${m} ${u}${init.body ? " " + init.body : ""}`);
  const ok = (b, status = 200) => new Response(JSON.stringify(b), { status });
  if (!String(url).startsWith("https://sandbox-api.polar.sh/v1")) return ok({}, 404);
  if (u === `/checkouts/${CO_SUB}`) return ok({ id: CO_SUB, status: "succeeded", created_at: nowIso(0), customer_id: CUST, subscription_id: "sub-1" });
  if (u === `/checkouts/${CO_PASS}`) return ok({ id: CO_PASS, status: "succeeded", created_at: nowIso(0), customer_id: CUST2, subscription_id: null, metadata: { zontijd: "plus_once" }, product: { recurring_interval: null } });
  if (u === `/checkouts/${CO_OPEN}`) return ok({ id: CO_OPEN, status: "open", created_at: nowIso(0), customer_id: null });
  if (u.startsWith("/checkouts/")) return ok({ detail: "not found" }, 404);
  if (u === "/subscriptions/sub-1" && m === "PATCH") {
    const b = JSON.parse(init.body); if ("cancel_at_period_end" in b) sub = { ...sub, cancel_at_period_end: b.cancel_at_period_end };
    return ok(sub);
  }
  if (u === "/subscriptions/sub-1" && m === "DELETE") { sub = { ...sub, status: "canceled" }; return ok(sub); }
  if (u === "/subscriptions/sub-1") return ok(sub);
  if (u.startsWith(`/orders/?checkout_id=${CO_PASS}`)) return ok({ items: [passOrder] });
  if (u.startsWith("/orders/?subscription_id=sub-1")) return ok({ items: [{ id: "order-sub", status: "paid", paid: true, net_amount: 247, refunded_amount: 0 }] });
  if (u === "/orders/order-pass") return ok(passOrder);
  if (u === "/refunds/" && m === "POST") return ok({ id: "refund-1" }, 201);
  if (u === "/customer-sessions/" && m === "POST") return ok({ token: "x", customer_portal_url: "https://sandbox.polar.sh/zontijd/portal?customer_session_token=x" }, 201);
  return ok({ detail: "not found" }, 404);
};

const go = async (path, init = {}) => {
  const r = await W.fetch(new Request("https://zontijd-plus.x.workers.dev" + path, init), env);
  let body = null; try { body = await r.json(); } catch (e) {}
  return { status: r.status, body };
};
let n = 0;
const sign = (raw, t = Math.floor(Date.now() / 1000), key = Buffer.from(KEYB64, "base64"), id = "msg_" + (++n)) => ({
  "webhook-id": id, "webhook-timestamp": String(t),
  "webhook-signature": "v1," + createHmac("sha256", key).update(`${id}.${t}.${raw}`).digest("base64"),
});
const hook = (event, headers) => {
  const raw = JSON.stringify(event);
  return go("/polar", { method: "POST", body: raw, headers: headers || sign(raw) });
};
const auth = (tok) => ({ headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" } });
const recs = () => [...store.keys()].filter((k) => k.startsWith("s:")).map((k) => JSON.parse(store.get(k)));

const out = {};
out.config = await (await W.fetch(new Request("https://x/config"), env)).json();
out.stripeRouteOff = (await go("/stripe", { method: "POST", body: "{}" })).status;
// Signatures: wrong key, old timestamp, and the older Polar scheme (UTF-8 bytes of the whole secret)
const raw0 = JSON.stringify({ type: "x", data: {} });
out.badSig = (await hook({ type: "x", data: {} }, sign(raw0, undefined, Buffer.from("other")))).status;
out.oldSig = (await hook({ type: "x", data: {} }, sign(raw0, Math.floor(Date.now() / 1000) - 3600))).status;
out.legacySig = (await hook({ type: "x", data: {} }, sign(raw0, undefined, Buffer.from(SECRET, "utf8")))).status;

// Subscription: webhook (order.paid) then the browser claims
out.paidHook = (await hook({ type: "order.paid", data: { id: "order-sub", checkout_id: CO_SUB, customer_id: CUST, subscription_id: "sub-1",
  billing_reason: "subscription_create", customer: { email: "a@b.nl" } } })).status;
out.notPaid = (await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: CO_OPEN }) })).status;
out.badSession = (await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "cs_test_abcdefghijklmn" }) })).status;
const c = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: CO_SUB }) });
out.claim = { status: c.status, hasToken: !!(c.body && c.body.token), plan: c.body && c.body.plan, once: c.body && c.body.once };
const tok = c.body.token;
out.recordsAfterSub = recs().length;
out.portal = (await go("/api/portal", { method: "POST", ...auth(tok) })).body;
out.stop = (await go("/api/cancel", { method: "POST", ...auth(tok) })).body;
out.resume = (await go("/api/resume", { method: "POST", ...auth(tok) })).body;
out.withdraw = (await go("/api/withdraw", { method: "POST", ...auth(tok) })).body;
out.refundCall = calls.find((x) => x.startsWith("POST /refunds/")) || "";
out.deleteCall = calls.some((x) => x === "DELETE /subscriptions/sub-1");
out.afterWithdraw = (await go("/api/me", auth(tok))).status;

// Year pass (one-time, iDEAL): claim first, then the webhook; only one year is added
const p = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: CO_PASS, lang: "en" }) });
out.passClaim = { status: p.status, once: p.body && p.body.once, plan: p.body && p.body.plan, end: p.body && p.body.period_end };
await hook({ type: "order.paid", data: passOrder });
const ptok = p.body.token;
const me = (await go("/api/me", auth(ptok))).body;
out.passEndSame = me.period_end === p.body.period_end;
out.passDays = Math.round((me.period_end - Date.now() / 1000) / 86400);
out.passStop = (await go("/api/cancel", { method: "POST", ...auth(ptok) })).status;
// The report's own order (no zontijd metadata, one-time) is ignored
const before = recs().length;
await hook({ type: "order.paid", data: { id: "order-report", customer_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", subscription_id: null,
  product: { name: "ZonTijd 2027-rapport", recurring_interval: null, metadata: { zontijd: "report" } } } });
out.reportIgnored = recs().length === before;
// Job sees the pass only once a summary is in; an expired pass is deleted by the job
const sumday = (m) => ({ m, w: 15, imp: Array(24).fill(0.3), exp: Array(24).fill(0) });
out.upload = (await go("/api/plus", { method: "PUT", ...auth(ptok), body: JSON.stringify({ summary: { v: 1, days: [sumday(1)], current: "vandebron_d" }, topic: "zontijd-test-abcdef" }) })).status;
const jobAuth = { headers: { Authorization: "Bearer " + JOB } };
out.jobSubs = (await go("/api/job/subscribers", jobAuth)).body.subs.length;
const key = [...store.keys()].find((k) => k.startsWith("s:"));
const r = JSON.parse(store.get(key)); r.period_end = Math.floor(Date.now() / 1000) - 10; store.set(key, JSON.stringify(r));
out.jobAfterExpiry = (await go("/api/job/subscribers", jobAuth)).body.subs.length;
out.recordsAfterExpiry = recs().length;
out.tokensLeft = [...store.keys()].filter((k) => k.startsWith("t:")).length;

// Revoked subscription webhook deletes the record
sub = { ...sub, status: "active" };
await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: CO_SUB }) });
const before2 = recs().length;
await hook({ type: "subscription.revoked", data: { ...sub, status: "canceled" } });
out.revoked = before2 - recs().length;

console.log(JSON.stringify(out));
