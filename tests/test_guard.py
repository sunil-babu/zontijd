"""The Bill Guard (web/assets/guard.js, /rekening/), its monthly reminder (plus_cloud.guard_alerts), and what
the site promises around the one-off year of Plus: guarantee, price and no invented reviews."""

import json
import os
import re
import shutil
import subprocess
import sys
import unittest
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "web"))
import check_data  # noqa: E402
import interest  # noqa: E402
import plus_cloud  # noqa: E402

NODE = shutil.which("node")
HOME = ("{from:'2026-07-01',now:'2026-12-22',pay:120,last:{imp:3200,exp:2200,gas:1050},"
        "contract:{type:'fixed',kwh:.2614,feed:.01,gas:1.38,fees:13},fee:.06,grid:'liander'}")


def read(*p):
    with open(os.path.join(ROOT, *p), encoding="utf-8") as fh:
        return fh.read()


def js(expr):
    """expr sees G = guard.js and D = the site's data."""
    script = (f"const G=require({json.dumps(os.path.join(ROOT, 'web/assets/guard.js'))}),D={json.dumps(check_data.data())},"
              f"H={HOME};console.log(JSON.stringify({expr}))")
    return json.loads(subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True).stdout)


@unittest.skipUnless(NODE, "node not installed")
class MonthlyCheck(unittest.TestCase):
    def test_too_low_payment_and_the_advice_ends_near_zero(self):
        r = js("G.check(H,D)")
        self.assertEqual((r["state"], r["to"], r["done"], r["left"]), ("short", "2027-07-01", 6, 6))
        self.assertAlmostEqual(r["balance"], r["bill"]["total"] - 12 * 120, places=4)
        after = js(f"G.check({{...H,paid:720,pay:{r['set']}}},D)")
        self.assertEqual(after["state"], "ok")
        self.assertLessEqual(after["balance"], 0.01)
        self.assertGreater(after["balance"], -5 * 6)         # rounded up to €5 a month, no more

    def test_high_payment_gives_money_back(self):
        self.assertEqual(js("G.check({...H,pay:400},D)")["state"], "over")

    def test_total_is_the_sum_of_its_parts(self):
        b = js("G.check(H,D).bill")
        self.assertAlmostEqual(b["total"], sum(b[k] for k in ("elec", "gas", "fees", "grid", "off")), places=6)

    def test_netting_stops_on_1_january_2027(self):
        a = js("G.yearBill({...H,...H.last,from:'2026-01-01',to:'2027-01-01',fee:0},D).elec")
        b = js("G.yearBill({...H,...H.last,from:'2027-01-01',to:'2028-01-01',fee:0},D).elec")
        self.assertAlmostEqual(a, 1000 * (0.2614 + 0.1108 - js("D.switch.tax")), delta=12)   # only what's left after netting
        self.assertAlmostEqual(b, 3200 * 0.2614 - 2200 * 0.01, delta=12)                      # all of it, minus the feed-in payment

    def test_few_payments_left_gives_no_silly_advice(self):
        r = js("G.check({...H,from:'2026-03-01',pay:20},D)")
        self.assertLess(r["left"], 6)
        self.assertEqual(r["set"], r["next"]["month"])
        self.assertGreater(r["rest"], 0)

    def test_this_years_usage_moves_the_forecast(self):
        s = js("G.check(H,D).share")
        self.assertEqual(s, 0)
        more = js("G.check({...H,used:{imp:2400,exp:900,gas:700}},D)")
        self.assertEqual(more["basis"], "both")
        self.assertGreater(more["year"]["imp"], 3200)

    def test_missing_or_wrong_input_is_refused(self):
        self.assertEqual(js("G.check({...H,from:'2024-01-01'},D).error"), "date")
        self.assertEqual(js("G.check({...H,last:null},D).error"), "need")
        self.assertEqual(js("G.check({...H,last:null,from:'2026-12-15',used:{imp:60,exp:0,gas:40}},D).error"), "early")

    def test_first_check_is_free_for_a_week(self):
        self.assertTrue(js("G.firstCheck([],'2026-12-22')"))
        self.assertTrue(js("G.firstCheck([{at:'2026-12-16'}],'2026-12-22')"))
        self.assertFalse(js("G.firstCheck([{at:'2026-11-20'},{at:'2026-12-21'}],'2026-12-22')"))


