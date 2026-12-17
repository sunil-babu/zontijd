"""Reading type plates and invoices on /apparaten/ (web/apparaten/reader.js): the text that OCR or a PDF
gives is turned into the right suggestions (brand, model, serial, dates, seller, price, warranty)."""

import json
import os
import shutil
import subprocess
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = shutil.which("node")
JS = os.path.join(ROOT, "web", "apparaten", "reader.js")


def parse(text, kind):
    script = (f"const R=require({json.dumps(JS)});"
              f"console.log(JSON.stringify(R.parse({json.dumps(text)},{json.dumps(kind)},new Date('2026-12-17T12:00:00Z'))))")
    out = subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


@unittest.skipUnless(NODE, "node not installed")
class ReaderTest(unittest.TestCase):
    def test_bosch_plate_fd_code(self):
        r = parse("BOSCH\n\nE-Nr. SMV4HVX33E/18 FD 9812\nTyp S9KT1B\n220-240 V 50 Hz 10 A 2400 W\nMade in Germany CE", "plate")
        self.assertEqual(r["as"], "plate")
        self.assertEqual(r["fields"], {"brand": "Bosch", "model": "SMV4HVX33E/18", "made_year": "2018"})

    def test_ocr_noise_on_plate(self):
        # Real OCR output of a slightly tilted photo: a stray "?" before the serial and spaces inside it.
        r = parse("Vaillant\n\n€COTEC plus VHR NL 28-34CS/1-5\nSerial-Nr. ?118340010026169000000551 24\nBj2018 PMS3 bar Tmax 85 °C", "plate")["fields"]
        self.assertEqual(r["brand"], "Vaillant")
        self.assertEqual(r["serial"], "11834001002616900000055124")
        self.assertEqual(r["made_year"], "2018")

    def test_heat_pump_plate(self):
        r = parse("DAIKIN\nMODEL: ERGA06EV3\nSERIAL NO: J004512\nMFG DATE: 2021.06\nRefrigerant R32 1.50 kg", "photo")
        self.assertEqual(r["as"], "plate")
        self.assertEqual(r["fields"], {"brand": "Daikin", "model": "ERGA06EV3", "serial": "J004512", "made_year": "2021"})

    def test_shop_invoice(self):
        text = ("Coolblue B.V.\nWeena 664, Rotterdam\nFACTUUR\nFactuurnummer: 123456789\nFactuurdatum: 12 maart 2024\nOrderdatum: 10-03-2024\n"
                "1 Bosch Serie 4 SMV4HVX33E inbouwvaatwasser € 699,00\nSubtotaal excl. btw € 577,69\nBtw 21% € 121,31\n"
                "Totaal incl. btw € 699,00\n5 jaar garantie via Coolblue")
        r = parse(text, "invoice")
        self.assertEqual(r["fields"], {"brand": "Bosch", "model": "SMV4HVX33E", "bought": "2024-03-12", "price": "699",
                                       "seller": "Coolblue", "warranty_years": "5"})

    def test_installer_invoice(self):
        text = ("Installatiebedrijf Jansen B.V.\nDorpsstraat 1, Nieuw-Vennep\nKvK 12345678\nFACTUUR 2025-0042\nDatum: 03-09-2025\n"
                "Installatiedatum: 28-08-2025\n11x Enphase IQ8PLUS-72-2-INT micro-omvormer 2.310,00\nTotaal excl. BTW 4.132,23\n"
                "BTW 0% 0,00\nTotaal te betalen € 4.132,23\nGarantie: 25 jaar op omvormers")
        f = parse(text, "invoice")["fields"]
        self.assertEqual(f["bought"], "2025-09-03")
        self.assertEqual(f["installed"], "2025-08-28")
        self.assertEqual(f["price"], "4132,23")
        self.assertEqual(f["seller"], "Installatiebedrijf Jansen B.V.")
        self.assertEqual(f["warranty_years"], "25")
        self.assertEqual(f["model"], "IQ8PLUS-72-2-INT")

    def test_english_receipt_and_warranty_end(self):
        text = ("Order #A1234\nInvoice date: January 5, 2023\nSamsung WW90T534DAW washing machine 1 x 549.00\n"
                "Subtotal 453.72\nVAT 95.28\nTotal 549.00\nWarranty until 05-01-2028")
        f = parse(text, "file")["fields"]
        self.assertEqual(f["bought"], "2023-01-05")
        self.assertEqual(f["price"], "549")
        self.assertEqual(f["warranty_end"], "2028-01-05")
        self.assertNotIn("warranty_years", f)

    def test_plate_added_as_invoice_is_still_a_plate(self):
        r = parse("BOSCH\nE-Nr. SMV4HVX33E/18 FD 9812\n220-240 V 50 Hz 10 A\nMade in Germany CE IPX4", "invoice")
        self.assertEqual(r["as"], "plate")
        self.assertNotIn("bought", r["fields"])

    def test_future_dates_and_nothing_found(self):
        self.assertEqual(parse("Datum: 01-01-2031\nTotaal € 10,00", "invoice")["fields"].get("bought"), None)
        self.assertEqual(parse("", "plate")["fields"], {})


if __name__ == "__main__":
    unittest.main()
