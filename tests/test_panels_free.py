"""Panel fault check (panels.py) and free-power alerts (freepower.py)."""

import os
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import freepower  # noqa: E402
import panels  # noqa: E402
import zontijd as z  # noqa: E402

DYN = z.Tariff(markup=0.0124, energy_tax=0.0916, vat=0.21, net_metering=False, dynamic=True)
DYN_SAL = z.Tariff(markup=0.0124, energy_tax=0.0916, vat=0.21, net_metering=True, dynamic=True)
FIX = z.Tariff(markup=0.0124, energy_tax=0.0916, vat=0.21, net_metering=False, dynamic=False)
DAY = date(2027, 6, 7)
SERIALS = [f"48201234{i:04d}" for i in range(1, 12)]


def day_prices(cheap: dict[int, float]) -> dict:
    return {datetime(DAY.year, DAY.month, DAY.day, h, tzinfo=z.TZ): cheap.get(h, 0.08) for h in range(24)}


class Readers(unittest.TestCase):
    def test_enphase_stale_panel_counts_as_silent(self):
        rows = [{"serialNumber": "1", "lastReportDate": 10_000, "lastReportWatts": 250},
                {"serialNumber": "2", "lastReportDate": 9_800, "lastReportWatts": 240},
                {"serialNumber": "3", "lastReportDate": 1_000, "lastReportWatts": 200}]
        self.assertEqual(panels.parse_enphase(rows), {"1": 250.0, "2": 240.0, "3": None})

    def test_opendtu_per_input(self):
        invs = [{"serial": "1161", "name": "Roof", "reachable": True,
                 "DC": {"0": {"Power": {"v": 210.5}, "name": {"u": "Panel A"}}, "1": {"Power": {"v": 198}}}},
                {"serial": "1162", "name": "Shed", "reachable": False, "DC": {"0": {"Power": {"v": 5}}}}]
        self.assertEqual(panels.parse_opendtu(invs), {"Panel A": 210.5, "Roof input 2": 198.0, "Shed input 1": None})

    def test_ahoy_per_input(self):
        d = {"name": "HM-800", "fld_names": ["U_DC", "I_DC", "P_DC"], "ch": [[230, 1, 400], [32, 6, 201], [31, 6, 190]],
             "ch_name": ["AC", "East", ""]}
        self.assertEqual(panels.parse_ahoy(d), {"East": 201.0, "HM-800 input 2": 190.0})

    def test_homeassistant_kw_and_unavailable(self):
        answers = {"sensor.p1": {"state": "0.25", "attributes": {"unit_of_measurement": "kW"}},
                   "sensor.p2": {"state": "unavailable", "attributes": {}}}
        with mock.patch.object(panels, "http_json", side_effect=lambda url, h=None: answers[url.rsplit("/", 1)[1]]):
            self.assertEqual(panels.read_homeassistant("http://ha:8123", "t", "sensor.p1, sensor.p2"),
                             {"sensor.p1": 250.0, "sensor.p2": None})

    def test_labels(self):
        with mock.patch.dict(os.environ, {"PANEL_NAMES": f"{SERIALS[2]}=Chimney"}):
            name = panels.labels(SERIALS)
        self.assertEqual(name[SERIALS[0]], "Panel 1 (serial …0001)")
        self.assertEqual(name[SERIALS[2]], "Chimney")


def simulate(days: int, watts, start: date = date(2027, 5, 1)) -> tuple[dict, list[str]]:
    """watts(day_index, panel_index, cloud) -> W. 12 readings a day, cloudiness varies by day."""
    st: dict = {}
    msgs: list[str] = []
    for d in range(days):
        day = start + timedelta(days=d)
        cloud = 0.3 + 0.7 * ((d * 37) % 10) / 10
        for _ in range(12):
            panels.add_sample(st, day, {sn: watts(d, i, cloud) for i, sn in enumerate(SERIALS)})
        panels.close_day(st)
        msgs += panels.find_faults(st, day)
    return st, msgs


