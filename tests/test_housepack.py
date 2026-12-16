"""House passport: yearly figures from logs, and the printable page built from the vault."""

import os
import sys
import unittest
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import housepack  # noqa: E402

TODAY = date(2026, 12, 16)
RATE = (0.25, 1.26, 362.45)


def hours(days: int, per_hour: float, end: date = TODAY) -> dict:
    start = datetime.combine(end - timedelta(days=days), datetime.min.time())
    return {start + timedelta(hours=k): per_hour for k in range(days * 24)}


def vault_data():
    return {"house": {"address": "Teststraat 1", "postcode": "1234 AB", "energy_label": "B", "built": "1999"},
            "devices": [
                {"id": "b1", "name": "Boiler", "category": "boiler", "brand": "Remeha", "model": "Tzerra Ace",
                 "serial": "SN<123>", "installed": "2026-03-01", "price": "2100",
                 "history": [{"date": "2026-11-20", "kind": "service", "what": "Yearly check", "cost": "95"}],
                 "files": [{"kind": "invoice", "name": "inv.pdf", "added": "2026-03-02"}]},
                {"id": "c1", "name": "Charger", "category": "ev_charger", "brand": "Zaptec", "model": "Zaptec Go",
                 "installed": "2025-01-10",
                 "history": [], "files": []},
                {"id": "m1", "name": "Micros", "category": "solar_inverter", "brand": "Enphase",
                 "extra": {"count": 11}, "history": [], "files": []},
                {"id": "o1", "name": "Old fridge", "category": "fridge", "bought": "2019-05-01", "history": [],
                 "files": []},
            ]}


class YearTotal(unittest.TestCase):
    def test_full_year_is_summed(self):
        total, days = housepack.year_total(hours(365, 0.5), TODAY)
        self.assertEqual(days, 365)
        self.assertAlmostEqual(total, 365 * 24 * 0.5)

    def test_short_period_is_scaled_evenly(self):
        total, days = housepack.year_total(hours(30, 1.0), TODAY)
        self.assertEqual(days, 30)
        self.assertAlmostEqual(total, 30 * 24 * 365 / 30)

    def test_winter_solar_scales_by_season(self):
        # 30 December-ish days of solar must scale up far more than evenly (dark months are a small share)
        even = housepack.year_total(hours(30, 0.1), TODAY)[0]
        seasonal = housepack.year_total(hours(30, 0.1), TODAY, seasonal=True)[0]
        self.assertGreater(seasonal, even * 2)

    def test_too_little_data(self):
        self.assertIsNone(housepack.year_total(hours(5, 1.0), TODAY))
        self.assertIsNone(housepack.year_total({}, TODAY))


class Page(unittest.TestCase):
    def setUp(self):
        self.en = {"solar": (3900.0, "measured", 365), "import": (2500.0, "est", 40),
                   "export": (2000.0, "measured", 360), "gas": (700.0, "weather", 300)}

    def test_dutch_page(self):
        page = housepack.render(vault_data(), TODAY, self.en, RATE)
        self.assertIn("<html lang='nl'>", page)
        self.assertIn("Huispaspoort", page)
        self.assertIn("Teststraat 1, 1234 AB", page)
        self.assertIn("Energielabel <b>B</b>", page)
        self.assertIn("3.900", page)                      # Dutch thousands
        self.assertIn("schatting uit 40 dagen meting", page)
        self.assertIn("1 mrt 2028", page)                 # boiler: 2 years from install
        self.assertIn("standaard van de fabrikant", page)  # Zaptec 5 years
        self.assertIn("verlopen", page)                   # old fridge
        self.assertIn("SN&lt;123&gt;", page)              # escaped
        self.assertIn("Onderhoud: Yearly check", page)
        self.assertIn("factuur", page)
        self.assertIn("20 nov 2027", page)                # next boiler service, 12 months after the last
        # total use = import - export + solar; costs = 2500*0.25 and 700*1.26 + fixed
        self.assertIn("4.400 kWh", page)
        self.assertIn("11 micro-omvormers", page)
        self.assertIn(">Zaptec Go<", page)
        self.assertNotIn("Zaptec Zaptec", page)
        self.assertIn("€625", page)
        self.assertIn("€1.244", page)

    def test_prices_hidden_unless_asked(self):
        page = housepack.render(vault_data(), TODAY, self.en, RATE)
        self.assertNotIn("€2100", page)
        self.assertNotIn("€95", page)
        page = housepack.render(vault_data(), TODAY, self.en, RATE, prices=True)
        self.assertIn("€2100", page)
        self.assertIn("€95", page)

    def test_english_and_empty(self):
        page = housepack.render({"devices": []}, TODAY, {"solar": None, "import": None, "export": None, "gas": None},
                                RATE, lang="en")
        self.assertIn("House passport", page)
        self.assertIn("not known yet", page)
        self.assertIn("Nothing logged yet.", page)
        self.assertIn("/vault/pack?lang=nl", page)

    def test_file_version_has_no_phone_links(self):
        page = housepack.render(vault_data(), TODAY, self.en, RATE, local=False)
        self.assertNotIn("href='/vault'", page)


if __name__ == "__main__":
    unittest.main()
