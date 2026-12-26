"""One family, one answer: the De Vries example on /contract/, /rapport/, /check/ and the start page.

The review of 26 December 2026 found three different savings for them (€250, €481 and "stay"). `Sums` runs the
shared sums in node; `Browser` reads the amounts off the pages themselves (skipped without Playwright)."""
import functools
import http.server
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_bubbles import build, put_saving  # noqa: E402
from test_easy import NODE, WEB, check_data, has_browser, read  # noqa: E402

SUMS = r"""
const [,, web, data] = process.argv, D = require(data), R = require(web + '/rapport/report.js'), C = require(web + '/check/calc.js');
const use = { importKwh: 3200, exportKwh: 2200, gasM3: 1050, houseM2: 120, houseType: 'terraced', insulated: ['glass'], solarKwp: 3.6, heatPump: 'none', costs: {} };
const none = { fixedPrice: null, lowPrice: null, highPrice: null, lowFrom: 23, lowTo: 7, markup: null, exportPrice: null, gas: null, fees: null };
const year = R.billYear({ imp: 3200, exp: 2200, solar: true, ev: false }, D), out = {};
const pair = (name, contract, current, o) => {
  const h = R.home({ ...use, ...o, contract: { ...none, ...contract } }, D, new Date('2026-12-26')), r = R.report(R.billYear({ imp: 3200, exp: 2200, solar: true, ev: !!(o || {}).evKm }, D), D, { current, gasM3: 1050, gasPrice: 0, heat: 'gas' });
  const see = (r, bat, heat, loss) => ({ gain: r.switchGain + r.gasGain, now: r.current.total, known: !!r.currentOffer.own, bat, heat, loss });
  out[name] = [see(h.report, [h.battery.best.battery.key, h.battery.best.saving, C.verdict(h.battery.best)], h.heating.map(x => [x.key, x.net, x.saving]), h.battery.netMeteringLoss),
    see(r, [r.battery.best.battery.key, r.battery.best.gain, r.battery.verdict], r.heat.map(x => [x.key, x.net, x.saving]), r.lost)];
};
pair('unknown', { type: 'unknown' }, 'unknown');
pair('no price', { type: 'fixed' }, 'unknown');
pair('one price', { type: 'fixed', fixedPrice: 0.31, exportPrice: 0.02, gas: 1.5, fees: 14 }, { type: 'fixed', kwh: 0.31, feed: 0.02, gas: 1.5, fees: 14 });
pair('day and night', { type: 'dayNight', lowPrice: 0.24, highPrice: 0.29 }, { type: 'tou', low: 0.24, high: 0.29 });
pair('dynamic', { type: 'dynamic', markup: 0.02 }, { type: 'dynamic', markup: 0.0242 });
pair('car', { type: 'unknown' }, 'unknown', { evKm: 12000 });
const r = R.report(year, D, { current: 'unknown', gasM3: 1050, gasPrice: 0, heat: 'gas' });
out.choice = r.choice; out.cheapest = Math.min(...r.rows.map(x => x.total)); out.gain = r.switchGain + r.gasGain;
out.nosolar = R.home({ ...use, exportKwh: 0, solarKwp: 0, contract: { ...none, type: 'unknown' } }, D).battery;
console.log(JSON.stringify(out));
"""


