"""Weekly summary and dashboard: numbers, wording, and the page itself."""

import os
import sys
import unittest
import urllib.request
from datetime import date, datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dashboard  # noqa: E402
import weekly  # noqa: E402
import zontijd as z  # noqa: E402

TARIFF = z.Tariff(markup=0.0, energy_tax=0.0, vat=0.0, net_metering=True)
MON = date(2026, 11, 30)   # a Monday


def fixed_prices(first: date, days: int) -> dict:
    """Vandebron-like fixed rates: cheap 01-06, mid 12-16, expensive otherwise."""
    out = {}
    for d in range(days):
        for h in range(24):
            t = datetime(first.year, first.month, first.day, h, tzinfo=z.TZ) + timedelta(days=d)
            out[t] = 0.20 if 1 <= h < 6 else 0.22 if 12 <= h < 16 else 0.27
    return out


def flat_usage(first: date, days: int, per_hour: float = 0.5, export_at_noon: float = 0.0) -> dict:
    out = {}
    for d in range(days):
        for h in range(24):
            t = datetime(first.year, first.month, first.day, h, tzinfo=z.TZ) + timedelta(days=d)
            out[t] = (per_hour, export_at_noon if h == 12 else 0.0)
    return out


class WeeklyTest(unittest.TestCase):
    def test_price_bands_with_fixed_rates(self):
        bands = weekly.price_bands(fixed_prices(MON, 1))
        by_hour = {h.hour: b for h, b in bands.items()}
        self.assertEqual(by_hour[3], "cheap")
        self.assertEqual(by_hour[13], "mid")
        self.assertEqual(by_hour[8], "expensive")
        self.assertEqual(by_hour[0], "expensive")

    def test_flat_prices_have_no_bands(self):
        prices = {h: 0.25 for h in fixed_prices(MON, 1)}
        self.assertEqual(set(weekly.price_bands(prices).values()), {"mid"})

    def test_period_stats(self):
        prices = fixed_prices(MON, 7)
        st = weekly.period_stats(flat_usage(MON, 7, 0.5, 1.0), prices, TARIFF, *weekly.bounds(MON, 7))
        self.assertAlmostEqual(st["import"], 84.0)
        self.assertAlmostEqual(st["export"], 7.0)
        self.assertEqual(st["days"], 7)
        self.assertAlmostEqual(st["cheap_share"], 5 / 24)
        self.assertAlmostEqual(st["expensive_share"], 15 / 24)
        self.assertAlmostEqual(st["timing"], 0.0)   # flat use = no timing gain
        self.assertIsNone(weekly.period_stats({}, prices, TARIFF, *weekly.bounds(MON, 7)))

    def test_laundry_between(self):
        store = {"plans": {"2026-12-01": {"apps": {"Washer": {"start": "12:00", "hours": 2, "cost": 0.4, "avg": 0.5}}}},
                 "answers": {"2026-12-01": {"laundry": "tip"}, "2026-12-03": {"laundry": "other"},
                             "2026-12-04": {"laundry": "none"}, "2026-12-09": {"laundry": "tip"}}}
        days, tip, saving = weekly.laundry_between(store, MON, MON + timedelta(days=6))
        self.assertEqual((days, tip), (2, 1))
        self.assertAlmostEqual(saving, 0.1)

    def test_message_compares_with_week_before(self):
        first = MON + timedelta(days=7)
        prices = fixed_prices(MON, 14)
        usage = flat_usage(MON, 7, 0.5)
        usage.update(flat_usage(first, 7, 0.4, 2.0))
        msg = weekly.build_weekly(first, usage, prices, TARIFF, [])
        self.assertIn("week 50 (7–13 Dec)", msg)
        self.assertIn("From the grid: 67 kWh", msg)
        self.assertIn("↓ 20% vs last week 👍", msg)
        self.assertIn("Sent back: 14 kWh", msg)
        self.assertIn("21% of grid power in the cheapest hours, 62% in the priciest", msg)
        self.assertNotIn("Saved by following tips", msg)

    def test_partial_week_does_not_compare(self):
        prices = fixed_prices(MON, 14)
        usage = flat_usage(MON + timedelta(days=5), 2)   # only Sat+Sun of the week before
        usage.update(flat_usage(MON + timedelta(days=7), 7))
        msg = weekly.build_weekly(MON + timedelta(days=7), usage, prices, TARIFF, [])
        self.assertNotIn("vs last week", msg)

    def test_message_without_data(self):
        msg = weekly.build_weekly(MON, {}, fixed_prices(MON, 7), TARIFF, [])
        self.assertIn("No home meter data", msg)
        self.assertNotIn("Estimates", msg)

    def test_car_and_tips(self):
        prices = fixed_prices(MON, 7)
        t = datetime(2026, 12, 2, 2, tzinfo=z.TZ)
        sessions = [{"start": t, "end": t + timedelta(hours=2), "kwh": 10.0,
                     "hourly": {t: 5.0, t + timedelta(hours=1): 5.0}},
                    {"start": t + timedelta(days=9), "end": t + timedelta(days=9, hours=1), "kwh": 5.0}]
        msg = weekly.build_weekly(MON, flat_usage(MON, 7), prices, TARIFF, sessions)
        self.assertIn("🚗 Car: 1 charge, 10 kWh ≈ €2.00", msg)
        self.assertIn("✅ Saved by following tips", msg)

    def test_main_dry_run_does_not_send(self):
        with mock.patch.object(weekly, "make_weekly", return_value="hello"), \
                mock.patch.object(z, "send_ntfy") as send, \
                mock.patch.dict(os.environ, {"NTFY_TOPIC": "t"}):
            weekly.main(["2026-12-02", "--dry"])
            send.assert_not_called()
            weekly.main(["2026-12-02"])
            send.assert_called_once()


