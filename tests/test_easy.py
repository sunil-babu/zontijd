"""Easy for everyone from 25 to 65: one menu, six questions, the same three steps on every tool.

The first classes only read the files. `Browser` opens every tool in Chromium (needs node with Playwright,
otherwise it is skipped) and checks what a visitor sees: the parts in the same order, and an example that
leaves no trace."""
import glob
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

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
sys.path.insert(0, ROOT)
sys.path.insert(0, WEB)
import check_data  # noqa: E402

NODE = shutil.which("node")

# Every tool with the three steps. Mijn huis (apparaten) also has them, but opens on the list when there is one.
TOOLS = ("contract", "rekening", "garantie", "apparaten", "check", "jaar", "setup", "huischeck", "oppaskaart", "huispaspoort", "rapport")

QUESTIONS = [
    ("rapport/", "Wat kost 2027 mij precies?", "What will 2027 cost me exactly?"),
    ("contract/", "Betaal ik te veel voor energie?", "Am I paying too much for energy?"),
    ("rekening/", "Klopt mijn maandbedrag of jaarafrekening?", "Is my monthly amount or yearly bill right?"),
    ("garantie/", "Er is iets kapot. Wat nu?", "Something is broken. What now?"),
    ("apparaten/", "Ik wil garantie en onderhoud niet vergeten", "I don’t want to forget warranties and service"),
    ("check/", "Loont een batterij, warmtepomp of isolatie?", "Is a battery, heat pump or insulation worth it?"),
]

# Addresses with a # that are in emails, on printed cards and in links from other sites.
ANCHORS = {
    "contract": ("faq",), "rekening": ("jaar", "maand"), "rapport": ("make", "shots", "prijs", "berichten", "faq", "plus"),
    "apparaten": ("eerst", "score", "cloud"), "plus": ("plans", "alles", "berichten", "reken", "live", "apparaten"), "voorwaarden": ("garantie",), "jaar": ("card",),
}


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as f:
        return f.read()


def pages():
    """Every page of the site: its folder below web/ ("" is the start page)."""
    return sorted("" if folder == WEB else os.path.relpath(folder, WEB).replace(os.sep, "/") for folder, _, files in os.walk(WEB) if "index.html" in files)


def published():
    """What pages.yml puts on the site: the files and folders it copies from web/, and the files a script in it writes."""
    copied, made = [], []
    for line in read(".github", "workflows", "pages.yml").splitlines():
        line = line.split(" #")[0].strip()
        if line.startswith("cp "):
            copied += [w[4:].rstrip("/") for w in line.split() if w.startswith("web/")]
        made += re.findall(r"\bsite/([\w./-]+)", line)   # written by a script in the workflow
    return copied, made


class Menu(unittest.TestCase):
    def test_four_items_with_these_names(self):
        js = read("web", "assets", "zt.js")
        menu = js[js.index("function menu()"):js.index("function menuLinks(")]
        self.assertEqual(re.findall(r'\["(\w+)", "([^"]*)", "([^"]+)", "([^"]+)", "\w+"\]', menu), [
            ("start", "", "Start", "Start"), ("energy", "contract/", "Energie", "Energy"),
            ("broken", "garantie/", "Kapot?", "Broken?"), ("house", "apparaten/", "Mijn huis", "My house")])

    def test_every_page_can_be_reached(self):
        """Through one of the four (the list at the end of a page) or through /alles/, Hulp, Plus or the footer."""
        js = read("web", "assets", "zt.js")
        table = js[js.index("var PAGES = {"):js.index("var TITLES")]
        lists = {m[1].strip("/") for m in re.findall(r'\["(energy|broken|house)", "([^"]+)", "[^"]+", "[^"]+"\]', table)}
        links = set(re.findall(r'href="\.\./([\w/-]+)/(?:[#?][^"]*)?"', read("web", "alles", "index.html")))
        links |= set(re.findall(r'href="\.\./([\w/-]+)/(?:[#?][^"]*)?"', read("web", "plus", "index.html")))
        links |= {"plus/" + x for x in re.findall(r'href="(live|mijn|meter)/', read("web", "plus", "index.html"))}
        fixed = {"", "alles", "start", "plus", "over", "privacy", "voorwaarden"}   # the start page, Hulp, the menu and the footer
        # Only with a link of your own: the password page, the gift card, the page for estate agents and the pages for owners and friends.
        own = {"live", "makelaars", "cadeau", "cadeau/kaart", "contact", "insights", "bouw",
               "straatdeal"}   # switched off until there is a contractor (setup_straatdeal.sh); the links come with the texts
        lost = [p for p in pages() if p not in lists | links | fixed | own]
        self.assertEqual(lost, [])

    def test_never_a_version_for_older_people(self):
        for p in pages():
            self.assertNotRegex(read("web", *filter(None, p.split("/")), "index.html"), r"(?i)\b(ouderen|senioren|65-?plus|seniors|elderly)\b", p)


