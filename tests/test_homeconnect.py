"""Home Connect appliances: event handling, run energy estimate, dishwasher advice, weekly lines."""

import os
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import homeconnect as hc  # noqa: E402
import weekly  # noqa: E402
import zontijd as z  # noqa: E402

DISH = "BOSCH-SMV4HCX48E-68A40E000000"
NOW = datetime(2026, 12, 2, 20, 10, tzinfo=z.TZ)


def item(key, value):
    return {"key": key, "value": value}


def op(state):
    return item(hc.OP, f"BSH.Common.EnumType.OperationState.{state}")


def fixed(first: datetime, hours: int = 48) -> dict:
    """All-in Vandebron-like rates as 'market' prices with import_price = identity."""
    start = first.replace(hour=0, minute=0)
    return {start + timedelta(hours=h): (0.20 if 1 <= (start + timedelta(hours=h)).hour < 6 else
                                         0.22 if 12 <= (start + timedelta(hours=h)).hour < 16 else 0.27)
            for h in range(hours)}


class TrackerTest(unittest.TestCase):
    def setUp(self):
        self.logged, self.advised = [], []
        self.t = hc.Tracker(lambda app, now: self.advised.append(app.name) or "ADVICE",
                            lambda now: 0.25, self.logged.append)
        self.t.load([{"haId": DISH, "name": "Dishwasher", "type": "Dishwasher", "connected": True,
                      "status": [op("Ready"), item(hc.REMOTE_START, False)]}], NOW)

    def test_remote_start_gives_advice_once(self):
        self.assertEqual(self.t.event("STATUS", DISH, [item(hc.REMOTE_START, True)], NOW), ["ADVICE"])
        self.t.event("STATUS", DISH, [item(hc.REMOTE_START, False)], NOW)
        self.assertEqual(self.t.event("STATUS", DISH, [item(hc.REMOTE_START, True)], NOW), [])

    def test_snapshot_with_remote_start_on_is_quiet(self):
        t = hc.Tracker(lambda a, n: "ADVICE", lambda n: None, self.logged.append)
        msgs = t.load([{"haId": DISH, "name": "D", "type": "Dishwasher", "connected": True,
                        "status": [op("Ready"), item(hc.REMOTE_START, True)]}], NOW)
        self.assertEqual(msgs, [])

    def test_run_energy_from_power_jump(self):
        t0 = NOW
        for k in range(20):                      # 10 min at 300 W before the start
            self.t.power(300, t0 - timedelta(seconds=600 - 30 * k))
        self.t.event("NOTIFY", DISH, [item(hc.ACTIVE, "Dishcare.Dishwasher.Program.Eco50")], t0)
        self.t.event("STATUS", DISH, [op("Run")], t0)
        self.assertTrue(self.t.busy())
        for k in range(1, 121):                  # 1 h at +900 W
            self.t.power(1200, t0 + timedelta(seconds=30 * k))
        msgs = self.t.event("STATUS", DISH, [op("Finished")], t0 + timedelta(hours=1))
        self.assertFalse(self.t.busy())
        row = self.logged[-1]
        self.assertAlmostEqual(row["kwh"], 0.9, places=2)
        self.assertAlmostEqual(row["cost"], 0.225, places=3)
        self.assertEqual(row["program"], "Eco50")
        self.assertEqual(msgs, ["🍽️ Dishwasher finished (Eco50, 20:10–21:10): about 0.9 kWh ≈ €0.22."])

    def test_car_during_run_gives_no_estimate(self):
        for k in range(20):
            self.t.power(300, NOW - timedelta(seconds=600 - 30 * k))
        self.t.event("STATUS", DISH, [op("Run")], NOW)
        for k in range(1, 121):
            self.t.power(8000 if k > 60 else 1200, NOW + timedelta(seconds=30 * k))
        msgs = self.t.event("STATUS", DISH, [op("Ready")], NOW + timedelta(hours=1))
        self.assertIsNone(self.logged[-1]["kwh"])
        self.assertEqual(msgs, ["🍽️ Dishwasher finished (20:10–21:10)."])

    def test_alarm_forwarded_once(self):
        key = "Dishcare.Dishwasher.Event.SaltNearlyEmpty"
        ev = [item(key, "BSH.Common.EnumType.EventPresentState.Present")]
        self.assertEqual(self.t.event("EVENT", DISH, ev, NOW), ["🧂 Dishwasher salt is nearly empty."])
        self.assertEqual(self.t.event("EVENT", DISH, ev, NOW), [])
        self.assertEqual(self.t.event("EVENT", DISH, [item(key, "BSH.Common.EnumType.EventPresentState.Off")], NOW), [])

    def test_parse_sse_items(self):
        self.assertEqual(hc.parse_items('{"items":[{"key":"a","value":1}]}'), [{"key": "a", "value": 1}])
        self.assertEqual(hc.parse_items(""), [])


