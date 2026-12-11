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


if __name__ == "__main__":
    unittest.main()
