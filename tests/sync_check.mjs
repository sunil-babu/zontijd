// Several simulated browsers sync one device list through the real backup_worker.js: sync.js + vault.js + backup.js,
// each browser with its own storage. "Old" browsers follow the rules of the script from before 26 December 2026.
// Prints {case: [what was wrong, ...]} as JSON (used by test_backup.py).
import { pathToFileURL, fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const V = require(path.join(root, "web/apparaten/vault.js")), S = require(path.join(root, "web/apparaten/sync.js"));
const worker = await import(pathToFileURL(path.join(root, "backup_worker.js")).href);
const client = readFileSync(path.join(root, "web/assets/backup.js"), "utf8");
const API = "https://zontijd-backup.example.workers.dev";
const copy = (v) => JSON.parse(JSON.stringify(v));

// ---- one account: a database, a mailbox and any number of browsers
function account({ quota = "50" } = {}) {
  const sql = new DatabaseSync(":memory:"), mails = [], norm = (v) => (v === undefined ? null : v);
  for (const s of worker.SCHEMA) sql.exec(s);
  const stmt = (q, args = []) => ({ q, args, bind: (...a) => stmt(q, a.map(norm)), first: async () => sql.prepare(q).get(...args) || null,
    all: async () => ({ results: sql.prepare(q).all(...args) }), run: async () => { sql.prepare(q).run(...args); return { success: true }; } });
  const DB = { prepare: (q) => stmt(q), batch: async (l) => { for (const s of l) sql.prepare(s.q).run(...s.args); return l.map(() => ({ success: true })); } };
  const env = { DB, PEPPER: "p", RESEND_KEY: "r", MAIL_FROM: "x <x@zontijd.nl>", QUOTA_MB: quota, MAX_MB: "5" };
  let code = null;
  const acc = { sql, hook: null, puts: 0 };
  async function fetch(url, init = {}) {
    const u = String(url);
    if (u === "https://api.resend.com/emails") { mails.push(JSON.parse(init.body)); return new Response("{}"); }
    if (u.endsWith("assets/backup.json")) return new Response(JSON.stringify({ api: API }));
    const h = new Headers(init.headers || {}); h.set("Origin", "https://zontijd.nl");
    if (init.method === "PUT") acc.puts++;
    if (acc.hook) await acc.hook(init.method || "GET", u);
    return worker.default.fetch(new Request(u, { method: init.method || "GET", headers: h, body: init.body }), env);
  }
  acc.browser = async (o = {}) => {
    const ls = new Map(), db = { kv: new Map(), files: new Map() };
    const win = { crypto: globalThis.crypto };
    const localStorage = { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) };
    new Function("window", "document", "localStorage", "fetch", client)(win, { documentElement: { dataset: { base: "../" } }, addEventListener() {} }, localStorage, fetch);
    const ZB = win.ZB, b = { ZB, db, data: { devices: [], house: {} }, meta: {}, twice: 0, limit: null };
    globalThis.fetch = fetch;   // the Worker's own mail call
    sql.exec("UPDATE codes SET last = last - 100, n = 0");
    await ZB.sendCode("test@example.com", "nl");
    await ZB.login("test@example.com", /(\d{6})/.exec(mails.at(-1).text)[1]);
    code = code || ZB.newCode();
    await ZB.checkCode(code);
    b.get = async (s, k) => { const v = db[s].get(k); return v && s === "kv" ? copy(v) : v; };
    b.put = async (s, k, v) => { db[s].set(k, s === "kv" ? copy(v) : v); };
    b.keep = async () => b.put("kv", "vault", b.data);
    const make = () => S.create({ V, ZB, get: b.get, put: b.put, swap: async (k, x, k2, y) => { db.files.set(k, x); db.files.set(k2, y); },
      data: () => b.data, adopt: (v) => { b.data = v; }, keep: b.keep, meta: () => b.meta, limit: () => b.limit, changed: (n) => { b.twice += n; }, skipped() {} });
    b.sync = o.old ? () => oldSync(b) : () => b.s.sync();
    b.s = make();
    // As in app.js: the list and the notes are stored at every change, a sync comes later (or never).
    b.edit = async (fn) => { fn(b.data); b.meta.changed = String(++clock); await b.keep(); await b.put("kv", "meta", b.meta); };
    b.dev = (id) => b.data.devices.find((d) => d.id === id);
    b.paper = async (id, name, text) => { await b.put("files", id + "/" + name, new Blob([text])); await b.edit(() => b.dev(id).files.push({ name, kind: "invoice", added: "2026-12-26" })); };
    b.remove = (id) => { for (const f of b.dev(id).files) db.files.delete(id + "/" + f.name); if (b.meta.cloud) b.meta.cloud.gone = (b.meta.cloud.gone || []).concat(id);
      return b.edit((v) => { v.devices = v.devices.filter((d) => d.id !== id); }); };
    b.reload = async () => { b.data = await b.get("kv", "vault"); b.meta = (await b.get("kv", "meta")) || {}; b.s = make(); };
    b.text = async (id, name) => { const x = db.files.get(id + "/" + name); return x ? x.text() : null; };
    return b;
  };
  return acc;
}
let clock = 1000;

