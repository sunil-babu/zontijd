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

    def test_five_year_plan(self):
        terms, privacy, plus = (read("web", p, "index.html") for p in ("voorwaarden", "privacy", "plus"))
        for want in ("geen garantie en geen voorspelling voor jouw apparaat", "not a guarantee and not a prediction for your device",
                     "Ook bedragen uit het 5-jarenplan tellen niet mee.", "Amounts from the 5-year plan don't count either."):
            self.assertIn(want, terms)
        for want in ("nadenken over vervangen", "thinking about replacing", "Leeftijd en kosten van je apparaat komen niet in deze lijst.", "Your device's age and cost are never in this list."):
            self.assertIn(want, privacy)
        self.assertEqual(plus.count("5-year plan for all your devices"), 1)
        self.assertEqual(plus.count('data-l="nl"'), plus.count('data-l="en"'))

    def test_house_check(self):
        terms, privacy, plus = (read("web", p, "index.html") for p in ("voorwaarden", "privacy", "plus"))
        for want in ("De huischeck is een zelfcheck.", "The house check is a self-check.", "geen officiële keuring, geen keurmerk en geen bouwkundig rapport",
                     "not an official inspection, not a quality mark and not a survey"):
            self.assertIn(want, terms)
        for want in ("de jaarlijkse huischeck)", "the yearly house check)", "Je antwoorden van de huischeck komen niet in deze lijst.",
                     "Your house check answers are never in this list.", "We bewaren maximaal 10 jaar.", "We keep at most 10 years."):
            self.assertIn(want, privacy)
        self.assertIn('<span data-l="en">House check with certificate</span></td><td>✓</td><td>✓</td><td>✓</td>', plus)
        self.assertIn('<span data-l="en">Yearly email for the house check</span></td><td>–</td><td>✓</td><td>✓</td>', plus)
        for html in (terms, privacy, plus):
            self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'))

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
