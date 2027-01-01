"""Free and Plus: one rule, one price, and an honest answer about the shop."""
import functools
import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_easy import NODE, WEB, check_data, has_browser, read  # noqa: E402

RULE = (("Gratis:</b> zie wat er aan de hand is.", "Plus:</b> weet precies wat je moet doen, en wij onthouden het voor je."),
        ("Free:</b> see what is going on.", "Plus:</b> know exactly what to do, and we remember it for you."))
OLD = ("Gratis kijk je zelf", "With free you look yourself", "Nu kost alles niets", "Right now everything is free", "Later komt er misschien een Plus-versie", "may come later")
DOWN = "Kopen lukt nu even niet. Probeer het later opnieuw."
OFF = "Plus is nog niet te koop."


class PlusPage(unittest.TestCase):
    html = read("web", "plus", "index.html")

    def test_the_rule_and_the_order(self):
        for lang in RULE:
            for line in lang:
                self.assertIn(line, self.html)
        want = ['class="lead"', 'data-yp="price"', "data-consent", 'data-link="plus_once"', 'id="plans"', 'class="always"', 'id="apparaten"',
                "Kan ik mijn geld terugkrijgen?", "Ik heb een cadeaucode", "Ik betaal liever per maand", 'id="reken"', 'id="berichten"', 'id="live"']
        at = [self.html.index(w) for w in want]
        self.assertEqual(at, sorted(at))
        self.assertEqual(self.html.count('<tr role="row"><th role="rowheader"'), 7)
        self.assertNotIn("Gratis kijk je zelf", self.html)

    def test_everything_the_terms_promise_is_listed(self):
        everything = re.search(r'<ul class="inplus" id="alles">.*?</ul>', self.html, re.S).group(0)
        for nl in ("doorgerekend op jouw verbruik", "60 en 14 dagen", "minstens €75 per jaar", "zo vaak je wilt", "Regel voor regel", "gemeentelijke subsidie",
                   "thuisbatterij goedkoper", "nieuwe belasting of regel", "Op de 1e van de maand", "als de winkel nee zegt", "500 MB",
                   "90 en 30 dagen", "5-jarenplan", "6 maanden voor vervangen", "je straat weer mee te vragen", "je huischeck"):
            self.assertIn(nl, everything)

    def test_dutch_examples_are_dutch(self):
        nl = re.search(r'<div class="phones" data-l="nl">.*?<div class="phones" data-l="en">', self.html, re.S).group(0)
        self.assertEqual(nl.count('class="ntf"'), 4)
        for word in ("Your ", "Example", "Free", "tomorrow"):
            self.assertNotIn(word, nl)


LOCKS = {   # file: the one line of its lock, Dutch and English
    "contract/contract.js": ("Met Plus zie je welk contract, en ligt je mail klaar.", "With Plus you see which contract, and your email is ready."),
    "rekening/rekening.js": ("Met Plus check je zo vaak je wilt, en herinneren we je.", "With Plus you check as often as you like, and we remind you.",
                             "Met Plus zie je welke regels niet kloppen, en ligt je klachtmail klaar.", "With Plus you see which lines are wrong, and your complaint email is ready."),
    "garantie/claim.js": ("Met Plus ligt je antwoord aan de winkel klaar.", "With Plus your reply to the shop is ready."),
    "check/check.js": ("Met Plus zie je alles voor jouw huis: elk contract, elke batterij, en je mail klaar.", "With Plus you see everything for your home: every contract, every battery, and your email ready."),
    "apparaten/app.js": ("Met Plus zie je de komende 5 jaar voor al je apparaten.", "With Plus you see the next 5 years for all your devices."),
}


