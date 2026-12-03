"""Gas (P1), Remeha boiler and Magnum floor heating: parsing, alerts, weekly lines, dashboard."""

import os
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dashboard  # noqa: E402
import heating  # noqa: E402
import weekly  # noqa: E402
import zontijd as z  # noqa: E402

TARIFF = z.Tariff(markup=0.0, energy_tax=0.0, vat=0.0, net_metering=True)
MON = date(2026, 11, 30)

DASH = {"appliances": [{
    "applianceId": "abc", "applianceOnline": True, "errorStatus": "Running", "operatingMode": "Standby",
    "waterPressure": 1.6, "waterPressureOK": True, "gasCalorificValue": 9.77,
    "outdoorTemperatureInformation": {"applianceOutdoorTemperature": None, "cloudOutdoorTemperature": 8.0},
    "climateZones": [{"name": "0", "roomTemperature": 20.5, "setPoint": 18.5, "zoneMode": "Scheduling"}],
    "hotWaterZones": [{"dhwStatus": "Idle", "dhwTemperature": None}],
}]}


def at(d: date, h: int, m: int = 0) -> datetime:
    return datetime(d.year, d.month, d.day, h, m, tzinfo=z.TZ)


def prices(first: date, days: int) -> dict:
    return {at(first, 0) + timedelta(hours=k): (0.20 if 1 <= (at(first, 0) + timedelta(hours=k)).hour < 6 else 0.27)
            for k in range(24 * days)}


class GasTest(unittest.TestCase):
    def test_log_and_hourly(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "gas.csv")
            heating.log_gas(at(MON, 10), 1000.0, path)
            heating.log_gas(at(MON, 11), 1000.5, path)
            heating.log_gas(at(MON, 14), 1002.0, path)      # 3-hour gap is spread out
            hourly = heating.hourly_gas(heating.read_gas(path))
        self.assertAlmostEqual(hourly[at(MON, 10)], 0.5)
        self.assertAlmostEqual(hourly[at(MON, 11)], 0.5)
        self.assertAlmostEqual(hourly[at(MON, 13)], 0.5)
        m3, days = heating.gas_between(hourly, *weekly.bounds(MON, 1))
        self.assertAlmostEqual(m3, 2.0)
        self.assertEqual(days, 1)


class BoilerTest(unittest.TestCase):
    def test_summary(self):
        b = heating.boiler_summary(DASH)
        self.assertEqual(b["id"], "abc")
        self.assertEqual(b["room"], 20.5)
        self.assertEqual(b["setpoint"], 18.5)
        self.assertEqual(b["outdoor"], 8.0)        # falls back to the cloud temperature
        self.assertEqual(b["pressure"], 1.6)
        self.assertIsNone(heating.fault_text(b["fault"]))
        self.assertEqual(heating.boiler_summary({}), {})

    def test_fault_text(self):
        self.assertEqual(heating.fault_text("H.02.00"), "H.02.00")
        self.assertIsNone(heating.fault_text(""))

    def test_boiler_days_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "b.csv")
            heating.save_boiler_days([{"day": MON, "heating": 20.0, "hot_water": 5.0}], path)
            heating.save_boiler_days([{"day": MON, "heating": 21.0, "hot_water": 5.0},
                                      {"day": MON + timedelta(days=1), "heating": 10.0, "hot_water": 2.0}], path)
            rows = heating.read_boiler(path)
        self.assertEqual(len(rows), 2)
        self.assertEqual(heating.boiler_split(rows, MON, MON + timedelta(days=6)), (31.0, 7.0))


class FloorTest(unittest.TestCase):
    def test_values(self):
        s = dict(heating.FLOOR_DEFAULTS)
        v = heating.floor_values({"24": 206, "16": 180, "2": "auto", "3": "heating"}, s)
        self.assertEqual(v, {"floor": 20.6, "floor_set": 18.0, "floor_mode": "auto", "floor_heating": True})
        self.assertFalse(heating.floor_values({"3": "warming"}, s)["floor_heating"])
        self.assertIsNone(heating.floor_values({}, s)["floor_heating"])
        self.assertEqual(heating.tenths(20.6), 20.6)

    def test_load_floor(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "f")
            with open(path, "w") as fh:
                fh.write("id=bf123\nip=192.168.1.40\nkey=abc\nversion=3.3\nwatts=\n")
            s = heating.load_floor(path)
        self.assertEqual(s["ip"], "192.168.1.40")
        self.assertEqual(s["dp_temp"], "24")
        self.assertIsNone(heating.load_floor(os.path.join(tmp, "missing")))


