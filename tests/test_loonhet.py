"""Loont het? upgrade check: subsidy rules, gas scaling, report."""

import contextlib
import os
import sys
import unittest
from datetime import date, datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import loonhet  # noqa: E402
import zontijd as z  # noqa: E402


def env(**kw):
    """Settings for both versions: the phone reads os.environ, the template z.SETTINGS."""
    stack = contextlib.ExitStack()
    stack.enter_context(mock.patch.dict(os.environ, kw))
    if hasattr(z, "SETTINGS"):
        stack.enter_context(mock.patch.dict(z.SETTINGS, kw))
    return stack


def inputs(**kw):
    base = dict(gas_m3=1200, gas_src="bill", gas_days=0, gas_price=1.26, gas_fixed=360, elec_price=0.26,
                house_m2=90, insulated=set())
    base.update(kw)
    return loonhet.Inputs(**base)


class Subsidy(unittest.TestCase):
    def test_heat_pump_2026_and_2027(self):
        self.assertEqual(loonhet.heat_pump_subsidy(4, 2026), 1025 + 4 * 225)
        # RVO's own 2027 example: smart A+++ 4 kW air-water = 1,955
        self.assertEqual(loonhet.heat_pump_subsidy(4, 2027, label=True, smart=True), 1955)

    def test_later_years_use_newest_table(self):
        self.assertEqual(loonhet.rates(2031)["hp_per_kw"], loonhet.SUBSIDIES[max(loonhet.SUBSIDIES)]["hp_per_kw"])

    def test_override(self):
        with env(ISDE_HP_PER_KW="100"):
            self.assertEqual(loonhet.heat_pump_subsidy(4, 2027), 1025 + 400)

    def test_insulation_doubling_and_minimum(self):
        self.assertAlmostEqual(loonhet.insulation_subsidy("wall", 60, 2027, False), 360)
        self.assertAlmostEqual(loonhet.insulation_subsidy("wall", 60, 2027, True), 720)
        self.assertEqual(loonhet.insulation_subsidy("roof", 15, 2026, True), 0)


class Gas(unittest.TestCase):
    def test_year_from_two_weeks_of_december(self):
        start = datetime(2026, 12, 1, tzinfo=z.TZ)
        hourly = {start + timedelta(hours=h): 6.0 / 24 for h in range(14 * 24)}   # 6 m³ a day
        m3, days = loonhet.year_from_log(hourly)
        self.assertEqual(days, 14)
        self.assertTrue(1200 < m3 < 1500, m3)

    def test_too_little_data(self):
        start = datetime(2026, 12, 1, tzinfo=z.TZ)
        self.assertIsNone(loonhet.year_from_log({start + timedelta(hours=h): 0.2 for h in range(3 * 24)}))


class Report(unittest.TestCase):
    def test_deadline_only_in_2026(self):
        c = loonhet.check(date(2026, 12, 3), inputs(), with_battery=False)
        self.assertEqual(c["deadline"]["diff"], 4 * 105)
        self.assertNotIn("deadline", loonhet.check(date(2027, 2, 1), inputs(), with_battery=False))

    def test_skips_what_is_insulated(self):
        c = loonhet.check(date(2027, 2, 1), inputs(insulated={"roof", "wall", "floor"}), with_battery=False)
        self.assertEqual([r["key"] for r in c["insulation"]], ["glass"])
        self.assertEqual(c["insulation"][0]["subsidy"], loonhet.insulation_subsidy("glass", 90 * 0.18, 2027, False))

    def test_more_gas_pays_back_faster(self):
        lo = loonhet.check(date(2027, 2, 1), inputs(gas_m3=800), with_battery=False)["heating"][0]
        hi = loonhet.check(date(2027, 2, 1), inputs(gas_m3=2000), with_battery=False)["heating"][0]
        self.assertLess(hi["payback"], lo["payback"])

    def test_report_both_languages(self):
        for lang, word in (("en", "Hybrid heat pump"), ("nl", "Hybride warmtepomp")):
            with env(LANGUAGE=lang):
                c = loonhet.check(date(2026, 12, 3), inputs(), with_battery=False)
                text = loonhet.build_report(c)
                self.assertIn(word, text)
                self.assertIn("31", text)
        self.assertIn("YEAR_GAS_M3", loonhet.build_report(None))

    def test_due_once_a_quarter(self):
        self.assertEqual(loonhet.check_due(date(2026, 12, 3), 10, {}), "2026-Q4")
        self.assertIsNone(loonhet.check_due(date(2026, 12, 3), 9, {}))
        self.assertIsNone(loonhet.check_due(date(2026, 12, 20), 12, {"loonhet_sent": "2026-Q4"}))
        self.assertEqual(loonhet.check_due(date(2027, 1, 1), 10, {"loonhet_sent": "2026-Q4"}), "2027-Q1")


if __name__ == "__main__":
    unittest.main()
