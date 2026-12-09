"""Switch check: offer prices, yearly cost from sample hours, report and schedule."""

import os
import sys
import unittest
from datetime import date, datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import battery  # noqa: E402
import overstap as o  # noqa: E402
import zontijd as z  # noqa: E402

FIXED = o.Offer("f", "Fix", "fixed1", 0.30, 0.04, 1.70, 7.0, 6.0)
DYN = o.Offer("d", "Dyn", "dynamic", 0.02, -0.02, 0.08, 6.0, 6.0)
BONUS = o.Offer("b", "Bon", "dynamic", 0.02, 0.0, 0.08, 6.0, 6.0, feed_pct=0.10)


def winter_usage(days=31, ev_hour=1):
    """December: base load, an evening peak, car charging at night, a little winter sun."""
    u = {}
    shape = battery.hour_shape(12)
    for d in range(days):
        for h in range(24):
            t = datetime(2026, 12, 1, tzinfo=z.TZ) + timedelta(days=d, hours=h)
            net = 0.35 + (0.8 if h in (18, 19, 20) else 0) + (7.0 if h == ev_hour and d % 3 == 0 else 0) - 3 * shape[h]
            u[t] = (max(0.0, net), max(0.0, -net))
    return u


class PricesTest(unittest.TestCase):
    def test_fixed_is_flat(self):
        self.assertEqual(o.buy(FIXED, 0.50), 0.30)
        self.assertEqual(o.sell(FIXED, -0.10), 0.04)
        self.assertEqual(o.gas_price(FIXED), 1.70)

    def test_dynamic_follows_market(self):
        self.assertAlmostEqual(o.buy(DYN, 0.10), 0.121 + o.ENERGY_TAX_KWH + 0.02)
        self.assertAlmostEqual(o.sell(DYN, 0.10), 0.121 - 0.02)
        self.assertAlmostEqual(o.sell(BONUS, 0.10), 0.121 * 1.1)
        self.assertAlmostEqual(o.sell(BONUS, -0.05), -0.0605)      # no bonus on negative prices
        self.assertAlmostEqual(o.gas_price(DYN, 1.50), 1.58)

    def test_vandebron_dynamic_matches_rate_card(self):
        v = next(x for x in o.OFFERS if x.key == "vandebron_d")
        self.assertAlmostEqual(v.kwh, 0.015)
        self.assertAlmostEqual(v.feed, -0.02133)


class YearCostTest(unittest.TestCase):
    def test_sums(self):
        hours = [(1.0, 0.0, 0.10, 100), (0.0, 2.0, 0.05, 50)]
        r = o.year_cost(FIXED, hours, gas_m3=700)
        self.assertAlmostEqual(r["elec"], 100 * 0.30 - 50 * 2 * 0.04)
        self.assertAlmostEqual(r["gas"], 700 * 1.70)
        self.assertAlmostEqual(r["fees"], 12 * 13)
        self.assertAlmostEqual(r["total"], r["elec"] + r["gas"] + r["fees"])
        self.assertFalse(r["guessed"])
        no_gas = o.year_cost(FIXED, hours, gas_m3=0)
        self.assertAlmostEqual(no_gas["fees"], 12 * 7)          # no gas fee without gas

    def test_bonus_only_first_year(self):
        r = o.year_cost(o.Offer("x", "X", "fixed1", 0.3, 0, 1.7, 7, 7, bonus=300), [(1, 0, 0.1, 1)], 0)
        self.assertAlmostEqual(r["total"] - r["first_year"], 300)

    def test_cheap_night_charging_favours_dynamic(self):
        night = [(7.0, 0.0, 0.03, 100)]      # car at night when the market is cheap
        evening = [(7.0, 0.0, 0.25, 100)]    # same car, charged at the evening peak
        f = o.Offer("f", "F", "fixed1", 0.30, 0, None, 0, 0)
        d = o.Offer("d", "D", "dynamic", 0.02, 0, None, 0, 0)
        self.assertLess(o.year_cost(d, night)["total"], o.year_cost(f, night)["total"])
        self.assertGreater(o.year_cost(d, evening)["total"], o.year_cost(f, evening)["total"])

    def test_all_offers_sane(self):
        u = winter_usage()
        year = o.my_year(u, {}, 3900, {})
        c = o.compare(year["hours"], 700, "vandebron_d")
        self.assertEqual(len(c["rows"]), len(o.OFFERS))
        self.assertEqual(c["current"]["offer"].key, "vandebron_d")
        for r in c["rows"]:
            self.assertTrue(500 < r["total"] < 5000, (r["offer"].key, r["total"]))
        self.assertEqual(len({x.key for x in o.OFFERS}), len(o.OFFERS))


