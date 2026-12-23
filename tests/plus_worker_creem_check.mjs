// Runs plus_worker.js with Creem (merchant of record) against a fake KV and a fake Creem API, signing
// webhooks like Creem does (hex HMAC-SHA256 of the raw body). Prints one JSON object (test_plus_cloud.py).
import { pathToFileURL } from "node:url";
import { createHmac } from "node:crypto";

const W = (await import(pathToFileURL(process.argv[2]).href)).default;
const SECRET = "whsec_creem_test", JOB = "job-token-abc";
const store = new Map();
const KV = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }),
};
const env = { PLUS: KV, CREEM_KEY: "creem_test_x", CREEM_WEBHOOK_SECRET: SECRET, CREEM_MODE: "test", JOB_TOKEN: JOB,
  PRODUCTS: JSON.stringify({ prod_pm: "plus_month", prod_po: "plus_once", prod_rep: "report" }), OWNER_TOPIC: "owner-topic-x",
  LINKS: JSON.stringify({ plus_month: "https://www.creem.io/test/payment/prod_pm", plus_once: "https://www.creem.io/test/payment/prod_po" }) };

const nowIso = (d = 0) => new Date(Date.now() + d * 86400000).toISOString();
const CUST = "cust_1", CUST2 = "cust_2";
let sub = { id: "sub_1", object: "subscription", status: "active", customer: { id: CUST, email: "a@b.nl" }, product: { id: "prod_pm", billing_type: "recurring", billing_period: "every-month" },
  current_period_end_date: nowIso(30), created_at: nowIso(0), last_transaction_id: "tran_sub1", metadata: {} };
const passCo = { id: "ch_pass0001", status: "completed", customer: { id: CUST2, email: "b@c.nl" }, product: { id: "prod_po", billing_type: "onetime" },
  order: { id: "ord_pass", status: "paid", type: "onetime", transaction: "tran_pass", created_at: nowIso(0) }, subscription: null, metadata: { zontijd: "plus_once", lang: "en" } };
const calls = [], owner = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), m = init.method || "GET";
  const ok = (b, status = 200) => new Response(JSON.stringify(b), { status });
  if (u === "https://ntfy.sh/") { owner.push(JSON.parse(init.body)); return ok({}); }
  if (!u.startsWith("https://test-api.creem.io/v1")) return ok({}, 404);
  if (init.headers["x-api-key"] !== "creem_test_x") return ok({ message: "bad key" }, 401);
  const p = u.replace("https://test-api.creem.io/v1", "");
  calls.push(`${m} ${p}${init.body ? " " + init.body : ""}`);
  if (p === "/checkouts?checkout_id=ch_sub0001") return ok({ id: "ch_sub0001", status: "completed", customer: sub.customer, product: sub.product, subscription: "sub_1", order: null, metadata: {} });
  if (p === "/checkouts?checkout_id=ch_pass0001") return ok(passCo);
  if (p === "/checkouts?checkout_id=ch_open0001") return ok({ id: "ch_open0001", status: "pending" });
  if (p === "/checkouts?checkout_id=ch_rep00001") return ok({ id: "ch_rep00001", status: "completed", customer: { id: "cust_9" }, product: { id: "prod_rep", billing_type: "onetime" }, order: { id: "ord_r", status: "paid" } });
  if (p === "/checkouts" && m === "POST") {
    const b = JSON.parse(init.body);
    if (b.discount_code && b.discount_code !== "PLUS30") return ok({ message: "discount not found" }, 400);
    return ok({ id: "ch_new00001", status: "pending", checkout_url: "https://creem.io/test/checkout/prod/ch_new00001" });
  }
  if (p.startsWith("/checkouts")) return ok({ message: "not found" }, 404);
  if (p === "/subscriptions?subscription_id=sub_1") return ok(sub);
  if (p === "/subscriptions/sub_1/cancel") {
    const b = JSON.parse(init.body); sub = { ...sub, status: b.mode === "scheduled" ? "scheduled_cancel" : "canceled" }; return ok(sub);
  }
  if (p === "/subscriptions/sub_1/resume") { sub = { ...sub, status: "active" }; return ok(sub); }
  if (p === "/refunds" && m === "POST") return ok({ status: "pending" });
  if (p === "/customers/billing" && m === "POST") return ok({ customer_portal_link: "https://creem.io/my-orders/login/x" });
  return ok({ message: "not found" }, 404);
};

