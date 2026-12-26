#!/usr/bin/env python3
"""ZonTijd Plus Live: set up this old Android phone (Termux) or Raspberry Pi. Run it with: sh ~/zontijd/start.sh

It asks four things, tests each one straight away and stops with a plain fix if something is wrong:
  1. your personal link from zontijd.nl/plus/mijn/ (Plus Live subscription)
  2. your P1 reader (it looks for it on your Wi-Fi)
  3. your town and solar panels (for tomorrow's sun forecast)
  4. your contract (dynamic, or fixed / day-night prices)
Then it saves the settings in ~/.zontijd-env, makes ZonTijd start by itself (Termux:Boot on a phone,
a systemd service on a Pi), sends a test message to your phone and runs the check.
Run it again any time to change an answer; Enter keeps the current one.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ENV = os.path.expanduser("~/.zontijd-env")
LOG = os.path.expanduser("~/zontijd-live.log")
UA = {"User-Agent": "zontijd-live/1.0"}
LANG = "nl"


def T(nl: str, en: str) -> str:
    return en if LANG == "en" else nl


def is_termux() -> bool:
    return "com.termux" in os.environ.get("PREFIX", "") or os.path.isdir("/data/data/com.termux")


def read_env(path: str = ENV) -> dict:
    out = {}
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                k, _, v = line.strip().partition("=")
                if k and not k.startswith("#"):
                    out[k] = v
    except OSError:
        pass
    return out


def write_env(updates: dict, path: str = ENV) -> None:
    """Change only our keys; keep every other line as it was."""
    lines, seen = [], set()
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                k = line.split("=", 1)[0].strip()
                if k in updates:
                    seen.add(k)
                    if updates[k] is not None:
                        lines.append(f"{k}={updates[k]}\n")
                else:
                    lines.append(line if line.endswith("\n") else line + "\n")
    except OSError:
        pass
    lines += [f"{k}={v}\n" for k, v in updates.items() if k not in seen and v is not None]
    old = os.umask(0o077)
    try:
        with open(path, "w", encoding="utf-8") as fh:
            fh.writelines(lines)
    finally:
        os.umask(old)


def ask(question: str, current: str = "") -> str:
    shown = f" [{current}]" if current else ""
    try:
        got = input(f"{question}{shown}: ").strip()
    except EOFError:
        got = ""
    return got or current


def stop(msg: str) -> None:
    print("❌ " + msg)
    print(T("Los het op en start opnieuw: sh ~/zontijd/start.sh", "Fix it and start again: sh ~/zontijd/start.sh"))
    sys.exit(1)


# ---------------------------------------------------------------- the four questions

def step_link(cur: dict) -> dict:
    import licence
    print(T("\n1/4 Je persoonlijke link", "\n1/4 Your personal link"))
    print(T("   Staat op zontijd.nl/plus/mijn/ en in je welkomstmail. Plak de hele link.",
            "   It's on zontijd.nl/plus/mijn/ and in your welcome email. Paste the whole link."))
    link = ask(T("   Link", "   Link"), cur.get("PLUS_LINK", ""))
    token = licence.token_from(link)
    if len(token) < 20:
        stop(T("Dat lijkt geen persoonlijke link. Kopieer hem opnieuw van zontijd.nl/plus/mijn/.",
               "That doesn't look like a personal link. Copy it again from zontijd.nl/plus/mijn/."))
    try:
        base = licence.api_base()
        me = licence.ask(token, base, device=False)
    except Exception as exc:
        stop(T(f"Geen verbinding met ZonTijd Plus ({exc}). Staat wifi aan?", f"Can't reach ZonTijd Plus ({exc}). Is Wi-Fi on?"))
    if me.get("status") == "unknown_link":
        stop(T("Deze link kennen we niet (verlopen of oud). Open zontijd.nl/plus/mijn/ en vraag een nieuwe link aan.",
               "We don't know this link (expired or old). Open zontijd.nl/plus/mijn/ and ask for a new link."))
    if me.get("status") != "active":
        stop(T("Je abonnement is niet actief. Kijk op zontijd.nl/plus/mijn/.", "Your subscription isn't active. See zontijd.nl/plus/mijn/."))
    if me.get("plan") != "live":
        stop(T("Je hebt Plus, niet Plus Live. Plus werkt zonder dit apparaat; Plus Live kies je op zontijd.nl/plus/meter/.",
               "You have Plus, not Plus Live. Plus works without this device; choose Plus Live on zontijd.nl/plus/meter/."))
    print("   ✅ " + T("Plus Live is actief.", "Plus Live is active."))
    return {"PLUS_LINK": token, "PLUS_API": base, "NTFY_TOPIC": me.get("topic") or cur.get("NTFY_TOPIC")}


def step_reader(cur: dict) -> dict:
    import find_reader
    import p1
    print(T("\n2/4 Je P1-meterlezer", "\n2/4 Your P1 meter reader"))
    host, kind = cur.get("P1_HOST", ""), cur.get("P1_TYPE", "")
    print(T("   Zoeken op je wifi (10-20 seconden) ...", "   Searching your Wi-Fi (10-20 seconds) ..."))
    found = find_reader.scan()
    if len(found) == 1:
        host, kind, label = found[0]
        print(f"   {T('Gevonden', 'Found')}: {label} {T('op', 'at')} {host}")
    elif found:
        for i, (addr, k, label) in enumerate(found, 1):
            print(f"   {i}. {label} {T('op', 'at')} {addr}")
        pick = ask(T("   Welke? (nummer)", "   Which one? (number)"), "1")
        try:
            host, kind, _ = found[int(pick) - 1]
        except (ValueError, IndexError):
            stop(T("Kies een nummer uit de lijst.", "Pick a number from the list."))
    else:
        print(T("   Niets gevonden. Typ het adres uit de app van je lezer of je router (bijv. 192.168.1.40).",
                "   Nothing found. Type the address from your reader's app or your router (e.g. 192.168.1.40)."))
        host = ask(T("   Adres", "   Address"), host)
        kind = ask(T("   Soort: homewizard, esphome of dsmr", "   Type: homewizard, esphome or dsmr"), kind or "esphome")
    if not host:
        stop(T("Zonder lezer kan ZonTijd Live niet werken. Zie 'Lezer niet gevonden' in de gids.",
               "Live can't work without a reader. See 'Reader not found' in the guide."))
    os.environ["P1_TYPE"] = kind
    try:
        d = p1.read(host, kind)
        print(f"   ✅ {T('Werkt: nu', 'Works: now')} {d['active_power_w']:.0f} W ({T('negatief = je levert terug', 'negative = sending back')})")
    except Exception as exc:
        hint = {"esphome": T("Staat 'web_server:' in de ESPHome-instellingen van je lezer?", "Does your reader's ESPHome config have 'web_server:'?"),
                "homewizard": T("Zet 'Lokale API' aan in de HomeWizard Energy-app (Instellingen > Meters).", "Turn on 'Local API' in the HomeWizard Energy app (Settings > Meters)."),
                "dsmr": T("Staat de stream-server aan op poort 8088?", "Is the stream server on port 8088?")}.get(kind, "")
        stop(T(f"De lezer op {host} antwoordt niet goed ({exc}). {hint}", f"The reader at {host} doesn't answer properly ({exc}). {hint}"))
    return {"P1_HOST": host, "P1_TYPE": kind}


def geocode(place: str) -> tuple[float, float, str] | None:
    q = urllib.parse.urlencode({"name": place, "count": 1, "language": LANG, "countryCode": "NL"})
    with urllib.request.urlopen(urllib.request.Request(f"https://geocoding-api.open-meteo.com/v1/search?{q}", headers=UA), timeout=20) as r:
        res = (json.load(r).get("results") or [None])[0]
    return (round(res["latitude"], 2), round(res["longitude"], 2), res.get("name", place)) if res else None


def step_place(cur: dict) -> dict:
    print(T("\n3/4 Je woonplaats en zonnepanelen (voor de zonverwachting)", "\n3/4 Your town and solar panels (for the sun forecast)"))
    out = {}
    place = ask(T("   Woonplaats", "   Town"), "")
    if place:
        try:
            got = geocode(place)
        except Exception:
            got = None
        if not got:
            stop(T("Die plaats vinden we niet. Probeer de dichtstbijzijnde grotere plaats.", "We can't find that place. Try the nearest bigger town."))
        out["LAT"], out["LON"] = str(got[0]), str(got[1])      # rounded to ~1 km; stays on this device
        print(f"   ✅ {got[2]}")
    elif not cur.get("LAT"):
        stop(T("Vul je woonplaats in.", "Type your town."))
    kwp = ask(T("   Zonnepanelen in kWp (0 = geen; aantal panelen × 0,4 is een goede gok)",
                "   Solar panels in kWp (0 = none; number of panels × 0.4 is a good guess)"), cur.get("KWP", "0")).replace(",", ".")
    try:
        float(kwp)
    except ValueError:
        stop(T("Typ een getal, bijv. 4.2", "Type a number, e.g. 4.2"))
    out["KWP"] = kwp
    return out


def step_contract(cur: dict) -> dict:
    print(T("\n4/4 Je stroomcontract", "\n4/4 Your electricity contract"))
    print(T("   1 = dynamisch (prijs per uur)   2 = vast of dal/piek", "   1 = dynamic (hourly price)   2 = fixed or day/night"))
    was = "2" if cur.get("FIXED_RATES") else "1"
    kind = ask(T("   Keuze", "   Choice"), was)
    if kind == "1":
        return {"DYNAMIC_FROM": "2000-01-01", "FIXED_RATES": None}
    high = ask(T("   Normaal tarief per kWh, incl. alles (bijv. 0.27)", "   Normal rate per kWh, all-in (e.g. 0.27)"), "").replace(",", ".")
    low = ask(T("   Daltarief per kWh (Enter = geen dal)", "   Off-peak rate per kWh (Enter = none)"), "").replace(",", ".")
    try:
        h = float(high)
        rates = f"0-7={float(low)},23-24={float(low)},*={h}" if low else f"*={h}"
    except ValueError:
        stop(T("Typ prijzen als getal, bijv. 0.27", "Type prices as a number, e.g. 0.27"))
    return {"DYNAMIC_FROM": "2099-01-01", "FIXED_RATES": rates}


# ---------------------------------------------------------------- start by itself

def autostart_termux(py: str) -> None:
    boot = os.path.expanduser("~/.termux/boot")
    os.makedirs(boot, exist_ok=True)
    path = os.path.join(boot, "zontijd.sh")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("#!/data/data/com.termux/files/usr/bin/sh\n"
                 "# ZonTijd Live: starts after every reboot (Termux:Boot). Settings: ~/.zontijd-env\n"
                 "termux-wake-lock\n"
                 "cd ~/zontijd && git pull -q\n"
                 f"while true; do {py} live_surplus.py >> ~/zontijd-live.log 2>&1; sleep 60; done\n")
    os.chmod(path, 0o755)
    subprocess.run("pkill -f boot/zontijd.sh; pkill -f live_surplus.py", shell=True, stderr=subprocess.DEVNULL)
    subprocess.Popen(["sh", path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def autostart_pi(py: str) -> None:
    user = os.environ.get("USER") or os.getlogin()
    unit = f"""[Unit]
