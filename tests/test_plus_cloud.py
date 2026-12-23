"""Self-service Plus: the Worker (plus_worker.js, fake Stripe + KV) and the daily run (plus_cloud.py)."""

import io
import json
import os
import shutil
import subprocess
import sys
import unittest
from contextlib import redirect_stdout
from datetime import date
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import plus_cloud  # noqa: E402


@unittest.skipUnless(shutil.which("node"), "needs node")
class WorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        res = subprocess.run(["node", os.path.join(HERE, "tests", "plus_worker_check.mjs"), os.path.join(HERE, "plus_worker.js")],
                             capture_output=True, text=True, timeout=60)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.r = json.loads(res.stdout)

    def test_closed_until_keys_are_set(self):
        self.assertEqual(self.r["closed"], 503)
        self.assertFalse(self.r["configClosed"]["open"])
        self.assertEqual(self.r["configClosed"]["links"], {})
        self.assertTrue(self.r["config"]["open"])

    def test_webhook_signature_is_checked(self):
        self.assertEqual(self.r["badSig"], 400)
        self.assertEqual(self.r["oldSig"], 400)
        self.assertEqual(self.r["wrongSecret"], 400)
        self.assertEqual(self.r["paidHook"], 200)

    def test_claim_gives_a_personal_link_only_after_paying(self):
        self.assertEqual(self.r["notPaid"], 402)
        self.assertEqual(self.r["badSession"], 400)
        self.assertEqual(self.r["claim"]["status"], 200)
        self.assertTrue(self.r["claim"]["hasToken"])
        self.assertEqual(self.r["claim"]["cors"], "https://zontijd.nl")
        self.assertFalse(self.r["tokenStoredPlain"])
        self.assertEqual(self.r["records"], 1)   # webhook + claim: one record, not two

    def test_account_needs_the_link(self):
        self.assertEqual(self.r["anon"], 401)
        self.assertEqual(self.r["wrongTok"], 401)
        self.assertTrue(self.r["me"]["topic"])

    def test_only_a_small_valid_summary_is_accepted(self):
        self.assertTrue(self.r["contractOk"])
        self.assertEqual(self.r["contractBad"], [False, False, False, False])
        self.assertEqual(self.r["badSummary"], 400)
        self.assertEqual(self.r["rawData"], 413)
        self.assertEqual(self.r["badTopic"], 400)
        self.assertTrue(self.r["upload"]["alerts"])

    def test_job_sees_subscribers_but_no_tokens(self):
        self.assertEqual(self.r["jobNoAuth"], 403)
        self.assertEqual(self.r["jobUserToken"], 403)
        self.assertEqual(self.r["job"]["n"], 1)
        self.assertFalse(self.r["job"]["hasTokenField"])
        self.assertEqual(self.r["job"]["lang"], "en")
        self.assertEqual(self.r["stateBack"], 1)

    def test_plus_live_and_buttons(self):
        self.assertEqual(self.r["live"], {"plan": "live", "interval": "year", "seen": True})
        self.assertEqual(self.r["liveUpload"], 409)
        self.assertTrue(self.r["cancel"])
        self.assertFalse(self.r["resume"])
        self.assertTrue(self.r["portal"])

    def test_data_goes_on_delete_unpaid_withdraw_and_cancel(self):
        self.assertEqual(self.r["deleted"], {"alerts": False, "jobSees": 0})
        self.assertEqual(self.r["unpaid"], {"jobSees": 0, "upload": 402})
        w = self.r["withdraw"]
        self.assertTrue(w["refunded"])
        self.assertIn("POST /refunds", w["calls"])
        self.assertIn("DELETE /subscriptions/sub_1", w["calls"])
        self.assertEqual(w["left"], 0)
        self.assertEqual(self.r["afterWithdraw"], 401)
        self.assertEqual(self.r["cancelled"], {"me": 401, "keys": 0})
        self.assertEqual(self.r["lateWithdraw"], 409)

    def test_renewed_yearly_plan_stops_now_with_refund(self):
        y = self.r["yearStop"]
        self.assertTrue(y["stopped"])
        self.assertEqual(y["cents"], 2900 * 10 // 12)          # 330 days left = 10 whole months
        self.assertIn("DELETE /subscriptions/sub_1", y["calls"])


@unittest.skipUnless(shutil.which("node"), "needs node")
class CreemWorkerTest(unittest.TestCase):
    """The same Worker with Creem (merchant of record) instead of Stripe, incl. the iDEAL year pass."""

    @classmethod
    def setUpClass(cls):
        res = subprocess.run(["node", os.path.join(HERE, "tests", "plus_worker_creem_check.mjs"), os.path.join(HERE, "plus_worker.js")],
                             capture_output=True, text=True, timeout=60)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.r = json.loads(res.stdout)

    def test_open_with_creem_only(self):
        self.assertTrue(self.r["config"]["open"])
        self.assertEqual(self.r["config"]["provider"], "creem")
        self.assertEqual(self.r["stripeRouteOff"], 404)

    def test_webhook_signature(self):
        self.assertEqual(self.r["badSig"], 400)
        self.assertEqual(self.r["wrongSecret"], 400)
        self.assertEqual(self.r["paidHook"], 200)

    def test_subscription_claim_and_buttons(self):
        self.assertEqual(self.r["notPaid"], 402)
        self.assertEqual(self.r["badSession"], 400)
        self.assertEqual(self.r["reportClaim"], 400)     # a report checkout gives no Plus link
        self.assertEqual(self.r["claim"]["status"], 200)
        self.assertTrue(self.r["claim"]["hasToken"])
        self.assertFalse(self.r["claim"]["once"])
        self.assertEqual(self.r["recordsAfterSub"], 1)
        self.assertIn("creem.io", self.r["portal"]["url"])
        self.assertTrue(self.r["stop"]["cancel_at_period_end"])
        self.assertEqual(self.r["stillAfterScheduled"]["status"], "active")
        self.assertFalse(self.r["resume"]["cancel_at_period_end"])

    def test_withdraw_refunds_and_deletes(self):
        self.assertTrue(self.r["withdraw"]["refunded"])
        self.assertIn("tran_sub1", self.r["refundCall"])
        self.assertTrue(self.r["cancelNow"])
        self.assertEqual(self.r["afterWithdraw"], 401)

    def test_report_withdrawal(self):
        self.assertEqual(self.r["wdNoMail"], 503)            # the page then offers a normal email
        self.assertEqual(self.r["wdBad"], [400, 400, 403])
        self.assertEqual(self.r["wdFailed"], 502)            # owner not told = never "received"
        w = self.r["wd"]
        self.assertEqual(w["status"], 200)
        self.assertTrue(w["body"]["confirmed"])
        self.assertEqual(w["again"], w["body"])              # pressed twice: no extra emails
        owner, buyer = w["mails"]
        self.assertEqual(owner["to"], ["hallo@zontijd.nl"])
        self.assertIn("Name: Jan Bcc: x@y.nl\n", owner["text"])
        self.assertIn("ord_abc12345", owner["text"])
        self.assertEqual(buyer["to"], ["jan@example.nl"])
        self.assertIn("Ontvangen op: ", buyer["text"])
        self.assertNotIn("Bcc", buyer["text"])               # nothing the visitor typed goes to others
        self.assertEqual(self.r["wdLast"], 429)

    def test_checkout_from_buy_button(self):
        self.assertIn("checkout/", self.r["checkout"]["url"])
        b = self.r["checkoutBody"]
        self.assertEqual(b["product_id"], "prod_pm")
        self.assertEqual(b["discount_code"], "PLUS30")
        self.assertTrue(b["success_url"].endswith("/plus/mijn/"))
        self.assertEqual(b["metadata"]["zontijd"], "plus_month")
        self.assertEqual(b["metadata"]["lang"], "en")
        self.assertIn("consent_at", b["metadata"])
        self.assertEqual(self.r["checkoutOldCode"], 200)   # unknown code: retried at the normal price
        self.assertEqual(self.r["checkoutRetried"], 2)
        self.assertTrue(self.r["checkout"]["discount"])
        self.assertFalse(self.r["oldDiscount"])            # the site warns before the buyer pays
        self.assertEqual(self.r["checkoutNoConsent"], 400)
        self.assertEqual(self.r["checkoutUnknown"], 404)
        self.assertEqual(self.r["checkoutBad"], 400)

    def test_year_pass_adds_one_year_once(self):
        self.assertEqual(self.r["passClaim"]["status"], 200)
        self.assertTrue(self.r["passClaim"]["once"])
        self.assertTrue(self.r["passEndSame"])       # claim + webhook = one year, not two
        self.assertEqual(self.r["passDays"], 365)
        self.assertEqual(self.r["passStop"], 409)    # nothing to stop: it never renews

    def test_bill_guard_keeps_only_the_outcome(self):
        g = self.r["guard"]
        self.assertEqual(g["status"], 200)
        self.assertEqual(g["saved"]["set"], 300)
        self.assertTrue(g["paidAt"])
        self.assertEqual(self.r["guardBad"], [400, 400, 400, 401])   # extra field, text, no date, wrong link
        self.assertEqual(self.r["jobGuard"], {"guard": g["saved"], "once": True})
        self.assertIsNone(self.r["guardOff"])

    def test_report_checkouts_are_ignored(self):
        self.assertTrue(self.r["reportIgnored"])

    def test_expired_pass_is_deleted(self):
        self.assertEqual(self.r["upload"], 200)
        self.assertEqual(self.r["jobSubs"], 1)
        self.assertEqual(self.r["jobAfterExpiry"], 0)
        self.assertEqual(self.r["recordsAfterExpiry"], 0)
        self.assertEqual(self.r["tokensLeft"], 0)

    def test_renewed_year_stop_asks_owner_to_refund(self):
        self.assertTrue(self.r["renewedStop"]["stopped"])
        self.assertEqual(self.r["renewedStop"]["refunded_cents"], 1450)
        self.assertTrue(self.r["ownerTold"])

    def test_canceled_subscription_is_deleted(self):
        self.assertEqual(self.r["canceled"], 1)


@unittest.skipUnless(shutil.which("node"), "needs node")
class BrowserSummaryTest(unittest.TestCase):
    """The summary /rapport/ builds in the browser is what the Worker and the daily run accept."""

    def test_sample_year_summary_round_trip(self):
        sys.path.insert(0, os.path.join(HERE, "web"))
        import check_data
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            data = os.path.join(tmp, "data.json")
            with open(data, "w") as f:
                json.dump(check_data.data(), f)
            report = os.path.join(HERE, "web", "rapport", "report.js")
            code = (f"const R=require({json.dumps(report)});const D=require({json.dumps(data)});"
                    "const y=R.buildYear(R.parse(R.sampleCsv(2026)).hours,D,null);"
                    "const s=R.summary(y,{current:{type:'tou',low:0.21,high:0.27,feed:0.01,junk:'x',lowFrom:23,lowTo:7},gasM3:812.4},"
                    "{house_m2:118,insulated:['glass','attic']});"
                    "console.log(JSON.stringify({s, imp:y.info.imp, exp:y.info.exp}));")
            res = subprocess.run(["node", "-e", code], capture_output=True, text=True, timeout=60)
            self.assertEqual(res.returncode, 0, res.stderr)
            out = json.loads(res.stdout)
        s = out["s"]
        self.assertTrue(plus_cloud.check_summary(s))
        self.assertLess(len(json.dumps(s)), 12000)
        self.assertEqual(len(s["days"]), 24)                   # a sunny and a grey day per month
        self.assertNotIn("junk", s["current"])
        self.assertEqual(s["insulated"], ["glass"])
        self.assertEqual(s["gasM3"], 812)
        imp = sum(d["w"] * sum(d["imp"]) for d in s["days"])
        self.assertAlmostEqual(imp, out["imp"], delta=out["imp"] * 0.01)   # the year's totals survive
        exp = sum(d["w"] * sum(d["exp"]) for d in s["days"])
        self.assertAlmostEqual(exp, out["exp"], delta=out["exp"] * 0.01)
        snap = plus_cloud.snapshot_for(s, date(2026, 12, 10))
        self.assertTrue(snap["switch"] and snap["battery"])
        self.assertTrue(snap["upgrades"])


class DailyRunTest(unittest.TestCase):
    def setUp(self):
        self.summary = plus_cloud.demo_summary()

    def test_summary_is_small_and_checked(self):
        self.assertTrue(plus_cloud.check_summary(self.summary))
        self.assertLess(len(json.dumps(self.summary)), 24000)
        self.assertFalse(plus_cloud.check_summary({"v": 1, "days": [{"m": 1, "w": 1, "imp": [1], "exp": [1]}]}))
        self.assertFalse(plus_cloud.check_summary({"v": 2}))

    def test_summary_becomes_a_whole_year(self):
        usage = plus_cloud.usage_of(self.summary)
        self.assertEqual(len(usage), 365 * 24)
        hours = plus_cloud.hours_of(self.summary)
        self.assertAlmostEqual(sum(h[3] for h in hours) / 24, 365, delta=1)

    def test_first_day_welcome_then_quiet_then_receipt(self):
        sub = {"summary": self.summary, "lang": "nl", "plan": "plus", "state": {}}
        got = []
        state, n = plus_cloud.run_one(sub, date(2026, 12, 10), lambda t, x: got.append((t, x)))
        self.assertGreaterEqual(n, 1)
        self.assertIn("Plus-seintjes staan aan", got[0][1])
        self.assertNotIn("python ", got[0][1])                 # no phone commands for website subscribers
        sub["state"], got[:] = state, []
        state, n = plus_cloud.run_one(sub, date(2026, 12, 11), lambda t, x: got.append((t, x)))
        self.assertEqual(n, 0)
        sub["state"] = state
        state, n = plus_cloud.run_one(sub, date(2027, 1, 1), lambda t, x: got.append((t, x)))
        self.assertTrue(any("🧾 ZonTijd Plus in december" in x for _, x in got))
        self.assertIn("€2,99", got[-1][1])
        sub["state"], got[:] = state, []
        plus_cloud.run_one(sub, date(2027, 1, 2), lambda t, x: got.append((t, x)))
        self.assertFalse(any("🧾" in x for _, x in got))       # one receipt a month

    def test_english_and_own_rates(self):
        s = dict(self.summary, current={"type": "tou", "low": 0.22, "high": 0.29, "feed": 0.01, "fees": 12})
        got = []
        plus_cloud.run_one({"summary": s, "lang": "en", "state": {}}, date(2026, 12, 10), lambda t, x: got.append(x))
        self.assertIn("Plus alerts are on", got[0])
        self.assertNotIn("feed-in fee", got[0])                # the phone owner's own fees are not shown

    def test_cheaper_offer_arrives_as_alert(self):
        import overstap
        sub = {"summary": self.summary, "lang": "en", "state": {}}
        state, _ = plus_cloud.run_one(sub, date(2026, 12, 10), lambda t, x: None)
        sub["state"] = state
        best = overstap.Offer("new_d", "Newco", "dynamic", 0.0, 0.05, 0.05, 0.0, 0.0)
        got = []
        with mock.patch.object(overstap, "OFFERS", overstap.OFFERS + [best]):
            plus_cloud.run_one(sub, date(2026, 12, 11), lambda t, x: got.append((t, x)))
        self.assertTrue(any("cheaper contract" in t and "Newco" in x for t, x in got), got)

    def test_daily_run_counts_only_and_saves_only_changes(self):
        sub = {"sid": "a" * 32, "topic": "zontijd-plus-secret99", "lang": "nl", "plan": "plus",
               "summary": self.summary, "state": {}}
        calls, sent = [], []

        def api(base, token, method, path, body=None):
            calls.append((method, path))
            if path.startswith("/api/job/subscribers"):
                return {"subs": [sub, {"sid": "b" * 32, "topic": "x" * 10, "summary": {"v": 9}, "state": {}}], "cursor": None}
            sub["state"] = body["state"]
            return {"ok": True}
        out = io.StringIO()
        with mock.patch.object(plus_cloud, "api", api), \
                mock.patch.object(plus_cloud, "send_ntfy", lambda topic, t, x: sent.append(topic)), redirect_stdout(out):
            t1 = plus_cloud.daily("https://w", "job", date(2026, 12, 10))
            t2 = plus_cloud.daily("https://w", "job", date(2026, 12, 11))
        self.assertEqual(t1["failed"], 1)
        self.assertEqual(t1["saved"], 1)
        self.assertEqual(t2["saved"], 0)                       # nothing moved: no KV write
        self.assertEqual(set(sent), {"zontijd-plus-secret99"})
        self.assertNotIn("secret99", out.getvalue())           # public logs never show a topic

    def test_not_set_up_does_nothing(self):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"PLUS_API": "", "PLUS_JOB_TOKEN": ""}), redirect_stdout(out):
            self.assertEqual(plus_cloud.main([]), 0)
        self.assertIn("not set up", out.getvalue())

    def test_workflow_and_site_config(self):
        with open(os.path.join(HERE, ".github", "workflows", "plus.yml"), encoding="utf-8") as fh:
            wf = fh.read()
        self.assertIn("secrets.PLUS_JOB_TOKEN", wf)
        self.assertIn("vars.PLUS_API", wf)
        with open(os.path.join(HERE, ".github", "workflows", "pages.yml"), encoding="utf-8") as fh:
            self.assertIn("PLUS_API", fh.read())


if __name__ == "__main__":
    unittest.main()
