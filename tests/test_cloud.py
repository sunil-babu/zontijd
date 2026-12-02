"""cloud.py + cloud_worker.js: online dashboard behind a password."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import cloud  # noqa: E402


class CloudTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.cfg_path = os.path.join(self.tmp, "cfg")
        patcher = mock.patch.multiple(cloud, CONFIG=self.cfg_path, LAST=os.path.join(self.tmp, "last"))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.tmp)

    def fake_api(self, has_subdomain=True):
        calls = []

        def call(token, method, path, body=None, content_type="application/json", ok_codes=()):
            calls.append((method, path, body, content_type))
            if path == "/accounts":
                return {"result": [{"id": "acc1"}]}
            if path.endswith("/storage/kv/namespaces?per_page=100"):
                return {"result": [{"title": "other", "id": "x"}]}
            if path.endswith("/storage/kv/namespaces"):
                return {"result": {"id": "kv1"}}
            if path.endswith("/workers/subdomain") and method == "GET":
                return {"result": {"subdomain": "sunny"}} if has_subdomain else {"success": False, "result": None}
            return {"result": {}}
        return calls, call

    def test_setup_deploys_worker_and_saves_config_privately(self):
        calls, call = self.fake_api()
        with mock.patch.object(cloud, "call", side_effect=call):
            cfg = cloud.setup("tok", "a-long-password")
        self.assertEqual(cfg["url"], "https://zontijd.sunny.workers.dev")
        self.assertEqual(cloud.load_config(self.cfg_path)["kv"], "kv1")
        self.assertEqual(os.stat(self.cfg_path).st_mode & 0o777, 0o600)
        script = [c for c in calls if c[1] == "/accounts/acc1/workers/scripts/zontijd"][0]
        self.assertIn(b'"namespace_id": "kv1"', script[2])
        self.assertIn(b"export default", script[2])
        self.assertNotIn(b"a-long-password", script[2])     # only the hash leaves the phone
        self.assertTrue(script[3].startswith("multipart/form-data; boundary="))

    def test_setup_creates_workers_dev_name_when_missing(self):
        calls, call = self.fake_api(has_subdomain=False)
        with mock.patch.object(cloud, "call", side_effect=call):
            cfg = cloud.setup("tok", "a-long-password")
        made = [c for c in calls if c[0] == "PUT" and c[1].endswith("/workers/subdomain")]
        self.assertEqual(len(made), 1)
        self.assertTrue(cfg["url"].startswith("https://zontijd.zontijd-"))
        order = [c[1] for c in calls]
        self.assertLess(order.index("/accounts/acc1/workers/subdomain"),
                        order.index("/accounts/acc1/workers/scripts/zontijd"))

    def test_short_password_refused(self):
        with self.assertRaises(cloud.CloudError):
            cloud.setup("tok", "short")

    def test_push_uploads_page_and_remembers_time(self):
        cloud.save_config({"token": "t", "account": "a", "kv": "k", "url": "u"}, self.cfg_path)
        with mock.patch.object(cloud, "call") as call, \
             mock.patch("dashboard.make_html", return_value="<html>hi</html>"):
            cloud.push()
        self.assertEqual(call.call_args[0][1:4], ("PUT", "/accounts/a/storage/kv/namespaces/k/values/page",
                                                "<html>hi</html>"))
        self.assertLess(cloud.last_push_age(), 5)

    def test_not_connected(self):
        self.assertIsNone(cloud.load_config(self.cfg_path))
        self.assertIsNone(cloud.start_uploader())

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_worker_needs_password(self):
        key = "k" * 64
        out = subprocess.run(["node", os.path.join(HERE, "tests", "worker_check.mjs"),
                              os.path.join(HERE, "cloud_worker.js"), cloud.password_hash("right-password", key),
                              key, "right-password"], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        r = json.loads(out.stdout)
        self.assertEqual(r["anon"], {"status": 200, "leaks": False})
        self.assertEqual(r["wrong"]["status"], 401)
        self.assertIsNone(r["wrong"]["cookie"])
        self.assertEqual(r["right"], {"status": 303, "secure": True})
        self.assertEqual(r["withCookie"], {"status": 200, "shows": True, "cache": "no-store"})
        self.assertFalse(r["forged"]["shows"])


if __name__ == "__main__":
    unittest.main()