const go = async (path, init = {}) => {
  const r = await W.fetch(new Request("https://zontijd-plus.x.workers.dev" + path, init), env);
  let body = null; try { body = await r.json(); } catch (e) {}
  return { status: r.status, body };
};
const sign = (raw, secret = SECRET) => createHmac("sha256", secret).update(raw).digest("hex");
const hook = (event, sig) => { const raw = JSON.stringify(event); return go("/creem", { method: "POST", body: raw, headers: { "creem-signature": sig || sign(raw) } }); };
const auth = (tok) => ({ headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" } });
const recs = () => [...store.keys()].filter((k) => k.startsWith("s:")).map((k) => JSON.parse(store.get(k)));

const out = {};
out.config = await (await W.fetch(new Request("https://x/config"), env)).json();
out.stripeRouteOff = (await go("/stripe", { method: "POST", body: "{}" })).status;
out.badSig = (await hook({ eventType: "x", object: {} }, "00")).status;
out.wrongSecret = (await hook({ eventType: "x", object: {} }, sign(JSON.stringify({ eventType: "x", object: {} }), "other"))).status;

// Subscription: webhook first, then the browser claims with the checkout_id Creem adds to the return address
out.paidHook = (await hook({ id: "evt_1", eventType: "checkout.completed", object: { id: "ch_sub0001", status: "completed", customer: sub.customer, product: sub.product, subscription: sub, metadata: {} } })).status;
out.notPaid = (await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "ch_open0001" }) })).status;
out.badSession = (await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "cs_test_abcdefghijk" }) })).status;
out.reportClaim = (await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "ch_rep00001" }) })).status;
const c = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "ch_sub0001" }) });
out.claim = { status: c.status, hasToken: !!(c.body && c.body.token), plan: c.body && c.body.plan, once: c.body && c.body.once, provider: c.body && c.body.provider };
const tok = c.body.token;
out.recordsAfterSub = recs().length;
out.portal = (await go("/api/portal", { method: "POST", ...auth(tok) })).body;
out.stop = (await go("/api/cancel", { method: "POST", ...auth(tok) })).body;
await hook({ id: "evt_2", eventType: "subscription.update", object: sub });
out.stillAfterScheduled = (await go("/api/me", auth(tok))).body;
out.resume = (await go("/api/resume", { method: "POST", ...auth(tok) })).body;
out.withdraw = (await go("/api/withdraw", { method: "POST", ...auth(tok) })).body;
out.refundCall = calls.find((x) => x.startsWith("POST /refunds")) || "";
out.cancelNow = calls.some((x) => x.includes("/subscriptions/sub_1/cancel") && x.includes("immediate"));
out.afterWithdraw = (await go("/api/me", auth(tok))).status;

// Year pass (one-time, iDEAL): claim first, then the webhook; one year only
const p = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "ch_pass0001", lang: "en" }) });
out.passClaim = { status: p.status, once: p.body && p.body.once, plan: p.body && p.body.plan };
await hook({ id: "evt_3", eventType: "checkout.completed", object: passCo });
const ptok = p.body.token;
const me = (await go("/api/me", auth(ptok))).body;
out.passEndSame = me.period_end === p.body.period_end;
out.passDays = Math.round((me.period_end - Date.now() / 1000) / 86400);
out.passStop = (await go("/api/cancel", { method: "POST", ...auth(ptok) })).status;
// The report's checkout webhook is ignored
const before = recs().length;
await hook({ id: "evt_4", eventType: "checkout.completed", object: { id: "ch_rep00001", status: "completed", customer: { id: "cust_9" }, product: { id: "prod_rep", billing_type: "onetime" }, order: { id: "ord_r", status: "paid" } } });
out.reportIgnored = recs().length === before;
// Job sees the pass once a summary is in; an expired pass is deleted by the job
const day = (m) => ({ m, w: 15, imp: Array(24).fill(0.3), exp: Array(24).fill(0) });
out.upload = (await go("/api/plus", { method: "PUT", ...auth(ptok), body: JSON.stringify({ summary: { v: 1, days: [day(1)], current: "vandebron_d" }, topic: "zontijd-test-abcdef" }) })).status;
const guard = { at: "2026-12-22", to: "2027-07-01", pay: 120, set: 300, balance: 1060 };
const putGuard = (g, tok = ptok) => go("/api/guard", { method: "PUT", ...auth(tok), body: JSON.stringify({ guard: g, lang: "nl" }) });
const g1 = await putGuard(guard);
out.guard = { status: g1.status, saved: g1.body.guard, paidAt: g1.body.paid_at > 0 };
out.guardBad = [(await putGuard({ ...guard, meter: 12345 })).status, (await putGuard({ ...guard, pay: "120" })).status, (await putGuard({ ...guard, at: "today" })).status, (await putGuard(guard, "wrong")).status];
const jobAuth = { headers: { Authorization: "Bearer " + JOB } };
const js = (await go("/api/job/subscribers", jobAuth)).body.subs;
out.jobSubs = js.length; out.jobGuard = { guard: js[0].guard, once: js[0].once };
out.guardOff = (await go("/api/guard", { method: "DELETE", ...auth(ptok) })).body.guard;
const key = [...store.keys()].find((k) => k.startsWith("s:"));
const r = JSON.parse(store.get(key)); r.period_end = Math.floor(Date.now() / 1000) - 10; store.set(key, JSON.stringify(r));
out.jobAfterExpiry = (await go("/api/job/subscribers", jobAuth)).body.subs.length;
out.recordsAfterExpiry = recs().length;
out.tokensLeft = [...store.keys()].filter((k) => k.startsWith("t:")).length;

