"""live.py: the dashboard encrypted on the phone, unlocked in the browser."""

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
import live  # noqa: E402

PAGE = "<html><body><h1>Energy insights</h1>SECRET-USAGE 123 kWh</body></html>"


class LiveTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        patcher = mock.patch.multiple(live, CONFIG=os.path.join(self.tmp, "cfg"), LAST=os.path.join(self.tmp, "last"))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.tmp)

    def test_aes256_known_answer(self):
        # FIPS-197 appendix C.3
        rk = live.expand_key(bytes(range(32)))
        out = live.encrypt_block(rk, bytes.fromhex("00112233445566778899aabbccddeeff"))
        self.assertEqual(out.hex(), "8ea2b7ca516745bfeafc49904b496089")

    def test_sealed_page_hides_the_data(self):
        salt = b"s" * 16
        sealed = live.seal(PAGE * 50, live.derive_key("a-long-password", salt, 1000), salt, 1000)
        self.assertNotIn("SECRET", sealed)
        self.assertNotIn("kWh", sealed)
        self.assertLess(len(sealed), live.MAX_PAYLOAD)

    def test_setup_keeps_only_a_key_and_push_dispatches(self):
        cfg = live.setup("ghp_x", "a-long-password", "sunil-babu/zontijd")
        self.assertNotIn("a-long-password", json.dumps(cfg))
        sent = []
        with mock.patch.object(live, "dispatch", side_effect=lambda c, p: sent.append(p)):
            url = live.push(cfg, PAGE)
        live.save_config(cfg)
        self.assertEqual(url, "https://zontijd.nl/live/")
        self.assertEqual(json.loads(sent[0])["v"], 1)
        self.assertEqual(live.load_config()["repo"], "sunil-babu/zontijd")
        self.assertEqual(os.stat(live.CONFIG).st_mode & 0o777, 0o600)
        self.assertLess(live.last_push_age(), 5)

    def test_other_copies_keep_github_io(self):
        with mock.patch.dict(os.environ, {"ZONTIJD_SITE": ""}):
            self.assertEqual(live.pages_url("friend/zontijd"), "https://friend.github.io/zontijd/live/")
            self.assertEqual(live.pages_url("Sunil-Babu/zontijd"), "https://zontijd.nl/live/")

    def test_short_password_refused(self):
        with self.assertRaises(live.LiveError):
            live.setup("ghp_x", "short")

    def test_dispatch_request(self):
        seen = {}

        class Resp:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        def fake(req, timeout):
            seen["url"], seen["body"], seen["auth"] = req.full_url, json.loads(req.data), req.get_header("Authorization")
            return Resp()
        with mock.patch("urllib.request.urlopen", fake):
            live.dispatch({"repo": "o/r", "token": "tok"}, "{}")
        self.assertEqual(seen["url"], "https://api.github.com/repos/o/r/actions/workflows/pages.yml/dispatches")
        self.assertEqual(seen["body"], {"ref": "main", "inputs": {"live": "{}"}})
        self.assertEqual(seen["auth"], "Bearer tok")
        with self.assertRaises(live.LiveError):
            live.dispatch({"repo": "o/r", "token": "tok"}, "x" * (live.MAX_PAYLOAD + 1))

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_browser_unlocks_with_right_password_only(self):
        salt = os.urandom(16)
        path = os.path.join(self.tmp, "data.json")
        with open(path, "w") as fh:
            fh.write(live.seal(PAGE, live.derive_key("right-password", salt, 2000), salt, 2000))
        run = lambda pw: json.loads(subprocess.run(  # noqa: E731
            ["node", os.path.join(HERE, "tests", "live_check.mjs"), path, pw],
            capture_output=True, text=True, timeout=60, check=True).stdout)
        self.assertEqual(run("right-password"), {"ok": True, "text": PAGE})
        self.assertFalse(run("wrong-password").get("text") == PAGE)


if __name__ == "__main__":
    unittest.main()
