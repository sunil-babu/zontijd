"""Device vault: warranty and service dates, reminders, filling in from systems, the page and its forms."""

import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from datetime import date, datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import vault  # noqa: E402

TODAY = date(2026, 12, 16)


def dev(**kw):
    d = {"id": "abcd1234", "name": "Thing", "category": "other", "history": [], "files": []}
    d.update(kw)
    return d


class Dates(unittest.TestCase):
    def test_parse_day(self):
        self.assertEqual(vault.parse_day("2026-03-14"), date(2026, 3, 14))
        self.assertEqual(vault.parse_day("14-03-2026"), date(2026, 3, 14))
        self.assertEqual(vault.parse_day("1/2/2025"), date(2025, 2, 1))
        self.assertIsNone(vault.parse_day("soon"))
        self.assertIsNone(vault.parse_day(""))

    def test_add_years_leap_day(self):
        self.assertEqual(vault.add_years(date(2024, 2, 29), 1), date(2025, 2, 28))

    def test_add_months_end_of_month(self):
        self.assertEqual(vault.add_months(date(2026, 1, 31), 1), date(2026, 2, 28))
        self.assertEqual(vault.add_months(date(2026, 11, 15), 12), date(2027, 11, 15))


class Warranty(unittest.TestCase):
    def test_estimate_from_category(self):
        end, basis = vault.warranty_end(dev(category="dishwasher", bought="2025-05-01"))
        self.assertEqual((end, basis), (date(2027, 5, 1), "estimate"))

    def test_brand_standard(self):
        end, basis = vault.warranty_end(dev(category="ev_charger", brand="Zaptec", installed="2024-06-01"))
        self.assertEqual((end, basis), (date(2029, 6, 1), "maker's standard"))

    def test_papers_win(self):
        d = dev(category="ev_charger", brand="Zaptec", installed="2024-06-01", warranty_years="3")
        self.assertEqual(vault.warranty_end(d), (date(2027, 6, 1), "your papers"))
        d["warranty_end"] = "2030-01-01"
        self.assertEqual(vault.warranty_end(d), (date(2030, 1, 1), "your papers"))

    def test_bought_before_installed(self):
        d = dev(category="boiler", bought="2026-01-10", installed="2026-02-01")
        self.assertEqual(vault.warranty_end(d)[0], date(2028, 1, 10))

    def test_no_date(self):
        self.assertEqual(vault.warranty_end(dev(category="fridge")), (None, ""))


class Service(unittest.TestCase):
    def test_boiler_yearly_from_install_then_last_service(self):
        d = dev(category="boiler", installed="2026-02-01")
        self.assertEqual(vault.next_service(d), date(2027, 2, 1))
        d["history"].append({"date": "2027-01-20", "kind": "service"})
        self.assertEqual(vault.next_service(d), date(2028, 1, 20))
        d["history"].append({"date": "2027-06-01", "kind": "repair"})   # a repair is not a service
        self.assertEqual(vault.next_service(d), date(2028, 1, 20))

    def test_override_and_none(self):
        self.assertIsNone(vault.next_service(dev(category="fridge", installed="2026-01-01")))
        d = dev(category="boiler", installed="2026-01-01", service_months="24")
        self.assertEqual(vault.next_service(d), date(2028, 1, 1))
        d["service_months"] = "0"
        self.assertIsNone(vault.next_service(d))


