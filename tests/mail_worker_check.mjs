// Runs the email-alert part of plus_worker.js against a fake KV and a fake Resend.
// Prints one JSON object with what happened (used by test_mail.py).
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
const go = async (env, path, init = {}) => {
  const r = await W.fetch(new Request("https://zontijd-plus.x.workers.dev" + path, init), env);
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch (e) { body = text; }
  return { status: r.status, body };
};
const post = (tok, body) => ({ method: "POST", headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" }, body: JSON.stringify(body) });
const out = {};

// Mail only: no payment keys, so Plus itself is closed but email works.
const env = { PLUS: KV, RESEND_KEY: "re_x", MAIL_FROM: "ZonTijd <plus@zontijd.nl>", MAIL_TOKEN: "mail-token-123" };
out.closedPlus = (await go(env, "/api/me", { headers: { Authorization: "Bearer xxxxxxxxxxxxxxxxxxxxxxxx" } })).status;
out.noAuth = (await go(env, "/api/mail", post("wrong-token-wrong-token", { to: "a@b.nl", subject: "s", text: "t" }))).status;
out.send = (await go(env, "/api/mail", post("mail-token-123", { to: "Jan@Example.nl", subject: "ZonTijd: morgen", text: "Was om 13:00", lang: "nl" }))).body;
const m = mails[0] || {};
out.mail = { to: m.to, subject: m.subject, hasLink: /\/u\?e=[^&\s]+&s=[0-9a-f]{32}/.test(m.text || ""), oneClick: (m.headers || {})["List-Unsubscribe-Post"],
  listUnsub: /^<https:\/\/zontijd-plus\.x\.workers\.dev\/u\?/.test((m.headers || {})["List-Unsubscribe"] || ""), nl: (m.text || "").includes("Geen ZonTijd-mails meer") };
const link = ((m.headers || {})["List-Unsubscribe"] || "").slice(1, -1).replace("https://zontijd-plus.x.workers.dev", "");
out.unsubGet = await go(env, link);
out.unsubGet = { status: out.unsubGet.status, asks: String(out.unsubGet.body).includes("Afmelden") };
out.afterGetStillSends = (await go(env, "/api/mail", post("mail-token-123", { to: "jan@example.nl", subject: "x", text: "y" }))).body.sent;
out.unsubPost = (await go(env, link, { method: "POST" })).status;
out.afterUnsub = (await go(env, "/api/mail", post("mail-token-123", { to: "jan@example.nl", subject: "x", text: "y" }))).body;
out.badSig = (await go(env, link.replace(/s=[0-9a-f]{4}/, "s=0000"), { method: "POST" })).status;
out.resub = (await go(env, link + "&on=1", { method: "POST" })).status;
out.afterResub = (await go(env, "/api/mail", post("mail-token-123", { to: "jan@example.nl", subject: "x", text: "y" }))).body.sent;
out.badEmail = (await go(env, "/api/mail", post("mail-token-123", { to: "nope", subject: "x", text: "y" }))).body;

// No Resend key: mail is off.
out.mailOff = (await go({ PLUS: KV, MAIL_TOKEN: "mail-token-123" }, "/api/mail", post("mail-token-123", { to: "a@b.nl" }))).status;

// A Plus Live device with its personal link: only to the address chosen on My Plus.
const sha = async (t) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const tok = "device-token-abcdefghijklmnop";
const sid = "a".repeat(32);
store.set("t:" + await sha(tok), sid);
store.set("s:" + sid, JSON.stringify({ status: "active", plan: "live", topic: "zontijd-plus-x", ths: [await sha(tok)] }));
const penv = { ...env, JOB_TOKEN: "job-token", CREEM_KEY: "creem_test_x", CREEM_WEBHOOK_SECRET: "whsec" };
out.deviceEmailOff = (await go(penv, "/api/mail", post(tok, { subject: "x", text: "y", to: "other@evil.nl" }))).body;
const auth = (method, body) => ({ method, headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" }, body: JSON.stringify(body) });
out.badChoice = (await go(penv, "/api/alerts", auth("PUT", { alerts: "sms" }))).status;
out.needEmail = (await go(penv, "/api/alerts", auth("PUT", { alerts: "email", email: "" }))).status;
out.choose = (await go(penv, "/api/alerts", auth("PUT", { alerts: "both", email: "Piet@Example.nl", lang: "en" }))).body;
mails.length = 0;
out.deviceSend = (await go(penv, "/api/mail", post(tok, { subject: "x", text: "y", to: "other@evil.nl" }))).body;
out.deviceTo = mails[0] && mails[0].to;
out.deviceEn = !!(mails[0] && mails[0].text.includes("No more ZonTijd emails"));
for (let i = 0; i < 25; i++) await go(penv, "/api/mail", post(tok, { subject: "x", text: "y" }));
out.deviceCapped = (await go(penv, "/api/mail", post(tok, { subject: "x", text: "y" }))).body;
out.jobList = (await go(penv, "/api/job/subscribers", { headers: { Authorization: "Bearer job-token" } })).body;
out.backToNtfy = (await go(penv, "/api/alerts", auth("PUT", { alerts: "ntfy", email: "piet@example.nl" }))).body;
out.storedEmail = JSON.parse(store.get("s:" + sid)).email;
console.log(JSON.stringify(out));