class Words(unittest.TestCase):
    def test_the_rule_on_help_and_no_old_words(self):
        start = read("web", "start", "index.html")
        for line in ("Gratis: zie wat er aan de hand is. Plus: weet precies wat je moet doen, en wij onthouden het voor je.",
                     "Free: see what is going on. Plus: know exactly what to do, and we remember it for you."):
            self.assertIn(line, start)
        for folder, _, files in os.walk(WEB):
            for name in files:
                if name.endswith((".js", ".html")):
                    src = read(os.path.relpath(os.path.join(folder, name), os.path.dirname(WEB)))
                    for old in OLD:
                        self.assertNotIn(old, src, os.path.join(folder, name))


class Locks(unittest.TestCase):
    def test_all_locks_are_the_shared_one(self):
        for f, lines in LOCKS.items():
            js = read("web", *f.split("/"))
            self.assertIn("ZT.lock({", js, f)
            for line in lines:
                self.assertIn(line, js, f)
            page = read("web", f.split("/")[0], "index.html")
            self.assertIn("assets/launch.js", page, f)      # the launch price in the lock
        for folder, _, files in os.walk(WEB):               # nobody builds a lock of their own
            for name in files:
                if name.endswith((".js", ".html")) and name != "zt.js":
                    src = read(os.path.relpath(os.path.join(folder, name), os.path.dirname(WEB)))
                    self.assertNotIn("lockcard", src, name)
                    self.assertNotIn("Dat zit in Plus.</span>", src, name)

    def test_the_first_screen_says_what_is_free(self):
        self.assertIn("Gratis: hoeveel je kunt besparen. Met Plus: welk contract, met je mail klaar.", read("web", "contract", "index.html"))
        bill = read("web", "rekening", "index.html")
        self.assertIn("Gratis: je eerste check. Met Plus: zo vaak je wilt, met herinnering.", bill)
        self.assertIn("Gratis: of er iets niet klopt, en hoeveel. Met Plus: welke regels, met je klachtmail klaar.", bill)


