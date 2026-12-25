"""House check (web/huischeck): the results, the year, what the vault suggests, and that nobody can take the certificate for
an official inspection. The picture and the message never get an address, a name or an open item."""
import json
import os
import re
import shutil
import subprocess
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = shutil.which("node")
WEB = os.path.join(ROOT, "web")
AT = "2026-12-25T10:00:00.000Z"
DAY = {"y": 2026, "m": 12, "d": 25}
KEYS = ["smoke_alarm", "smoke_age", "rcd", "boiler", "co_alarm", "gas_hose", "main_tap", "ventilation", "dryer", "house_number", "escape", "papers"]
ALL_OK = {k: "ok" for k in KEYS}
SELF = {"nl": "Zelf gecheckt door de bewoner. Geen officiële keuring.", "en": "Checked by the resident. Not an official inspection."}
BUYER = {"nl": "Geen bouwkundig rapport. Vervangt niet wat een verkoper moet melden.", "en": "Not a survey. Does not replace what a seller has to disclose."}


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


def node(expr):
    script = (f"const V=require({json.dumps(os.path.join(WEB, 'apparaten', 'vault.js'))}),H=require({json.dumps(os.path.join(WEB, 'huischeck', 'checks.js'))}),"
              f"C=require({json.dumps(os.path.join(WEB, 'huischeck', 'certificate.js'))});console.log(JSON.stringify({expr}))")
    run = subprocess.run([NODE, "-e", script], capture_output=True, text=True, env={**os.environ, "TZ": "Europe/Amsterdam"})
    if run.returncode:
        raise AssertionError(run.stderr[-600:])
    return json.loads(run.stdout)


def check(items, year=2027, at=AT):
    return {"year": year, "at": at, "items": items}


@unittest.skipUnless(NODE, "node not installed")
class Results(unittest.TestCase):
    def title(self, items, lang="nl"):
        return node(f"[H.result({json.dumps(items)}).kind, H.title(H.result({json.dumps(items)}),2027,{json.dumps(lang)})]")

    def test_every_result(self):
        self.assertEqual(node("H.LIST.map(x=>x.key)"), KEYS)
        self.assertEqual(self.title(ALL_OK), ["ok", "Goedgekeurd 2027"])
        self.assertEqual(self.title({**ALL_OK, "dryer": "na", "gas_hose": "na"}), ["ok", "Goedgekeurd 2027"])
        self.assertEqual(self.title({**ALL_OK, "rcd": "skip"}), ["done", "Zelfcheck gedaan"])
        self.assertEqual(self.title({**ALL_OK, "dryer": "todo", "papers": "todo"}), ["todo", "Bijna! Nog 2"])
        self.assertEqual(self.title({**ALL_OK, "dryer": "todo", "rcd": "skip"}), ["todo", "Bijna! Nog 1"])
        self.assertEqual([self.title(i, "en")[1] for i in (ALL_OK, {**ALL_OK, "rcd": "skip"}, {**ALL_OK, "rcd": "todo"})],
                         ["All good for 2027", "Self-check done", "Almost! 1 to go"])
        # Nothing looked at at all is no "Goedgekeurd".
        self.assertEqual(self.title({k: "na" for k in KEYS})[0], "done")

    def test_half_way(self):
        r = node(f"[H.result({json.dumps({'smoke_alarm': 'ok', 'rcd': 'skip', 'papers': 'constructor', 'x': 'ok'})}), H.minutes({{}}), H.minutes({json.dumps(ALL_OK)}), H.result(null).kind]")
        self.assertEqual((r[0]["kind"], r[0]["finished"], r[0]["answered"], r[0]["total"], len(r[0]["open"])), ("", False, 2, 12, 10))
        self.assertEqual((r[1], r[2], r[3]), (15, 0, ""))      # "in 15 minutes"

    def test_year_changes_on_1_november(self):
        self.assertEqual(node("[[2026,1,1],[2026,10,31],[2026,11,1],[2026,12,31],[2027,1,1],[2027,11,1]].map(d=>H.yearOf({y:d[0],m:d[1],d:d[2]}))"),
                         [2026, 2026, 2027, 2027, 2027, 2028])

    def test_no_year_in_the_code(self):
        for f in ("checks.js", "certificate.js", "huischeck.js"):
            self.assertNotIn("2027", read("web", "huischeck", f))

    def test_one_per_year_and_last_year_is_remembered(self):
        old, new = check({**ALL_OK, "dryer": "todo"}, 2026, "2026-10-01T10:00:00.000Z"), check({"rcd": "ok"}, 2027)
        newer = check({"rcd": "skip"}, 2027, "2026-12-26T10:00:00.000Z")
        out = node(f"(()=>{{const c=V.cleanChecks({json.dumps([new, old, newer])});return {{n:c.length, now:H.current(c,2027).items, was:H.result(H.before(c,2027).items).todo, last:H.lastFinished(c).year, first:H.before(c,2026)}}}})()")
        self.assertEqual(out, {"n": 2, "now": {"rcd": "skip"}, "was": ["dryer"], "last": 2026, "first": None})

    def test_next_date_is_a_year_later_in_local_time(self):
        self.assertEqual(node("['2026-12-25T10:00:00.000Z','2026-12-31T23:30:00.000Z','2028-02-29T12:00:00.000Z'].map(a=>V.iso(H.nextDay({at:a})))"),
                         ["2027-12-25", "2028-01-01", "2029-02-28"])


