"""The four dots and the bubble in the house on the start page (web/index.html, tools/example_saving.js).

`Texts` reads the files; `Browser` opens the page in Chromium (skipped without node and Playwright)."""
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
from test_easy import NODE, ROOT, WEB, check_data, has_browser, read  # noqa: E402

BUBBLES = [
    ("contract/", "Past je contract nog? Bekijk het in 2 minuten", "Does your contract still fit? Check it in 2 minutes"),
    ("garantie/", "Kapot na 3 jaar? Grote kans dat de winkel het moet oplossen (voorbeeld)", "Broken after 3 years? Good chance the shop must fix it (example)"),
    ("apparaten/", "Ketelbeurt nodig? Zet een herinnering in je agenda", "Boiler service due? Put a reminder in your calendar"),
    ("check/", "Loont een batterij? Zie of je hem terugverdient", "Is a battery worth it? See if you earn it back"),
]


def bubbles(html):
    found = re.findall(r'<a class="bub" href="([^"]+)"[^>]*>(?:<!--saving-->)?<span data-l="nl">(.*?)</span><span data-l="en">(.*?)</span>', html)
    return [(u, re.sub("<[^>]+>", "", nl), re.sub("<[^>]+>", "", en)) for u, nl, en in found]


def build(folder):
    """The site as pages.yml publishes it, as far as these pages need it."""
    site = os.path.join(folder, "site")
    shutil.copytree(WEB, site)
    with open(os.path.join(site, "check", "data.json"), "w") as f:
        json.dump(check_data.data(), f)
    return site


def put_saving(site):
    return subprocess.run([NODE, os.path.join(ROOT, "tools", "example_saving.js"), site], capture_output=True, text=True, timeout=60)


class Texts(unittest.TestCase):
    def test_links_and_texts(self):
        self.assertEqual(bubbles(read("web", "index.html")), BUBBLES)

    def test_no_amount_typed_by_hand(self):
        self.assertNotIn("€", read("web", "index.html"))

    def test_published_after_the_prices(self):
        y = read(".github", "workflows", "pages.yml")
        at = [y.index(x) for x in ("cp web/index.html site/index.html", "check_data.py site/check/data.json", "node tools/example_saving.js site", "upload-pages-artifact")]
        self.assertEqual(at, sorted(at))

    @unittest.skipUnless(NODE, "node not installed")
    def test_a_failed_sum_stops_the_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            site = build(tmp)
            with open(os.path.join(site, "check", "data.json"), "w") as f:
                f.write("{}")
            self.assertNotEqual(put_saving(site).returncode, 0)

    @unittest.skipUnless(NODE, "node not installed")
    def test_no_amount_when_the_example_saves_too_little(self):
        with tempfile.TemporaryDirectory() as tmp:
            site = build(tmp)
            with open(os.path.join(site, "rapport", "report.js"), "a") as f:
                f.write("\nmodule.exports.report = () => ({ switchGain: 20, gasGain: 4 });\n")
            r = put_saving(site)
            self.assertEqual(r.returncode, 0, r.stderr)
            with open(os.path.join(site, "index.html"), encoding="utf-8") as f:
                self.assertEqual(bubbles(f.read()), BUBBLES)