// ---- the sync of before: the whole list of one side goes over the other's
async function oldSync(b) {
  const c = b.meta.cloud || {}, dirty = !c.ver || b.meta.changed !== c.synced, strip = (v) => { v = V.cleanVault(v); v.devices.forEach((d) => { delete d.other; }); return v; };
  const o = await b.ZB.getJSON("m-vault"), r = o && o.data, ver = o ? o.ver : 0, files = { ...(r && r.files), ...c.files };
  const gone = [...new Set([...(c.gone || []), ...((r && r.gone) || [])])];
  if (r && ver !== c.ver) {
    const l = dirty ? strip(b.data).devices : [], rem = strip(r.vault), by = new Map(rem.devices.map((d) => [d.id, d]));
    l.forEach((d) => by.set(d.id, d));
    b.data = { devices: [...by.values()].filter((d) => !gone.includes(d.id)), house: dirty && Object.keys(b.data.house).length ? b.data.house : rem.house };
  }
  for (const k of S.fileKeys(b.data)) if (!b.db.files.has(k) && files[k]) { const x = await b.ZB.getBlob(files[k].o); if (x) b.db.files.set(k, x); }
  await b.keep();
  let v = ver;
  if (!r || dirty || JSON.stringify(b.data) !== JSON.stringify(strip(r.vault))) {
    const keep = {};
    for (const k of S.fileKeys(b.data)) {
      if (!files[k] && b.db.files.has(k)) { const n = b.ZB.fileName(); await b.ZB.putBlob(n, b.db.files.get(k)); files[k] = { o: n, type: "" }; }
      if (files[k]) keep[k] = files[k];
    }
    v = (await b.ZB.putJSON("m-vault", { v: 1, f: 2, vault: b.data, fields: V.FIELDS, gone, files: keep }, ver, b.data.devices.length)).ver;
  }
  b.meta.cloud = { ver: v, files, gone, synced: b.meta.changed };
  await b.put("kv", "meta", b.meta);
}

const BOILER = "aaaaaaaa", WASHER = "bbbbbbbb", FRIDGE = "cccccccc";
const list = () => ({ devices: [{ id: BOILER, name: "Ketel", category: "boiler", brand: "Remeha", history: [], files: [] }, { id: WASHER, name: "Wasmachine", category: "washer", brand: "Bosch", history: [], files: [] }], house: { name: "Thuis" } });
const out = {};
async function test(name, fn) {
  const wrong = [], is = (what, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) wrong.push(`${what}: ${JSON.stringify(a)}, not ${JSON.stringify(b)}`); };
  try { await fn(is); } catch (e) { wrong.push(String(e.stack || e)); }
  out[name] = wrong;
}
// Phone and laptop, both in sync with the same two devices.
async function pair(o) {
  const acc = account(o), a = await acc.browser(), b = await acc.browser();
  await a.edit((v) => Object.assign(v, list())); await a.sync(); await b.sync();
  return [a, b, acc];
}
const settle = async (...l) => { for (let i = 0; i < 3; i++) for (const x of l) await x.sync(); };
const names = (b, id) => b.dev(id).files.map((f) => f.name).sort();
const vault = (b) => V.cleanVault(b.data);