class DashboardTest(unittest.TestCase):
    def test_nice_max(self):
        self.assertEqual(dashboard.nice_max(0), (1.0, 0.5))
        self.assertEqual(dashboard.nice_max(83), (100, 25))
        self.assertEqual(dashboard.nice_max(7.3), (8, 2))
        top, step = dashboard.nice_max(0.62)
        self.assertAlmostEqual(top, 0.8)
        self.assertAlmostEqual(step, 0.2)

    def data(self, usage):
        today = MON + timedelta(days=16)
        first = weekly.week_start(today) - timedelta(days=7 * (dashboard.WEEKS - 1))
        prices = fixed_prices(first, (today - first).days + 1)
        return dashboard.collect(today, usage, prices, TARIFF, [], {"plans": {}, "answers": {}})

    def test_collect_and_render(self):
        data = self.data(flat_usage(MON, 17, 0.5, 1.0))
        self.assertEqual(len(data["weeks"]), dashboard.WEEKS)
        self.assertTrue(data["weeks"][-1]["current"])
        self.assertAlmostEqual(data["weeks"][-2]["stats"]["import"], 84.0)
        self.assertEqual(len(data["days"]), 14)
        self.assertAlmostEqual(data["profile"][3], 0.5)
        self.assertIn(8, data["expensive_hours"])
        self.assertNotIn(3, data["expensive_hours"])
        page = dashboard.render(data, datetime(2026, 12, 16, 9, 0, tzinfo=z.TZ))
        self.assertIn("<svg", page)
        self.assertIn("Grid cost per week", page)
        self.assertIn("When you use grid power", page)
        self.assertIn("about the same as the week before", page)
        self.assertNotIn("No data yet", page)

    def test_new_style_charts(self):
        area = dashboard.chart(["a", "b", "c"], [("Gas", "gas", [1.0, None, 3.0]), ("Car", "car", [1, 2, 3])],
                               "kWh", ".0f", "T", partial_last=True)
        self.assertIn('class="ln dash"', area)          # last (partial) week is dashed
        self.assertIn("var(--gas)", area)
        bars = dashboard.chart(["a", "b"], [("X", "elec", [0.0, 2.0])], "kWh", ".0f", "T", kind="bar")
        self.assertIn("height:100.00%", bars)
        self.assertEqual(dashboard.donut([("A", "elec", 0)], "T", "", "0", ""), "")
        d = dashboard.donut([("A", "elec", 1), ("B", "car", 3)], "T", "", "4", "kWh")
        self.assertIn("25%", d)
        self.assertIn("75%", d)
        for seg in dashboard.smooth([(0, 50), (10, 0), (20, 0), (30, 80)]):
            self.assertTrue(all(-1e-9 <= y <= 100 for y in seg[1::2]))   # no overshoot

    def test_empty_page(self):
        page = dashboard.render(self.data({}), datetime(2026, 12, 16, 9, 0, tzinfo=z.TZ))
        self.assertIn("No data yet", page)
        self.assertNotIn("Week by week", page)
        self.assertIn("Your contract", page)            # the rates show even before any data

    def test_contract_card(self):
        today = date(2026, 12, 16)
        with mock.patch.dict(os.environ, {"DYNAMIC_FROM": "2027-02-01"}):
            c = dashboard.contract_info(today, {}, z.tariff_from_env(today))
            page = dashboard.contract_section(c, datetime(2026, 12, 16, 13, 0, tzinfo=z.TZ))
        self.assertIn("fixed time-of-use", page)
        self.assertIn("€0.1998", page)
        self.assertIn("06–12 and 16–01", page)
        self.assertIn("now €0.2165/kWh", page)          # 13:00 is in the 12–16 band
        self.assertIn("saldering", page)
        self.assertIn("€362.45/yr", page)
        self.assertIn("dynamic contract starts 1 Feb 2027", page)
        feb = date(2027, 2, 3)
        prices = {datetime(2027, 2, 3, h, tzinfo=z.TZ): 0.05 + h / 100 for h in range(24)}
        with mock.patch.dict(os.environ, {"DYNAMIC_FROM": "2027-02-01"}):
            c = dashboard.contract_info(feb, prices, z.tariff_from_env(feb))
            page = dashboard.contract_section(c, datetime(2027, 2, 3, 8, 0, tzinfo=z.TZ))
        self.assertIn("dynamic", page)
        self.assertIn("Cheapest today, 00:00", page)
        self.assertIn("Purchase fee", page)
        self.assertNotIn("saldering", page)
        self.assertIn("Ended", page)                      # fixed gas price ran out on 31 Jan

    def test_server_serves_cached_page(self):
        with mock.patch.object(dashboard, "make_html", return_value="<p>hi</p>") as make:
            httpd = dashboard.serve(0)
            try:
                url = f"http://127.0.0.1:{httpd.server_address[1]}/"
                for _ in range(2):
                    self.assertEqual(urllib.request.urlopen(url, timeout=5).read(), b"<p>hi</p>")
                self.assertEqual(make.call_count, 1)
                with self.assertRaises(Exception):
                    urllib.request.urlopen(url + "secret", timeout=5)
            finally:
                httpd.shutdown()


if __name__ == "__main__":
    unittest.main()