SALE = r"""
const { chromium } = require("playwright");
const base = process.argv[1], LINKS = {};
["plus_once", "plus_month", "live_month", "live_year", "live_once"].forEach(k => { LINKS[k] = "https://shop.test/" + k; });
(async () => {
  const b = await chromium.launch(), out = {};
  const run = async (name, mode, date, hash) => {
    const c = await b.newContext({ viewport: { width: 360, height: 800 }, locale: "nl-NL" }), p = await c.newPage();
    await p.clock.install({ time: new Date(date + "T11:00:00Z") });
    let go; const answer = new Promise(r => { go = r; }), sent = [];
    await c.route(u => u.origin !== base, async r => {
      const u = r.request().url(), head = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
      if (u.startsWith("https://shop.test/")) return r.fulfill({ body: "shop" });
      if (u.endsWith("/api/checkout")) {
        if (r.request().method() === "POST") sent.push(r.request().postDataJSON());
        return r.fulfill({ json: { url: "https://shop.test/made-for-" + (sent[0] || {}).plan }, headers: head });
      }
      if (!u.endsWith("/config")) return r.abort();
      if (mode === "down") return r.abort();
      if (mode !== "never") await answer;
      else return;
      return r.fulfill({ json: { open: mode === "open", mode: "live", provider: "creem", links: LINKS }, headers: head });
    });
    await p.route(base + "/plus/config.json", r => r.fulfill({ json: { api: "https://plus.test" } }));
    await p.goto(base + "/plus/?lang=nl" + (hash || ""));
    const see = () => p.evaluate(() => {
      const on = e => e.checkVisibility({ visibilityProperty: true });
      const buy = document.querySelector("[data-link=plus_once]");
      return { text: [...document.querySelectorAll(".body > .buy *")].filter(e => !e.children.length && on(e)).map(e => e.textContent.trim()).join(" "),
        price: document.querySelector(".yp").innerText.replace(/\s+/g, " ").trim(), button: on(buy), ready: buy.hasAttribute("href") && buy.getAttribute("aria-disabled") !== "true", faded: getComputedStyle(buy).opacity < 1,
        height: document.querySelector("main").getBoundingClientRect().height, wide: document.documentElement.scrollWidth,
        live: document.querySelector("[data-live]").dataset.state, open: [...document.querySelectorAll(".folds details[open]")].map(d => d.id) };
    });
    await p.waitForFunction(() => !document.documentElement.classList.contains("yp-wait"));
    const o = out[name] = { first: await see() };
    if (mode === "never") await p.clock.runFor(10500);
    go(); await p.waitForTimeout(250);
    o.then = await see();
    if (name === "open") {
      await p.click("[data-link=plus_once]", { force: true }); o.unticked = [p.url(), await p.isVisible("#tickfirst")];
      await p.check(".body > .buy [data-consent]"); o.ticked = await see();
      await p.click("[data-link=plus_once]"); await p.waitForURL("https://shop.test/**"); o.shop = p.url(); o.sent = sent;
    }
    await c.close();
  };
  // Plus Live on its own page: not for sale before 1 March 2027, whatever the server says.
  for (const [name, mode, date] of [["before", "open", "2027-02-28"], ["on", "open", "2027-03-01"], ["off", "off", "2027-03-01"], ["down", "down", "2027-03-01"]]) {
    const c = await b.newContext({ viewport: { width: 360, height: 800 }, locale: "nl-NL" }), p = await c.newPage(), err = [], sent = [];
    p.on("pageerror", e => err.push(e.message));
    await p.clock.install({ time: new Date(date + "T11:00:00Z") });
    await c.route(u => u.origin !== base, r => {
      const u = r.request().url(), head = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
      if (u.startsWith("https://shop.test/")) return r.fulfill({ body: "shop" });
      if (u.endsWith("/api/checkout")) { if (r.request().method() === "POST") sent.push(r.request().postDataJSON()); return r.fulfill({ json: { url: "https://shop.test/made" }, headers: head }); }
      return u.endsWith("/config") && mode !== "down" ? r.fulfill({ json: { open: mode === "open", mode: "live", provider: "creem", links: LINKS }, headers: head }) : r.abort();
    });
    await p.route(base + "/plus/config.json", r => r.fulfill({ json: { api: "https://plus.test" } }));
    const text = sel => p.evaluate(s => document.querySelector(s).innerText.replace(/\s+/g, " ").trim(), sel);
    await p.goto(base + "/plus/?lang=nl"); await p.waitForTimeout(250);
    const o = out["meter " + name] = { line: await text("#live") };
    await p.click("#live a"); await p.waitForURL("**/plus/meter/**"); await p.waitForTimeout(250);
    o.page = await text("[data-live]"); o.buy = await p.isVisible("[data-link=live_year]"); o.once = await p.isVisible("[data-link=live_once]"); o.mail = await p.isVisible("[data-interest-mail]");
    o.wide = await p.evaluate(() => document.documentElement.scrollWidth); o.err = err;
    if (name === "on") { await p.click("[data-link=live_year]", { force: true }); o.unticked = await p.isVisible(".fielderr"); await p.check("[data-consent]"); await p.click("[data-link=live_year]"); await p.waitForURL("https://shop.test/**"); o.sent = sent; }
    await c.close();
  }
  // Who sees what on the monthly check: the free check was on 3 December, so its week is over.
  for (const [who, me] of [["free", null], ["plus", { status: "active", plan: "plus" }], ["gift", { status: "active", plan: "plus", gift: true }], ["ended", { status: "expired" }]]) {
    const c = await b.newContext({ viewport: { width: 360, height: 800 }, locale: "nl-NL" }), p = await c.newPage();
    await p.clock.install({ time: new Date("2026-12-26T11:00:00Z") });
    await c.addInitScript(me => { localStorage.setItem("zt-guard", JSON.stringify({ history: [{ at: "2026-12-03", pay: 120, set: 130, balance: 50, total: 1500 }] })); if (me) localStorage.setItem("zt-plus-link", "a".repeat(32)); }, me);
    await c.route(u => u.origin !== base, r => r.request().url().startsWith("https://plus.test/") ? r.fulfill({ json: me || {}, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } }) : r.abort());
    await p.route(base + "/plus/config.json", r => r.fulfill({ json: { api: "https://plus.test" } }));
    await p.goto(base + "/rekening/?lang=nl"); await p.waitForTimeout(400);
    out["used " + who] = await p.evaluate(() => {
      const d = document.createElement("div"); d.innerHTML = ZT.lock({ from: "x", line: ["Regel", "Line"] }); document.querySelector("main").append(d);
      return new Promise(ok => setTimeout(() => ok({ first: document.querySelector("#firstFree").textContent, lock: d.innerText.replace(/\s+/g, " ").trim(), to: d.querySelector(".btn").getAttribute("href"), wide: document.documentElement.scrollWidth }), 0));
    });
    await c.close();
  }
  const D = "2026-12-26";
  await Promise.all([run("open", "open", D), run("off", "off", D), run("down", "down", D), run("never", "never", D),
    run("lastday", "open", "2027-01-31"), run("after", "open", "2027-02-01"), run("before", "open", "2027-02-28"), run("live", "open", "2027-03-01"),
    ...["plans", "alles", "apparaten", "berichten", "reken", "live"].map(h => run("#" + h, "open", D, "#" + h))]);
  console.log(JSON.stringify(out));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
"""


