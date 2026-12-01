"""Feedback loop: plans and answers from the hidden topic, and the real savings they add up to."""

import json
import os
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import feedback  # noqa: E402
import monthly  # noqa: E402
import zaptec  # noqa: E402
import zontijd as z  # noqa: E402

PLAN = {"day": "2026-12-02", "apps": {
    "Washer": {"start": "12:00", "hours": 2, "cost": 0.40, "avg": 0.50},
    "Dryer": {"start": "14:00", "hours": 2, "cost": 1.00, "avg": 1.25},
    "EV charging": {"start": "01:00", "hours": 4, "cost": 6.0, "avg": 7.5}}}


def msg(text):
    return {"time": 0, "message": text}


class FeedbackTest(unittest.TestCase):
    def setUp(self):
        self.store = feedback.load("/nonexistent")

    def test_ingest_plan_and_answer(self):
        changed = feedback.ingest(self.store, [msg("hb ok"), msg("plan " + json.dumps(PLAN)),
                                               msg("fb 2026-12-02 laundry tip"), msg("fb bad")],
                                  date(2026, 12, 2))
        self.assertTrue(changed)
        self.assertEqual(self.store["plans"]["2026-12-02"], PLAN)
        self.assertEqual(self.store["answers"]["2026-12-02"], {"laundry": "tip"})
        self.assertFalse(feedback.ingest(self.store, [msg("plan " + json.dumps(PLAN))], date(2026, 12, 2)))

    def test_old_days_are_pruned(self):
        feedback.ingest(self.store, [msg("plan " + json.dumps(PLAN))], date(2026, 12, 2))
        feedback.ingest(self.store, [], date(2027, 6, 1))
        self.assertEqual(self.store["plans"], {})

    def test_question_timing(self):
        feedback.ingest(self.store, [msg("plan " + json.dumps(PLAN))], date(2026, 12, 2))
        early = datetime(2026, 12, 2, 21, 0, tzinfo=z.TZ)
        late = datetime(2026, 12, 2, 21, 30, tzinfo=z.TZ)
        self.assertFalse(feedback.question_due(self.store, early, "21:30"))
        self.assertTrue(feedback.question_due(self.store, late, "21:30"))
        self.store["asked"] = "2026-12-02"
        self.assertFalse(feedback.question_due(self.store, late, "21:30"))
        self.assertEqual(feedback.laundry_slot(PLAN), ("12:00", "16:00"))

    def test_question_has_three_buttons(self):
        feedback.ingest(self.store, [msg("plan " + json.dumps(PLAN))], date(2026, 12, 2))
        sent = {}

        class Resp:
            def read(self):
                return b""

        def fake_open(req, timeout):
            sent["url"], sent["body"] = req.full_url, json.loads(req.data)
            return Resp()

        with mock.patch("urllib.request.urlopen", fake_open):
            feedback.send_question(self.store, datetime(2026, 12, 2, 21, 30, tzinfo=z.TZ),
                                   "mytopic", "mytopic-sys", "https://ntfy.sh")
        self.assertEqual(sent["body"]["topic"], "mytopic")
        self.assertEqual([a["body"] for a in sent["body"]["actions"]],
                         ["fb 2026-12-02 laundry tip", "fb 2026-12-02 laundry other", "fb 2026-12-02 laundry none"])
        self.assertTrue(all(a["url"] == "https://ntfy.sh/mytopic-sys" for a in sent["body"]["actions"]))
        # the answer travels back through the hidden topic
        feedback.ingest(self.store, [msg(sent["body"]["actions"][0]["body"])], date(2026, 12, 2))
        self.assertEqual(self.store["answers"]["2026-12-02"]["laundry"], "tip")

    def test_laundry_saving_counts_only_tip_days(self):
        p2 = dict(PLAN, day="2026-12-03")
        feedback.ingest(self.store, [msg("plan " + json.dumps(PLAN)), msg("plan " + json.dumps(p2)),
                                     msg("fb 2026-12-02 laundry tip"), msg("fb 2026-12-03 laundry other"),
                                     msg("fb 2026-12-04 laundry none")], date(2026, 12, 4))
        tip, other, answered, saving = feedback.laundry_summary(self.store, 2026, 12)
        self.assertEqual((tip, other, answered), (1, 1, 3))
        self.assertAlmostEqual(saving, 0.35)

    def test_ev_saving_from_hourly_zaptec_data(self):
        t = z.Tariff(0.0, 0.0, 0.0, True)
        day = datetime(2026, 12, 2, tzinfo=z.TZ)
        prices = {day + timedelta(hours=h): (0.10 if h < 6 else 0.30) for h in range(24)}  # avg 0.25
        session = {"start": day, "end": day + timedelta(hours=8), "kwh": 20,
                   "hourly": {day + timedelta(hours=h): 5.0 for h in range(1, 5)}}
        ev = feedback.ev_summary([session], prices, t, {"2026-12-02": PLAN})
        self.assertAlmostEqual(ev["cost"], 2.0)
        self.assertAlmostEqual(ev["saving"], 20 * 0.25 - 2.0)
        self.assertAlmostEqual(ev["tip_share"], 1.0)
        self.assertFalse(ev["estimated"])

    def test_zaptec_energy_details(self):
        tz = z.TZ
        per = [{"Timestamp": f"2026-12-02T0{h}:{mm}:00Z", "Energy": 1.0} for h in (1, 2) for mm in ("00", "30")]
        self.assertEqual(sum(zaptec.hourly_energy(per, 4.0, tz).values()), 4.0)
        running = [{"Timestamp": f"2026-12-02T0{h}:00:00Z", "Energy": e} for h, e in ((1, 2.0), (2, 4.0), (3, 6.0))]
        self.assertEqual(list(zaptec.hourly_energy(running, 6.0, tz).values()), [2.0, 2.0, 2.0])
        self.assertIsNone(zaptec.hourly_energy([], 6.0, tz))
        self.assertIsNone(zaptec.hourly_energy([{"Timestamp": "2026-12-02T01:00:00Z", "Energy": 1.0}], 9.0, tz))

    def test_monthly_report_shows_real_savings(self):
        os.environ.pop("DYNAMIC_FROM", None)
        feedback.ingest(self.store, [msg("plan " + json.dumps(PLAN)), msg("fb 2026-12-02 laundry tip")],
                        date(2026, 12, 2))
        start, end = monthly.month_bounds(2026, 12)
        prices = z.fetch_market_prices(start, end)
        day = datetime(2026, 12, 2, tzinfo=z.TZ)
        session = {"start": day, "end": day + timedelta(hours=8), "kwh": 20,
                   "hourly": {day + timedelta(hours=h): 5.0 for h in range(1, 5)}}
        report = monthly.build_report(2026, 12, {}, prices, z.tariff_from_env(date(2026, 12, 1)),
                                      [session], self.store)
        self.assertIn("👕 Laundry: 1 day, 1 at the tip time, saving ≈ €0.35", report)
        self.assertIn("100% of it in the tip hours", report)
        self.assertIn("Saved by following tips", report)


if __name__ == "__main__":
    unittest.main()