SCRIPT = r"""
const { chromium } = require('playwright');
(async () => {
  const base = process.argv[1], b = await chromium.launch(), out = { err: [], sizes: {} };
  const open = async (path, o) => {
    const c = await b.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, ...o }), p = await c.newPage();
    p.on('pageerror', e => out.err.push(e.stack.slice(0, 300)));
    await c.route(u => u.origin !== new URL(base).origin, r => r.abort());
    if (o && o.clock) await p.clock.install();
    await p.goto(base + path); await p.evaluate(() => document.fonts.ready);
    return p;
  };
  const look = p => p.evaluate(() => {
    const box = e => { const r = e.getBoundingClientRect(); return [r.left, r.top + scrollY, r.right, r.bottom + scrollY].map(x => Math.round(x * 10) / 10); };
    const bubs = [...document.querySelectorAll('.bub')].filter(x => x.checkVisibility());
    return { shown: bubs.map(x => x.getAttribute('href')), pressed: [...document.querySelectorAll('.dot')].map(x => x.getAttribute('aria-pressed') === 'true'), bub: box(bubs[0]), spill: Math.max(...[...bubs[0].querySelectorAll('strong,b,small')].filter(x => x.checkVisibility()).map(x => { const g = document.createRange(); g.selectNodeContents(x); return g.getBoundingClientRect().right; })) - bubs[0].getBoundingClientRect().right,
      art: [...document.querySelectorAll('.housepic path, .housepic rect, .housepic circle')].filter(x => x.checkVisibility()).map(x => [x.getAttribute('fill') === '#fff' && x.getAttribute('cy') === '120' ? 'sun' : 'house', box(x)]), text: bubs[0].innerText.replace(/\s+/g, ' '),
      dots: [...document.querySelectorAll('.dot')].map(box), card: box(document.querySelector('.y2027>a')), bar: (document.querySelector('nav.bar') || document.body).getBoundingClientRect().top,
      hero: box([...document.querySelectorAll('.hero p')].find(x => x.checkVisibility())), high: document.documentElement.scrollHeight, wide: document.documentElement.scrollWidth, view: innerWidth,
      tiles: [...document.querySelectorAll('.pick .tile')].map(x => x.offsetWidth),
      moving: document.getAnimations().filter(a => /^mv/.test(a.animationName) && a.playState === 'running').length };
  });
  await Promise.all([
    // every bubble, in both languages, on small and large screens
    ...['nl', 'en'].flatMap(l => [[320, 640], [360, 740], [412, 915], [768, 1024], [900, 800], [1280, 800]].map(async ([width, height]) => {
      const p = await open('/?test&lang=' + l, { viewport: { width, height }, reducedMotion: 'reduce', isMobile: width < 900 }), all = [await look(p)];
      for (let i = 1; i < 4; i++) { await p.locator('.dot').nth(i).click(); all.push(await look(p)); }
      out.sizes[l + ' ' + width] = all;
      if (width === 360) out['names ' + l] = await p.getByRole('group', { name: l === 'nl' ? 'Tips in het huis' : 'Tips in the house', exact: true }).getByRole('button').evaluateAll(x => x.map(e => e.innerText.trim()));
    })),
    // the amounts on the contract page itself
    ...['nl', 'en'].map(async l => {
      const p = await open('/contract/?voorbeeld&test&lang=' + l); await p.waitForSelector('#res .amount, #res h2');
      out['contract ' + l] = await p.evaluate(() => document.querySelector('#res').innerText.replace(/\s+/g, ' '));
    }),
    // one round, then it stops on the first
    (async () => {
      const p = await open('/?test', { clock: true }); await p.clock.runFor(400); await p.waitForTimeout(300);
      out.round = [await look(p)];
      for (let i = 0; i < 6; i++) { await p.clock.runFor(2500); out.round.push(await look(p)); }
    })(),
    // a tap ends the round and stays
    (async () => {
      const p = await open('/?test', { clock: true }); await p.clock.runFor(400); await p.waitForTimeout(300);
      await p.locator('.dot').nth(2).tap(); await p.clock.runFor(9000); out.tap = await look(p);
      await p.locator('.bub:visible').tap(); await p.waitForURL(/apparaten/); out.opened = new URL(p.url()).pathname;
    })(),
    (async () => {
      const p = await open('/?test', { clock: true, reducedMotion: 'reduce' }); await p.clock.runFor(400); await p.waitForTimeout(300); await p.clock.runFor(9000); out.still = await look(p);
    })(),
    // keyboard only: a dot, the bubble, the page
    (async () => {
      const p = await open('/?test&lang=nl', { isMobile: false }), here = () => p.evaluate(() => document.activeElement.className + ' ' + (document.activeElement.getAttribute('href') || ''));
      for (let i = 0; i < 20 && !(await here()).startsWith('dot'); i++) await p.keyboard.press('Tab');
      await p.keyboard.press('Tab'); await p.keyboard.press('Enter'); const k = [await look(p)];
      await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); k.push(await here());
      await p.keyboard.press('Enter'); await p.waitForURL(/garantie/); out.keys = k;
    })(),
    (async () => { const c = await b.newContext({ javaScriptEnabled: false }), q = await c.newPage(); await q.goto(base + '/'); out.nojs = await q.locator('.bub:visible').count(); })()
  ]);
  await b.close();
  console.log(JSON.stringify(out));
})().catch(e => { console.error(e); process.exit(1); });
"""


