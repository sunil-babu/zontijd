""" "Kapot? Wat nu?" (web/garantie/): outcomes, email, replies, repair or replace, and the page itself."""

import json
import os
import re
import shutil
import subprocess
import sys
import unittest
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import claims  # noqa: E402

NODE = shutil.which("node")
TODAY = "2026-12-25"
CODES = ("need", "damage", "private", "house", "year1", "maker", "good", "maybe", "low", "unknown")


def read(*p):
    with open(os.path.join(ROOT, *p), encoding="utf-8") as fh:
        return fh.read()


def node(script):
    env = {**os.environ, "TZ": "Europe/Amsterdam"}
    out = subprocess.run([NODE, "-e", script], capture_output=True, text=True, env=env)
    if out.returncode:
        raise AssertionError(out.stderr)
    return json.loads(out.stdout)


def js(expr):
    """expr sees A = advice.js and t = today."""
    return node(f"const A=require({json.dumps(os.path.join(ROOT, 'web/garantie/advice.js'))}),t='{TODAY}';"
                f"console.log(JSON.stringify({expr}))")


def outcome(today=TODAY, **o):
    return js(f"A.outcome({json.dumps(o)},'{today}')")


def letter(lang="nl", **o):
    return js(f"A.letter({json.dumps(o)},t,'{lang}')")


# A page without a browser: just enough of the DOM to run claim.js and look at what it writes.
STUB = """
const fs=require('fs'),els={},html=fs.readFileSync(ROOT+'/web/garantie/index.html','utf8');
const mk=(id)=>({id,_v:'',get value(){return this._v},set value(x){this._v=String(x)},textContent:'',innerHTML:'',hidden:false,dataset:{},href:'',max:'',on:{},
  addEventListener(k,f){this.on[k]=f},querySelector(){return mk('x')},closest(){return null},querySelectorAll(){return[]},focus(){},scrollIntoView(){}});
for(const m of html.matchAll(/ id="([^"]+)"/g))els[m[1]]=mk(m[1]);
for(const m of html.matchAll(/ id="([^"]+)"[^>]* hidden>/g))els[m[1]].hidden=true;
els.from.value='shop';els.used.value='0';els.damage.value='no';els.who.value='seller';els.oldPer.value=els.newPer.value='1';
let bar='';const hits=[],nudge=mk('nudge');
global.document={getElementById:(i)=>{if(!els[i])throw new Error('no element '+i);return els[i]},createElement:()=>mk('a'),addEventListener(){},querySelectorAll:()=>[nudge],body:{appendChild(){}}};
global.location={search:SEARCH,hash:HASH,pathname:'/garantie/'};
global.history={replaceState:(a,b,u)=>{bar=u}};
global.localStorage={getItem:()=>null};global.fetch=(u)=>{hits.push(String(u));return Promise.resolve({json:()=>({api:SALE?'https://plus.example':''})})};
global.matchMedia=()=>({matches:false});
global.window={ZTAdvice:require(ROOT+'/web/garantie/advice.js'),addEventListener(){},history:global.history,ZT:{lang:()=>LANG,onLang(){}}};
global.ZT=window.ZT;
global.ZTPlus=window.ZTPlus={token:()=>ME?'tok':'',call:(p)=>{hits.push('PLUS '+p);return Promise.resolve(ME)}};
require(ROOT+'/web/garantie/claim.js');
if(NO)els.noes.on.click({target:{closest:()=>({dataset:{no:NO}})}});
setTimeout(()=>{const v={nudge:{html:nudge.innerHTML}};for(const k in els)v[k]={value:els[k].value,text:els[k].textContent,html:els[k].innerHTML,hidden:els[k].hidden,href:els[k].href};
console.log(JSON.stringify({els:v,bar,hits}));},5);
"""


def page(search="", hash_="", lang="nl", me=None, no="", sale=True):
    """me = what /api/me answers ({ok, status, body}); None = no Plus link in this browser. no = the shop answer picked."""
    head = "".join(f"const {k}={json.dumps(v)};" for k, v in (("ROOT", ROOT), ("SEARCH", search), ("HASH", hash_), ("LANG", lang),
                                                             ("ME", me), ("NO", no), ("SALE", sale)))
    return node(head + STUB)


