"""Free daily tips (self sign-up on zontijd.nl): the Worker routes, run in node against a fake KV."""
import json
import os
import shutil
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)


@unittest.skipUnless(shutil.which("node"), "needs node")
class FreeWorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        res = subprocess.run(["node", "--no-warnings", os.path.join(HERE, "tests", "free_worker_check.mjs"), os.path.join(HERE, "plus_worker.js")],
                             capture_output=True, text=True, timeout=60)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.r = json.loads(res.stdout)

    def test_off_by_default(self):
        self.assertEqual(self.r["off"], 503)
        self.assertTrue(self.r["config"])

    def test_bad_input_is_refused(self):
        for k in ("noConsent", "badKey", "badValue", "ntfyNoTopic", "badEmail", "badChange"):
            self.assertEqual(self.r[k], 400, k)

    def test_signup_mails_a_confirm_link_and_counts_only_after_confirming(self):
        self.assertEqual(self.r["signup"], {"status": 200, "body": {"ok": True}, "cors": "https://zontijd.nl"})
        self.assertEqual(self.r["firstMail"], {"n": 1, "to": ["jan@example.nl"], "subject": "Bevestig je gratis ZonTijd-tips", "link": True})
        self.assertEqual(self.r["activeBeforeConfirm"]["users"], [])
        self.assertEqual(self.r["activeBeforeConfirm"]["pending"], 1)
        self.assertEqual(self.r["activeNoToken"], 403)
        self.assertEqual(self.r["active"]["n"], 1)

    def test_location_is_rounded_to_about_10_km(self):
        self.assertEqual((self.r["confirm"]["lat"], self.r["confirm"]["lon"]), ("52.3", "4.6"))
        self.assertEqual(self.r["active"]["cfg"]["LAT"], "52.3")

    def test_someone_else_typing_the_address_changes_nothing_until_the_link_is_opened(self):
        self.assertEqual(self.r["withinTenMinutes"], 0)
        self.assertEqual(self.r["notApplied"], "dynamic")
        self.assertEqual(self.r["secondMail"], {"n": 1, "subject": "Je ZonTijd-link"})
        self.assertTrue(self.r["me"])
        self.assertEqual(self.r["applied"], "fixed")
        self.assertEqual(self.r["oldLinkStillWorks"], 200)

    def test_pause_change_unsubscribe_delete(self):
        self.assertEqual(self.r["pause"], "paused")
        self.assertEqual(self.r["activeWhilePaused"], 0)
        self.assertEqual(self.r["resume"], {"status": "active", "apps": "dishwasher"})
        self.assertEqual(self.r["activeUnsubbed"], {"n": 0, "unsubscribed": 1})
        self.assertTrue(self.r["reconfirmClearsUnsub"])
        self.assertEqual(self.r["del"], {"deleted": True})
        self.assertEqual(self.r["afterDelete"], 404)
        self.assertEqual(self.r["leftKeys"], 0)

    def test_link_request_never_reveals_an_address(self):
        self.assertEqual(self.r["linkUnknown"], {"status": 200, "mails": 0})

    def test_rate_limit_and_cleanup(self):
        self.assertEqual(self.r["rate"], [200] * 6 + [429] * 2)
        self.assertEqual(self.r["cleanup"], {"before": 6, "pending": 0, "after": 0})

    def test_only_the_last_links_work_and_kv_holds_nothing_personal(self):
        self.assertEqual(self.r["maxLinks"], 4)
        self.assertEqual(self.r["kvKeys"], ["fr"])
        self.assertEqual(self.r["noDb"], 503)

    def test_setup_creates_the_same_tables_as_the_worker(self):
        import plus_cloud
        with open(os.path.join(HERE, "plus_worker.js"), encoding="utf-8") as fh:
            js = fh.read()
        self.assertEqual(len(plus_cloud.free_schema()), 3)
        for q in plus_cloud.free_schema():
            self.assertIn(q, js)


class FreeSiteTest(unittest.TestCase):
    def read(self, *parts):
        with open(os.path.join(HERE, *parts), encoding="utf-8") as fh:
            return fh.read()

    def test_site_gets_the_worker_address_and_the_tips_page(self):
        y = self.read(".github", "workflows", "pages.yml")
        self.assertIn("web/tips", y)
        self.assertIn("site/assets/free.json", y)
        self.assertIn("__FREE_TIPS__", y)
        self.assertIn("__FREE_TIPS__", self.read("web", "assets", "zt.js"))

    def test_setup_signs_up_and_tips_page_manages(self):
        setup = self.read("web", "setup", "index.html")
        self.assertIn('id="m-self"', setup)
        self.assertIn("/api/free/signup", setup)
        self.assertIn('id="consent"', setup)
        tips = self.read("web", "tips", "index.html")
        for route in ("/api/free/confirm", "/api/free/me", "/api/free/link"):
            self.assertIn(route, tips)
        self.assertIn('name="robots" content="noindex"', tips)

    def test_privacy_page_explains_what_is_kept(self):
        p = self.read("web", "privacy", "index.html")
        self.assertIn('id="tips"', p)
        self.assertIn('id="tips-en"', p)
        self.assertIn("10 km", p)


if __name__ == "__main__":
    unittest.main()
