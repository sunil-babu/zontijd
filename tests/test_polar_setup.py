"""polar_setup.py: products, checkout links and the webhook are made once and reused on a second run."""

import os
import sys
import unittest
from contextlib import redirect_stdout
from io import StringIO

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import polar_setup  # noqa: E402


class FakePolar(polar_setup.Polar):
    def __init__(self):
        super().__init__("polar_oat_x", "sandbox")
        self.products, self.links, self.hooks, self.calls, self.n = [], [], [], [], 0

    def _id(self):
        self.n += 1
        return f"id-{self.n}"

    def __call__(self, method, path, body=None):
        self.calls.append(f"{method} {path.split('?')[0]}")
        if method == "GET":
            items = {"/products/": self.products, "/checkout-links/": self.links, "/webhooks/endpoints": self.hooks}[path.split("?")[0]]
            return {"items": [i for i in items if not i.get("is_archived")], "pagination": {"max_page": 1}}
        if method == "POST" and path == "/products/":
            p = {**body, "id": self._id(), "prices": [{**body["prices"][0], "is_archived": False}]}
            self.products.append(p)
            return p
        if method == "PATCH" and path.startswith("/products/"):
            next(p for p in self.products if p["id"] == path.split("/")[2]).update(body)
            return {}
        if method == "POST" and path == "/checkout-links/":
            cl = {**body, "id": self._id(), "url": f"https://sandbox-api.polar.sh/v1/checkout-links/x{self.n}/redirect",
                  "products": [{"id": pid} for pid in body["products"]]}
            self.links.append(cl)
            return cl
        if method == "DELETE" and path.startswith("/checkout-links/"):
            self.links = [cl for cl in self.links if cl["id"] != path.split("/")[2]]
            return {}
        if method == "POST" and path == "/webhooks/endpoints":
            wh = {**body, "id": self._id(), "secret": f"whsec_{self.n}"}
            self.hooks.append(wh)
            return wh
        if method == "DELETE" and path.startswith("/webhooks/endpoints/"):
            self.hooks = [w for w in self.hooks if w["id"] != path.split("/")[3]]
            return {}
        raise AssertionError(f"unexpected {method} {path}")


class PolarSetupTest(unittest.TestCase):
    def run_plus(self, fake):
        with redirect_stdout(StringIO()):
            products = polar_setup.ensure_products(fake, polar_setup.PLUS)
            links = polar_setup.ensure_links(fake, products, "https://zontijd.nl/plus/mijn/?session_id={CHECKOUT_ID}")
            secret = polar_setup.ensure_webhook(fake, "https://w.example/polar")
        return products, links, secret

    def test_second_run_reuses_everything_but_the_webhook(self):
        fake = FakePolar()
        p1, l1, s1 = self.run_plus(fake)
        self.assertEqual(sorted(p1), sorted(k for k, *_ in polar_setup.PLUS))
        p2, l2, s2 = self.run_plus(fake)
        self.assertEqual(p1, p2)
        self.assertEqual(l1, l2)
        self.assertNotEqual(s1, s2)           # a webhook secret can't be read back: fresh one
        self.assertEqual(len(fake.hooks), 1)

    def test_year_pass_is_one_time_and_prices_include_vat(self):
        fake = FakePolar()
        self.run_plus(fake)
        once = [p for p in fake.products if p["metadata"]["zontijd"].endswith("_once")]
        self.assertEqual(len(once), 2)
        self.assertTrue(all(p["recurring_interval"] is None for p in once))
        self.assertTrue(all(p["prices"][0]["tax_behavior"] == "inclusive" and p["prices"][0]["price_currency"] == "eur"
                            for p in fake.products))
        self.assertTrue(all(cl["metadata"]["zontijd"] for cl in fake.links))

    def test_new_price_archives_the_old_product_and_link(self):
        fake = FakePolar()
        with redirect_stdout(StringIO()):
            a = polar_setup.ensure_products(fake, [polar_setup.REPORT])
            la = polar_setup.ensure_links(fake, a, "https://zontijd.nl/rapport/?paid=w")
            b = polar_setup.ensure_products(fake, [("report", "ZonTijd 2027-rapport", 1499, None, "x")])
            lb = polar_setup.ensure_links(fake, b, "https://zontijd.nl/rapport/?paid=w")
        self.assertNotEqual(a["report"], b["report"])
        self.assertTrue(next(p for p in fake.products if p["id"] == a["report"])["is_archived"])
        self.assertNotEqual(la, lb)
        self.assertEqual(len(fake.links), 1)


if __name__ == "__main__":
    unittest.main()