@unittest.skipUnless(NODE, "node not installed")
class Lifespan(unittest.TestCase):
    def test_every_price_limit(self):
        for cat, rows in {
            "washer": ((1, 2), (199, 2), (199.99, 2), (200, 3), (299, 3), (300, 4), (399, 4), (400, 5), (499, 5), (500, 6),
                       (599, 6), (600, 7), (699, 7), (700, 8), (2500, 8)),
            "tv": ((299, 3), (300, 4), (499, 4), (500, 5), (999, 5), (1000, 6)),
            "computer": ((299, 2), (300, 3)),
            "coffee": ((199, 2), (200, 3), (499, 3), (500, 4)),
            "small": ((199, 2), (200, 3)),
            "phone": ((50, 2), (1500, 2)),
        }.items():
            got = js(f"{json.dumps([r[0] for r in rows])}.map(p=>A.lifespan('{cat}',p))")
            self.assertEqual(got, [r[1] for r in rows], cat)
        for cat in ("dryer", "fridge", "dishwasher", "oven"):
            self.assertEqual(js(f"[A.lifespan('{cat}',699),A.lifespan('{cat}',700)]"), [7, 8])

    def test_not_in_the_table(self):
        for cat in ("solar_inverter", "solar_panels", "battery", "boiler", "heat_pump", "ev_charger", "ventilation", "other"):
            self.assertIsNone(js(f"A.lifespan('{cat}',5000)"), cat)

    def test_same_table_and_goodwill_rule_as_the_phone(self):
        self.assertEqual(js("A.LIFESPAN.large"), [list(r) for r in claims.LIFESPAN])
        self.assertEqual(sorted(js("Object.keys(A.CATS).filter(k=>A.CATS[k][3]==='large')")), sorted(claims.LIFESPAN_KINDS))
        self.assertEqual(js("[A.MAYBE_YEARS,A.GOODWILL_AGE,A.GOODWILL_AGE_PANELS]"),
                         [claims.MAYBE_YEARS, claims.GOODWILL_AGE, claims.GOODWILL_AGE_PANELS])
        cases = [(c, p, s) for c in ("washer", "solar_panels", "boiler", "other") for p in (None, 199, 700)
                 for s in ("2022-12-24", "2022-12-25", "2016-12-24", "2016-12-25", "2001-12-24", "2001-12-25", "2004-02-29")]
        got = js(f"{json.dumps(cases)}.map(c=>A.goodwill(c[0],c[1],c[2],t))")
        self.assertEqual(got, [claims.goodwill(c, p, date.fromisoformat(s), date.fromisoformat(TODAY)) for c, p, s in cases])

    def test_prices_as_people_write_them(self):
        texts = ["699", "699,95", "€ 1.299,00", "1.299", "1,299.50", "€ 499,-", "", "onbekend"]
        want = [699, 699.95, 1299, 1299, 1299.5, 499, None, None]
        self.assertEqual(js(f"{json.dumps(texts)}.map(A.euro)"), want)
        self.assertEqual([claims._euro(x) for x in texts], want)


