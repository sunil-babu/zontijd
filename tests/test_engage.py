"""Energy year card, homes like yours, money leaking, house score, tip, streak and monthly badges
(web/assets/engage.js), their pages, and the day prices the tip uses (web/day_prices.py)."""

import json
import os
import shutil
import subprocess
import sys
import unittest
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "web"))
import check_data  # noqa: E402
import day_prices  # noqa: E402

NODE = shutil.which("node")


def read(*p):
    with open(os.path.join(ROOT, *p), encoding="utf-8") as fh:
        return fh.read()


def js(expr):
    """expr sees E = engage.js, R = report.js, D = the site's data."""
    script = (f"const E=require({json.dumps(os.path.join(ROOT, 'web/assets/engage.js'))}),"
              f"R=require({json.dumps(os.path.join(ROOT, 'web/rapport/report.js'))}),D={json.dumps(check_data.data())};"
              f"console.log(JSON.stringify({expr}))")
    env = {**os.environ, "TZ": "Europe/Amsterdam"}
    return json.loads(subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True, env=env).stdout)


@unittest.skipUnless(NODE, "node not installed")
class Sums(unittest.TestCase):
    def test_homes_like_yours(self):
        c = js("E.compare({imp:2550,gas:385},'terraced')")
        self.assertEqual((c["powerPct"], c["gasPct"]), (0, -50))
        self.assertIsNone(js("E.compare({imp:1,gas:1},'castle')"))

    def test_every_home_can_get_a_nickname_the_card_knows(self):
        card = read("web", "jaar", "card.js")
        for b, want in (("{imp:2000,exp:3000,gas:500,solar:true}", "sun"), ("{imp:3000,gas:0}", "gasfree"),
                        ("{imp:1500,gas:400}", "saver"), ("{imp:2600,gas:400}", "cosy"), ("{imp:1500,gas:800}", "watt"),
                        ("{imp:4000,gas:900,ev:true}", "driver"), ("{imp:2600,exp:900,gas:800,solar:true}", "panels"),
                        ("{imp:4000,gas:1400}", "lively"), ("{imp:2600,gas:780}", "middle")):
            self.assertEqual(js(f"E.persona({b},E.compare({b},'terraced'))"), want, b)
            self.assertIn(f"    {want}: [", card)

    def test_contract_from_the_form(self):
        self.assertAlmostEqual(js("E.contractOf({type:'fixed',kwh:'0.12'},0.1065).kwh"), 0.2265)
        self.assertAlmostEqual(js("E.contractOf({type:'fixed',kwh:'0.25',taxIn:true},0.1065).kwh"), 0.25)
        self.assertAlmostEqual(js("E.contractOf({type:'tou',high:'0.13',low:'0.11',feeFee:'0.05',feed:'0.01'},0.1).feed"), -0.04)
        self.assertIsNone(js("E.contractOf({type:'unknown'},0.1)"))
        self.assertIsNone(js("E.contractOf({type:'fixed',kwh:''},0.1)"))

    def test_leak(self):
        before = js("E.leak(365,new Date(2026,11,22,12),null)")
        self.assertFalse(before["started"])
        self.assertEqual((before["sofar"], before["days"], before["year"]), (0, 10, 2027))
        self.assertAlmostEqual(before["perDay"], 1)
        after = js("E.leak(365,new Date(2027,0,11),'2027-03-31')")
        self.assertTrue(after["started"] and after["locked"])
        self.assertAlmostEqual(after["sofar"], 10)
        self.assertFalse(js("E.leak(365,new Date(2027,3,1),'2027-03-31').locked"))
        self.assertIsNone(js("E.leak(10,new Date(2027,5,1),null)"))   # too small to call a leak

    def test_score(self):
        none = js("E.score([],{})")
        self.assertEqual(none["total"], 0)
        self.assertEqual(none["steps"][0]["key"], "energy")
        full = js("E.score(Array(6).fill({name:'x',dated:true,papers:true,tasks:[{label:'service',known:true,late:false}]}),"
                  "{energy:1,contract:1,end:1,home:1,reminders:1,backup:1})")
        self.assertEqual((full["total"], full["steps"]), (100, []))
        late = js("E.score([{name:'CV',dated:true,papers:true,tasks:[{label:'service',known:true,late:true}]}],{})")
        self.assertEqual(late["total"], 8)
        self.assertEqual((late["steps"][0]["key"], late["steps"][0]["pts"]), ("late", 20))

    def test_tip(self):
        flat = "Array.from({length:24},(_,h)=>h===13||h===14?0.1:0.3)"
        t = js(f"E.tip({{kind:'dynamic',loads:['wash']}},1,8,{flat},{{}})")
        self.assertEqual((t["start"], t["end"], t["flat"]), (13, 15, False))
        self.assertAlmostEqual(t["save"], 0.1)
        self.assertEqual(js(f"E.tip({{kind:'dynamic',loads:['wash']}},1,23,{flat},{{}}).type"), "tomorrow")
        self.assertEqual(js("E.tip({kind:'tou',loads:['dish']},1,8,null,{high:.3,low:.2}).type"), "night")
        self.assertEqual(js("E.tip({kind:'fixed',solar:true,loads:['dish']},1,8,null,{}).type"), "sun")
        # A fixed price without solar: the hour doesn't matter, so never a "run it at" tip.
        self.assertEqual(set(js("Array.from({length:12},(_,d)=>E.tip({kind:'fixed',loads:['dish']},d,8,null,{}).type)")), {"habit"})
        self.assertNotIn("shower", js("Array.from({length:12},(_,d)=>E.tip({kind:'fixed',loads:[],gas:false},d,8,null,{}).key)"))

    def test_streak(self):
        # Tuesday 22 Dec 2026: three tips in each of the last two weeks, one this week.
        done = {d: 0.2 for d in ("2026-12-07", "2026-12-08", "2026-12-09", "2026-12-14", "2026-12-17", "2026-12-20", "2026-12-21")}
        s = js(f"E.streak({json.dumps(done)},new Date(2026,11,22,9))")
        self.assertEqual((s["weeks"], s["here"], s["total"]), (2, 1, 7))
        self.assertAlmostEqual(s["saved"], 1.4)
        self.assertEqual(js("E.streak({},new Date(2026,11,22)).weeks"), 0)

    def test_months_take_the_season_out(self):
        # A home that follows the typical year exactly is level every month, December against November too.
        rows = js("(()=>{const s=E.monthShares({});return E.months({'2026-11':{power:3000*s.power[10],gas:1000*s.gas[10]},"
                  "'2026-12':{power:3000*s.power[11],gas:1000*s.gas[11]},'2027-01':{power:3000*s.power[0]*.9,gas:null}},{})})()")
        self.assertEqual([(r["power"], r["gas"]) for r in rows], [(None, None), (0, 0), (-10, None)])
        got = {b["key"]: b["got"] for b in js(f"E.badges({json.dumps(rows)},null)")}
        self.assertEqual(got, {"start": True, "power": True, "gas": False, "ten": True, "three": False, "weeks": False})
        # With solar, June takes far less from the grid than December.
        self.assertLess(js("(s=>s.power[5]/s.power[11])(E.monthShares({solar:true,imp:2300,exp:1900}))"), 0.6)

    def test_gas_shares_match_the_report(self):
        pick = "GAS_SHARE = ["
        a, b = (read(*p).split(pick)[1].split("]")[0] for p in (("web", "assets", "engage.js"), ("web", "rapport", "report.js")))
        self.assertEqual(a, b)


