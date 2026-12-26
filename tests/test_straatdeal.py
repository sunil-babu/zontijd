"""Straatdeal: the Worker (street_worker_check.mjs), the page (street_page_check.cjs), the owner's tool and the setup."""
import csv
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.error
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "tests"))
import cloud  # noqa: E402
import plus_cloud  # noqa: E402
import straatdeal  # noqa: E402
from test_easy import has_browser  # noqa: E402

NODE = shutil.which("node")


def read(*parts):
    with open(os.path.join(HERE, *parts), encoding="utf-8") as fh:
        return fh.read()


class Checks(unittest.TestCase):
    def compare(self, script, *args):
        res = subprocess.run([NODE, "--no-warnings", os.path.join(HERE, "tests", script), *args], capture_output=True, text=True, timeout=180)
        self.assertEqual(res.returncode, 0, res.stderr)
        return json.loads(res.stdout)

    @unittest.skipUnless(NODE, "needs node")
    def test_worker(self):
        groups = self.compare("street_worker_check.mjs", os.path.join(HERE, "plus_worker.js"))
        self.assertGreater(sum(map(len, groups.values())), 90)
        for name, checks in groups.items():
            for check, (got, want) in checks.items():
                with self.subTest(f"{name}: {check}"):
                    self.assertEqual(got, want)

    @unittest.skipUnless(has_browser(), "node with Playwright and Chromium not installed")
    def test_page(self):
        for check, (got, want) in self.compare("street_page_check.cjs", HERE).items():
            with self.subTest(check):
                self.assertEqual(got, want)


