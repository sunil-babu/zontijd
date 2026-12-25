"""'Wat gaat er eerst stuk?' on /apparaten/: age, window, order, amounts and what a free visitor gets to see."""

import json
import os
import re
import shutil
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import battery  # noqa: E402
import loonhet  # noqa: E402

NODE = shutil.which("node")
WEB = os.path.join(ROOT, "web", "apparaten")


def node(script):
    head = f"const V=require({json.dumps(os.path.join(WEB, 'vault.js'))}),L=require({json.dumps(os.path.join(WEB, 'lifespan.js'))}),F=require({json.dumps(os.path.join(WEB, 'eerst.js'))});const D=s=>V.parseDay(s);"
    return json.loads(subprocess.run([NODE, "-e", head + script], check=True, capture_output=True, text=True).stdout)


def look(day, **dev):
    """[state, age, about, window start, window end, year, soon, moved] of one device."""
    return node(f"const x=L.look({json.dumps(dev)},D('{day}'));"
                "console.log(JSON.stringify([x.state,x.age??null,x.about??null,V.iso(x.from),V.iso(x.to),x.year??null,x.soon??null,x.moved??null]))")


@unittest.skipUnless(NODE, "node not installed")
class Window(unittest.TestCase):
    def test_first_edge(self):
        dish = {"category": "dishwasher", "installed": "2017-03-10"}                    # 10 to 14 years
        self.assertEqual(look("2027-03-09", **dish), ["before", 9, False, "2027-03-10", "2031-03-10", 2027, True, False])
        self.assertEqual(look("2027-03-10", **dish)[:2], ["old", 10])
        self.assertEqual(look("2027-03-11", **dish)[:2], ["old", 10])

    def test_last_edge_stays_calm(self):
        dish = {"category": "dishwasher", "installed": "2017-03-10"}
        for day, age in (("2031-03-09", 13), ("2031-03-10", 14), ("2031-03-11", 14)):
            x = look(day, **dish)
            self.assertEqual((x[0], x[1], x[5]), ("old", age, 2031))                    # past the first year: it counts now

    def test_leap_day(self):
        w = {"category": "washer", "bought": "2016-02-29"}
        self.assertEqual(look("2028-02-28", **w)[:2], ["before", 11])
        self.assertEqual(look("2028-02-29", **w), ["old", 12, False, "2028-02-29", "2028-02-29", 2028, True, False])
        b = {"category": "boiler", "installed": "2012-02-29"}                            # 15 years later has no 29 February
        self.assertEqual(look("2027-02-27", **b)[:4], ["before", 14, False, "2027-02-28"])
        self.assertEqual(look("2027-02-28", **b)[:2], ["old", 15])
        self.assertEqual(look("2028-02-29", category="washer", installed="2020-03-01")[1], 7)

    def test_installed_before_bought_before_year(self):
        dev = {"category": "boiler", "installed": "2015-05-01", "bought": "2014-05-01", "about_year": "2001"}
        self.assertEqual(look("2026-12-25", **dev)[3], "2030-05-01")
        del dev["installed"]
        self.assertEqual(look("2026-12-25", **dev)[2:4], [False, "2029-05-01"])
        del dev["bought"]
        self.assertEqual(look("2026-12-25", **dev)[:3], ["old", 25, True])

    def test_warranty_moves_the_window(self):
        micro = {"category": "solar_inverter", "brand": "Enphase", "installed": "2020-06-01"}   # maker gives 20 years, average 10 to 15
        self.assertEqual(look("2026-12-25", **micro), ["before", 6, False, "2040-06-01", "2040-06-01", 2040, False, True])
        self.assertEqual(look("2026-12-25", category="dishwasher", installed="2020-06-01", warranty_end="2032-01-01")[3:5], ["2032-01-01", "2034-06-01"])
        self.assertEqual(look("2026-12-25", category="dishwasher", installed="2020-06-01", warranty_end="2029-01-01")[7], False)
        self.assertEqual(look("2026-12-25", category="solar_inverter", brand="Enphase", about_year="2010")[3], "2030-07-01")

    def test_only_a_year_no_date_or_a_future_date(self):
        self.assertEqual(look("2026-12-25", category="boiler", about_year="2014"), ["before", 12, True, "2029-07-01", "2029-07-01", 2029, True, False])
        self.assertEqual(look("2026-03-01", category="boiler", about_year="2026")[:3], ["before", 0, True])
        for dev in ({}, {"about_year": "old"}, {"about_year": "12"}, {"installed": "2026-13-40"}):
            self.assertEqual(look("2026-12-25", category="boiler", **dev)[0], "nodate", dev)
        for dev in ({"installed": "2026-12-26"}, {"about_year": "2027"}):
            self.assertEqual(look("2026-12-25", category="boiler", **dev), ["future"] + [None, None, "", "", None, None, None])
        self.assertEqual(look("2026-12-25", category="boiler", installed="2026-12-25")[:2], ["before", 0])

    def test_unknown_category_gives_no_number(self):
        for cat in ("oven", "ev_charger", "ventilation", "energy_meter", "floor_heating", "solar_gateway", "other", "nope"):
            self.assertEqual(look("2026-12-25", category=cat, installed="2010-01-01"), ["unknown", None, None, "", "", None, None, None], cat)

    def test_order_and_ties(self):
        devs = [{"id": "1", "category": "boiler", "installed": "2020-01-01"}, {"id": "2", "category": "dryer", "installed": "2020-01-01"},
                {"id": "3", "category": "washer", "installed": "2016-01-01"}, {"id": "4", "category": "washer"}, {"id": "5", "category": "oven", "installed": "2001-01-01"},
                {"id": "6", "category": "fridge", "installed": "2040-01-01"}, {"id": "7", "category": "dryer", "installed": "2020-01-01", "warranty_end": "2028-01-01"},
                {"id": "8", "category": "boiler", "installed": "2013-01-01"}]
        out = node(f"const r=L.rank({json.dumps(devs)},D('2026-12-25'));const i=a=>a.map(x=>x.dev.id);console.log(JSON.stringify([i(r.ranked),i(r.nodate),i(r.future),i(r.unknown)]))")
        # 2, 3, 7 and 8 all start on 1 January 2028: the one furthest through its average life goes first.
        self.assertEqual(out[0], ["8", "3", "2", "7", "1"])
        self.assertEqual(out[1:], [["4"], ["6"], ["5"]])


