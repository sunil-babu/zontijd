// Runs the browser side (web/assets/backup.js) against the real Worker (backup_worker.js) with an
// in-memory SQLite database standing in for D1 and a fake Resend that catches the login code.
// Prints one JSON object with what happened (used by test_backup.py).
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [workerPath, clientPath] = process.argv.slice(2);
const worker = await import(pathToFileURL(workerPath).href);
const W = worker.default;

// ---- D1 stand-in (same calls the Worker uses: prepare/bind/first/all/run, batch = one transaction)
const sql = new DatabaseSync(":memory:");
for (const s of worker.SCHEMA) sql.exec(s);
const norm = (v) => (v === undefined ? null : v);
function stmt(q, args = []) {
  return {
    q, args,
    bind: (...a) => stmt(q, a.map(norm)),
    first: async () => sql.prepare(q).get(...args) || null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => { sql.prepare(q).run(...args); return { success: true }; },
  };
}
const DB = {
  prepare: (q) => stmt(q),
  batch: async (list) => {
    sql.exec("BEGIN");
    try { for (const s of list) sql.prepare(s.q).run(...s.args); sql.exec("COMMIT"); }
    catch (e) { sql.exec("ROLLBACK"); throw e; }
    return list.map(() => ({ success: true }));
  },
};
const env = { DB, PEPPER: "pepper-test", RESEND_KEY: "re_test", MAIL_FROM: "ZonTijd <kluis@zontijd.nl>", QUOTA_MB: "1", MAX_MB: "0.5" };
const API = "https://zontijd-backup.example.workers.dev";

// ---- network: the Worker for API calls, a fake Resend for mail, the site's backup.json
const mails = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === "https://api.resend.com/emails") { mails.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
  if (u.endsWith("assets/backup.json")) return new Response(JSON.stringify({ api: API }), { status: 200 });
  if (u.startsWith(API)) {
    const headers = new Headers(init.headers || {});
    headers.set("Origin", "https://zontijd.nl");
    if (typeof init.body === "string") headers.set("Content-Length", String(Buffer.byteLength(init.body)));
    return W.fetch(new Request(u, { method: init.method || "GET", headers, body: init.body }), env);
  }
  return realFetch(url, init);
};

// ---- a browser: document, localStorage, then backup.js
const store = new Map();
globalThis.window = globalThis;
globalThis.document = { documentElement: { dataset: { base: "../" } }, addEventListener() {} };
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
new Function(readFileSync(clientPath, "utf8"))();
const ZB = globalThis.ZB;

const out = {};
const err = async (p) => { try { await p; return null; } catch (e) { return e.code || e.message; } };

// recovery code: 24 characters, forgiving input, round trip
const code = ZB.newCode();
out.code_shape = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/.test(code);
out.code_tidy = ZB.tidy(code.toLowerCase().replace(/-/g, " ").replace(/0/g, "o")) === code;
out.code_bad = ZB.tidy("ABCD-1234") === null;

out.config = await ZB.config();
out.bad_email = await err(ZB.sendCode("not-an-email", "nl"));
await ZB.sendCode("Sunil@Example.com ", "en");
out.mail_to = mails[0].to[0];
out.mail_subject = mails[0].subject;
const sent = /(\d{6})/.exec(mails[0].text)[1];
out.too_soon = await err(ZB.sendCode("sunil@example.com", "en"));
out.wrong = await err(ZB.login("sunil@example.com", sent === "123456" ? "654321" : "123456"));
const first = await ZB.login("sunil@example.com", sent);
out.login_new = first.count;
out.code_reuse = await err(ZB.login("sunil@example.com", sent));

// Nothing readable on the server: the email isn't stored, objects are base64 ciphertext.
await ZB.checkCode(code);
await ZB.putJSON("m-vault", { v: 1, vault: { devices: [{ id: "a1b2c3d4", name: "Remeha boiler" }] } }, 0);
const dump = JSON.stringify(sql.prepare("SELECT * FROM users").all()) + JSON.stringify(sql.prepare("SELECT * FROM parts").all()) +
  JSON.stringify(sql.prepare("SELECT * FROM codes").all());
out.no_email_stored = !/example\.com/i.test(dump);
out.no_plaintext = !/Remeha/.test(dump);
const back = await ZB.getJSON("m-vault");
out.roundtrip = back.data.vault.devices[0].name;
out.ver = back.ver;
out.conflict = await err(ZB.putJSON("m-vault", { v: 1, vault: { devices: [] } }, 0));
out.put_ok = (await ZB.putJSON("m-vault", { v: 1, vault: { devices: [] } }, back.ver)).ver;

