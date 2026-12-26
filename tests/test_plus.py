"""'Money saved this month' on the dashboard, and the website's monthly Free vs Plus estimate."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "web"))
import check_data  # noqa: E402
import dashboard  # noqa: E402
import zontijd as z  # noqa: E402

TARIFF = z.Tariff(markup=0.0, energy_tax=0.0, vat=0.0, net_metering=True)
NODE = shutil.which("node")


def prices(first: date, days: int) -> dict:
    out = {}
    for d in range(days):
        for h in range(24):
            t = datetime(first.year, first.month, first.day, h, tzinfo=z.TZ) + timedelta(days=d)
            out[t] = 0.10 if 1 <= h < 5 else 0.30
    return out


class MonthSavings(unittest.TestCase):
    def test_laundry_car_and_dishwasher(self):
        today = date(2026, 12, 10)
        pr = prices(date(2026, 11, 1), 40)
        avg = (4 * 0.10 + 20 * 0.30) / 24
        store = {"answers": {"2026-12-03": {"laundry": "tip"}, "2026-11-20": {"laundry": "tip"},
                             "2026-12-04": {"laundry": "other"}},
                 "plans": {"2026-12-03": {"apps": {"Washer": {"avg": 0.40, "cost": 0.25}}},
                           "2026-11-20": {"apps": {"Dryer": {"avg": 0.80, "cost": 0.50}}}}}
        night = datetime(2026, 12, 5, 1, tzinfo=z.TZ)
        ev = [{"start": night, "end": night + timedelta(hours=4), "kwh": 20.0,
               "hourly": {night + timedelta(hours=k): 5.0 for k in range(4)}}]
        dish = [{"start": datetime(2026, 11, 12, 2, tzinfo=z.TZ), "kwh": 1.0, "cost": None, "type": "Dishwasher"}]
        cur, prev = dashboard.month_savings(today, pr, TARIFF, ev, store, dish)
        self.assertEqual(cur["first"], date(2026, 12, 1))
        self.assertAlmostEqual(cur["laundry"], 0.15)
        self.assertAlmostEqual(cur["ev"], 20 * (avg - 0.10))
        self.assertEqual(cur["dish_runs"], 0)
        self.assertAlmostEqual(cur["projected"], cur["total"] / 10 * 31)
        self.assertTrue(prev["complete"])
        self.assertIsNone(prev["projected"])
        self.assertAlmostEqual(prev["laundry"], 0.30)
        self.assertAlmostEqual(prev["dish"], avg - 0.10)
        html = dashboard.savings_section([cur, prev], datetime(2026, 12, 10, 12, tzinfo=z.TZ))
        self.assertIn("Saved so far in December", html)
        self.assertIn("Plus would cost", html)

    def test_hidden_without_data(self):
        today = date(2026, 12, 10)
        months = dashboard.month_savings(today, prices(date(2026, 11, 1), 40), TARIFF, [], {"plans": {}, "answers": {}})
        self.assertEqual(dashboard.savings_section(months, datetime(2026, 12, 10, tzinfo=z.TZ)), "")


class PlusPage(unittest.TestCase):
    def test_page_is_bilingual(self):
        with open(os.path.join(ROOT, "web", "plus", "index.html"), encoding="utf-8") as f:
            html = f.read()
        self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'))
        self.assertIn("../check/calc.js", html)
        with open(os.path.join(ROOT, "web", "assets", "plus.js"), encoding="utf-8") as f:
            buy = f.read()
        self.assertIn("/api/checkout", buy)            # buy buttons ask the Worker for a Creem checkout
        self.assertIn("consent: true", buy)             # only after the "I agree" tick
        self.assertIn("€2,99", html)
        self.assertIn('<b data-yp="price">€29</b> <span data-l="nl">voor een heel jaar. Stopt vanzelf.</span><span data-l="en">for a whole year. Stops by itself.</span>', html)
        self.assertIn("Plus Live", html)
        self.assertNotIn("€2–4", html)

    @unittest.skipUnless(NODE, "node not installed")
    def test_monthly_estimate(self):
        script = r"""
const C = require(process.argv[2]), D = require(process.argv[3]);
const base = {importKwh: 3200, exportKwh: 2100, solarKwp: 4, evKm: 12000, washer: 4, dryer: 3, dish: 5, smartDish: true};
const out = {};
out.dynamic = C.monthly(Object.assign({contract: {type: "dynamic", markup: 0.016, feedInFee: 0}}, base), D);
out.fixedNoSolar = C.monthly({contract: {type: "fixed", fixedPrice: 0.27}, importKwh: 3000, washer: 4, dryer: 3, dish: 5}, D);
// "Goedkoper contract" on the page: the sums of the contract check
const R = require(process.argv[4]), gain = (c) => R.home(Object.assign({houseM2: 100, insulated: [], contract: c}, base), D).report.switchGain;
out.expensive = gain({type: "fixed", fixedPrice: 0.40, exportPrice: 0.0});
out.cheap = gain({type: "fixed", fixedPrice: 0.20, exportPrice: 0.05});
out.small = D.switch.small;
out.fees = [C.PLUS_FEE, C.PLUS_YEAR];
console.log(JSON.stringify(out));
"""
        with tempfile.TemporaryDirectory() as d:
            data = os.path.join(d, "data.json")
            with open(data, "w") as f:
                json.dump(check_data.data(), f)
            js = os.path.join(d, "t.js")
            with open(js, "w") as f:
                f.write(script)
            res = subprocess.run([NODE, js, os.path.join(ROOT, "web", "check", "calc.js"), data, os.path.join(ROOT, "web", "rapport", "report.js")],
                                 check=True, capture_output=True, text=True)
        out = json.loads(res.stdout)
        dyn = out["dynamic"]
        self.assertEqual(len(dyn["months"]), 12)
        self.assertGreater(dyn["possible"], dyn["free"])
        self.assertAlmostEqual(dyn["fee"], 2.99)
        for m in dyn["months"]:
            self.assertGreaterEqual(m["free"], 0)
            self.assertLessEqual(m["free"], m["possible"] + 1e-9)
        # A fixed price without solar: nothing to shift.
        self.assertAlmostEqual(out["fixedNoSolar"]["free"], 0.0)
        self.assertEqual(out["fees"], [2.99, 29])
        # An expensive contract: one switch alert pays for Plus; a cheap one: free is enough.
        self.assertGreater(out["expensive"], out["small"])
        self.assertLess(out["cheap"], out["small"])

if __name__ == "__main__":
    unittest.main()
