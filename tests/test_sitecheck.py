"""The daily site check: what counts as broken, and one message per problem."""

import json
import os
import re
import sys
import tempfile
import unittest
from datetime import datetime
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import sitecheck as s  # noqa: E402
import zontijd as z  # noqa: E402

NOW = datetime(2026, 12, 26, 8, 17, tzinfo=z.TZ)
PLUS, BACKUP = "https://plus.example", "https://backup.example"
HTML = ('<html><link rel="stylesheet" href="{up}assets/zt.css?v=1"><script src="{up}assets/zt.js?v=1"></script>'
        '<script src="https://elsewhere.example/x.js"></script>{own}</html>')


def site(**changes):
    """A site where everything works, with some addresses changed. Value: (status, text) or None = no answer."""
    web = {}
    for p in s.PAGES:
        own = '<script src="check.js?v=1"></script>' if p == "check/" else ""
        web[s.SITE + p + "?test"] = (200, HTML.format(up="../" * p.count("/"), own=own))
    for f in ("assets/zt.css?v=1", "assets/zt.js?v=1", "check/check.js?v=1"):
        web[s.SITE + f] = (200, "x")
    for f in s.FILES:
        web[s.SITE + f + "?test"] = (200, "{}")
    web[s.SITE + "plus/config.json?test"] = (200, json.dumps({"api": PLUS}))
    web[s.SITE + "assets/backup.json?test"] = (200, json.dumps({"api": BACKUP}))
    web[PLUS + "/config"] = (200, json.dumps({"open": True, "mode": "live", "links": {k: "https://pay.example/" + k for k in s.BUY}}))
    web[BACKUP + "/config"] = (200, json.dumps({"open": True}))
    start = int(datetime(2026, 12, 24, tzinfo=z.TZ).timestamp())
    web[s.SITE + "rapport/prices.json?test"] = (200, json.dumps({"start": start, "p": [50] * 48}))
    for k, v in changes.items():
        web[{"contract": s.SITE + "contract/?test", "script": s.SITE + "check/check.js?v=1", "plus": PLUS + "/config",
             "backup": BACKUP + "/config", "prices": s.SITE + "rapport/prices.json?test", "where": s.SITE + "plus/config.json?test"}[k]] = v or (0, "")
    return web


def wrong(web):
    return [v[0] for v in s.look(NOW.date(), lambda u: web.get(u, (404, ""))).values()]


class Look(unittest.TestCase):
    def test_all_fine(self):
        self.assertEqual(wrong(site()), [])

    def test_what_breaks(self):
        for change, want in (
                ({"contract": (404, "")}, "the page /contract/ doesn’t open"),
                ({"contract": (200, "<html>half a pa")}, "the page /contract/ doesn’t open"),
                ({"script": (404, "")}, "the file check/check.js is missing"),
                ({"plus": None}, "the Plus server doesn’t answer"),
                ({"plus": (500, "")}, "the Plus server doesn’t answer"),
                ({"plus": (200, "<html>")}, "the Plus server doesn’t answer"),
                ({"plus": (200, '{"open": false}')}, "the Plus server says it is switched off"),
                ({"plus": (200, '{"open": true, "mode": "live", "links": {}}')}, "Plus can’t be bought: a payment link is missing"),
                ({"plus": (200, '{"open": true, "mode": "test", "links": {"plus_once": "https://a", "plus_month": "https://b"}}')},
                 "Plus can’t be bought: a payment link is missing"),
                ({"backup": None}, "the backup server doesn’t answer"),
                ({"where": (200, '{"api": ""}')}, "the site doesn’t know the Plus server (plus/config.json)"),
                ({"prices": (200, '{"start": 0, "p": []}')}, "the file with power prices is empty or missing"),
                ({"prices": (200, json.dumps({"start": int(datetime(2026, 12, 20, tzinfo=z.TZ).timestamp()), "p": [5] * 48}))},
                 "the power prices stop at 21 December")):
            self.assertEqual(wrong(site(**change)), [want], change)

    def test_the_whole_site_down_is_one_problem(self):
        self.assertEqual(wrong({}), ["the site doesn’t open"])

    def test_a_server_that_is_too_slow_counts_as_no_answer(self):
        with mock.patch.object(s.urllib.request, "urlopen", side_effect=TimeoutError):
            self.assertEqual(s.get("https://plus.example/config"), (0, ""))

    def test_it_only_reads_and_is_no_visitor(self):
        seen = []
        web = site()
        s.look(NOW.date(), lambda u: seen.append(u) or web[u])
        for u in seen:
            self.assertTrue("?test" in u or "?v=" in u or u.endswith("/config"), u)
            self.assertNotRegex(u, "elsewhere|pay\\.example")
        with open(os.path.join(ROOT, "sitecheck.py"), encoding="utf-8") as fh:
            self.assertNotRegex(fh.read(), r"method=|data=|z\.notify")

    def test_the_pages_exist_and_the_buttons_are_on_the_plus_page(self):
        for p in s.PAGES:
            self.assertTrue(os.path.exists(os.path.join(ROOT, "web", p, "index.html")), p)
        with open(os.path.join(ROOT, ".github/workflows/pages.yml"), encoding="utf-8") as fh:
            built = fh.read()
        for f in ("check/data.json", "rapport/pay.json", "launch.json", "plus/config.json", "assets/backup.json", "rapport/prices.json"):
            self.assertIn("site/" + f, built)


