"""House passport: take over devices, the price with its date, and the backup of two browsers; plus the gift card page's text."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
NODE = shutil.which("node")


def read(*p):
    with open(os.path.join(ROOT, *p), encoding="utf-8") as f:
        return f.read()


class PassportTest(unittest.TestCase):
    @unittest.skipUnless(NODE, "node not installed")
    def test_passport_rules(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = os.path.join(tmp, "data.json")
            subprocess.run([sys.executable, os.path.join(ROOT, "web", "check_data.py"), data], check=True, capture_output=True, timeout=60)
            res = subprocess.run([NODE, os.path.join(ROOT, "tests", "passport_check.mjs"), data], capture_output=True, text=True, timeout=120)
        self.assertEqual(res.returncode, 0, res.stderr)
        cases = json.loads(res.stdout)
        self.assertGreaterEqual(len(cases), 11)
        for name, wrong in cases.items():
            with self.subTest(name):
                self.assertEqual(wrong, [])

    def test_no_price_without_a_source(self):
        js = read("web", "huispaspoort", "pack.js")
        self.assertNotRegex(js, r"\|\| (0\.27|1\.30)")
        for text in ("Gerekend met ", "Based on ", "Dat is een gewoon vast contract, prijzen van ", "That is a normal fixed contract, prices from "):
            self.assertIn(text, js)

    def test_page_loads_the_rules_first(self):
        order = re.findall(r'<script src="([^"?]+)', read("web", "huispaspoort", "index.html"))
        self.assertLess(order.index("../apparaten/vault.js"), order.index("passport.js"))
        self.assertLess(order.index("passport.js"), order.index("pack.js"))

    def test_gift_card_page_speaks_to_visitors(self):
        page = read("web", "cadeau", "kaart", "index.html")
        self.assertIn("Cadeaucodes werken nu even niet. Probeer het later opnieuw.", page)
        self.assertIn("work right now. Please try again later.", page)
        self.assertNotIn("setup_gift", page)


if __name__ == "__main__":
    unittest.main()
