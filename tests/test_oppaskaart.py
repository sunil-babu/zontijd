"""House-sitter card (web/oppaskaart) and the vault fields it uses: what is on the card, that it fits on one A4, what never
gets on it, and that the card, the yearly checks and replace_cost survive backups, the cloud and a second tab."""
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import vault  # noqa: E402

NODE = shutil.which("node")
VJS = os.path.join(ROOT, "web", "apparaten", "vault.js")
KJS = os.path.join(ROOT, "web", "oppaskaart", "sitter.js")
AT, LATER = "2026-12-25T10:00:00.000Z", "2026-12-25T11:00:00.000Z"
BOILER = {"id": "a1b2c3d4", "name": "Ketel zolder", "category": "boiler", "brand": "Remeha", "model": "Calenta", "serial": "SN12345",
          "price": "1899", "replace_cost": "2500", "seller": "Warmte BV, info@warmte.example", "notes": "geheim", "files": [], "history": []}
HOUSE = {"name": "Thuis", "address": "Dorpsstraat 1", "postcode": "1234 AB"}
STEPS = ("no_heating", "no_hot_water", "no_power", "leak")


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


def node(expr):
    script = (f"const V=require({json.dumps(VJS)}),K=require({json.dumps(KJS)}),"
              "m=(t,s,b)=>t.length*s*(b?0.58:0.53);"           # a wide guess at the font's width
              "const go=(d,l)=>{const c=K.card(d,l),y=K.layout(c,l,m);return {c,y,svg:K.svg(y,'x')}};"
              f"console.log(JSON.stringify({expr}))")
    return json.loads(subprocess.run([NODE, "-e", script], check=True, capture_output=True, text=True).stdout)


def go(data, lang="nl"):
    out = node(f"go({json.dumps(data)},{json.dumps(lang)})")
    out["text"] = re.sub(r"<[^>]+>", " ", out["svg"]).replace("\u00a0", " ")
    return out


def keys(out):
    return [s["key"] for s in out["c"]["sections"]]


