// The house passport (web/huispaspoort/passport.js) without a browser: taking over devices, the price, and several
// simulated browsers on one backup. "Old" browsers follow the script from before 26 December 2026 (newest copy wins).
// Prints {case: [what was wrong, ...]} as JSON (used by test_passport.py, which gives it check/data.json).
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const P = createRequire(import.meta.url)(path.join(root, "web/huispaspoort/passport.js"));
const copy = (v) => JSON.parse(JSON.stringify(v)), out = {};
let bad;
const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(what + ": " + JSON.stringify(got) + " instead of " + JSON.stringify(want)); };
const test = async (name, fn) => { bad = []; try { await fn(); } catch (e) { bad.push(String(e && e.stack || e)); } out[name] = bad; };

let clock = Date.now();
function cloud() {
  const c = { ver: 0, text: null, puts: 0, hook: null };
  c.ZB = {
    getJSON: async () => { const x = c.text && { ver: c.ver, data: JSON.parse(c.text) }; if (c.hook) { const h = c.hook; c.hook = null; await h(); } return x; },
    putJSON: async (n, data, ver) => { if (ver !== c.ver) throw Object.assign(new Error(), { code: "changed" }); c.text = JSON.stringify(data); c.puts++; return { ver: ++c.ver }; } };
  c.browser = (pack, o = {}) => {
    const b = { st: P.withIds(copy(pack || { house: {}, devices: [] })), at: pack ? ++clock : 0, n: {}, adopted: 0, who: 1 };
    b.edit = (fn) => { fn(b.st); b.at = Date.now() + (++clock % 1000); };
    b.sync = o.old ? async () => {
      const r = await c.ZB.getJSON("m-pack"), d = r && r.data;
      if (d && d.at > b.at) { b.st = { house: d.pack.house, devices: d.pack.devices }; b.at = d.at; b.n = { ver: r.ver, at: d.at }; return; }
      if (!b.at || (d && d.at === b.at)) return;
      b.n = { ver: (await c.ZB.putJSON("m-pack", { v: 1, pack: b.st, at: b.at }, r ? r.ver : 0)).ver, at: b.at };
    } : () => P.sync({ ZB: c.ZB, who: () => b.who, data: () => b.st, at: () => b.at, notes: () => copy(b.n), note: (n) => { b.n = copy(n); },
      adopt: (p, twice, at) => { b.st = copy(p); b.at = Math.max(at, b.at); b.adopted++; } });
    return b;
  };
  return c;
}
const boiler = { category: "boiler", name: "Cv-ketel", brand: "Remeha", serial: "R1" }, pump = { category: "heat_pump", name: "Warmtepomp", brand: "Daikin" };
const same = (a, b) => { is("both the same", P.withIds(copy(a.st)).devices.map((d) => [d.id, d.brand]).sort(), P.withIds(copy(b.st)).devices.map((d) => [d.id, d.brand]).sort()); };
const brands = (b) => b.st.devices.map((d) => d.brand).sort();
const listDev = (i, o) => ({ id: ("0000000" + (i + 1).toString(16)).slice(-8), name: "Apparaat " + i, category: "other", history: [], files: [], ...o });

