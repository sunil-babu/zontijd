"""creem_setup.py: products are made once and reused on a second run; links carry the product key."""

import os
import sys
import unittest
from contextlib import redirect_stdout
from io import StringIO

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import creem_setup  # noqa: E402


class FakeCreem(creem_setup.Creem):
    def __init__(self, key="creem_test_x"):
        super().__init__(key, creem_setup.mode_of(key))
        self.items, self.n = [], 0

    def __call__(self, method, path, body=None):
        if method == "GET" and path.startswith("/products/search"):
            return {"items": list(self.items), "pagination": {"next_page": None}}
        if method == "POST" and path == "/discounts":
            self.discounts = getattr(self, "discounts", {})
            self.discounts[body["external_id"]] = body
            return {**body, "id": "dis_" + body["code"]}
        if method == "POST" and path == "/products":
            self.n += 1
            p = {**body, "id": f"prod_{self.n}", "status": "active", "mode": self.mode,
                 "product_url": f"https://www.creem.io/test/payment/prod_{self.n}"}
            self.items.append(p)
            return p
        raise AssertionError(f"unexpected {method} {path}")


class CreemSetupTest(unittest.TestCase):
    def test_modes_from_key(self):
        self.assertEqual(creem_setup.mode_of("creem_test_abc"), "test")
        self.assertEqual(creem_setup.mode_of("creem_abctestxyz"), "live")

    def test_second_run_reuses_products(self):
        fake = FakeCreem()
        with redirect_stdout(StringIO()):
            a = creem_setup.ensure_products(fake, creem_setup.PLUS, "https://zontijd.nl/plus/mijn/")
            b = creem_setup.ensure_products(fake, creem_setup.PLUS, "https://zontijd.nl/plus/mijn/")
        self.assertEqual({k: p["id"] for k, p in a.items()}, {k: p["id"] for k, p in b.items()})
        self.assertEqual(len(fake.items), 6)

    def test_year_pass_is_one_time_and_prices_include_vat(self):
        fake = FakeCreem()
        with redirect_stdout(StringIO()):
            creem_setup.ensure_products(fake, creem_setup.PLUS, "https://zontijd.nl/plus/mijn/")
        once = [p for p in fake.items if "1 jaar" in p["name"]]
        self.assertEqual(len(once), 2)
        self.assertTrue(all(p["billing_type"] == "onetime" and "billing_period" not in p for p in once))
        self.assertTrue(all(p["tax_mode"] == "inclusive" and p["currency"] == "EUR" for p in fake.items))

    def test_links_carry_the_key(self):
        link = creem_setup.link_of({"product_url": "https://www.creem.io/payment/prod_1"}, "plus_once")
        self.assertEqual(link, "https://www.creem.io/payment/prod_1?metadata%5Bzontijd%5D=plus_once")

    def test_new_report_word_makes_a_new_product(self):
        fake = FakeCreem()
        with redirect_stdout(StringIO()):
            a = creem_setup.ensure_products(fake, [creem_setup.REPORT], "https://zontijd.nl/rapport/?paid=a")
            b = creem_setup.ensure_products(fake, [creem_setup.REPORT], "https://zontijd.nl/rapport/?paid=b")
        self.assertNotEqual(a["report"]["id"], b["report"]["id"])
        self.assertEqual(a["report"]["price"], 999)


class LaunchOfferTest(unittest.TestCase):
    def test_codes_match_the_website(self):
        import json
        with open(os.path.join(HERE, "web", "launch.json"), encoding="utf-8") as fh:
            c = json.load(fh)
        self.assertEqual(c["pct"], 30)
        self.assertEqual(set(c["codes"]), {"report", "subs", "once"})

    def test_setup_makes_the_discounts_while_the_offer_runs(self):
        from unittest import mock
        fake = FakeCreem()
        offer = {"pct": 30, "until": "2099-01-31", "codes": {"report": "RAPPORT30", "subs": "PLUS30", "once": "JAAR30"}}
        with mock.patch.object(creem_setup, "launch", return_value=offer), redirect_stdout(StringIO()):
            prods = creem_setup.ensure_products(fake, creem_setup.PLUS, "https://zontijd.nl/plus/mijn/")
            creem_setup.ensure_discount(fake, "subs", [p["id"] for k, p in prods.items() if not k.endswith("_once")], months=12)
            creem_setup.ensure_discount(fake, "once", [p["id"] for k, p in prods.items() if k.endswith("_once")])
            creem_setup.ensure_discount(fake, "subs", [p["id"] for k, p in prods.items() if not k.endswith("_once")], months=12)
        subs, once = fake.discounts["zontijd-launch-subs"], fake.discounts["zontijd-launch-once"]
        self.assertEqual(len(fake.discounts), 2)                  # second run upserts, no duplicate
        self.assertEqual((subs["code"], subs["duration"], subs["duration_in_months"]), ("PLUS30", "repeating", 12))
        self.assertEqual(len(subs["applies_to_products"]), 4)
        self.assertEqual((once["code"], once["duration"], len(once["applies_to_products"])), ("JAAR30", "once", 2))
        self.assertEqual(once["expiry_date"], "2099-01-31T22:59:59Z")

    def test_no_discount_after_the_end_date(self):
        from unittest import mock
        with mock.patch.object(creem_setup, "launch", return_value=None):
            self.assertIsNone(creem_setup.ensure_discount(FakeCreem(), "report", ["prod_1"]))


if __name__ == "__main__":
    unittest.main()
