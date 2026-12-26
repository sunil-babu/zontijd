"""One rule for prices and yearly use on every page (web/assets/energy.js): 33 is asked about as
33 cents, use below 0 is refused, and a saved price that can't be right is not used."""

import json
import os
import re
import shutil
import subprocess
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = shutil.which("node")


def read(*p):
    with open(os.path.join(ROOT, "web", *p), encoding="utf-8") as fh:
        return fh.read()


def js(expr):
    script = (f"const P=require({json.dumps(os.path.join(ROOT, 'web/assets/energy.js'))}),"
              f"E=require({json.dumps(os.path.join(ROOT, 'web/assets/engage.js'))});console.log(JSON.stringify({expr}))")
    return json.loads(subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True).stdout)


@unittest.skipUnless(NODE, "node not installed")
class Rule(unittest.TestCase):
    def test_what_is_asked_and_what_is_refused(self):
        for kind, typed, want in (
                ("kwh", 33, 0.33), ("kwh", 27.5, 0.275), ("kwh", 0.33, None), ("kwh", 0, None), ("kwh", 1, None),
                ("kwh", 1.5, "high"), ("kwh", 3300, "high"), ("kwh", 150, "high"), ("kwh", -0.2, "neg"),
                ("gas", 145, 1.45), ("gas", 1.45, None), ("gas", 10, None), ("gas", 3300, "high"), ("gas", -1, "neg"),
                ("markup", 2, 0.02), ("markup", 0.02, None), ("markup", 0.25, "high"),
                ("net", 5, 0.05), ("net", -5, -0.05), ("net", -0.1, None), ("net", 0.6, "high"),
                ("use", -1100, "neg"), ("use", 0, None), ("use", 3300, None)):
            self.assertEqual(js(f"P.judge('{kind}',{typed})"), want, (kind, typed))
        self.assertIsNone(js("P.judge('kwh',null)"))

    def test_a_saved_price_that_cannot_be_right_is_not_used(self):
        self.assertIsNone(js("E.contractOf({type:'fixed',kwh:'33',taxIn:true},0.1)"))
        self.assertIsNone(js("E.contractOf({type:'tou',high:'0.3',low:'27',taxIn:true},0.1)"))
        self.assertEqual(js("E.contractOf({type:'fixed',kwh:'0.33',taxIn:true,gasPrice:'145'},0.1)"), {"type": "fixed", "kwh": 0.33})
        # What was saved stays as it is: only the sum skips it.
        self.assertEqual(js("(()=>{const f={type:'fixed',kwh:'33'};E.contractOf(f,0.1);return f.kwh})()"), "33")


class Pages(unittest.TestCase):
    PAGES = {"contract": "contract.js", "rekening": "rekening.js", "rapport": "index.html", "huispaspoort": "pack.js",
             "setup": "index.html", "check": "check.js", "plus": "index.html"}

    def test_every_page_that_asks_a_price_uses_the_shared_check(self):
        for page, code in self.PAGES.items():
            html, src = read(page, "index.html"), read(page, code)
            self.assertIn("assets/energy.js?v=", html, page)
            self.assertRegex(src, r"ZTEnergy\.(near|stop)\(", page)       # again just before the sum
            self.assertRegex(src, r"ZTEnergy\.(near|wrong|check)\(", page)  # and at the question

    def test_the_check_is_loaded_before_what_needs_it(self):
        for page in ("contract", "rekening", "jaar", "vandaag", "garantie"):
            html = read(page, "index.html")
            self.assertLess(html.index("assets/energy.js"), html.index("assets/engage.js"), page)

    def test_every_page_loads_the_same_version(self):
        seen = set()
        for d in os.listdir(os.path.join(ROOT, "web")):
            if os.path.isfile(os.path.join(ROOT, "web", d, "index.html")):
                seen.update(re.findall(r"assets/energy\.js\?v=(\w+)", read(d, "index.html")))
        self.assertEqual(len(seen), 1, seen)

    def test_the_words(self):
        src = read("assets", "energy.js")
        for w in ("Bedoel je ", "Do you mean ", '"Ja", "Yes"', '"Nee, aanpassen", "No, change it"',
                  "Je verbruik kan niet onder 0 zijn. Vul het getal van je rekening in.", "Your use can’t be below 0. Fill in the number from your bill."):
            self.assertIn(w, src)


if __name__ == "__main__":
    unittest.main()
