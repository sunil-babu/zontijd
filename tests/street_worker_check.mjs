// Runs Straatdeal in plus_worker.js against a fake KV, real SQLite standing in for D1, and a fake Resend.
// Prints {group: {check: [got, wanted]}}, compared by test_straatdeal.py.
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const mod = await import(pathToFileURL(process.argv[2]).href), W = mod.default;
let queries = 0;
function d1(schema) {
  const sql = new DatabaseSync(":memory:");
  for (const q of schema) sql.exec(q);
  const stmt = (q, args = []) => ({ q, args, bind: (...a) => stmt(q, a.map((v) => (v === undefined ? null : v))),
    first: async () => { queries++; const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
    all: async () => { queries++; return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    run: async () => { queries++; sql.prepare(q).run(...args); return { success: true }; } });
  return { sql, prepare: (q) => stmt(q), batch: async (list) => {
    queries += list.length; sql.exec("BEGIN");
    try { for (const x of list) sql.prepare(x.q).run(...x.args); sql.exec("COMMIT"); } catch (e) { sql.exec("ROLLBACK"); throw e; }
    return list.map(() => ({ success: true }));
  } };
}
let DB, store, env, mails, owner, mailOk, ip, clock = Date.UTC(2027, 1, 1, 11);
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [clock])); } static now() { return clock; } };
const later = (days) => { clock += days * 86400000; }, day = (n) => new RealDate(clock + n * 86400000).toISOString().slice(0, 10);
const JOB = "job-token-abc", logs = [];
console.log = (...a) => logs.push(a.join(" "));
globalThis.fetch = async (url, init = {}) => {
  queries++;
  const b = JSON.parse(init.body || "{}");
  if (String(url) === "https://api.resend.com/emails") { if (!mailOk(b)) return new Response("{}", { status: 500 }); mails.push(b); return new Response("{}"); }
  if (String(url) === "https://ntfy.sh/") { owner.push(b); return new Response("{}"); }
  throw new Error("unexpected " + url);
};
const out = {};
let group;
const G = (name) => {
  group = out[name] = {}; DB = d1([...mod.FREE_SCHEMA, ...mod.GIFT_SCHEMA, ...mod.STREET_SCHEMA]); store = new Map(); mails = []; owner = []; mailOk = () => true; ip = 0;
  const KV = { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) };
  env = { PLUS: KV, FREEDB: DB, CREEM_KEY: "creem_test_x", CREEM_WEBHOOK_SECRET: "x", JOB_TOKEN: JOB, RESEND_KEY: "re_x", MAIL_FROM: "ZonTijd <plus@zontijd.nl>", STREET: "on", OWNER_TOPIC: "owner-topic" };
};
const eq = (name, got, want) => { group[name] = [got === undefined ? null : got, want]; };
let most = 0;
const go = async (path, method = "GET", body, tok, e = env, from) => {
  queries = 0;
  const r = await W.fetch(new Request("https://plus.test" + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "CF-Connecting-IP": from || "10.0.0." + ++ip, Origin: "https://zontijd.nl", "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) } }), e);
  most = Math.max(most, queries);
  const b = await r.json().catch(() => ({}));
  return { ...b, state_: b.status, status: r.status };
};
const job = (path, body) => go("/api/job/street" + path, body === undefined ? "GET" : "POST", body, JOB);
const DEAL = { service: "goot", contractor: "Voorbeeld Goten", contact: "06 00000000", kvk: "12345678", checked: null, area: ["2151", "2152"], p1: 8900, p3: 7500, p6: 5900,
  what_nl: "Goot voor en achter", what_en: "Gutter front and back", not_nl: "Dak hoger dan 8 meter", not_en: "Roof over 8 metres", min_homes: 3, valid_until: "2027-12-31", fee: 0 };
const deal = async (more = {}) => (await job("/deal", { ...DEAL, ...more })).deal;
const join = (d, nr, more = {}) => go("/api/street/join", "POST", { deal: d.id, name: "Buur " + nr, email: `buur${nr}@example.nl`, postcode: "2151 AB", nr: String(nr), lang: "nl", consent: true, ...more });
const tok = (m) => m.text.match(/straatdeal\/#([0-9a-f]{32}\.[0-9a-f]{40})/)[1];
const confirm = (t) => go("/api/street/confirm", "POST", {}, t);
const enter = async (d, nr, more) => { await join(d, nr, more); const t = tok(mails.at(-1)); return { t, ...(await confirm(t)) }; };
const fill = async (d, n, first = 1, more) => { const r = []; for (let i = 0; i < n; i++) r.push(await enter(d, first + i, more)); return r; };
const me = (t) => go("/api/street/me", "GET", undefined, t);
const say = (t, answer, v) => go("/api/street/me", "PUT", { answer, price: v.group.price, day: v.group.day }, t);
const subjects = (from = 0) => mails.slice(from).map((m) => m.subject);
const rows = (q) => DB.sql.prepare(q).all().map((r) => ({ ...r }));

G("off");
for (const s of [undefined, "off", "yes"]) eq("closed when STREET is " + s, [(await go("/api/street/deals", "GET", undefined, null, { ...env, STREET: s })).status, (await go("/config", "GET", undefined, null, { ...env, STREET: s })).street], [503, "off"]);
eq("test mode is told to the page", (await go("/config", "GET", undefined, null, { ...env, STREET: "test" })).street, "test");
eq("no mail service, no street", (await go("/api/street/deals", "GET", undefined, null, { ...env, RESEND_KEY: "" })).status, 503);
eq("owner side off too", (await go("/api/job/street/run", "POST", {}, JOB, { ...env, STREET: "off" })).status, 503);
eq("gifts and tips stay off", [(await go("/config")).gift, (await go("/config")).free], [false, false]);

G("owner");
eq("needs the job token", [(await go("/api/job/street", "GET", undefined, "x")).status, (await go("/api/job/street/deal", "POST", DEAL)).status], [403, 403]);
for (const [k, v] of Object.entries({ service: "schilder", contractor: "", contact: " ", kvk: "123", area: ["21"], p3: 9000, p6: 0, p1: 89.5, min_homes: 0, valid_until: "2027-02-30", checked: "2028-01-01", fee: -1, not_nl: "" }))
  eq("refuses a wrong " + k, (await job("/deal", { ...DEAL, [k]: v })).status, 400);
const od = await deal({ fee: 500 });
const pub = (await go("/api/street/deals")).deals;
eq("the page sees that he pays, not how much", [pub.length, pub[0].paid, "fee" in pub[0]], [1, true, false]);

G("counting");
let d = await deal();
eq("nobody yet", [(await go("/api/street/find", "POST", { deal: d.id, postcode: "2151ab" })).homes, (await go("/api/street/find", "POST", { deal: d.id, postcode: "2151ab" })).group], [0, null]);
await join(d, 1);
eq("not confirmed does not count", (await go("/api/street/find", "POST", { deal: d.id, postcode: "2151AB" })).homes, 0);
eq("first mail has nothing the visitor typed", /Buur|2151/.test(mails[0].text + mails[0].subject), false);
const one = await confirm(tok(mails[0]));
eq("confirmed counts", [one.state_, one.group.homes, one.group.status], ["joined", 1, "open"]);
eq("confirming twice changes nothing", (await confirm(tok(mails[0]))).group.homes, 1);
eq("the same street finds the group", [(await go("/api/street/find", "POST", { deal: d.id, postcode: "2151AB" })).group, (await go("/api/street/find", "POST", { deal: d.id, postcode: "2151AB" })).state], [one.group.id, "open"]);
eq("another postcode does not, without the link", (await go("/api/street/find", "POST", { deal: d.id, postcode: "2151AC" })).group, null);
const across = await enter(d, 2, { postcode: "2151 AC", group: one.group.id });
eq("the other side of the street joins with the link", [across.group.id === one.group.id, across.group.homes], [true, 2]);
const twin = await enter(d, 1, { email: "partner@example.nl", nr: "1" });
eq("the same address counts once", [twin.state_, twin.group.homes], ["joined", 2]);
eq("also typed differently", (await enter(d, 1, { email: "kind@example.nl", postcode: "2151ab", nr: " 1 " })).group.homes, 2);
eq("1A is another home", (await enter(d, 1, { email: "a@example.nl", nr: "1-a" })).group.homes, 3);
const n0 = mails.length, twice = await join(d, 9, { email: "buur1@example.nl" });
eq("joining again: same answer, one address each", [twice.status, twice.ok, rows("SELECT COUNT(*) AS n FROM street_homes WHERE email = 'buur1@example.nl'")[0].n], [200, true, 1]);
later(1); await join(d, 9, { email: "buur1@example.nl" });
eq("and mails the link", subjects(n0), ["Je link voor de Straatdeal"]);
eq("one group", rows("SELECT COUNT(*) AS n FROM street_groups")[0].n, 1);
const far = await go("/api/street/find", "POST", { group: one.group.id, postcode: "2152 ZZ" });
eq("a link from another part of town", [far.state, far.group], ["far", null]);
eq("outside the area", (await go("/api/street/find", "POST", { deal: d.id, postcode: "1011AB" })).error, "not_here");
eq("a shared link before typing", [(await go("/api/street/find", "POST", { group: one.group.id.toUpperCase() })).homes, (await go("/api/street/find", "POST", { group: "zzzzzz" })).status], [3, 404]);
const pubText = JSON.stringify([await go("/api/street/find", "POST", { group: one.group.id }), await go("/api/street/deals")]);
eq("neighbours see no names or addresses", /Buur|example\.nl|2151A/.test(pubText), false);

G("wrong input");
d = await deal();
for (const [k, v, e] of [["postcode", "0151AB", "bad_postcode"], ["postcode", "2151", "bad_postcode"], ["nr", "abc", "bad_number"], ["name", " ", "bad_name"], ["email", "a@b", "bad_email"], ["phone", "<b>12345678", "bad_phone"], ["consent", false, "consent"]])
  eq(k + " " + v, (await join(d, 1, { [k]: v })).error, e);
eq("nothing stored, nothing mailed", [rows("SELECT COUNT(*) AS n FROM street_homes")[0].n, mails.length], [0, 0]);
eq("wrong links", [(await confirm("0".repeat(32) + "." + "0".repeat(40))).status, (await me("x")).status, (await go("/api/street/me")).status], [404, 404, 404]);
let last; for (let i = 0; i < 11; i++) last = await go("/api/street/join", "POST", { deal: d.id, name: "x", email: `m${i}@example.nl`, postcode: "2151AB", nr: String(i + 1), consent: true }, null, env, "7.7.7.7");
eq("too many sign-ups from one connection", last.status, 429);
for (let i = 0; i < 21; i++) last = await go("/api/street/find", "POST", { group: "aaaaaa" }, null, env, "8.8.8.8");
eq("guessing group codes stops", last.status, 429);
mailOk = () => false;
eq("no mail, no promise", (await join(d, 77)).status, 502);
mailOk = () => true;
eq("and trying again works at once", (await join(d, 77)).status, 200);

G("prices");
eq("tiers", [0, 1, 2, 3, 5, 6, 7].map(mod.streetTier), ["p1", "p1", "p1", "p3", "p3", "p6", "p6"]);
eq("euros", [mod.streetEuro(8900, "nl"), mod.streetEuro(6950, "nl"), mod.streetEuro(6950, "en")], ["€ 89", "€ 69,50", "€69.50"]);

G("it goes ahead");
d = await deal();
let H = await fill(d, 5);
eq("the owner hears it once, without names", [owner.length, /Buur|2151/.test(JSON.stringify(owner)), owner[0].title], [1, false, "ZonTijd Straatdeal"]);
const g1 = H[0].group.id;
eq("a day too soon", (await job("/date", { group: g1, day: day(5) })).error, "bad_day");
eq("no list before the day is set", (await job("/export?group=" + g1)).status, 409);
let n = mails.length;
const asked = await job("/date", { group: g1, day: day(14), slot: "09:00-13:00" });
eq("asked", [asked.homes, asked.price, asked.mail.sent, asked.mail.left], [5, 7500, 5, 0]);
eq("the mail has the same price as the page", [mails.at(-1).text.includes("€ 75 per huis"), (await me(H[0].t)).group.price], [true, 7500]);
eq("proposing twice", (await job("/date", { group: g1, day: day(14) })).status, 409);
let v = await me(H[0].t);
eq("new neighbours go to a new group", [(await go("/api/street/find", "POST", { group: g1, postcode: "2151AB" })).state, (await enter(d, 50, { group: g1 })).group.id === g1], ["dated", false]);
eq("yes to an old price", (await go("/api/street/me", "PUT", { answer: "yes", price: 5900, day: v.group.day }, H[0].t)).status, 409);
for (const i of [0, 1, 2]) await say(H[i].t, "yes", v);
await say(H[2].t, "no", v); await say(H[2].t, "yes", v);
await say(H[3].t, "no", v);
n = mails.length;
eq("nothing happens before the answer day is over", (await job("/run", {})).set, 0);
later(6);
eq("set", (({ set, changed, off, mail }) => [set, changed, off, mail.left])(await job("/run", {})), [1, 0, 0, 0]);
eq("three go, one was late, the no hears nothing", subjects(n).sort(), ["Het gaat door: dakgoten schoonmaken", "Het gaat door: dakgoten schoonmaken", "Het gaat door: dakgoten schoonmaken", "Je doet deze keer niet mee"]);
const list = await job("/export?group=" + g1);
eq("the contractor's list: only who said yes", list.homes.map((h) => h.nr), ["1", "2", "3"]);
eq("running again mails nobody", (await job("/run", {})).mail.sent, 0);
eq("too late to change", (await say(H[0].t, "no", v)).status, 409);
eq("not done before the day", (await job("/done", { group: g1 })).status, 409);
later(10);
eq("more homes than said yes", (await job("/done", { group: g1, homes: 4 })).error, "bad_count");
eq("done", (({ homes, fee, total }) => [homes, fee, total])(await job("/done", { group: g1, homes: 3 })), [3, 0, 0]);
later(61); await job("/run", {});
eq("60 days later the names are gone, the group's numbers stay", [rows("SELECT COUNT(*) AS n FROM street_homes WHERE grp = '" + g1 + "'")[0].n, rows("SELECT homes_done AS n FROM street_groups WHERE id = '" + g1 + "'")[0].n], [0, 3]);

G("fewer homes, higher price");
d = await deal();
H = await fill(d, 7);
eq("7 homes: lowest price", (await job("/date", { group: H[0].group.id, day: day(20) })).price, 5900);
v = await me(H[0].t);
for (const i of [0, 1, 2, 3]) await say(H[i].t, "yes", v);
later(6); n = mails.length;
eq("4 yes: asked again", (await job("/run", {})).changed, 1);
eq("nobody is bound to the new price", [subjects(n).filter((x) => x.startsWith("De prijs verandert")).length, (await me(H[0].t)).state_, (await me(H[0].t)).group.price], [4, "asked", 7500]);
eq("still no list", (await job("/export?group=" + H[0].group.id)).status, 409);
v = await me(H[0].t);
for (const i of [0, 1, 2]) await say(H[i].t, "yes", v);
later(4);
eq("then it is set", [(await job("/run", {})).set, (await job("/export?group=" + H[0].group.id)).homes.length], [1, 3]);

G("too few");
d = await deal();
H = await fill(d, 2);
eq("no date with 2 of 3", (await job("/date", { group: H[0].group.id, day: day(14) })).error, "too_few");
H.push(await enter(d, 3));
await job("/date", { group: H[0].group.id, day: day(14) });
v = await me(H[0].t);
await say(H[0].t, "yes", v); await go("/api/street/me", "DELETE", undefined, H[1].t);
eq("stopped = deleted", [(await me(H[1].t)).status, rows("SELECT COUNT(*) AS n FROM street_homes")[0].n], [404, 2]);
later(6); n = mails.length;
eq("the date is off", [(await job("/run", {})).off, subjects(n)], [1, ["De datum gaat niet door", "De datum gaat niet door"]]);
eq("back to waiting", [(await me(H[0].t)).state_, (await me(H[0].t)).group.status, (await me(H[0].t)).group.price], ["joined", "open", null]);
later(60); n = mails.length; await job("/run", {});
eq("after 60 days everyone hears that it stopped", [subjects(n), (await me(H[0].t)).group.status], [["De Straatdeal is gestopt", "De Straatdeal is gestopt"], "closed"]);
later(61); await job("/run", {});
eq("and is forgotten", rows("SELECT COUNT(*) AS n FROM street_homes")[0].n, 0);

G("stopping");
d = await deal();
H = await fill(d, 3); await join(d, 40);
n = mails.length; await job("/close", { id: d.id });
eq("offer closed: who joined hears it", subjects(n), ["De Straatdeal is gestopt", "De Straatdeal is gestopt", "De Straatdeal is gestopt"]);
eq("nobody can join or confirm", [(await join(d, 41)).status, (await confirm(tok(mails[3]))).status, (await go("/api/street/deals")).deals.length], [410, 410, 0]);
later(8); await job("/run", {});
eq("unconfirmed goes after 7 days", rows("SELECT COUNT(*) AS n FROM street_homes WHERE status = 'pending'")[0].n, 0);
d = await deal(); H = await fill(d, 3, 60); await job("/date", { group: H[0].group.id, day: day(14) }); v = await me(H[0].t);
for (const h of H) await say(h.t, "yes", v);
later(6); await job("/run", {}); n = mails.length;
await job("/close", { id: H[0].group.id });
eq("the contractor can't come", [subjects(n).length, subjects(n)[0], (await job("/export?group=" + H[0].group.id)).status], [3, "De afspraak gaat niet door", 409]);
d = await deal({ valid_until: day(10) }); H = await fill(d, 1, 80);
later(11); n = mails.length; await job("/run", {});
eq("an offer that ran out", [subjects(n), (await join(d, 81)).status], [["De Straatdeal is gestopt"], 410]);

G("mail trouble");
d = await deal(); H = await fill(d, 3);
mailOk = (b) => b.to[0] !== "buur1@example.nl"; n = mails.length;
eq("one address fails", (({ sent, failed, left }) => [sent, failed, left])((await job("/date", { group: H[0].group.id, day: day(14) })).mail), [2, 1, 1]);
mailOk = () => true;
eq("it goes out with the next run, the others get nothing twice", [(await job("/run", {})).mail.sent, mails.length - n], [1, 3]);

G("many homes");
d = await deal(); H = await fill(d, 25);
n = mails.length; most = 0;
let r = await job("/date", { group: H[0].group.id, day: day(14) }), calls = 1;
while (r.mail ? r.mail.left : r.more) { r = await job("/run", {}); calls++; if (calls > 9) break; }
eq("everyone gets one mail", [mails.length - n, new Set(mails.slice(n).map((m) => m.to[0])).size, calls], [25, 25, 3]);
eq("within the limits of the free plan", most < 50, true);

G("english and details");
d = await deal();
await join(d, 5, { lang: "en", name: "  <b>Ann</b>\n", phone: "06-12345678", message: "12 panels" });
v = await confirm(tok(mails.at(-1)));
eq("english mail", mails.at(-1).subject, "Confirm that you want to join the street deal");
eq("kept as typed, on one line", [v.name, v.phone, v.message], ["<b>Ann</b>", "06-12345678", "12 panels"]);
eq("change", (await go("/api/street/me", "PUT", { phone: "" }, tok(mails.at(-1)))).phone, "");
eq("nothing personal in the log", logs.some((x) => /Buur|example\.nl|2151/.test(x)), false);
for (const k of ["confirm", "link", "date", "again", "set", "late", "nodate", "few", "cancel", "gone"]) for (const l of ["nl", "en"]) {
  const m = mod.streetMailText(k, DEAL, { price: 7500, day: "2027-03-12", slot: "", answer_by: "2027-03-05" }, "https://x/#1", l);
  if (/undefined|null|NaN/.test(m.subject + m.text) || !m.text.includes("https://x/#1")) eq(k + " " + l, m, "a complete mail");
}
process.stdout.write(JSON.stringify(out));