class MyYearTest(unittest.TestCase):
    def test_real_month_plus_typical(self):
        u = winter_usage()
        y = o.my_year(u, {}, 3900, {})
        self.assertEqual(y["real_days"], 31)
        self.assertTrue(2500 < y["import"] < 8000, y["import"])
        self.assertTrue(1000 < y["export"] < 4000, y["export"])   # summer sun from the typical year
        dec = [h for h in y["hours"] if h[3] == 1.0]
        self.assertEqual(len(dec), 31 * 24)                        # December hours used as they are

    def test_real_prices_used(self):
        u = winter_usage()
        prices = {h: 0.5 for h in u}
        y = o.my_year(u, {}, 3900, prices)
        self.assertTrue(all(m == 0.5 for _, _, m, w in y["hours"] if w == 1.0))

    def test_bill_scales(self):
        u = winter_usage()
        with mock.patch.dict(os.environ, {"YEAR_IMPORT_KWH": "4000", "YEAR_EXPORT_KWH": "2500"}):
            y = o.my_year(u, {}, 3900, {})
        self.assertAlmostEqual(y["import"], 4000, places=3)
        self.assertAlmostEqual(y["export"], 2500, places=3)

    def test_too_little(self):
        self.assertIsNone(o.my_year({}, {}, 3900, {}))


class ReportTest(unittest.TestCase):
    def test_report(self):
        y = o.my_year(winter_usage(), {}, 3900, {})
        c = o.compare(y["hours"], 700, "vandebron_d")
        msg = o.build_report(y, (700, "bill", 0), c, date(2026, 12, 10))
        self.assertIn("Your contract (Vandebron dynamic)", msg)
        self.assertIn("1. ", msg)
        self.assertIn(o.CHECKED, msg)
        self.assertTrue("Stay" in msg or "would save" in msg)
        if "would save" in msg:
            self.assertIn("31 Jan 2027", msg)

    def test_stay_when_cheapest(self):
        hours = [(1.0, 0.0, 0.1, 1000)]
        cheap = o.Offer("me", "Me", "fixed1", 0.01, 0, 1.0, 0, 0)
        c = o.compare(hours, 0, "me", [cheap, FIXED, DYN])
        self.assertIn("cheapest of all", o.build_report({"import": 1000, "export": 0, "logged_days": 30}, None, c,
                                                date(2027, 3, 1)))

    def test_no_data(self):
        self.assertIn("Not enough meter data", o.build_report(None, None, None, date(2026, 12, 10)))


class DueTest(unittest.TestCase):
    def test_first_then_quarterly(self):
        self.assertIsNone(o.check_due(date(2026, 12, 9), 9, {}))
        self.assertEqual(o.check_due(date(2026, 12, 9), 10, {}), "2026-12-09")
        st = {"switch_sent": "2026-12-09"}
        self.assertIsNone(o.check_due(date(2026, 12, 20), 12, st))
        self.assertIsNone(o.check_due(date(2027, 1, 9), 12, st))
        self.assertEqual(o.check_due(date(2027, 1, 10), 10, st), "2027-01-10")
        self.assertIsNone(o.check_due(date(2027, 3, 1), 12, {"switch_sent": "2027-01-10"}))
        self.assertEqual(o.check_due(date(2027, 4, 2), 12, {"switch_sent": "2027-01-10"}), "2027-04-01")

    def test_off(self):
        with mock.patch.dict(os.environ, {"SWITCH_CHECK": "off"}):
            self.assertIsNone(o.check_due(date(2027, 1, 10), 12, {}))


if __name__ == "__main__":
    unittest.main()
