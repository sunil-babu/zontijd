"""Book a service (booking.py + web/apparaten/vault.js booking()): the ready-to-send email when upkeep is due."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import date, datetime
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import booking  # noqa: E402
import live_surplus  # noqa: E402
import mail  # noqa: E402
import vault  # noqa: E402

NODE = shutil.which("node")
JS = os.path.join(ROOT, "web", "apparaten", "vault.js")
TODAY = date(2026, 12, 17)
HOUSE = {"address": "Teststraat 1", "postcode": "1234 AB"}

BOILER = {"id": "a1b2c3d4", "name": "Boiler", "category": "boiler", "brand": "Remeha", "model": "Tzerra Ace 28c",
          "serial": "2140XYZ", "installed": "2026-01-10", "seller": "Warmte BV, info@warmte.example",
          "history": [{"date": "2026-01-05", "kind": "service"}]}
WTW_GONE = {"id": "0000beef", "name": "WTW", "category": "ventilation", "brand": "Zehnder", "model": "ComfoAir Q350",
            "installed": "2025-07-01", "installer_status": "gone", "seller": "Lucht BV",
            "history": [{"date": "2026-06-01", "kind": "filters"}]}
WTW_BOTH = {"id": "0000cafe", "name": "Old WTW", "category": "ventilation", "date_known": "house", "about_year": "2009"}
HEAT_PUMP_LATER = {"id": "11112222", "name": "Heat pump", "category": "heat_pump", "brand": "Daikin",
                   "installed": "2026-06-01", "seller": "info@hp.example"}
DISHWASHER = {"id": "33334444", "name": "Dishwasher", "category": "dishwasher", "bought": "2025-01-01"}
DEVICES = [BOILER, WTW_GONE, WTW_BOTH, HEAT_PUMP_LATER, DISHWASHER]


def js_booking(dev, lang, house, you):
    t = {"y": TODAY.year, "m": TODAY.month, "d": TODAY.day}
    script = (f"const V=require({json.dumps(JS)});console.log(JSON.stringify(V.booking({json.dumps(dev)},"
              f"{json.dumps(t)},{json.dumps(lang)},{json.dumps(house)},{json.dumps(you)})))")
    return json.loads(subprocess.run([NODE, "-e", script], check=True, capture_output=True, text=True).stdout)


class Draft(unittest.TestCase):
    def test_boiler_due_soon(self):
        d = booking.draft(BOILER, TODAY, "nl", HOUSE)
        self.assertTrue(d["due"])
        self.assertEqual(d["to"], "info@warmte.example")
        self.assertEqual(d["subject"], "Onderhoud inplannen: Remeha Tzerra Ace 28c, serienummer 2140XYZ")
        for part in ("Beste Warmte BV,", "- Serienummer: 2140XYZ", "- Geïnstalleerd op: 10 januari 2026",
                     "- Laatste onderhoudsbeurt: 5 januari 2026", "nodig op 5 januari 2027",
                     "- Adres: Teststraat 1, 1234 AB", "garantie (tot 10 januari 2028)", "[uw naam]",
                     "[2 of 3 dagen die mij uitkomen]"):
            self.assertIn(part, d["body"])

    def test_you_fills_the_placeholders(self):
        d = booking.draft(BOILER, TODAY, "en", HOUSE, {"name": "Sam", "phone": "0612345678", "dates": "Tue 5 Jan",
                                                       "address": "Elsewhere 2"})
        self.assertIn("These days suit me: Tue 5 Jan.", d["body"])
        self.assertTrue(d["body"].endswith("Sam\n0612345678"))
        self.assertIn("- Address: Elsewhere 2", d["body"])
        self.assertNotIn("[", d["body"])

    def test_filters_only_and_installer_gone(self):
        d = booking.draft(WTW_GONE, TODAY, "nl")
        self.assertEqual(d["to"], "")
        self.assertTrue(d["subject"].startswith("Nieuwe filters: Zehnder ComfoAir Q350"))
        self.assertIn("bestaat niet meer", d["body"])
        self.assertIn("Kunt u nieuwe filters leveren?", d["body"])
        self.assertTrue(d["body"].startswith("Geachte heer, mevrouw,"))
        self.assertTrue(any("installateur-weg" in t for t in d["tips"]))

    def test_came_with_the_house_service_and_filters(self):
        d = booking.draft(WTW_BOTH, TODAY, "en")
        self.assertIn("came with the house, made around 2009", d["body"])
        self.assertIn("last time not known", d["body"])
        self.assertIn("Could you also fit new filters during the visit?", d["body"])
        self.assertTrue(any("Seller" in t for t in d["tips"]))

    def test_not_due_still_drafts_the_next_service(self):
        d = booking.draft(HEAT_PUMP_LATER, TODAY, "en")
        self.assertFalse(d["due"])
        self.assertIn("next on 1 June 2027", d["body"])
        self.assertEqual(booking.due_devices({"devices": DEVICES}, TODAY), [BOILER, WTW_GONE, WTW_BOTH])

    @unittest.skipUnless(NODE, "node not installed")
    def test_website_writes_the_same_email(self):
        for dev in DEVICES:
            for lang in ("nl", "en"):
                for house, you in (({}, {}), (HOUSE, {"name": "Sam", "dates": "ma 4 jan"})):
                    py = booking.draft(dev, TODAY, lang, house, you)
                    js = js_booking(dev, lang, house, you)
                    with self.subTest(dev=dev["id"], lang=lang, you=bool(you)):
                        self.assertEqual({k: js[k] for k in py}, py)

    @unittest.skipUnless(NODE, "node not installed")
    def test_calendar_links_back_to_the_draft(self):
        t = {"y": TODAY.year, "m": TODAY.month, "d": TODAY.day}
        script = (f"const V=require({json.dumps(JS)});console.log(V.calendar({{devices:[{json.dumps(BOILER)}]}},"
                  f"{json.dumps(t)},'nl').text)")
        text = subprocess.run([NODE, "-e", script], check=True, capture_output=True, text=True).stdout
        self.assertIn("https://zontijd.nl/apparaten/#book-a1b2c3d4", text.replace("\n ", ""))


class Phone(unittest.TestCase):
    def test_reminder_passes_due_devices(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "v.json")
            vault.save({"devices": [BOILER, DISHWASHER], "house": {}}, path)
            got = []
            vault.run_daily(datetime(2026, 12, 17, 10), {}, lambda text, due: got.append(due), path)
            self.assertEqual(got, [["a1b2c3d4"]])

    def test_tap_and_email_carry_the_draft(self):
        with mock.patch.object(vault, "load", return_value={"devices": [BOILER], "house": HOUSE}):
            text, click, mail_text = live_surplus.vault_message("🔧 Boiler is due", ["a1b2c3d4"],
                                                                "http://10.0.0.2:8765/vault", TODAY, "nl")
        self.assertEqual(click, "http://10.0.0.2:8765/vault/book/a1b2c3d4")
        self.assertIn("ready-made email", text)
        self.assertIn("Onderwerp: Onderhoud inplannen: Remeha Tzerra Ace 28c", mail_text)
        self.assertIn("Aan: info@warmte.example", mail_text)
        self.assertIn("http://10.0.0.2:8765/vault/book/a1b2c3d4", mail_text)
        self.assertEqual(live_surplus.vault_message("x", [], "u", TODAY), ("x", "u", None))

    def test_email_gets_the_long_text_ntfy_the_short(self):
        env = {"ALERTS": "both", "NTFY_TOPIC": "t", "EMAIL": "a@b.nl", "MAIL_API": "https://m", "MAIL_TOKEN": "k"}
        pinged, sent = [], []
        with mock.patch.object(mail, "send_email", side_effect=lambda s, t, g: sent.append(t) or True):
            mail.deliver("ZonTijd: your devices", "short", lambda: pinged.append(1), lambda k, d="": env.get(k, d),
                         email_text="short + draft")
        self.assertEqual((pinged, sent), ([1], ["short + draft"]))

    def test_pages(self):
        data = {"devices": [BOILER, DISHWASHER], "house": HOUSE}
        with mock.patch("dashboard.CSS", ""):
            page = booking.render_device(data, "a1b2c3d4", TODAY, "en", {"name": "Sam <b>"})
            index = booking.render_index(data, TODAY)
        self.assertIn("Booking a service: Remeha Tzerra Ace 28c", page)
        self.assertIn("Sam &lt;b&gt;", page)
        self.assertNotIn("Save proof as PDF", page)
        self.assertIn("/vault/book/a1b2c3d4", index)
        self.assertNotIn("33334444", index)
        self.assertIsNone(booking.render_device(data, "nope", TODAY))
        card = vault.device_card(BOILER, TODAY)
        self.assertIn("Service due on 5 Jan.", card)
        self.assertIn("href='/vault/book/a1b2c3d4'", card)


class Street(unittest.TestCase):
    """"Samen met de straat": the group request and the message to the neighbours."""

    def test_one_home_changes_nothing(self):
        for dev in (BOILER, WTW_GONE):
            for lang in ("nl", "en"):
                plain = booking.draft(dev, TODAY, lang, HOUSE)
                for homes in ("", "0", "1", "x", 1):
                    self.assertEqual(booking.draft(dev, TODAY, lang, HOUSE, {"homes": homes, "brands": "Remeha"}), plain)

    def test_six_homes(self):
        d = booking.draft(BOILER, TODAY, "nl", HOUSE, {"homes": "6"})
        for part in ("We zijn met 6 woningen", "alles op één dag", "[merken en types]", "Elke woning maakt zelf de afspraak"):
            self.assertIn(part, d["body"])
        self.assertNotIn("Kunt u een afspraak met mij inplannen", d["body"])
        self.assertIn("Groepsprijs voor onderhoud, 6 woningen", d["subject"])
        self.assertTrue(any("normale prijs" in t for t in d["tips"]))
        e = booking.draft(BOILER, TODAY, "en", HOUSE, {"homes": 6, "brands": "Remeha,\n Nefit"})
        for part in ("We are 6 homes", "on one day", "Brands: Remeha, Nefit."):
            self.assertIn(part, e["body"])
        self.assertIn("50 woningen", booking.draft(BOILER, TODAY, "nl", HOUSE, {"homes": "900"})["body"])

    def test_installer_gone_still_looks_for_a_new_company(self):
        d = booking.draft(dict(BOILER, installer_status="gone"), TODAY, "nl", HOUSE, {"homes": 3})
        self.assertIn("Daarom zoek ik een nieuw bedrijf", d["body"])
        self.assertIn("We zijn met 3 woningen", d["body"])
        self.assertEqual(d["to"], "")

    def test_asks_about_the_service_even_when_filters_are_due_first(self):
        d = booking.draft(WTW_GONE, TODAY, "nl", None, {"homes": 4})
        self.assertIn("onderhoudsbeurt", d["body"])
        self.assertNotIn("nieuwe filters leveren", d["body"])

    @unittest.skipUnless(NODE, "node not installed")
    def test_phone_and_website_agree(self):
        for dev in (BOILER, WTW_GONE, dict(BOILER, installer_status="gone")):
            for lang in ("nl", "en"):
                for you in ({"homes": "6"}, {"homes": "1"}, {"homes": "12", "brands": "Remeha & Nefit", "name": "Sam"}, {"homes": "99"}):
                    self.assertEqual(js_booking(dev, lang, HOUSE, you), booking.draft(dev, TODAY, lang, HOUSE, you), (lang, you))


if __name__ == "__main__":
    unittest.main()
