#!/usr/bin/env python3
"""Device vault: every device in the house, with the papers you'll need one day.

For each device (solar, boiler, charger, dishwasher, fridge, washer, ...) the vault keeps brand,
model, serial number, install and purchase date, warranty end, manual, invoice, type-plate photo
and service history. ZonTijd reminds you before a warranty ends or a service is due.

Everything stays on this phone: ~/zontijd-vault.json and the files in ~/zontijd-vault/.
Nothing is uploaded, not to GitHub and not to the online dashboard. Make a copy now and then
("Download everything" on the page): it is also what you hand to the next owner when you move.

Filled in by itself where your systems already know it:
  Enphase     gateway + microinverters: part and serial numbers, install date
  Home Connect  dishwasher, fridge, ...: brand, model (E-nr)
  Zaptec      charger name, serial, model
  Remeha      boiler (name only; the serial is on the type plate)
  HomeWizard  P1 meter: model and serial
The rest you add on the page http://<phone>:8765/vault (home Wi-Fi), with photos of the type
plate and invoice.

Warranty periods come from WARRANTY below: typical values, never a promise. Your own papers win:
fill in "warranty years" or "warranty ends" for a device to override them.

  python vault.py          list devices and what's coming up
  python vault.py scan     fill in from Enphase, Home Connect, Zaptec, Remeha, HomeWizard
"""

from __future__ import annotations

import html
import json
import os
import re
import secrets
import sys
import urllib.request
from datetime import date, datetime, timedelta

VAULT_FILE = os.path.expanduser("~/zontijd-vault.json")
FILES_DIR = os.path.expanduser("~/zontijd-vault")
MAX_UPLOAD = 60 * 1024 * 1024   # one post, several photos or PDFs at once
WARN_DAYS = (90, 30)           # warranty reminders, days before the end
SERVICE_WARN_DAYS = 30
REMIND_HOUR = 10               # daily check, local time

# category -> (label, typical warranty years, service every N months or 0, note)
# Typical values (checked Dec 2026). EU law: at least 2 years from the seller; in the Netherlands
# the seller must also fix faults that show up within the "normal lifetime" of the product.
CATEGORIES = {
    "solar_inverter": ("Solar inverter", 10, 0, "Microinverters often 20–25 years: check your papers."),
    "solar_gateway": ("Solar gateway", 2, 0, ""),
    "solar_panels": ("Solar panels", 12, 0, "Product warranty; power output is often guaranteed for 25 years."),
    "battery": ("Home battery", 10, 0, ""),
    "boiler": ("Boiler", 2, 12, "Heat exchanger often 10–15 years. Warranty terms often require a service "
                               "every 1–2 years."),
    "heat_pump": ("Heat pump", 5, 12, ""),
    "ev_charger": ("EV charger", 2, 0, ""),
    "energy_meter": ("Energy meter / P1", 2, 0, ""),
    "ventilation": ("Ventilation (WTW)", 2, 24, "New filters about every 6 months; a full service (clean the "
                                              "unit and heat exchanger, check the fans) about every 2 years."),
    "floor_heating": ("Floor heating", 2, 0, ""),
    "dishwasher": ("Dishwasher", 2, 0, ""),
    "washer": ("Washing machine", 2, 0, ""),
    "dryer": ("Dryer", 2, 0, ""),
    "fridge": ("Fridge / freezer", 2, 0, ""),
    "oven": ("Oven / hob", 2, 0, ""),
    "other": ("Other", 2, 0, ""),
}
# Upkeep besides the service (CATEGORIES column 3): category -> [(task, label, months, override field, tip)]
EXTRA_TASKS = {
    "ventilation": [("filters", "New filters", 6, "filter_months",
                     "A clogged filter makes the fans work harder and use more power.")],
}
SERVICE_TIPS = {"boiler": "Skipping it can void the boiler warranty.",
                "heat_pump": "Skipping it can void the heat pump warranty."}
# (category, brand in lower case) -> years, where the brand's own standard warranty is known
BRAND_WARRANTY = {
    ("solar_inverter", "enphase"): 20,   # Enphase European limited warranty; some IQ8 sales 25: check
    ("ev_charger", "zaptec"): 5,         # help.zaptec.com: five years on every Zaptec charging station
}
# The vault belongs to the house, not the person: hand it over with the keys when you move.
HOUSE_FIELDS = ("name", "address", "postcode", "bag_id", "energy_label", "built", "homecheck_mail")  # homecheck_mail: the website's yearly email
HOUSE_ID = "00000000"      # stands for the house itself in the website's email list, never a device
FIELDS = ("name", "category", "brand", "model", "serial", "installed", "bought", "price", "seller",
          "warranty_years", "warranty_end", "service_months", "filter_months", "last_service", "manual", "notes",
          "installer_status", "date_known", "about_year",
          "claim_check", "street_yearly", "replace_mail",  # email reminders switched on at zontijd.nl/apparaten/; kept in backups
          "replace_cost")                        # what a new one would cost (euro)
# The website's house-sitter card (/oppaskaart/) and yearly house check, kept with the vault so a backup is complete.
# Same tables as web/apparaten/vault.js: key -> longest text.
SITTER_FIELDS = {"me_name": 80, "me_phone": 40, "second_name": 80, "second_phone": 40, "neighbour_name": 80,
                 "neighbour_phone": 40, "address": 200, "show_address": 1, "water": 200, "fuse": 200, "gas": 200,
                 "boiler": 200, "router": 200, "no_heating": 600, "no_hot_water": 600, "no_power": 600, "leak": 600,
                 "plants": 600, "pets": 600, "bins": 600, "post": 600, "asked": 1}
SITTER_STEPS = ("no_heating", "no_hot_water", "no_power", "leak")   # empty = left off, missing = the standard steps
SITTER_LISTS = {"devices": (40, {"id": 8, "phone": 60}), "extra": (15, {"name": 80, "contact": 120})}
# "The other version" of a field that two browsers changed (cleanOther in vault.js): [{"k": field, "v": value}]
SWITCHES = ("claim_check", "street_yearly", "replace_mail", "homecheck_mail")
OTHER_MAX = 20
CHECK_ANSWERS = ("ok", "todo", "na", "skip")
CHECKS_MAX = 10
HC_TYPES = {"Dishwasher": "dishwasher", "Washer": "washer", "Dryer": "dryer", "WasherDryer": "washer",
            "FridgeFreezer": "fridge", "Refrigerator": "fridge", "Freezer": "fridge", "Oven": "oven",
            "Hob": "oven", "CoffeeMaker": "other", "Hood": "other"}
ZAPTEC_MODELS = {1: "Zaptec Pro", 2: "Zaptec Sense", 4: "Zaptec Go", 7: "Zaptec Go 2"}


# ---------------------------------------------------------------- storage

def load(path: str = VAULT_FILE) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data.get("devices"), list):
            return data
    except (OSError, ValueError):
        pass
    return {"devices": []}