@unittest.skipUnless(NODE, "node not installed")
class Table(unittest.TestCase):
    def test_every_row_has_a_source(self):
        life, words = node("console.log(JSON.stringify([L.LIFE,L.WORDS]))")
        self.assertEqual(set(life), {"boiler", "washer", "dishwasher", "dryer", "fridge", "solar_inverter", "solar_panels", "heat_pump", "battery"})
        self.assertEqual(set(words), set(life))
        for k, row in life.items():
            self.assertTrue(row["url"].startswith("https://") and row["source"] and row["checked"] >= "2026-12-25", k)
            self.assertLessEqual(row["low"], row["high"])
            self.assertEqual(bool(row["nl"]), bool(row["en"]))
        self.assertIn("oudere bron", life["fridge"]["nl"])

    def test_same_years_as_our_own_lists(self):
        life, brands = node("console.log(JSON.stringify([L.LIFE,L.BATTERY]))")
        self.assertEqual([life["heat_pump"]["low"], life["heat_pump"]["high"]], [loonhet.LIFE["hybrid"], loonhet.LIFE["allelectric"]])
        self.assertEqual({k: brands[next(b for b in brands if k.startswith(b))] for k in (x.key for x in battery.CATALOGUE)},
                         {x.key: x.life_years for x in battery.CATALOGUE})
        self.assertEqual([life["battery"]["low"], life["battery"]["high"]], [min(brands.values()), max(brands.values())])
        self.assertEqual(look("2026-12-25", category="battery", brand="Sessy BV", installed="2025-01-01")[3:5], ["2037-01-01"] * 2)
        self.assertEqual(look("2026-12-25", category="battery", brand="Zendure", installed="2025-01-01")[3:5], ["2035-01-01", "2040-01-01"])