// Files: 300 kB fits (limit 0.5 MB of text), 600 kB doesn't; quota 1 MB per account.
const blob = new Blob([new Uint8Array(300000).map((_, i) => i % 251)], { type: "image/jpeg" });
const fname = ZB.fileName();
await ZB.putBlob(fname, blob);
const got = await ZB.getBlob(fname, "image/jpeg");
const a = new Uint8Array(await got.arrayBuffer());
out.blob_same = a.length === 300000 && a[1000] === 1000 % 251;
out.fits_small = await ZB.fits(300000);
out.fits_big = await ZB.fits(600000);
out.too_big = await err(ZB.putBlob(ZB.fileName(), new Blob([new Uint8Array(600000)])));
await ZB.putBlob(ZB.fileName(), blob);
out.quota = await err(ZB.putBlob(ZB.fileName(), blob));
const l = await ZB.list();
out.listed = l.objects.map((o) => o.name.slice(0, 2)).sort().join(",");
out.used_le_quota = l.used <= l.quota;

// Split into parts: a 2.1 MB object (raise the limits for this one) comes back whole.
env.MAX_MB = "5"; env.QUOTA_MB = "10";
await ZB.config();
const bigName = ZB.fileName();
const big = new Uint8Array(2100000).map((_, i) => (i * 7) % 256);
await ZB.putBlob(bigName, new Blob([big]));
out.parts = sql.prepare("SELECT parts FROM objects WHERE name = ?").get(bigName).parts;
const bigBack = new Uint8Array(await (await ZB.getBlob(bigName)).arrayBuffer());
out.big_same = bigBack.length === big.length && bigBack[2099999] === big[2099999];

// Second device: logs in with a new code, wrong recovery code is refused, right one opens.
const firstState = JSON.parse(store.get("zt-backup"));
store.delete("zt-backup");
sql.exec("UPDATE codes SET last = last - 100");
await ZB.sendCode("sunil@example.com", "nl");
const second = await ZB.login("sunil@example.com", /(\d{6})/.exec(mails[1].text)[1]);
out.mail_nl = mails[1].subject.startsWith("ZonTijd inlogcode");
out.second_sees = second.count > 0;
out.wrong_recovery = await err(ZB.checkCode(ZB.newCode()));
await ZB.checkCode(code.toLowerCase());
out.second_reads = (await ZB.getJSON("m-vault")).data.v;
out.sessions = sql.prepare("SELECT COUNT(*) AS n FROM sessions").get().n;

// Logout ends only this device's login; the first device still works.
await ZB.logout();
out.after_logout = await err(fetch(API + "/api/list", { headers: { Authorization: "Bearer " + second.token } }).then((r) => { if (r.status === 401) throw { code: "401" }; }));
store.set("zt-backup", JSON.stringify(firstState));
out.first_still = (await ZB.list()).objects.length;

// Delete everything: account, objects, parts, logins gone.
await ZB.deleteAll();
out.after_delete = ["users", "objects", "parts", "sessions"].map((t) => sql.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
out.state_cleared = !store.has("zt-backup");

// CORS: only ZonTijd's own sites.
const pre = await W.fetch(new Request(API + "/api/list", { method: "OPTIONS", headers: { Origin: "https://evil.example" } }), env);
out.cors_evil = pre.headers.get("Access-Control-Allow-Origin");
const pre2 = await W.fetch(new Request(API + "/api/list", { method: "OPTIONS", headers: { Origin: "https://zontijd.nl" } }), env);
out.cors_ok = pre2.headers.get("Access-Control-Allow-Origin");
out.not_open = (await W.fetch(new Request(API + "/api/list"), {})).status;
out.cfg_closed = await (await W.fetch(new Request(API + "/config"), {})).json();
out.bad_name = (await W.fetch(new Request(API + "/api/o/..%2Fx", { headers: { Authorization: "Bearer " + "x".repeat(43) } }), env)).status;

// Daily clean-up: an account untouched for 3+ years goes.
sql.prepare("INSERT INTO users (uid, created, seen, bytes) VALUES ('old', 0, 0, 5)").run();
sql.prepare("INSERT INTO objects (uid, name, ver, size, parts, updated) VALUES ('old', 'm-vault', 1, 5, 1, 0)").run();
out.cleaned = await worker.cleanup(env);
out.old_gone = sql.prepare("SELECT COUNT(*) AS n FROM objects WHERE uid = 'old'").get().n;

console.log(JSON.stringify(out));