@unittest.skipUnless(NODE, "node not installed")
class Outcomes(unittest.TestCase):
    def test_every_outcome(self):
        base = {"cat": "washer", "price": 700, "from": "shop", "damage": "no"}
        for want, extra in (
            ("need", {}), ("damage", {"damage": "yes", "start": "2026-06-01"}), ("private", {"from": "private", "start": "2026-06-01"}),
            ("house", {"from": "house"}), ("year1", {"start": "2026-06-01"}), ("maker", {"start": "2025-06-01"}),
            ("good", {"start": "2023-12-25"}), ("maybe", {"start": "2017-12-25"}), ("low", {"start": "2016-12-24"}),
            ("unknown", {"cat": "heat_pump", "start": "2019-01-01"}),
        ):
            self.assertEqual(outcome(**{**base, **extra})["code"], want, want)

    def test_only_asks_for_what_changes_the_answer(self):
        self.assertEqual(outcome(cat="washer", **{"from": "shop"})["need"], ["start", "price"])
        self.assertEqual(outcome(cat="washer", start="2021-01-01")["need"], ["price"])
        self.assertEqual(outcome(cat="washer", start="2026-10-01")["code"], "year1")        # any price
        self.assertEqual(outcome(cat="washer", start="2008-01-01")["code"], "low")          # any price
        self.assertEqual(outcome(cat="heat_pump")["need"], ["start"])                       # no price in its rules
        self.assertEqual(outcome(cat="phone")["need"], ["start"])
        self.assertEqual(outcome(start="2021-01-01")["need"], ["cat"])
        self.assertEqual(outcome(cat="washer", damage="yes")["need"], [])
        self.assertEqual(outcome(cat="washer", price=700, start="2027-01-01")["need"], ["start"])   # a date to come

    def test_around_twelve_months(self):
        o = {"cat": "phone", "used": True}      # no maker's warranty in between
        self.assertEqual(outcome("2026-12-24", start="2025-12-25", **o)["code"], "year1")
        self.assertEqual(outcome("2026-12-25", start="2025-12-25", **o)["code"], "good")
        self.assertEqual(outcome("2026-12-26", start="2025-12-25", **o)["code"], "good")
        self.assertEqual(outcome("2025-02-27", start="2024-02-29", **o)["code"], "year1")
        self.assertEqual(outcome("2025-02-28", start="2024-02-29", **o)["code"], "good")
        self.assertEqual(js("[A.addYears('2024-02-29',1),A.addYears('2024-02-29',4),A.addYears('2024-08-31',0.5)]"),
                         ["2025-02-28", "2028-02-29", "2025-02-28"])

    def test_edges_of_the_table(self):
        o = {"cat": "washer", "price": 700}
        self.assertEqual([outcome(start=s, **o)["code"] for s in ("2018-12-25", "2018-12-24", "2016-12-25", "2016-12-24")],
                         ["good", "maybe", "maybe", "low"])

    def test_second_hand(self):
        o = {"cat": "washer", "price": 400, "start": "2025-06-01", "used": True}
        self.assertEqual(outcome(**o)["code"], "good")            # the usual 2 years ran from the first owner
        self.assertEqual(outcome(years=2, **o)["code"], "maker")  # unless the papers say so
        m = js(f"A.message({json.dumps(o)},A.outcome({json.dumps(o)},t),'nl')")
        self.assertTrue(any("tweedehands" in n for n in m["notes"]))

    def test_texts_in_both_languages(self):
        o = {"cat": "washer", "price": 700, "start": "2020-01-01", "from": "shop"}
        r = js(f"{json.dumps(CODES)}.map(c=>['nl','en'].map(l=>A.message({json.dumps(o)},"
               "{code:c,need:['start','price'],life:8,warranty:{end:'2027-01-01',years:2,sure:false}},l)))")
        for code, (nl, en) in zip(CODES, r):
            for k in ("badge", "title", "text"):
                self.assertTrue(nl[k] and en[k], (code, k))
                self.assertNotEqual(nl[k], en[k], (code, k))
            for m, seller in ((nl, "2 maanden"), (en, "2 months")):
                text = " ".join([m["title"], m["text"], *m["notes"]])
                self.assertIn(seller, text, code)
                self.assertNotRegex(text, r"recht op|entitled|%|undefined|null", code)