class Ventilation(unittest.TestCase):
    def test_filters_and_service_apart(self):
        d = dev(id="v1", name="WTW", category="ventilation", installed="2026-07-01")
        todo = {t["task"]: t for t in vault.tasks(d)}
        self.assertEqual(todo["filters"]["next"], date(2027, 1, 1))
        self.assertEqual(todo["service"]["next"], date(2028, 7, 1))
        new = vault.reminders({"devices": [d]}, TODAY, {})
        self.assertEqual(len(new), 1)
        key, text = new[0]
        self.assertTrue(key.startswith("filters-soon:v1:2027-01-01"))
        self.assertIn("needs new filters on 1 Jan", text)
        d["history"].append({"date": "2026-12-10", "kind": "filters"})   # filters done: service clock unchanged
        todo = {t["task"]: t for t in vault.tasks(d)}
        self.assertEqual(todo["filters"]["next"], date(2027, 6, 10))
        self.assertEqual(todo["service"]["next"], date(2028, 7, 1))
        self.assertEqual(vault.reminders({"devices": [d]}, TODAY, {}), [])
        d["filter_months"] = "3"
        self.assertEqual({t["task"]: t for t in vault.tasks(d)}["filters"]["next"], date(2027, 3, 10))

    def test_log_kinds_and_card(self):
        d = dev(category="ventilation", installed="2026-07-01",
                history=[{"date": "2026-12-10", "kind": "filters", "what": "G4 set"}])
        self.assertIn(("filters", "New filters"), vault.log_kinds(d))
        self.assertNotIn("filters", dict(vault.log_kinds(dev(category="boiler"))))
        card = vault.device_card(d, TODAY)
        self.assertIn("New filters next 10 Jun 2027", card)
        self.assertIn("2026-12-10 · New filters · G4 set", card)
        self.assertIn("/vault/sheet/abcd1234", card)


class Sheet(unittest.TestCase):
    def test_sheet(self):
        data = {"house": {"name": "Home", "address": "Straat 1", "postcode": "1234 AB"},
                "devices": [dev(name="Remeha <boiler>", category="boiler", brand="Remeha", model="Tzerra Ace",
                                serial="SN123", installed="2026-01-05", seller="Installer BV",
                                history=[{"date": "2026-11-01", "kind": "repair", "what": "pump", "cost": "90"}],
                                files=[{"name": "x", "kind": "invoice", "added": "2026-01-06"}])]}
        page = vault.render_sheet(data, "abcd1234", TODAY)
        for bit in ("Remeha &lt;boiler&gt;", "Straat 1, 1234 AB", "SN123", "every 12 months", "not logged",
                    "class=due>5 Jan 2027", "Repair", "€90", "invoice (2026-01-06)", "5 Jan 2028 (estimate)"):
            self.assertIn(bit, page)
        self.assertIsNone(vault.render_sheet(data, "nope", TODAY))


class Reminders(unittest.TestCase):
    def data(self):
        return {"devices": [
            dev(id="a1", name="Dishwasher", category="dishwasher", bought="2025-02-20"),   # ends 2027-02-20
            dev(id="b2", name="Boiler", category="boiler", installed="2026-01-05"),         # service 2027-01-05
            dev(id="c3", name="Fridge", category="fridge", bought="2026-06-01"),            # far away
        ]}

    def test_warranty_90_then_30_once_each(self):
        sent = {}
        new = vault.reminders(self.data(), TODAY, sent)
        texts = " ".join(t for _, t in new)
        self.assertIn("Dishwasher ends in 66 days", texts)
        self.assertIn("estimate", texts)
        self.assertIn("Boiler is due for its service on 5 Jan", texts)
        self.assertIn("void the boiler warranty", texts)
        self.assertNotIn("Fridge", texts)
        sent.update({k: "x" for k, _ in new})
        self.assertEqual(vault.reminders(self.data(), TODAY, sent), [])
        later = vault.reminders(self.data(), date(2027, 1, 25), sent)
        keys = [k for k, _ in later]
        self.assertTrue(any(k.startswith("w30:a1") for k in keys))
        self.assertTrue(any(k.startswith("snow:b2") for k in keys))

    def test_expired_is_quiet(self):
        d = {"devices": [dev(category="washer", bought="2020-01-01")]}
        self.assertEqual(vault.reminders(d, TODAY, {}), [])

    def test_run_daily_once_a_day(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "v.json")
            vault.save(self.data(), path)
            state, got = {}, []
            now = datetime(2026, 12, 16, 10, 5)
            self.assertTrue(vault.daily_due(now, state))
            self.assertEqual(vault.run_daily(now, state, lambda t, due: got.append(t), path), 2)
            self.assertEqual(len(got), 1)
            self.assertFalse(vault.daily_due(now, state))
            self.assertEqual(vault.run_daily(datetime(2026, 12, 17, 10), state, lambda t, due: got.append(t), path), 0)
            self.assertFalse(vault.daily_due(datetime(2026, 12, 18, 9), state))


