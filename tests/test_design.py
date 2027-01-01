"""The site uses seven text sizes and spaces in steps of 8 (4 and 12 inside small parts). See the top of web/assets/zt.css."""
import glob
import os
import re
import unittest

WEB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web")
SIZES = {14, 16, 18, 22, 28, 32, 40, 48, 56}   # 32 and 48 are the phone ends of the page title (40) and the big amount (56)
SPACE = {0, 1, 4, 8, 12, 16, 24, 32, 40, 48, 56, 64, 72, 80}
# Paper (cards, print sheets), drawn pictures, and the locked dashboard page have their own sizes.
OTHER = ("kaart", "paper.css", "card.js", "qrcode.js", os.path.join("web", "live"))


def rules():
    for f in sorted(glob.glob(os.path.join(WEB, "**", "*"), recursive=True)):
        if not f.endswith((".html", ".css", ".js")) or any(o in f for o in OTHER):
            continue
        with open(f, encoding="utf-8") as fh:
            s = fh.read()
        s = re.sub(r"@media print\{(?:[^{}]|\{[^{}]*\})*\}", "", s)
        # a 200% enlarged small phone gets smaller titles on purpose
        s = re.sub(r"@media \(max-width:270px\)\{(?:[^{}]|\{[^{}]*\})*\}", "", s)
        yield os.path.relpath(f, WEB), s


class Design(unittest.TestCase):
    def test_text_sizes(self):
        for f, s in rules():
            for v in re.findall(r"(?:font-size:|font:(?:\d{3} )?)([^;}\"'`/]+)", s):
                if "--mm" in v:
                    continue
                for n in re.findall(r"([\d.]+)px", v):
                    self.assertIn(float(n), SIZES, f"{f}: text size {v}")

    def test_space(self):
        for f, s in rules():
            for v in re.findall(r"(?<![\w-])(?:padding|margin)(?:-(?:top|left|right|bottom))?:([^;}\"'`]+)|(?<![\w-])(?:row-|column-)?gap:([^;}\"'`]+)", s):
                v = v[0] or v[1]
                if "--mm" in v or re.search(r"-[\d.]|calc\(", v):   # small optical shifts and sums
                    continue
                for n in re.findall(r"(?<![\d.])([\d.]+)px", v):
                    if float(n) < 80:
                        self.assertIn(float(n), SPACE, f"{f}: space {v}")


if __name__ == "__main__":
    unittest.main()
