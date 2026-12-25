// Runs the gift years of plus_worker.js against a fake KV, real SQLite standing in for D1, and fake Creem, Stripe
// and Resend. Prints {group: {check: [got, wanted]}}, compared by test_gift.py.
import { pathToFileURL } from "node:url";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const [plusPath, backupPath] = process.argv.slice(2);
const mod = await import(pathToFileURL(plusPath).href), W = mod.default;
const backup = await import(pathToFileURL(backupPath).href);

function d1(schema) {
  const sql = new DatabaseSync(":memory:");
  for (const q of schema) sql.exec(q);
  const stmt = (q, args = []) => ({ q, args, bind: (...a) => stmt(q, a.map((v) => (v === undefined ? null : v))),
    first: async () => { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    all: async () => ({ results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }),
    run: async () => { sql.prepare(q).run(...args); return { success: true }; } });
  return { sql, prepare: (q) => stmt(q), batch: async (list) => {
    sql.exec("BEGIN");
    try { for (const x of list) sql.prepare(x.q).run(...x.args); sql.exec("COMMIT"); } catch (e) { sql.exec("ROLLBACK"); throw e; }
    return list.map(() => ({ success: true }));
  } };
}
const DB = d1([...mod.FREE_SCHEMA, ...mod.GIFT_SCHEMA]);
const store = new Map();
let kvFails = 0;                                             // the next N writes of a Plus record fail
const KV = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { if (k.startsWith("s:") && kvFails > 0) { kvFails -= 1; throw new Error("KV down"); } store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
};
const JOB = "job-token-abc", SECRET = "whsec_creem_test";
const noGift = { PLUS: KV, FREEDB: DB, CREEM_KEY: "creem_test_x", CREEM_WEBHOOK_SECRET: SECRET, CREEM_MODE: "test", JOB_TOKEN: JOB,
  RESEND_KEY: "re_x", MAIL_FROM: "ZonTijd <plus@zontijd.nl>", PRODUCTS: JSON.stringify({ prod_po: "plus_once", prod_pm: "plus_month", prod_lo: "live_once" }) };
const env = { ...noGift, GIFT_KEY: "gift-key-1", GIFT: "on" };

const mails = [], pay = [], logs = [];
console.log = (...a) => logs.push(a.join(" "));
let checkout = null, mailOk = true;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), ok = (b, status = 200) => new Response(JSON.stringify(b), { status });
  if (u === "https://api.resend.com/emails") { if (!mailOk) return ok({}, 500); mails.push(JSON.parse(init.body)); return ok({ id: "m" }); }
  if (u.startsWith("https://plus.test/")) return W.fetch(new Request(u, init), env);
  pay.push(`${init.method || "GET"} ${u} ${init.body || ""}`);
  if (u.includes("/checkouts?checkout_id=")) return ok(checkout);
  if (u.endsWith("/refunds")) return ok({ status: "pending" });
  if (u.includes("/subscriptions")) return ok(checkout.subscription);
  return ok({ message: "not found" }, 404);
};
let ip = "1.1.1.1";
const go = async (path, method = "GET", body, tok, e = env) => {
  const r = await W.fetch(new Request("https://plus.test" + path, { method, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    headers: { "CF-Connecting-IP": ip, Origin: "https://zontijd.nl", "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) } }), e);
  return { ...(await r.json().catch(() => ({}))), status: r.status };       // the HTTP status, not the record's
};
const make = async (count = 1, label = "Makelaar X", e = env) => go("/api/job/gift", "POST", { count, label }, JOB, e);
const one = async () => (await make()).codes[0].code;
const check = (code) => go("/api/gift/check", "POST", { code });
const redeem = (code, email, tok, more = {}) => go("/api/gift/redeem", "POST", { code, email, lang: "nl", consent: true, ...more }, tok);
const days = (end) => Math.round((end - Date.now() / 1000) / 86400);
const recs = () => [...store.keys()].filter((k) => k.startsWith("s:")).length;
const tokenOf = (m) => m.text.match(/\/plus\/mijn\/#([A-Za-z0-9_-]+)/)[1];
const edit = (test, change) => { for (const [k, v] of store) if (k.startsWith("s:")) { const r = JSON.parse(v); if (test(r)) { change(r); store.set(k, JSON.stringify(r)); } } };
const back = (n) => new Date(Date.now() - n * 86400000).toISOString();
const buy = async (key, cust, email, ago = 0) => {
  const product = { plus_once: "prod_po", plus_month: "prod_pm", live_once: "prod_lo" }[key], id = "ch_" + cust + key.replace("_", "") + "0001";
  checkout = { id, status: "completed", customer: { id: cust, email }, product: { id: product }, metadata: { zontijd: key, lang: "nl" },
    order: { id: "ord_" + cust, status: "paid", transaction: "tran_" + cust, created_at: new Date().toISOString() },
    subscription: key.endsWith("once") ? null : { id: "sub_" + cust, status: "active", customer: { id: cust }, product: { id: product }, metadata: {},
      current_period_end_date: back(-30), created_at: back(0) } };
  const raw = JSON.stringify({ eventType: "checkout.completed", object: checkout });
  await W.fetch(new Request("https://plus.test/creem", { method: "POST", body: raw, headers: { "creem-signature": createHmac("sha256", SECRET).update(raw).digest("hex") } }), env);
  const c = await go("/api/claim", "POST", { session_id: id });
  if (ago) edit((r) => r.customer === cust, (r) => { r.paid_at -= ago * 86400; r.started -= ago * 86400; r.period_end -= ago * 86400; r.created -= ago * 86400; });
  return c.token;
};
const out = {};
let group;
const G = (name) => { group = out[name] = {}; ip = "9.9.9." + Object.keys(out).length; };
const eq = (name, got, want) => { group[name] = [got === undefined ? null : got, want]; };

G("off");
eq("no switch", (await go("/api/gift/check", "POST", { code: "x" }, null, noGift)).status, 503);
eq("GIFT off", (await go("/api/gift/redeem", "POST", {}, null, { ...env, GIFT: "off" })).status, 503);
eq("no key", (await go("/api/gift/check", "POST", {}, null, { ...env, GIFT_KEY: "" })).status, 503);
eq("no database", (await go("/api/gift/check", "POST", {}, null, { ...env, FREEDB: undefined })).status, 503);
eq("job off", (await make(1, "", noGift)).status, 503);
const c1 = await go("/config"), c0 = await go("/config", "GET", undefined, null, { ...noGift, FREE: "on" });
eq("config on, free tips stay off", [c1.gift, c1.free], [true, false]);
eq("config off, free tips stay on", [c0.gift, c0.free], [false, true]);

G("owner");
for (const tok of [null, "wrong", "job-token-abd"]) {
  eq("no codes with " + tok, [(await go("/api/job/gift", "POST", { count: 1 }, tok)).status, (await go("/api/job/gift", "GET", undefined, tok)).status,
    (await go("/api/job/gift/void", "POST", { batch: "x" }, tok)).status], [403, 403, 403]);
}
eq("bad counts", [(await make(0)).status, (await make(51)).status, (await make("3")).status, (await make(1.5)).status], [400, 400, 400, 400]);
const b = await make(3, "  <script>alert(1)</script>\n" + "é".repeat(80));
eq("shape", b.codes.every((c) => /^([2-9A-HJKMNP-TV-Z]{4}-){2}[2-9A-HJKMNP-TV-Z]{4}$/.test(c.code)), true);
eq("label cut at 60, one line", [[...b.label].length, /\n/.test(b.label)], [60, false]);
eq("same batch, same codes", (await go("/api/job/gift?batch=" + b.id, "GET", undefined, JOB)).codes, b.codes);
const big = await make(50);
eq("50 different codes", new Set(big.codes.map((c) => c.code)).size, 50);
eq("codes not stored", b.codes.some((c) => JSON.stringify(DB.sql.prepare("SELECT * FROM gift_codes").all()).includes(c.code.replace(/-/g, ""))), false);
await redeem(b.codes[0].code, "owner@example.nl");
eq("void", (await go("/api/job/gift/void", "POST", { batch: b.id }, JOB)).voided, 2);
eq("list", (await go("/api/job/gift", "GET", undefined, JOB)).batches.filter((x) => x.id === b.id).map((x) => [x.count, x.used, x.void]), [[3, 1, 2]]);
eq("void leaves the used one", (await go("/api/job/gift?batch=" + b.id, "GET", undefined, JOB)).codes.map((c) => c.status), ["used", "void", "void"]);
eq("unknown batch", [(await go("/api/job/gift?batch=000000000000", "GET", undefined, JOB)).status, (await go("/api/job/gift/void", "POST", { batch: "' OR 1" }, JOB)).status], [404, 404]);
eq("end of the month, two years on", [mod.giftValidUntil("2026-12-25"), mod.giftValidUntil("2026-02-28"), mod.giftValidUntil("2026-12-31")], ["2028-12-31", "2028-02-29", "2028-12-31"]);
const seen = {};
for (let i = 0; i < 1500; i++) for (const ch of await mod.giftCode("k", "b", i)) seen[ch] = (seen[ch] || 0) + 1;
eq("all characters about equally often", [Object.keys(seen).length, Math.min(...Object.values(seen)) > 480, Math.max(...Object.values(seen)) < 720], [30, true, true]);

G("typing");
const t1 = await one(), plain = t1.replace(/-/g, "");
for (const [n, v] of Object.entries({ lower: t1.toLowerCase(), "no dashes": plain, spaces: " " + plain.match(/.{3}/g).join(" ") + " ", "long dash": t1.replace(/-/g, "–") })) eq(n, (await check(v)).state, "open");
const other = plain.slice(0, 11) + (plain[11] === "A" ? "B" : "A");
eq("one wrong character", (await check(other)).state, "unknown");
eq("too short, empty, not text", [(await check(plain.slice(1))).state, (await check("")).state, (await check({ a: 1 })).state], ["unknown", "unknown", "unknown"]);
eq("not json", [(await go("/api/gift/check", "POST", "{")).status, (await go("/api/gift/check", "POST", "null")).status, (await go("/api/gift/check")).status], [400, 400, 404]);
const info = await check(t1);
eq("open tells giver and last day", [info.from, info.valid_until], ["Makelaar X", mod.giftValidUntil(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Amsterdam" }))]);

G("answers");
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Amsterdam" }), yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
const until = (id, d) => DB.sql.prepare("UPDATE gift_batches SET valid_until = ? WHERE id = ?").run(d, id);
const ex = await make(2); until(ex.id, today);
eq("last day works", [(await check(ex.codes[0].code)).state, (await redeem(ex.codes[0].code, "last@example.nl")).status], ["open", 200]);
until(ex.id, yesterday);
eq("the day after does not", [(await check(ex.codes[1].code)).state, await redeem(ex.codes[1].code, "late@example.nl")], ["expired", { status: 410, error: "gift_expired" }]);
eq("expired stays open in the table", (await go("/api/job/gift?batch=" + ex.id, "GET", undefined, JOB)).codes[1].status, "open");
eq("void", [(await check(b.codes[1].code)).state, await redeem(b.codes[1].code, "v@example.nl")], ["void", { status: 410, error: "gift_void" }]);
eq("used", [(await check(b.codes[0].code)).state, await redeem(b.codes[0].code, "someone@example.nl")], ["used", { status: 409, error: "gift_used" }]);
eq("unknown", await redeem("2222-2222-2222", "u@example.nl"), { status: 404, error: "gift_unknown" });
const t2 = await one();
eq("no terms, no or bad email", [(await redeem(t2, "x@example.nl", null, { consent: false })).error, (await redeem(t2, "")).error, (await redeem(t2, "nope")).error], ["consent", "bad_email", "bad_email"]);
eq("still open after those", (await check(t2)).state, "open");

G("new recipient");
mails.length = 0;
const code = await one(), n0 = recs(), r1 = await redeem(code, " New@Example.nl ");
eq("answer", [r1.error, r1.gift, r1.gift_from, r1.once, r1.plan, r1.interval, r1.provider, r1.emailed, days(r1.period_end)], [undefined, true, "Makelaar X", true, "plus", "year", "gift", true, 365]);
eq("nothing to refund", [r1.withdraw_until, r1.paid_at, r1.cancel_at_period_end], [null, null, true]);
eq("one record", recs() - n0, 1);
eq("link on screen works", (await go("/api/me", "GET", undefined, r1.token)).gift, true);
eq("link in the mail works", (await go("/api/me", "GET", undefined, tokenOf(mails[0]))).gift, true);
eq("mail", [mails.length, mails[0].to, /abonnement/.test(mails[0].text), /betaalt niets/.test(mails[0].text)], [1, ["new@example.nl"], false, true]);
eq("address stored as a hash only", JSON.stringify([...store]).includes("example.nl"), false);
eq("code not in KV, mail or log", [JSON.stringify([...store]), JSON.stringify(mails), logs.join()].some((x) => x.includes(code) || x.includes(code.replace(/-/g, ""))), false);
const again = await redeem(code, "new@example.nl");
eq("same person again: same year", [again.status, again.period_end, recs() - n0], [200, r1.period_end, 1]);
eq("someone else with the code within 10 minutes", await redeem(code, "thief@example.nl"), { status: 409, error: "gift_used" });
DB.sql.prepare("UPDATE gift_codes SET redeemed_at = redeemed_at - 601 WHERE sid IS NOT NULL").run();
eq("after 10 minutes also the same person", (await redeem(code, "new@example.nl")).error, "gift_used");
mails.length = 0;
await go("/api/resend", "POST", { email: "new@example.nl", lang: "en" });
eq("lost link mail in English", [mails.length, /ends by itself/.test(mails[0].text), /subscription/.test(mails[0].text)], [1, true, false]);
mailOk = false;
const typo = await redeem(await one(), "nomail@example.nl");
eq("mail down: link on screen, and says so", [typo.status, typo.emailed, !!typo.token], [200, false, true]);
mailOk = true;

G("same moment");
const race = await one(), n1 = recs();
const two = await Promise.all([redeem(race, "a1@example.nl"), redeem(race, "a2@example.nl")]);
eq("two people: one year", [two.map((x) => x.status).sort(), recs() - n1], [[200, 409], 1]);
const race2 = await one(), n2 = recs();
const twice = await Promise.all([redeem(race2, "b1@example.nl"), redeem(race2, "b1@example.nl")]);
eq("pressed twice: one year", [twice.map((x) => x.status), recs() - n2, days((await go("/api/me", "GET", undefined, twice[0].token)).period_end)], [[200, 200], 1, 365]);

G("retry");
const f1 = await one(), n3 = recs(); kvFails = 1;
eq("KV down", [(await redeem(f1, "r1@example.nl")).status, recs() - n3], [502, 0]);
eq("not for someone else", (await redeem(f1, "r2@example.nl")).error, "gift_used");
const fin = await redeem(f1, "r1@example.nl");
eq("finishes", [fin.status, days(fin.period_end), recs() - n3], [200, 365, 1]);
const f2 = await one(); kvFails = 1;
eq("added year, KV down", (await redeem(f2, "", fin.token)).status, 502);
const fin2 = await redeem(f2, "", fin.token), fin3 = await redeem(f2, "", fin.token);
eq("added once", [fin2.added, days(fin2.period_end), days(fin3.period_end), fin3.gift_years], [true, 730, 730, 2]);

G("recipients");
const g1 = await buy("plus_once", "bought", "bought@example.nl", 10), before = await go("/api/me", "GET", undefined, g1);
const add = await redeem(await one(), "", g1);
eq("bought year: 365 days on top", [add.status, days(add.period_end), "token" in add], [200, 720, false]);
eq("bought year: payment untouched", [add.gift, add.paid_at, add.withdraw_until, add.gift_from, add.gift_years], [false, before.paid_at, before.withdraw_until, "Makelaar X", 1]);
pay.length = 0;
const wd = await go("/api/withdraw", "POST", {}, g1);
eq("withdraw: money back, gift stays", [wd.refunded, days(wd.kept_until), pay.filter((x) => x.includes("/refunds") && x.includes("tran_bought")).length], [true, 355, 1]);
const left = await go("/api/me", "GET", undefined, g1);
eq("what is left is a gift", [left.gift, left.withdraw_until, left.paid_at], [true, null, null]);
eq("no second refund", [(await go("/api/withdraw", "POST", {}, g1)).status, pay.filter((x) => x.includes("/refunds")).length], [409, 1]);
const sub = await buy("plus_month", "monthly", "monthly@example.nl"), live = await buy("live_once", "live", "live@example.nl"), k = await one();
const s1 = await redeem(k, "", sub), l1 = await redeem(k, "", live);
eq("subscription", [s1.status, s1.error, !!s1.valid_until], [409, "has_subscription", true]);
eq("Plus Live", [l1.status, l1.error], [409, "has_live"]);
mails.length = 0;
const p1 = await redeem(k, "Monthly@example.nl"), p2 = await redeem(k, "monthly@example.nl");
eq("email with Plus, no link here", [p1.status, p1.error, p1.mailed, p1.token === undefined], [409, "has_plus", true, true]);
eq("one mail per 10 minutes, code not in it", [p2.mailed, mails.length, mails[0].text.includes("Cadeaucode?"), mails[0].text.includes(k)], [true, 1, true, false]);
eq("code still open after all of those", (await check(k)).state, "open");
eq("old link that no longer works: new year", (await redeem(k, "fresh@example.nl", "x".repeat(43))).status, 200);

G("gift record");
const gt = (await redeem(await one(), "rec@example.nl")).token;
pay.length = 0;
for (const p of ["portal", "cancel", "resume", "withdraw"]) eq(p, await go("/api/" + p, "POST", {}, gt), { status: 409, error: "gift_ends_by_itself" });
const stripeEnv = { ...env, CREEM_KEY: "", CREEM_WEBHOOK_SECRET: "", STRIPE_SECRET: "sk_test_x", STRIPE_WEBHOOK_SECRET: "w" };
eq("also with Stripe", (await go("/api/withdraw", "POST", {}, gt, stripeEnv)).status, 409);
eq("no payment service called", pay.length, 0);
const day = { m: 1, w: 15, imp: Array(24).fill(0.3), exp: Array(24).fill(0) };
await go("/api/plus", "PUT", { summary: { v: 1, days: [day], current: "unknown" }, lang: "nl" }, gt);
eq("daily job knows it is a gift", (await go("/api/job/subscribers", "GET", undefined, JOB)).subs.map((s) => [s.gift, s.once]), [[true, true]]);
const buyer = await buy("plus_once", "later", "rec@example.nl");             // bought a year while the gift ran
edit((r) => r.provider === "gift" && r.summary, (r) => { r.period_end = Math.floor(Date.now() / 1000) - 5; });
await go("/api/job/subscribers", "GET", undefined, JOB);
eq("deleted after its last day", (await go("/api/me", "GET", undefined, gt)).status, 401);
mails.length = 0;
await go("/api/resend", "POST", { email: "rec@example.nl" });
eq("the bought year keeps its lost-link mail", [mails.length, (await go("/api/me", "GET", undefined, buyer)).status], [1, 200]);

G("guessing");
const good = await one(), tries = [];
for (let i = 0; i < 25; i++) await check(good);
for (let i = 0; i < 21; i++) tries.push((await check("2345-6789-ABCD")).status);
eq("20 wrong an hour, right ones don't count", [tries.filter((x) => x === 200).length, tries[20]], [20, 429]);
eq("then redeem too", (await redeem(good, "g@example.nl")).status, 429);
ip = "8.8.8.8";
eq("other address fine", (await check(good)).state, "open");
eq("free tips have their own counter", [...store.keys()].some((x) => x.startsWith("fr:")), false);

G("cleanup");
const old = await make(2), keep = await make(1), shift = (y, d = 0) => { const x = new Date(Date.parse(today)); x.setUTCFullYear(x.getUTCFullYear() - y); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };
await redeem(old.codes[0].code, "old@example.nl");
until(old.id, shift(1, -1)); until(keep.id, shift(1));
const left2 = (id) => DB.sql.prepare("SELECT COUNT(*) AS n FROM gift_codes WHERE batch = ?").get(id).n;
await go("/api/job/subscribers", "GET", undefined, JOB, { ...env, GIFT: "off" });
eq("a year after the last day, also with gifts off", [left2(old.id), left2(keep.id), (await go("/api/job/gift?batch=" + old.id, "GET", undefined, JOB)).status], [0, 1, 404]);
DB.sql.prepare("UPDATE gift_codes SET redeemed_at = redeemed_at - 601 WHERE redeemed_at IS NOT NULL").run();
await go("/api/job/subscribers", "GET", undefined, JOB);
eq("who redeemed it goes too", DB.sql.prepare("SELECT COUNT(*) AS n FROM gift_codes WHERE who IS NOT NULL").get().n, 0);
eq("never set up: the job still works", (await go("/api/job/subscribers", "GET", undefined, JOB, { ...noGift, FREEDB: undefined })).status, 200);

G("device vault");
const BDB = d1(backup.SCHEMA), benv = { DB: BDB, PEPPER: "p", RESEND_KEY: "re", MAIL_FROM: "x@zontijd.nl", PLUS_API: "https://plus.test" };
const bgo = async (path, method, body, tok) => {
  const r = await backup.default.fetch(new Request("https://b.test" + path, { method, body: body && JSON.stringify(body), headers: { Origin: "https://zontijd.nl", ...(tok ? { Authorization: "Bearer " + tok } : {}) } }), benv);
  return { status: r.status, ...(await r.json()) };
};
mails.length = 0;
await bgo("/api/code", "POST", { email: "vault@example.nl" });
const login = await bgo("/api/login", "POST", { email: "vault@example.nl", code: (mails[0].text + mails[0].subject).match(/\b\d{6}\b/)[0] });
const vt = await redeem(await one(), "vault@example.nl"), l = await bgo("/api/plus", "POST", { token: vt.token }, login.token);
eq("limit goes away", [login.limit, l.plan, l.limit], [3, "plus", null]);
await redeem(await one(), "", vt.token);
const lv = await bgo("/api/plus", "POST", { token: vt.token }, login.token);
eq("second year is picked up", Math.round((lv.plus_until - l.plus_until) / 86400), 365);

process.stdout.write(JSON.stringify(out));
