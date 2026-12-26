"""Cloud backup for the website vault: backup_worker.js + web/assets/backup.js end to end (fake D1 on
SQLite, fake Resend), the vault merge rules, the setup script and the pages that use it."""

import json
import os
import shutil
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import backup_setup  # noqa: E402

NODE = shutil.which("node")


def node_has_sqlite() -> bool:
    if not NODE:
        return False
    r = subprocess.run([NODE, "--no-warnings", "-e", "require('node:sqlite')"], capture_output=True)
    return r.returncode == 0


def read(*p):
    with open(os.path.join(ROOT, *p), encoding="utf-8") as fh:
        return fh.read()


@unittest.skipUnless(node_has_sqlite(), "needs Node 22+ (node:sqlite)")
class EndToEnd(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        res = subprocess.run([NODE, "--no-warnings", os.path.join(ROOT, "tests", "backup_check.mjs"),
                              os.path.join(ROOT, "backup_worker.js"), os.path.join(ROOT, "web", "assets", "backup.js")],
                             capture_output=True, text=True, timeout=120)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.out = json.loads(res.stdout.strip().splitlines()[-1])

    def test_recovery_code(self):
        o = self.out
        self.assertTrue(o["code_shape"] and o["code_tidy"] and o["code_bad"])

    def test_login_by_email_code(self):
        o = self.out
        self.assertEqual(o["bad_email"], "bad_email")
        self.assertEqual(o["mail_to"], "sunil@example.com")          # trimmed, lower case
        self.assertIn("login code", o["mail_subject"])
        self.assertTrue(o["mail_nl"])
        self.assertEqual(o["too_soon"], "wait")
        self.assertEqual(o["wrong"], "bad_code")
        self.assertEqual(o["login_new"], 0)
        self.assertEqual(o["code_reuse"], "code_expired")            # a code works once

    def test_server_cannot_read(self):
        self.assertTrue(self.out["no_email_stored"])
        self.assertTrue(self.out["no_plaintext"])

    def test_objects(self):
        o = self.out
        self.assertEqual(o["roundtrip"], "Remeha boiler")
        self.assertEqual(o["conflict"], "changed")
        self.assertEqual(o["put_ok"], 2)
        self.assertTrue(o["blob_same"] and o["big_same"])
        self.assertEqual(o["parts"], 2)                               # > 2 MB is split for D1
        self.assertTrue(o["fits_small"])
        self.assertFalse(o["fits_big"])
        self.assertEqual(o["too_big"], "too_big")
        self.assertEqual(o["quota"], "quota")
        self.assertTrue(o["used_le_quota"])

    def test_second_device_and_delete(self):
        o = self.out
        self.assertTrue(o["second_sees"])
        self.assertEqual(o["wrong_recovery"], "wrong_code")
        self.assertEqual(o["second_reads"], 1)
        self.assertEqual(o["after_logout"], "401")
        self.assertGreater(o["first_still"], 0)
        self.assertEqual(o["after_delete"], [0, 0, 0, 0])
        self.assertTrue(o["state_cleared"])
        self.assertEqual(o["cleaned"], 1)
        self.assertEqual(o["old_gone"], 0)

    def test_closed_and_cors(self):
        o = self.out
        self.assertIsNone(o["cors_evil"])
        self.assertEqual(o["cors_ok"], "https://zontijd.nl")
        self.assertEqual(o["not_open"], 503)
        self.assertFalse(o["cfg_closed"]["open"])


@unittest.skipUnless(NODE, "needs node")
class Merge(unittest.TestCase):
    """V.mergeSync(base, cloud, this browser): the rules on their own. Whole syncs are in TwoDevices below."""
    A = {"id": "aaaaaaaa", "name": "Boiler", "category": "boiler", "brand": "Remeha"}
    B = {"id": "bbbbbbbb", "name": "WTW", "category": "ventilation"}

    def merge(self, base, remote, local, **o):
        wrap = lambda v: v if v is None or "devices" in v else {"devices": list(v.values())}   # noqa: E731
        js = os.path.join(ROOT, "web", "apparaten", "vault.js")
        script = (f"const V=require({json.dumps(js)});console.log(JSON.stringify(V.mergeSync("
                  f"{json.dumps(wrap(base))},{json.dumps(wrap(remote))},{json.dumps(wrap(local))},{json.dumps(o)})))")
        return json.loads(subprocess.run([NODE, "-e", script], check=True, capture_output=True, text=True).stdout)

    def one(self, base, remote, local, **o):
        m = self.merge(*({"devices": [dict(self.A, **x)] if x is not None else []} for x in (base, remote, local)), **o)
        return (m["vault"]["devices"] or [None])[0], m["twice"]

    def test_fields(self):
        d, n = self.one({}, {"serial": "1"}, {"model": "X"})
        self.assertEqual((d["serial"], d["model"], n), ("1", "X", 0))
        d, n = self.one({}, {"brand": "Nefit"}, {"brand": "Bosch"})
        self.assertEqual((d["brand"], d["other"], n), ("Bosch", [{"k": "brand", "v": "Nefit"}], 1))
        self.assertEqual(self.one({"notes": "a"}, {"notes": ""}, {"notes": "a"})[0].get("notes"), None)        # emptied there
        self.assertEqual(self.one({"notes": "a"}, {"notes": ""}, {"notes": "b"})[0]["notes"], "b")             # filled in beats empty
        d, n = self.one({"claim_check": "2027-01-01"}, {"claim_check": "2027-01-02"}, {"claim_check": "2027-01-03"})
        self.assertEqual((d["claim_check"], n, "other" in d), ("2027-01-03", 0, False))                         # an email switch

    def test_other_version_goes_when_dealt_with(self):
        two = [{"k": "brand", "v": "Nefit"}]
        self.assertNotIn("other", self.one({"other": two}, {"other": two}, {"brand": "Nefit"})[0])              # "Use" here
        self.assertNotIn("other", self.one({"other": two}, {}, {"other": two})[0])                               # dismissed there
        self.assertEqual(self.one({}, {"other": two}, {})[0]["other"], two)

    def test_lists_and_extra(self):
        f = lambda *n: [{"name": x, "kind": "invoice", "added": "2026-12-01"} for x in n]       # noqa: E731
        h = lambda *x: [{"date": day, "kind": "service", "what": w, "cost": ""} for day, w in x]   # noqa: E731
        d, _ = self.one({"files": f("a.pdf")}, {"files": f("a.pdf", "b.pdf")}, {"files": f("a.pdf", "c.pdf")})
        self.assertEqual([x["name"] for x in d["files"]], ["a.pdf", "b.pdf", "c.pdf"])
        d, _ = self.one({}, {"history": h(("2026-03-01", "x"))}, {"history": h(("2025-03-01", "y"))})
        self.assertEqual([x["what"] for x in d["history"]], ["y", "x"])
        twice = h(("2026-03-01", "x"), ("2026-03-01", "x"))
        self.assertEqual(len(self.one({"history": twice}, {"history": twice}, {"history": twice, "model": "Z"})[0]["history"]), 2)
        self.assertEqual([x["name"] for x in self.one({"files": f("a.pdf", "b.pdf")}, {"files": f("a.pdf")}, {"files": f("b.pdf")})[0]["files"]], [])
        d, _ = self.one({"files": f("a.pdf")}, {"files": []}, {"files": f("a.pdf"), "model": "Z"})
        self.assertEqual(len(d["files"]), 1)                                                                     # changed here: kept
        d, _ = self.one({"extra": {"p": 1, "q": 1}}, {"extra": {"p": 2, "q": 1}}, {"extra": {"p": 1, "q": 3, "z": 4}})
        self.assertEqual(d["extra"], {"p": 2, "q": 3, "z": 4})

    def test_removed_devices(self):
        self.assertIsNone(self.one({}, None, {})[0])
        self.assertIsNone(self.one({}, {}, None)[0])
        self.assertEqual(self.one({}, None, {"model": "Z"})[0]["model"], "Z")
        self.assertEqual(self.one({}, {"model": "Z"}, None)[0]["model"], "Z")

    def test_without_a_base_nothing_goes(self):
        local, remote = {"devices": [dict(self.A, brand="Nefit")], "house": {"postcode": "2151"}}, {"devices": [self.B, dict(self.A, serial="9")], "house": {"name": "Thuis"}}
        for dirty, brand in ((True, "Nefit"), (False, "Remeha")):
            v = self.merge(None, remote, local, dirty=dirty)["vault"]
            self.assertEqual([d["id"] for d in v["devices"]], ["bbbbbbbb", "aaaaaaaa"])
            d = v["devices"][1]
            self.assertEqual((d["brand"], d["serial"]), (brand, "9"))
            self.assertEqual({brand, d["other"][0]["v"]}, {"Nefit", "Remeha"})
            self.assertEqual(v["house"], {"name": "Thuis", "postcode": "2151"})
        self.assertEqual(len(self.merge(None, {"devices": []}, {"a": self.A}, dirty=True, gone=["aaaaaaaa"])["vault"]["devices"]), 1)
        self.assertEqual(len(self.merge(None, {"devices": []}, {"a": self.A}, dirty=False, gone=["aaaaaaaa"])["vault"]["devices"]), 0)


@unittest.skipUnless(node_has_sqlite(), "needs Node 22+ (node:sqlite)")
class TwoDevices(unittest.TestCase):
    """Whole syncs: several simulated browsers (sync.js, vault.js, backup.js) against the real Worker."""
    @classmethod
    def setUpClass(cls):
        res = subprocess.run([NODE, "--no-warnings", os.path.join(ROOT, "tests", "sync_check.mjs")], capture_output=True, text=True, timeout=180)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.out = json.loads(res.stdout.strip().splitlines()[-1])

    def test_all(self):
        self.assertGreaterEqual(len(self.out), 19)
        for name, wrong in self.out.items():
            with self.subTest(name):
                self.assertEqual(wrong, [])


class Setup(unittest.TestCase):
    def test_schema_read_from_worker(self):
        sql = backup_setup.schema()
        self.assertEqual(len(sql), 9)
        self.assertTrue(all(s.startswith("CREATE ") for s in sql))
        self.assertIn("parts", " ".join(sql))

    def test_no_secrets_in_code(self):
        for f in ("backup_worker.js", "backup_setup.py", "web/assets/backup.js"):
            text = read(*f.split("/"))
            self.assertNotRegex(text, r"re_[A-Za-z0-9]{16,}")

    def test_script(self):
        self.assertIn("backup_setup.py", read("setup_backup.sh"))


@unittest.skipUnless(node_has_sqlite(), "needs Node 22+ (node:sqlite)")
class FreeAndPlus(unittest.TestCase):
    """Free keeps 3 devices in the cloud (old accounts keep what they had), Plus lifts it, email reminders."""

    @classmethod
    def setUpClass(cls):
        res = subprocess.run([NODE, "--no-warnings", os.path.join(ROOT, "tests", "plan_check.mjs"),
                              os.path.join(ROOT, "backup_worker.js"), os.path.join(ROOT, "web", "assets", "backup.js")],
                             capture_output=True, text=True, timeout=120)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.out = json.loads(res.stdout.strip().splitlines()[-1])

    def test_free_limit(self):
        o = self.out
        self.assertEqual(o["free_default"], 3)
        self.assertEqual(o["config"]["free_devices"], 3)
        self.assertEqual((o["new_plan"], o["new_limit"], o["three_ok"]), ("free", 3, 1))
        self.assertEqual(o["four"], "device_limit")
        self.assertEqual((o["listed"]["devices"], o["listed"]["limit"]), (3, 3))

    def test_existing_accounts_keep_what_they_had(self):
        o = self.out
        self.assertEqual((o["old_seven"], o["old_allow"], o["old_limit"]), (2, 7, 7))
        self.assertEqual(o["old_eight"], "device_limit")
        self.assertEqual((o["old_six"], o["old_seven_again"]), (3, 4))   # going down and back up again is fine

    def test_plus(self):
        o = self.out
        self.assertEqual(o["plus_bad"], "unknown_link")
        self.assertEqual((o["plus_plan"], o["plus_limit"], o["plus_quota_mb"], o["plus_ten"]), ("plus", None, 500, 1))
        self.assertTrue(o["token_not_stored"])
        self.assertTrue(o["linkplus_once"])
        self.assertEqual(o["live_plan"], "live")
        self.assertEqual(o["cancelled_link"], "not_active")
        self.assertFalse(o["cfg_no_plus"])

    def test_email_reminders(self):
        o = self.out
        self.assertEqual(o["rem_on"], {"on": True, "items": 3})          # the bad id is dropped
        self.assertEqual(o["rem_wrong_email"], 400)                       # only the login address
        self.assertEqual((o["cron_sent"], o["cron_again"], o["mails_new"]), (1, 0, 1))
        m = o["rem_mail"]
        self.assertEqual(m["to"], "plus@example.com")
        self.assertTrue(m["has_both"] and m["stop"] and m["unsub"] and m["no_html"])
        self.assertFalse(m["later"])
        self.assertEqual((o["due_steps"], o["due_late"], o["due_old"]), ([90], [0], 0))
        self.assertEqual(o["free_reminders"], "plus_needed")

    def test_shop_and_street_reminders(self):
        n = self.out["nudges"]
        self.assertEqual((n["claim"], n["street"]), ([0], [60]))           # once each, on their own day
        self.assertEqual(n["street_late"], [45])                          # switched on late: next run
        self.assertEqual((n["service"], n["warranty"]), ([30, 0], [90, 30]))
        self.assertEqual((n["claim_missed"], n["claim_old"], n["street_soon"]), (1, 0, 0))
        (claim_nl, claim_en), (street_nl, street_en) = self.out["nudge_text"]
        for text in (claim_nl, claim_en):
            self.assertIn("https://zontijd.nl/garantie/#nee", text)
            self.assertNotRegex(text, "kant-en-klare|ready-made")
        for text in (street_nl, street_en):
            self.assertIn("https://zontijd.nl/apparaten/#book-a1b2c3d4", text)
        self.assertIn("winkel al gereageerd", claim_nl)
        self.assertIn("Vraag je straat mee", street_nl)
        self.assertEqual(self.out["clean"], [{"id": "a1b2c3d4", "k": "claim", "d": "2027-01-01", "n": "Ketel"}])

    def test_replace_reminder(self):
        r = self.out["replace"]
        self.assertEqual((r["early"], r["late"], r["day_before"]), ([180], [100], [1]))    # once; switched on late = the next run
        self.assertEqual((r["on_the_day"], r["passed"]), ([], []))
        self.assertEqual(r["nl"]["subject"], "ZonTijd: vooruitkijken voor Ketel")
        self.assertEqual(r["en"]["subject"], "ZonTijd: planning ahead for Ketel")
        self.assertIn("Ketel: over 180 dagen (1 december 2027) komt de leeftijd waarop vervangen gemiddeld aan de orde is.", r["nl"]["text"])
        self.assertIn("Ketel: in 180 days (1 December 2027) it reaches the age at which replacing is due on average.", r["en"]["text"])
        for m in (r["nl"], r["en"]):
            self.assertIn("https://zontijd.nl/apparaten/#eerst", m["text"])
            self.assertIn("STOP", m["text"])
            self.assertNotRegex(m["text"], "#book-|kant-en-klare|ready-made|Gedaan|Done|stuk|break")
        self.assertIn("Gedaan? Zet het in", r["mixed"])
        self.assertEqual(r["kinds"], ["warranty", "service", "filters", "claim", "street", "replace", "homecheck"])   # the page offers only these

    def test_house_check_reminder(self):
        r = self.out["homecheck"]
        self.assertEqual((r["days"], r["missed"], r["old"]), ([0], 1, 0))        # once, on the day; a missed run is caught up for a week
        self.assertEqual([r[k]["subject"] for k in ("nl", "en")], ["ZonTijd: tijd voor je huischeck", "ZonTijd: time for your house check"])
        self.assertIn("Je vorige huischeck is een jaar geleden. In ongeveer 15 minuten loop je alles weer na: https://zontijd.nl/huischeck/", r["nl"]["text"])
        self.assertIn("Your last house check was a year ago. In about 15 minutes you go through everything again: https://zontijd.nl/huischeck/", r["en"]["text"])
        for m in (r["nl"], r["en"]):
            self.assertIn("STOP", m["text"])
            self.assertNotRegex(m["text"], "#book-|kant-en-klare|ready-made|Gedaan|Done|homecheck|00000000|[Aa] device:|apparaat:")
        self.assertIn("Gedaan? Zet het in", r["mixed"])
        # One fixed id, for this kind only.
        self.assertEqual(r["clean"], [{"id": "00000000", "k": "homecheck", "d": "2027-12-25", "n": ""}])

    def test_stop_link(self):
        o = self.out
        self.assertEqual((o["stop_get"], o["still_there"], o["stop_post"], o["after_stop"], o["bad_stop"]), (200, 1, 200, 0, 400))

    def test_plus_ends_and_delete(self):
        o = self.out
        self.assertTrue(o["ended_mail"])
        self.assertEqual(o["ended_deleted"], 0)
        self.assertEqual((o["ended_limit"], o["ended_kept"]), ("device_limit", 1))
        self.assertEqual(o["db_full"], "full")
        self.assertEqual(o["deleted"], [0, 0])


class Pages(unittest.TestCase):
    def test_pages_load_it(self):
        for page in ("apparaten", "huispaspoort"):
            html = read("web", page, "index.html")
            self.assertIn("assets/backup.js", html)
            self.assertIn('id="cloud"', html)

    def test_deploy_writes_config(self):
        yml = read(".github", "workflows", "pages.yml")
        self.assertIn("BACKUP_API", yml)
        self.assertIn("site/assets/backup.json", yml)

    def test_privacy(self):
        html = read("web", "privacy", "index.html")
        for word in ("Cloud-backup (optioneel)", "Cloud backup (optional)", "EU", "zt-backup", "herstelcode", "recovery code"):
            self.assertIn(word, html)


if __name__ == "__main__":
    unittest.main()