@unittest.skipUnless(has_browser(), "Playwright with Chromium not installed")
class Sale(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        site = os.path.join(cls.tmp.name, "site")
        shutil.copytree(WEB, site)
        with open(os.path.join(site, "check", "data.json"), "w") as f:
            json.dump(check_data.data(), f)

        class Quiet(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *a):
                pass
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=site))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        r = subprocess.run([NODE, "-e", SALE, f"http://127.0.0.1:{cls.server.server_port}"], capture_output=True, text=True, timeout=120)
        if r.returncode:
            raise AssertionError(r.stderr[-1500:])
        cls.out = json.loads(r.stdout)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.tmp.cleanup()

    def test_price_and_button_from_the_start_and_nothing_moves(self):
        for name in ("open", "off", "never", "after", "live"):
            o = self.out[name]
            self.assertTrue(o["first"]["button"] and not o["first"]["ready"], name)
            self.assertFalse(o["first"]["faded"], name)   # dark from the start, also without the tick
            self.assertNotIn(OFF, o["first"]["text"], name)
            self.assertEqual(o["first"]["height"], o["then"]["height"], name)
            self.assertLessEqual(o["then"]["wide"], 360, name)

    def test_not_for_sale_only_when_the_server_says_so(self):
        self.assertIn(OFF, self.out["off"]["then"]["text"])
        self.assertFalse(self.out["off"]["then"]["button"])
        for name in ("open", "down", "never"):
            self.assertNotIn(OFF, self.out[name]["then"]["text"], name)
        for name in ("down", "never"):
            self.assertIn(DOWN, self.out[name]["then"]["text"], name)
            self.assertFalse(self.out[name]["then"]["ready"], name)
            self.assertTrue(self.out[name]["then"]["faded"], name)
        self.assertNotIn(DOWN, self.out["open"]["then"]["text"])

    def test_the_tick_box_comes_before_the_shop(self):
        o = self.out["open"]
        self.assertIn("/plus/", o["unticked"][0])
        self.assertFalse(o["then"]["faded"])
        self.assertTrue(o["unticked"][1] and o["ticked"]["ready"])
        self.assertEqual(o["shop"], "https://shop.test/made-for-plus_once")
        self.assertEqual((o["sent"][0]["plan"], o["sent"][0]["consent"], o["sent"][0]["lang"]), ("plus_once", True, "nl"))
        self.assertTrue(o["sent"][0]["code"])   # the launch discount

    def test_dates(self):
        for name, price in (("open", "€20,30"), ("lastday", "€20,30"), ("after", "€29"), ("live", "€29")):
            self.assertTrue(self.out[name]["then"]["price"].startswith(price + " voor een heel jaar. Stopt vanzelf."), (name, self.out[name]["then"]["price"]))
        self.assertIn("Vanaf 1 februari 2027 €29.", self.out["lastday"]["then"]["price"])
        self.assertNotIn("Vanaf", self.out["after"]["then"]["price"])
        self.assertEqual((self.out["before"]["then"]["live"], self.out["live"]["then"]["live"]), ("soon", "open"))

    def test_plus_live_has_its_own_page(self):
        m = {k[6:]: v for k, v in self.out.items() if k.startswith("meter ")}
        for k, o in m.items():
            self.assertEqual((o["err"], o["wide"]), ([], 360), k)
            self.assertIn("€4,99", o["page"], k)
        self.assertEqual(m["before"]["line"], "Heb je een slimme meter en wil je live meekijken? Plus Live start op 1 maart 2027. Bekijk Plus Live")
        self.assertEqual(m["on"]["line"], "Heb je een slimme meter en wil je live meekijken? Plus Live is nu te koop. Bekijk Plus Live")
        for k in ("off", "down"):      # after the date, but the server doesn't sell it: no promise and no old date
            self.assertEqual(m[k]["line"], "Heb je een slimme meter en wil je live meekijken? Bekijk Plus Live")
        self.assertIn("Te koop vanaf 1 maart 2027", m["before"]["page"])
        self.assertIn(DOWN, m["down"]["page"])
        self.assertEqual([m[k]["buy"] for k in ("before", "on", "off")], [False, True, False])
        self.assertEqual((m["on"]["once"], m["off"]["mail"], m["on"]["mail"]), (True, True, False))
        self.assertTrue(m["on"]["unticked"])
        self.assertEqual((m["on"]["sent"][0]["plan"], m["on"]["sent"][0]["consent"]), ("live_year", True))

    def test_a_lock_shows_the_price_of_today(self):
        o = self.out["used free"]
        self.assertEqual(o["lock"], "Regel €20,30 voor een heel jaar. Stopt vanzelf. Vanaf 1 februari 2027 €29. Bekijk Plus Heb je al Plus? Open Mijn Plus")
        self.assertEqual((o["to"], o["wide"]), ("../plus/?van=x#plans", 360))

    def test_a_used_free_check_is_said_at_the_start(self):
        for who in ("free", "ended"):
            self.assertIn("Je gratis check deed je op 3 december. Opnieuw checken zit in Plus.", self.out["used " + who]["first"])
        for who in ("plus", "gift"):
            self.assertIn("Met Plus: zo vaak je wilt", self.out["used " + who]["first"])

    def test_old_addresses_open_their_fold(self):
        for a, fold in (("plans", []), ("alles", ["apparaten"]), ("apparaten", ["apparaten"]), ("berichten", ["berichten"]), ("reken", ["reken"]), ("live", [])):   # Plus Live is one line now
            self.assertEqual(self.out["#" + a]["then"]["open"], fold, a)


