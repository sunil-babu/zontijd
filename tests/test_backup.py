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
    def merge(self, local, remote, gone, prefer):
        js = os.path.join(ROOT, "web", "apparaten", "vault.js")
        script = (f"const V=require({json.dumps(js)});console.log(JSON.stringify(V.mergeVault("
                  f"{json.dumps(local)},{json.dumps(remote)},{json.dumps(gone)},{json.dumps(prefer)})))")
        return json.loads(subprocess.run([NODE, "-e", script], check=True, capture_output=True, text=True).stdout)

    def test_union_and_removed(self):
        a = {"id": "aaaaaaaa", "name": "Boiler", "category": "boiler", "brand": "Remeha"}
        a2 = dict(a, brand="Nefit")
        b = {"id": "bbbbbbbb", "name": "WTW", "category": "ventilation"}
        c = {"id": "cccccccc", "name": "Charger", "category": "ev_charger"}
        local = {"devices": [a2, c], "house": {"postcode": "2151"}}
        remote = {"devices": [a, b], "house": {"postcode": "1000"}}
        out = self.merge(local, remote, ["bbbbbbbb"], True)
        self.assertEqual([d["id"] for d in out["devices"]], ["aaaaaaaa", "cccccccc"])
        self.assertEqual(out["devices"][0]["brand"], "Nefit")           # changed here: this browser wins
        self.assertEqual(out["house"]["postcode"], "2151")
        out = self.merge(local, remote, [], False)                        # nothing changed here: cloud wins
        self.assertEqual([d["id"] for d in out["devices"]], ["aaaaaaaa", "bbbbbbbb"])
        self.assertEqual(out["devices"][0]["brand"], "Remeha")


class Setup(unittest.TestCase):
    def test_schema_read_from_worker(self):
        sql = backup_setup.schema()
        self.assertEqual(len(sql), 7)
        self.assertTrue(all(s.startswith("CREATE ") for s in sql))
        self.assertIn("parts", " ".join(sql))

    def test_no_secrets_in_code(self):
        for f in ("backup_worker.js", "backup_setup.py", "web/assets/backup.js"):
            text = read(*f.split("/"))
            self.assertNotRegex(text, r"re_[A-Za-z0-9]{16,}")

    def test_script(self):
        self.assertIn("backup_setup.py", read("setup_backup.sh"))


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