@unittest.skipUnless(NODE, "node not installed")
class Email(unittest.TestCase):
    def test_old_washing_machine_asks_for_goodwill(self):
        for price in (None, 700):
            for lang, word in (("nl", "coulance"), ("en", "goodwill")):
                d = letter(lang, cat="washer", start="2008-03-01", price=price)
                self.assertNotRegex(d["subject"] + d["body"], r"7:17|arantieclaim|arranty claim|kosteloos|free of charge")
                self.assertIn(word, d["body"])

    def test_three_year_old_washing_machine_claims_the_legal_guarantee(self):
        o = {"cat": "washer", "price": 700, "start": "2023-12-01"}
        self.assertEqual(outcome(**o)["code"], "good")
        self.assertIn("7:17", letter(**o)["body"])
        self.assertIn("7:17", letter("en", **o)["body"])

    def test_no_price(self):
        self.assertIn("7:17", letter(cat="washer", start="2017-01-01")["body"])
        self.assertNotIn("7:17", letter(cat="washer", start="2016-12-24")["body"])
        self.assertIn("7:17", letter(cat="solar_panels", start="2005-01-01")["body"])

    def test_bought_and_installed(self):
        d = letter(cat="boiler", start="2020-01-01", installed="2020-06-01")["body"]
        self.assertIn("- Gekocht op: 1 januari 2020", d)
        self.assertIn("- Geïnstalleerd op: 1 juni 2020", d)
        self.assertIn("dan 7,0 jaar", d)

    def test_phone_and_website_write_the_same_warranty_text(self):
        dev = {"category": "washer", "brand": "Bosch", "installed": "2021-06-01", "bought": "2021-01-01", "price": "€ 699,00"}
        for lang in ("nl", "en"):
            for bought in ("2021-01-01", "2010-01-01"):
                dev["bought"] = bought
                py = claims.draft(dev, date.fromisoformat(TODAY), lang, fault="x")["body"]
                web = letter(lang, cat="washer", brand="Bosch", start=bought, installed="2021-06-01", price=699, fault="x")["body"]
                para = re.search(r"\n(Garantie|Warranty)\n(.*)", py).group(2)
                self.assertIn(para, web)

    def test_the_phone_also_asks_for_goodwill(self):
        d = claims.draft({"category": "washer", "bought": "2008-03-01"}, date.fromisoformat(TODAY), "nl", fault="x")
        self.assertNotRegex(d["subject"] + d["body"], r"7:17|arantieclaim|kosteloos")
        self.assertIn("coulance", d["body"])


@unittest.skipUnless(NODE, "node not installed")
class ShopSaysNo(unittest.TestCase):
    def test_replies(self):
        o = {"cat": "washer", "brand": "Bosch", "model": "WAN28", "seller": "Witgoed BV", "start": "2023-05-01", "price": 649}
        for key in js("Object.keys(A.REPLIES)"):
            nl, en = js(f"['nl','en'].map(l=>A.reply('{key}',{json.dumps(o)},t,l).body)")
            self.assertIn("Beste Witgoed BV,", nl)
            self.assertIn("Bosch WAN28", nl)
            self.assertIn("1 mei 2023 voor € 649", nl)
            self.assertIn("binnen 14 dagen te reageren", nl)
            self.assertIn("respond within 14 days", en)
            for lang, body in (("nl", nl), ("en", en)):
                d = js(f"A.reply('{key}',{json.dumps(o)},t,'{lang}')")
                self.assertEqual(len(re.findall(r"[.!?](?=\s|$)", d["preview"])), 2, key)
                self.assertIn(d["preview"], body)
            rule = js(f"A.RULES['{key}']")
            self.assertTrue(rule[0] and rule[1] and rule[2].startswith("https://"))
        self.assertEqual(len(js("Object.keys(A.REPLIES)")), 5)
        self.assertIsNone(js("A.reply('x',{},t,'nl')"))

    def test_own_fault_depends_on_the_age(self):
        self.assertIn("nog geen 12 maanden", js("A.reply('fault',{cat:'tv',start:'2026-02-01'},t,'nl').body"))
        self.assertIn("onafhankelijke reparateur", js("A.reply('fault',{cat:'tv',start:'2024-02-01'},t,'nl').body"))
        self.assertIn("onafhankelijke reparateur", js("A.reply('fault',{cat:'tv'},t,'nl').body"))


