"""The contract check (zontijd.nl/contract/): reading a yearly energy bill (web/assets/bill.js) and the
Plus heads-ups that come with it (plus_cloud.contract_alerts). All bills here are made up."""

import json
import os
import shutil
import subprocess
import unittest
from datetime import date

import plus_cloud

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = shutil.which("node")
BILL = os.path.join(ROOT, "web", "assets", "bill.js")
REPORT = os.path.join(ROOT, "web", "rapport", "report.js")


def js(expr):
    script = f"const B=require({json.dumps(BILL)});const R=require({json.dumps(REPORT)});console.log(JSON.stringify({expr}))"
    return json.loads(subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True).stdout)


def parse(text):
    return js(f"B.parse({json.dumps(text)})")


# Dutch layout: meter table with readings, prices excl. VAT and a separate VAT line.
NL_DAY_NIGHT = """Jaarafrekening
Factuurdatum: 12-01-2026
Afrekenperiode 01-01-2025 t/m 31-12-2025
Uw contract: Vast 1 jaar
Uw tarieven staan vast tot 31-03-2026
Meterstanden begin eind verbruik
Levering normaal 12.345 14.195 1.850 kWh
Levering dal 8.000 9.420 1.420 kWh
Teruglevering normaal 4.000 5.200 1.200 kWh
Teruglevering dal 2.000 2.650 650 kWh
Leveringskosten normaal 1.850 kWh x € 0,10450
Leveringskosten dal 1.420 kWh x € 0,09210
Energiebelasting 1.420 kWh x € 0,10154
Terugleverkosten 1.850 kWh x € 0,08000
Vaste leveringskosten 12 mnd x € 6,25
Netbeheerkosten 12 mnd x € 36,10
Verbruik gas 1.150 m³
Leveringskosten gas 1.150 m³ x € 0,62000
Energiebelasting gas 1.150 m³ x € 0,57816
Vaste leveringskosten gas 12 mnd x € 6,25
Alle bedragen excl. btw
Btw 21% € 412,10"""

EN_DYNAMIC = """Annual statement
Bill date 15 March 2026
Period from 1 March 2025 to 28 February 2026
Dynamic contract
Electricity usage 3,300 kWh
Electricity returned to the grid 2,100 kWh
Purchase fee 3,300 kWh x € 0.0200 incl. VAT
Feed-in fee 2,100 kWh x € 0.0213 incl. VAT
Fixed supply fee € 5.99 per month incl. VAT
Gas usage 900 m3"""


