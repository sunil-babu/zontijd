"""Gift years of Plus: the Worker (gift_worker_check.mjs), the setup and terminal tool, and the pages."""
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import date
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import cloud  # noqa: E402
import gift  # noqa: E402
import plus_cloud  # noqa: E402


def read(*parts):
    with open(os.path.join(HERE, *parts), encoding="utf-8") as fh:
        return fh.read()


@unittest.skipUnless(shutil.which("node"), "needs node")
class GiftWorkerTest(unittest.TestCase):
    """Each group and check is written out in gift_worker_check.mjs, with the answer it should give."""

    @classmethod
    def setUpClass(cls):
        res = subprocess.run(["node", "--no-warnings", os.path.join(HERE, "tests", "gift_worker_check.mjs"),
                              os.path.join(HERE, "plus_worker.js"), os.path.join(HERE, "backup_worker.js")],
                             capture_output=True, text=True, timeout=60)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.r = json.loads(res.stdout)

    def group(self, name):
        self.assertTrue(self.r[name])
        for check, (got, want) in self.r[name].items():
            with self.subTest(check):
                self.assertEqual(got, want)

    def test_off_until_set_up_and_free_tips_separate(self):
        self.group("off")

    def test_owner_makes_lists_and_voids_codes(self):
        self.group("owner")

    def test_typing_a_code(self):
        self.group("typing")

    def test_each_state_has_its_own_answer(self):
        self.group("answers")

    def test_new_recipient(self):
        self.group("new recipient")

    def test_two_at_the_same_moment(self):
        self.group("same moment")

    def test_retry_after_a_failed_write(self):
        self.group("retry")

    def test_every_kind_of_recipient(self):
        self.group("recipients")

    def test_gift_record_never_reaches_a_payment_service(self):
        self.group("gift record")

    def test_guessing_is_limited(self):
        self.group("guessing")

    def test_cleanup(self):
        self.group("cleanup")

    def test_device_vault_sees_the_gift(self):
        self.group("device vault")