class AllPages(unittest.TestCase):
    """The folded list "Alle pagina's" / "All pages" in the footer."""
    OWN = {"live", "cadeau/kaart", "straatdeal"}   # the password page, the page that prints gift cards, and one that is still switched off

    def listed(self):
        js = read("web", "assets", "zt.js")
        table = js[js.index("var ALL = ["):js.index("function allPages(")]
        return re.findall(r'\["([\w/-]*)", "([^"]+)", "([^"]+)"\]', table)

    def test_every_listed_page_is_published(self):
        copied, _ = published()
        paths = [p.strip("/") for p, _, _ in self.listed()]
        self.assertGreater(len(paths), 20)
        self.assertEqual(len(paths), len(set(paths)))
        for p in paths:
            if p == "demo":   # made by demo.py, not a folder in web/
                self.assertIn("python demo.py", read(".github", "workflows", "pages.yml"))
                continue
            self.assertIn(p, pages())
            f = (p + "/index.html").lstrip("/")
            self.assertTrue(any(f == c or f.startswith(c + "/") for c in copied), f"/{p}/ is in the footer, but pages.yml does not publish it")

    def test_every_public_page_is_listed(self):
        paths = {p.strip("/") for p, _, _ in self.listed()}
        self.assertEqual([p for p in pages() if p not in paths | self.OWN], [])
        self.assertFalse(paths & self.OWN)


class About(unittest.TestCase):
    def test_linked_in_the_footer_and_not_in_the_menu(self):
        js = read("web", "assets", "zt.js")
        foot = js[js.index("function footer("):js.index("function closeScreen(")]
        self.assertIn("'over/\">' + L(\"Over ZonTijd\", \"About ZonTijd\")", foot)
        self.assertNotIn("over/", js[js.index("function menu()"):js.index("function langSwitch(")])


class Language(unittest.TestCase):
    def test_nl_en_at_the_top_and_nowhere_else(self):
        js = read("web", "assets", "zt.js")
        nav, foot = js[js.index("function nav("):js.index("function moreList(")], js[js.index("function footer("):]
        self.assertEqual(nav.count("langSwitch()"), 1)
        self.assertNotIn("langSwitch()", foot)
        self.assertEqual(js.count("data-setlang=\""), 1)
        for p in pages():
            if p != "live":   # the lock screen of the live dashboard has no second language
                html = read("web", *filter(None, p.split("/")), "index.html")
                self.assertRegex(html, r'<header class="nav"', p)
                self.assertNotIn("data-setlang", html, p)


class Published(unittest.TestCase):
    def test_every_file_a_page_loads_is_published(self):
        """pages.yml copies whole folders for most pages, but names the files one by one for some (/check/)."""
        copied, made = published()
        for p in pages():
            for link in set(re.findall(r'(?:src|href)="([^"#?:]+\.(?:js|css|svg|jpg|png|webp|mp4|json))(?:\?[^"]*)?"', read("web", *filter(None, p.split("/")), "index.html"))):
                f = os.path.normpath(os.path.join(p, link)).replace(os.sep, "/")
                self.assertTrue(f in made or any(f == c or f.startswith(c + "/") for c in copied), f"/{p}/ loads {f}, which pages.yml does not publish")


class Colours(unittest.TestCase):
    def test_same_colours_when_the_phone_is_in_dark_mode(self):
        """The design is light only: a dark phone must not turn the yellow start page brown."""
        self.assertIn("color-scheme:only light", read("web", "assets", "zt.css"))
        for f in glob.glob(os.path.join(ROOT, "web", "**", "*.*"), recursive=True):
            if f.endswith((".css", ".html", ".js")):
                with open(f, encoding="utf-8") as h:
                    self.assertNotIn("prefers-color-scheme:dark", h.read().replace(" ", ""), f)


class Start(unittest.TestCase):
    def test_six_questions(self):
        html = read("web", "index.html")
        got = re.findall(r'<li(?: class="y2027")?><a href="([^"]+)">.*?<span data-l="nl">([^<]+)</span><span data-l="en">([^<]+)</span>.*?</a></li>', html)
        self.assertEqual(got, QUESTIONS)

    def test_both_languages_everywhere(self):
        for p in pages():
            html = read("web", *filter(None, p.split("/")), "index.html")
            if 'data-l="' in html:
                self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'), p)