@unittest.skipUnless(NODE, "node not installed")
class RepairOrReplace(unittest.TestCase):
    def calc(self, **o):
        return js(f"A.repairOrReplace({json.dumps({'repair': 150, 'extra': 3, 'price': 600, 'years': 7, **o})})")

    def test_without_electricity(self):
        r = self.calc()
        self.assertAlmostEqual(r["repair"], 50)
        self.assertAlmostEqual(r["replace"], 600 / 7)
        self.assertEqual((r["pick"], r["power"]), ("repair", False))
        self.assertFalse(self.calc(oldKwh=300, eur=0.3)["power"])         # only one of the two
        self.assertTrue(self.calc(oldKwh=300, newKwh=100)["powerNeed"])   # both, but no price

    def test_with_electricity(self):
        r = self.calc(oldKwh=400, newKwh=100, eur=0.25)
        self.assertAlmostEqual(r["repair"], 150)
        self.assertAlmostEqual(r["replace"], 600 / 7 + 25)
        self.assertEqual(r["pick"], "replace")

    def test_ten_percent_rule(self):
        self.assertEqual([self.calc(repair=a, extra=1, price=b, years=1)["pick"] for a, b in ((91, 100), (90, 100), (100, 91), (100, 90))],
                         ["same", "repair", "same", "replace"])

    def test_zero_and_empty(self):
        self.assertEqual(self.calc(repair=0)["pick"], "repair")           # a free repair
        self.assertEqual(self.calc(repair=None, extra=0, price=0, years=None)["need"], ["repair", "extra", "price", "years"])

    def test_label_per_100_cycles(self):
        self.assertEqual(js("[A.yearly(50,true,220),A.yearly(50,true,null),A.yearly(150,false,null),A.yearly(0,false,1)]"), [110, None, 150, None])

    def test_price_from_the_contract(self):
        self.assertEqual(js("A.kwhPrice({type:'tou',high:0.3,low:0.2})"), {"eur": 0.25, "avg": True})
        self.assertEqual(js("A.kwhPrice({type:'fixed',kwh:0.26})"), {"eur": 0.26, "avg": False})
        self.assertEqual(js("[A.kwhPrice({type:'dynamic'}),A.kwhPrice(null)]"), [None, None])


