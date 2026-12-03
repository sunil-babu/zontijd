"""demo.py: the public demo page uses made-up data only."""

import os
import sys
import unittest
from datetime import datetime
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import demo  # noqa: E402
import zontijd as z  # noqa: E402


class DemoTest(unittest.TestCase):
    def test_demo_page_reads_nothing_from_the_phone(self):
        # Any attempt to read real logs or call the internet fails the test.
        with mock.patch("builtins.open", side_effect=AssertionError("read a file")), \
             mock.patch("urllib.request.urlopen", side_effect=AssertionError("used the internet")):
            page = demo.make_demo(datetime(2026, 12, 3, 16, 0, tzinfo=z.TZ))
        self.assertIn("Demo with made-up numbers", page)
        self.assertIn("Energy insights", page)
        self.assertIn("Your solar at home", page)
        self.assertIn("Gas and heating", page)
        self.assertIn("Loont het?", page)
        self.assertIn("Hybrid heat pump", page)
        self.assertIn("Buy before", page)
        self.assertIn("noindex", page)

    def test_same_numbers_every_time(self):
        today = datetime(2026, 6, 10, 9, 0, tzinfo=z.TZ).date()
        self.assertEqual(demo.fake_home(today), demo.fake_home(today))


if __name__ == "__main__":
    unittest.main()
