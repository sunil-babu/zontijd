"""Plus Live home device: the daily subscription check (licence.py) and the installer's settings file."""

import os
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import licence  # noqa: E402
import setup_home  # noqa: E402


class LicenceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cache = os.path.join(self.tmp.name, "lic.json")

    def run_check(self, answer, now, link="https://zontijd.nl/plus/mijn/#" + "a" * 43, force=False):
        def asker(token):
            self.assertEqual(token, "a" * 43)
            if isinstance(answer, Exception):
                raise answer
            return answer
        with mock.patch.dict(os.environ, {"PLUS_LINK": link}):
            return licence.check(now, asker, self.cache, force)

    def test_no_link_is_a_free_install(self):
        with mock.patch.dict(os.environ, {"PLUS_LINK": ""}):
            self.assertEqual(licence.check(1, lambda t: 1 / 0, self.cache)["state"], "free")

    def test_token_from_link(self):
        self.assertEqual(licence.token_from(" https://zontijd.nl/plus/mijn/#abc "), "abc")
        self.assertEqual(licence.token_from("abc"), "abc")

    def test_active_then_cached_then_ended_once(self):
        r = self.run_check({"status": "active", "plan": "live"}, 1000)
        self.assertTrue(r["on"])
        self.assertIsNone(r["say"])
        r = self.run_check(RuntimeError("must not ask again within a day"), 1000 + 3600)
        self.assertTrue(r["on"])
        r = self.run_check({"status": "unknown_link"}, 1000 + 90000)
        self.assertFalse(r["on"])
        self.assertIn("gestopt", r["say"])
        r = self.run_check({"status": "unknown_link"}, 1000 + 200000)
        self.assertIsNone(r["say"])                      # told once, not every day
        r = self.run_check({"status": "active", "plan": "live"}, 1000 + 300000)
        self.assertTrue(r["on"])
        self.assertIn("weer aan", r["say"])

    def test_plain_plus_is_not_live(self):
        r = self.run_check({"status": "active", "plan": "plus"}, 1000)
        self.assertFalse(r["on"])
        self.assertIn("niet Plus Live", r["say"])

    def test_offline_keeps_running_for_seven_days(self):
        self.run_check({"status": "active", "plan": "live"}, 1000)
        self.assertTrue(self.run_check(OSError("no wifi"), 1000 + 5 * 86400)["on"])
        self.assertFalse(self.run_check(OSError("no wifi"), 1000 + 8 * 86400)["on"])


class InstallerTest(unittest.TestCase):
    def test_env_file_keeps_other_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "env")
            with open(path, "w") as fh:
                fh.write("LAT=52.26\nCHARGER=ocpp\n# note\nFIXED_RATES=*=0.27\n")
            setup_home.write_env({"LAT": "52.3", "P1_HOST": "192.168.1.40", "FIXED_RATES": None}, path)
            got = setup_home.read_env(path)
            with open(path) as fh:
                text = fh.read()
        self.assertEqual(got["LAT"], "52.3")
        self.assertEqual(got["CHARGER"], "ocpp")
        self.assertEqual(got["P1_HOST"], "192.168.1.40")
        self.assertNotIn("FIXED_RATES", got)
        self.assertIn("# note", text)

    def test_commands_stay_short(self):
        """People copy these from a phone; the chat app HTML-escapes '&&'."""
        with open(os.path.join(HERE, "web", "plus", "live", "index.html"), encoding="utf-8") as fh:
            html = fh.read()
        import re
        for cmd in re.findall(r'<div class="cmd"><code>(.*?)</code>', html):
            self.assertLess(len(cmd), 60, cmd)
            self.assertNotIn("&amp;&amp;", cmd)
            self.assertNotIn("&&", cmd)
        self.assertIn('data-dev="android"', html)
        self.assertIn('data-dev="pi"', html)


if __name__ == "__main__":
    unittest.main()