class Steps(unittest.TestCase):
    def test_every_question_has_a_title_and_one_shared_button(self):
        for p in TOOLS:
            html = read("web", p, "index.html")
            for q in re.findall(r'<div class="q" data-q="([\w-]+)"[^>]*>(.{0,200})', html, re.S):
                self.assertRegex(q[1], r'^\s*<div class="top"><h2', f"{p}: {q[0]}")

    def test_the_answer_is_built_in_one_place(self):
        js = read("web", "assets", "zt.js")
        a = js[js.index("function answer(o) {"):js.index("function tool(o) {")]
        order = ["o.title", "o.amount", "o.text", "Wat doe je nu?", "o.steps", "o.button", "o.folds", "Opnieuw invullen", "o.cond"]
        at = [a.index(x) for x in order]
        self.assertEqual(at, sorted(at))
        for p in TOOLS:
            code = "".join(read("web", p, f) for f in os.listdir(os.path.join(WEB, p)) if f.endswith((".js", ".html")))
            self.assertIn("ZT.tool({", code, p)
            if p != "apparaten":
                self.assertIn("ZT.answer(", code, p)

    def test_old_addresses_still_work(self):
        for p, ids in ANCHORS.items():
            code = "".join(read("web", p, f) for f in os.listdir(os.path.join(WEB, p)) if f.endswith((".js", ".html")))
            for i in ids:
                self.assertRegex(code, rf'id="{i}"|"{i}"\]|, "{i}"|"#{i}"', f"/{p}/#{i}")

    def test_drafts_are_on_the_privacy_page(self):
        self.assertEqual(read("web", "privacy", "index.html").count("<code>zt-draft</code>"), 2)


SCRIPT = r"""
const { chromium } = require('playwright');
(async () => {
  const [base, tools] = [process.argv[1], JSON.parse(process.argv[2])];
  const b = await chromium.launch(), out = {};
  const dump = () => new Promise(ok => {
    const o = indexedDB.open('zontijd-vault'), store = JSON.stringify(Object.entries(localStorage).sort());
    o.onupgradeneeded = e => { e.target.transaction.abort(); };
    o.onerror = () => ok([store, 'none']);
    o.onsuccess = () => {
      const db = o.result, names = [...db.objectStoreNames], all = {};
      if (!names.length) { db.close(); ok([store, '{}']); return; }
      const t = db.transaction(names);
      names.forEach(n => { t.objectStore(n).getAll().onsuccess = e => { all[n] = e.target.result; }; });
      t.oncomplete = () => { db.close(); ok([store, JSON.stringify(all)]); };
    };
  });
  await Promise.all(tools.map(async t => {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'nl-NL' }), p = await c.newPage(), err = [];
    p.on('pageerror', e => err.push(e.stack.slice(0, 300)));
    await c.route(u => u.origin !== new URL(base).origin, r => r.abort());
    await p.goto(base + '/' + t + '/?test'); await p.waitForTimeout(900);
    const first = await p.evaluate(() => {
      const s = document.querySelector('#s1'), seen = x => x.checkVisibility(), at = q => { const e = [...s.querySelectorAll(q)].find(seen); return e ? Math.round(e.getBoundingClientRect().top + scrollY) : -1; };
      return { order: ['.steps', 'h1', '.lead', '.need', '.btn.primary', '[data-sample]', '.worry'].map(at), dark: [...s.querySelectorAll('.btn.primary')].filter(seen).length, need: s.querySelectorAll('.need li').length };
    });
    const before = await p.evaluate(dump);
    await p.click('#s1 [data-sample]'); await p.waitForTimeout(900);
    const parts = await p.evaluate(() => {
      const s = document.querySelector('#s3'), seen = x => x && x.checkVisibility();
      const at = q => { const e = [...s.querySelectorAll(q)].find(seen); return e ? Math.round(e.getBoundingClientRect().top + scrollY) : -1; };
      return { bar: at('.steps'), example: at('.ex'), title: at('h2'), steps: at('ol.do'), button: at('.btn.primary'), fold: at('details'), cond: at('.cond'),
        dark: [...s.querySelectorAll('.btn.primary')].filter(seen).length, wide: document.documentElement.scrollWidth };
    });
    const during = await p.evaluate(dump);
    // The language switch at the top, on the answer and halfway through filling in (its choice is saved, so in a page of its own)
    const lang = {}; let c2, q;
    const open = async () => {
      if (c2) await c2.close();
      c2 = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'nl-NL' }); q = await c2.newPage();
      q.on('pageerror', e => err.push(e.stack.slice(0, 300)));
      await c2.route(u => u.origin !== new URL(base).origin, r => r.abort());
      await q.goto(base + '/' + t + '/?test'); await q.waitForTimeout(900);
    };
    const look = () => q.evaluate(() => {
      const seen = x => x.checkVisibility(), s = [...document.querySelectorAll('#s1,#s2,#s3')].find(x => !x.hidden);
      return { step: s.id, title: [...s.querySelectorAll('h1,h2')].find(seen).innerText, lang: document.documentElement.lang,
        pressed: [...document.querySelectorAll('.nav [data-setlang]')].filter(seen).map(x => x.dataset.setlang + x.getAttribute('aria-pressed')).join(' '),
        typed: [...s.querySelectorAll('input')].some(x => x.value === '1234') };
    });
    const swap = async () => { await q.click('.nav [data-setlang=en]'); await q.waitForTimeout(500); };
    await open();
    if (await q.isVisible('#s1 [data-hand]')) {
      await q.click('#s1 [data-hand]'); await q.waitForTimeout(400);
      await q.evaluate(() => { const i = [...document.querySelectorAll('#s2 input')].find(x => x.checkVisibility() && ['text', 'number'].includes(x.type)); if (i) { i.value = '1234'; i.dispatchEvent(new Event('input', { bubbles: true })); } });
      lang.fill = [await look()]; await swap(); lang.fill.push(await look());
      await open();
    }
    await q.click('#s1 [data-sample]'); await q.waitForTimeout(900);
    lang.answer = [await look()]; await swap(); lang.answer.push(await look());
    await c2.close();
    await p.click('#s3 [data-own]'); await p.waitForTimeout(400);
    const own = await p.evaluate(() => !document.querySelector('#s1').hidden);
    out[t] = { same: JSON.stringify(before) === JSON.stringify(during) && JSON.stringify(before) === JSON.stringify(await p.evaluate(dump)), before, during, first, parts, own, lang, err };
    await c.close();
  }));
  await b.close();
  console.log(JSON.stringify(out));
})().catch(e => { console.error(e); process.exit(1); });
"""