def _stamp(value) -> str:
    return value if isinstance(value, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z", value, re.ASCII) else ""


def clean_sitter(raw) -> dict | None:
    """The house-sitter card with known keys only (cleanSitter in vault.js). Only a time left = a deleted card."""
    if not isinstance(raw, dict) or not _stamp(raw.get("at")):
        return None
    out = {"at": raw["at"]}
    for k, most in SITTER_FIELDS.items():
        if isinstance(raw.get(k), str) and (raw[k] or k in SITTER_STEPS):
            out[k] = raw[k][:most]
    for k, (most, fields) in SITTER_LISTS.items():
        rows = [{f: r[f][:n] for f, n in fields.items() if isinstance(r.get(f), str) and r[f]}
                for r in (raw.get(k) if isinstance(raw.get(k), list) else []) if isinstance(r, dict)]
        rows = [r for r in rows if (re.fullmatch(r"[0-9a-f]{8}", r.get("id", "")) if k == "devices" else r)][:most]
        if rows:
            out[k] = rows
    return out


def clean_other(raw, names, now: dict) -> list[dict]:
    """The other version of a field: known fields only, and gone once the field has that value after all."""
    out = []
    for x in raw if isinstance(raw, list) else []:
        k, v = (x.get("k"), x.get("v")) if isinstance(x, dict) else (None, None)
        if k in names and k not in SWITCHES and isinstance(v, str) and v and v != now.get(k) and {"k": k, "v": v} not in out:
            out.append({"k": k, "v": v})
    return [{"k": x["k"], "v": x["v"][:4000]} for x in out[-OTHER_MAX:]]


def clean_checks(raw) -> list[dict]:
    """Yearly house checks: one per year (the newest), the last CHECKS_MAX years."""
    by = {}
    for c in raw if isinstance(raw, list) else []:
        year = c.get("year") if isinstance(c, dict) else None
        if type(year) is not int or not 2020 <= year <= 2100 or not _stamp(c.get("at")):
            continue
        src = c.get("items") if isinstance(c.get("items"), dict) else {}
        items = [(k, v) for k, v in src.items() if re.fullmatch(r"[a-z_]{1,30}", k) and v in CHECK_ANSWERS][:40]
        if year not in by or by[year]["at"] < c["at"]:
            by[year] = {"year": year, "at": c["at"], "items": dict(items)}
    return [by[y] for y in sorted(by)][-CHECKS_MAX:]


def save(data: dict, path: str = VAULT_FILE) -> None:
    tmp = path + ".tmp"
    old = os.umask(0o077)
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=1, ensure_ascii=False)
        os.replace(tmp, path)
    finally:
        os.umask(old)


def wipe(path: str = VAULT_FILE, root: str = FILES_DIR) -> None:
    """Full deletion: the vault file and every stored photo, invoice and manual."""
    import shutil
    for p in (path, path + ".tmp"):
        if os.path.exists(p):
            os.remove(p)
    shutil.rmtree(root, ignore_errors=True)


def export_zip(path: str = VAULT_FILE, root: str = FILES_DIR) -> bytes:
    """The whole vault in one zip (vault.json + files/): a backup, or to hand over with the house."""
    import io
    import zipfile
    buf = io.BytesIO()
    data = load(path)
    sitter, checks = clean_sitter(data.pop("sitter", None)), clean_checks(data.pop("checks", None))
    data.update({k: v for k, v in (("sitter", sitter), ("checks", checks)) if v})
    for thing, names in [(d, FIELDS) for d in data["devices"]] + [(data.get("house") or {}, HOUSE_FIELDS)]:
        if "other" in thing:
            thing["other"] = clean_other(thing["other"], names, thing)
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("vault.json", json.dumps(data, indent=1, ensure_ascii=False))
        for dev in data["devices"]:
            for f in dev.get("files", []):
                p = file_path(dev.get("id", ""), f.get("name", ""), root)
                if p:
                    zf.write(p, f"files/{dev['id']}/{f['name']}")
    return buf.getvalue()


def new_id() -> str:
    while True:
        i = secrets.token_hex(4)
        if i != HOUSE_ID:
            return i


def find(data: dict, dev_id: str) -> dict | None:
    return next((d for d in data["devices"] if d.get("id") == dev_id), None)


def parse_day(text) -> date | None:
    """'2026-03-14', '14-03-2026' or '14/3/2026' -> date. Anything else -> None."""
    t = str(text or "").strip()
    if not t:
        return None
    try:
        return date.fromisoformat(t[:10])
    except ValueError:
        pass
    m = re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})", t)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            return None
    return None


def _num(text) -> float | None:
    try:
        return float(str(text).replace(",", ".").replace("€", "").strip())
    except (TypeError, ValueError):
        return None


def add_years(d: date, years: float) -> date:
    whole = int(years)
    try:
        out = d.replace(year=d.year + whole)
    except ValueError:            # 29 Feb
        out = d.replace(year=d.year + whole, day=28)
    return out + timedelta(days=round((years - whole) * 365.25))


def add_months(d: date, months: int) -> date:
    y, m = divmod(d.month - 1 + months, 12)
    year, month = d.year + y, m + 1
    for day in (d.day, 30, 29, 28):
        try:
            return date(year, month, day)
        except ValueError:
            continue
    return date(year, month, 28)


# ---------------------------------------------------------------- warranty and service

def category(dev: dict) -> str:
    return dev.get("category") if dev.get("category") in CATEGORIES else "other"


def warranty_years(dev: dict) -> tuple[float, str]:
    """(years, where it comes from): 'your papers', "maker's standard" or 'estimate'."""
    own = _num(dev.get("warranty_years"))
    if own:
        return own, "your papers"
    brand = (dev.get("brand") or "").strip().lower()
    cat = category(dev)
    for (c, b), years in BRAND_WARRANTY.items():
        if c == cat and b and b in brand:
            return years, "maker's standard"
    return CATEGORIES[cat][1], "estimate"


def warranty_end(dev: dict) -> tuple[date | None, str]:
    """(end date, basis). None when there is no purchase or install date yet."""
    own = parse_day(dev.get("warranty_end"))
    if own:
        return own, "your papers"
    start = parse_day(dev.get("bought")) or parse_day(dev.get("installed"))
    if not start:
        return None, ""
    years, basis = warranty_years(dev)
    return add_years(start, years), basis


def service_months(dev: dict) -> int:
    own = _num(dev.get("service_months"))
    if own is not None and str(dev.get("service_months")).strip() != "":
        return int(own)
    return CATEGORIES[category(dev)][2]


def last_done(dev: dict, task: str = "service") -> date | None:
    days = [parse_day(h.get("date")) for h in dev.get("history", []) if h.get("kind", "service") == task]
    if task == "service":
        days.append(parse_day(dev.get("last_service")))
    days = [d for d in days if d]
    return max(days) if days else None