@unittest.skipUnless(NODE, "node not installed")
class Items(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.list = node("H.LIST")

    def test_every_item_is_complete(self):
        for x in self.list:
            for f in ("title", "short", "how", "why", "next"):
                self.assertEqual(len([t for t in x[f] if t.strip()]), 2, (x["key"], f))
            self.assertTrue(x["src"][1].startswith("https://"), x["key"])
        self.assertEqual(node("H.CHECKED"), "2026-12-25")

    def test_electricity_warning_word_for_word(self):
        rcd = self.list[2]
        self.assertEqual(rcd["warn"][0], "Zet computers uit. Is iemand in huis afhankelijk van elektrische medische apparatuur? Sla deze test dan over en vraag je installateur.")
        self.assertEqual([x["key"] for x in self.list if x.get("warn") or x.get("skip")], ["rcd"])

    def test_emergency_steps_where_gas_or_co_can_be_the_matter(self):
        self.assertEqual({x["key"]: x["help"] for x in self.list if x.get("help")}, {"boiler": ["gas", "co"], "co_alarm": ["co"], "gas_hose": ["gas"]})
        e = node("H.EMERGENCY")
        for text in e["gas"]:
            self.assertIn("0800-9009", text)
            self.assertIn("112", text)
        self.assertIn("Call only once you are outside", e["gas"][1])
        self.assertIn("112", e["co"][0])

    def test_never_open_anything(self):
        text = json.dumps(self.list, ensure_ascii=False)
        for ok in ("Schroef niets open", "Maak een toestel nooit zelf open", "Maak de slang niet los"):
            self.assertIn(ok, text)
        for bad in re.findall(r"[^.]*\b(?:schroef|maak)[^.]*\b(?:los|open)\b[^.]*\.", text, re.I):
            self.assertRegex(bad, r"(?i)\b(niet|niets|nooit)\b")

    def test_vault_only_suggests(self):
        def s(key, devs, lang="nl"):
            return node(f"H.suggest({json.dumps(key)},{json.dumps(devs)},{json.dumps(DAY)},{json.dumps(lang)})")
        boiler = {"id": "a1b2c3d4", "name": "Ketel", "category": "boiler", "installed": "2015-01-01"}
        self.assertEqual(s("boiler", [{**boiler, "last_service": "2024-12-25"}]), {"answer": "ok", "text": "Ketel: laatste beurt op 25 december 2024."})
        self.assertEqual(s("boiler", [{**boiler, "last_service": "2024-12-24"}])["answer"], "todo")
        self.assertEqual(s("boiler", [boiler])["answer"], "todo")
        self.assertEqual(s("boiler", [{**boiler, "installed": ""}])["answer"], "")
        self.assertEqual(s("boiler", [{**boiler, "last_service": "2026-01-01"}, {**boiler, "id": "b1b2c3d4"}])["answer"], "todo")
        vent = {"id": "c1b2c3d4", "category": "ventilation", "installed": "2026-01-01"}
        self.assertIn("new filters were due on 1 July 2026", s("ventilation", [vent], "en")["text"])
        self.assertEqual(s("dryer", [{"id": "d1b2c3d4", "category": "dryer", "name": "Bosch"}])["text"], "Bosch staat in je Apparaten.")
        paper = {**boiler, "files": [{"name": "x.pdf", "kind": "invoice"}]}
        self.assertEqual(s("papers", [paper])["answer"], "ok")
        self.assertEqual(s("papers", [paper, vent])["text"], "Bij 1 van je 2 apparaten zit nog geen factuur of garantiebewijs: Ventilatie (WTW).")
        for key in KEYS:
            self.assertIsNone(s(key, []), key)


@unittest.skipUnless(NODE, "node not installed")
class Certificate(unittest.TestCase):
    CASES = {"ok": ALL_OK, "todo": {**ALL_OK, "dryer": "todo", "gas_hose": "todo"}, "skip": {**ALL_OK, "rcd": "skip", "dryer": "na"}}

    def test_what_is_on_the_picture(self):
        s = node(f"C.share({json.dumps(check(self.CASES['skip']))},'nl')")
        self.assertEqual((s["title"], s["over"], s["date"], s["counts"], s["cta"], s["example"]),
                         ("Zelfcheck gedaan", "Huischeck 2027", "25 december 2026", ["10 punten nagelopen", "1 niet van toepassing", "1 overgeslagen"], "Doe de check: zontijd.nl/huischeck", ""))
        self.assertEqual(node(f"C.share({json.dumps(check(ALL_OK))},'en',true).example"), "EXAMPLE")

    def test_nothing_private_or_open_on_picture_and_message(self):
        shorts = node("H.LIST.map(x=>x.short.concat(x.title,x.next))")
        for name, items in self.CASES.items():
            c = {**check(items), "address": "Dorpsstraat 1", "name": "Sanne"}
            for lang in ("nl", "en"):
                s, words, msg = node(f"[C.share({json.dumps(c)},'{lang}'),C.words(C.share({json.dumps(c)},'{lang}')),C.message({json.dumps(c)},'{lang}')]")
                text = json.dumps(s, ensure_ascii=False) + words + msg
                for t in ["Dorpsstraat", "Sanne"] + [x for row in shorts for x in row]:
                    self.assertNotIn(t, text, (name, lang))
                self.assertNotRegex(msg, r"(?i)nog \d|to go|overgeslagen|skipped")
                self.assertIn(SELF[lang], words)
                self.assertIn("https://zontijd.nl/huischeck/", msg)

    def test_what_is_painted(self):
        # Every text that lands on the canvas, with card.js' own brushes.
        script = ("const fs=require('fs');global.window={};eval(fs.readFileSync(" + json.dumps(os.path.join(WEB, "jaar", "card.js")) + ",'utf8'));"
                  "const C=require(" + json.dumps(os.path.join(WEB, "huischeck", "certificate.js")) + "),out=[];"
                  "for(const [c,l] of " + json.dumps([[check(i), l] for i in self.CASES.values() for l in ("nl", "en")]) + "){const t=[];"
                  "const g=new Proxy({},{get:(o,k)=>k==='fillText'?(s,x,y)=>t.push([s,x,y]):k==='measureText'?s=>({width:s.length*20}):k in o?o[k]:()=>{},set:(o,k,v)=>(o[k]=v,true)});"
                  "C.paint({getContext:()=>g},C.share(c,l,true),window.ZTCard.brush);out.push(t)}console.log(JSON.stringify(out))")
        runs = json.loads(subprocess.run([NODE, "-e", script], check=True, capture_output=True, text=True).stdout)
        self.assertEqual(len(runs), 6)
        for i, texts in enumerate(runs):
            flat = " ".join(t[0] for t in texts)
            self.assertIn(SELF["en" if i % 2 else "nl"], flat)
            self.assertIn("zontijd.nl/huischeck", flat)
            self.assertIn("EXAMPLE" if i % 2 else "VOORBEELD", flat)
            title = next(t for t in texts if t[2] == 500)
            below = [t for t in texts if t[2] > title[2]]
            self.assertTrue(SELF["en" if i % 2 else "nl"].startswith(below[0][0]))      # straight under the title
            self.assertTrue(all(0 < t[2] < 1350 for t in texts))

    def test_buyers_page(self):
        items = {**ALL_OK, "dryer": "todo", "rcd": "skip"}
        del items["papers"]
        for lang, title, todo, open_ in (("nl", "Zelfcheck 2027", "Nog doen", "Niet beantwoord"), ("en", "Self-check 2027", "Still to do", "Not answered")):
            html = node(f"C.buyer({json.dumps(check(items))},'{lang}','')")
            for t in (title, SELF[lang], BUYER[lang], todo, open_, "ZonTijd"):
                self.assertIn(t, html)
            self.assertNotRegex(html, "Goedgekeurd|All good")
            self.assertEqual(html.count("<tr>"), 13)
        html = node(f"C.buyer({json.dumps(check(ALL_OK))},'nl','<script>x</script> 1')")
        self.assertIn("&lt;script&gt;", html)
        self.assertNotIn("<script", html)

    def test_no_official_words(self):
        for f in os.listdir(os.path.join(WEB, "huischeck")):
            if f.endswith((".js", ".html", ".css")):
                self.assertNotRegex(read("web", "huischeck", f), r"\bAPK\b|(?i:gecertificeerde? huis|\bis gecertificeerd|keurmerk van)")
        shown = json.dumps(node(f"['nl','en'].map(l=>[C.share({json.dumps(check(ALL_OK))},l),C.buyer({json.dumps(check(ALL_OK))},l,''),C.message({json.dumps(check(ALL_OK))},l)])"))
        self.assertNotRegex(shown, r"(?i)gecertificeerd|certified|approved|APK|<svg|<img")


class Page(unittest.TestCase):
    FILES = ("index.html", "huischeck.js", "checks.js", "certificate.js")

    def test_published_linked_and_both_languages(self):
        self.assertIn(" web/huischeck ", read(".github", "workflows", "pages.yml"))
        self.assertIn('["huischeck", "huischeck/", "Huischeck " + check, "House check " + check, "In 15 minuten veilig en op orde", "Safe and in order in 15 minutes"]',
                      read("web", "assets", "zt.js"))
        for page in ("huischeck", "apparaten", "alles", "huispaspoort"):
            html = read("web", page, "index.html")
            self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'), page)
            if page not in ("huischeck", "apparaten"):
                self.assertIn('href="../huischeck/"', html)
        self.assertIn('href="../huischeck/"', read("web", "apparaten", "app.js"))
        for page in ("contract", "rapport"):
            self.assertNotIn("huischeck", read("web", page, "index.html"))

    def test_nothing_is_sent(self):
        for f in self.FILES:
            self.assertNotRegex(read("web", "huischeck", f), r"\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|rep\.count|indexedDB\.open", f)
        self.assertNotRegex(read("web", "huischeck", "index.html"), r"plus\.js|backup\.js")

    def test_passport_page_is_off_by_default(self):
        html = read("web", "huispaspoort", "index.html")
        self.assertIn('<input type="checkbox" id="withcheck">', html)
        self.assertIn("if (check && box.checked)", read("web", "huispaspoort", "pack.js"))

    def test_link_picture(self):
        size = os.path.getsize(os.path.join(WEB, "huischeck", "og.jpg"))
        self.assertTrue(10_000 < size < 300_000, size)
        self.assertIn("https://zontijd.nl/huischeck/og.jpg", read("web", "huischeck", "index.html"))


if __name__ == "__main__":
    unittest.main()