def has_browser():
    if not NODE:
        return False
    r = subprocess.run([NODE, "-e", "const p=require('playwright').chromium.executablePath();process.exit(require('fs').existsSync(p)?0:1)"], capture_output=True)
    return r.returncode == 0


@unittest.skipUnless(has_browser(), "node with Playwright and Chromium not installed")
class Browser(unittest.TestCase):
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
        r = subprocess.run([NODE, "-e", SCRIPT, f"http://127.0.0.1:{cls.server.server_port}", json.dumps(TOOLS)], capture_output=True, text=True, timeout=180)
        if r.returncode:
            raise AssertionError(r.stderr[-1500:])
        cls.out = json.loads(r.stdout)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.tmp.cleanup()

    def test_an_example_saves_nothing(self):
        for t, o in self.out.items():
            self.assertEqual(o["err"], [], t)
            self.assertTrue(o["same"], (t, o["before"], o["during"]))
            self.assertTrue(o["own"], f"{t}: “Nu met mijn gegevens” goes back to the first step")

    def test_the_first_step_has_the_parts_in_the_same_order(self):
        for t, o in self.out.items():
            f = o["first"]
            self.assertNotIn(-1, f["order"], (t, f))
            self.assertEqual(f["order"], sorted(f["order"]), (t, f))
            self.assertEqual((f["dark"], f["need"]), (1, 3), f"{t}: one dark button and three things you need")

    def test_the_answer_has_the_parts_in_the_same_order(self):
        for t, o in self.out.items():
            p = o["parts"]
            order = [p[k] for k in ("bar", "example", "title", "steps", "button", "fold", "cond")]
            if t == "apparaten":   # Mijn huis: what there is to do, then the list
                order = [p[k] for k in ("example", "title", "button")]
            self.assertNotIn(-1, order, (t, p))
            self.assertEqual(order, sorted(order), (t, p))
            self.assertEqual(p["dark"], 1, f"{t}: one dark button")
            self.assertLessEqual(p["wide"], 390, t)

    def test_the_language_switch_works_halfway(self):
        for t, o in self.out.items():
            for part, (nl, en) in o["lang"].items():
                self.assertEqual((nl["lang"], nl["pressed"]), ("nl", "nltrue enfalse"), (t, part))
                self.assertEqual((en["lang"], en["pressed"]), ("en", "nlfalse entrue"), (t, part))
                self.assertEqual((nl["step"], nl["typed"]), (en["step"], en["typed"]), (t, part, "the switch keeps the step and what you typed"))
                self.assertNotEqual(nl["title"], en["title"], (t, part))


if __name__ == "__main__":
    unittest.main()