def last_service(dev: dict) -> date | None:
    return last_done(dev, "service")


def tasks(dev: dict) -> list[dict]:
    """The upkeep this device needs: [{"task", "label", "months", "tip", "last", "next"}], only those with an
    interval. The first due date counts from the install (or purchase) date until you log one."""
    cat = category(dev)
    out = [("service", "Service", service_months(dev), SERVICE_TIPS.get(cat, ""))]
    for task, label, months, field, tip in EXTRA_TASKS.get(cat, []):
        own = _num(dev.get(field))
        out.append((task, label, int(own) if own is not None and str(dev.get(field)).strip() else months, tip))
    start = parse_day(dev.get("installed")) or parse_day(dev.get("bought"))
    rows = []
    for task, label, months, tip in out:
        if months <= 0:
            continue
        last = last_done(dev, task)
        base = last or start
        rows.append({"task": task, "label": label, "months": months, "tip": tip, "last": last,
                     "next": add_months(base, months) if base else None})
    return rows


def next_service(dev: dict) -> date | None:
    return next((t["next"] for t in tasks(dev) if t["task"] == "service"), None)


def date_unknown(dev: dict) -> bool:
    """'It came with the house' or 'I don't know' and no dates: no warranty countdown, upkeep due now."""
    return (dev.get("date_known") in ("house", "unknown") and not parse_day(dev.get("installed"))
            and not parse_day(dev.get("bought")))


def rough_end(dev: dict) -> int | None:
    """A rough warranty end year from 'made or installed around YEAR' (for the text only, never a reminder)."""
    y = int(_num(dev.get("about_year")) or 0)
    return y + int(warranty_years(dev)[0]) if 1950 <= y <= 2100 else None


def status(dev: dict, today: date) -> dict:
    end, basis = warranty_end(dev)
    todo = tasks(dev)
    unknown = date_unknown(dev)
    for t in todo:
        if not t["next"] and unknown:     # never logged, no date to count from: do it now and log it
            t["next"], t["unknown"] = today, True
        t["in"] = (t["next"] - today).days if t["next"] else None
    nxt = next((t["next"] for t in todo if t["task"] == "service"), None)
    return {"warranty_end": end, "basis": basis, "days_left": (end - today).days if end else None,
            "next_service": nxt, "service_in": (nxt - today).days if nxt else None, "tasks": todo,
            "unknown": unknown, "rough_end": rough_end(dev) if unknown else None}


def reminders(data: dict, today: date, sent: dict) -> list[tuple[str, str]]:
    """New reminders as (key, text). `sent` holds the keys already sent; add the returned keys to it."""
    out = []
    for dev in data["devices"]:
        st = status(dev, today)
        name = dev.get("name") or "A device"
        left = st["days_left"]
        if left is not None and 0 <= left <= WARN_DAYS[0]:
            step = next((w for w in sorted(WARN_DAYS) if left <= w), WARN_DAYS[0])
            key = f"w{step}:{dev['id']}:{st['warranty_end']}"
            if key not in sent:
                when = "today" if left == 0 else f"in {left} days"
                sure = {"your papers": "", "maker's standard": " (maker's standard warranty)"}.get(
                    st["basis"], " (an estimate: check your papers)")
                out.append((key, f"🧾 The warranty on {name} ends {when}, on {st['warranty_end']:%-d %b %Y}{sure}. "
                                 "Anything not working well? Report it to the seller or maker before then."))
        for t in st["tasks"]:
            due = t["in"]
            if due is None or due > SERVICE_WARN_DAYS:
                continue
            step = "now" if due <= 0 else "soon"
            key = (f"s{step}" if t["task"] == "service" else f"{t['task']}-{step}") + \
                f":{dev['id']}:{'unknown' if t.get('unknown') else t['next']}"
            if key in sent:
                continue
            if t.get("unknown"):
                text = (f"🌬️ Not known when {name} last had new filters: replace them now and log it."
                        if t["task"] == "filters" else
                        f"🔧 Not known when {name} last had a service: book one now and log it.")
            elif t["task"] == "service":
                text = (f"🔧 {name} is due for its service (since {t['next']:%-d %b})." if due <= 0 else
                        f"🔧 {name} is due for its service on {t['next']:%-d %b}: book it now.")
            elif t["task"] == "filters":
                text = (f"🌬️ Time for new filters in {name} (due {t['next']:%-d %b})." if due <= 0 else
                        f"🌬️ {name} needs new filters on {t['next']:%-d %b}: order them now.")
            else:
                text = f"🔧 {name}: {t['label'].lower()} due {t['next']:%-d %b}."
            if t["tip"]:
                text += " " + t["tip"]
            out.append((key, text + " Log it on the vault page afterwards."))
    return out


def daily_due(now: datetime, state: dict) -> bool:
    return now.hour >= REMIND_HOUR and state.get("vault_day") != now.date().isoformat()


def run_daily(now: datetime, state: dict, notify, path: str = VAULT_FILE) -> int:
    """Called once a day from live_surplus.py: send new reminders, remember them in `state`.
    notify(text, due) gets the ids of the devices whose service or filters are due in this batch, so the
    message can open (and an email can carry) the ready-made booking email (booking.py)."""
    state["vault_day"] = now.date().isoformat()
    data = load(path)
    if not data["devices"]:
        return 0
    sent = state.setdefault("vault_sent", {})
    new = reminders(data, now.date(), sent)
    if new:
        due = []
        for key, _ in new:
            dev_id = key.split(":")[1]
            if not key.startswith("w") and dev_id not in due:
                due.append(dev_id)
        notify("\n\n".join(text for _, text in new), due)
        for key, _ in new:
            sent[key] = now.date().isoformat()
    cutoff = (now.date() - timedelta(days=800)).isoformat()   # forget very old keys
    for key in [k for k, v in sent.items() if v < cutoff]:
        del sent[key]
    return len(new)


# ---------------------------------------------------------------- filling in from your systems

def merge(data: dict, found: list[dict]) -> tuple[int, int]:
    """Add devices that are new, fill empty fields of known ones. Never overwrites what you typed.
    Returns (added, updated)."""
    added = updated = 0
    for f in found:
        dev = next((d for d in data["devices"] if d.get("key") == f["key"]), None)
        if not dev:
            dev = {"id": new_id(), "key": f["key"], "source": f.get("source", ""), "history": [], "files": []}
            dev.update({k: v for k, v in f.items() if k in FIELDS or k == "extra"})
            data["devices"].append(dev)
            added += 1
            continue
        changed = False
        for k, v in f.items():
            if (k in FIELDS or k == "extra") and v and not dev.get(k):
                dev[k] = v
                changed = True
        updated += changed
    return added, updated


