"""Device vault on the website (web/apparaten): vault.js follows the same rules as vault.py, the calendar
file is valid, and the zip backup swaps both ways with the phone's export."""

import base64
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.parse
import zipfile
from datetime import date
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import vault  # noqa: E402

NODE = shutil.which("node")
JS = os.path.join(ROOT, "web", "apparaten", "vault.js")
TODAY = date(2026, 12, 16)

DEVICES = [
    {"id": "a1b2c3d4", "name": "Boiler", "category": "boiler", "brand": "Remeha", "installed": "2026-01-10",
     "history": [{"date": "2026-02-01", "kind": "service"}]},
    {"id": "0000beef", "name": "WTW", "category": "ventilation", "installed": "2025-07-01",
     "history": [{"date": "2026-06-20", "kind": "filters"}]},
    {"id": "11112222", "name": "Charger", "category": "ev_charger", "brand": "Zaptec Go", "bought": "2021-12-31"},
    {"id": "33334444", "name": "Micros", "category": "solar_inverter", "brand": "Enphase", "installed": "2019-05-01"},
    {"id": "55556666", "name": "Dishwasher", "category": "dishwasher", "bought": "29-02-2024", "warranty_years": "2,5"},
    {"id": "77778888", "name": "Fridge", "category": "fridge", "bought": "2025-02-10", "warranty_end": "2027-01-20"},
    {"id": "9999aaaa", "name": "Heat pump", "category": "heat_pump", "service_months": "0", "installed": "2024-03-03"},
    {"id": "bbbbcccc", "name": "Mystery", "category": "nope"},
    {"id": "ddddeeee", "name": "Boiler 2", "category": "boiler", "installed": "2025-12-20", "last_service": "2025-12-20"},
    # Came with the house, no dates: no warranty countdown, upkeep due now until it is logged.
    {"id": "eeee0001", "name": "Old WTW", "category": "ventilation", "date_known": "house", "about_year": "2009"},
    {"id": "eeee0002", "name": "Old boiler", "category": "boiler", "date_known": "unknown",
     "history": [{"date": "2026-03-01", "kind": "service"}]},
]


def node(script):
    return subprocess.run([NODE, "-e", f"const V=require({json.dumps(JS)});" + script],
                          check=True, capture_output=True, text=True).stdout


def d(x):
    return x.isoformat() if x else None


class Page(unittest.TestCase):
    def test_both_languages_and_deploy(self):
        with open(os.path.join(ROOT, "web", "apparaten", "index.html"), encoding="utf-8") as f:
            page = f.read()
        self.assertEqual(page.count('data-l="nl"'), page.count('data-l="en"'))
        with open(os.path.join(ROOT, ".github", "workflows", "pages.yml"), encoding="utf-8") as f:
            self.assertIn("web/apparaten", f.read())
        with open(os.path.join(ROOT, "web", "assets", "zt.js"), encoding="utf-8") as f:
            self.assertIn('["house", "apparaten/", "Mijn huis", "My house"', f.read())   # one of the four menu items

    def test_nothing_is_sent(self):
        """The vault never talks to a server: no fetch or XHR in its code, only the anonymous count."""
        for name in ("vault.js", "store.js", "lifespan.js", "eerst.js", "app.js"):
            with open(os.path.join(ROOT, "web", "apparaten", name), encoding="utf-8") as f:
                code = f.read()
            self.assertNotRegex(code, r"\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket", name)