@unittest.skipUnless(NODE, "node not installed")
class Money(unittest.TestCase):
    def test_amounts_people_type(self):
        for text, want in {"1899": 1899, "1.899": 1899, "1.899,50": 1899.5, "1899,50": 1899.5, "€ 1,899.50": 1899.5, "1.899,-": 1899, "499.95": 499.95,
                           "": None, "0": None, "-5": None, "duizend": None, "1e5": None}.items():
            self.assertEqual(node(f"console.log(JSON.stringify(L.euro({json.dumps(text)})))"), want, text)

    def test_which_cost(self):
        c = lambda **d: node(f"console.log(JSON.stringify(L.cost({json.dumps(d)})))")   # noqa: E731
        self.assertEqual(c(replace_cost="2500", price="1800"), {"value": 2500, "paid": False})
        self.assertEqual(c(price="1800"), {"value": 1800, "paid": True})
        self.assertIsNone(c())
        self.assertEqual(c(replace_cost="?", price="1800"), {"value": 1800, "paid": True})

    DEVS = [{"id": "old", "category": "washer", "installed": "2005-01-01", "price": "600"},              # past its window: this year
            {"id": "near", "category": "boiler", "installed": "2012-03-01", "replace_cost": "2400"},      # March 2027: 12 months at least
            {"id": "far", "category": "dryer", "installed": "2021-01-25", "replace_cost": "1000"},        # 25 January 2029: 25 months
            {"id": "blank", "category": "dishwasher", "installed": "2017-02-01"},
            {"id": "later", "category": "solar_panels", "installed": "2020-01-01", "replace_cost": "5000"}]

    def test_years_and_months(self):
        years, month = node(f"const t=D('2026-12-25'),r=L.rank({json.dumps(self.DEVS)},t).ranked,m=L.monthly(r,t);console.log(JSON.stringify(["
                            "L.years(r,t).map(y=>[y.year,y.items.map(x=>x.dev.id),y.sum,y.open]),[m.items.map(i=>[i.x.dev.id,i.months,Math.round(i.amount*100)/100]),m.open.map(x=>x.dev.id),Math.round(m.total)]]))")
        self.assertEqual(years, [[2026, ["old"], 600, 0], [2027, ["blank", "near"], 2400, 1], [2028, [], 0, 0], [2029, ["far"], 1000, 0], [2030, [], 0, 0]])
        self.assertEqual(month[0], [["old", 12, 50], ["near", 12, 200], ["far", 25, 40], ["later", 216, 23.15]])
        self.assertEqual(month[1:], [["blank"], 313])


@unittest.skipUnless(NODE, "node not installed")
class Words(unittest.TestCase):
    def say(self, lang, **dev):
        return node(f"console.log(JSON.stringify(L.text(L.look({json.dumps(dev)},D('2026-12-25')),'{lang}')))")

    def test_sentences(self):
        self.assertEqual(self.say("nl", category="boiler", installed="2016-01-01"), "Je cv-ketel is 10 jaar. Gemiddeld is vervangen aan de orde rond 2031.")
        self.assertEqual(self.say("en", category="boiler", installed="2016-01-01"), "Your boiler is 10 years old. On average, replacing is due around 2031.")
        self.assertEqual(self.say("nl", category="washer", about_year="2010"), "Je wasmachine is ongeveer 16 jaar. Dat is al een mooie leeftijd. Hij kan nog jaren mee, maar houd er rekening mee.")
        self.assertEqual(self.say("nl", category="solar_panels", installed="2000-01-01"), "Je zonnepanelen zijn 26 jaar. Dat is al een mooie leeftijd. Ze kunnen nog jaren mee, maar houd er rekening mee.")
        self.assertIn("nog geen jaar oud", self.say("nl", category="washer", installed="2026-10-01"))
        self.assertIn("is 1 year old", self.say("en", category="washer", installed="2025-10-01"))


HOME = [{"id": "00000001", "name": "Wasmachine Bosch", "category": "washer", "installed": "2014-06-01", "price": "649"},
        {"id": "00000002", "name": "Ketel <zolder>", "category": "boiler", "installed": "2013-02-01"},
        {"id": "00000003", "name": "Droger geheim", "category": "dryer", "installed": "2021-06-01", "replace_cost": "900"},
        {"id": "00000004", "name": "Panelen op dak", "category": "solar_panels", "installed": "2020-01-01"},
        {"id": "00000005", "name": "Oventje", "category": "oven", "installed": "2020-01-01"},
        {"id": "00000006", "name": "Vaatwasser zonder datum", "category": "dishwasher"}]