CHECK = r"""
const { chromium } = require("playwright");
(async () => {
  const base = process.argv[1], b = await chromium.launch(), out = {}, names = JSON.parse(process.argv[2]);
  await Promise.all([["free", null], ["plus", { status: "active", plan: "plus" }], ["ended", { status: "expired" }], ["example", null]].flatMap(([who, me]) => ["battery", "heating", "contract", "all"].map(async cat => {
    const c = await b.newContext({ viewport: { width: 360, height: 800 }, locale: "nl-NL" }), p = await c.newPage(), err = [];
    p.on("pageerror", e => err.push(e.message));
    await c.addInitScript(me => {
      if (me) localStorage.setItem("zt-plus-link", "a".repeat(32));
    }, me);
    await c.route(u => u.origin !== base, r => r.request().url().startsWith("https://plus.test/") ? r.fulfill({ json: me || {}, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } }) : r.abort());
    await p.route(base + "/plus/config.json", r => r.fulfill({ json: { api: "https://plus.test" } }));
    await p.goto(base + "/check/?lang=nl");
    if (who === "example") { await p.click("#s1 [data-sample]"); }
    else {
      await p.evaluate(cat => localStorage.setItem("zt-check", JSON.stringify({ houseM2: "120", houseType: "terraced", built: "1985", solarKwp: "3.6", heatPump: "none", boilerAge: "12", evKm: "0", ctype: "fixed", fixedPrice: "0.31", importKwh: "3300", exportKwh: "2100", gasM3: "1050", ins: [] })), cat);
      await p.goto(base + "/check/?lang=nl&own#" + cat); await p.waitForTimeout(300); await p.click("#s1 [data-hand]");
      if (cat === "all") await p.locator("[data-q=cat] .choice").last().click();
      for (let i = 0; i < 20 && !(await p.isVisible("#res .top")); i++) { await p.click("#s2 [data-next]"); await p.waitForTimeout(40); }
    }
    await p.waitForSelector("#res .top", { timeout: 5000 });
    await p.waitForTimeout(200);
    out[who + " " + cat] = await p.evaluate(names => {
      const res = document.querySelector("#res"), html = res.textContent;
      return { title: res.querySelector("h2").innerText, amount: !!res.querySelector(".amount"), lock: !!res.querySelector(".lockcard"), everything: !!res.querySelector("#results"),
        named: names.filter(n => html.includes(n)), folds: res.querySelectorAll("details.fold").length, dark: [...res.querySelectorAll(".btn.primary")].filter(x => x.checkVisibility()).length, wide: document.documentElement.scrollWidth };
    }, names);
    out[who + " " + cat].err = err;
    await c.close();
  })));
  console.log(JSON.stringify(out));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
"""