@unittest.skipUnless(NODE, "node not installed")
class Card(unittest.TestCase):
    def test_empty_card_leaves_empty_parts_off(self):
        for lang, title in (("nl", "Oppaskaart"), ("en", "House-sitter card")):
            out = go({"devices": [BOILER], "house": HOUSE, "sitter": {"at": AT}}, lang)
            self.assertEqual(keys(out), ["pen", "todo"])
            self.assertTrue(out["y"]["fits"])
            for t in (title, "112", "0800-9009", "zontijd.nl/oppaskaart"):
                self.assertIn(t, out["text"])
        none = go({"devices": [], "house": {}, "sitter": {"at": AT, **{k: "" for k in STEPS}}})
        self.assertEqual(keys(none), ["pen"])

    def test_nothing_private_from_the_vault(self):
        sitter = {"at": AT, "devices": [{"id": "a1b2c3d4", "phone": "023 1234567"}], "me_name": "Sam"}
        out = go({"devices": [BOILER], "house": HOUSE, "sitter": sitter})
        for shown in ("Ketel zolder, Remeha", "info@warmte.example", "023 1234567", "Sam"):
            self.assertIn(shown, out["text"])
        for private in ("SN12345", "1899", "2500", "geheim", "Dorpsstraat", "1234 AB", "Calenta"):
            self.assertNotIn(private, out["svg"])
            self.assertNotIn(private, json.dumps(out["y"]))      # the image is drawn from the same lines
        on = go({"devices": [BOILER], "house": HOUSE, "sitter": {**sitter, "show_address": "1"}})
        self.assertIn("Dorpsstraat 1, 1234 AB", on["text"])

    def test_only_ticked_devices_and_no_stopped_installer(self):
        self.assertNotIn("devices", keys(go({"devices": [BOILER], "sitter": {"at": AT, "devices": [{"id": "ffffffff"}]}})))
        out = go({"devices": [{**BOILER, "installer_status": "gone"}], "sitter": {"at": AT, "devices": [{"id": "a1b2c3d4"}]}})
        self.assertIn("Ketel zolder", out["text"])
        self.assertNotIn("Warmte BV", out["text"])

    def test_typed_html_is_shown_as_text(self):
        bad = "<script>alert(1)</script>"
        fields = node("V.SITTER_FIELDS")
        sitter = {"at": AT, **{k: bad for k in fields}, "show_address": "1",
                  "devices": [{"id": "a1b2c3d4", "phone": bad}], "extra": [{"name": bad, "contact": bad}]}
        dev = {**BOILER, "name": bad, "brand": bad, "seller": bad}
        svg = go({"devices": [dev], "house": {"address": bad}, "sitter": sitter})["svg"]
        self.assertNotIn("<script", svg)
        self.assertGreater(svg.count("&lt;script&gt;"), 20)

    def test_full_card_fits_and_too_long_says_where(self):
        full = {"at": AT, "show_address": "1", "devices": [{"id": "a1b2c3d4", "phone": "023 1234567"}], "extra": [{"name": "Omvormer", "contact": "Zon BV 023 7654321"}],
                **{f"{p}_{k}": v for p in ("me", "second", "neighbour") for k, v in (("name", "Kim de Vries"), ("phone", "06 12345678"))},
                **{k: "Hal, naast de voordeur" for k in ("water", "fuse", "gas", "boiler", "router")},
                **{k: "Woonkamer een keer per week water, de grote plant twee keer." for k in ("plants", "pets", "bins", "post")}}
        for lang in ("nl", "en"):
            out = go({"devices": [BOILER], "house": HOUSE, "sitter": full}, lang)
            self.assertTrue(out["y"]["fits"], lang)
            self.assertEqual(sorted(keys(out)), ["away", "devices", "pen", "todo", "where", "who"])
        long = go({"devices": [], "sitter": {**full, "pets": "kat voeren en aaien " * 30, "plants": "water " * 95}})["y"]
        self.assertEqual((long["fits"], long["long"], long["longTitle"]), (False, "away", "Terwijl ik weg ben"))

    def test_nothing_small_or_outside_the_paper(self):
        out = go({"devices": [], "sitter": {"at": AT, "water": "W" * 200, "pets": "regel een\nregel twee"}})["y"]
        for o in out["ops"]:
            if o["t"] == "text":
                self.assertGreaterEqual(o["size"], 11)
                self.assertLessEqual(o["x"] + len(o["s"]) * o["size"] * (0.58 if o.get("bold") else 0.53), 595 - 36 + 1, o)
            self.assertLessEqual(o["y"], 842 - 30)
        self.assertIn("regel twee", [o.get("s") for o in out["ops"]])

    def test_steps_never_ask_to_open_a_boiler_or_fuse_box(self):
        steps = node("K.STEPS")
        self.assertEqual(tuple(steps), STEPS)
        self.assertEqual(node("V.SITTER_STEPS"), list(STEPS))
        self.assertIn("Maak de ketel niet open", steps["no_heating"][0])
        self.assertIn("Don't unscrew anything", steps["no_power"][1])


class Page(unittest.TestCase):
    FILES = (("web", "oppaskaart", "index.html"), ("web", "oppaskaart", "oppaskaart.js"), ("web", "oppaskaart", "sitter.js"), ("web", "apparaten", "store.js"))

    def test_published_linked_and_both_languages(self):
        html = read("web", "oppaskaart", "index.html")
        self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'))
        self.assertIn("web/oppaskaart", read(".github", "workflows", "pages.yml"))
        self.assertIn('"oppaskaart/", "Kaart voor de oppas", "Card for the house-sitter"', read("web", "assets", "zt.js"))
        for page in ("apparaten", "alles"):
            other = read("web", page, "index.html")
            self.assertIn('href="../oppaskaart/"', other)
            self.assertEqual(other.count('data-l="nl"'), other.count('data-l="en"'), page)

    def test_nothing_is_sent(self):
        for f in self.FILES:
            self.assertNotRegex(read(*f), r"\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|rep\.count", f)
        self.assertNotRegex(read(*self.FILES[0]), r"plus\.js|backup\.js")

    def test_no_field_for_codes_keys_or_dates(self):
        js = read("web", "apparaten", "vault.js")
        table = js[js.index("var SITTER_FIELDS"):js.index("var SITTER_STEPS")]
        self.assertNotRegex(table, r"alarm|code|wifi|password|key|date|from|until")
        self.assertIn("Zet je alarmcode nooit in een bestand of appje.", read(*self.FILES[0]))
        self.assertNotIn('type="date"', read(*self.FILES[0]) + read(*self.FILES[1]))

    def test_privacy_statement(self):
        html = read("web", "privacy", "index.html")
        self.assertEqual(html.count("<code>/oppaskaart/</code>"), 2)
        self.assertEqual(html.count('data-l="nl"'), html.count('data-l="en"'))

    def test_one_place_opens_the_vault(self):
        for page in ("apparaten", "oppaskaart"):
            html = read("web", page, "index.html")
            self.assertLess(html.index("vault.js"), html.index("store.js"))
        self.assertNotIn("indexedDB.open", read("web", "apparaten", "app.js") + read(*self.FILES[1]))


