import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import interest as I  # noqa: E402


class InterestTest(unittest.TestCase):
    def test_merge_counts_once_and_ignores_junk(self):
        s = I.empty(1000.0)
        rows = [{"id": "a", "time": 1000, "message": "visit p=19"},
                {"id": "b", "time": 1001, "message": "check p=19"},
                {"id": "c", "time": 1002, "message": "reserve p=12"},
                {"id": "d", "time": 1003, "message": "hello"},
                {"id": "e", "time": 1004, "message": "reserve p=99"}]
        self.assertEqual(I.merge(s, rows, 1010.0), 3)
        self.assertEqual(I.merge(s, rows, 1020.0), 0)   # same ids again: not counted twice
        self.assertEqual(s["counts"]["19"], {"visit": 1, "check": 1, "reserve": 0})
        self.assertEqual(s["counts"]["12"]["reserve"], 1)

    def test_seen_ids_expire(self):
        s = I.empty(0.0)
        I.merge(s, [{"id": "a", "time": 0, "message": "visit p=12"}], 0.0)
        I.merge(s, [], I.SEEN_KEEP_S + 1)
        self.assertEqual(s["seen"], {})

    def test_summary_bar(self):
        s = I.empty(0.0)
        s["counts"]["19"] = {"visit": 200, "check": 100, "reserve": 3}
        self.assertIn("Above the bar", I.summary(s, 3600.0))
        s["counts"]["19"]["reserve"] = 1
        self.assertIn("Below the bar", I.summary(s, 3600.0))
        s["counts"]["19"]["check"] = 10
        self.assertIn("Too few checks", I.summary(s, 3600.0))
        self.assertIn("Day 1 of 7", I.summary(s, 3600.0))
        self.assertIn("test finished", I.summary(s, 8 * 86400.0))


if __name__ == "__main__":
    unittest.main()
