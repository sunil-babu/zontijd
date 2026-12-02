// Runs cloud_worker.js with a fake KV and prints JSON results (used by test_cloud.py).
import { pathToFileURL } from "node:url";
const [, , workerPath, pwHash, sessionKey, password] = process.argv;
const worker = (await import(pathToFileURL(workerPath).href)).default;
const env = { PASSWORD_HASH: pwHash, SESSION_KEY: sessionKey, DASH: { get: async (k) => (k === "page" ? "<p>SECRET-DATA</p>" : null) } };
const go = (path, init = {}) => worker.fetch(new Request("https://zontijd.x.workers.dev" + path, init), env);
const form = (pw) => ({ method: "POST", body: new URLSearchParams({ password: pw }),
  headers: { "Content-Type": "application/x-www-form-urlencoded" } });
const out = {};
let r = await go("/");
out.anon = { status: r.status, leaks: (await r.text()).includes("SECRET-DATA") };
r = await go("/login", form("wrong-password"));
out.wrong = { status: r.status, cookie: r.headers.get("Set-Cookie") };
r = await go("/login", form(password));
const setCookie = r.headers.get("Set-Cookie") || "";
out.right = { status: r.status, secure: /Secure/.test(setCookie) && /HttpOnly/.test(setCookie) };
const c = setCookie.split(";")[0];
r = await go("/", { headers: { Cookie: "other=1; " + c } });
out.withCookie = { status: r.status, shows: (await r.text()).includes("SECRET-DATA"), cache: r.headers.get("Cache-Control") };
r = await go("/", { headers: { Cookie: c.slice(0, -1) + "0" } });
out.forged = { shows: (await r.text()).includes("SECRET-DATA") };
console.log(JSON.stringify(out));
