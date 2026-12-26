// Walks through /straatdeal/ in Chromium with the real Worker behind it (SQLite as D1, mails caught in a list).
// node street_page_check.cjs <repo> [folder for screenshots]   → JSON {check: [got, wanted]}
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os");
const { DatabaseSync } = require("node:sqlite"), { chromium } = require("playwright");
const [root, shots] = process.argv.slice(2), TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" };
(async () => {
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "street-")), "w.mjs");
  fs.copyFileSync(path.join(root, "plus_worker.js"), copy);
  const mod = await import("file://" + copy), sql = new DatabaseSync(":memory:"), kv = new Map(), mails = [];
  for (const q of [...mod.FREE_SCHEMA, ...mod.STREET_SCHEMA]) sql.exec(q);
  const stmt = (q, a = []) => ({ q, a, bind: (...x) => stmt(q, x), first: async () => sql.prepare(q).get(...a) || null, all: async () => ({ results: sql.prepare(q).all(...a) }), run: async () => sql.prepare(q).run(...a) });
  const env = { PLUS: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async (k) => kv.delete(k), list: async () => ({ keys: [], list_complete: true }) },
    FREEDB: { prepare: (q) => stmt(q), batch: async (l) => l.map((x) => sql.prepare(x.q).run(...x.a)) }, JOB_TOKEN: "job", RESEND_KEY: "x", MAIL_FROM: "x@y.nl", CREEM_KEY: "c", CREEM_WEBHOOK_SECRET: "s", STREET: "on" };
  const real = globalThis.fetch;
  globalThis.fetch = async (u, i) => (String(u).includes("resend") ? (mails.push(JSON.parse(i.body)), new Response("{}")) : String(u).includes("ntfy") ? new Response("{}") : real(u, i));
  let n = 0;
  const work = (method, p, body, auth) => mod.default.fetch(new Request("https://w.test" + p, { method, body: body || undefined, headers: { "CF-Connecting-IP": "1.1.1." + (n++ % 250), ...(auth ? { Authorization: auth } : {}) } }), env);
  const job = async (p, body) => (await work("POST", "/api/job/street" + p, JSON.stringify(body), "Bearer job")).json();
  const server = http.createServer(async (q, s) => {
    const p = new URL(q.url, "http://x").pathname;
    if (p === "/plus/config.json") { s.setHeader("Content-Type", "application/json"); s.end(JSON.stringify({ api: base + "/w" })); return; }
    if (p.startsWith("/w/")) { let b = ""; for await (const c of q) b += c; const r = await work(q.method, p.slice(2), b, q.headers.authorization); s.statusCode = r.status; s.setHeader("Content-Type", "application/json"); s.end(await r.text()); return; }
    const f = path.join(root, "web", p.endsWith("/") ? p + "index.html" : p);
    if (!fs.existsSync(f)) { s.statusCode = 404; s.end(); return; }
    s.setHeader("Content-Type", TYPES[path.extname(f)] || "application/octet-stream"); s.end(fs.readFileSync(f));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = "http://127.0.0.1:" + server.address().port, out = {}, errors = [], outside = [];
  const eq = (k, got, want) => { out[k] = [got, want]; };
  const b = await chromium.launch();
  const device = async (o = {}) => {
    const c = await b.newContext({ viewport: { width: 360, height: 760 }, locale: "nl-NL", ...o }), p = await c.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => { if (!r.url().startsWith("data:") && /2151|Jansen|buur/i.test(r.url())) outside.push(r.url()); });
    await c.route((u) => u.origin !== base, (r) => r.abort());
    return p;
  };
  const open = async (p, u) => { await p.goto("about:blank"); await p.goto(base + "/straatdeal/" + u); await p.waitForTimeout(500); };
  const see = (p) => p.evaluate(() => [...document.querySelectorAll("main h1, main h2")].find((x) => x.checkVisibility()).innerText.trim());
  const wide = [], shot = async (p, name) => { wide.push(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)); if (shots) await p.screenshot({ path: path.join(shots, name + ".png"), fullPage: true }); };
  const linkOf = (m) => m.text.match(/\/straatdeal\/(#[0-9a-f.]+)/)[1];

  const A = await device(), B = await device();
  env.STREET = "off"; await open(A, ""); eq("off", await see(A), "Samen met de straat, minder betalen"); eq("off shows no tool", await A.isVisible("#tool"), false); await shot(A, "0-off");
  env.STREET = "on"; await open(A, ""); eq("on without an offer stays closed", await A.isVisible("#tool"), false);
  const deal = { contractor: "Voorbeeld <b>Goten</b>", contact: "06 00000000", kvk: "12345678", checked: null, area: ["2151"], p1: 8900, p3: 7500, p6: 5900, what_nl: "Dakgoot voor en achter", what_en: "Gutter, front and back",
    not_nl: "Hoge daken", not_en: "High roofs", min_homes: 2, valid_until: "2099-12-31", fee: 0, service: "goot" };
  await job("/deal", deal); await job("/deal", { ...deal, service: "raam", p1: 4500, p3: 3800, p6: 3200, what_nl: "Alle ramen, buitenkant", what_en: "All windows, outside", fee: 500 });
  sql.exec("UPDATE street_deals SET created = created - 9 WHERE service = 'goot'");      // the order of the list
  env.STREET = "test"; await open(A, ""); eq("test mode is invisible", await A.isVisible("#tool"), false);
  await open(A, "?test"); eq("test mode with ?test", await A.isVisible("#tool"), true);
  env.STREET = "on"; await open(A, ""); await shot(A, "1-vraag");
  const fill = async (p, pc, nr) => { await p.fill("#postcode", pc); await p.fill("#nr", nr); await p.click("#s2 [data-next]"); await p.waitForTimeout(500); };
  const next = (p) => p.click("#s2 [data-next]");
  await A.click("[data-hand]"); eq("asks which service", await see(A), "Wat wil je laten doen?"); await shot(A, "2-dienst");
  await A.click("#s2 .choice >> nth=0"); await next(A); await A.waitForTimeout(200);
  await fill(A, "21", "12"); eq("wrong postcode is explained", (await A.innerText("#s2 .fielderr")).startsWith("Vul je postcode in"), true); await shot(A, "3-adres");
  await fill(A, "1011 AB", "12"); eq("outside the area", await see(A), "In jouw straat kan het nog niet");
  await A.goBack(); await A.waitForTimeout(200); await fill(A, "2151 ab", "12"); eq("nobody yet", await see(A), "Jij kunt de eerste zijn"); await shot(A, "4-antwoord");
  eq("the contractor's name is text, not HTML", (await A.innerText("#res")).includes("Voorbeeld <b>Goten</b>"), true);
  await A.reload(); await A.waitForTimeout(700); eq("a refresh keeps the answer", await see(A), "Jij kunt de eerste zijn");
  await A.click("#join .btn"); eq("name is asked first", await A.innerText("#jerr"), "Vul je naam in.");
  await A.fill("#jname", "Jansen"); await A.fill("#jemail", "a@example.nl"); await A.click(".nav [data-setlang=en]"); await A.waitForTimeout(200);
  eq("switching language keeps what was typed", [await A.inputValue("#jname"), (await see(A))], ["Jansen", "You can be the first"]); await A.click(".nav [data-setlang=nl]");
  await A.click("#join .btn"); eq("terms", (await A.innerText("#jerr")).startsWith("Zet een vinkje"), true);
  await A.check("#jok"); await A.click("#join .btn"); await A.waitForTimeout(400);
  eq("check your mail", [await A.isVisible("#sent"), mails.length, mails[0].to[0]], [true, 1, "a@example.nl"]); await shot(A, "5-mail");
  await open(A, linkOf(mails[0])); eq("the link confirms", await see(A), "Je doet mee"); eq("the link leaves the address bar", new URL(A.url()).hash, ""); await shot(A, "6-mee");
  await A.reload(); await A.waitForTimeout(500); eq("a refresh stays signed in", await see(A), "Je doet mee");
  const said = await A.inputValue("#say"), share = said.split("\n").pop();
  eq("the shared link has only a code", /\/straatdeal\/\?d=[2-9a-z]{6}$/.test(share), true); eq("the message has the real prices and no name", [said.includes("€ 59 per huis in plaats van € 89"), /Jansen|2151/.test(said)], [true, false]);
  const app = (k) => A.getAttribute(`[data-app=${k}]`, "href"), textOf = (u, k) => new URL(u).searchParams.get(k);
  eq("WhatsApp and Nextdoor get the same text", [textOf(await app("wa"), "text") === said, textOf(await app("nd"), "body") === said, (await app("nd")).startsWith("https://nextdoor.com/sharekit/?source=zontijd&body=")], [true, true, true]);
  await A.fill("#say", "Eigen tekst & meer\n" + share); eq("also after changing it", [textOf(await app("wa"), "text"), textOf(await app("nd"), "body")], ["Eigen tekst & meer\n" + share, "Eigen tekst & meer\n" + share]);
  eq("one dark button", await A.evaluate(() => [...document.querySelectorAll("main .btn.primary")].filter((x) => x.checkVisibility()).length), 1);
  await A.click("#note summary"); await A.evaluate(() => { window.print = () => { window.printed = 1; }; }); await A.click("[data-print]"); await shot(A, "6b-briefje");
  const paper = await A.innerText("#prev"); eq("the note: prices, contractor, no name", [["€ 89", "€ 75", "€ 59", "Voorbeeld <b>Goten</b>"].every((x) => paper.includes(x)), /Jansen/.test(paper), await A.evaluate(() => window.printed)], [true, false, 1]);
  const pdf = await A.pdf({ preferCSSPageSize: true, printBackground: true, path: shots ? path.join(shots, "note.pdf") : undefined }); eq("one sheet of paper", (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length, 1);
  await open(B, "?d=" + share.slice(-6)); eq("the neighbour sees the count, no name", [(await B.innerText("#s1")).includes("1 huis doet mee in deze straat"), (await B.innerText("body")).includes("Jansen")], [true, false]); await shot(B, "7-buur");
  await B.click("[data-hand]"); eq("and is not asked which service", await see(B), "Waar woon je?"); await fill(B, "2151 AC", "7"); eq("other side of the street", await see(B), "1 huis doet mee");
  await B.fill("#jname", "Bakker"); await B.fill("#jemail", "b@example.nl"); await B.check("#jok"); await B.click("#join .btn"); await B.waitForTimeout(400);
  await open(B, linkOf(mails[1])); eq("two homes", (await B.innerText("#mine .lead")).startsWith("2 huizen doen mee. Dat is genoeg"), true);
  const in14 = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  const asked = await job("/date", { group: share.slice(-6), day: in14, slot: "09:00-13:00" }); eq("both asked", [asked.homes, asked.price, asked.mail.sent], [2, 8900, 2]);
  await open(A, linkOf(mails[2])); eq("a date", await see(A), "Er is een datum. Doe je mee?"); await shot(A, "8-datum");
  await A.click("[data-answer=yes]"); await A.waitForTimeout(400); eq("yes", await see(A), "Je zei ja");
  await open(B, linkOf(mails[3])); await B.click("[data-answer=yes]"); await B.waitForTimeout(400);
  sql.exec("UPDATE street_groups SET answer_by = '2020-01-01'");
  eq("the run sets it", (await job("/run", {})).set, 1);
  await A.reload(); await A.waitForTimeout(500); eq("it is going ahead", await see(A), "Het gaat door"); await shot(A, "9-gaat-door");
  const file = async (k) => { const [f] = await Promise.all([A.waitForEvent("download"), A.click(`[data-ics=${k}]`)]); return fs.readFileSync(await f.path(), "utf8"); };
  const ics = await file("day"), year = await file("year");
  eq("in the calendar", [ics.includes("DTSTART;VALUE=DATE:" + in14.replace(/-/g, "")), /RRULE/.test(ics), year.includes("DTSTART;VALUE=DATE:" + (+in14.slice(0, 4) + 1)), year.includes("RRULE:FREQ=YEARLY")], [true, false, true, true]);
  await B.click(".nav [data-setlang=en]"); await B.reload(); await B.waitForTimeout(500); eq("in English", await see(B), "It is going ahead"); await shot(B, "10-english");
  await B.click("#mine details >> nth=1"); await B.click("[data-stop]"); await B.waitForTimeout(400); eq("stopped", [await see(B), sql.prepare("SELECT COUNT(*) AS n FROM street_homes").get().n], ["You have stopped", 1]);
  await open(B, linkOf(mails[3])); eq("the old link", await see(B), "This link no longer works");
  const C = await device({ viewport: { width: 1280, height: 800 } }); await open(C, ""); await C.click("[data-hand]"); await C.click("#s2 .choice >> nth=1"); await next(C); await C.waitForTimeout(200); await fill(C, "2151AB", "3"); await shot(C, "11-computer");
  const links = async (state) => { env.STREET = state; const p = await device(), r = []; for (const u of ["/alles/", "/apparaten/"]) { await p.goto(base + u + "?test"); await p.waitForTimeout(600); r.push(await p.evaluate(() => getComputedStyle(document.querySelector("[data-street-on]")).display !== "none")); } return r; };
  eq("other pages link to it only when it is on", [await links("off"), await links("test"), await links("on")], [[false, false], [false, false], [true, true]]);
  eq("a contractor who pays: the page says so", (await C.innerText("#res .who")).includes("De vakman betaalt ons een vast bedrag per huis"), true);
  await C.click("#s3 [data-again]"); await C.waitForTimeout(200); eq("fill in again", [await see(C), await C.inputValue("#nr")], ["Samen met de straat, minder betalen", ""]);
  eq("no errors", errors, []); eq("nothing wider than the screen", wide.filter((x) => x > 0), []); eq("no address or name in any link", outside, []);
  await b.close(); server.close();
  console.log(JSON.stringify(out));
})().catch((e) => { console.error(e); process.exit(1); });