@unittest.skipUnless(NODE, "node not installed")
class YearlyBill(unittest.TestCase):
    def test_right_bill_has_no_difference(self):
        r = js("G.checkBill({bill:{kwh:.13,fees:8,qty:{kwh:3000}},deal:{kwh:.13,fees:8},meter:[{key:'imp',start:100,end:3100,billed:3000}]})")
        self.assertEqual((r["checked"], r["diffs"], r["over"]), (3, 0, 0))

    def test_too_high_feed_in_costs_are_found(self):
        r = js("G.checkBill({bill:{feeFee:.09,qty:{exp:2000}},deal:{feeFee:.06}})")
        self.assertEqual(r["diffs"], 1)
        self.assertAlmostEqual(r["over"], 60, places=4)

    def test_lower_feed_in_payment_only_counts_beyond_netting(self):
        self.assertAlmostEqual(js("G.checkBill({bill:{feed:.01,qty:{kwh:1500,exp:2000}},deal:{feed:.05}}).over"), 20, places=4)

    def test_missing_advance_and_one_sided_lines(self):
        r = js("G.checkBill({bill:{adv:1100,kwh:.13},deal:{},paid:1200})")
        self.assertEqual((r["checked"], r["over"]), (1, 100))
        self.assertEqual([x["state"] for x in r["rows"]], ["skip", "diff"])


@unittest.skipUnless(NODE, "node not installed")
class MeterPhoto(unittest.TestCase):
    def test_registers_are_added_up(self):
        r = js(r"G.readMeter('1.8.1 012345.678 kWh\n1.8.2 004321,1 kWh\n2.8.1 001000\n2.8.2 000500\nGas 03456,789 m3')")
        self.assertEqual((r["imp"], r["exp"], r["gas"]), (16667, 1500, 3457))

    def test_half_a_reading_is_not_used(self):
        r = js("G.readMeter('1.8.1 012345')")
        self.assertNotIn("imp", r)
        self.assertEqual(r["part"], ["imp"])


class Reminder(unittest.TestCase):
    G = {"at": "2026-12-22", "to": "2027-07-01", "pay": 120, "set": 300, "balance": 1060}

    def run_days(self, state, *days, guard=None):
        out = []
        for d in days:
            plus_cloud.guard_alerts(state, guard or self.G, date.fromisoformat(d), lambda *a: out.append(a))
        return out

    def test_every_four_weeks_until_the_next_check(self):
        out = self.run_days({}, "2027-01-18", "2027-01-19", "2027-01-20", "2027-02-15", "2027-02-16")
        self.assertEqual(len(out), 2)
        self.assertIn("rekening/", out[0][1])

    def test_a_new_check_restarts_the_count(self):
        s = {"guard_sent": "2027-01-19"}
        self.assertEqual(self.run_days(s, "2027-02-16", guard={**self.G, "at": "2027-02-10"}), [])

    def test_one_message_after_the_bill_year(self):
        out = self.run_days({}, "2027-07-02", "2027-07-22", "2027-07-23", "2027-09-01")
        self.assertEqual(len(out), 1)
        self.assertIn("#jaar", out[0][1])

    def test_junk_sends_nothing(self):
        for g in (None, {}, {**self.G, "set": "x"}, {**self.G, "meter": 1}):
            self.assertEqual(self.run_days({}, "2027-03-01", guard=g or {"at": 1}), [])
            self.assertFalse(plus_cloud.check_guard(g or {}))


class Pages(unittest.TestCase):
    def test_page_is_published_bilingual_and_in_the_menu(self):
        html = read("web", "rekening", "index.html")
        self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'))
        self.assertIn("web/rekening", read(".github", "workflows", "pages.yml"))
        self.assertIn('rekening: ["energy", "rekening/", "Klopt mijn maandbedrag of jaarafrekening?"', read("web", "assets", "zt.js"))
        self.assertNotRegex(html, r"@[A-Z]+@")

    def test_guarantee_is_in_the_terms_where_the_pages_point(self):
        terms = read("web", "voorwaarden", "index.html")
        self.assertIn('id="garantie"', terms)
        self.assertIn('id="guarantee"', terms)
        self.assertIn("180 dagen", terms)
        self.assertIn("180 days", terms)
        for page in ("plus", "rekening", "contract"):
            src = read("web", page, "index.html") + (read("web", page, page + ".js") if page != "plus" else "")
            self.assertIn("voorwaarden/#garantie", src, page)
        self.assertIn("180 * 86400", read("web", "plus", "mijn", "index.html"))

    def test_one_off_year_leads_and_there_is_no_was_price(self):
        html = read("web", "plus", "index.html")
        self.assertLess(html.index('data-link="plus_once"'), html.index('data-link="plus_month"'))
        self.assertNotIn('data-link="plus_year"', html)
        for page in ("plus", "rekening", "contract"):
            self.assertIsNone(re.search(r"<(s|del|strike)[ >]|line-through", read("web", page, "index.html")), page)

    def test_privacy_names_what_is_kept(self):
        html = read("web", "privacy", "index.html")
        self.assertEqual(html.count("<code>zt-guard</code>"), 2)

    def test_paying_visitors_are_counted_against_finished_checks(self):
        for kind in ("result", "buy", "plus"):
            self.assertIn(kind, interest.empty(0.0)["counts"].setdefault("19", {k: 0 for k in interest.KINDS}))


if __name__ == "__main__":
    unittest.main()
