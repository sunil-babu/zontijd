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
        self.assertEqual(s["counts"]["19"], {"visit": 1, "check": 1, "report": 0, "reserve": 0, "upload": 0, "paid": 0,
                                              "result": 0, "buy": 0, "plus": 0})
        self.assertEqual(s["counts"]["12"]["reserve"], 1)

    def test_report_page_is_the_base_and_old_files_work(self):
        s = I.empty(0.0)
        s["counts"]["12"] = {"visit": 300, "check": 200, "reserve": 1}     # file from before 9 Dec
        I.merge(s, [{"id": "x", "time": 5, "message": "report p=12"}, {"id": "y", "time": 6, "message": "paid p=12"}], 10.0)
        self.assertEqual(I.seen(s["counts"]["12"]), 1)
        s["counts"]["12"]["report"] = 100
        self.assertAlmostEqual(I.rate(s["counts"]["12"]), 0.01)
        self.assertIn("1 paid", I.summary(s, 3600.0))

    def test_new_price_counts(self):
        s = I.empty(0.0)
        I.merge(s, [{"id": "a", "time": 0, "message": "report p=10"}, {"id": "b", "time": 1, "message": "reserve p=10"}], 2.0)
        self.assertEqual(s["counts"]["10"]["reserve"], 1)
        self.assertIn("€9.99: 1 saw it", I.summary(s, 3600.0))
        self.assertNotIn("€12:", I.summary(s, 3600.0))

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
        self.assertIn("Too few visitors", I.summary(s, 3600.0))
        self.assertIn("Day 1 of 7", I.summary(s, 3600.0))
        self.assertIn("test finished", I.summary(s, 8 * 86400.0))


if __name__ == "__main__":
    unittest.main()