class Tool(unittest.TestCase):
    DEAL = {"id": "d2d2d2", "service": "goot", "contractor": "Voorbeeld Goten", "status": "open", "valid_until": "2099-12-31", "min_homes": 3, "fee": 500}

    def run_tool(self, argv, answers=(), replies=None, error=None):
        calls, typed = [], iter(answers)

        def api(base, token, method, path, body=None):
            calls.append((method, path.replace("/api/job/street", ""), body))
            if error:
                raise urllib.error.HTTPError("u", error[0], "", None, io.BytesIO(json.dumps(error[1]).encode()))
            return (replies or {})[path.replace("/api/job/street", "")]
        box, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {"PLUS_API": "https://w", "PLUS_JOB_TOKEN": "j"}), mock.patch.object(plus_cloud, "CONFIG", "/nowhere"), \
                mock.patch.object(plus_cloud, "api", api), mock.patch("builtins.input", lambda q="": next(typed)), redirect_stdout(box), redirect_stderr(err):
            code = straatdeal.main(argv)
        return code, box.getvalue(), calls

    def test_amounts(self):
        self.assertEqual([straatdeal.cents(x) for x in ("89", "69,50", "€ 69.5", "0")], [8900, 6950, 6950, 0])
        for bad in ("", "-5", "1.234,00", "abc"):
            self.assertRaises(ValueError, straatdeal.cents, bad)
        self.assertEqual([straatdeal.euro(8900), straatdeal.euro(6950)], ["€89", "€69.50"])

    def test_add_asks_again_and_never_claims_a_check(self):
        answers = ["dak", "goot", "Voorbeeld Goten", "06 00000000", "123", "12345678", "", "215", "2151, 2152", "75", "89", "59", "89", "75", "59",
                   "", "", "", "", "", "30-06-2099", "2099-06-30", "", "yes"]
        _, text, calls = self.run_tool(["add"], answers, {"/deal": {"deal": self.DEAL}})
        d = calls[0][2]
        self.assertEqual((d["service"], d["kvk"], d["area"], d["p1"], d["p3"], d["p6"], d["checked"], d["fee"], d["min_homes"]),
                         ("goot", "12345678", ["2151", "2152"], 8900, 7500, 5900, None, 0, 3))
        self.assertIn("will NOT say that you checked him", text)

    def test_nothing_is_sent_without_yes(self):
        for argv in (["date", "abcdef", "2099-01-01"], ["close", "abcdef"]):
            self.assertEqual(self.run_tool(argv, [""])[2], [])

    def test_date_sends_the_rest_of_the_mails(self):
        mail = lambda sent, left: {"sent": sent, "failed": 0, "left": left}   # noqa: E731
        _, text, calls = self.run_tool(["date", "abcdef", "2099-01-01", "--time", "09:00-13:00"], ["yes"],
                                       {"/date": {"homes": 14, "price": 5900, "mail": mail(10, 4)}, "/run": {"mail": mail(4, 0)}})
        self.assertEqual([c[1] for c in calls], ["/date", "/run"])
        self.assertIn("14 homes, €59 each.\n14 mails sent.", text)

    def test_messages_say_what_to_do(self):
        for body, words in (({"error": "too_few", "homes": 2, "min_homes": 3}, "Only 2 homes"), ({"error": "street_off"}, "setup_straatdeal.sh"),
                            ({"error": "bad_day", "answer_by": "2099-01-05", "valid_until": "2099-02-01"}, "after 05-01-2099")):
            with self.assertRaises(SystemExit) as got:
                self.run_tool(["date", "abcdef", "2099-01-01"], ["yes"], error=(409, body))
            self.assertIn(words, str(got.exception))

    def test_export_is_private_and_has_no_formulas(self):
        homes = [{"name": "=HYPERLINK(1)", "postcode": "2151AB", "nr": "1", "email": "a@example.nl", "phone": "+31 6 1234", "message": ""},
                 {"name": "Bakker", "postcode": "2151AB", "nr": "1", "email": "b@example.nl", "phone": "", "message": "12 panelen; plat dak"}]
        with tempfile.TemporaryDirectory() as tmp:
            old = os.getcwd()
            os.chdir(tmp)
            try:
                _, text, _ = self.run_tool(["export", "abcdef"], replies={"/export?group=abcdef": {"group": {"id": "abcdef", "day": "2099-01-01", "price": 5900}, "deal": self.DEAL, "homes": homes}})
                self.assertEqual(os.stat("straatdeal-abcdef.csv").st_mode & 0o777, 0o600)
                with open("straatdeal-abcdef.csv", encoding="utf-8-sig", newline="") as fh:
                    rows = list(csv.reader(fh, delimiter=";"))
            finally:
                os.chdir(old)
        self.assertEqual(rows[1][2:4], ["'=HYPERLINK(1)", "+31 6 1234"])
        self.assertEqual(rows[2][5], "12 panelen; plat dak")
        self.assertIn("1 homes on", text)
        self.assertNotIn("Bakker", text)
        self.assertIn("straatdeal-*.csv", read(".gitignore"))

    def test_done_says_what_to_invoice(self):
        self.assertIn("To invoice: 5 x €5 = €25", self.run_tool(["done", "abcdef", "--homes", "5"], replies={"/done": {"homes": 5, "fee": 500, "total": 2500}})[1])

    def test_daily_is_quiet_when_off_and_prints_numbers_only(self):
        for status in (404, 503):
            self.assertEqual(self.run_tool(["daily"], error=(status, {}))[:2], (0, "Straatdeal: off\n"))
        self.assertEqual(self.run_tool(["daily"], error=(502, {}))[0], 1)
        run = {"/run": {"set": 1, "changed": 0, "off": 0, "more": False, "mail": {"sent": 3, "failed": 0, "left": 0}}}
        self.assertEqual(self.run_tool(["daily"], replies=run)[1], "Straatdeal: 1 set, 0 asked again, 0 without enough homes, 3 mails sent, 0 waiting\n")