@unittest.skipUnless(has_browser(), "node with Playwright and Chromium not installed")
class Browser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as tmp:
            site = build(tmp)
            r = put_saving(site)
            if r.returncode:
                raise AssertionError(r.stderr[-1500:])
            with open(os.path.join(site, "index.html"), encoding="utf-8") as f:
                cls.first = bubbles(f.read())[0]

            class Quiet(http.server.SimpleHTTPRequestHandler):
                def log_message(self, *a):
                    pass
            server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=site))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                r = subprocess.run([NODE, "-e", SCRIPT, f"http://127.0.0.1:{server.server_port}"], capture_output=True, text=True, timeout=120)
            finally:
                server.shutdown()
                server.server_close()
            if r.returncode:
                raise AssertionError(r.stderr[-1500:])
            cls.out = json.loads(r.stdout)

    def test_no_errors(self):
        self.assertEqual(self.out["err"], [])

    def test_the_amount_is_the_one_on_the_contract_page(self):
        for lang, text, unit, small in (("nl", self.first[1], "per jaar minder", r"Met uurprijs\. Vaste prijs: €\d+ \(voorbeeld\)"), ("en", self.first[2], "a year less", r"Hourly price\. Fixed price: €\d+ \(example\)")):
            amount = re.search(r"(€[\d.,]+) " + unit, self.out["contract " + lang])
            self.assertTrue(amount, self.out["contract " + lang][:200])
            self.assertRegex(text, f"^{re.escape(amount[1])} {unit} {small}$")

    def test_layout_on_every_screen(self):
        for name, views in self.out["sizes"].items():
            for i, v in enumerate(views):
                where = (name, i, v)
                self.assertEqual((v["shown"], v["pressed"]), ([BUBBLES[i][0]], [k == i for k in range(4)]), where)
                self.assertEqual((v["high"], v["card"], v["dots"]), (views[0]["high"], views[0]["card"], views[0]["dots"]), ("the page jumps", where))
                self.assertLessEqual(v["wide"], v["view"], where)
                self.assertGreaterEqual(v["bub"][3] - v["bub"][1], 44, where)
                self.assertEqual(len(set(v["tiles"])), 1, ("the icons in the list are the same size", where))
                self.assertGreaterEqual(v["bub"][1], v["hero"][3], where)
                self.assertTrue(v["bub"][0] >= 0 and v["bub"][2] <= v["view"], where)
                self.assertLessEqual(v["spill"], -5, ("the longest word stays inside the bubble", where))
                b = v["bub"]
                for part, a in v["art"]:
                    if part == "sun" and v["view"] < 350:
                        continue   # the narrowest phones: the bubble may cover part of the sun
                    self.assertTrue(b[2] <= a[0] or a[2] <= b[0] or b[3] <= a[1] or a[3] <= b[1], ("the bubble covers the drawing", part, a, b, name, i))
                if v["view"] < 900:
                    self.assertLessEqual(v["bub"][3], v["card"][1], where)
                boxes = v["dots"] + [v["bub"]]
                for a, p in enumerate(boxes):
                    self.assertTrue(p[2] - p[0] >= 43.9 and p[3] - p[1] >= 43.9, where)
                    for q in boxes[a + 1:]:
                        self.assertTrue(p[2] <= q[0] + .1 or q[2] <= p[0] + .1 or p[3] <= q[1] + .1 or q[3] <= p[1] + .1, ("on top of each other", p, q, where))

    def test_the_2027_card_is_above_the_menu(self):
        for lang in ("nl", "en"):
            v = self.out["sizes"][lang + " 360"][0]
            self.assertLessEqual(v["card"][3], v["bar"] - 100, "with room for the address bar of a phone browser")

    def test_one_round_then_the_first(self):
        r = self.out["round"]
        self.assertEqual([v["shown"][0] for v in r], [BUBBLES[i][0] for i in (0, 1, 2, 3, 0, 0, 0)])
        self.assertEqual([v["moving"] > 0 for v in r], [False] * 4 + [True] * 3, "the house stands still during the round")

    def test_a_tap_ends_the_round(self):
        self.assertEqual(self.out["tap"]["shown"], ["apparaten/"])
        self.assertEqual(self.out["opened"], "/apparaten/")

    def test_reduce_motion(self):
        self.assertEqual((self.out["still"]["shown"], self.out["still"]["moving"]), (["contract/"], 0))

    def test_keyboard_and_names(self):
        self.assertEqual((self.out["keys"][0]["shown"], self.out["keys"][1]), (["garantie/"], "bub garantie/"))
        self.assertEqual(self.out["names nl"], ["Toon tip: energiecontract", "Toon tip: wasmachine kapot", "Toon tip: ketelbeurt", "Toon tip: batterij"])
        self.assertEqual(self.out["names en"], ["Show tip: energy contract", "Show tip: broken washing machine", "Show tip: boiler service", "Show tip: battery"])

    def test_without_javascript(self):
        self.assertEqual(self.out["nojs"], 1)


if __name__ == "__main__":
    unittest.main()