class Faults(unittest.TestCase):
    def test_fixed_shade_and_weather_raise_nothing(self):
        _, msgs = simulate(40, lambda d, i, c: 300 * c * (0.8 if i == 6 else 1.0))
        self.assertEqual(msgs, [])

    def test_panel_7_drops_25_percent(self):
        _, msgs = simulate(25, lambda d, i, c: 300 * c * (0.75 if i == 6 and d >= 20 else 1.0))
        self.assertEqual(len(msgs), 1)
        self.assertIn("Panel 7 (serial …0007) has produced 25% less than normal for 3 days", msgs[0])

    def test_one_bad_day_is_not_enough(self):
        _, msgs = simulate(25, lambda d, i, c: 300 * c * (0.6 if i == 6 and d == 23 else 1.0))
        self.assertEqual(msgs, [])

    def test_dead_panel_alerts_once_a_week(self):
        _, msgs = simulate(10, lambda d, i, c: 0 if i == 2 and d >= 4 else 300 * c)
        self.assertEqual(len(msgs), 1)
        self.assertIn("Panel 3", msgs[0])
        self.assertIn("produced nothing today", msgs[0])

    def test_dark_readings_ignored(self):
        st: dict = {}
        self.assertFalse(panels.add_sample(st, DAY, {sn: 10 for sn in SERIALS}))
        self.assertIsNone(panels.close_day(st))

    def test_watcher_samples_and_checks_in_the_evening(self):
        with tempfile.TemporaryDirectory() as tmp:
            w = panels.Watcher(lambda: {sn: 200 for sn in SERIALS}, os.path.join(tmp, "p.json"))
            t0 = datetime(2027, 6, 7, 9, tzinfo=z.TZ)
            for k in range(40):     # every 15 minutes, 09:00-19:00
                self.assertEqual(w.tick(t0 + timedelta(minutes=15 * k), k * 900.0), [])
            w.tick(datetime(2027, 6, 7, 22, 5, tzinfo=z.TZ), 1e6)
            st = panels.load_state(os.path.join(tmp, "p.json"))
            self.assertEqual(st["days"][-1]["ratio"][SERIALS[0]], 1.0)
            self.assertEqual(st["checked"], "2027-06-07")


class FreePower(unittest.TestCase):
    def test_free_and_negative_windows(self):
        prices = day_prices({12: -0.03, 13: -0.15, 14: -0.20, 15: -0.02})
        ws = freepower.windows(prices, DYN, DAY)
        self.assertEqual([(w["kind"], w["start"].hour, w["end"].hour) for w in ws],
                         [("negative", 12, 13), ("free", 13, 15), ("negative", 15, 16)])
        self.assertTrue(all(w["export_costs"] for w in ws))

    def test_fixed_contract_has_no_windows(self):
        self.assertEqual(freepower.windows(day_prices({13: -0.3}), FIX, DAY), [])

    def test_plan_lines(self):
        lines = freepower.plan_lines(day_prices({13: -0.25, 14: -0.25}), DYN, DAY)
        self.assertEqual(len(lines), 1)
        self.assertIn("🆓 You get paid to use power 13:00–15:00", lines[0])
        self.assertIn("Sending solar back then costs you money", lines[0])
        sal = freepower.plan_lines(day_prices({13: -0.02}), DYN_SAL, DAY)
        self.assertIn("Negative market prices 13:00–14:00", sal[0])
        self.assertNotIn("costs you money", sal[0])

    def test_build_message_uses_plan_lines_and_preview(self):
        with mock.patch.dict(os.environ, {"DYNAMIC_FROM": "2027-02-01"}):
            msg = z.build_message(DAY, [], day_prices({13: -0.3}), {}, DYN)
            self.assertIn("13:00–14:00", msg)
            winter = date(2027, 1, 10)
            fixed = {datetime(2027, 1, 10, h, tzinfo=z.TZ): 0.07 for h in range(24)}
            market = {h: (-0.05 if h.hour == 14 else 0.09) for h in fixed}
            msg = z.build_message(winter, [], fixed, {}, FIX, market=market)
            self.assertIn("💡 Market price below zero 14:00–15:00", msg)
            self.assertIn("from 01 Feb power would cost €0.07/kWh", msg)

    def test_live_alert_once_shortly_before(self):
        prices = day_prices({13: -0.3, 14: -0.3})
        alert, state = freepower.LiveAlert(15), {}
        at = lambda h, m: datetime(DAY.year, DAY.month, DAY.day, h, m, tzinfo=z.TZ)  # noqa: E731
        self.assertIsNone(alert.check(at(12, 30), prices, DYN, state))
        msg = alert.check(at(12, 50), prices, DYN, state)
        self.assertIn("from 13:00 to 15:00, use it now", msg)
        self.assertIsNone(alert.check(at(13, 30), prices, DYN, state))
        self.assertIsNone(alert.check(at(12, 50), prices, FIX, {}))
        with mock.patch.dict(os.environ, {"FREE_ALERTS": "off"}):
            self.assertIsNone(alert.check(at(12, 50), prices, DYN, {}))

    def test_live_alert_negative_only_when_export_costs(self):
        prices = day_prices({13: -0.02})
        at = datetime(DAY.year, DAY.month, DAY.day, 13, 5, tzinfo=z.TZ)
        self.assertIsNone(freepower.LiveAlert(15).check(at, prices, DYN_SAL, {}))
        msg = freepower.LiveAlert(15).check(at, prices, DYN, {})
        self.assertIn("Sending solar back costs you money until 14:00", msg)


if __name__ == "__main__":
    unittest.main()