await test("two devices change different things", async () => {
  const c = cloud(), a = c.browser({ house: { built: "1999" }, devices: [boiler, pump] }); await a.sync();
  const b = c.browser(); await b.sync(); same(a, b);
  a.edit((s) => { s.devices[0].brand = "Nefit"; s.house.gas = "1100"; }); b.edit((s) => { s.devices[0].serial = "R2"; s.house["import"] = "3300"; s.house.elec_price = "0.31"; s.devices[1].last_filters = "2026-05-01"; });
  await a.sync(); await b.sync(); await a.sync(); same(a, b);
  is("device", [a.st.devices[0].brand, a.st.devices[0].serial, a.st.devices[1].last_filters], ["Nefit", "R2", "2026-05-01"]);
  is("house", [a.st.house.gas, a.st.house["import"], a.st.house.elec_price, a.st.house.built], ["1100", "3300", "0.31", "1999"]);
  is("nothing to choose", [a.st.devices[0].other, a.st.house.other], [undefined, undefined]);
  const n = c.puts; await a.sync(); await b.sync(); is("no needless upload", c.puts, n);
});
await test("the same field changed twice keeps both", async () => {
  const c = cloud(), a = c.browser({ house: {}, devices: [boiler] }); await a.sync(); const b = c.browser(); await b.sync();
  a.edit((s) => { s.devices[0].brand = "Bosch"; }); b.edit((s) => { s.devices[0].brand = "Siemens"; });
  await a.sync(); await b.sync(); await a.sync(); same(a, b);
  const d = a.st.devices[0]; is("both values", [d.brand, ...(d.other || []).map((x) => x.v)].sort(), ["Bosch", "Siemens"]);
});
await test("added and removed on two devices", async () => {
  const c = cloud(), a = c.browser({ house: {}, devices: [boiler, pump] }); await a.sync(); const b = c.browser(); await b.sync();
  a.edit((s) => { s.devices.splice(0, 1); }); b.edit((s) => { s.devices.push({ id: "00000009", category: "solar", brand: "Enphase" }); });
  await a.sync(); await b.sync(); await a.sync(); is("a", brands(a), ["Daikin", "Enphase"]); is("b", brands(b), ["Daikin", "Enphase"]);
});
await test("a change during the sync is kept", async () => {
  const c = cloud(), a = c.browser({ house: {}, devices: [boiler] }); await a.sync(); const b = c.browser(); await b.sync();
  a.edit((s) => { s.house.gas = "900"; });
  c.hook = async () => { b.edit((s) => { s.house.built = "1980"; }); await b.sync(); a.edit((s) => { s.house.panels = "8"; }); };
  await a.sync(); await b.sync(); is("house", [b.st.house.gas, b.st.house.built, b.st.house.panels], ["900", "1980", "8"]);
});
await test("first time, both already filled in", async () => {
  const c = cloud(), a = c.browser({ house: { built: "1999" }, devices: [boiler] }), b = c.browser({ house: { gas: "1000" }, devices: [{ ...boiler, model: "Avanta" }, pump] });
  await a.sync(); await b.sync(); await a.sync(); same(a, b); is("one boiler", brands(a), ["Daikin", "Remeha"]); is("house", [a.st.house.built, a.st.house.gas], ["1999", "1000"]);
  b.edit((s) => { s.house.panels = "9"; }); await b.sync(); await a.sync(); is("still both", brands(a), ["Daikin", "Remeha"]);
  const c2 = cloud(), x = c2.browser({ house: {}, devices: [boiler] }), y = c2.browser({ house: {}, devices: [{ ...boiler, serial: "R9" }] });
  await x.sync(); await y.sync(); is("two serial numbers = two boilers", brands(y), ["Remeha", "Remeha"]);
});
await test("ids that were joined survive when nothing else changed", async () => {
  const c = cloud(), a = c.browser({ house: {}, devices: [{ ...boiler, model: "Avanta" }] }); await a.sync();
  const b = c.browser({ house: {}, devices: [boiler] }); await b.sync();
  is("stored", [b.adopted, b.st.devices.length, b.st.devices[0].model], [1, 1, "Avanta"]); same(a, b);
});
await test("next to a browser with the old script", async () => {
  const c = cloud(), old = c.browser({ house: { built: "1999" }, devices: [boiler, pump] }, { old: true }); delete old.st.taken; old.st.devices.forEach((d) => delete d.id);
  await old.sync(); const b = c.browser(); await b.sync(); is("got it", brands(b), ["Daikin", "Remeha"]);
  b.edit((s) => { s.house.gas = "1200"; }); await b.sync(); await old.sync(); is("old takes it", old.st.house.gas, "1200");
  b.edit((s) => { s.devices[0].serial = "NEW"; }); old.edit((s) => { s.devices.splice(1, 1); s.house.panels = "7"; });
  await old.sync(); await b.sync(); is("change here kept", b.st.devices[0].serial, "NEW"); is("nothing dropped on the word of the old script", brands(b), ["Daikin", "Remeha"]); is("panels", b.st.house.panels, "7");
});
await test("emptied browser gets everything back, another account mixes nothing in as removed", async () => {
  const c = cloud(), a = c.browser({ house: {}, devices: [boiler, pump] }); await a.sync();
  a.st = P.withIds({ house: {}, devices: [] }); a.at = 0; a.n = {}; await a.sync(); is("back", brands(a), ["Daikin", "Remeha"]);
  a.who = 2; a.edit((s) => { s.house.gas = "5"; }); await a.sync(); is("kept", brands(a), ["Daikin", "Remeha"]);
  const e = cloud(), z = e.browser(); await z.sync(); is("empty: no upload", e.puts, 0);
});
await test("take over devices", async () => {
  for (const n of [0, 1, 30]) {
    const list = Array.from({ length: n }, (_, i) => listDev(i, { notes: "privé", files: [{ name: "x" }] })), p = P.withIds({ house: {}, devices: [] });
    is(n + " offered", P.offer(p, list).length, n); is(n + " taken", P.take(p, list), n); is("again", P.take(p, list), 0); is("in the passport", p.devices.length, n);
    is("no notes or papers", /priv|files|history/.test(JSON.stringify(p)), false);
    if (n) { p.devices.shift(); is("a removed one isn't offered again", P.offer(p, list).length, 0); is("a new one is", P.offer(p, list.concat(listDev(99))).length, 1); }
  }
  const d = P.copy(listDev(1, { brand: "Bosch", model: "M", serial: "S", bought: "2024-01-02", installed: "2024-01-03", warranty_years: "5", warranty_end: "2029-01-03", seller: "Jansen", price: "900", notes: "n",
    history: [{ date: "2025-01-01", kind: "service", what: "geheim" }, { date: "2026-01-01", kind: "service" }, { date: "2026-02-01", kind: "filters" }] }));
  is("fields", [d.brand, d.model, d.serial, d.bought, d.installed, d.warranty_years, d.warranty_end, d.seller, d.price, d.last_service, d.last_filters, d.notes, d.history],
    ["Bosch", "M", "S", "2024-01-02", "2024-01-03", "5", "2029-01-03", "Jansen", "900", "2026-01-01", "2026-02-01", undefined, undefined]);
  const typed = P.withIds({ house: {}, devices: [{ category: "boiler", brand: "Remeha", model: "Avanta" }, { category: "solar", serial: "AB-1" }] });
  is("typed by hand before", P.offer(typed, [listDev(1, { category: "boiler", brand: "remeha", model: "avanta" }), listDev(2, { serial: "ab1" }), listDev(3, { category: "boiler", brand: "Remeha", model: "Avanta" })]).map((x) => x.id), ["00000004"]);
});
await test("taking over on two devices gives each device once", async () => {
  const c = cloud(), list = [listDev(1, { brand: "A" }), listDev(2, { brand: "B" })], a = c.browser({ house: {}, devices: [] }); await a.sync(); const b = c.browser(); await b.sync();
  a.edit((s) => P.take(s, list)); b.edit((s) => P.take(s, list)); await a.sync(); await b.sync(); await a.sync(); is("a", brands(a), ["A", "B"]); is("b", brands(b), ["A", "B"]);
  a.edit((s) => { s.devices.shift(); }); await a.sync(); await b.sync(); is("removed", brands(b), ["B"]); is("not offered on the other one", P.offer(b.st, list).length, 0);
});
await test("the price of a normal contract", async () => {
  const D = JSON.parse(readFileSync(process.argv[2], "utf8")), p = P.normal(D), f = D.offers.filter((o) => o.kind === "fixed1");
  is("date", p.on, D.switch.checked);
  for (const k of ["kwh", "gas"]) is(k + " in the middle", f.filter((o) => o[k] > p[k]).length === f.filter((o) => o[k] < p[k]).length, true);
  is("no offers", [P.normal(null), P.normal({}), P.normal({ offers: [], switch: { checked: "x" } }), P.normal({ offers: D.offers })], [null, null, null, null]);
});
console.log(JSON.stringify(out));