await test("1 phone changes the washer, laptop adds a serial number and a paper to the boiler", async (is) => {
  const [a, b] = await pair();
  await a.edit(() => { a.dev(WASHER).brand = "Miele"; });
  await b.edit(() => { b.dev(BOILER).serial = "SN1"; }); await b.paper(BOILER, "bon.pdf", "bon");
  await a.sync(); await b.sync(); await a.sync();
  for (const x of [a, b]) is("both", [x.dev(WASHER).brand, x.dev(BOILER).serial, await x.text(BOILER, "bon.pdf"), x.twice], ["Miele", "SN1", "bon", 0]);
  is("same list", vault(a), vault(b));
});
await test("2 both add a paper to the same boiler", async (is) => {
  const [a, b] = await pair();
  await a.paper(BOILER, "a.pdf", "van a"); await b.paper(BOILER, "b.pdf", "van b");
  await settle(a, b);
  for (const x of [a, b]) is("both open", [names(x, BOILER), await x.text(BOILER, "a.pdf"), await x.text(BOILER, "b.pdf")], [["a.pdf", "b.pdf"], "van a", "van b"]);
});
await test("2b two different papers with one name", async (is) => {
  const [a, b] = await pair();
  await a.paper(BOILER, "bon.pdf", "van a"); await b.paper(BOILER, "bon.pdf", "van b");
  await settle(a, b);
  for (const x of [a, b]) is("both open", [names(x, BOILER), await x.text(BOILER, "bon.pdf"), await x.text(BOILER, "bon-2.pdf")], [["bon-2.pdf", "bon.pdf"], "van a", "van b"]);
});
await test("2c the same paper on both", async (is) => {
  const [a, b] = await pair();
  await a.paper(BOILER, "bon.pdf", "zelfde"); await b.paper(BOILER, "bon.pdf", "zelfde");
  await settle(a, b);
  is("one", [names(a, BOILER), names(b, BOILER)], [["bon.pdf"], ["bon.pdf"]]);
});
await test("3 both change the same field", async (is) => {
  const [a, b] = await pair();
  await a.edit(() => { a.dev(BOILER).brand = "Siemens"; }); await b.edit(() => { b.dev(BOILER).brand = "Bosch"; });
  await a.sync(); await b.sync(); await a.sync();
  for (const x of [a, b]) is("winner and other", [x.dev(BOILER).brand, x.dev(BOILER).other], ["Bosch", [{ k: "brand", v: "Siemens" }]]);
  is("told once, where it was joined", [a.twice, b.twice], [0, 1]);
  await a.edit(() => { a.dev(BOILER).brand = "Siemens"; delete a.dev(BOILER).other; });
  await settle(a, b);
  is("chosen on the phone", [b.dev(BOILER).brand, b.dev(BOILER).other], ["Siemens", undefined]);
});
await test("4 one removes a device, the other changes it", async (is) => {
  for (const first of [0, 1]) {
    const [a, b] = await pair();
    await a.remove(BOILER); await b.edit(() => { b.dev(BOILER).serial = "SN1"; });
    await settle(...(first ? [b, a] : [a, b]));
    for (const x of [a, b]) is("kept", x.dev(BOILER)?.serial, "SN1");
  }
});
await test("4b one removes a device, the other does nothing", async (is) => {
  for (const first of [0, 1]) {
    const [a, b] = await pair();
    await a.remove(BOILER); await settle(...(first ? [b, a] : [a, b]));
    is("gone", [a, b].map((x) => x.data.devices.map((d) => d.id)), [[WASHER], [WASHER]]);
  }
});
await test("4c a returned device still has its paper after the clean-up", async (is) => {
  const [a, b, acc] = await pair();
  await a.paper(BOILER, "bon.pdf", "bon"); await settle(a, b);
  await a.remove(BOILER); await a.sync();
  acc.sql.exec("UPDATE objects SET updated = updated - 200000"); await a.s.clean("2026-12-27");
  await b.edit(() => { b.dev(BOILER).serial = "SN1"; }); await settle(b, a);
  is("opens", await a.text(BOILER, "bon.pdf"), "bon");
});
await test("5 one was offline for a week", async (is) => {
  const [a, b, acc] = await pair(), c = await acc.browser();
  await c.sync();
  for (let i = 0; i < 7; i++) { await a.edit(() => { a.dev(WASHER).notes = "dag " + i; if (i === 3) a.data.devices.push({ id: FRIDGE, name: "Koelkast", category: "fridge", history: [], files: [] }); }); await a.sync(); await c.sync(); }
  await b.edit(() => { b.dev(BOILER).history.push({ date: "2026-12-20", kind: "service", what: "beurt", cost: "" }); });
  await settle(b, a, c);
  for (const x of [a, b, c]) is("all", [x.dev(WASHER).notes, x.dev(BOILER).history.length, !!x.dev(FRIDGE), x.twice], ["dag 6", 1, true, 0]);
});
await test("6 first sync after the update, without a base", async (is) => {
  const acc = account(), a = await acc.browser(), b = await acc.browser();
  await a.edit((v) => Object.assign(v, list())); await oldSync(a); await oldSync(b); await oldSync(a);
  await a.edit(() => { a.dev(WASHER).brand = "Miele"; }); await a.paper(BOILER, "a.pdf", "van a");
  await b.edit(() => { b.dev(BOILER).serial = "SN1"; b.dev(WASHER).brand = "AEG"; b.dev(BOILER).history.push({ date: "2026-12-20", kind: "service", what: "beurt", cost: "" }); }); await b.paper(BOILER, "b.pdf", "van b");
  await settle(a, b);
  for (const x of [a, b]) is("everything", [x.dev(BOILER).serial, x.dev(BOILER).history.length, names(x, BOILER), x.dev(WASHER).brand, x.dev(WASHER).other], ["SN1", 1, ["a.pdf", "b.pdf"], "AEG", [{ k: "brand", v: "Miele" }]]);
});
await test("6b update in a browser without news: a removed device stays away", async (is) => {
  const acc = account(), a = await acc.browser(), b = await acc.browser();
  await a.edit((v) => Object.assign(v, list())); await oldSync(a); await oldSync(b);
  await a.remove(BOILER); await oldSync(a);
  await settle(b, a);
  is("gone", [a, b].map((x) => x.data.devices.map((d) => d.id)), [[WASHER], [WASHER]]);
});
await test("7 an old and a new script on one backup", async (is) => {
  const acc = account(), a = await acc.browser(), old = await acc.browser({ old: true }), b = await acc.browser();
  await a.edit((v) => Object.assign(v, list())); await a.sync(); await old.sync(); await b.sync();
  await a.paper(BOILER, "a.pdf", "van a"); await a.edit(() => { a.dev(BOILER).serial = "SN1"; a.data.devices.push({ id: FRIDGE, name: "Koelkast", category: "fridge", history: [], files: [] }); });
  await a.sync(); await b.sync();
  await old.edit(() => { old.dev(WASHER).brand = "Miele"; }); await old.sync();                 // puts its old boiler over the new one
  await settle(b, a);
  for (const x of [a, b]) is("nothing lost", [x.dev(BOILER).serial, names(x, BOILER), await x.text(BOILER, "a.pdf"), !!x.dev(FRIDGE), x.dev(WASHER).brand], ["SN1", ["a.pdf"], "van a", true, "Miele"]);
  await old.sync();
  is("the old one follows", [old.dev(BOILER).serial, old.dev(WASHER).brand], ["SN1", "Miele"]);
  await old.remove(WASHER); await old.sync(); await settle(a, b);
  is("removed in the old one", [!!a.dev(WASHER), !!b.dev(WASHER)], [false, false]);
});
await test("7b another new script wrote in between", async (is) => {
  const acc = account(), a = await acc.browser(), old = await acc.browser({ old: true }), b = await acc.browser();
  await a.edit((v) => Object.assign(v, list())); await a.sync(); await old.sync(); await b.sync();
  await a.edit(() => { a.dev(BOILER).serial = "SN1"; }); await a.sync();
  await old.edit(() => { old.dev(BOILER).notes = "x"; }); await old.sync();
  await b.edit(() => { b.dev(WASHER).notes = "y"; }); await b.sync();
  await settle(a, b);
  for (const x of [a, b]) is("serial back", [x.dev(BOILER).serial, x.dev(BOILER).notes, x.dev(WASHER).notes], ["SN1", "x", "y"]);
});
await test("8 typing during a sync, and another device saves in between", async (is) => {
  const [a, b, acc] = await pair();
  await b.edit(() => { b.dev(WASHER).notes = "van b"; });
  await a.edit(() => { a.dev(BOILER).model = "Calenta"; });
  let n = 0;
  acc.hook = async (m, u) => {
    if (m !== "PUT" || !/m-vault$/.test(u) || n++) return;
    await b.sync();                                                                             // b is first: a gets "changed"
    await a.edit(() => { a.dev(BOILER).serial = "getypt"; });
  };
  await a.sync(); acc.hook = null;
  is("typed text", [a.dev(BOILER).serial, a.dev(BOILER).model, a.dev(WASHER).notes, a.twice], ["getypt", "Calenta", "van b", 0]);
  await settle(a, b);
  is("on b too", [b.dev(BOILER).serial, b.dev(BOILER).model], ["getypt", "Calenta"]);
});
await test("8b typing while the last upload runs", async (is) => {
  const [a, b, acc] = await pair();
  await a.edit(() => { a.dev(BOILER).model = "Calenta"; });
  let n = 0;
  acc.hook = async (m, u) => { if (m === "PUT" && /m-vault$/.test(u) && !n++) await a.edit(() => { a.dev(BOILER).serial = "getypt"; }); };
  await a.sync(); acc.hook = null; await a.reload(); await settle(a, b);
  is("on b", b.dev(BOILER).serial, "getypt");
});
await test("9 page closed right after a change, newer work elsewhere", async (is) => {
  const [a, b] = await pair();
  a.dev(BOILER).serial = "SN1"; await a.keep(); await a.reload();                                 // closed before the notes were stored
  await b.edit(() => { b.dev(BOILER).model = "Calenta"; b.dev(WASHER).brand = "Miele"; }); await b.sync();
  await settle(a, b);
  for (const x of [a, b]) is("both", [x.dev(BOILER).serial, x.dev(BOILER).model, x.dev(WASHER).brand], ["SN1", "Calenta", "Miele"]);
});
await test("9b page closed during the sync, at any moment", async (is) => {
  for (let stop = 1; stop < 12; stop++) {
    const [a, b, acc] = await pair();
    await b.paper(BOILER, "b.pdf", "van b"); await b.edit(() => { b.data.devices.push({ id: FRIDGE, name: "Koelkast", category: "fridge", history: [], files: [] }); }); await b.sync();
    await a.paper(BOILER, "a.pdf", "van a");
    let n = 0, dead = false;
    acc.hook = async () => { if (++n === stop) { dead = true; throw new Error("closed"); } };
    await a.sync().catch(() => {}); acc.hook = null; await a.reload(); await settle(a, b);
    for (const x of [a, b]) is("stop " + stop, [names(x, BOILER), await x.text(BOILER, "a.pdf"), await x.text(BOILER, "b.pdf"), !!x.dev(FRIDGE)], [["a.pdf", "b.pdf"], "van a", "van b", true]);
    if (!dead) break;
  }
});
await test("10 an empty list never empties the cloud", async (is) => {
  const [a, b] = await pair();
  a.data = { devices: [], house: {} }; await a.sync(); await b.sync();
  is("back", [a.data.devices.length, b.data.devices.length], [2, 2]);
  await a.remove(BOILER); await a.remove(WASHER); await settle(a, b);
  is("removed by hand", [a.data.devices.length, b.data.devices.length], [0, 0]);
});
await test("11 nothing new = no upload", async (is) => {
  const [a, b, acc] = await pair();
  await a.paper(BOILER, "a.pdf", "van a"); await settle(a, b);
  const before = acc.puts; await settle(a, b);
  is("uploads", acc.puts - before, 0);
});
await test("12 more than 3 devices: paused, nothing lost", async (is) => {
  const [a, b] = await pair();
  a.limit = b.limit = 3;
  const add = (x, ids) => x.edit((v) => ids.forEach((id) => v.devices.push({ id, name: id, category: "other", history: [], files: [] })));
  await add(a, ["dddddddd"]); await add(b, ["eeeeeeee"]); await a.sync();
  const e = await b.sync().then(() => null, (x) => x.code);
  is("paused", [e, b.data.devices.length], ["device_limit", 4]);
  await b.remove("dddddddd"); await settle(b, a);
  is("goes on", [a, b].map((x) => x.data.devices.length), [3, 3]);
});
await test("13 a full cloud: the paper stays here and is not sent over and over", async (is) => {
  const [a, b, acc] = await pair({ quota: "0.01" });
  await a.paper(BOILER, "groot.pdf", "x".repeat(20000)); await a.sync();
  is("skipped", [a.meta.cloud.skipped, await a.text(BOILER, "groot.pdf") !== null], [1, true]);
  const before = acc.puts; await a.sync(); is("uploads", acc.puts - before, 0);
});
console.log(JSON.stringify(out));
