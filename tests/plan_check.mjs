// Free / Plus for the device vault: the cloud keeps FREE_DEVICES devices for free (accounts that had more
// before keep them), Plus is checked with a fake Plus Worker, email reminders go out by the daily cron.
// Same stand-ins as backup_check.mjs (SQLite for D1, fake Resend). Prints one JSON object.
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [workerPath, clientPath] = process.argv.slice(2);
const worker = await import(pathToFileURL(workerPath).href);
const W = worker.default;

const sql = new DatabaseSync(":memory:");
for (const s of worker.SCHEMA) sql.exec(s);
const norm = (v) => (v === undefined ? null : v);
function stmt(q, args = []) {
  return { q, args, bind: (...a) => stmt(q, a.map(norm)),
    first: async () => sql.prepare(q).get(...args) || null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => { sql.prepare(q).run(...args); return { success: true }; } };
}
const DB = { prepare: (q) => stmt(q), batch: async (list) => {
  sql.exec("BEGIN");
  try { for (const s of list) sql.prepare(s.q).run(...s.args); sql.exec("COMMIT"); } catch (e) { sql.exec("ROLLBACK"); throw e; }
  return list.map(() => ({ success: true }));
} };
const PLUS = "https://zontijd-plus.example.workers.dev";
const API = "https://zontijd-backup.example.workers.dev";
const env = { DB, PEPPER: "pepper-test", RESEND_KEY: "re_test", MAIL_FROM: "ZonTijd <kluis@zontijd.nl>", PLUS_API: PLUS, SELF: API };

// Plus Worker stand-in: token "plus-good-..." is active Plus, "live-good-..." Plus Live, else unknown.
const plusEnd = Math.floor(Date.now() / 1000) + 40 * 86400;
let plusStatus = "active";
const mails = [], plusCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === "https://api.resend.com/emails") { mails.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
  if (u.endsWith("assets/backup.json")) return new Response(JSON.stringify({ api: API }), { status: 200 });
  if (u === PLUS + "/api/me") {
    const tok = new Headers(init.headers).get("Authorization").slice(7);
    plusCalls.push(tok);
    if (!/^(plus|live)-good-/.test(tok)) return new Response(JSON.stringify({ error: "unknown_link" }), { status: 401 });
    return new Response(JSON.stringify({ status: plusStatus, plan: tok.startsWith("live") ? "live" : "plus", period_end: plusEnd }), { status: 200 });
  }
  if (u.startsWith(API)) {
    const headers = new Headers(init.headers || {});
    headers.set("Origin", "https://zontijd.nl");
    if (typeof init.body === "string") headers.set("Content-Length", String(Buffer.byteLength(init.body)));
    return W.fetch(new Request(u, { method: init.method || "GET", headers, body: init.body }), env);
  }
  return realFetch(url, init);
};

const store = new Map();
globalThis.window = globalThis;
globalThis.document = { documentElement: { dataset: { base: "../" } }, addEventListener() {} };
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
let plusToken = "";
globalThis.ZTPlus = { token: () => plusToken, config: async () => ({ show: false }) };
new Function(readFileSync(clientPath, "utf8"))();
const ZB = globalThis.ZB;
const out = {};
const err = async (p) => { try { await p; return null; } catch (e) { return e.code || e.message; } };
const vault = (n) => ({ v: 1, vault: { devices: Array.from({ length: n }, (_, i) => ({ id: (0x10000000 + i).toString(16), name: "D" + i })) } });

async function logIn(email) {
  store.delete("zt-backup");
  sql.exec("UPDATE codes SET last = last - 100");
  await ZB.sendCode(email, "nl");
  const code = /(\d{6})/.exec(mails[mails.length - 1].text)[1];
  const b = await ZB.login(email, code);
  await ZB.checkCode(ZB.newCode());
  return b;
}

out.config = await ZB.config();
out.free_default = worker.FREE_DEVICES;

// A new free account: 3 devices fit, a 4th doesn't, and the browser is told why.
const first = await logIn("new@example.com");
out.new_plan = first.plan;
out.new_limit = first.limit;
const v3 = await ZB.putJSON("m-vault", vault(3), 0, 3);
out.three_ok = v3.ver;
out.four = await err(ZB.putJSON("m-vault", vault(4), v3.ver, 4));
out.listed = await ZB.list();