@unittest.skipUnless(NODE, "node not installed")
class SameAsPhone(unittest.TestCase):
    def test_tables(self):
        js = json.loads(node("console.log(JSON.stringify({c:V.CATEGORIES,e:V.EXTRA_TASKS,f:V.FIELDS,h:V.HOUSE_FIELDS}))"))
        self.assertEqual(set(js["c"]), set(vault.CATEGORIES))
        for k, (label, years, months, note) in vault.CATEGORIES.items():
            self.assertEqual(js["c"][k][1], label, k)
            self.assertEqual(js["c"][k][2:4], [years, months], k)
            self.assertEqual(js["c"][k][5], note, k)
        for k, rows in vault.EXTRA_TASKS.items():
            self.assertEqual([[r[0], r[3], r[4]] for r in js["e"][k]], [[r[0], r[2], r[3]] for r in rows])
        self.assertEqual(js["f"], list(vault.FIELDS))
        self.assertEqual(js["h"], list(vault.HOUSE_FIELDS))

    def test_dates_and_reminders(self):
        t = {"y": TODAY.year, "m": TODAY.month, "d": TODAY.day}
        out = json.loads(node(
            f"const D={json.dumps(DEVICES)},t={json.dumps(t)};"
            "console.log(JSON.stringify({s:D.map(x=>{const s=V.status(x,t,'en');return {w:V.iso(s.warranty_end),b:s.basis,"
            "left:s.days_left,t:s.tasks.map(k=>[k.task,k.months,V.iso(k.last),V.iso(k.next),k.in])}}),"
            "u:V.upcoming({devices:D},t,'en').map(u=>[u.dev.id,u.kind,u.days])}))"))
        names = {"your papers": "papers", "maker's standard": "maker", "estimate": "estimate", "": ""}
        for dev, js in zip(DEVICES, out["s"]):
            st = vault.status(dev, TODAY)
            self.assertEqual(js["w"] or None, d(st["warranty_end"]), dev["name"])
            self.assertEqual(js["b"], names[st["basis"]], dev["name"])
            self.assertEqual(js["left"], st["days_left"], dev["name"])
            self.assertEqual(js["t"], [[k["task"], k["months"], d(k["last"]) or "", d(k["next"]) or "", k["in"]]
                                       for k in st["tasks"]], dev["name"])
        py = vault.reminders({"devices": DEVICES}, TODAY, {})
        self.assertEqual(len(out["u"]), len(py))
        self.assertTrue(out["u"], "the sample should have something coming up")

    def test_unknown_date(self):
        t = {"y": TODAY.year, "m": TODAY.month, "d": TODAY.day}
        out = json.loads(node(
            f"const D={json.dumps(DEVICES[-2:])},t={json.dumps(t)};"
            "console.log(JSON.stringify(D.map(x=>{const s=V.status(x,t,'en');return {w:s.warranty_end,u:s.unknown,r:s.rough_end,"
            "t:s.tasks.map(k=>[k.task,!!k.unknown,k.in])}})))"))
        self.assertEqual(out[0], {"w": None, "u": True, "r": 2011, "t": [["service", True, 0], ["filters", True, 0]]})
        self.assertEqual(out[1]["t"], [["service", False, 75]])   # a logged service counts from then
        for dev, js in zip(DEVICES[-2:], out):
            st = vault.status(dev, TODAY)
            self.assertTrue(st["unknown"])
            self.assertEqual(st["rough_end"], js["r"])
            self.assertEqual([[k["task"], bool(k.get("unknown")), k["in"]] for k in st["tasks"]], js["t"])
        # The phone sends each "do it now" once, not again every day.
        first = vault.reminders({"devices": DEVICES[-2:-1]}, TODAY, {})
        sent = dict.fromkeys(k for k, _ in first)
        self.assertEqual(len(first), 2)
        self.assertEqual(vault.reminders({"devices": DEVICES[-2:-1]}, date(2026, 12, 20), sent), [])
        self.assertIn("Not known when Old WTW last had new filters", first[1][1] + first[0][1])

    def test_dutch_text(self):
        t = {"y": TODAY.year, "m": TODAY.month, "d": TODAY.day}
        out = json.loads(node(f"console.log(JSON.stringify(V.upcoming({{devices:{json.dumps(DEVICES)}}},{json.dumps(t)},'nl').map(u=>u.text)))"))
        self.assertTrue(any("garantie" in x.lower() for x in out), out)
        self.assertTrue(any("onderhoudsbeurt" in x for x in out), out)

    def test_calendar(self):
        t = {"y": TODAY.year, "m": TODAY.month, "d": TODAY.day}
        cal = json.loads(node(f"console.log(JSON.stringify(V.calendar({{devices:{json.dumps(DEVICES)}}},{json.dumps(t)},'nl',new Date('2026-12-16T10:00:00Z'))))"))
        text = cal["text"]
        self.assertTrue(text.startswith("BEGIN:VCALENDAR\r\n") and text.endswith("END:VCALENDAR\r\n"))
        lines = text.split("\r\n")
        for line in lines:
            self.assertLessEqual(len(line.encode()), 75, line)
        unfolded = text.replace("\r\n ", "")
        self.assertEqual(unfolded.count("BEGIN:VEVENT"), cal["events"])
        self.assertEqual(unfolded.count("BEGIN:VEVENT"), unfolded.count("END:VEVENT"))
        self.assertEqual(unfolded.count("BEGIN:VALARM"), unfolded.count("END:VALARM"))
        self.assertIn("UID:a1b2c3d4-service@zontijd.nl", unfolded)
        self.assertIn("RRULE:FREQ=MONTHLY;INTERVAL=12", unfolded)
        self.assertIn("UID:0000beef-filters@zontijd.nl", unfolded)
        # Expired warranties (the Zaptec ends 31 Dec 2026, still ahead; Boiler 2's 2-year runs to 2027) stay in.
        self.assertIn("UID:11112222-warranty@zontijd.nl", unfolded)
        # No event starts in the past: an overdue service moves to today.
        starts = re.findall(r"DTSTART;VALUE=DATE:(\d{8})", unfolded)
        self.assertTrue(starts and min(starts) >= "20261216", starts)

    def test_zip_from_web_opens_in_python(self):
        data = {"devices": [DEVICES[0] | {"files": [{"name": "20261216-101010-plate-x.jpg", "kind": "plate"}]}], "house": {"name": "Thuis"}}
        b64 = node(
            f"const j=new TextEncoder().encode(JSON.stringify({json.dumps(data)}));"
            "const z=V.zip([{name:'vault.json',data:j},{name:'files/a1b2c3d4/20261216-101010-plate-x.jpg',data:new Uint8Array([1,2,3,255])}]);"
            "process.stdout.write(Buffer.from(z).toString('base64'))")
        zf = zipfile.ZipFile(io.BytesIO(base64.b64decode(b64)))
        self.assertIsNone(zf.testzip())
        self.assertEqual(json.loads(zf.read("vault.json"))["house"]["name"], "Thuis")
        self.assertEqual(zf.read("files/a1b2c3d4/20261216-101010-plate-x.jpg"), bytes([1, 2, 3, 255]))

    def test_phone_zip_opens_on_web(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, root = os.path.join(tmp, "v.json"), os.path.join(tmp, "files")
            data = {"devices": [dict(DEVICES[0], files=[], history=[])]}
            dev = data["devices"][0]
            name = vault.store_file(dev, "invoice", "bon.pdf", b"%PDF-1.4 hello" * 50, root)
            dev["files"].append({"name": "../../etc/passwd", "kind": "evil"})
            vault.save(data, path)
            blob = vault.export_zip(path, root)
        out = json.loads(node(
            f"V.unzip(new Uint8Array(Buffer.from({json.dumps(base64.b64encode(blob).decode())},'base64'))).then(es=>{{"
            "const j=es.find(e=>e.name==='vault.json');const v=V.cleanVault(JSON.parse(new TextDecoder().decode(j.data)));"
            "console.log(JSON.stringify({names:es.map(e=>e.name),files:v.devices[0].files.map(f=>f.name),"
            "size:es.filter(e=>e.name.startsWith('files/')).map(e=>e.data.length)}))})"))
        self.assertIn(f"files/a1b2c3d4/{name}", out["names"])
        self.assertEqual(out["files"], [name])           # the bad file name is dropped
        self.assertEqual(out["size"], [len(b"%PDF-1.4 hello" * 50)])

    def test_names(self):
        out = json.loads(node("console.log(JSON.stringify([V.safeName('../a b/ç.jpg'),V.safeName('...'),"
                              "V.validFile('a1b2c3d4','x.jpg'),V.validFile('A1','x.jpg'),V.validFile('a1b2c3d4','../x'),"
                              "/^[0-9a-f]{8}$/.test(V.newId())]))"))
        self.assertEqual(out[0], vault.safe_name("../a b/ç.jpg"))
        self.assertEqual(out[1], vault.safe_name("..."))
        self.assertEqual(out[2:], [True, False, False, True])

    def test_no_device_gets_the_house_id(self):
        """00000000 stands for the house itself in the email list (the yearly house check)."""
        raw = json.dumps({"devices": [{"id": "00000000", "name": "x"}], "house": {"homecheck_mail": "1", "bogus": "x"}})
        out = json.loads(node(
            "let n=0;const real=crypto.getRandomValues.bind(crypto);crypto.getRandomValues=a=>n++?real(a):a.fill(0);const first=V.newId();n=0;"
            f"console.log(JSON.stringify([V.HOUSE_ID,first,V.cleanVault({raw})]))"))
        self.assertEqual((out[0], vault.HOUSE_ID), ("00000000", "00000000"))
        for i in (out[1], out[2]["devices"][0]["id"]):
            self.assertRegex(i, r"^[0-9a-f]{8}$")
            self.assertNotEqual(i, "00000000")
        self.assertEqual(out[2]["house"], {"homecheck_mail": "1"})
        with mock.patch("vault.secrets.token_hex", side_effect=["00000000", "a1b2c3d4"]):
            self.assertEqual(vault.new_id(), "a1b2c3d4")

    def test_phone_house_form_keeps_the_email_switch(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "v.json")
            vault.save({"devices": [], "house": {"name": "Oud", "homecheck_mail": "1"}}, path)
            vault.handle_post({"action": "house", "name": "Thuis"}, [], path, tmp)
            self.assertEqual((vault.load(path)["house"]["name"], vault.load(path)["house"]["homecheck_mail"]), ("Thuis", "1"))

    def test_yearly_reminder(self):
        once, yearly = json.loads(node("console.log(JSON.stringify([0,1].map(y=>V.reminder('x',{y:2027,m:12,d:25},'S','D',new Date(0),y))))"))
        self.assertNotIn("RRULE", once)
        self.assertIn("DTSTART;VALUE=DATE:20271225", yearly)
        self.assertEqual(yearly.replace("RRULE:FREQ=YEARLY\r\n", ""), once)


@unittest.skipUnless(NODE, "node not installed")
class ExtraReminders(unittest.TestCase):
    DEV = {"id": "a1b2c3d4", "name": "Ketel", "category": "boiler", "installed": "2026-02-10"}

    def rem(self, day, **extra):
        return json.loads(node(f"console.log(JSON.stringify(V.extraReminders({json.dumps({**self.DEV, **extra})},V.parseDay('{day}')).map(x=>[x[0],V.iso(x[1])])))"))

    def test_off_unless_switched_on(self):
        self.assertEqual(self.rem("2026-12-25"), [])
        self.assertEqual(self.rem("2026-12-25", claim_check="2027-01-08", street_yearly="1"), [["claim", "2027-01-08"], ["street", "2027-02-10"]])
        self.assertEqual(self.rem("2027-01-16", claim_check="2027-01-08"), [])                  # over
        self.assertEqual(self.rem("2027-02-12", street_yearly="1", last_service="2027-02-11"), [["street", "2028-02-11"]])
        self.assertEqual(self.rem("2027-02-12", street_yearly="1", installed="", date_known="unknown"), [])

    def test_fields_survive_export_and_import(self):
        self.assertEqual(json.loads(node("console.log(JSON.stringify(V.FIELDS))")), list(vault.FIELDS))
        dev = {**self.DEV, "claim_check": "2027-01-08", "street_yearly": "1"}
        web = json.loads(node(f"console.log(JSON.stringify(V.cleanVault({json.dumps({'devices': [dev, self.DEV]})}).devices))"))
        self.assertEqual((web[0]["claim_check"], web[0]["street_yearly"]), ("2027-01-08", "1"))
        self.assertNotIn("claim_check", web[1])                                                 # an old vault still opens
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "v.json")
            vault.save({"devices": [dev], "house": {}}, path)
            self.assertEqual(vault.load(path)["devices"][0]["claim_check"], "2027-01-08")
            with zipfile.ZipFile(io.BytesIO(vault.export_zip(path, os.path.join(tmp, "f")))) as z:
                back = json.loads(z.read("vault.json"))["devices"][0]
            self.assertEqual((back["claim_check"], back["street_yearly"]), ("2027-01-08", "1"))

    def test_the_other_version_survives_and_is_cleaned(self):
        other = [{"k": "brand", "v": "Nefit"}, {"k": "brand", "v": "Nefit"}, {"k": "brand", "v": "Remeha"}, {"k": "claim_check", "v": "2027-01-01"}, {"k": "x", "v": "y"}, {"k": "notes", "v": 5}, None]
        raw = {"devices": [{**self.DEV, "brand": "Remeha", "other": other}], "house": {"built": "1999", "other": [{"k": "built", "v": "2001"}, {"k": "brand", "v": "x"}]}}
        web = json.loads(node(f"console.log(JSON.stringify(V.cleanVault({json.dumps(raw)})))"))
        self.assertEqual((web["devices"][0]["other"], web["house"]["other"]), ([{"k": "brand", "v": "Nefit"}], [{"k": "built", "v": "2001"}]))
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "v.json")
            vault.save(raw, path)
            with zipfile.ZipFile(io.BytesIO(vault.export_zip(path, os.path.join(tmp, "f")))) as z:
                back = json.loads(z.read("vault.json"))
        self.assertEqual((back["devices"][0]["other"], back["house"]["other"]), (web["devices"][0]["other"], web["house"]["other"]))
        self.assertEqual(json.loads(node("console.log(V.OTHER_MAX)")), vault.OTHER_MAX)

    def test_only_name_kind_and_date_leave_the_browser(self):
        with open(os.path.join(os.path.dirname(JS), "app.js"), encoding="utf-8") as f:
            app = f.read()
        self.assertIn("out.push({ id: dev.id, k: x[0], d: V.iso(x[1]), n: n });", app)