@unittest.skipUnless(has_browser(), "Playwright with Chromium not installed")
class HomeCheck(unittest.TestCase):
    """/check/: free is the headline answer, the full list is Plus (Sunil, 26 December 2026)."""

    def test_free_sees_the_answer_and_plus_the_list(self):
        data = check_data.data()
        names = sorted({o["supplier"] for o in data["offers"]} | {b["name"] for b in data["batteries"]})
        with tempfile.TemporaryDirectory() as tmp:
            site = os.path.join(tmp, "site")
            shutil.copytree(WEB, site)
            with open(os.path.join(site, "check", "data.json"), "w") as f:
                json.dump(data, f)

            class Quiet(http.server.SimpleHTTPRequestHandler):
                def log_message(self, *a):
                    pass
            server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=site))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                r = subprocess.run([NODE, "-e", CHECK, f"http://127.0.0.1:{server.server_port}", json.dumps(names)], capture_output=True, text=True, timeout=120)
            finally:
                server.shutdown()
                server.server_close()
        self.assertEqual(r.returncode, 0, r.stderr[-1500:])
        out = json.loads(r.stdout)
        for k, o in out.items():
            who = k.split()[0]
            self.assertEqual((o["err"], o["dark"]), ([], 1), k)
            self.assertLessEqual(o["wide"], 360, k)
            self.assertTrue(o["title"], k)
            if who in ("free", "ended"):
                self.assertEqual((o["lock"], o["everything"], o["named"]), (True, False, []), k)
                self.assertEqual(o["folds"], 3, k)
                self.assertEqual((o["title"], o["amount"]), (out["plus " + k.split()[1]]["title"], out["plus " + k.split()[1]]["amount"]), "the answer itself is the same")
            else:
                self.assertEqual((o["lock"], o["everything"]), (False, True), k)
                self.assertTrue(o["named"], k)


if __name__ == "__main__":
    unittest.main()