def from_enphase(envoy) -> list[dict]:
    """Gateway and microinverters from the IQ Gateway's /info and /inventory.json."""
    out = []
    inv = envoy._get("/inventory.json")
    for group in inv if isinstance(inv, list) else []:
        devs = group.get("devices") or []
        if group.get("type") != "PCU" or not devs:
            continue
        stamps = [int(d["installed"]) for d in devs if str(d.get("installed", "")).isdigit()]
        installed = datetime.fromtimestamp(min(stamps)).date().isoformat() if stamps else ""
        parts = sorted({str(d.get("part_num", "")) for d in devs if d.get("part_num")})
        serials = [str(d.get("serial_num")) for d in devs if d.get("serial_num")]
        out.append({"key": "enphase:pcu", "source": "Enphase", "category": "solar_inverter",
                    "name": f"Enphase microinverters ({len(devs)}×)", "brand": "Enphase",
                    "model": ", ".join(parts), "serial": ", ".join(serials), "installed": installed,
                    "extra": {"count": len(devs)}})
    info = _envoy_info(envoy)
    if info.get("sn"):
        pcu = next((d for d in out if d["key"] == "enphase:pcu"), {})
        out.insert(0, {"key": f"enphase:gateway:{info['sn']}", "source": "Enphase", "category": "solar_gateway",
                       "name": "Enphase IQ Gateway", "brand": "Enphase", "model": info.get("pn", ""),
                       "serial": info["sn"], "installed": pcu.get("installed", "")})
    return out


def _envoy_info(envoy) -> dict:
    import enphase
    for scheme in ("https", "http"):
        try:
            req = urllib.request.Request(f"{scheme}://{envoy.s['host']}/info", headers=enphase.UA)
            with urllib.request.urlopen(req, timeout=15, context=envoy.local_ssl if scheme == "https" else None) as r:
                text = r.read().decode("utf-8", "replace")
            return parse_envoy_info(text)
        except OSError:
            continue
    return {}


def parse_envoy_info(text: str) -> dict:
    dev = re.search(r"<device>(.*?)</device>", text, re.S)
    block = dev.group(1) if dev else text
    return {k: m.group(1).strip() for k in ("sn", "pn", "software")
            if (m := re.search(rf"<{k}>\s*([^<]*?)\s*</{k}>", block))}


def from_homeconnect(apps: list[dict]) -> list[dict]:
    out = []
    for a in apps:
        if not a.get("haId"):
            continue
        brand = (a.get("brand") or "").title()
        out.append({"key": f"homeconnect:{a['haId']}", "source": "Home Connect",
                    "category": HC_TYPES.get(a.get("type", ""), "other"),
                    "name": a.get("name") or f"{brand} {a.get('type', '')}".strip(), "brand": brand,
                    "model": " ".join(x for x in (a.get("vib", ""), f"E-nr {a['enumber']}" if a.get("enumber") else "")
                                      if x)})
    return out


def from_zaptec(chargers: list[dict]) -> list[dict]:
    out = []
    for c in chargers:
        serial = c.get("DeviceId") or c.get("SerialNo") or ""
        if not (serial or c.get("Id")):
            continue
        made = parse_day(str(c.get("CreatedOnDate") or "")[:10])
        out.append({"key": f"zaptec:{serial or c['Id']}", "source": "Zaptec", "category": "ev_charger",
                    "name": f"Zaptec charger {c.get('Name', '')}".strip(), "brand": "Zaptec",
                    "model": ZAPTEC_MODELS.get(c.get("DeviceType"), ""), "serial": serial,
                    "installed": made.isoformat() if made else ""})
    return out


def from_remeha(dash: dict) -> list[dict]:
    out = []
    for a in (dash or {}).get("appliances") or []:
        if not a.get("applianceId"):
            continue
        model = next((str(a[k]) for k in ("applianceName", "applianceType", "productName") if a.get(k)), "")
        out.append({"key": f"remeha:{a['applianceId']}", "source": "Remeha", "category": "boiler",
                    "name": "Remeha boiler", "brand": "Remeha", "model": model})
    return out


def from_homewizard(info: dict) -> list[dict]:
    if not info.get("serial"):
        return []
    return [{"key": f"homewizard:{info['serial']}", "source": "HomeWizard", "category": "energy_meter",
             "name": f"HomeWizard {info.get('product_name') or 'P1 meter'}", "brand": "HomeWizard",
             "model": info.get("product_type", ""), "serial": info["serial"]}]


def scan(log=print) -> list[dict]:
    """Ask every system that is set up on this phone. One that fails is skipped."""
    found: list[dict] = []

    def attempt(name, fn):
        try:
            got = fn()
            found.extend(got)
            log(f"   {name}: {len(got)} device(s)")
        except Exception as exc:
            log(f"   {name}: skipped ({str(exc)[:120]})")

    import enphase
    es = enphase.load_settings()
    if es and es.get("host"):
        attempt("Enphase", lambda: from_enphase(enphase.Envoy(es)))
    import homeconnect
    tokens = homeconnect.load_tokens()
    if tokens:
        attempt("Home Connect", lambda: from_homeconnect(homeconnect.HomeConnect(tokens).appliances()))
    import zaptec
    creds = zaptec.load_credentials()
    if creds:
        attempt("Zaptec", lambda: from_zaptec(zaptec.ZaptecClient(*creds).chargers()))
    import heating
    rs = heating.load_json(heating.REMEHA_FILE)
    if rs and rs.get("email"):
        attempt("Remeha", lambda: from_remeha(heating.Remeha(rs).dashboard()))
    host = os.environ.get("P1_HOST", "")
    if host and (os.environ.get("P1_TYPE", "") or "homewizard").lower() == "homewizard":
        def hw():
            with urllib.request.urlopen(f"http://{host}/api", timeout=10) as r:
                return from_homewizard(json.load(r))
        attempt("HomeWizard", hw)
    return found


def scan_and_save(path: str = VAULT_FILE, log=print) -> tuple[int, int]:
    data = load(path)
    added, updated = merge(data, scan(log))
    save(data, path)
    return added, updated


# ---------------------------------------------------------------- files

def safe_name(name: str) -> str:
    base = os.path.basename(name.replace("\\", "/"))
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._") or "file"
    return base[-80:]


def store_file(dev: dict, kind: str, filename: str, content: bytes, root: str = FILES_DIR) -> str:
    folder = os.path.join(root, dev["id"])
    os.makedirs(folder, mode=0o700, exist_ok=True)
    name = f"{datetime.now():%Y%m%d-%H%M%S}-{kind}-{safe_name(filename)}"
    with open(os.path.join(folder, name), "wb") as fh:
        fh.write(content)
    dev.setdefault("files", []).append({"name": name, "kind": kind, "added": date.today().isoformat()})
    return name


def file_path(dev_id: str, name: str, root: str = FILES_DIR) -> str | None:
    if not re.fullmatch(r"[0-9a-f]{8}", dev_id or "") or safe_name(name) != name:
        return None
    p = os.path.join(root, dev_id, name)
    return p if os.path.isfile(p) else None