class Setup(unittest.TestCase):
    CFG = {"cf": "t", "account": "acc", "kv": "kv1", "job": "j", "gift_key": "keep-me"}

    def run_setup(self, switch, cfg=None, answer="yes", where="eu"):
        calls = []

        def call(cf, method, path, body=None, ctype=None):
            calls.append((method, path, body))
            if "/d1/database?name=" in path:
                return {"result": [{"name": plus_cloud.FREE_DB, "uuid": "db1", "jurisdiction": where}]}
            return {"result": {}}
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "cfg")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write("".join(f"{k}={v}\n" for k, v in (self.CFG if cfg is None else cfg).items()))
            with mock.patch.object(plus_cloud, "CONFIG", path), mock.patch.object(cloud, "call", call), mock.patch("getpass.getpass", return_value=""), \
                    mock.patch("builtins.input", return_value=answer), redirect_stdout(io.StringIO()) as box:
                code = plus_cloud.main(["street-setup", switch])
        return code, box.getvalue(), {b["name"]: b["text"] for _, p, b in calls if p.endswith("/secrets")}, calls

    def test_the_switch(self):
        for s in ("test", "on", "off"):
            code, _, secrets, calls = self.run_setup(s)
            self.assertEqual((code, secrets), (0, {"STREET": s}))
            self.assertEqual(sum("street_" in str(b) for _, p, b in calls if p.endswith("/query")), len(plus_cloud.street_schema()))
        self.assertEqual(self.run_setup("")[0], 1)
        self.assertEqual(self.run_setup("test", {})[0], 1)

    def test_on_asks_for_the_texts_and_for_a_european_database(self):
        self.assertEqual(self.run_setup("on", answer="")[2], {})
        self.assertEqual(self.run_setup("test", where="WEUR")[2], {})


class Page(unittest.TestCase):
    def test_not_in_search_engines_and_published(self):
        html = read("web", "straatdeal", "index.html")
        self.assertIn('name="robots" content="noindex"', html)
        self.assertIn(" web/straatdeal ", read(".github", "workflows", "pages.yml"))
        self.assertIn("python straatdeal.py daily", read(".github", "workflows", "plus.yml"))

    def test_same_prices_steps_and_services_on_the_page_and_the_server(self):
        js, worker = read("web", "straatdeal", "straatdeal.js"), read("plus_worker.js")
        self.assertIn('n >= 6 ? "p6" : n >= 3 ? "p3" : "p1"', js)
        self.assertIn('n >= 6 ? "p6" : n >= 3 ? "p3" : "p1"', worker)
        names = r'(panel|goot|raam|combi): \["([^"]+)", "([^"]+)"\]'
        self.assertEqual(sorted(set(re.findall(names, js))), sorted(set(re.findall(names, worker))))
        self.assertEqual({n for n, _, _ in re.findall(names, js)}, set(straatdeal.SERVICES))

    def test_terms_and_privacy_tell_about_it(self):
        terms, privacy = read("web", "voorwaarden", "index.html"), read("web", "privacy", "index.html")
        for html in (terms, privacy):
            nl, en = html.split('<div data-l="en">')
            self.assertIn('<h2 id="straatdeal">', nl)
            self.assertIn('<h2 id="straatdeal-en">', en)
        for want in ("ZonTijd is daar geen partij bij en voert het werk niet uit", "ZonTijd is not a party to it and doesn’t do the work", "Dan staat dat bij de deal.", "Then the deal says so."):
            self.assertIn(want, terms)
        js = read("web", "straatdeal", "straatdeal.js")
        for page in ("voorwaarden", "privacy"):
            for anchor in ("straatdeal", "straatdeal-en"):
                self.assertIn(f'../{page}/#{anchor}"', js)
        # The periods in the texts are the ones the Worker uses.
        worker = read("plus_worker.js")
        for name, days, text in (("PENDING", 7, "na 7 dagen"), ("KEEP", 60, "60 dagen na het werk"), ("WAIT", 60, "")):
            self.assertIn(f"const STREET_{name}_DAYS = {days};", worker)
            self.assertIn(text, privacy)
        self.assertIn("stopt na 60 dagen", terms)

    def test_no_made_up_offers_or_counts(self):
        for f in ("index.html", "straatdeal.js"):
            self.assertNotRegex(read("web", "straatdeal", f), r"€ ?\d|\d+ (van|of) \d+ (buren|neighbours)")


if __name__ == "__main__":
    unittest.main()