class AdviceTest(unittest.TestCase):
    def test_evening_waits_for_night_rate(self):
        text = hc.advice_text("Dishwasher", NOW, fixed(NOW), lambda p: p, 3, 0.9)
        self.assertIn("Best start: 01:00", text)
        self.assertIn("start in 5 h", text)
        self.assertIn("done around 04:00", text)
        self.assertIn("€0.06", text)

    def test_night_says_now_is_fine(self):
        night = NOW.replace(hour=1, minute=5) + timedelta(days=1)
        text = hc.advice_text("Dishwasher", night, fixed(NOW), lambda p: p, 3, 0.9)
        self.assertIn("Starting now is fine", text)

    def test_solar_plan_slot_wins(self):
        morning = NOW.replace(hour=8, minute=0) + timedelta(days=1)
        plan = [(morning.replace(hour=12), 0.02)]
        text = hc.advice_text("Dishwasher", morning, fixed(NOW), lambda p: p, 3, 0.9, plan=plan)
        self.assertIn("Best start: 12:00 (with your solar", text)

    def test_no_prices_no_advice(self):
        self.assertIsNone(hc.advice_text("Dishwasher", NOW, {}, lambda p: p, 3, 0.9))

    def test_plan_starts(self):
        store = {"plans": {"2026-12-03": {"apps": {"Dishwasher": {"start": "01:00", "cost": 0.18}}}}}
        self.assertEqual(hc.plan_starts(store, NOW), [(datetime(2026, 12, 3, 1, 0, tzinfo=z.TZ), 0.18)])


class LogAndWeeklyTest(unittest.TestCase):
    def test_log_roundtrip_and_typical(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "a.csv")
            for k, kwh in enumerate([0.8, 1.0, None, 0.9]):
                hc.log_run({"start": NOW + timedelta(days=k), "end": NOW + timedelta(days=k, hours=3),
                            "name": "Dishwasher", "type": "Dishwasher", "program": "Eco50",
                            "kwh": kwh, "cost": None if kwh is None else kwh * 0.2}, path)
            runs = hc.read_runs(path)
        self.assertEqual(len(runs), 4)
        self.assertEqual(hc.typical_kwh(runs, "Dishwasher", 1.5), 0.9)
        self.assertEqual(hc.typical_kwh(runs[:2], "Dishwasher", 1.5), 1.5)

    def test_weekly_has_appliances_and_biggest_users(self):
        first = date(2026, 11, 30)
        start = datetime(2026, 11, 30, tzinfo=z.TZ)
        prices = {start + timedelta(hours=h - 168): 0.25 for h in range(14 * 24)}
        usage = {start + timedelta(hours=h): (0.15 if (start + timedelta(hours=h)).hour < 6 else 0.6, 0.0)
                 for h in range(7 * 24)}
        runs = [{"start": start + timedelta(days=k, hours=2), "end": start + timedelta(days=k, hours=5),
                 "name": "Dishwasher", "type": "Dishwasher", "program": "Eco50", "kwh": 1.0, "cost": 0.2}
                for k in range(4)]
        t = z.Tariff(markup=0.0, energy_tax=0.0, vat=0.0, net_metering=True)
        msg = weekly.build_weekly(first, usage, prices, t, [], runs=runs)
        self.assertIn("🍽️ Dishwasher: 4 runs, ~4.0 kWh ≈ €0.80", msg)
        self.assertIn("🏆 Biggest users: 🔌 always-on (~150 W) 25 kWh · 🍽️ dishwasher 4 kWh", msg)
        self.assertNotIn("💡 Always-on use", msg)   # the tip comes only in the first week of a month

    def test_always_on(self):
        start = datetime(2026, 11, 30, tzinfo=z.TZ)
        usage = {start + timedelta(hours=h): (0.12 if h % 24 == 3 else 0.5, 0.0) for h in range(48)}
        self.assertAlmostEqual(weekly.always_on_w(usage, start, start + timedelta(days=2)), 120)


if __name__ == "__main__":
    unittest.main()