class FillIn(unittest.TestCase):
    INVENTORY = [{"type": "PCU", "devices": [
        {"part_num": "800-01391-r03", "installed": "1688556338", "serial_num": "122300000001"},
        {"part_num": "800-01391-r03", "installed": "1688556400", "serial_num": "122300000002"}]},
        {"type": "ACB", "devices": []}]

    class FakeEnvoy:
        s = {"host": "envoy.local"}
        local_ssl = None

        def _get(self, path):
            return FillIn.INVENTORY

    def test_enphase(self):
        orig = vault._envoy_info
        vault._envoy_info = lambda e: {"sn": "202312345678", "pn": "800-00654-r08"}
        try:
            found = vault.from_enphase(self.FakeEnvoy())
        finally:
            vault._envoy_info = orig
        gw, pcu = found
        self.assertEqual(gw["serial"], "202312345678")
        self.assertEqual(pcu["name"], "Enphase microinverters (2×)")
        self.assertEqual(pcu["installed"], datetime.fromtimestamp(1688556338).date().isoformat())
        self.assertEqual(pcu["serial"], "122300000001, 122300000002")
        self.assertEqual(vault.warranty_years(pcu), (20, "maker's standard"))

    def test_envoy_info_xml(self):
        xml = "<envoy_info><device><sn>202312345678</sn><pn>800-00654-r08</pn><software>D7.6</software></device></envoy_info>"
        self.assertEqual(vault.parse_envoy_info(xml), {"sn": "202312345678", "pn": "800-00654-r08", "software": "D7.6"})

    def test_homeconnect_zaptec_remeha_homewizard(self):
        hc = vault.from_homeconnect([{"haId": "BOSCH-SMV6-68A40E", "name": "Dishwasher", "brand": "BOSCH",
                                      "vib": "SMV6ZCX42E", "enumber": "SMV6ZCX42E/01", "type": "Dishwasher"},
                                     {"name": "no id"}])
        self.assertEqual(len(hc), 1)
        self.assertEqual((hc[0]["category"], hc[0]["brand"]), ("dishwasher", "Bosch"))
        self.assertIn("E-nr SMV6ZCX42E/01", hc[0]["model"])
        zp = vault.from_zaptec([{"Id": "g", "DeviceId": "ZAP012345", "Name": "Trivan", "DeviceType": 4,
                                 "CreatedOnDate": "2024-05-02T10:00:00"}])[0]
        self.assertEqual((zp["serial"], zp["model"], zp["installed"]), ("ZAP012345", "Zaptec Go", "2024-05-02"))
        rm = vault.from_remeha({"appliances": [{"applianceId": "x1", "applianceType": "Boiler"}]})[0]
        self.assertEqual((rm["category"], rm["key"]), ("boiler", "remeha:x1"))
        hw = vault.from_homewizard({"product_type": "HWE-P1", "product_name": "P1 meter", "serial": "3c39e7aabbcc"})
        self.assertEqual(hw[0]["serial"], "3c39e7aabbcc")
        self.assertEqual(vault.from_homewizard({}), [])

    def test_merge_never_overwrites_what_you_typed(self):
        data = {"devices": []}
        found = vault.from_zaptec([{"Id": "g", "DeviceId": "ZAP1", "Name": "Trivan", "DeviceType": 4}])
        self.assertEqual(vault.merge(data, found), (1, 0))
        d = data["devices"][0]
        d["name"] = "Car charger"
        d["model"] = ""
        found[0]["installed"] = "2024-05-02"
        self.assertEqual(vault.merge(data, found), (0, 1))
        self.assertEqual((d["name"], d["model"], d["installed"]), ("Car charger", "Zaptec Go", "2024-05-02"))
        self.assertEqual(vault.merge(data, found), (0, 0))


