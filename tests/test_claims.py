"""Warranty claim helper (claims.py)."""

import os
import sys
import unittest
from datetime import date, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import claims  # noqa: E402
import panels  # noqa: E402

SERIALS = [f"48201234{i:04d}" for i in range(1, 12)]
TODAY = date(2026, 12, 16)


def history(weak_from: int | None = None, silent_from: int | None = None, n: int = 25) -> dict:
    days = []
    for i in range(n):
        d = TODAY - timedelta(days=n - 1 - i)
        ratio, kwh = {}, {}
        for j, s in enumerate(SERIALS):
            r = 0.97 if j == 6 else 1.0
            if j == 6 and weak_from is not None and i >= weak_from:
                r = 0.6
            if j == 6 and silent_from is not None and i >= silent_from:
                r = 0.0
            ratio[s] = r
            kwh[s] = round(0.8 * r, 3)
        days.append({"date": d.isoformat(), "ratio": ratio, "kwh": kwh})
    return {"days": days}


VAULT = {"house": {"address": "Teststraat 1", "postcode": "1234 AB"},
         "devices": [{"id": "inv", "name": "Enphase microinverters (11×)", "category": "solar_inverter",
                      "brand": "Enphase", "model": "IQ8PLUS-72-2-INT", "serial": ", ".join(SERIALS),
                      "installed": "2023-03-12", "seller": "Zon BV <info@zonbv.example>", "source": "Enphase",
                      "files": [{"name": "factuur.pdf", "kind": "invoice", "added": "2023-03-12"}]},
                     {"id": "dw", "name": "Dishwasher", "category": "dishwasher", "brand": "Bosch",
                      "model": "SMV4", "serial": "FD9901", "bought": "2020-01-10"}]}


class Weak(unittest.TestCase):
    def setUp(self):
        os.environ.pop("PANEL_NAMES", None)
        os.environ.pop("PANEL_DROP", None)

    def test_normal_roof_has_no_claims(self):
        self.assertEqual(claims.weak_panels(history()), [])

    def test_weak_panel_found_with_start_and_loss(self):
        w = claims.weak_panels(history(weak_from=18))
        self.assertEqual(len(w), 1)
        p = w[0]
        self.assertEqual((p["id"], p["kind"], p["days_bad"], p["others"]), (SERIALS[6], "weak", 7, 10))
        self.assertEqual(p["since"], TODAY - timedelta(days=6))
        self.assertAlmostEqual(p["less"], 1 - 0.6 / 0.97, places=3)
        self.assertAlmostEqual(p["lost_kwh"], round(7 * (0.97 * 0.8 - 0.48), 1), places=1)

    def test_panel_weak_for_weeks_still_listed(self):
        p = claims.weak_panels(history(weak_from=18, n=40))[0]
        self.assertEqual((p["days_bad"], round(p["normal"], 2)), (22, 0.97))

    def test_silent_panel_found_from_day_one(self):
        p = claims.weak_panels(history(silent_from=23))[0]
        self.assertEqual((p["kind"], p["days_bad"]), ("silent", 2))

    def test_short_dip_is_not_a_claim(self):
        self.assertEqual(claims.weak_panels(history(weak_from=23)), [])

    def test_csv_has_every_panel(self):
        text = claims.panels_csv(history())
        self.assertEqual(len(text.strip().splitlines()), 26)
        self.assertIn("0.800", text.splitlines()[1])


class Email(unittest.TestCase):
    def test_enphase_panel_claim_nl(self):
        p = claims.weak_panels(history(weak_from=18))[0]
        dev = claims.device_for_panel(VAULT, p["id"])
        self.assertEqual(dev["id"], "inv")
        d = claims.draft(dev, TODAY, "nl", panel=p, house=VAULT["house"])
        self.assertEqual(d["to"], "info@zonbv.example")
        self.assertIn(SERIALS[6], d["subject"])
        self.assertIn("38% minder", d["subject"])
        self.assertIn("Beste Zon BV,", d["body"])
        self.assertIn("12 maart 2023", d["body"])
        self.assertIn("RMA", d["body"])
        self.assertIn("Teststraat 1, 1234 AB", d["body"])
        self.assertIn("factuur zit in de bijlage", d["body"])
        self.assertNotIn(SERIALS[0], d["body"])          # only the faulty microinverter, not all 11
        self.assertTrue(any("standaardgarantie van het merk" in t for t in d["tips"]))   # not from papers

    def test_expired_device_uses_legal_guarantee_en(self):
        d = claims.draft(VAULT["devices"][1], TODAY, "en", fault="Error E24, does not drain", since="2026-12-01")
        self.assertIn("7:17", d["body"])
        self.assertIn("Since 1 December 2026: Error E24, does not drain.", d["body"])
        self.assertIn("Dear Sir or Madam,", d["body"])
        self.assertNotIn("RMA", d["body"])
        self.assertEqual(d["to"], "")

    def test_installer_gone_writes_to_the_maker(self):
        dev = dict(VAULT["devices"][0], installer_status="gone")
        d = claims.draft(dev, TODAY, "nl", fault="omvormer 3 geeft niets")
        self.assertTrue(d["body"].startswith("Beste klantenservice van Enphase,"))
        self.assertIn("De installateur (Zon BV) bestaat niet meer", d["body"])
        self.assertIn("erkende installateur", d["body"])
        self.assertEqual(d["to"], "")                     # not the old installer's address
        self.assertTrue(any("installateur-weg" in t for t in d["tips"]))
        old = dict(VAULT["devices"][1], installer_status="gone")
        e = claims.draft(old, TODAY, "en", fault="E24")
        self.assertIn("goodwill", e["body"])
        self.assertNotIn("7:17", e["body"])               # the legal guarantee is against the seller, not the maker

    def test_mailto_is_encoded(self):
        link = claims.mailto({"to": "a@b.nl", "subject": "A & B", "body": "x\ny"})
        self.assertTrue(link.startswith("mailto:a@b.nl?subject=A%20%26%20B&body=x%0Ay"))


class Pages(unittest.TestCase):
    def test_pages_render(self):
        st = history(weak_from=18)
        idx = claims.render_index(VAULT, st, TODAY)
        self.assertIn("/claim/panel/" + SERIALS[6], idx)
        self.assertIn("/claim/dw", idx)
        pg = claims.render_panel(VAULT, st, SERIALS[6], TODAY, "nl")
        self.assertIn("<svg", pg)
        self.assertIn("/vault/file/inv/factuur.pdf", pg)
        self.assertIsNone(claims.render_panel(VAULT, st, SERIALS[0], TODAY))
        dev = claims.render_device(VAULT, "dw", TODAY, "en", "<b>x</b>", "")
        self.assertIn("&lt;b&gt;x&lt;/b&gt;", dev)
        self.assertIsNone(claims.render_device(VAULT, "nope", TODAY))

    def test_empty_states(self):
        self.assertIn("No panel data yet", claims.render_index({"devices": []}, {}, TODAY))


class CloseDay(unittest.TestCase):
    def test_close_day_stores_kwh(self):
        st = {"today": {"date": "2026-12-16", "n": 10, "sum": {"a": 4000.0, "b": 2000.0, "c": 4000.0}}}
        with mock.patch.dict(os.environ, {}, clear=False):
            row = panels.close_day(st)
        self.assertEqual(row["kwh"], {"a": 1.0, "b": 0.5, "c": 1.0})


if __name__ == "__main__":
    unittest.main()