def section(devices, lang="nl", day="2026-12-25", **opts):
    return node(f"console.log(JSON.stringify(F.html({json.dumps(devices)},D('{day}'),{json.dumps({'lang': lang, **opts})})))")


@unittest.skipUnless(NODE, "node not installed")
class FreeSection(unittest.TestCase):
    def test_first_device_in_full_and_no_other_names(self):
        for lang in ("nl", "en"):
            h = section(HOME, lang)
            self.assertIn("Wasmachine Bosch", h)
            for d in HOME[1:]:
                self.assertNotIn(d["name"].split()[0], re.sub(r"<details.*?</details>", "", h), d["name"])
                self.assertNotIn(d["id"], h)
            self.assertIn("consumentenbond.nl/wasmachine", h)
            self.assertIn("649", h)
            self.assertEqual(h.count("<li>"), 3)                                         # three tips
        h = section(HOME)
        for want in ("Je wasmachine is 12 jaar.", "ongeveer 12 jaar", "rond 2026", "wat jij toen betaalde", "2 andere apparaten</b> zijn binnen 5 jaar",
                     "1 apparaat heeft nog geen datum", "geen betrouwbaar gemiddelde bekend", "Wat zou een nieuwe kosten?", "geen financieel advies", "bekeken op 25 dec 2026"):
            self.assertIn(want, h)
        for want in ("what you paid then", "2 other devices</b>", "What would a new one cost?", "not financial advice"):
            self.assertIn(want, section(HOME, "en"))

    def test_calm_words(self):
        for lang in ("nl", "en"):
            h = section(HOME, lang) + section(HOME[2:], lang)
            self.assertNotRegex(h, r"gaat stuk in|will break|breaks in|%|class=\"[^\"]*(coral|warn|badge no)")

    def test_good_news(self):
        self.assertIn("de komende 5 jaar verwachten we niets groots", section([HOME[3]]))
        self.assertIn("don't expect anything big", section([HOME[3]], "en"))
        self.assertIn("Panelen op dak", section([HOME[3]]))
        self.assertNotIn("Goed nieuws", section([HOME[2]]))

    def test_nothing_to_rank(self):
        self.assertIn("Vul bij een apparaat de datum", section([HOME[5]]))
        h = section([HOME[4]])
        self.assertIn("geen betrouwbaar gemiddelde bekend", h)
        self.assertNotIn("efirst", h)

    def test_old_boiler_goes_to_the_check(self):
        self.assertIn('href="../check/"', section([HOME[1]]))
        self.assertNotIn('href="../check/"', section([{**HOME[1], "installed": "2024-01-01"}]))
        self.assertNotIn('href="../check/"', section([HOME[0]]))
        self.assertIn("Ketel &lt;zolder&gt;", section([HOME[1]]))


