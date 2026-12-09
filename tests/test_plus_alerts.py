"""Plus alerts on the phone (plus.py), the page watcher (watch.py) and open P1 readers (p1.py)."""

import io
import json
import os
import sys
import unittest
from datetime import date, datetime
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import p1  # noqa: E402
import plus  # noqa: E402
import watch  # noqa: E402


def snap(hp=14.0, hp_sub=1505, bat=("Marstek Venus E 3.0", 1150, 12.0), gain=40, best="vandebron_d",
         tax=0.1065, fee=0.02133):
    return {"date": "2026-12-09", "gas_m3": 700, "import_kwh": 3000, "export_kwh": 2500,
            "upgrades": {"hybrid": {"name": "Hybrid heat pump (4 kW)", "payback": hp, "subsidy": hp_sub,
                                    "net": 3000, "cost": 4500, "saving": 214, "pays_off": hp is not None and hp <= 15}},
            "battery": {"name": bat[0], "cost": bat[1], "payback": bat[2], "saving": 95, "net": bat[1],
                        "subsidy": 0, "pays_off": bat[2] is not None and bat[2] <= 10},
            "switch": {"best": "Vandebron dynamic" if best == "vandebron_d" else "Frank Energie dynamic",
                       "best_key": best, "gain": gain, "current": 1900},
            "rules": {"elec_tax": tax, "gas_tax": 0.745, "purchase_fee": 0.015, "feed_in_fee": fee}}


class Changes(unittest.TestCase):
    def test_nothing_moved(self):
        msgs, _ = plus.changes(snap(), snap())
        self.assertEqual(msgs, [])

    def test_new_subsidy_reruns_payback(self):
        msgs, base = plus.changes(snap(), snap(hp=9.1, hp_sub=2105))
        self.assertEqual(len(msgs), 1)
        title, text = msgs[0]
        self.assertIn("subsidy", title)
        self.assertIn("9.1 years (was 14.0)", text)
        self.assertIn("subsidy €1,505 → €2,105", text)
        self.assertEqual(base["upgrades"]["hybrid"]["payback"], 9.1)

    def test_small_drift_is_quiet_but_adds_up(self):
        b = snap()
        msgs, b = plus.changes(b, snap(hp=13.5))
        self.assertEqual(msgs, [])
        msgs, b = plus.changes(b, snap(hp=12.9))      # 1.1 years better than when last heard
        self.assertEqual(len(msgs), 1)

    def test_worse_resets_baseline(self):
        _, b = plus.changes(snap(), snap(hp=16.0))
        self.assertEqual(b["upgrades"]["hybrid"]["payback"], 16.0)

    def test_battery_price_drop(self):
        msgs, _ = plus.changes(snap(), snap(bat=("Marstek Venus E 3.0", 899, 9.4)))
        self.assertEqual(len(msgs), 1)
        self.assertIn("price dropped €251", msgs[0][1])
        self.assertIn("9.4", msgs[0][1])

    def test_cheaper_contract(self):
        msgs, _ = plus.changes(snap(), snap(gain=160, best="frank_d"))
        self.assertEqual(len(msgs), 1)
        self.assertIn("Frank Energie dynamic would now save you about €160", msgs[0][1])
        msgs, _ = plus.changes(snap(), snap(gain=60, best="frank_d"))     # under €75: not worth it
        self.assertEqual(msgs, [])

    def test_rule_change_with_cost(self):
        msgs, _ = plus.changes(snap(), snap(tax=0.1108, fee=0.03))
        self.assertEqual(len(msgs), 1)
        text = msgs[0][1]
        self.assertIn("Energy tax on power: €0.1065 → €0.1108 per kWh", text)
        self.assertIn("+€13 a year", text)
        self.assertIn("feed-in fee", text)


class Run(unittest.TestCase):
    def test_first_day_welcome_then_quiet(self):
        sent = []
        state = {}
        n = plus.run(state, lambda t, x: sent.append((t, x)), date(2026, 12, 9), snap())
        self.assertEqual(n, 1 + len(plus.RULE_NEWS))
        self.assertIn("Plus alerts are on", sent[0][1])
        self.assertIn("Hybrid heat pump", sent[0][1])
        sent.clear()
        self.assertEqual(plus.run(state, lambda t, x: sent.append((t, x)), date(2026, 12, 10), snap()), 0)

    def test_due_once_a_day_after_ten(self):
        st = {"plus_day": "2026-12-09"}
        self.assertFalse(plus.due(datetime(2026, 12, 9, 11), st))
        self.assertFalse(plus.due(datetime(2026, 12, 10, 9), st))
        self.assertTrue(plus.due(datetime(2026, 12, 10, 10), st))
        with mock.patch.dict(os.environ, {"PLUS_ALERTS": "off"}):
            self.assertFalse(plus.due(datetime(2026, 12, 10, 10), st))

    def test_update_window(self):
        self.assertTrue(plus.update_due(datetime(2026, 12, 10, 4, 5), {}))
        self.assertFalse(plus.update_due(datetime(2026, 12, 10, 5), {}))
        with mock.patch.dict(os.environ, {"AUTO_UPDATE": "off"}):
            self.assertFalse(plus.update_due(datetime(2026, 12, 10, 4), {}))