class WatcherTest(unittest.TestCase):
    def make(self, boiler, floor=None):
        self.sent = []
        return heating.HeatWatcher(boiler, floor, self.sent.append, log=lambda m: None)

    def test_low_pressure_alert_once(self):
        b = heating.boiler_summary(DASH)
        b["pressure"] = 0.7
        w = self.make(lambda: b)
        row = w.tick(at(MON, 9), 0)
        w.tick(at(MON, 9, 5), 300)
        self.assertEqual(len(self.sent), 1)
        self.assertIn("0.7 bar", self.sent[0])
        self.assertEqual(row["room"], 20.5)
        w.tick(at(MON, 22), 13 * 3600)              # reminds again after 12 h
        self.assertEqual(len(self.sent), 2)

    def test_fault_and_offline(self):
        state = {"b": dict(heating.boiler_summary(DASH), fault="H.01.05")}
        w = self.make(lambda: state["b"])
        w.tick(at(MON, 9), 0)
        self.assertIn("H.01.05", self.sent[-1])
        state["b"] = {"online": False}
        w.tick(at(MON, 9, 30), 1800)
        self.assertEqual(len(self.sent), 1)
        w.tick(at(MON, 10, 5), 3700)
        self.assertIn("offline", self.sent[-1])
        state["b"] = heating.boiler_summary(DASH)
        w.tick(at(MON, 10, 10), 4000)
        self.assertIn("online again", self.sent[-1])

    def test_read_errors_dont_raise(self):
        def boom():
            raise OSError("no network")
        w = self.make(boom, boom)
        self.assertEqual(list(w.tick(at(MON, 9), 0)), ["time"])

    def test_floor_row(self):
        w = self.make(None, lambda: {"floor": 20.6, "floor_heating": True})
        row = w.tick(at(MON, 9), 0)
        self.assertTrue(row["floor_heating"])


class ReportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "heat.csv")
        # Two weeks of 5-minute samples: floor heating on 07-09 every day, colder in the second week.
        for d in range(14):
            day = MON - timedelta(days=7) + timedelta(days=d)
            for k in range(0, 24 * 60, 5):
                t = at(day, k // 60, k % 60)
                heating.log_heat({"time": t.isoformat(timespec="minutes"), "room": 20.0,
                                  "outdoor": 10.0 if d < 7 else 6.0, "pressure": 1.5,
                                  "floor": 21.0, "floor_heating": 7 <= t.hour < 9}, self.path)
        self.rows = heating.read_heat(self.path)
        # Gas: 2 m³/day in the first week, 3 m³/day in the second.
        self.gas = {at(MON - timedelta(days=7), 0) + timedelta(hours=k): (2 if k < 168 else 3) / 24
                    for k in range(24 * 14)}

    def tearDown(self):
        self.tmp.cleanup()

    def test_degree_days_and_floor(self):
        start, end = weekly.bounds(MON, 7)
        self.assertAlmostEqual(heating.heating_degree_days(self.rows, start, end), 7 * 12.0)
        fl = heating.floor_stats(self.rows, start, end, 1500, prices(MON, 7), TARIFF,
                                 weekly.price_bands(prices(MON, 7)))
        self.assertAlmostEqual(fl["hours"], 14.0)
        self.assertAlmostEqual(fl["kwh"], 21.0)
        self.assertAlmostEqual(fl["cost"], 21.0 * 0.27)
        self.assertIsNone(heating.floor_stats(self.rows, start, end, 0, {}, TARIFF))

    def test_week_lines(self):
        start, end = weekly.bounds(MON, 7)
        p = prices(MON - timedelta(days=7), 14)
        boiler = [{"day": MON + timedelta(days=d), "heating": 24.0, "hot_water": 6.0} for d in range(7)]
        lines, users = heating.week_lines(MON, start, end, self.gas, self.rows, boiler, p, TARIFF,
                                          weekly.price_bands(p), price_m3=1.5, floor_w=1500)
        text = "\n".join(lines)
        self.assertIn("🔥 Gas: 21 m³ ≈ €31.50 (↑ 50% vs last week", text)
        self.assertIn("after the weather", text)      # 50% more gas for 50% more degree days
        self.assertIn("80% heating, 20% hot water", text)
        self.assertIn("Average outside 6.0 °C", text)
        self.assertIn("🦶 Floor heating: 14 h on", text)
        self.assertEqual(users[0][0], "🦶 floor heating")

    def test_boiler_only_gas(self):
        start, end = weekly.bounds(MON, 7)
        boiler = [{"day": MON, "heating": 97.7, "hot_water": 0.0}]
        lines, _ = heating.week_lines(MON, start, end, {}, [], boiler, {}, TARIFF, price_m3=1.0)
        self.assertTrue(lines[0].startswith("🔥 Gas: 10 m³ ≈ €10.00"))

    def test_weekly_and_dashboard_include_heating(self):
        p = prices(MON - timedelta(days=7), 14)
        heat = {"gas": self.gas, "rows": self.rows, "boiler": [], "price_m3": 1.5, "floor_w": 1500}
        msg = weekly.build_weekly(MON, {}, p, TARIFF, [], heat=heat)
        self.assertIn("🔥 Gas: 21 m³", msg)
        self.assertIn("Floor heating", msg)
        today = MON + timedelta(days=7)
        data = dashboard.collect(today, {}, prices(today - timedelta(days=60), 61), TARIFF, [],
                                 {"plans": {}, "answers": {}}, heat=heat)
        page = dashboard.render(data, at(today, 10))
        self.assertIn("Gas and heating", page)
        self.assertIn("Gas per week", page)
        empty = dashboard.render(dashboard.collect(today, {}, {}, TARIFF, [], {"plans": {}, "answers": {}}),
                                 at(today, 10))
        self.assertNotIn("Gas and heating", empty)


if __name__ == "__main__":
    unittest.main()
