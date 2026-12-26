"""The energy tax of 2027: every hour gets the rate of its own date, also in a plan that crosses New Year."""

import os
import re
import sys
import unittest
from datetime import date, datetime, timedelta
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import demo  # noqa: E402
import plus  # noqa: E402
import smart_charge as sc  # noqa: E402
import weekly  # noqa: E402
import zontijd as z  # noqa: E402

NYE = datetime(2026, 12, 31, tzinfo=z.TZ)
OLD, NEW = 0.0916 * 1.21, 0.0880 * 1.21     # EUR 0.1108 and 0.1065 per kWh incl. VAT
CLEAN = {k: "" for k in ("ENERGY_TAX", "NET_METERING", "FIXED_RATES", "DYNAMIC_FROM")}


def hours(start, n):
    return [start + timedelta(hours=i) for i in range(n)]


class EnergyTaxTest(unittest.TestCase):
    def setUp(self):
        env = mock.patch.dict(os.environ, CLEAN)
        env.start()
        self.addCleanup(env.stop)

    def test_rate_by_date(self):
        self.assertAlmostEqual(z.energy_tax_for(date(2026, 12, 31)) * 1.21, 0.1108, places=4)
        self.assertAlmostEqual(z.energy_tax_for(date(2027, 1, 1)) * 1.21, 0.1065, places=4)

    def test_same_market_price_on_both_sides_of_midnight(self):
        for today in (date(2026, 12, 31), date(2027, 1, 1)):       # whichever day the plan is made
            t = z.tariff_from_env(today)
            last, first = NYE.replace(hour=23), NYE + timedelta(days=1)
            self.assertAlmostEqual(t.import_price(0.10, last) - t.import_price(0.10, first), OLD - NEW, places=6)

    def test_net_metering_ends_at_midnight(self):
        t = z.tariff_from_env(date(2026, 12, 31))
        last, first = NYE.replace(hour=23), NYE + timedelta(days=1)
        self.assertAlmostEqual(t.solar_value(0.10, last), t.import_price(0.10, last))
        self.assertLess(t.solar_value(0.10, first), t.import_price(0.10, first))

    def test_own_setting_wins(self):
        with mock.patch.dict(os.environ, {"ENERGY_TAX": "0.05", "NET_METERING": "yes"}):
            t = z.tariff_from_env(date(2026, 12, 31))
            for h in (NYE, NYE + timedelta(days=1)):
                self.assertEqual(t.at(h).energy_tax, 0.05)
                self.assertTrue(t.at(h).net_metering)

    def test_fixed_rates_stay_what_was_typed(self):
        prices = z.fixed_prices(NYE, NYE + timedelta(days=2))
        for today in (date(2026, 12, 31), date(2027, 1, 1)):
            t = z.tariff_from_env(today)
            for h in hours(NYE, 48):
                want = 0.199783 if 1 <= h.hour < 6 else 0.216481 if 12 <= h.hour < 16 else 0.270084
                self.assertAlmostEqual(t.import_price(prices[h], h), want, places=6)

    def test_plan_across_midnight(self):
        """A run from 22:00 to 02:00 pays two hours of each year."""
        t = z.tariff_from_env(date(2026, 12, 31))
        app = z.Appliance("Test", "", 4, 4.0, 0, 26)
        prices = {h: (0.05 if h >= NYE.replace(hour=22) and h < NYE + timedelta(hours=26) else 0.40)
                  for h in hours(NYE, 48)}
        slots = z.all_slots(app, prices, {}, t)
        best = min(slots, key=lambda s: s.cost)
        self.assertEqual(best.start, NYE.replace(hour=22))
        want = 2 * (t.at(NYE).import_price(0.05) + t.at(NYE + timedelta(days=1)).import_price(0.05))
        self.assertAlmostEqual(best.cost, want, places=6)

    def test_week_across_new_year(self):
        t = z.tariff_from_env(date(2027, 1, 4))
        start, end = weekly.bounds(date(2026, 12, 28), 7)
        hh = hours(start, 168)
        usage = {h: (1.0, 0.0) for h in hh}
        stats = weekly.period_stats(usage, {h: 0.10 for h in hh}, t, start, end)
        base = 0.10 + t.markup
        self.assertAlmostEqual(stats["cost"], 96 * (base * 1.21 + OLD) + 72 * (base * 1.21 + NEW), places=3)

    def test_night_charge_across_new_year(self):
        t = z.tariff_from_env(date(2026, 12, 31))
        now = NYE.replace(hour=20)
        prices = {h: 0.10 for h in hours(NYE, 48)}
        # The market is equally dear all night: only the lower tax after midnight decides.
        start, avg, now_avg = sc.plan(prices, now, sc.Settings(min_gap=0), t)
        self.assertEqual(start, NYE + timedelta(days=1))
        self.assertAlmostEqual(now_avg - avg, OLD - NEW, places=6)

    def test_demo_counts_vat_once(self):
        seen = []
        real = z.Tariff
        with mock.patch.object(z, "Tariff", side_effect=lambda **k: seen.append(real(**k)) or seen[-1]):
            demo.make_demo(datetime(2026, 12, 3, 16, 0, tzinfo=z.TZ))
        t = seen[0]
        self.assertAlmostEqual(t.energy_tax * (1 + t.vat), 0.1108, places=4)

    def test_python_and_website_use_the_same_rates(self):
        with open(os.path.join(ROOT, "web", "assets", "guard.js"), encoding="utf-8") as f:
            js = f.read()
        law = {int(y): (float(g), float(e)) for y, e, g in
               re.findall(r"(202[67]): \{[^}]*?\btax: ([\d.]+)[^}]*?gasTax: ([\d.]+)", js)}
        self.assertEqual(set(law), {2026, 2027})
        for y, (gas, power) in law.items():
            self.assertAlmostEqual(power, z.ENERGY_TAX[y] * 1.21, places=3)
            self.assertAlmostEqual(gas, plus.RULES[y]["gas_tax"], places=3)


if __name__ == "__main__":
    unittest.main()