class GiftSetupTest(unittest.TestCase):
    def run_setup(self, cfg, switch="on", codes=0):
        """gift_setup against a fake Cloudflare. Returns (exit code, output, calls, saved settings)."""
        calls = []

        def fake(token, method, path, body=None, *a, **k):
            calls.append((method, path, body))
            if "/d1/database?" in path:
                return {"result": [{"name": "zontijd-free", "uuid": "db1", "jurisdiction": "eu"}]}
            if path.endswith("/query") and "COUNT" in body["sql"]:
                return {"result": [{"results": [{"n": codes}]}]}
            return {"result": {}}
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "plus")
            cloud.save_config(cfg, path)
            box = io.StringIO()
            with mock.patch.object(plus_cloud, "CONFIG", path), mock.patch.object(cloud, "call", fake), \
                    mock.patch("getpass.getpass", return_value=""), redirect_stdout(box):
                rc = plus_cloud.gift_setup(switch)
            with open(path, encoding="utf-8") as fh:
                saved = dict(line.rstrip("\n").split("=", 1) for line in fh)
        return rc, box.getvalue(), calls, saved

    CFG = {"cf": "tok", "account": "acc", "kv": "kv1", "job": "j", "url": "https://w", "resend": "re_x"}

    @staticmethod
    def secrets_of(calls):
        return {b["name"]: b["text"] for m, p, b in calls if p.endswith("/secrets")}

    def test_on_makes_tables_keeps_every_key_and_leaves_free_tips_alone(self):
        rc, _, calls, saved = self.run_setup(self.CFG)
        self.assertEqual(rc, 0)
        sql = [b["sql"] for m, p, b in calls if p.endswith("/query")]
        for q in plus_cloud.gift_schema():
            self.assertIn(q, sql)
        upload = next(b for m, p, b in calls if m == "PUT" and p.endswith("/scripts/zontijd-plus")).decode()
        meta = json.loads(upload[upload.index("{"):upload.index("\r\n", upload.index("{"))])
        self.assertEqual({b["name"] for b in meta["bindings"]}, {"PLUS", "FREEDB"})
        self.assertEqual(set(meta["keep_bindings"]), {"secret_text", "plain_text"})
        self.assertEqual(self.secrets_of(calls), {"GIFT_KEY": saved["gift_key"], "GIFT": "on"})
        self.assertEqual({k: saved[k] for k in self.CFG}, self.CFG)
        self.assertGreater(len(saved["gift_key"]), 40)

    def test_saved_key_is_used_again(self):
        _, _, calls, saved = self.run_setup({**self.CFG, "gift_key": "old-key"}, codes=5)
        self.assertEqual((saved["gift_key"], self.secrets_of(calls)["GIFT_KEY"]), ("old-key", "old-key"))

    def test_a_lost_key_is_never_replaced(self):
        rc, text, calls, saved = self.run_setup(self.CFG, codes=5)
        self.assertEqual(rc, 1)
        self.assertIn("5 codes already", text)
        self.assertNotIn("gift_key", saved)
        self.assertEqual(self.secrets_of(calls), {})

    def test_off_and_wrong_use(self):
        _, _, calls, saved = self.run_setup(self.CFG, "off", codes=5)
        self.assertEqual(self.secrets_of(calls), {"GIFT": "off"})
        self.assertNotIn("gift_key", saved)
        self.assertEqual(self.run_setup(self.CFG, "")[0], 1)
        self.assertEqual(self.run_setup({}, "on")[0], 1)

    def test_tables_match_the_worker_and_other_setups_keep_the_switch(self):
        js, py = read("plus_worker.js"), read("plus_cloud.py")
        self.assertEqual(len(plus_cloud.gift_schema()), 4)
        self.assertTrue(all(q in js for q in plus_cloud.gift_schema()))
        # setup_plus, setup_mail, setup_free and setup_straatdeal all keep secrets (GIFT and GIFT_KEY) in place.
        self.assertEqual(py.count('"keep_bindings"'), 5)
        for part in py.split('"keep_bindings"')[1:]:
            self.assertIn("secret_text", part[:60])


class GiftToolTest(unittest.TestCase):
    BATCH = {"id": "abc123abc123", "created": 1798200000, "label": "Makelaar X & Zn", "valid_until": "2099-12-31",
             "codes": [{"num": 1, "status": "open", "code": "AAAA-BBBB-CCCC"}, {"num": 2, "status": "used", "code": "DDDD-EEEE-FFFF"}]}

    def run_tool(self, argv, answer="", batch=None):
        calls = []

        def api(base, token, method, path, body=None):
            calls.append((method, path, body))
            if path.endswith("/void"):
                return {"voided": 1}
            if path == "/api/job/gift" and method == "GET":
                return {"batches": [{**self.BATCH, "count": 2, "used": 1, "void": 0}]}
            return batch or self.BATCH
        box = io.StringIO()
        with mock.patch.dict(os.environ, {"PLUS_API": "https://w", "PLUS_JOB_TOKEN": "j"}), mock.patch.object(plus_cloud, "CONFIG", "/nowhere"), \
                mock.patch.object(plus_cloud, "api", api), mock.patch("builtins.input", return_value=answer), redirect_stdout(box):
            gift.main(argv)
        return box.getvalue(), calls

    def test_make_prints_codes_date_and_a_card_link_with_open_codes_only(self):
        text, calls = self.run_tool(["make", "--count", "2", "--from", "Makelaar X & Zn"])
        self.assertEqual(calls, [("POST", "/api/job/gift", {"count": 2, "label": "Makelaar X & Zn"})])
        self.assertIn("31-12-2099", text)
        self.assertIn("https://zontijd.nl/cadeau/kaart/#codes=AAAA-BBBB-CCCC&van=Makelaar%20X%20%26%20Zn\n", text)
        self.assertIn("DDDD-EEEE-FFFF  (used)", text)

    def test_list(self):
        self.assertIn("1 of 2 used", self.run_tool(["list"])[0])

    def test_void_asks_first(self):
        self.assertEqual([c[0] for c in self.run_tool(["void", "abc123abc123"], "no")[1]], ["GET"])
        self.assertEqual(self.run_tool(["void", "abc123abc123"], "yes")[1][-1], ("POST", "/api/job/gift/void", {"batch": "abc123abc123"}))

    def test_too_many_or_too_long_is_refused_before_calling(self):
        for argv in (["make", "--count", "51"], ["make", "--count", "0"], ["make", "--from", "x" * 61]):
            with self.assertRaises(SystemExit):
                self.run_tool(argv)