// An account that already had a vault before the limit (no plans row): it keeps room for what it had.
await logIn("old@example.com");
const oldUid = sql.prepare("SELECT uid FROM users ORDER BY created DESC, rowid DESC LIMIT 1").get().uid;
const v7 = await ZB.putJSON("m-vault", vault(7), 0);                    // an old page: no device count sent
sql.prepare("DELETE FROM plans WHERE uid = ?").run(oldUid);             // as before this change
out.old_seven = (await ZB.putJSON("m-vault", vault(7), v7.ver, 7)).ver;
out.old_allow = sql.prepare("SELECT allow FROM plans WHERE uid = ?").get(oldUid).allow;
out.old_eight = await err(ZB.putJSON("m-vault", vault(8), 2, 8));
out.old_six = (await ZB.putJSON("m-vault", vault(6), 2, 6)).ver;
out.old_seven_again = (await ZB.putJSON("m-vault", vault(7), 3, 7)).ver;
out.old_limit = (await ZB.list()).limit;

// Plus: an unknown link is refused; a good one lifts the limit and the space; the link isn't stored.
await logIn("plus@example.com");
const plusUid = sql.prepare("SELECT uid FROM users ORDER BY rowid DESC LIMIT 1").get().uid;
plusToken = "nope-" + "x".repeat(30);
out.plus_bad = await err(ZB.linkPlus(true));
plusToken = "plus-good-" + "y".repeat(30);
const linked = await ZB.linkPlus(true);
out.plus_plan = linked.plan;
out.plus_limit = linked.limit;
out.plus_quota_mb = Math.round(linked.quota / 1048576);
out.plus_ten = (await ZB.putJSON("m-vault", vault(10), 0, 10)).ver;
out.token_not_stored = !JSON.stringify(sql.prepare("SELECT * FROM plans").all()).includes("good");
out.linkplus_once = (await ZB.linkPlus()) === null;                     // not again today, quietly

// Email reminders: only for Plus, only to the login address, cron sends what is due once.
const today = new Date();
const iso = (days) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + days)).toISOString().slice(0, 10);
const items = [
  { id: "10000000", k: "warranty", d: iso(30), n: "Remeha ketel", b: "papers" },
  { id: "10000001", k: "service", d: iso(10), n: "WTW <b>unit</b>" },
  { id: "10000002", k: "warranty", d: iso(200), n: "Later" },
  { id: "zzz", k: "warranty", d: iso(5), n: "bad id" },
];
const on = await ZB.reminders(items);
out.rem_on = on;
out.rem_wrong_email = (await W.fetch(new Request(API + "/api/reminders", { method: "PUT",
  headers: { Authorization: "Bearer " + JSON.parse(store.get("zt-backup")).token, "Content-Type": "application/json" },
  body: JSON.stringify({ email: "someone@else.com", items }) }), env)).status;
const before = mails.length;
out.cron_sent = await worker.sendReminders(env);
const m = mails[mails.length - 1];
out.rem_mail = { to: m.to[0], subject: m.subject, has_both: /Remeha/.test(m.text) && /WTW/.test(m.text), later: /Later/.test(m.text),
  stop: /\/stop\?u=[0-9a-f]{40}&s=[0-9a-f]{32}/.test(m.text), unsub: !!(m.headers && m.headers["List-Unsubscribe"]), no_html: !/<b>/.test(m.text) };