# ---------------------------------------------------------------- the page (phone, home Wi-Fi only)

def parse_form(content_type: str, body: bytes) -> tuple[dict, list[tuple[str, str, bytes]]]:
    """Fields and uploaded files [(field, filename, bytes)] from a form post."""
    import urllib.parse
    if content_type.startswith("application/x-www-form-urlencoded"):
        return {k: v[-1] for k, v in urllib.parse.parse_qs(body.decode("utf-8", "replace")).items()}, []
    from email import policy
    from email.parser import BytesParser
    msg = BytesParser(policy=policy.HTTP).parsebytes(
        f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode() + body)
    fields, files = {}, []
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        if filename is not None:
            if payload:
                files.append((name, filename, payload))
        else:
            fields[name] = payload.decode(part.get_content_charset() or "utf-8", "replace")
    return fields, files


def handle_post(fields: dict, files: list, path: str = VAULT_FILE, root: str = FILES_DIR) -> str:
    """Apply one form action. Returns a short message for the page."""
    data = load(path)
    action = fields.get("action", "")
    if action == "scan":
        added, updated = merge(data, scan(log=lambda m: None))
        save(data, path)
        return f"Checked your systems: {added} new, {updated} updated."
    if action == "house":
        old = data.get("house") or {}      # a field without an input here (homecheck_mail) stays as it was
        data["house"] = {k: str(fields.get(k, old.get(k) or "")).strip()[:200] for k in HOUSE_FIELDS}
        save(data, path)
        return "Saved the house details."
    if action == "wipe":
        if fields.get("confirm", "").strip().upper() != "DELETE":
            return "Nothing deleted: type DELETE to confirm."
        wipe(path, root)
        return "Everything in the vault is deleted from this phone."
    dev = find(data, fields.get("id", "")) if fields.get("id") else None
    if action == "delfile" and dev:
        name = fields.get("name", "")
        dev["files"] = [f for f in dev.get("files", []) if f.get("name") != name]
        p = file_path(dev["id"], name, root)
        if p:
            os.remove(p)
        save(data, path)
        return f"Removed a file from {dev.get('name')}."
    if action == "delete" and dev:
        data["devices"].remove(dev)
        save(data, path)
        return f"Removed {dev.get('name') or 'the device'} (its files stay in {root})."
    if action == "service" and dev:
        day = parse_day(fields.get("date")) or date.today()
        dev.setdefault("history", []).append({"date": day.isoformat(), "kind": fields.get("kind") or "service",
                                              "what": fields.get("what", "").strip()[:300],
                                              "cost": fields.get("cost", "").strip()[:20]})
        dev["history"].sort(key=lambda h: h.get("date", ""))
        for field, fname, content in files:
            store_file(dev, "service", fname, content, root)   # one or more receipts
        save(data, path)
        return f"Logged for {dev.get('name')}: {day:%-d %b %Y}."
    if action == "save":
        if not dev:
            if not (fields.get("name") or fields.get("brand") or fields.get("model") or files):
                return "Nothing to save: give the device at least a name."
            dev = {"id": new_id(), "key": "", "source": "you", "history": [], "files": []}
            data["devices"].append(dev)
        for k in FIELDS:
            if k in fields:
                dev[k] = fields[k].strip()[:2000]
        if not dev.get("name"):
            dev["name"] = " ".join(x for x in (dev.get("brand"), CATEGORIES[category(dev)][0].lower()) if x)
        kind = fields.get("paper_kind") if fields.get("paper_kind") in PAPER_KINDS else "file"
        for field, fname, content in files:
            store_file(dev, {"f_plate": "type plate", "f_invoice": "invoice", "f_manual": "manual", "f_papers": kind}
                       .get(field, "file").replace(" ", "-"), fname, content, root)
        save(data, path)
        return f"Saved {dev['name']}" + (f" and {len(files)} file{'s' if len(files) != 1 else ''}." if files else ".")
    return "Nothing changed."


PAPER_KINDS = {"invoice": "Invoice", "warranty": "Warranty certificate", "manual": "Manual",
               "report": "Service report", "photo": "Photo", "file": "Other"}


def _e(v) -> str:
    return html.escape(str(v or ""), quote=True)


def _input(label: str, name: str, value="", kind: str = "text", hint: str = "") -> str:
    extra = " inputmode='decimal'" if kind == "number" else ""
    kind = "text" if kind == "number" else kind
    return (f"<label><span>{_e(label)}</span><input type='{kind}' name='{name}' value='{_e(value)}'{extra}"
            f"{f' placeholder={chr(39)}{_e(hint)}{chr(39)}' if hint else ''}></label>")


def device_form(dev: dict | None) -> str:
    d = dev or {}
    cat = category(d) if dev else "other"
    opts = "".join(f"<option value='{k}'{' selected' if k == cat else ''}>{_e(v[0])}</option>"
                   for k, v in CATEGORIES.items())
    years, basis = warranty_years({**d, "category": cat, "warranty_years": ""})
    return (
        "<form method='post' action='/vault' enctype='multipart/form-data' class='vform'>"
        "<input type='hidden' name='action' value='save'>"
        f"<input type='hidden' name='id' value='{_e(d.get('id'))}'>"
        f"<label><span>Kind</span><select name='category'>{opts}</select></label>"
        + _input("Name", "name", d.get("name"), hint="e.g. Dishwasher kitchen")
        + _input("Brand", "brand", d.get("brand"))
        + _input("Model / type", "model", d.get("model"))
        + _input("Serial number", "serial", d.get("serial"))
        + _input("Installed", "installed", d.get("installed"), "date")
        + _input("Bought", "bought", d.get("bought"), "date")
        + _input("Price (€)", "price", d.get("price"), "number")
        + _input("Seller / installer", "seller", d.get("seller"), hint="name, email")
        + "<label><span>Is the installer still in business?</span><select name='installer_status'>"
        f"<option value=''>Yes, or not sure</option><option value='gone'{' selected' if d.get('installer_status') == 'gone' else ''}>"
        "No, stopped or bankrupt</option></select></label>"
        + "<label><span>Do you know when it came?</span><select name='date_known'>"
        + "".join(f"<option value='{k}'{' selected' if (d.get('date_known') or '') == k else ''}>{v}</option>"
                  for k, v in (("", "Yes, I know the date"), ("house", "No, it came with the house"),
                               ("unknown", "No, I don't know")))
        + "</select></label>"
        + _input("Made or installed around (year)", "about_year", d.get("about_year"), "number", hint="e.g. 2012")
        + _input("Warranty years", "warranty_years", d.get("warranty_years"), "number",
                 hint=f"{years:g} ({basis})")
        + _input("Warranty ends", "warranty_end", d.get("warranty_end"), "date")
        + _input("Service every (months)", "service_months", d.get("service_months"), "number",
                 hint=str(CATEGORIES[cat][2] or "none"))
        + (_input("Filters every (months)", "filter_months", d.get("filter_months"), "number", hint="6")
           if cat == "ventilation" or not dev else "")
        + _input("Manual (link)", "manual", d.get("manual"), "url")
        + f"<label class='wide'><span>Notes</span><textarea name='notes' rows='2'>{_e(d.get('notes'))}</textarea></label>"
        "<label><span>Photo of the type plate</span><input type='file' name='f_plate' accept='image/*' capture='environment'></label>"
        "<label><span>Add papers: what are they?</span><select name='paper_kind'>"
        + "".join(f"<option value='{k}'>{v}</option>" for k, v in PAPER_KINDS.items()) + "</select></label>"
        "<label><span>Photos or PDFs (pick several at once)</span><input type='file' name='f_papers' multiple "
        "accept='image/*,application/pdf'></label>"
        "<p class='vnote wide'>No date? The year is often on the type plate next to 'Bj', 'Baujahr', 'Prod. date' or "
        "'Mfg', and sometimes in the serial number (like 1408 for 2014 week 8).</p>"
        f"<div class='wide'><button type='submit'>{'Save changes' if dev else 'Add device'}</button></div></form>")