@unittest.skipUnless(NODE, "node not installed")
class Page(unittest.TestCase):
    OLD = "?cat=washer&brand=Bosch&model=WAN28&serial=FD9901&start=2023-01-10&years=5&seller=Witgoed%20BV%20%3Cinfo%40witgoed.example%3E"

    def test_old_and_new_links_fill_in_the_form(self):
        for search, hash_ in ((self.OLD, ""), ("", "#" + self.OLD[1:] + "&bought=2022-12-01&price=649%2C00")):
            p = page(search, hash_)
            e = {k: v.get("value") for k, v in p["els"].items()}
            self.assertEqual((e["cat"], e["brand"], e["model"], e["serial"], e["seller"], e["to"], e["years"]),
                             ("washer", "Bosch", "WAN28", "FD9901", "Witgoed BV", "info@witgoed.example", "5"))
            self.assertEqual((e["start"], e["installed"], e["price"]),
                             ("2022-12-01", "2023-01-10", "649") if hash_ else ("2023-01-10", "", ""))
            self.assertFalse(p["els"]["mail"]["hidden"])
            self.assertEqual(p["bar"], "/garantie/")         # the serial number is out of the address bar

    def test_link_from_installer_gone(self):
        p = page("?to=maker")
        self.assertEqual(p["els"]["who"]["value"], "maker")
        self.assertFalse(p["els"]["mail"]["hidden"])
        self.assertIn("bestaat niet meer", p["els"]["body"]["value"])

    def test_plain_visit(self):
        p = page("?lang=en&serial=1", lang="en")
        self.assertEqual(p["bar"], "/garantie/?lang=en")
        p = page()
        self.assertTrue(p["els"]["mail"]["hidden"])
        self.assertEqual(p["hits"], ["../plus/config.json"])      # our own file, nothing about the visitor

    def test_input_is_text_not_html(self):
        evil = "%3Cscript%3Ealert(1)%3C%2Fscript%3E"
        p = page(f"?cat=washer&brand={evil}&seller={evil}&to=maker&start=2020-01-01")
        self.assertIn("&lt;script&gt;", p["els"]["tips"]["html"])
        for k, e in p["els"].items():
            self.assertNotIn("<script", e["html"], k)

    def test_vault_link_stays_in_the_browser(self):
        app = read("web", "apparaten", "app.js")
        self.assertIn('"../garantie/" + (parts.length ? "#"', app)
        self.assertRegex(app, r"bought: .*price: dev\.price")
        # visitor stats and feedback send the path, never the query or the part after #
        zt = read("web", "assets", "zt.js")
        self.assertIn("p: location.pathname", zt)
        self.assertNotRegex(zt, r"location\.href")

    FILL = "?cat=washer&brand=Bosch&seller=Witgoed&start=2023-05-01"

    def test_full_reply_only_with_plus(self):
        active = [{"ok": True, "status": 200, "body": {"status": "active", "plan": p}} for p in ("plus", "live")]
        for lang, start, end in (("nl", "U schrijft dat de garantie maar 2 jaar is.", "binnen 14 dagen te reageren"),
                                 ("en", "You say that the warranty is only 2 years.", "respond within 14 days")):
            for me in active:
                e = page(self.FILL, lang=lang, me=me, no="years")["els"]
                self.assertEqual((e["full"]["hidden"], e["lock"]["hidden"], e["preview"]["hidden"]), (False, True, True))
                self.assertIn(end, e["rbody"]["value"])
            for me in (None, {"ok": True, "status": 200, "body": {"status": "ended"}}, {"ok": False, "status": 401, "body": {}}):
                e = page(self.FILL, lang=lang, me=me, no="years")["els"]
                self.assertEqual((e["full"]["hidden"], e["lock"]["hidden"], e["preview"]["hidden"]), (True, False, False))
                self.assertIn("Rijksoverheid", e["rule"]["html"])
                self.assertIn("https://www.rijksoverheid.nl/", e["rule"]["html"])
                self.assertIn(start, e["previewText"]["text"])
                self.assertTrue(e["lockErr"]["hidden"])
                self.assertNotIn(end, json.dumps(e, ensure_ascii=False))       # not blurred or hidden: not there

    def test_plus_service_is_only_asked_with_a_link(self):
        self.assertEqual([h for h in page(self.FILL, no="fault")["hits"] if "PLUS" in h], [])
        p = page(self.FILL, me={"ok": False, "status": 0, "body": {"error": "offline"}}, no="fault")
        self.assertEqual([h for h in p["hits"] if "PLUS" in h], ["PLUS /api/me"])
        self.assertFalse(p["els"]["lockErr"]["hidden"])                        # says it couldn't check
        self.assertIn("Bosch", p["els"]["body"]["value"])                      # and the free email still works
        self.assertIn("Plus komt eraan", page(no="fault", sale=False)["els"]["lockGo"]["text"])
        self.assertEqual(page(no="fault")["els"]["lockGo"]["text"], "Bekijk Plus")

    def test_reminder_free_for_all_and_by_mail_from_the_vault(self):
        self.assertIn("data-ics", page()["els"]["nudge"]["html"])
        self.assertNotIn("#claim-", page("", "#cat=washer&id=nope")["els"]["nudge"]["html"])
        self.assertRegex(page("", "#cat=washer&id=a1b2c3d4&serial=SN1")["els"]["nudge"]["html"],
                         r'href="\.\./apparaten/#claim-a1b2c3d4-\d{4}-\d{2}-\d{2}"')

    def test_menu_scripts_and_languages(self):
        self.assertIn('garantie: ["broken", "garantie/", "Er is iets kapot. Wat nu?", "Something is broken. What now?"]', read("web", "assets", "zt.js"))
        src = read("web", "garantie", "index.html")
        self.assertLess(src.index("advice.js"), src.index("claim.js"))
        self.assertIn('rel="canonical" href="https://zontijd.nl/garantie/"', src)
        self.assertEqual(src.count('data-l="nl"'), src.count('data-l="en"'))
        for a in re.findall(r"<option [^>]*data-nl[^>]*>", src):
            self.assertIn("data-en=", a)
        for url in ("consument.acm.nl/garantie", "rijksoverheid.nl/onderwerpen/bescherming-van-consumenten", "flyer-gebruiksduurverwachting.pdf",
                    "juridischloket.nl", "degeschillencommissie.nl"):
            self.assertIn(url, src)

    def test_links_to_the_page(self):
        for p in ("alles", "vandaag"):
            self.assertIn('href="../garantie/"', read("web", p, "index.html"))


if __name__ == "__main__":
    unittest.main()