out.cron_again = await worker.sendReminders(env);
out.mails_new = mails.length - before;
// "Has the shop replied?" and "ask your street": their own days, once each.
{
  const mk = (k, d) => [{ id: "a1b2c3d4", k, d, n: "Ketel" }], add = (n) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
  const run = (k, off) => { const sent = [], days = []; for (let n = 0; n < 120; n++) { const due = worker.dueToday(mk(k, add(off)), sent, add(n)); due.forEach((x) => { sent.push(x.key); days.push(off - n); }); } return days; };
  out.nudges = { claim: run("claim", 14), street: run("street", 90), street_late: run("street", 45), service: run("service", 90), warranty: run("warranty", 100),
    claim_missed: worker.dueToday(mk("claim", add(0)), [], add(7)).length, claim_old: worker.dueToday(mk("claim", add(0)), [], add(8)).length,
    street_soon: worker.dueToday(mk("street", add(30)), [], add(0)).length };
  const text = (k, off, lang) => worker.reminderText(worker.dueToday(mk(k, add(off)), [], add(0)), lang, "https://zontijd.nl", "STOP");
  out.nudge_text = ["claim", "street"].map((k) => ["nl", "en"].map((l) => { const m = text(k, k === "claim" ? 0 : 60, l); return m.subject + "\n" + m.text; }));
  out.clean = worker.cleanItems([{ id: "a1b2c3d4", k: "claim", d: "2027-01-01", n: "Ketel", shop: "Witgoed", fault: "lekt", serial: "SN1", b: "papers" }]);
}
{
  const run = (left, lastDay = -10) => {                                  // the mails for one date, day by day
    let sent = []; const got = [];
    for (let l = left; l >= lastDay; l--) for (const d of worker.dueToday([{ id: "a1b2c3d4", k: "replace", d: "2027-12-01" }], sent, new Date(Date.UTC(2027, 11, 1 - l)).toISOString().slice(0, 10))) { sent.push(d.key); got.push(d.left); }
    return got;
  };
  const mail = (l, more = []) => worker.reminderText([{ item: { id: "a1b2c3d4", k: "replace", d: "2027-12-01", n: "Ketel" }, left: 180 }, ...more], l, "https://zontijd.nl", "STOP");
  const service = { item: { id: "a1b2c3d4", k: "service", d: "2027-12-01", n: "Ketel" }, left: 30 };
  out.replace = { early: run(200), late: run(100), day_before: run(1), on_the_day: run(0), passed: run(-1), nl: mail("nl"), en: mail("en"), mixed: mail("nl", [service]).text,
    kinds: (await (await W.fetch(new Request(API + "/config"), env)).json()).kinds };
}
{
  const it = { id: "00000000", k: "homecheck", d: "2027-12-25", n: "" }, day = (n) => new Date(Date.UTC(2027, 11, 25 + n)).toISOString().slice(0, 10);
  const sent = [], days = [];
  for (let n = -200; n <= 20; n++) for (const d of worker.dueToday([it], sent, day(n))) { sent.push(d.key); days.push(n); }
  const mail = (l, more = []) => worker.reminderText([{ item: it, left: 0 }, ...more], l, "https://zontijd.nl", "STOP");
  out.homecheck = { days, missed: worker.dueToday([it], [], day(7)).length, old: worker.dueToday([it], [], day(8)).length, nl: mail("nl"), en: mail("en"),
    mixed: mail("nl", [{ item: { id: "a1b2c3d4", k: "service", d: "2027-12-25", n: "Ketel" }, left: 0 }]).text,
    clean: worker.cleanItems([{ ...it, answers: { rcd: "todo" }, address: "x" }, { ...it, id: "a1b2c3d4" }, { ...it, k: "service" }]) };
}
out.due_steps = worker.dueToday([{ id: "a", k: "warranty", d: "2027-04-01" }], [], "2027-01-01").map((d) => d.w);
out.due_late = worker.dueToday([{ id: "a", k: "service", d: "2027-01-01" }], [], "2027-01-03").map((d) => d.w);
out.due_old = worker.dueToday([{ id: "a", k: "service", d: "2026-12-01" }], [], "2027-01-03").length;

// Stop link: GET asks, POST stops and deletes the address.
const stopUrl = /(https:\S+\/stop\?\S+)/.exec(m.text)[1];
out.stop_get = (await W.fetch(new Request(stopUrl), env)).status;
out.still_there = sql.prepare("SELECT COUNT(*) AS n FROM reminders").get().n;
out.stop_post = (await W.fetch(new Request(stopUrl, { method: "POST", body: "List-Unsubscribe=One-Click" }), env)).status;
out.after_stop = sql.prepare("SELECT COUNT(*) AS n FROM reminders").get().n;
out.bad_stop = (await W.fetch(new Request(API + `/stop?u=${plusUid}&s=${"0".repeat(32)}`, { method: "POST" }), env)).status;

// Plus ends: one last note, the address goes, and the free limit is back (devices stay in the cloud).
await ZB.reminders(items);
sql.prepare("UPDATE plans SET plus_until = 1 WHERE uid = ?").run(plusUid);
const n0 = mails.length;
await worker.sendReminders(env);
out.ended_mail = mails.length - n0 === 1 && /gestopt|stopped/.test(mails[mails.length - 1].subject);
out.ended_deleted = sql.prepare("SELECT COUNT(*) AS n FROM reminders").get().n;
out.ended_limit = await err(ZB.putJSON("m-vault", vault(11), 1, 11));
out.ended_kept = sql.prepare("SELECT COUNT(*) AS n FROM objects WHERE uid = ? AND name = 'm-vault'").get(plusUid).n;
out.free_reminders = await err(ZB.reminders(items));
plusStatus = "canceled";
out.cancelled_link = await err(ZB.linkPlus(true));

// Plus Live counts as Plus too.
plusStatus = "active";
plusToken = "live-good-" + "z".repeat(30);
out.live_plan = (await ZB.linkPlus(true)).plan;

// The whole database has a ceiling (D1 free plan).
env.DB_MB = "0.0001";
out.db_full = await err(ZB.putJSON("m-vault", vault(12), 1, 12));
delete env.DB_MB;

// Deleting the account removes the plan row and reminders too.
await ZB.reminders(items);
await ZB.deleteAll();
out.deleted = ["plans", "reminders"].map((t) => sql.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE uid = ?`).get(plusUid).n);

// No Plus Worker set: nobody can link Plus; the config says so.
delete env.PLUS_API;
out.cfg_no_plus = (await (await W.fetch(new Request(API + "/config"), env)).json()).plus;

console.log(JSON.stringify(out));
