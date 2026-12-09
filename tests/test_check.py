"""check.py: the one-command health check on the phone."""

import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import check  # noqa: E402
import enphase  # noqa: E402
import zaptec  # noqa: E402


class CheckTest(unittest.TestCase):
    def test_reads_settings_from_boot_script(self):
        with tempfile.NamedTemporaryFile("w", suffix=".sh", delete=False) as fh:
            fh.write("termux-wake-lock\nexport P1_HOST=192.168.1.27\nexport NTFY_TOPIC=abc-123\n")
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("P1_HOST", None)
            os.environ.pop("NTFY_TOPIC", None)
            check.load_boot_env(fh.name)
            self.assertEqual(os.environ["P1_HOST"], "192.168.1.27")
            self.assertEqual(os.environ["NTFY_TOPIC"], "abc-123")
        os.unlink(fh.name)

    def test_crash_in_log_is_a_fail(self):
        with tempfile.NamedTemporaryFile("w", delete=False) as fh:
            fh.write("Watching P1\nTraceback (most recent call last):\nKeyError: 'x'\n")
        mark, text = check.check_log(fh.name)
        os.unlink(fh.name)
        self.assertEqual(mark, check.FAIL)
        self.assertIn("crash", text)

    def test_zaptec_status(self):
        with mock.patch.object(zaptec, "load_credentials", return_value=("a", "b")), \
             mock.patch.object(zaptec.ZaptecClient, "chargers", return_value=[{"Name": "Trivan", "OperatingMode": 3}]):
            self.assertEqual(check.check_zaptec(), (check.OK, "Zaptec charger Trivan: charging"))
        with mock.patch.object(zaptec, "load_credentials", return_value=None):
            self.assertEqual(check.check_zaptec()[0], check.SKIP)

    def test_enphase_reading(self):
        with mock.patch.object(enphase, "load_settings", return_value={"host": "192.168.1.40"}), \
             mock.patch.object(enphase.Envoy, "production", return_value=(1234.0, 5678.0)):
            mark, text = check.check_enphase()
        self.assertEqual(mark, check.OK)
        self.assertIn("1234 W", text)

    def test_ocpp_charger_line(self):
        import json as js
        import tempfile
        import time as tm
        with mock.patch.dict(os.environ, {"CHARGER": "ocpp"}), tempfile.NamedTemporaryFile("w", suffix=".json") as fh:
            js.dump({"connected": True, "last_seen": tm.time(), "vendor": "Alfen", "model": "Eve",
                     "status": "Charging", "paused": False}, fh)
            fh.flush()
            self.assertEqual(check.check_ocpp(fh.name), (check.OK, "OCPP charger Alfen Eve: Charging"))
        with mock.patch.dict(os.environ, {"CHARGER": "zaptec"}):
            self.assertEqual(check.check_ocpp()[0], check.SKIP)

    def test_an_error_becomes_a_fail_line(self):
        def boom():
            raise OSError("timed out")
        boom.__name__ = "check_p1"
        self.assertEqual(check.run_one(boom), (check.FAIL, "p1: timed out"))


if __name__ == "__main__":
    unittest.main()