Description=ZonTijd Live
Wants=network-online.target
After=network-online.target

[Service]
User={user}
WorkingDirectory={HERE}
ExecStartPre=-/usr/bin/git -C {HERE} pull -q
ExecStart={py} {HERE}/live_surplus.py
Restart=always
RestartSec=60
StandardOutput=append:{LOG}
StandardError=append:{LOG}

[Install]
WantedBy=multi-user.target
"""
    print(T("   Je Pi vraagt mogelijk om je wachtwoord (sudo).", "   Your Pi may ask for your password (sudo)."))
    res = subprocess.run(["sudo", "tee", "/etc/systemd/system/zontijd.service"], input=unit, text=True, stdout=subprocess.DEVNULL)
    if res.returncode:
        stop(T("Kon de dienst niet aanmaken (sudo).", "Couldn't create the service (sudo)."))
    for cmd in (["sudo", "systemctl", "daemon-reload"], ["sudo", "systemctl", "enable", "zontijd"],
                ["sudo", "systemctl", "restart", "zontijd"]):
        subprocess.run(cmd, check=False)


def send_test(topic: str) -> bool:
    body = {"topic": topic, "title": "ZonTijd Live",
            "message": T("👋 ZonTijd Live is ingesteld op dit apparaat. Dit is een testbericht.",
                         "👋 ZonTijd Live is set up on this device. This is a test message."), "tags": ["sunny"]}
    try:
        req = urllib.request.Request("https://ntfy.sh/", data=json.dumps(body).encode(), method="POST",
                                     headers={**UA, "Content-Type": "application/json"})
        urllib.request.urlopen(req, timeout=20).read()
        return True
    except Exception:
        return False


def main() -> int:
    global LANG
    sys.path.insert(0, HERE)
    os.chdir(HERE)
    cur = read_env()
    LANG = "en" if ask("Taal / Language: nl or en", cur.get("LANGUAGE", "nl")).lower().startswith("en") else "nl"
    where = "Android (Termux)" if is_termux() else "Raspberry Pi / Linux"
    print(T(f"ZonTijd Plus Live instellen op: {where}", f"Setting up ZonTijd Plus Live on: {where}"))
    new = {"LANGUAGE": LANG}
    new.update(step_link(cur))
    new.update(step_reader(cur))
    new.update(step_place(cur))
    new.update(step_contract(cur))
    new.update({"PLAN_BACKUP_HOUR": cur.get("PLAN_BACKUP_HOUR", "14"), "AUTO_UPDATE": cur.get("AUTO_UPDATE", "on")})
    write_env(new)
    print(T("\nOpgeslagen in ~/.zontijd-env. Automatisch starten instellen ...", "\nSaved in ~/.zontijd-env. Setting up auto-start ..."))
    py = shutil.which("python3") or shutil.which("python") or sys.executable
    autostart_termux(py) if is_termux() else autostart_pi(py)
    ok = send_test(new["NTFY_TOPIC"])
    print(("   ✅ " if ok else "   ⚠️ ") + T(f"Testbericht gestuurd naar ntfy-onderwerp {new['NTFY_TOPIC']}. Zie je het niet? Abonneer je in de ntfy-app op dat onderwerp.",
                                         f"Test message sent to ntfy topic {new['NTFY_TOPIC']}. Don't see it? Subscribe to that topic in the ntfy app."))
    print(T("\nKlaar. Nu controleren we alles (wacht ~30 seconden):", "\nDone. Now checking everything (wait ~30 seconds):"))
    subprocess.run(["sleep", "20"])
    return subprocess.run([py, os.path.join(HERE, "check.py")]).returncode


if __name__ == "__main__":
    sys.exit(main())