def log_kinds(dev: dict) -> list[tuple[str, str]]:
    extra = [(t, label) for t, label, *_ in EXTRA_TASKS.get(category(dev), [])]
    return [("service", "Service")] + extra + [("repair", "Repair"), ("note", "Note")]


def device_card(dev: dict, today: date) -> str:
    st = status(dev, today)
    cat = CATEGORIES[category(dev)]
    left = st["days_left"]
    due = [t for t in st["tasks"] if t["in"] is not None and t["in"] <= SERVICE_WARN_DAYS]
    if st["warranty_end"] is None and st["unknown"]:
        rough = st["rough_end"]
        chip = (f"<span class='vchip'>{'Came with the house' if dev.get('date_known') == 'house' else 'Date unknown'} · "
                + ("no warranty countdown" if not rough else "warranty almost surely over" if rough < today.year
                   else f"warranty maybe until about {rough}") + "</span>")
    elif st["warranty_end"] is None:
        chip = "<span class='vchip'>Warranty: add a purchase or install date</span>"
    elif left < 0:
        chip = f"<span class='vchip off'>Warranty ended {st['warranty_end']:%-d %b %Y}</span>"
    else:
        tone = "soon" if left <= WARN_DAYS[0] else "ok"
        chip = (f"<span class='vchip {tone}'>Warranty until {st['warranty_end']:%-d %b %Y}"
                f" · {st['basis']}</span>")
    if dev.get("installer_status") == "gone":
        chip += "<span class='vchip off'>Installer stopped</span>"
    for t in st["tasks"]:
        if t.get("unknown"):
            chip += f"<span class='vchip soon'>{_e(t['label'])}: last time unknown, do it now and log it</span>"
        elif t["next"]:
            tone = "soon" if t["in"] <= SERVICE_WARN_DAYS else "ok"
            chip += (f"<span class='vchip {tone}'>{_e(t['label'])} {'due' if t['in'] <= 0 else 'next'} "
                     f"{t['next']:%-d %b %Y}</span>")
    facts = [(k, dev.get(f)) for k, f in (("Model", "model"), ("Serial", "serial"), ("Installed", "installed"),
                                          ("Bought", "bought"), ("Seller", "seller"), ("Price", "price"))
             if dev.get(f)]
    serial = dev.get("serial", "")
    if len(serial) > 60:
        facts = [(k, v if k != "Serial" else f"{len(serial.split(','))} serial numbers") for k, v in facts]
    rows = "".join(f"<dt>{_e(k)}</dt><dd>{_e(v)}</dd>" for k, v in facts)
    links = [f"<span class='vf'><a href='/vault/file/{_e(dev['id'])}/{_e(f['name'])}' target='_blank'>"
             f"{_e(PAPER_KINDS.get(f['kind'], f['kind'].replace('-', ' ')))}</a>"
             "<form method='post' action='/vault' onsubmit=\"return confirm('Remove this file?')\">"
             f"<input type='hidden' name='action' value='delfile'><input type='hidden' name='id' value='{_e(dev['id'])}'>"
             f"<input type='hidden' name='name' value='{_e(f['name'])}'><button class='x' type='submit' "
             "aria-label='Remove file'>×</button></form></span>"
             for f in dev.get("files", [])]
    if dev.get("manual", "").startswith(("http://", "https://")):
        links.append(f"<a href='{_e(dev['manual'])}' target='_blank' rel='noopener'>manual online</a>")
    kinds = dict(log_kinds(dev))
    hist = "".join(f"<li>{_e(h.get('date'))} · {_e(kinds.get(h.get('kind', 'service'), h.get('kind')))}"
                   f"{' · ' + _e(h['what']) if h.get('what') else ''}{' · €' + _e(h['cost']) if h.get('cost') else ''}</li>"
                   for h in reversed(dev.get("history", [])))
    note = f"<p class='vnote'>{_e(cat[3])}</p>" if cat[3] else ""
    long_serial = f"<details><summary>All serial numbers</summary><p class='mono'>{_e(serial)}</p></details>" \
        if len(serial) > 60 else ""
    src = f" · from {_e(dev['source'])}" if dev.get("source") and dev["source"] != "you" else ""
    return (
        f"<div class='card vcard'><h3>{_e(dev.get('name'))}</h3><p class='vsub'>{_e(cat[0])}"
        f"{' · ' + _e(dev.get('brand')) if dev.get('brand') else ''}{src}</p>"
        f"<div class='vchips'>{chip}</div>"
        + (f"<p class='vbook'><b>{_e(due[0]['label'])} due{'' if due[0].get('unknown') or due[0]['in'] <= 0 else ' on ' + format(due[0]['next'], '%-d %b')}.</b> "
           f"A ready-made email to your installer books it in a minute. <a class='vbtn' href='/vault/book/{_e(dev['id'])}'>Book a service</a></p>"
           if due else "")
        + f"<dl>{rows}</dl>{long_serial}"
        + (f"<p class='vfiles'>{' '.join(links)}</p>" if links else "")
        + ("<p class='vgone'><b>Installer stopped or bankrupt?</b> The maker's warranty usually still applies: claim it "
           f"from the brand directly. <a href='/claim/{_e(dev['id'])}'>Write to the maker</a> · "
           "<a href='https://zontijd.nl/installateur-weg/' target='_blank' rel='noopener'>What else you can do</a></p>"
           if dev.get("installer_status") == "gone" else "")
        + note
        + (f"<ul class='vhist'>{hist}</ul>" if hist else "")
        + "<details><summary>Log upkeep or a repair</summary>"
        "<form method='post' action='/vault' enctype='multipart/form-data' class='vform'>"
        f"<input type='hidden' name='action' value='service'><input type='hidden' name='id' value='{_e(dev['id'])}'>"
        + _input("Date", "date", today.isoformat(), "date")
        + "<label><span>What</span><select name='kind'>"
        + "".join(f"<option value='{k}'>{_e(v)}</option>" for k, v in log_kinds(dev))
        + "</select></label>"
        + _input("Details", "what", hint="e.g. yearly service, new filter")
        + _input("Cost (€)", "cost", kind="number")
        + "<label><span>Receipt</span><input type='file' name='f_receipt' multiple accept='image/*,application/pdf'></label>"
        "<div class='wide'><button type='submit'>Log it</button></div></form></details>"
        f"<p class='vfiles'><a href='/vault/sheet/{_e(dev['id'])}' target='_blank'>Service sheet for an installer</a>"
        + (f" · <a href='/vault/book/{_e(dev['id'])}'>Book a service (ready-made email)</a>" if st["tasks"] else "")
        + "</p>"
        f"<details><summary>Edit</summary>{device_form(dev)}"
        "<form method='post' action='/vault' onsubmit=\"return confirm('Remove this device from the vault?')\">"
        f"<input type='hidden' name='action' value='delete'><input type='hidden' name='id' value='{_e(dev['id'])}'>"
        "<button class='ghost' type='submit'>Remove device</button></form></details></div>")


