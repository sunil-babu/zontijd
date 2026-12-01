"""The 1 Feb 2027 switch from fixed Vandebron rates to dynamic prices, without the internet."""

import os
import sys
import unittest
from datetime import date, datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import zontijd as z  # noqa: E402


def fake_dynamic(start, end):
    """A made-up day-ahead curve: cheap at night and around 13:00, pricey at 18:00."""
    out, h = {}, start.astimezone(z.TZ).replace(minute=0, second=0, microsecond=0)
    while h <= end:
        out[h] = {3: 0.02, 4: 0.03, 13: 0.01, 18: 0.30}.get(h.hour, 0.10)
        h = (h + timedelta(hours=1)).astimezone(z.TZ)
    return out


def day_range(d):
    start = datetime.combine(d, datetime.min.time(), z.TZ)
    return start, start + timedelta(days=1) - timedelta(seconds=1)


class SwitchTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(z, "source_report", return_value=[])   # stay offline
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("DYNAMIC_FROM", None)
        os.environ.pop("NTFY_TOPIC", None)
        os.environ.pop("SYS_TOPIC", None)

    def test_day_before_switch_uses_fixed_rates_and_no_api(self):
        with mock.patch.object(z, "fetch_dynamic_prices", side_effect=AssertionError("no API call")):
            prices = z.fetch_market_prices(*day_range(date(2027, 1, 31)))
        t = z.tariff_from_env(date(2027, 1, 31))
        self.assertEqual(len(prices), 24)
        self.assertAlmostEqual(t.import_price(prices[datetime(2027, 1, 31, 3, tzinfo=z.TZ)]), 0.199783, places=5)
        self.assertAlmostEqual(t.import_price(prices[datetime(2027, 1, 31, 13, tzinfo=z.TZ)]), 0.216481, places=5)
        self.assertAlmostEqual(t.import_price(prices[datetime(2027, 1, 31, 18, tzinfo=z.TZ)]), 0.270084, places=5)

    def test_switch_day_uses_dynamic_prices(self):
        with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic):
            prices = z.fetch_market_prices(*day_range(date(2027, 2, 1)))
        self.assertEqual(prices[datetime(2027, 2, 1, 18, tzinfo=z.TZ)], 0.30)
        self.assertEqual(z.check_dynamic_prices(prices, date(2027, 2, 1)), [])

    def test_two_days_across_the_switch(self):
        """The phone loads today + tomorrow; on 31 Jan that spans both contracts."""
        start, _ = day_range(date(2027, 1, 31))
        with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic):
            prices = z.fetch_market_prices(start, start + timedelta(days=2) - timedelta(seconds=1))
        self.assertEqual(len(prices), 48)
        self.assertNotEqual(prices[datetime(2027, 1, 31, 18, tzinfo=z.TZ)], 0.30)
        self.assertEqual(prices[datetime(2027, 2, 1, 18, tzinfo=z.TZ)], 0.30)

    def test_messages_either_side_of_the_switch(self):
        apps = z.appliances_from_env()
        for d, dynamic in ((date(2027, 1, 31), False), (date(2027, 2, 1), True)):
            with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic):
                prices = z.fetch_market_prices(*day_range(d))
            msg = z.build_message(d, apps, prices, {}, z.tariff_from_env(d))
            self.assertEqual("Avoid" in msg, dynamic, msg)
            self.assertEqual("Fixed day/night rates" in msg, not dynamic, msg)
            if dynamic:
                self.assertIn("18:00", msg.split("Avoid")[1].splitlines()[0])

    def test_dynamic_from_can_be_moved(self):
        os.environ["DYNAMIC_FROM"] = "2026-12-02"
        try:
            with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic):
                prices = z.fetch_market_prices(*day_range(date(2026, 12, 2)))
            self.assertEqual(prices[datetime(2026, 12, 2, 18, tzinfo=z.TZ)], 0.30)
        finally:
            del os.environ["DYNAMIC_FROM"]

    def test_bad_dynamic_data_is_caught(self):
        d = date(2027, 2, 1)
        start, _ = day_range(d)
        short = {start + timedelta(hours=i): 0.1 for i in range(10)}
        self.assertTrue(z.check_dynamic_prices(short, d))
        silly = {start + timedelta(hours=i): 0.1 for i in range(24)}
        silly[start] = 95.0   # EUR/MWh slipped through as EUR/kWh
        self.assertTrue(z.check_dynamic_prices(silly, d))

    def test_rehearsal_does_not_change_the_switch_date(self):
        now = datetime(2026, 12, 1, 14, 30, tzinfo=z.TZ)
        with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic), \
             mock.patch.object(z, "notify", return_value=True) as notify:
            self.assertEqual(z.run_dynamic_check(now, test_message=True), 0)
        self.assertEqual(z.dynamic_from(), date(2027, 2, 1))
        text = notify.call_args[0][0]
        self.assertIn("Test of the 01 Feb switch", text)
        self.assertIn("Avoid", text)

    def test_rehearsal_alerts_when_prices_fail(self):
        now = datetime(2026, 12, 1, 14, 30, tzinfo=z.TZ)
        with mock.patch.object(z, "fetch_dynamic_prices", return_value={}), \
             mock.patch.object(z, "notify", return_value=True) as notify:
            self.assertEqual(z.run_dynamic_check(now, test_message=False), 1)
        self.assertIn("check failed", notify.call_args[0][0])

    def test_weekly_check_is_quiet_when_all_is_well(self):
        now = datetime(2026, 12, 7, 14, 50, tzinfo=z.TZ)
        with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic), \
             mock.patch.object(z, "notify", return_value=True) as notify:
            self.assertEqual(z.run_dynamic_check(now, test_message=False), 0)
        notify.assert_not_called()
        now = datetime(2027, 1, 25, 14, 50, tzinfo=z.TZ)   # last two weeks: one reassuring ping
        with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic), \
             mock.patch.object(z, "notify", return_value=True) as notify:
            z.run_dynamic_check(now, test_message=False)
        self.assertIn("switches by itself", notify.call_args[0][0])

    def test_morning_test_uses_todays_prices(self):
        now = datetime(2026, 12, 1, 9, 0, tzinfo=z.TZ)
        with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic), \
             mock.patch.object(z, "notify", return_value=True) as notify:
            self.assertEqual(z.run_dynamic_check(now, test_message=True), 0)
        self.assertIn("today on dynamic prices", notify.call_args[0][0])
        self.assertIn("Tuesday 01 Dec", notify.call_args[0][0])

    def test_plan_payload_has_costs(self):
        d = date(2027, 2, 1)
        with mock.patch.object(z, "fetch_dynamic_prices", side_effect=fake_dynamic):
            prices = z.fetch_market_prices(*day_range(d))
        t = z.tariff_from_env(d)
        plan = z.plan_payload(d, z.choose_slots(z.appliances_from_env(), prices, {}, t))
        self.assertEqual(plan["day"], "2027-02-01")
        for name in ("Washer", "Dryer", "EV charging"):
            self.assertLessEqual(plan["apps"][name]["cost"], plan["apps"][name]["avg"])
        self.assertEqual(plan["apps"]["EV charging"]["start"], "01:00")


if __name__ == "__main__":
    unittest.main()