def multipart(fields: dict, files: dict) -> tuple[str, bytes]:
    b = "----zt"
    out = io.BytesIO()
    for k, v in fields.items():
        out.write(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    for k, v in files.items():
        for name, content in (v if isinstance(v, list) else [v]):   # several files under one name
            out.write(f'--{b}\r\nContent-Disposition: form-data; name="{k}"; filename="{name}"\r\n'
                      f'Content-Type: application/octet-stream\r\n\r\n'.encode() + content + b"\r\n")
    out.write(f"--{b}--\r\n".encode())
    return f"multipart/form-data; boundary={b}", out.getvalue()


class Forms(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "v.json")
        self.root = os.path.join(self.tmp.name, "files")

    def tearDown(self):
        self.tmp.cleanup()

    def post(self, fields, files=None):
        ctype, body = multipart(fields, files or {})
        f, fl = vault.parse_form(ctype, body)
        return vault.handle_post(f, fl, self.path, self.root)

    def test_add_with_photo_then_service_then_export_and_wipe(self):
        msg = self.post({"action": "save", "category": "washer", "brand": "Miele", "model": "WWD 120",
                         "serial": "123/456", "bought": "2025-03-01", "notes": "één"},
                        {"f_plate": ("../../plate photo.jpg", b"\xff\xd8jpeg")})
        self.assertIn("Saved Miele washing machine", msg)
        d = vault.load(self.path)["devices"][0]
        self.assertEqual(d["notes"], "één")
        self.assertEqual(len(d["files"]), 1)
        name = d["files"][0]["name"]
        self.assertTrue(name.endswith("type-plate-plate_photo.jpg"))
        self.assertIsNotNone(vault.file_path(d["id"], name, self.root))
        self.assertIsNone(vault.file_path(d["id"], "../v.json", self.root))
        self.assertIsNone(vault.file_path("../x", name, self.root))

        self.post({"action": "service", "id": d["id"], "date": "2026-11-01", "kind": "repair", "what": "pump"})
        d = vault.load(self.path)["devices"][0]
        self.assertEqual(d["history"][0]["what"], "pump")

        with zipfile.ZipFile(io.BytesIO(vault.export_zip(self.path, self.root))) as zf:
            names = zf.namelist()
            self.assertIn("vault.json", names)
            self.assertIn(f"files/{d['id']}/{name}", names)

        self.assertIn("type DELETE", self.post({"action": "wipe", "confirm": "no"}))
        self.assertIn("deleted", self.post({"action": "wipe", "confirm": "delete"}))
        self.assertEqual(vault.load(self.path), {"devices": []})
        self.assertFalse(os.path.exists(self.root))

    def test_several_papers_at_once_and_remove_one(self):
        self.post({"action": "save", "category": "boiler", "brand": "Remeha", "installer_status": "gone",
                   "date_known": "house", "about_year": "2015", "paper_kind": "warranty"},
                  {"f_papers": [("a.pdf", b"%PDF-1"), ("b.jpg", b"\xff\xd8"), ("c.pdf", b"%PDF-3")]})
        d = vault.load(self.path)["devices"][0]
        self.assertEqual([f["kind"] for f in d["files"]], ["warranty"] * 3)
        self.assertEqual((d["installer_status"], d["date_known"], d["about_year"]), ("gone", "house", "2015"))
        page = vault.render_page(vault.load(self.path), TODAY)
        self.assertIn("Write to the maker", page)
        self.assertIn("Came with the house", page)
        gone = d["files"][1]["name"]
        self.assertIn("Removed a file", self.post({"action": "delfile", "id": d["id"], "name": gone}))
        d = vault.load(self.path)["devices"][0]
        self.assertEqual(len(d["files"]), 2)
        self.assertIsNone(vault.file_path(d["id"], gone, self.root))
        # A made-up kind becomes "file"; a bad file name removes nothing.
        self.post({"action": "save", "id": d["id"], "paper_kind": "evil"}, {"f_papers": [("x.pdf", b"1")]})
        self.post({"action": "delfile", "id": d["id"], "name": "../v.json"})
        d = vault.load(self.path)["devices"][0]
        self.assertEqual(d["files"][-1]["kind"], "file")
        self.assertTrue(os.path.exists(self.path))

    def test_empty_add_and_house(self):
        self.assertIn("Nothing to save", self.post({"action": "save", "category": "other"}))
        self.post({"action": "house", "name": "Home", "energy_label": "B"})
        self.assertEqual(vault.load(self.path)["house"]["energy_label"], "B")

    def test_page_escapes_and_shows_status(self):
        data = {"devices": [dev(name="<script>x</script>", category="boiler", installed="2026-01-05",
                                serial=", ".join(str(i) * 12 for i in range(10)))]}
        page = vault.render_page(data, TODAY, "Saved <b>")
        self.assertNotIn("<script>x", page)
        self.assertIn("&lt;script&gt;", page)
        self.assertIn("Saved &lt;b&gt;", page)
        self.assertIn("Service next 5 Jan 2027", page)
        self.assertIn("10 serial numbers", page)
        self.assertIn("Coming up", page)


class Server(unittest.TestCase):
    def test_routes_and_origin_check(self):
        import dashboard
        with tempfile.TemporaryDirectory() as tmp:
            old = vault.VAULT_FILE, vault.FILES_DIR, vault.load.__defaults__, vault.handle_post.__defaults__
            path, root = os.path.join(tmp, "v.json"), os.path.join(tmp, "f")
            vault.load.__defaults__ = (path,)
            vault.handle_post.__defaults__ = (path, root)
            vault.export_zip.__defaults__ = (path, root)
            httpd = dashboard.serve(0)
            port = httpd.server_address[1]
            try:
                base = f"http://127.0.0.1:{port}"
                with urllib.request.urlopen(base + "/vault") as r:
                    self.assertIn("Device vault", r.read().decode())
                ctype, body = multipart({"action": "save", "name": "Oven", "category": "oven"}, {})
                req = urllib.request.Request(base + "/vault", data=body, headers={"Content-Type": ctype})
                with urllib.request.urlopen(req) as r:          # follows the 303 back to the page
                    self.assertIn("Saved Oven", r.read().decode())
                bad = urllib.request.Request(base + "/vault", data=body,
                                             headers={"Content-Type": ctype, "Origin": "https://evil.example"})
                with self.assertRaises(urllib.error.HTTPError) as cm:
                    urllib.request.urlopen(bad)
                self.assertEqual(cm.exception.code, 403)
                self.assertEqual(len(json.load(open(path))["devices"]), 1)
                oven = json.load(open(path))["devices"][0]["id"]
                with urllib.request.urlopen(base + f"/vault/sheet/{oven}") as r:
                    self.assertIn("Service sheet", r.read().decode())
                with self.assertRaises(urllib.error.HTTPError):
                    urllib.request.urlopen(base + "/vault/sheet/nope")
                with urllib.request.urlopen(base + "/vault/export.zip") as r:
                    self.assertEqual(r.headers["Content-Type"], "application/zip")
                with self.assertRaises(urllib.error.HTTPError):
                    urllib.request.urlopen(base + "/vault/file/abcd1234/..%2Fv.json")
            finally:
                httpd.shutdown()
                vault.VAULT_FILE, vault.FILES_DIR, vault.load.__defaults__, vault.handle_post.__defaults__ = old
                vault.export_zip.__defaults__ = (vault.VAULT_FILE, vault.FILES_DIR)


if __name__ == "__main__":
    unittest.main()