// Renewed yearly plan stopped: cancelled now, owner told to refund the unused months by hand
sub = { ...sub, status: "active", product: { id: "prod_py", billing_type: "recurring", billing_period: "every-year" }, current_period_end_date: nowIso(200) };
const y = await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "ch_sub0001" }) });
const yk = [...store.keys()].find((k) => k.startsWith("s:"));
const yr = JSON.parse(store.get(yk)); yr.started -= 400 * 86400; yr.interval = "year"; store.set(yk, JSON.stringify(yr));
out.renewedStop = (await go("/api/cancel", { method: "POST", ...auth(y.body.token) })).body;
out.ownerTold = owner.length === 1 && /Refund €/.test(owner[0].message);

// Canceled subscription webhook deletes the record
sub = { ...sub, status: "active" };
await go("/api/claim", { method: "POST", body: JSON.stringify({ session_id: "ch_sub0001" }) });
const before2 = recs().length;
await hook({ id: "evt_5", eventType: "subscription.canceled", object: { ...sub, status: "canceled" } });
out.canceled = before2 - recs().length;

// Buy buttons: a checkout made by the Worker, with consent time, language and launch code
const post = (b) => go("/api/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
calls.length = 0;
out.checkout = (await post({ plan: "plus_month", lang: "en", consent: true, code: "plus30" })).body;
out.checkoutBody = JSON.parse(calls.find((c) => c.startsWith("POST /checkouts")).slice("POST /checkouts ".length));
calls.length = 0;
const old = await post({ plan: "plus_month", consent: true, code: "OLD99" });
out.checkoutOldCode = old.status; out.oldDiscount = old.body.discount;
out.checkoutRetried = calls.filter((c) => c.startsWith("POST /checkouts")).length;
out.checkoutNoConsent = (await post({ plan: "plus_month" })).status;
out.checkoutUnknown = (await post({ plan: "live_year", consent: true })).status;
out.checkoutBad = (await post({ plan: "report", consent: true })).status;

// Cancelling the 2027 report: owner told, buyer gets a confirmation with date and time, nothing sent twice
const sentMails = [], realFetch = globalThis.fetch;
let mailOk = true;
globalThis.fetch = async (url, init = {}) => {
  if (String(url) !== "https://api.resend.com/emails") return realFetch(url, init);
  sentMails.push(JSON.parse(init.body));
  return new Response("{}", { status: mailOk ? 200 : 500 });
};
const wd = (b, origin = "https://zontijd.nl") => go("/api/report/withdraw", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(b) });
const buyer = { name: "Jan\nBcc: x@y.nl", email: "Jan@Example.nl", date: "2026-12-20", order: "ord_abc12345", lang: "nl" };
out.wdNoMail = (await wd(buyer)).status;
env.RESEND_KEY = "re_x"; env.MAIL_FROM = "ZonTijd <plan@zontijd.nl>";
out.wdBad = [(await wd({ ...buyer, email: "nope" })).status, (await wd({ ...buyer, name: "" })).status, (await wd(buyer, "https://evil.example")).status];
mailOk = false; out.wdFailed = (await wd(buyer)).status; mailOk = true; sentMails.length = 0;
const w1 = await wd(buyer), w2 = await wd(buyer);
out.wd = { status: w1.status, body: w1.body, again: w2.body, mails: sentMails.slice() };
for (let i = 0; i < 25; i++) out.wdLast = (await wd({ ...buyer, email: `a${i}@example.nl` })).status;

console.log(JSON.stringify(out));