class Pages(unittest.TestCase):
    def test_both_languages_published_and_in_the_menu(self):
        yml, menu = read(".github", "workflows", "pages.yml"), read("web", "assets", "zt.js")
        for page in ("jaar", "vandaag"):
            html = read("web", page, "index.html")
            self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'), page)
            self.assertIn(f"web/{page}", yml)
            self.assertRegex(menu, rf'{page}: \["energy", "{page}/", "[^"]+", "[^"]+"\]')   # in the list at the end of each energy page
        self.assertIn("day_prices.py", yml)
        self.assertIn('content="https://zontijd.nl/jaar/og.jpg"', read("web", "jaar", "index.html"))
        size = os.path.getsize(os.path.join(ROOT, "web", "jaar", "og.jpg"))
        self.assertLess(size, 300_000)   # WhatsApp skips big preview pictures

    def test_nothing_is_sent(self):
        """These pages only fetch the site's own price and table files."""
        for f in (("web", "assets", "engage.js"), ("web", "jaar", "card.js"), ("web", "jaar", "jaar.js"), ("web", "vandaag", "vandaag.js")):
            self.assertNotRegex(read(*f), r"XMLHttpRequest|sendBeacon|WebSocket|fetch\([\"']https?:", f)

    def test_browser_storage_is_in_the_privacy_statement(self):
        html = read("web", "privacy", "index.html")
        for key in ("zt-contract", "zt-year", "zt-today", "zt-score"):
            self.assertEqual(html.count(f"<code>{key}</code>"), 2, key)


class DayPrices(unittest.TestCase):
    def test_days_in_dutch_time(self):
        start = datetime(2026, 12, 21, 23, tzinfo=timezone.utc)   # midnight in the Netherlands
        got = day_prices.to_days({start + timedelta(hours=i): i / 100 for i in range(30)})
        self.assertEqual(list(got), ["2026-12-22"])               # the second day has only 6 hours
        self.assertEqual((got["2026-12-22"][0], got["2026-12-22"][23]), (0, 0.23))

    def test_summer_time_days(self):
        spring = datetime(2027, 3, 27, 23, tzinfo=timezone.utc)
        self.assertEqual(len(day_prices.to_days({spring + timedelta(hours=i): 0.1 for i in range(23)})["2027-03-28"]), 24)
        autumn = datetime(2027, 10, 30, 22, tzinfo=timezone.utc)
        self.assertEqual(len(day_prices.to_days({autumn + timedelta(hours=i): 0.1 for i in range(25)})["2027-10-31"]), 24)


if __name__ == "__main__":
    unittest.main()
