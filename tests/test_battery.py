"""Battery check: hour-by-hour simulation, typical year, monthly report."""

import os
import sys
import unittest
from dataclasses import replace
from datetime import date, datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import battery  # noqa: E402
import selfuse  # noqa: E402
import zontijd as z  # noqa: E402

DYN = z.Tariff(markup=0.0124, energy_tax=0.0916, vat=0.21, net_metering=False, dynamic=True, feed_in_fee=0.01763)
SIMPLE = battery.Battery("t", "Test", True, 5.0, 2500, 2500, 1.0, 1000, 0, 10)


def day(first: datetime, rows):
    return {first + timedelta(hours=h): r for h, r in enumerate(rows)}


def flat_prices(usage, p=0.10):
    return {h: p for h in usage}


def winter_month(y=2026, m=12, days=31, sun=3.0):
    u = {}
    shape = battery.hour_shape(m)
    for d in range(days):
        for h in range(24):
            t = datetime(y, m, 1, tzinfo=z.TZ) + timedelta(days=d, hours=h)
            net = 0.4 + (0.6 if h in (7, 18, 19, 20) else 0) - sun * shape[h]
            u[t] = (max(0.0, net), max(0.0, -net))
    return u


class SimulateTest(unittest.TestCase):
    def test_solar_moves_to_evening(self):
        t0 = datetime(2027, 6, 7, tzinfo=z.TZ)
        u = day(t0, [(1.0, 0.0)] * 10 + [(0.0, 3.0)] * 3 + [(1.0, 0.0)] * 11)
        r = battery.simulate(u, flat_prices(u), DYN, SIMPLE, smart=False)
        self.assertAlmostEqual(r["solar_in"], 5.0)
        self.assertAlmostEqual(r["delivered"], 5.0)
        per_kwh = DYN.import_price(0.10) - DYN.solar_value(0.10)
        self.assertAlmostEqual(r["saving"], 5 * per_kwh)

    def test_power_and_losses(self):
        t0 = datetime(2027, 6, 7, tzinfo=z.TZ)
        u = day(t0, [(0.0, 10.0)] + [(1.0, 0.0)] * 23)
        b = replace(SIMPLE, charge_w=800, eff=0.81)
        r = battery.simulate(u, flat_prices(u), DYN, b, smart=False)
        self.assertAlmostEqual(r["solar_in"], 0.8)
        self.assertAlmostEqual(r["delivered"], 0.8 * 0.81)

    def test_standby_costs_money(self):
        t0 = datetime(2027, 6, 7, tzinfo=z.TZ)
        u = day(t0, [(1.0, 0.0)] * 24)
        r = battery.simulate(u, flat_prices(u), DYN, replace(SIMPLE, standby_w=10), smart=False)
        self.assertAlmostEqual(r["saving"], -0.24 * DYN.import_price(0.10))

    def test_smart_charges_at_night_only_when_the_gap_pays(self):
        t0 = datetime(2027, 1, 11, tzinfo=z.TZ)
        u = day(t0, [(1.0, 0.0)] * 24)
        prices = {h: 0.02 if h.hour < 5 else 0.30 if 17 <= h.hour < 22 else 0.12 for h in u}
        r = battery.simulate(u, prices, DYN, SIMPLE)
        self.assertGreater(r["grid_in"], 4.9)
        self.assertGreater(r["saving"], 0)
        flat = battery.simulate(u, flat_prices(u), DYN, SIMPLE)
        self.assertAlmostEqual(flat["grid_in"], 0.0)

    def test_smart_leaves_room_for_the_sun(self):
        t0 = datetime(2027, 6, 7, tzinfo=z.TZ)
        u = day(t0, [(1.0, 0.0)] * 11 + [(0.0, 2.5)] * 2 + [(1.0, 0.0)] * 11)
        prices = {h: 0.02 if h.hour < 5 else 0.30 for h in u}
        r = battery.simulate(u, prices, DYN, SIMPLE)
        self.assertAlmostEqual(r["grid_in"], 0.0)
        self.assertAlmostEqual(r["solar_in"], 5.0)


