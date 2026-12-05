"""Website check (web/check): data.json builds, and calc.js gives the same answers as loonhet.py."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "web"))
import check_data  # noqa: E402
import loonhet  # noqa: E402

NODE = shutil.which("node")


class CheckData(unittest.TestCase):
    def test_builds(self):
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, "check", "data.json")
            subprocess.run([sys.executable, os.path.join(ROOT, "web", "check_data.py"), out], check=True,
                           capture_output=True)
            with open(out) as f:
                data = json.load(f)
        for key in ("subsidies", "costs", "batteries", "life", "gas_share", "area_per_m2"):
            self.assertTrue(data[key], key)
        self.assertEqual(set(data["subsidies"]), {str(y) for y in loonhet.SUBSIDIES})

    def test_brands_and_page(self):
        with open(os.path.join(ROOT, "web", "check", "brands.json"), encoding="utf-8") as f:
            brands = json.load(f)
        for cat in ("hybrid", "allelectric", "solar", "boiler", "insulation"):
            for b in brands[cat]:
                self.assertTrue(b["name"] and b["nl"] and b["en"], b)
        with open(os.path.join(ROOT, "web", "check", "index.html"), encoding="utf-8") as f:
            html = f.read()
        # Every Dutch text has an English twin.
        self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'))


@unittest.skipUnless(NODE, "node not installed")
class SameAsPython(unittest.TestCase):
    def run_js(self, inp, year):
        with tempfile.TemporaryDirectory() as d:
            data = os.path.join(d, "data.json")
            with open(data, "w") as f:
                json.dump(check_data.data(), f)
            js = (f"const C=require({json.dumps(os.path.join(ROOT, 'web', 'check', 'calc.js'))});"
                  f"const D=require({json.dumps(data)});const i={json.dumps(inp)};"
                  f"console.log(JSON.stringify({{h:C.heating(i,D,{year}),s:C.insulation(i,D,{year})}}))")
            return json.loads(subprocess.run([NODE, "-e", js], check=True, capture_output=True, text=True).stdout)

    def test_heating_and_insulation(self):
        for year, insulated in ((2026, []), (2027, ["glass"])):
            py = loonhet.Inputs(gas_m3=1200, gas_src="bill", gas_days=0, gas_price=1.26, gas_fixed=360,
                                elec_price=0.26, house_m2=90, insulated=set(insulated))
            js = self.run_js({"gasM3": 1200, "gasPrice": 1.26, "elecPrice": 0.26, "houseM2": 90,
                              "houseType": "corner", "insulated": insulated, "heatPump": "none",
                              "contract": {"type": "fixed", "fixedPrice": 0.26}}, year)
            pairs = list(zip(loonhet.heating_checks(py, year), js["h"])) + \
                list(zip(loonhet.insulation_checks(py, year), js["s"]))
            self.assertEqual(len(pairs), 2 + 4 - len(insulated))
            for p, j in pairs:
                self.assertEqual(p["key"], j["key"])
                for k in ("cost", "subsidy", "saving"):
                    self.assertAlmostEqual(p[k], j[k], places=2, msg=f"{year} {p['key']} {k}")


if __name__ == "__main__":
    unittest.main()
