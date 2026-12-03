"""Hourly health check decisions."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import health  # noqa: E402

NOW = 1_800_000_000
MIN = 60


def m(age_min, text):
    return {"time": NOW - age_min * MIN, "message": text}


def titles(msgs, hour=10):
    return [t for t, _, _ in health.decide(sorted(msgs, key=lambda x: x["time"]), NOW, hour)]


class HealthTest(unittest.TestCase):
    def test_phone_fine(self):
        self.assertEqual(titles([m(100, "hb ok"), m(20, "hb ok")]), [])

    def test_phone_quiet_alerts_once(self):
        self.assertEqual(titles([m(90, "hb ok")]), ["ZonTijd: phone offline"])
        self.assertEqual(titles([m(150, "hb ok"), m(60, "alert phone-down")]), [])

    def test_never_heard_from_phone(self):
        self.assertEqual(titles([]), ["ZonTijd: phone offline"])
        self.assertEqual(titles([m(30, "alert phone-down")]), [])

    def test_phone_back(self):
        msgs = [m(200, "hb ok"), m(100, "alert phone-down"), m(10, "hb ok")]
        self.assertEqual(titles(msgs), ["ZonTijd: phone back"])
        self.assertEqual(titles(msgs + [m(5, "alert phone-up")]), [])

    def test_goes_down_again_after_coming_back(self):
        msgs = [m(400, "alert phone-down"), m(300, "hb ok"), m(290, "alert phone-up"), m(200, "hb ok")]
        self.assertEqual(titles(msgs), ["ZonTijd: phone offline"])

    def test_missing_daily_plan(self):
        ok = [m(10, "hb ok")]
        self.assertEqual(titles(ok, hour=17), ["ZonTijd: no plan today"])
        self.assertEqual(titles(ok + [m(90, 'plan {"day": "x"}')], hour=17), [])
        self.assertEqual(titles(ok + [m(90, "daily-failed")], hour=17), [])   # already told you
        self.assertEqual(titles(ok, hour=16), [])                               # only checked once a day


class PlanOnceTest(unittest.TestCase):
    def test_plan_sent_in(self):
        from datetime import date
        import zontijd as z
        msgs = [{"time": NOW, "message": 'plan {"day": "2026-12-04", "apps": {}}'},
                {"time": NOW, "message": "plan not-json"}]
        self.assertTrue(z.plan_sent_in(msgs, date(2026, 12, 4)))
        self.assertFalse(z.plan_sent_in(msgs, date(2026, 12, 5)))
        self.assertFalse(z.plan_sent_in([], date(2026, 12, 4)))


if __name__ == "__main__":
    unittest.main()
