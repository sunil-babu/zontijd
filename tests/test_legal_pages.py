"""The website's privacy and terms pages exist, are published, and no page loads Google Fonts."""
import glob
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


class LegalPages(unittest.TestCase):
    def test_pages_exist_in_both_languages(self):
        for page in ("privacy", "voorwaarden"):
            html = read("web", page, "index.html")
            self.assertIn('data-l="nl"', html)
            self.assertIn('data-l="en"', html)
            self.assertIn("hallo@zontijd.nl", html)

    def test_published_and_linked(self):
        pages = read(".github", "workflows", "pages.yml")
        self.assertIn("web/privacy", pages)
        self.assertIn("web/voorwaarden", pages)
        js = read("web", "assets", "zt.js")
        self.assertIn("privacy/", js)
        self.assertIn("voorwaarden/", js)

    def test_no_google_fonts(self):
        files = glob.glob(os.path.join(ROOT, "web", "**", "*.html"), recursive=True)
        files += [os.path.join(ROOT, f) for f in ("dashboard.py", "demo.py")]
        for f in files:
            with open(f, encoding="utf-8") as fh:
                self.assertNotIn("fonts.googleapis", fh.read(), f)
        self.assertTrue(os.path.exists(os.path.join(ROOT, "web", "assets", "manrope.woff2")))

    def test_no_claims_about_other_comparison_sites(self):
        html = read("web", "contract", "index.html").lower()
        self.assertNotIn("vergelijkingssite", html)
        self.assertNotIn("comparison site", html)

    def test_counting_respects_do_not_track(self):
        js = read("web", "assets", "zt.js")
        self.assertIn("globalPrivacyControl", js)
        self.assertIn("st.off || quiet", js)


if __name__ == "__main__":
    unittest.main()