@unittest.skipUnless(NODE, "node not installed")
class StreetMessage(unittest.TestCase):
    DEV = {"id": "a1b2c3d4", "name": "Ketel van Jansen", "category": "boiler", "brand": "Remeha", "serial": "SN12345", "seller": "Warmte BV info@warmte.example",
           "installed": "2020-02-10", "service_months": "12", "last_service": "2026-02-10", "notes": "Dorpsstraat 1"}

    def msg(self, day, lang="nl", by="null", **extra):
        dev = {**self.DEV, **extra}
        return json.loads(node(f"console.log(JSON.stringify([V.streetMessage({json.dumps(dev)},V.parseDay('{day}'),'{lang}',V.parseDay({by})),"
                    f"!!V.streetTask({json.dumps(dev)},V.parseDay('{day}'))]))"))

    def test_message(self):
        nl, show = self.msg("2026-12-25")
        self.assertTrue(show)
        self.assertIn("Onze cv-ketel heeft in februari onderhoud nodig.", nl)
        self.assertIn("Reageer vóór 1 januari 2027 met je huisnummer", nl)
        en, _ = self.msg("2026-12-25", "en", "'2027-01-10'")
        self.assertIn("Our boiler needs a service in February.", en)
        self.assertIn("before 10 January 2027", en)
        for text in (nl, en):
            for private in ("Jansen", "Dorpsstraat", "SN12345", "Warmte", "warmte.example", "Remeha"):
                self.assertNotIn(private, text)

    def test_overdue_says_soon(self):
        self.assertIn("heeft binnenkort onderhoud nodig", self.msg("2027-03-01")[0])
        self.assertIn("needs a service soon.", self.msg("2027-03-01", "en")[0])

    def test_from_sixty_days_and_only_for_a_service(self):
        self.assertFalse(self.msg("2026-12-11")[1])      # 61 days
        self.assertTrue(self.msg("2026-12-12")[1])       # 60 days
        self.assertFalse(self.msg("2026-12-25", category="ventilation", service_months="0", filter_months="1")[1])

    def test_whatsapp_link_keeps_the_text(self):
        text = "Hoi & hallo 👋\nregel 2 #1 +1"
        link = json.loads(node(f"console.log(JSON.stringify(V.whatsapp({json.dumps(text)})))"))
        self.assertTrue(link.startswith("https://wa.me/?text="))
        self.assertEqual(urllib.parse.unquote(link.split("text=", 1)[1]), text)
        self.assertNotRegex(link.split("text=", 1)[1], r"[&#+\s]")


if __name__ == "__main__":
    unittest.main()