PAGE1 = """<html><head><script>var x='€ 999';</script></head><body><nav>€1 menu</nav>
<h1>Warmtepomp</h1><p>U krijgt € 1.025 basisbedrag. Daarnaast € 120 per kW.</p>
<li>Laatst gewijzigd 1 december 2026</li><p>Geen bedrag hier.</p></body></html>"""
PAGE2 = PAGE1.replace("€ 120 per kW", "€ 175 per kW")


class Watch(unittest.TestCase):
    def test_facts_keep_money_sentences(self):
        f = watch.facts(PAGE1)
        self.assertEqual(f, ["U krijgt € 1.025 basisbedrag.", "Daarnaast € 120 per kW."])

    def test_first_run_quiet_then_change(self):
        pages = {"cur": PAGE1}
        sent, issues = [], []
        with mock.patch.object(watch, "SOURCES", [("isde_hp", "ISDE heat pump", "https://x", "loonhet.py")]):
            state = {}
            self.assertEqual(watch.run(state, lambda u: pages["cur"], lambda t, x: sent.append(x),
                                       lambda t, b: issues.append(t)), 0)
            self.assertEqual(watch.run(state, lambda u: pages["cur"], lambda t, x: sent.append(x),
                                       lambda t, b: issues.append(t)), 0)
            pages["cur"] = PAGE2
            self.assertEqual(watch.run(state, lambda u: pages["cur"], lambda t, x: sent.append(x),
                                       lambda t, b: issues.append(t)), 1)
        self.assertIn("€ 175 per kW", sent[0])
        self.assertIn("Gone: Daarnaast € 120 per kW.", sent[0])
        self.assertEqual(issues, ["Update the tables: ISDE heat pump"])

    def test_gemeente_from_variable(self):
        with mock.patch.dict(os.environ, {"GEMEENTE_URLS": "https://a.example, https://b.example"}):
            keys = [s[0] for s in watch.sources()]
        self.assertIn("gemeente2", keys)

    def test_unreachable_page_warns_once(self):
        sent = []

        def boom(url):
            raise OSError("down")
        with mock.patch.object(watch, "SOURCES", [("k", "Page", "https://x", "t")]):
            state = {}
            for _ in range(watch.FAIL_DAYS + 2):
                watch.run(state, boom, lambda t, x: sent.append(x), lambda t, b: None)
        self.assertEqual(len(sent), 1)


TELEGRAM = """/ISk5\\2MT382-1000

1-3:0.2.8(50)
0-0:1.0.0(261209120000W)
1-0:1.8.1(001234.567*kWh)
1-0:1.8.2(002000.433*kWh)
1-0:2.8.1(000500.000*kWh)
1-0:2.8.2(001000.500*kWh)
1-0:1.7.0(00.250*kW)
1-0:2.7.0(01.750*kW)
0-1:24.2.1(261209115500W)(01234.567*m3)
!ABCD
"""


class P1Readers(unittest.TestCase):
    def test_dsmr_telegram(self):
        m = p1.parse_telegram(TELEGRAM)
        self.assertEqual(m["active_power_w"], -1500.0)
        self.assertAlmostEqual(m["total_power_import_kwh"], 3235.0)
        self.assertAlmostEqual(m["total_power_export_kwh"], 1500.5)
        self.assertAlmostEqual(m["total_gas_m3"], 1234.567)

    def test_esphome(self):
        vals = {"power_consumed": 0.42, "power_produced": 0.0, "energy_consumed_tariff_1": 100.0,
                "energy_consumed_tariff_2": 200.0, "energy_produced_tariff_1": 10.0,
                "energy_produced_tariff_2": 20.0, "gas_consumed": 55.5}

        def fake(req, timeout=10):
            sid = req.full_url.rsplit("/", 1)[1]
            return io.BytesIO(json.dumps({"id": "sensor-" + sid, "value": vals[sid]}).encode())
        with mock.patch.object(p1.urllib.request, "urlopen", fake):
            m = p1.read("192.168.1.50", "esphome")
        self.assertEqual(m, {"active_power_w": 420.0, "total_power_import_kwh": 300.0,
                             "total_power_export_kwh": 30.0, "total_gas_m3": 55.5})


if __name__ == "__main__":
    unittest.main()