@unittest.skipUnless(NODE, "node not installed")
class BillTest(unittest.TestCase):
    def test_dutch_day_night_bill(self):
        r = parse(NL_DAY_NIGHT)
        f = r["fields"]
        self.assertTrue(r["bill"])
        self.assertEqual((f["imp"], f["exp"], f["gas"]), (3270, 1850, 1150))
        self.assertEqual((f["from"], f["to"], f["days"]), ("2025-01-01", "2025-12-31", 365))
        self.assertEqual(f["billDate"], "2026-01-12")
        self.assertEqual(f["end"], "2026-03-31")
        self.assertEqual(f["type"], "tou")
        self.assertAlmostEqual(f["high"], 0.1045 * 1.21, places=4)   # excl. VAT on the bill → incl.
        self.assertAlmostEqual(f["low"], 0.0921 * 1.21, places=4)
        self.assertFalse(f["taxIncluded"])
        self.assertAlmostEqual(f["feeFee"], 0.08 * 1.21, places=4)
        self.assertAlmostEqual(f["gasPrice"], (0.62 + 0.57816) * 1.21, places=3)
        self.assertAlmostEqual(f["fees"], 2 * 6.25 * 1.21, delta=0.01)      # grid costs left out

    def test_english_dynamic_bill(self):
        f = parse(EN_DYNAMIC)["fields"]
        self.assertEqual((f["imp"], f["exp"], f["gas"], f["type"]), (3300, 2100, 900, "dynamic"))
        self.assertEqual((f["markup"], f["feeFee"], f["fees"]), (0.02, 0.0213, 5.99))
        self.assertEqual(f["billDate"], "2026-03-15")

    def test_rates_for_2027(self):
        f = parse(NL_DAY_NIGHT)["fields"]
        c = js(f"B.ownRates({json.dumps(f)}, 0.1065)")
        self.assertEqual(c["type"], "tou")
        self.assertAlmostEqual(c["high"], round(0.1045 * 1.21 + 0.1065, 3), places=3)   # 2027 energy tax added
        self.assertAlmostEqual(c["feed"], round(-0.08 * 1.21, 3), places=3)            # a fee: negative
        self.assertTrue(js(f"R.validOwn({json.dumps(c)})"))
        d = js(f"B.ownRates({json.dumps(parse(EN_DYNAMIC)['fields'])}, 0.1065)")
        self.assertEqual(d, {"type": "dynamic", "markup": 0.02, "feed": -0.0213, "fees": 5.99})

    def test_all_in_price_keeps_its_tax(self):
        f = parse("Jaarnota\nUw tarief: 0,2850 per kWh incl. btw en energiebelasting\nTotaal verbruik 2.400 kWh\nVariabel contract")["fields"]
        self.assertEqual((f["imp"], f["type"], f["kwh"]), (2400, "variable", 0.285))
        self.assertTrue(f["taxIncluded"])
        self.assertEqual(js(f"B.ownRates({json.dumps(f)}, 0.1065)")["kwh"], 0.285)

    def test_estimated_usage_is_only_a_fallback(self):
        f = parse("Jaarafrekening\nUw verwachte verbruik komend jaar 2.900 kWh\nEnergiebelasting 2.900 kWh x € 0,10154")["fields"]
        self.assertEqual(f["imp"], 2900)
        f = parse("Jaarafrekening\nLevering totaal 3.100 kWh\nUw verwachte verbruik komend jaar 2.900 kWh")["fields"]
        self.assertEqual(f["imp"], 3100)

    def test_short_bill_scaled_to_a_year(self):
        f = parse("Eindafrekening\nPeriode 01-07-2026 t/m 31-12-2026\nLevering 1.500 kWh\nGas 700 m³")["fields"]
        self.assertEqual(f["days"], 184)
        y = js(f"B.yearly({json.dumps(f)})")
        self.assertTrue(y["scaled"])
        self.assertEqual(y["imp"], round(1500 * 365 / 184))

    def test_not_a_bill(self):
        r = parse("Boodschappenlijst\nmelk\nbrood 2,50")
        self.assertFalse(r["bill"])
        self.assertEqual(r["found"], [])

    def test_pages_merge_first_wins(self):
        m = js("B.merge([B.parse('Levering normaal 1.000 kWh\\nLevering dal 900 kWh'), B.parse('Gas 800 m³\\nLevering totaal 5 kWh\\nEinddatum contract 01-02-2027')])")
        self.assertEqual((m["fields"]["imp"], m["fields"]["gas"], m["fields"]["end"]), (1900, 800, "2027-02-01"))

    def test_contract_goes_into_the_plus_summary(self):
        # A tiny hand-made year (billYear needs data.json).
        year = {"days": [{"m": m, "w": 30, "h": [[0.3, 0, 0.1]] * 24} for m in range(1, 13)]}
        s = js(f"R.summary({json.dumps(year)}, {{current: 'unknown'}}, {{contract: {{kind: 'tou', end: '2027-03-31', bill: '2027-01-14'}}}})")
        self.assertEqual(s["contract"], {"kind": "tou", "end": "2027-03-31", "bill": "2027-01-14"})
        self.assertTrue(plus_cloud.check_summary(s))
        bad = js(f"R.summary({json.dumps(year)}, {{}}, {{contract: {{kind: 'x', end: 'soon'}}}})")
        self.assertNotIn("contract", bad)


class ContractAlertTest(unittest.TestCase):
    def run_days(self, contract, days):
        state, got = {}, []
        for d in days:
            plus_cloud.contract_alerts(state, contract, d, lambda t, x, d=d: got.append((d, t)))
        return got

    def test_end_date_heads_ups_once_each(self):
        c = {"kind": "fixed", "end": "2027-03-31"}
        got = self.run_days(c, [date(2027, 1, 20), date(2027, 1, 30), date(2027, 1, 31), date(2027, 3, 16), date(2027, 3, 17), date(2027, 3, 20)])
        self.assertEqual([d for d, _ in got], [date(2027, 1, 30), date(2027, 3, 17)])
        self.assertIn("60", got[0][1])

    def test_late_setup_gets_only_the_last_one(self):
        got = self.run_days({"end": "2027-03-31"}, [date(2027, 3, 25), date(2027, 3, 26)])
        self.assertEqual(len(got), 1)

    def test_yearly_bill_reminder(self):
        got = self.run_days({"bill": "2027-01-14"}, [date(2028, 1, 20), date(2028, 1, 29), date(2028, 2, 1)])
        self.assertEqual([d for d, _ in got], [date(2028, 1, 29)])

    def test_bad_contract_is_refused(self):
        self.assertFalse(plus_cloud.check_summary({"v": 1, "days": [{"m": 1, "w": 1, "imp": [0] * 24, "exp": [0] * 24}], "contract": {"end": "31-03-2027"}}))


if __name__ == "__main__":
    unittest.main()