class GiftReceiptTest(unittest.TestCase):
    def test_a_gift_year_is_not_called_paid(self):
        for lang, own, paid in (("nl", "Je cadeaujaar loopt vanzelf af", "betaald"), ("en", "Your gift year ends by itself", "paid")):
            with plus_cloud.subscriber_env({"lang": lang}):
                text = plus_cloud.receipt({}, {}, date(2027, 1, 1), "plus", None, True, True)
                bought = plus_cloud.receipt({}, {}, date(2027, 1, 1), "plus", None, True)
            self.assertIn(own, text)
            self.assertNotIn(paid, text)
            self.assertNotIn("€", text)
            self.assertIn(paid, bought)


class GiftPagesTest(unittest.TestCase):
    PAGE, CARD, MINE = ("web", "cadeau", "index.html"), ("web", "cadeau", "kaart", "index.html"), ("web", "plus", "mijn", "index.html")

    def test_published_but_not_indexed_and_the_card_page_not_linked(self):
        self.assertIn(" web/cadeau ", read(".github", "workflows", "pages.yml"))
        for page in (self.PAGE, self.CARD):
            self.assertIn('name="robots" content="noindex', read(*page))
        js = read("web", "assets", "zt.js")   # the gift page is only in the footer's list of all pages, the card page nowhere
        self.assertEqual(js.count('"cadeau/"'), 1)
        self.assertNotIn('"cadeau/kaart/"', js)
        for page in (self.PAGE, self.MINE):
            self.assertNotIn("kaart/", read(*page))

    def test_both_languages(self):
        for page in (self.PAGE, self.CARD):
            html = read(*page)
            self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'))
            self.assertIn("ZT.onLang(", html)

    def test_every_answer_of_the_worker_has_a_message(self):
        html = read(*self.PAGE)
        for code in ("unknown", "used", "expired", '"void"', "bad_email", "consent", "slow_down", "has_subscription", "has_live",
                     "has_plus", "closed", "offline"):
            self.assertRegex(html, rf"\n      {code}: (b\.mailed \? )?T\(")

    def test_code_leaves_the_address_bar_before_any_other_script(self):
        for page in (self.PAGE, self.CARD):
            html = read(*page)
            self.assertLess(html.index("history.replaceState"), html.index('src="../'))

    def test_nothing_from_outside(self):
        for page in (self.PAGE, self.CARD):
            self.assertNotRegex(read(*page), r'(src|href)="(https?:)?//')
        self.assertIn("Copyright (c) 2009 Kazuhiko Arase", read("web", "assets", "licenses", "qrcode-generator-MIT.txt"))

    def test_giver_is_escaped_where_html_is_built(self):
        self.assertEqual(read(*self.MINE).count("esc(m.gift_from)"), 2)
        self.assertNotIn("innerHTML = T(", read(*self.PAGE))
        card = read(*self.CARD)
        self.assertIn("esc(from)", card)
        self.assertIn("esc(k.code)", card)

    def test_example_card_says_it_is_not_valid(self):
        card = read(*self.CARD)
        self.assertIn("VOORBEELD", card)
        self.assertIn("Voorbeeldkaart, niet geldig als cadeau", card)
        self.assertIn("@page{size:A4 landscape;margin:0}", card)


if __name__ == "__main__":
    unittest.main()