VAULT_CSS = """
.vform{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px 14px;margin:12px 0}
.vform label{display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--ink2)}
.vform .wide{grid-column:1/-1}
.vform input,.vform select,.vform textarea{font:inherit;font-size:15px;color:var(--ink);background:var(--tint);
border:1px solid var(--line);border-radius:10px;padding:9px 10px;width:100%}
button{font:inherit;font-weight:600;background:var(--pill);color:var(--pill-ink);border:0;border-radius:12px;
padding:11px 20px;cursor:pointer}button.ghost{background:transparent;color:var(--bad);padding:8px 0}
.vgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px}
.vcard h3{margin:0;font-size:19px}.vsub{margin:2px 0 10px;color:var(--ink2);font-size:14px}
.vchips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
.vchip{font-size:13px;border-radius:999px;padding:4px 11px;background:var(--chip)}
.vchip.ok{background:var(--car-soft)}.vchip.soon{background:var(--elec-soft)}.vchip.off{background:var(--gas-soft)}
.vcard dl{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;margin:0 0 8px;font-size:14px}
.vcard dt{color:var(--ink2)}.vcard dd{margin:0;overflow-wrap:anywhere}
.vfiles a{color:var(--car)}.vf{display:inline-flex;align-items:center;gap:2px;margin-right:10px}
.vf form{display:inline}button.x{background:none;color:var(--ink2);padding:2px 6px;font-size:16px;line-height:1}
.vbook{background:var(--elec-soft);border-radius:12px;padding:10px 12px;font-size:14px;margin:10px 0}
.vbook .vbtn{display:inline-block;margin-top:6px;font-weight:600;background:var(--pill);color:var(--pill-ink);border-radius:10px;padding:7px 14px;text-decoration:none}
.vgone{background:var(--gas-soft);border-radius:12px;padding:10px 12px;font-size:14px}.vgone a{color:var(--car)}.vnote{font-size:13px;color:var(--ink2)}.mono{font-family:ui-monospace,monospace;font-size:12px;overflow-wrap:anywhere}
.vhist{font-size:13.5px;padding-left:18px;margin:6px 0}
details{margin-top:8px}summary{cursor:pointer;color:var(--car);font-weight:600;font-size:14px}
.vmsg{background:var(--car-soft);border-radius:12px;padding:10px 14px;margin-bottom:16px}
.vtop{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:18px}
.vtop a{color:var(--car)}
.card{background:var(--surface);border-radius:18px;padding:18px 20px;box-shadow:var(--shadow);border:1px solid var(--ring)}
"""


def house_section(h: dict) -> str:
    return ("<h2>The house</h2><div class='card'><p class='vnote'>The vault belongs to the house. Moving? Download "
            "everything (zip) and give it to the next owner with the keys.</p>"
            "<form method='post' action='/vault' enctype='multipart/form-data' class='vform'>"
            "<input type='hidden' name='action' value='house'>"
            + _input("Name", "name", h.get("name"), hint="e.g. Home")
            + _input("Address", "address", h.get("address"))
            + _input("Postcode", "postcode", h.get("postcode"))
            + _input("BAG id (optional)", "bag_id", h.get("bag_id"))
            + _input("Energy label", "energy_label", h.get("energy_label"), hint="e.g. B")
            + _input("Built", "built", h.get("built"), "number", hint="year")
            + "<div class='wide'><button type='submit'>Save house</button></div></form></div>")


def render_page(data: dict, today: date, message: str = "") -> str:
    import dashboard
    devs = sorted(data["devices"], key=lambda d: (status(d, today)["days_left"] is None,
                                                  status(d, today)["days_left"] or 0))
    upcoming = [t for _, t in reminders(data, today, {})]
    missing = sum(1 for d in devs if warranty_end(d)[0] is None and not d.get("date_known"))
    parts = [f"<header><div><p class='eyebrow'>On this phone only · {len(devs)} device{'s' if len(devs) != 1 else ''}</p>"
             "<h1>Device vault</h1></div></header>"]
    if message:
        parts.append(f"<div class='vmsg'>{_e(message)}</div>")
    parts.append("<div class='vtop'><form method='post' action='/vault'><input type='hidden' name='action' value='scan'>"
                 "<button type='submit'>Fill in from my systems</button></form>"
                 "<a href='/vault/export.zip'>Download everything (zip)</a>"
                 "<a href='/vault/pack'>House passport (selling)</a>"
                 "<a href='/'>Back to insights</a></div>")
    if upcoming:
        parts.append("<h2>Coming up</h2><div class='card'>" + "".join(f"<p>{_e(t)}</p>" for t in upcoming) + "</div>")
    if missing:
        parts.append(f"<p class='vnote'>{missing} device{'s have' if missing != 1 else ' has'} no purchase or install "
                     "date yet, so ZonTijd can't tell when the warranty ends. Photograph the invoice and fill in the date. "
                     "Don't know it, or did it come with the house? Pick that under Edit.</p>")
    if devs:
        parts.append("<h2>Your devices</h2><div class='vgrid'>" + "".join(device_card(d, today) for d in devs) + "</div>")
    parts.append(f"<h2>Add a device</h2><div class='card'><details{'' if devs else ' open'}><summary>Add a device by hand"
                 "</summary><p class='vnote'>Photograph the type plate (the sticker with brand, model and serial) and "
                 "type what it says. The photo is kept with the device.</p>" + device_form(None) + "</details></div>")
    parts.append(house_section(data.get("house") or {}))
    parts.append("<h2>Delete</h2><div class='card'><form method='post' action='/vault' class='vform'>"
                 "<input type='hidden' name='action' value='wipe'>"
                 "<label><span>Type DELETE to remove every device, photo and invoice from this phone</span>"
                 "<input name='confirm' autocomplete='off'></label>"
                 "<div class='wide'><button class='ghost' type='submit'>Delete the whole vault</button></div></form></div>")
    parts.append("<footer>Warranty years are typical values, not a promise: your invoice and warranty papers win. "
                 "In the Netherlands the seller must also fix faults within the normal lifetime of a product, "
                 "even after 2 years. Everything here stays on this phone; reachable only on your home Wi-Fi.</footer>")
    return ("<!doctype html><html lang='en'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'><meta name='robots' content='noindex'>"
            f"<title>ZonTijd device vault</title><style>{dashboard.CSS}{VAULT_CSS}</style></head><body>"
            f"{dashboard.brand_bar([('Insights', '/', False), ('Devices', '/vault', True)])}"
            f"<main>{''.join(parts)}</main></body></html>")