class YearTest(unittest.TestCase):
    def test_hour_shape(self):
        for m in (1, 6, 12):
            self.assertAlmostEqual(sum(battery.hour_shape(m)), 1.0)
        self.assertEqual(battery.hour_shape(12)[2], 0.0)
        self.assertGreater(sum(1 for x in battery.hour_shape(6) if x), sum(1 for x in battery.hour_shape(12) if x))

    def test_yearly_and_best(self):
        yr = battery.yearly(winter_month(), {}, 3900.0, DYN, battery.catalogue())
        self.assertEqual(yr["real_months"], [12])
        self.assertTrue(500 < yr["export_year"] < 3900)
        savings = {r["battery"].key: r["saving"] for r in yr["results"]}
        self.assertTrue(all(0 < v < 800 for v in savings.values()), savings)
        self.assertGreater(savings["homewizard2"], savings["homewizard"])
        top = battery.best(yr)
        self.assertTrue(top is None or top["payback"] <= top["battery"].life_years)

    def test_needs_data(self):
        self.assertIsNone(battery.yearly({}, {}, 3900.0, DYN, battery.catalogue()))
        self.assertIsNone(battery.yearly(winter_month(), {}, None, DYN, battery.catalogue()))

    def test_price_override(self):
        with mock.patch.dict(os.environ, {"BATTERY_PRICE_HOMEWIZARD": "995"}):
            self.assertEqual(next(b for b in battery.catalogue() if b.key == "homewizard").price, 995.0)


class CheckTest(unittest.TestCase):
    def test_check_due(self):
        self.assertIsNone(battery.check_due(date(2026, 12, 1), 10, {}))
        self.assertEqual(battery.check_due(date(2027, 1, 1), 10, {}), "2026-12")
        self.assertIsNone(battery.check_due(date(2027, 1, 1), 8, {}))
        self.assertIsNone(battery.check_due(date(2027, 1, 1), 10, {"battery_sent": "2026-12"}))
        self.assertEqual(battery.check_due(date(2027, 2, 1), 9, {"battery_sent": "2026-12"}), "2027-01")
        with mock.patch.dict(os.environ, {"BATTERY_CHECK": "off"}):
            self.assertIsNone(battery.check_due(date(2027, 2, 1), 9, {}))

    def test_build_check(self):
        u = winter_month()
        start, end = battery.month_bounds(2026, 12)
        fixed = z.fixed_prices(start, end)
        dyn = {h: 0.03 if h.hour < 5 else 0.20 if 17 <= h.hour < 21 else 0.09 for h in fixed}
        bs = battery.catalogue()
        with mock.patch.dict(os.environ, {"DYNAMIC_FROM": "2027-02-01"}):
            yr = battery.yearly(u, {}, 3900.0, selfuse.after_tariff(date(2026, 12, 1)), bs)
            msg = battery.build_check(2026, 12, u, fixed, dyn, yr, bs)
        self.assertIn("Battery check for December 2026", msg)
        self.assertIn("as if net metering had already ended", msg)
        self.assertIn("HomeWizard Plug-In Battery (€1,095)", msg)
        self.assertIn("👉", msg)
        self.assertEqual(msg.count("•"), len(bs))

    def test_build_check_without_data(self):
        msg = battery.build_check(2027, 1, {}, {}, {}, None, battery.catalogue())
        self.assertIn("no check yet", msg)

    def test_fixed_rates_round_trip(self):
        """Fixed Vandebron rates go in as market-equivalents and come out as the real all-in rate."""
        start, end = battery.month_bounds(2027, 1)
        fixed = z.fixed_prices(start, end)
        t = replace(z.tariff_from_env(date(2027, 1, 15)), dynamic=False)
        night = next(h for h in fixed if h.hour == 3)
        self.assertAlmostEqual(t.import_price(fixed[night]), 0.199783, places=5)


class EstimateTest(unittest.TestCase):
    def test_selfuse_wrapper(self):
        with mock.patch.object(selfuse, "year_kwh", return_value=3900.0):
            est = selfuse.battery_estimate(winter_month(), {}, date(2027, 1, 1))
        self.assertEqual(len(est["sizes"]), len(battery.CATALOGUE))
        self.assertGreater(est["export_year"], 0)
        lines = selfuse.battery_lines(est)
        self.assertTrue(lines[0].startswith("🔋 HomeWizard Plug-In Battery"))


if __name__ == "__main__":
    unittest.main()
