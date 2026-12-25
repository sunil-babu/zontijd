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
    script = (f"const V=require({json.dumps(os.path.join(WEB, 'apparaten', 'vault.js'))}),H=require({json.dumps(os.path.join(WEB, 'huischeck', 'checks.js'))});"
              f"\n;console.log(JSON.stringify({expr}))")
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
        for f in ("checks.js",):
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


if __name__ == "__main__":
    unittest.main()