SITTER = {"at": AT, "me_name": "Sam", "leak": "", "show_address": "1", "bogus": "x", "plants": 5,
          "devices": [{"id": "a1b2c3d4", "phone": "06", "serial": "SN"}, {"id": "nope"}, None], "extra": [{"name": "Ketel", "price": "9"}, {}]}
CHECKS = [{"year": 2027, "at": AT, "items": {"smoke": "ok", "gas": "maybe", "Bad Key": "ok"}, "name": "x"},
          {"year": 2027, "at": LATER, "items": {"smoke": "todo"}}, {"year": 2026, "at": AT, "items": {}}, {"year": "2025", "at": AT}, {"year": 2028, "at": "soon"}, 7]
VAULT = {"devices": [BOILER], "house": HOUSE, "sitter": SITTER, "checks": CHECKS}
CLEAN_SITTER = {"at": AT, "me_name": "Sam", "show_address": "1", "leak": "", "devices": [{"id": "a1b2c3d4", "phone": "06"}], "extra": [{"name": "Ketel"}]}
CLEAN_CHECKS = [{"year": 2026, "at": AT, "items": {}}, {"year": 2027, "at": LATER, "items": {"smoke": "todo"}}]


@unittest.skipUnless(NODE, "node not installed")
class VaultFields(unittest.TestCase):
    def clean(self, v):
        return node(f"V.cleanVault({json.dumps(v)})")

    def merge(self, local, remote, prefer, old=False):
        # prefer = this browser changed something, the cloud didn't; else the other way round
        base = remote if prefer else local
        return node(f"V.mergeSync({json.dumps(base)},{json.dumps(remote)},{json.dumps(local)},{json.dumps({'trust': not old})}).vault")

    def tab(self, base, stored, mine):
        return node(f"V.mergeTab({json.dumps(base)},{json.dumps(stored)},{json.dumps(mine)})")

    def test_same_tables_as_the_phone(self):
        js = node("[V.SITTER_FIELDS,V.SITTER_STEPS,V.SITTER_LISTS,V.CHECK_ANSWERS,V.CHECKS_MAX]")
        self.assertEqual(js, json.loads(json.dumps([vault.SITTER_FIELDS, vault.SITTER_STEPS, vault.SITTER_LISTS, vault.CHECK_ANSWERS, vault.CHECKS_MAX])))

    def test_clean_keeps_known_and_drops_unknown(self):
        out = self.clean(VAULT)
        self.assertEqual(out["devices"][0]["replace_cost"], "2500")
        self.assertEqual((out["sitter"], out["checks"]), (CLEAN_SITTER, CLEAN_CHECKS))
        self.assertEqual((vault.clean_sitter(SITTER), vault.clean_checks(CHECKS)), (CLEAN_SITTER, CLEAN_CHECKS))
        long = {"at": AT, "me_name": "x" * 999, "extra": [{"name": "y" * 999}] * 99}
        web = node(f"V.cleanSitter({json.dumps(long)})")
        self.assertEqual(web, vault.clean_sitter(long))
        self.assertEqual((len(web["me_name"]), len(web["extra"]), len(web["extra"][0]["name"])), (80, 15, 80))
        years = [{"year": y, "at": AT, "items": {}} for y in range(2021, 2040)]
        self.assertEqual([c["year"] for c in node(f"V.cleanChecks({json.dumps(years)})")], list(range(2030, 2040)))
        self.assertEqual(node(f"V.cleanChecks({json.dumps(years)})"), vault.clean_checks(years))

    def test_old_vault_still_opens(self):
        out = self.clean({"devices": [{"id": "a1b2c3d4", "name": "x"}], "house": {}})
        self.assertNotIn("sitter", out)
        self.assertNotIn("checks", out)
        self.assertIsNone(vault.clean_sitter(None))

    def test_phone_export_and_web_import_keep_them(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "v.json")
            vault.save(json.loads(json.dumps(VAULT)), path)
            with zipfile.ZipFile(io.BytesIO(vault.export_zip(path, os.path.join(tmp, "f")))) as z:
                back = json.loads(z.read("vault.json"))
        self.assertEqual((back["sitter"], back["checks"], back["devices"][0]["replace_cost"]), (CLEAN_SITTER, CLEAN_CHECKS, "2500"))
        self.assertEqual(self.clean(back)["sitter"], CLEAN_SITTER)

    def test_newest_card_wins_whichever_side_changed(self):
        here, there = {"devices": [], "sitter": {"at": AT, "gas": "hal"}}, {"devices": [], "sitter": {"at": LATER, "gas": "kast"}}
        for prefer in (True, False):
            self.assertEqual(self.merge(here, there, prefer)["sitter"]["gas"], "kast")
            self.assertEqual(self.merge(there, here, prefer)["sitter"]["gas"], "kast")
            self.assertEqual(self.merge(here, {"devices": [], "sitter": {"at": LATER}}, prefer)["sitter"], {"at": LATER})   # deleted elsewhere
            both = self.merge({"devices": [], "checks": [CHECKS[0]]}, {"devices": [], "checks": CHECKS[1:3]}, prefer)["checks"]
            self.assertEqual(both, CLEAN_CHECKS)

    def test_a_copy_from_an_older_script_deletes_nothing(self):
        old = {"devices": [{k: v for k, v in BOILER.items() if k != "replace_cost"}], "house": HOUSE}
        for prefer in (True, False):
            out = self.merge(VAULT, old, prefer, True)
            self.assertEqual((out["sitter"], out["checks"], out["devices"][0]["replace_cost"]), (CLEAN_SITTER, CLEAN_CHECKS, "2500"))
        self.assertNotIn("replace_cost", self.merge(VAULT, old, False)["devices"][0])      # a new script: really emptied elsewhere
        app = read("web", "apparaten", "sync.js")
        self.assertIn("{ v: 1, f: 3, vault: snap, fields: V.FIELDS,", app)
        self.assertIn("r.f >= 3 ? r.old || 0 : rver", app)

    def test_two_tabs(self):
        base = {"devices": [BOILER], "house": HOUSE, "sitter": {"at": AT, "gas": "hal", "fuse": "hal"}}
        b = json.loads(json.dumps(base))
        b["devices"][0]["brand"] = "Nefit"
        b["devices"].append({"id": "bbbbbbbb", "name": "WTW"})
        b["sitter"].update(at=LATER, gas="kast")
        mine = json.loads(json.dumps(base))
        mine["devices"][0]["price"] = "2000"
        mine["devices"].append({"id": "cccccccc", "name": "Droger"})
        mine["sitter"].update(at="2026-12-25T10:30:00.000Z", fuse="gang")
        out = self.tab(base, b, mine)
        self.assertEqual((out["devices"][0]["brand"], out["devices"][0]["price"]), ("Nefit", "2000"))
        self.assertEqual({d["id"] for d in out["devices"]}, {"a1b2c3d4", "bbbbbbbb", "cccccccc"})
        self.assertEqual(out["sitter"], {"at": LATER, "gas": "kast", "fuse": "gang"})
        gone = {"devices": [], "house": HOUSE, "sitter": base["sitter"]}
        self.assertEqual(self.tab(base, gone, base)["devices"], [])           # removed in the other tab
        self.assertEqual(self.tab(base, base, gone)["devices"], [])           # removed here
        self.assertEqual(len(self.tab(base, gone, mine)["devices"]), 2)       # removed there but changed here: kept
        self.assertEqual(self.tab(base, base, {**base, "sitter": {"at": LATER}})["sitter"], {"at": LATER})


if __name__ == "__main__":
    unittest.main()
