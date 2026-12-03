// ZonTijd dashboard on Cloudflare (free Workers plan).
// The phone uploads the finished page to Workers KV every 15 minutes; this Worker shows it
// only after the right password. Nothing is public: without the password you see a login form.
// Bindings (set by cloud.py): DASH (KV), PASSWORD_HASH and SESSION_KEY (secrets).

const COOKIE = "zt";
const DAYS = 180;
const BASE = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
};

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256(text) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

async function sessionToken(env) {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SESSION_KEY), { name: "HMAC", hash: "SHA-256" },
    false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode("session:" + env.PASSWORD_HASH)));
}

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function cookie(req, name) {
  for (const part of (req.headers.get("Cookie") || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function page(body, status = 200, extra = {}) {
  return new Response(body, { status, headers: { ...BASE, "Content-Type": "text/html; charset=utf-8", ...extra } });
}

function loginForm(wrong) {
  return page(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>ZonTijd</title>
<style>:root{--page:#f7f4ee;--card:#fff;--ink:#13213a;--ink2:#5d6574;--line:#e3ddd2;--btn:#13213a;--btn-ink:#fff}
@media(prefers-color-scheme:dark){:root{--page:#171511;--card:#221f1a;--ink:#f2ede4;--ink2:#a7a092;--line:#3a352e;
--btn:#e9e3d7;--btn-ink:#13213a}}
body{font:15px/1.45 Poppins,"Segoe UI",system-ui,sans-serif;background:var(--page);color:var(--ink);display:grid;
place-items:center;min-height:100vh;margin:0}form{background:var(--card);padding:30px 28px;border-radius:20px;
box-shadow:0 6px 20px rgba(19,33,58,.06);border:1px solid rgba(19,33,58,.07);width:min(340px,88vw)}
small{color:var(--ink2)}h1{font-size:24px;margin:2px 0 12px}input,button{font:inherit;width:100%;box-sizing:border-box;
padding:12px 14px;margin-top:10px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
button{background:var(--btn);color:var(--btn-ink);border:0;border-radius:999px;font-weight:600}p{color:#d0492f;margin:10px 0 0}</style></head>
<body><form method="post" action="/login"><small>ZonTijd</small><h1>Energy insights</h1>
<input type="password" name="password" placeholder="Password" autocomplete="current-password" autofocus required>
<button>Open dashboard</button>${wrong ? "<p>Wrong password.</p>" : ""}</form></body></html>`, wrong ? 401 : 200);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", { headers: BASE });
    }
    if (!env.PASSWORD_HASH || !env.SESSION_KEY) {
      return page("Not set up yet. Run setup_cloud.sh on the phone.", 503);
    }
    const token = await sessionToken(env);

    if (url.pathname === "/login" && req.method === "POST") {
      const form = await req.formData();
      const pw = String(form.get("password") || "");
      if (same(await sha256(env.SESSION_KEY + ":" + pw), env.PASSWORD_HASH)) {
        return new Response(null, { status: 303, headers: { ...BASE, Location: "/",
          "Set-Cookie": `${COOKIE}=${token}; Max-Age=${DAYS * 86400}; Path=/; Secure; HttpOnly; SameSite=Strict` } });
      }
      await new Promise((r) => setTimeout(r, 1000));  // slows down guessing
      return loginForm(true);
    }
    if (url.pathname === "/logout") {
      return new Response(null, { status: 303, headers: { ...BASE, Location: "/",
        "Set-Cookie": `${COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict` } });
    }
    if (!same(cookie(req, COOKIE), token)) return loginForm(false);

    const html = await env.DASH.get("page");
    if (!html) return page("No page uploaded yet. The phone sends one every 15 minutes.", 503);
    return page(html);
  },
};
