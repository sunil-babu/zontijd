// Runs the free-tips part of plus_worker.js against a fake KV and a fake Resend.
// Prints one JSON object with what happened (used by test_free.py).
import { pathToFileURL } from "node:url";

const W = (await import(pathToFileURL(process.argv[2]).href)).default;
const store = new Map();
const KV = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
};
const mails = [];
globalThis.fetch = async (url, init = {}) => {
  if (String(url) === "https://api.resend.com/emails") { mails.push(JSON.parse(init.body)); return new Response('{"id":"m1"}', { status: 200 }); }
  return new Response("{}", { status: 404 });
};
let ip = "1.1.1.1";
const go = async (env, path, init = {}) => {
  const headers = { "CF-Connecting-IP": ip, Origin: "https://zontijd.nl", ...(init.headers || {}) };
  const r = await W.fetch(new Request("https://zontijd-plus.x.workers.dev" + path, { ...init, headers }), env);
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch (e) { body = text; }
  return { status: r.status, body, cors: r.headers.get("Access-Control-Allow-Origin") };
};
const send = (method, body, tok) => ({ method, headers: { ...(tok ? { Authorization: "Bearer " + tok } : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const tokenOf = (m) => ((m && m.text) || "").match(/\/tips\/#([A-Za-z0-9_-]+)/)?.[1];
const out = {};
const cfg = { ALERTS: "email", LANGUAGE: "nl", CONTRACT: "dynamic", APPLIANCES: "washer,dryer", LAT: "52.264", LON: "4.631", KWP: "4.3", AZIMUTH: "30", TILT: "35" };

const base = { PLUS: KV, RESEND_KEY: "re_x", MAIL_FROM: "ZonTijd <plus@zontijd.nl>", MAIL_TOKEN: "mail-token-123" };
out.off = (await go(base, "/api/free/signup", send("POST", { email: "a@b.nl", cfg, consent: true }))).status;
const env = { ...base, FREE: "on" };
out.config = (await go(env, "/config")).body.free;
out.noConsent = (await go(env, "/api/free/signup", send("POST", { email: "jan@example.nl", cfg }))).status;
out.badKey = (await go(env, "/api/free/signup", send("POST", { email: "jan@example.nl", cfg: { ...cfg, EVIL: "1" }, consent: true }))).status;
out.badValue = (await go(env, "/api/free/signup", send("POST", { email: "jan@example.nl", cfg: { ...cfg, CONTRACT: "<script>" }, consent: true }))).status;
out.ntfyNoTopic = (await go(env, "/api/free/signup", send("POST", { email: "jan@example.nl", cfg: { ...cfg, ALERTS: "ntfy" }, consent: true }))).status;
out.badEmail = (await go(env, "/api/free/signup", send("POST", { email: "nope", cfg, consent: true }))).status;
const sign = await go(env, "/api/free/signup", send("POST", { email: "Jan@Example.nl", cfg, consent: true, lang: "nl" }));
out.signup = { status: sign.status, body: sign.body, cors: sign.cors };
out.firstMail = { n: mails.length, to: mails[0].to, subject: mails[0].subject, link: !!tokenOf(mails[0]) };
const tok1 = tokenOf(mails[0]);
out.activeBeforeConfirm = (await go(env, "/api/free/active", send("GET", undefined, "mail-token-123"))).body;
out.activeNoToken = (await go(env, "/api/free/active", send("GET", undefined, "wrong"))).status;
const conf = await go(env, "/api/free/confirm", send("POST", undefined, tok1));   // the page sends no body
out.confirm = { status: conf.body.status, lat: conf.body.cfg.LAT, lon: conf.body.cfg.LON };
const act = (await go(env, "/api/free/active", send("GET", undefined, "mail-token-123"))).body;
out.active = { n: act.users.length, email: act.users[0].email, cfg: act.users[0].cfg };

// Someone else types the same address: no change until the owner opens the new link.
mails.length = 0;
await go(env, "/api/free/signup", send("POST", { email: "jan@example.nl", cfg: { ...cfg, CONTRACT: "fixed", FIXED_PRICE: "0.30" }, consent: true }));
out.withinTenMinutes = mails.length;            // a link went out less than 10 minutes ago
const rec = () => JSON.parse([...store.entries()].find(([k]) => k.startsWith("f:"))[1]);
out.notApplied = rec().cfg.CONTRACT;
const r0 = rec(); r0.mailed -= 3600; store.set([...store.keys()].find((k) => k.startsWith("f:")), JSON.stringify(r0));
await go(env, "/api/free/signup", send("POST", { email: "jan@example.nl", cfg: { ...cfg, CONTRACT: "fixed", FIXED_PRICE: "0.30" }, consent: true }));
out.secondMail = { n: mails.length, subject: mails[0] && mails[0].subject };
const tok2 = tokenOf(mails[0]);
out.me = (await go(env, "/api/free/me", send("GET", undefined, tok2))).body.changes_waiting;
out.applied = (await go(env, "/api/free/confirm", send("POST", {}, tok2))).body.cfg.CONTRACT;
out.oldLinkStillWorks = (await go(env, "/api/free/me", send("GET", undefined, tok1))).status;

// Pause, unpause, change, unsubscribe, delete.
out.pause = (await go(env, "/api/free/me", send("PUT", { paused: true }, tok2))).body.status;
out.activeWhilePaused = (await go(env, "/api/free/active", send("GET", undefined, "mail-token-123"))).body.users.length;
out.resume = (await go(env, "/api/free/me", send("PUT", { paused: false, cfg: { ...cfg, APPLIANCES: "dishwasher" } }, tok2))).body;
out.resume = { status: out.resume.status, apps: out.resume.cfg.APPLIANCES };
out.badChange = (await go(env, "/api/free/me", send("PUT", { cfg: { LAT: "x" } }, tok2))).status;
const sha = async (t) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
store.set("u:" + await sha("jan@example.nl"), "1");
out.activeUnsubbed = (await go(env, "/api/free/active", send("GET", undefined, "mail-token-123"))).body;
out.activeUnsubbed = { n: out.activeUnsubbed.users.length, unsubscribed: out.activeUnsubbed.unsubscribed };
await go(env, "/api/free/confirm", send("POST", {}, tok2));
out.reconfirmClearsUnsub = !store.has("u:" + await sha("jan@example.nl"));
out.del = (await go(env, "/api/free/me", send("DELETE", undefined, tok2))).body;
out.afterDelete = (await go(env, "/api/free/me", send("GET", undefined, tok2))).status;
out.leftKeys = [...store.keys()].filter((k) => /^f[et]?:/.test(k)).length;

// "Mail me my link" for an unknown address says ok but sends nothing.
mails.length = 0;
ip = "2.2.2.2";
out.linkUnknown = { status: (await go(env, "/api/free/link", send("POST", { email: "nobody@example.nl" }))).status, mails: mails.length };

// Rate limit per IP address.
ip = "3.3.3.3";
const codes = [];
for (let i = 0; i < 8; i++) codes.push((await go(env, "/api/free/signup", send("POST", { email: `p${i}@example.nl`, cfg, consent: true }))).status);
out.rate = codes;

// Old unconfirmed sign-ups are removed by the daily list.
for (const [k, v] of store.entries()) if (k.startsWith("f:")) { const r = JSON.parse(v); r.created -= 8 * 86400; store.set(k, JSON.stringify(r)); }
const before = [...store.keys()].filter((k) => k.startsWith("f:")).length;
const cleaned = (await go(env, "/api/free/active", send("GET", undefined, "mail-token-123"))).body;
out.cleanup = { before, pending: cleaned.pending, after: [...store.keys()].filter((k) => /^f[et]?:/.test(k)).length };
console.log(JSON.stringify(out));