class Messages(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = os.path.join(self.dir.name, "state.json")
        self.sent, self.waits = [], []
        os.environ["NTFY_TOPIC"] = "t"
        self.addCleanup(os.environ.pop, "NTFY_TOPIC", None)

    def run_at(self, now, *webs, extra=(), fails=False):
        """webs = the site at the first, second and third look (the last one stays)."""
        looks = [0]

        def fetch(u):
            return webs[min(looks[0], len(webs) - 1)].get(u, (404, ""))

        def wait(sec):
            self.waits.append(sec)
            looks[0] += 1

        def send(topic, text, *a):
            if fails:
                raise OSError("ntfy down")
            self.sent.append(text)
        with mock.patch.object(z, "send_ntfy", send), mock.patch.dict(os.environ, {"GITHUB_OUTPUT": ""}):
            return s.main(["--state", self.path, *extra], fetch, wait, now)

    def test_once_a_day_and_quiet_when_fine(self):
        self.run_at(NOW, site())
        self.assertEqual((self.sent, self.waits), ([], []))
        self.run_at(NOW.replace(hour=9), {})           # done for today: it doesn't look
        self.assertEqual(self.sent, [])
        self.run_at(NOW.replace(day=27, hour=3), {})   # not in the night
        self.assertEqual(self.sent, [])
        self.run_at(NOW.replace(day=27), {})
        self.assertEqual(self.sent, ["⚠️ zontijd.nl has a problem: the site doesn’t open. Tried 3 times in 10 minutes."])

    def test_a_skipped_run_is_caught_an_hour_later(self):
        self.run_at(NOW, site())
        self.run_at(NOW.replace(day=27, hour=15), site(plus=None))
        self.assertEqual(len(self.sent), 1)

    def test_a_hiccup_gives_no_message(self):
        self.run_at(NOW, site(plus=None), site())
        self.run_at(NOW.replace(day=27), site(plus=None), site(plus=None), site())
        self.assertEqual(self.sent, [])

    def test_a_long_problem_is_one_message_and_one_when_it_works(self):
        self.run_at(NOW, site(plus=None))
        self.assertEqual(self.waits, [300, 300])
        for h in (9, 10, 11):
            self.run_at(NOW.replace(hour=h), site(plus=None))
        self.run_at(NOW.replace(hour=12), site())
        self.run_at(NOW.replace(hour=13), site())
        self.assertEqual(self.sent, ["⚠️ zontijd.nl has a problem: the Plus server doesn’t answer. Tried 3 times in 10 minutes.",
                                     "✅ zontijd.nl works again: the Plus server answers."])

    def test_a_second_problem_is_told_too(self):
        self.run_at(NOW, site(plus=None))
        self.run_at(NOW.replace(hour=9), site(plus=None, script=(404, "")))
        self.run_at(NOW.replace(hour=10), site(plus=None))
        self.run_at(NOW.replace(hour=11), site())
        self.assertEqual(len(self.sent), 3)
        self.assertIn("a problem: the file check/check.js is missing. ", self.sent[1])
        self.assertEqual(self.sent[2], "✅ zontijd.nl works again: the Plus server answers; the file check/check.js is there.")

    def test_a_message_that_could_not_be_sent_goes_out_next_time(self):
        with self.assertRaises(OSError):
            self.run_at(NOW, site(plus=None), fails=True)
        self.run_at(NOW.replace(hour=9), site(plus=None))
        self.assertEqual(len(self.sent), 1)

    def test_many_problems_stay_one_short_message(self):
        web = {u: r for u, r in site().items() if not re.search(r"nl/(rekening|rapport|check|jaar|vandaag|setup)/\?test", u)}
        self.run_at(NOW, web)
        self.assertEqual(len(self.sent), 1)
        self.assertIn("; and 2 more.", self.sent[0])


if __name__ == "__main__":
    unittest.main()