@unittest.skipUnless(NODE, "node not installed")
class Sums(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as tmp:
            js, data = os.path.join(tmp, "t.js"), os.path.join(tmp, "data.json")
            with open(js, "w") as f:
                f.write(SUMS)
            with open(data, "w") as f:
                json.dump(check_data.data(), f)
            r = subprocess.run([NODE, js, WEB, data], capture_output=True, text=True, timeout=60)
            if r.returncode:
                raise AssertionError(r.stderr[-1500:])
            cls.out = json.loads(r.stdout)

    def test_the_home_check_is_the_report(self):
        for name in ("unknown", "no price", "one price", "day and night", "dynamic", "car"):
            check, report = self.out[name]
            self.assertEqual(json.loads(json.dumps(check), parse_float=lambda x: round(float(x), 6)),
                             json.loads(json.dumps(report), parse_float=lambda x: round(float(x), 6)), name)
        self.assertFalse(self.out["no price"][0]["known"], "an empty price is never filled with a price of our own")
        self.assertIsNone(self.out["nosolar"])

    def test_the_two_kinds_of_saving(self):
        c = self.out["choice"]
        self.assertEqual((c["dynamic"]["offer"]["kind"], c["fixed"]["offer"]["kind"][:5]), ("dynamic", "fixed"))
        self.assertGreater(c["dynamic"]["gain"], c["fixed"]["gain"])
        self.assertLessEqual(c["dynamic"]["gain"], self.out["gain"])   # the rest is gas from another supplier

    def test_no_second_set_of_contract_sums(self):
        calc = read("web", "check", "calc.js")
        for old in ("function switchCheck", "function contract(", "function battery(", "function plusValue"):
            self.assertNotIn(old, calc)
        self.assertNotIn('|| 0.27, lowPrice', read("web", "check", "check.js"))


PAGES = r"""
const { chromium } = require('playwright');
(async () => {
  const base = process.argv[1], b = await chromium.launch(), out = { err: [] };
  const open = async (path, date) => {
    const c = await b.newContext({ viewport: { width: 360, height: 740 } }), p = await c.newPage();
    p.on('pageerror', e => out.err.push(path + ': ' + e.stack.slice(0, 300)));
    await c.route(u => u.origin !== new URL(base).origin, r => r.abort());
    if (date) await p.clock.setFixedTime(new Date(date));
    await p.goto(base + path); await p.waitForTimeout(500);
    return p;
  };
  const text = p => p.evaluate(() => { document.querySelectorAll('#s3 details').forEach(d => { d.open = true; }); return document.querySelector('#res').innerText.replace(/\s+/g, ' '); });
  const top = p => p.evaluate(() => document.querySelector('#res .top').innerText.replace(/\s+/g, ' '));
  await Promise.all(['nl', 'en'].flatMap(l => [
    ...[['contract', ''], ['rapport', ''], ['check', '#contract'], ['check', '#battery'], ['check', '#heating']].map(async ([t, hash]) => {
      const p = await open('/' + t + '/?test&lang=' + l + hash);
      await p.click('#s1 [data-sample]'); await p.waitForSelector('#res .amount'); await p.waitForTimeout(300);
      out[l + ' ' + t + hash] = { top: await top(p), all: await text(p), wide: await p.evaluate(() => document.documentElement.scrollWidth) };
    }),
    // the report example, tapped before the prices are in
    (async () => {
      const p = await open('/rapport/?test&lang=' + l); let go; const held = new Promise(r => { go = r; });
      await p.route('**/check/data.json', async r => { await held; await r.continue(); });
      await p.reload(); await p.click('#s1 [data-sample]'); await p.waitForTimeout(200);
      out[l + ' early'] = { wait: await p.evaluate(() => document.querySelector('.screen').innerText) };
      go(); await p.waitForSelector('#res .amount'); await p.waitForTimeout(200); out[l + ' early'].top = await top(p);
    })(),
    // the same numbers without a price: the page may not promise anything
    (async () => {
      const p = await open('/contract/?test&lang=' + l);
      await p.evaluate(() => localStorage.setItem('zt-contract', JSON.stringify({ imp: '3200', exp: '2200', gas: '1050', solar: true, type: 'unknown' })));
      await p.reload(); await p.waitForTimeout(400); await p.click('#s1 [data-hand]');
      for (let i = 0; i < 12 && !(await p.isVisible('#res .top')); i++) { if (await p.isVisible('[data-q=type]')) await p.locator('[data-q=type] .choice').last().click(); await p.click('#s2 [data-next]'); await p.waitForTimeout(80); }
      out[l + ' unknown'] = { top: await top(p) };
      await p.click('#res [data-edit=type]'); out[l + ' unknown'].asks = await p.isVisible('[data-q=type]');
    })()
  ]));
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
                cls.start = f.read()

            class Quiet(http.server.SimpleHTTPRequestHandler):
                def log_message(self, *a):
                    pass
            server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=site))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                r = subprocess.run([NODE, "-e", PAGES, f"http://127.0.0.1:{server.server_port}"], capture_output=True, text=True, timeout=120)
            finally:
                server.shutdown()
                server.server_close()
            if r.returncode:
                raise AssertionError(r.stderr[-1500:])
            cls.out = json.loads(r.stdout)

    def test_no_errors_and_nothing_off_the_screen(self):
        self.assertEqual(self.out["err"], [])
        for k, v in self.out.items():
            if k != "err" and "wide" in v:
                self.assertLessEqual(v["wide"], 360, k)

    def test_the_same_saving_everywhere(self):
        for lang, unit, better, dyn, fixed in (("nl", "per jaar minder", "met een beter contract", "Dat is met een dynamisch contract", r"Het beste vaste contract scheelt (€\d+) per jaar"),
                                               ("en", "a year less", "with a better contract", "That is with a dynamic contract", r"The best fixed contract saves (€\d+) a year")):
            contract = self.out[lang + " contract"]["top"]
            amount = re.search(r"(€[\d.,]+) " + unit, contract)[1]
            self.assertIn(f"{amount} {unit}", self.out[lang + " check#contract"]["top"])
            self.assertIn(f"{amount} {better}", self.out[lang + " rapport"]["top"])
            self.assertIn(f"<strong>{amount}</strong>", self.start)
            # the catch stands next to it, with the same amount for a fixed price
            catch = re.search(fixed, contract)[1]
            for page in ("contract", "check#contract", "rapport"):
                all_ = self.out[f"{lang} {page}"]["all"]
                self.assertIn(dyn, all_, page)
                self.assertEqual(re.search(fixed, all_)[1], catch, page)
            self.assertIn({"nl": f"Met uurprijs. Vaste prijs: {catch} (voorbeeld)", "en": f"Hourly price. Fixed price: {catch} (example)"}[lang], self.start)

    def test_the_same_battery_and_heat_pump(self):
        for lang, line in (("nl", r"{} (€[\d.,]+) per jaar, terug in (\d+) jaar"), ("en", r"{} (€[\d.,]+) a year, back in (\d+) years")):
            for page, name in (("battery", ("Batterij", "Battery")), ("heating", ("Warmtepomp", "Heat pump"))):
                amount, years = re.search(line.format(name[lang == "en"]), self.out[lang + " rapport"]["all"]).groups()
                top = self.out[f"{lang} check#{page}"]["top"]
                self.assertIn(amount, top)
                self.assertIn(f"{years} " + ("jaar" if lang == "nl" else "years"), top)

    def test_the_report_example_waits_for_the_prices(self):
        for lang, line in (("nl", "Het voorbeeld komt eraan"), ("en", "The example is on its way")):
            self.assertIn(line, self.out[lang + " early"]["wait"])
            self.assertEqual(self.out[lang + " early"]["top"], self.out[lang + " rapport"]["top"])

    def test_maybe_without_your_own_price(self):
        for lang, title in (("nl", "Misschien kan het goedkoper"), ("en", "Maybe it can be cheaper")):
            o = self.out[lang + " unknown"]
            self.assertIn(title, o["top"])
            self.assertTrue(o["asks"])


if __name__ == "__main__":
    unittest.main()