@unittest.skipUnless(NODE, "node not installed")
class PlusPlan(unittest.TestCase):
    def test_who_sees_it(self):
        ok = [node(f"console.log(JSON.stringify(F.active({json.dumps(me)})))") for me in
              ({"status": "active", "plan": "plus"}, {"status": "active", "plan": "live"}, {"status": "canceled", "plan": "plus"}, {"status": "expired"}, {}, None)]
        self.assertEqual(ok, [True, True, False, False, False, False])
        with open(os.path.join(WEB, "app.js"), encoding="utf-8") as f:
            app = f.read()
        self.assertIn("meWait = !!(window.ZTPlus && ZTPlus.token());", app)              # no personal link: nothing is asked
        self.assertIn('if (meWait) ZTPlus.call("/api/me")', app)
        self.assertEqual(app.count("/api/me"), 1)

    def test_lock_or_plan(self):
        for lang, line in (("nl", "Wat komt er de komende 5 jaar op je af? Dat zit in Plus."), ("en", "That's in Plus.")):
            free, plus, wait = section(HOME, lang), section(HOME, lang, plus=True), section(HOME, lang, wait=True)
            self.assertEqual((free.count("lockcard"), plus.count("lockcard"), wait.count("lockcard")), (1, 0, 0))
            self.assertIn(line, free)
            self.assertIn('href="../plus/?van=eerst#plans"', free)
            self.assertNotIn("eplan", free + wait)
            self.assertNotIn("Droger geheim", wait)
            for d in ("Wasmachine Bosch", "Ketel &lt;zolder&gt;", "Droger geheim", "Panelen op dak", "Oventje", "Vaatwasser zonder datum"):
                self.assertIn(d, plus)
            self.assertNotIn("<zolder>", plus)

    def test_plan_amounts(self):
        h = section(HOME, plus=True)
        for want in ("Zet per maand ongeveer <b>€\u00a085</b> opzij", "Niet meegeteld, want de kosten zijn nog niet ingevuld: Ketel &lt;zolder&gt;, Panelen op dak.", "<td>2030</td>"):
            self.assertIn(want, h)                                                      # 649/12 + 900/29
        self.assertIn("Set aside about <b>€\u00a085</b> a month", section(HOME, "en", plus=True))
        self.assertNotIn("opzij", section([HOME[1]], plus=True))

    def test_email_switches(self):
        def plan(state, **dev):
            return section([{**HOME[2], **dev}, HOME[0]], plus=True, mail={"state": state})
        self.assertNotIn("6 maanden vooraf", section(HOME, plus=True))                    # the Worker can't write this email yet
        self.assertNotIn("6 maanden vooraf", section(HOME, mail={"state": "on"}))          # not without Plus
        h = plan("on")
        self.assertEqual((h.count("data-remon"), h.count("data-remoff")), (1, 0))           # off by default; the washer's date has passed
        self.assertIn("De mail komt rond 3 dec 2028", h)
        self.assertEqual(plan("on", replace_mail="1").count("data-remoff"), 1)
        self.assertIn("Hiermee zet je ook de gewone herinneringen per mail aan", plan("ready"))
        self.assertIn('href="#cloud"', plan("cloud"))
        self.assertNotIn("data-remon", plan("cloud") + plan("free"))
        mail = lambda day, **d: node(f"console.log(JSON.stringify(V.iso(L.mailDate({json.dumps(d)},D('{day}')))))")   # noqa: E731
        self.assertEqual([mail(d, **HOME[2]) for d in ("2026-12-25", "2029-05-31", "2029-06-01")], ["2029-06-01", "2029-06-01", ""])
        self.assertEqual(mail("2026-12-25", category="oven", installed="2020-01-01"), "")
        with open(os.path.join(WEB, "app.js"), encoding="utf-8") as f:
            app = f.read()
        self.assertIn('out.push({ id: dev.id, k: "replace", d: V.iso(old), n: n });', app)    # only name, kind and date
        self.assertIn('dev.replace_mail === "1" && canReplace && ZVLife.mailDate(dev, today)', app)

    def test_replace_mail_survives(self):
        dev = {**HOME[0], "replace_mail": "1", "replace_cost": "800"}
        old = {k: v for k, v in dev.items() if k not in ("replace_mail", "replace_cost")}
        m = lambda unknown: node(f"console.log(JSON.stringify(V.mergeVault({{devices:[{json.dumps(dev)}]}},{{devices:[{json.dumps(old)}]}},[],false,{json.dumps(unknown)}).devices[0]))")   # noqa: E731
        self.assertEqual([m(["replace_mail"]).get(k) for k in ("replace_mail", "replace_cost")], ["1", None])
        self.assertEqual([m(True).get(k) for k in ("replace_mail", "replace_cost")], ["1", "800"])
        self.assertNotIn("replace_mail", m([]))                                             # really switched off elsewhere

    def test_paper(self):
        for lang in ("nl", "en"):
            h = node(f"console.log(JSON.stringify(F.paper({json.dumps(HOME)},D('2026-12-25'),{{lang:'{lang}'}})))")
            self.assertIn("Ketel &lt;zolder&gt;", h)
            self.assertNotRegex(h, "<form|<button|undefined|NaN")


if __name__ == "__main__":
    unittest.main()