# ---------------------------------------------------------------- service sheet (for an installer)

SHEET_CSS = """
*{box-sizing:border-box}body{margin:0;background:#fff;color:#13213a;font:14px/1.45 ui-sans-serif,system-ui,-apple-system,
"Segoe UI",Roboto,sans-serif}main{max-width:780px;margin:0 auto;padding:28px 22px}
h1{font-size:24px;margin:0 0 2px}h2{font-size:15px;margin:22px 0 6px;text-transform:uppercase;letter-spacing:.06em;color:#5d6574}
.sub{color:#5d6574;margin:0 0 14px}table{width:100%;border-collapse:collapse}
td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #e8e2d7;vertical-align:top}th{color:#5d6574;font-weight:600}
.facts th{width:34%}.mono{font-family:ui-monospace,monospace;font-size:12px;overflow-wrap:anywhere}
.due{font-weight:700;color:#c2452b}.bar{display:flex;gap:10px;margin-bottom:18px}
.bar button,.bar a{font:inherit;font-weight:600;background:#15324a;color:#fff;border:0;border-radius:10px;padding:9px 16px;
text-decoration:none;cursor:pointer}.bar a{background:#efe9de;color:#13213a}
footer{margin-top:26px;color:#5d6574;font-size:12px}
@media print{.bar{display:none}main{padding:0}}
"""


def render_sheet(data: dict, dev_id: str, today: date) -> str | None:
    """One printable page per device: facts, warranty, upkeep schedule and history. Print or save as PDF
    and send it to the installer, or keep it with the boiler."""
    dev = find(data, dev_id)
    if not dev:
        return None
    st = status(dev, today)
    house = data.get("house") or {}
    where = ", ".join(x for x in (house.get("address"), house.get("postcode")) if x)
    end = st["warranty_end"]
    facts = [("Kind", CATEGORIES[category(dev)][0]), ("Brand", dev.get("brand")), ("Model / type", dev.get("model")),
             ("Serial number", dev.get("serial")), ("Installed", dev.get("installed")), ("Bought", dev.get("bought")),
             ("Seller / installer", dev.get("seller")),
             ("Warranty until", f"{end:%-d %b %Y} ({st['basis']})" if end else "unknown (no purchase date)"),
             ("Manual", dev.get("manual"))]
    rows = "".join(f"<tr><th>{_e(k)}</th><td{' class=mono' if k == 'Serial number' else ''}>{_e(v)}</td></tr>"
                   for k, v in facts if v)
    plan = "".join(
        f"<tr><td>{_e(t['label'])}</td><td>every {t['months']} months</td>"
        f"<td>{t['last'].strftime('%-d %b %Y') if t['last'] else 'not logged'}</td>"
        f"<td{' class=due' if t['in'] is not None and t['in'] <= SERVICE_WARN_DAYS else ''}>"
        f"{t['next'].strftime('%-d %b %Y') if t['next'] else 'unknown'}</td></tr>"
        for t in st["tasks"])
    names = dict(log_kinds(dev))
    hist = "".join(f"<tr><td>{_e(h.get('date'))}</td><td>{_e(names.get(h.get('kind', 'service'), h.get('kind')))}</td>"
                   f"<td>{_e(h.get('what'))}</td><td>{'€' + _e(h['cost']) if h.get('cost') else ''}</td></tr>"
                   for h in reversed(dev.get("history", [])))
    docs = ", ".join(_e(f["kind"].replace("-", " ")) + f" ({_e(f.get('added'))})" for f in dev.get("files", []))
    parts = [f"<div class='bar'><button onclick='window.print()'>Print or save as PDF</button>"
             f"<a href='/vault'>Back to the vault</a></div>",
             f"<h1>{_e(dev.get('name'))}</h1><p class='sub'>Service sheet"
             f"{' · ' + _e(house.get('name')) if house.get('name') else ''}{' · ' + _e(where) if where else ''}</p>",
             f"<h2>Device</h2><table class='facts'>{rows}</table>"]
    if plan:
        parts.append("<h2>Upkeep</h2><table><tr><th>What</th><th>How often</th><th>Last done</th><th>Next due</th></tr>"
                     f"{plan}</table>")
    parts.append("<h2>History</h2>" + (f"<table><tr><th>Date</th><th>What</th><th>Details</th><th>Cost</th></tr>{hist}"
                                       "</table>" if hist else "<p class='sub'>Nothing logged yet.</p>"))
    if docs:
        parts.append(f"<h2>Papers on file</h2><p>{docs}</p>")
    if dev.get("notes"):
        parts.append(f"<h2>Notes</h2><p>{_e(dev['notes'])}</p>")
    parts.append(f"<footer>Made with ZonTijd on {today:%-d %b %Y}. Installer: please give the owner the date and "
                 "what you did, so the next service is planned from it.</footer>")
    return ("<!doctype html><html lang='en'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'><meta name='robots' content='noindex'>"
            f"<title>Service sheet · {_e(dev.get('name'))}</title><style>{SHEET_CSS}</style></head>"
            f"<body><main>{''.join(parts)}</main></body></html>")


# ---------------------------------------------------------------- command line

def main(argv: list[str]) -> int:
    if argv[:1] == ["scan"]:
        print("Checking your systems ...")
        added, updated = scan_and_save()
        print(f"Done: {added} new, {updated} updated. See http://<phone>:8765/vault")
        return 0
    data = load()
    today = date.today()
    if not data["devices"]:
        print("The vault is empty. Run: python vault.py scan")
        return 0
    for d in data["devices"]:
        st = status(d, today)
        end = f"warranty until {st['warranty_end']}" if st["warranty_end"] else "no purchase date"
        svc = f", service {st['next_service']}" if st["next_service"] else ""
        print(f"- {d.get('name')} ({d.get('model') or '?'}): {end}{svc}")
    for _, text in reminders(data, today, {}):
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
