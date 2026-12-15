"""2027 report (web/rapport): reading meter exports, the year replay, payment settings and prices."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "web"))
import check_data  # noqa: E402
import rapport_pay  # noqa: E402
import rapport_prices  # noqa: E402
import zontijd as z  # noqa: E402

NODE = shutil.which("node")
REPORT = os.path.join(ROOT, "web", "rapport", "report.js")


class PaySettings(unittest.TestCase):
    def test_no_links_means_reserve(self):
        self.assertEqual(rapport_pay.config({}), {"links": {}, "keys": [], "via": ""})

    def test_creem_link_says_creem(self):
        c = rapport_pay.config({"REPORT_LINK": "https://www.creem.io/payment/prod_abc", "REPORT_KEY": "w"})
        self.assertEqual(c["via"], "creem")
        self.assertEqual(rapport_pay.config({"REPORT_LINK": "https://evilcreem.io.example.com/x"})["via"], "")

    def test_creem_product_id_from_the_link(self):
        c = rapport_pay.config({"REPORT_LINK": "https://creem.io/test/product/prod_3tO235rFfEiOiIYS5aql0S"})
        self.assertEqual(c["product"], "prod_3tO235rFfEiOiIYS5aql0S")
        self.assertEqual(c["keys"], [])
        self.assertNotIn("product", rapport_pay.config({"REPORT_LINK": "https://buy.stripe.com/prod_x"}))

    def test_links_and_hashed_words(self):
        c = rapport_pay.config({"REPORT_LINK_19": " https://buy.stripe.com/abc ", "REPORT_LINK_12": "https://buy.stripe.com/twelve",
                                "REPORT_KEY": "zon2027, vriend"})
        self.assertEqual(c["links"], {"report": "https://buy.stripe.com/abc"})   # one price for paid sales
        self.assertEqual(c["keys"], [hashlib.sha256(b"zon2027").hexdigest(), hashlib.sha256(b"vriend").hexdigest()])
        self.assertNotIn("zon2027", json.dumps(c))


class PricesFile(unittest.TestCase):
    def test_hours_in_utc_across_summer_time(self):
        d = {datetime(2026, 3, 29, 1, tzinfo=z.TZ): 0.05, datetime(2026, 3, 29, 3, tzinfo=z.TZ): 0.07,
             datetime(2026, 3, 29, 5, tzinfo=z.TZ): 0.09}
        f = rapport_prices.to_file(d, date(2026, 12, 9))
        self.assertEqual(f["start"], int(datetime(2026, 3, 29, 1, tzinfo=z.TZ).timestamp()))
        self.assertEqual(f["p"], [50.0, 70.0, None, 90.0])   # 02:00 doesn't exist that night

    def test_empty(self):
        self.assertEqual(rapport_prices.to_file({}, date(2026, 12, 9))["p"], [])


class Page(unittest.TestCase):
    def test_page_and_deploy(self):
        with open(os.path.join(ROOT, "web", "rapport", "index.html"), encoding="utf-8") as f:
            html = f.read()
        self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'))
        for must in ("report.js", "calc.js", "pay.json", "prices.json", 'rep.count("paid")', 'rep.count("upload")',
                     'id="consent"', 'id="cancelBtn"', 'id="openBtn"', "herroepingsrecht", "right of withdrawal",
                     'id="ownType"', 'id="ownLow"', 'id="ownMarkup"', 'id="ownFees"'):
            self.assertIn(must, html)
        with open(os.path.join(ROOT, ".github", "workflows", "pages.yml"), encoding="utf-8") as f:
            wf = f.read()
        for must in ("web/rapport", "rapport_prices.py", "rapport_pay.py", "secrets.REPORT_KEY", "vars.REPORT_LINK"):
            self.assertIn(must, wf)


@unittest.skipUnless(NODE, "node not installed")
class ReadAndReplay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.data = os.path.join(cls.tmp.name, "data.json")
        with open(cls.data, "w") as f:
            json.dump(check_data.data(), f)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def js(self, body, csv=""):
        path = os.path.join(self.tmp.name, "in.csv")
        with open(path, "w", encoding="utf-8") as f:
            f.write(csv)
        code = (f"const R=require({json.dumps(REPORT)});const D=require({json.dumps(self.data)});"
                f"const csv=require('fs').readFileSync({json.dumps(path)},'utf8');"
                f"const out=(()=>{{{body}}})();console.log(JSON.stringify(out));")
        res = subprocess.run([NODE, "-e", code], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        return json.loads(res.stdout)

    def test_sample_year_end_to_end(self):
        out = self.js("""
          const p=R.parse(R.sampleCsv(2026)); const y=R.buildYear(p.hours,D,null);
          const r=R.report(y,D,{current:'vandebron_f1',gasM3:700});
          return {cum:p.cumulative, step:p.step, n:p.hours.size, days:y.info.realDays, missing:y.info.missing,
            imp:y.info.imp, exp:y.info.exp, rows:r.rows.length, sorted:r.rows.every((x,i)=>!i||r.rows[i-1].total<=x.total),
            total:r.total, parts:r.switchGain+r.gasGain+r.batteryGain+r.habitsGain+r.heatGain, habits:r.habits.length, lost:r.lost,
            verdict:r.battery.verdict, opts:r.battery.options.length, best:r.best.offer.key, refund:r.refund};""")
        self.assertTrue(out["cum"])
        self.assertEqual(out["step"], 15 * 60000)
        self.assertEqual(out["n"], 8760)
        self.assertEqual(out["days"], 365)
        self.assertEqual(out["missing"], [])
        self.assertTrue(2500 < out["imp"] < 4500 and 1500 < out["exp"] < 3000, out)
        self.assertTrue(out["sorted"])
        self.assertAlmostEqual(out["total"], out["parts"], places=6)
        self.assertGreater(out["lost"], 300)
        self.assertLessEqual(out["habits"], 3)
        self.assertEqual(out["opts"], 2 * len(check_data.data()["batteries"]))
        self.assertIn(out["verdict"], ("yes", "maybe", "no"))
        self.assertFalse(out["refund"])

    def test_gas_contract_and_heat_pumps(self):
        out = self.js("""
          const y=R.buildYear(R.parse(R.sampleCsv(2026)).hours,D,null);
          const a=R.report(y,D,{current:'vandebron_f1',gasM3:1500,gasPrice:2.10,heat:'gas'});
          const b=R.report(y,D,{current:'vandebron_f1',gasM3:1500,heat:'hybrid'});
          const c=R.report(y,D,{current:'vandebron_f1',gasM3:1500,heat:'allelectric'});
          const n=R.report(y,D,{current:'vandebron_f1',gasM3:0});
          return {gain:a.gas.gain, now:a.gas.nowPrice, cheap:a.gas.cheap.price, cur:a.current.gas,
            keys:a.heat.map(x=>x.key), hb:a.heatBest&&a.heatBest.key, hg:a.heatGain,
            hmax:Math.max(...a.heat.filter(x=>x.verdict!=='no').map(x=>x.yearly)),
            bkeys:b.heat.map(x=>x.key), ckeys:c.heat.length, cg:c.heatGain, ngas:n.gas, nheat:n.heat.length,
            sorted:a.gas.rows.every((x,i)=>!i||a.gas.rows[i-1].cost<=x.cost)};""")
        self.assertAlmostEqual(out["now"], 2.10)
        self.assertAlmostEqual(out["cur"], 1500 * 2.10)
        self.assertAlmostEqual(out["gain"], 1500 * (2.10 - out["cheap"]))
        self.assertTrue(out["sorted"])
        self.assertEqual(out["keys"], ["hybrid", "allelectric"])
        self.assertIn(out["hb"], ("hybrid", "allelectric"))
        self.assertAlmostEqual(out["hg"], out["hmax"])   # the one that leaves most a year after its cost; never both
        self.assertGreater(out["hg"], 0)
        self.assertEqual(out["bkeys"], ["allelectric"])  # already hybrid: only all-electric is left
        self.assertEqual((out["ckeys"], out["cg"]), (0, 0))
        self.assertIsNone(out["ngas"])
        self.assertEqual(out["nheat"], 0)

    def test_yearly_bill_without_file(self):
        out = self.js("""
          const y=R.billYear({imp:3300,exp:1900,solar:true,ev:true},D);
          const r=R.report(y,D,{current:'unknown',gasM3:700});
          const z=R.billYear({imp:2500,exp:999,solar:false,ev:false},D);
          let e1=null,e2=null;
          try{R.billYear({imp:100},D);}catch(e){e1=e.code;}
          try{R.billYear({imp:3000,solar:true},D);}catch(e){e2=e.code;}
          return {imp:y.info.imp, exp:y.info.exp, bill:y.info.bill, days:y.days.length, total:r.total,
            habits:r.habits.map(h=>h.key), zexp:z.info.exp, zimp:z.info.imp, e1, e2,
            sum:R.summary(y,{gasM3:700}).days.length};""")
        self.assertTrue(out["bill"])
        self.assertEqual(out["days"], 48)
        self.assertAlmostEqual(out["imp"], 3300, delta=60)
        self.assertAlmostEqual(out["exp"], 1900, delta=60)
        self.assertAlmostEqual(out["zimp"], 2500, delta=30)
        self.assertEqual(out["zexp"], 0)                  # no solar: what was typed in "sent back" is ignored
        self.assertNotIn("base", out["habits"])           # no real nights, so no always-on claim
        self.assertEqual((out["e1"], out["e2"]), ("bill", "billexp"))
        self.assertEqual(out["sum"], 24)

    def test_page_keeps_file_upload_and_sources(self):
        with open(os.path.join(ROOT, "web", "rapport", "index.html"), encoding="utf-8") as f:
            page = f.read()
        for must in ('id="tabFile"', 'id="drop"', 'id="billBox"', 'id="src"', "slimmemeterportal", "Liander", "Stedin", "Enexis", "€9,99"):
            self.assertIn(must, page)
        self.assertNotRegex(page, r"€19(?!\d)")

    def test_supplier_style_hourly_dutch_csv(self):
        lines = ["Export van je verbruik", "Datum;Tijd;Levering (kWh);Teruglevering (kWh);Gas (m3)"]
        for d in range(1, 32):
            for h in range(24):
                lines.append(f"{d:02d}-07-2026;{h:02d}:00;{'0,350' if h < 10 or h > 17 else '0,050'};"
                             f"{'1,200' if 10 <= h <= 17 else '0,000'};0,1")
        out = self.js("""const p=R.parse(csv); const y=R.buildYear(p.hours,D,null);
          return {cum:p.cumulative, names:p.names, n:p.hours.size, missing:y.info.missing.length, days:y.info.realDays,
            jul:y.days.filter(d=>d.m===7&&d.real).length};""", "\n".join(lines))
        self.assertFalse(out["cum"])
        self.assertEqual(out["names"], {"imp": ["Levering (kWh)"], "exp": ["Teruglevering (kWh)"]})
        self.assertEqual(out["n"], 31 * 24)
        self.assertEqual(out["days"], 31)
        self.assertEqual(out["jul"], 31)
        self.assertEqual(out["missing"], 11)   # the other months are typical months fitted to July

    def test_iso_utc_and_wh(self):
        lines = ["timestamp,energy_import_wh,energy_export_wh"]
        for k in range(24 * 40):
            lines.append(f"{1767225600 + k * 3600},{1000 + k * 300},{500 + k * 100}")   # unix seconds, Wh readings
        out = self.js("""const p=R.parse(csv); return {cum:p.cumulative, first:Math.min(...p.hours.keys()),
            v:p.hours.get(Math.min(...p.hours.keys()))};""", "\n".join(lines))
        self.assertTrue(out["cum"])
        # 1 Jan 2026 00:00 UTC = 01:00 Dutch time; 300 Wh -> 0.3 kWh
        self.assertEqual(out["first"] * 3600000, int(datetime(2026, 1, 1, 1).timestamp() * 1000) - int(datetime(1970, 1, 1).timestamp() * 1000))
        self.assertAlmostEqual(out["v"][0], 0.3)
        self.assertAlmostEqual(out["v"][1], 0.1)

    @staticmethod
    def nl(x):
        """1234.5 -> '1.234,500' (Dutch thousands dot and decimal comma)."""
        return f"{x:,.3f}".replace(",", " ").replace(".", ",").replace(" ", ".")

    def test_grid_operator_export(self):
        # Netbeheerder/mijn-portal export: newest first, empty rows for the rest of today, thousands dots,
        # a meter reading next to the per-15-minute value, and a new meter (reading drops) halfway.
        lines = ["Datum;Tijd;Meterstand levering (kWh);Verbruik (kWh);Stand teruglevering (kWh);Teruglevering (kWh)"]
        lines += [f"2026-12-15;{23 - k // 4:02d}:{45 - 15 * (k % 4):02d}:00;;;;" for k in range(80)]
        rows, stand, total = [], 22000.0, 0.0
        for k in range(24 * 4 * 40):
            if k == 24 * 4 * 20:
                stand = 2000.0
            use = 0.05 + (k % 7) * 0.02
            stand += use
            total += use
            t = datetime(2026, 11, 1) + timedelta(minutes=15 * k)
            rows.append(f"{t:%Y-%m-%d;%H:%M:%S};{self.nl(stand)};{self.nl(use)};{self.nl(500)};0,000")
        lines += reversed(rows)
        out = self.js("""const p=R.parse(csv); let s=0; for (const v of p.hours.values()) s+=v[0];
            return {gas:p.gas, cum:p.cumulative, n:p.hours.size, s:s, names:p.names};""", "\r\n".join(lines))
        self.assertFalse(out["gas"])
        self.assertFalse(out["cum"])                               # the per-interval column, not the reading
        self.assertEqual(out["names"]["imp"], ["Verbruik (kWh)"])
        self.assertEqual(out["n"], 40 * 24)
        self.assertAlmostEqual(out["s"], total, places=3)          # the meter swap doesn't matter

    def test_gas_file(self):
        # Gas export (m³ read from a Windows-1252 file shows as "m\ufffd"): recognised as gas, yearly figure scaled.
        lines = ["Datum;Tijd;Meterstand levering (m\ufffd);Verbruik (m\ufffd)"]
        for k in range(24 * 61):
            t = datetime(2026, 10, 1) + timedelta(hours=k)
            lines.append(f"{t:%Y-%m-%d;%H:%M:%S};{self.nl(1000 + k * 0.05)};{self.nl(0.02 + (k % 5) * 0.015)}")
        out = self.js("""const p=R.parse(csv); let s=0; for (const v of p.hours.values()) s+=v[0];
            return {gas:p.gas, s:s, y:R.gasYear(p.hours)};""", "\n".join(lines))
        self.assertTrue(out["gas"])
        self.assertEqual(out["y"]["days"], 61)
        self.assertTrue(out["y"]["estimated"])
        # October + November are 0.19 of a typical heating year (shares sum to 1.01)
        self.assertAlmostEqual(out["y"]["m3"], out["s"] / (0.19 / 1.01), delta=5)

    def test_errors(self):
        daily = "time,Import T1 kWh,Export T1 kWh\n" + "\n".join(f"2026-01-{d:02d},{100 + d * 8},{50 + d}" for d in range(1, 29))
        short = "time,Import T1 kWh,Export T1 kWh\n" + "\n".join(f"2026-01-{1 + k // 24:02d} {k % 24:02d}:00,{100 + k},{50}" for k in range(24 * 5))
        junk = "hello\nworld\nfoo"
        for csv, code in ((daily, "daily"), (short, "short"), (junk, "columns")):
            out = self.js("try { const p=R.parse(csv); R.buildYear(p.hours,D,null); return 'ok'; } catch(e) { return e.code; }", csv)
            self.assertEqual(out, code)

    def test_own_rates(self):
        out = self.js("""
          const p=R.parse(R.sampleCsv(2026)); const y=R.buildYear(p.hours,D,null);
          const o=D.offers.find(x=>x.kind==='dynamic' && !x.feed_pct);
          const same=R.report(y,D,{current:{type:'dynamic',markup:o.kwh,feed:o.feed,gas:9,fees:o.fee_e},gasM3:0});
          const table=R.report(y,D,{current:o.key,gasM3:0});
          const flat=R.report(y,D,{current:{type:'tou',high:0.30,low:0.30,feed:0.01},gasM3:0});
          const fixed=R.report(y,D,{current:{type:'fixed',kwh:0.30,feed:0.01},gasM3:0});
          const cheapNight=R.report(y,D,{current:{type:'tou',high:0.30,low:0.20,lowFrom:23,lowTo:7,feed:0.01},gasM3:0});
          const gas=R.report(y,D,{current:{type:'fixed',kwh:0.30,gas:1.26,fees:15},gasM3:700});
          const none=R.report(y,D,{current:{type:'fixed'},gasM3:0});
          return {dynOwn:same.current.elec, dynTable:table.current.elec, flat:flat.current.elec, fixed:fixed.current.elec,
            night:cheapNight.current.elec, gas:gas.current.gas, fees:gas.current.fees, guessed:gas.current.feesGuessed,
            gain:fixed.switchGain, check:fixed.current.total-fixed.best.total, noneTypical:!!none.currentOffer.typical,
            valid:[R.validOwn({type:'tou',high:0.3}), R.validOwn({type:'dynamic'}), R.validOwn('unknown')]};""")
        self.assertAlmostEqual(out["dynOwn"], out["dynTable"], places=6)   # own dynamic rates = the same table offer
        self.assertAlmostEqual(out["flat"], out["fixed"], places=6)         # day/night with one price = fixed
        self.assertLess(out["night"], out["fixed"])                         # cheaper nights lower the bill
        self.assertAlmostEqual(out["gas"], 700 * 1.26)
        self.assertAlmostEqual(out["fees"], 180)
        self.assertFalse(out["guessed"])
        self.assertAlmostEqual(out["gain"], max(0, out["check"]))
        self.assertTrue(out["noneTypical"])                                 # empty own rates: behaves as before
        self.assertEqual(out["valid"], [False, True, False])

    def test_dutch_clock(self):
        out = self.js("""const H=3600000;
          return [R.localToUtc(Date.UTC(2026,0,15,12))===Date.UTC(2026,0,15,11),
                  R.localToUtc(Date.UTC(2026,6,15,12))===Date.UTC(2026,6,15,10),
                  R.utcToLocal(Date.UTC(2026,9,25,0,30))===Date.UTC(2026,9,25,2,30),
                  R.parseTime('2026-07-01T10:00:00+02:00')===Date.UTC(2026,6,1,10),
                  R.parseTime('31 jan 2026 13:00')===Date.UTC(2026,0,31,13)];""")
        self.assertEqual(out, [True] * 5)

    def test_real_prices_used(self):
        out = self.js("""const p=R.parse(R.sampleCsv(2026)); const ks=[...p.hours.keys()];
          const start=R.localToUtc(Math.min(...ks)*3600000)/1000; const n=ks.length+48;
          const P={start, p:Array(n).fill(250)};      // €0.25/kWh market every hour
          const a=R.report(R.buildYear(p.hours,D,P),D,{}), b=R.report(R.buildYear(p.hours,D,null),D,{});
          const y=R.buildYear(p.hours,D,P);
          return {share:y.info.realPriceShare, m:y.days[0].h[5][2], dynA:a.bestDyn.total, dynB:b.bestDyn.total};""")
        self.assertGreater(out["share"], 0.99)
        self.assertAlmostEqual(out["m"], 0.25)
        self.assertNotAlmostEqual(out["dynA"], out["dynB"], places=0)


if __name__ == "__main__":
    unittest.main()
