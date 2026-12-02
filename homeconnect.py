#!/usr/bin/env python3
"""Home Connect (Bosch, Siemens, Neff, Gaggenau) appliances in ZonTijd.

Read-only: ZonTijd watches your Wi-Fi appliances but never starts or changes them.

What it does (inside live_surplus.py on the phone):
- Dishwasher: when you press Remote Start (it's loaded and waiting), it tells you the cheapest
  time to start in the next hours, and how long a delay to set.
- Every program it sees (dishwasher, oven, coffee machine, ...) is logged with its start and end
  time, and an energy estimate from the P1 meter (the jump in your home's power while it ran).
  The log is ~/zontijd-appliances.csv; the weekly summary uses it.
- Useful appliance alarms are forwarded: fridge/freezer door open, freezer too warm,
  dishwasher salt or rinse aid nearly empty.

Login: a free developer account at developer.home-connect.com gives a Client ID. Then
`sh ~/zontijd/setup_homeconnect.sh` logs you in once (device flow) and keeps the tokens
in ~/.zontijd-homeconnect, readable only by you.

Test by hand:  python homeconnect.py        (lists your appliances and their status)
"""

from __future__ import annotations

import csv
import json
import os
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timedelta

API = "https://api.home-connect.com"
SCOPE = "IdentifyAppliance Monitor"           # read-only
TOKEN_FILE = os.path.expanduser("~/.zontijd-homeconnect")
RUN_LOG = os.path.expanduser("~/zontijd-appliances.csv")
UA = {"User-Agent": "ZonTijd/1.0", "Accept-Language": "en-GB"}
JSON = "application/vnd.bsh.sdk.v1+json"

OP = "BSH.Common.Status.OperationState"
DOOR = "BSH.Common.Status.DoorState"
REMOTE_START = "BSH.Common.Status.RemoteControlStartAllowed"
ACTIVE = "BSH.Common.Root.ActiveProgram"
SELECTED = "BSH.Common.Root.SelectedProgram"
RUNNING = {"Run", "Pause", "ActionRequired"}

EMOJI = {"Dishwasher": "🍽️", "Washer": "👕", "Dryer": "🌀", "WasherDryer": "👕", "Oven": "🔥",
         "CoffeeMaker": "☕", "FridgeFreezer": "🧊", "Refrigerator": "🧊", "Freezer": "🧊", "Hob": "🍳"}
ALARMS = {   # event key -> text; only sent when the event becomes "Present"
    "Refrigeration.FridgeFreezer.Event.DoorAlarmRefrigerator": "🚪 The fridge door is open.",
    "Refrigeration.FridgeFreezer.Event.DoorAlarmFreezer": "🚪 The freezer door is open.",
    "Refrigeration.FridgeFreezer.Event.TemperatureAlarmFreezer": "🌡️ The freezer is too warm. Check the door.",
    "Refrigeration.Common.Event.Fridge.DoorAlarm": "🚪 The fridge door is open.",
    "Refrigeration.Common.Event.Freezer.DoorAlarm": "🚪 The freezer door is open.",
    "Refrigeration.Common.Event.Freezer.TemperatureAlarm": "🌡️ The freezer is too warm. Check the door.",
    "Dishcare.Dishwasher.Event.SaltNearlyEmpty": "🧂 Dishwasher salt is nearly empty.",
    "Dishcare.Dishwasher.Event.RinseAidNearlyEmpty": "💧 Dishwasher rinse aid is nearly empty.",
}
ALARM_REPEAT_S = 6 * 3600
ADVICE_REPEAT_S = 2 * 3600
MAX_APPLIANCE_W = 3500     # a bigger jump means something else (the car) switched on too


def short(value) -> str:
    """'BSH.Common.EnumType.OperationState.Run' -> 'Run'."""
    return str(value).rsplit(".", 1)[-1] if value is not None else ""


def program_name(key) -> str:
    """'Dishcare.Dishwasher.Program.Eco50' -> 'Eco50'."""
    return short(key) if key else ""


class HCError(Exception):
    def __init__(self, status: int, text: str, retry_after: float = 0):
        super().__init__(f"Home Connect {status}: {text[:200]}")
        self.status, self.retry_after = status, retry_after


# ---------------------------------------------------------------- login and API

def load_tokens(path: str = TOKEN_FILE) -> dict | None:
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if data.get("client_id") and data.get("refresh_token") else None
    except (OSError, ValueError):
        return None


def save_tokens(data: dict, path: str = TOKEN_FILE) -> None:
    tmp = path + ".tmp"
    old = os.umask(0o077)
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh)
        os.replace(tmp, path)
    finally:
        os.umask(old)


def _post_form(path: str, form: dict) -> dict:
    req = urllib.request.Request(f"{API}{path}", data=urllib.parse.urlencode(form).encode(),
                                 headers={**UA, "Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")
        try:
            return {"error": json.loads(body).get("error", body), "status": exc.code}
        except ValueError:
            raise HCError(exc.code, body) from None


def device_login(client_id: str, client_secret: str = "", out=print) -> dict:
    """One-time login: shows a link and code to approve in the browser, then waits for it."""
    d = _post_form("/security/oauth/device_authorization", {"client_id": client_id, "scope": SCOPE})
    if "device_code" not in d:
        raise HCError(d.get("status", 400), str(d.get("error", d)))
    link = d.get("verification_uri_complete") or d["verification_uri"]
    out(f"\n1. Open this link on your phone:\n   {link}")
    out(f"2. Log in with your Home Connect app account and approve. Code: {d['user_code']}\n")
    out("Waiting for you to approve ...")
    interval = int(d.get("interval", 5))
    deadline = time.time() + int(d.get("expires_in", 600))
    while time.time() < deadline:
        time.sleep(interval)
        form = {"grant_type": "device_code", "device_code": d["device_code"], "client_id": client_id}
        if client_secret:
            form["client_secret"] = client_secret
        tok = _post_form("/security/oauth/token", form)
        if "access_token" in tok:
            data = {"client_id": client_id, "client_secret": client_secret,
                    "access_token": tok["access_token"], "refresh_token": tok.get("refresh_token", ""),
                    "expires_at": time.time() + float(tok.get("expires_in", 86400)) - 300}
            save_tokens(data)
            return data
        err = tok.get("error", "")
        if err == "slow_down":
            interval += 5
        elif err != "authorization_pending":
            raise HCError(tok.get("status", 400), str(err))
    raise HCError(408, "the link expired before it was approved; run setup again")


class HomeConnect:
    def __init__(self, tokens: dict, save=save_tokens, load=load_tokens):
        self.t, self._save, self._load = dict(tokens), save, load

    def _refresh(self) -> None:
        # The check script and the live script share the token file: use a newer token if the other made one.
        disk = self._load() or {}
        if disk.get("refresh_token") and float(disk.get("expires_at", 0)) > max(time.time(), float(self.t.get("expires_at", 0))):
            self.t.update(disk)
            return
        if disk.get("refresh_token") and disk["refresh_token"] != self.t["refresh_token"]:
            self.t.update(disk)
        form = {"grant_type": "refresh_token", "refresh_token": self.t["refresh_token"]}
        if self.t.get("client_secret"):
            form["client_secret"] = self.t["client_secret"]
        tok = _post_form("/security/oauth/token", form)
        if "access_token" not in tok:
            raise HCError(tok.get("status", 401), f"login expired ({tok.get('error')}); "
                          "run sh ~/zontijd/setup_homeconnect.sh again")
        self.t["access_token"] = tok["access_token"]
        self.t["refresh_token"] = tok.get("refresh_token") or self.t["refresh_token"]
        self.t["expires_at"] = time.time() + float(tok.get("expires_in", 86400)) - 300
        self._save(self.t)

    def _headers(self, accept: str = JSON) -> dict:
        if not self.t.get("access_token") or time.time() > float(self.t.get("expires_at", 0)):
            self._refresh()
        return {**UA, "Accept": accept, "Authorization": f"Bearer {self.t['access_token']}"}

    def get(self, path: str) -> dict:
        req = urllib.request.Request(f"{API}/api{path}", headers=self._headers())
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.load(resp).get("data", {})
        except urllib.error.HTTPError as exc:
            raise HCError(exc.code, exc.read().decode(errors="replace"),
                          float(exc.headers.get("Retry-After") or 0)) from None

    def appliances(self) -> list[dict]:
        return self.get("/homeappliances").get("homeappliances", [])

    def status(self, ha_id: str) -> list[dict]:
        return self.get(f"/homeappliances/{urllib.parse.quote(ha_id)}/status").get("status", [])

    def snapshot(self) -> list[dict]:
        """All appliances, with current status for the connected ones (1 + N calls)."""
        apps = self.appliances()
        for a in apps:
            a["status"] = []
            if a.get("connected"):
                try:
                    a["status"] = self.status(a["haId"])
                except HCError as exc:
                    if exc.status == 429:
                        raise
        return apps

    def events(self):
        """Live events for all appliances: yields (event, haId, items). Blocks; one connection, no polling."""
        req = urllib.request.Request(f"{API}/api/homeappliances/events",
                                     headers=self._headers("text/event-stream"))
        try:
            resp = urllib.request.urlopen(req, timeout=180)   # Home Connect sends KEEP-ALIVE every 55 s
        except urllib.error.HTTPError as exc:
            raise HCError(exc.code, exc.read().decode(errors="replace"),
                          float(exc.headers.get("Retry-After") or 0)) from None
        with resp:
            ev, data, ha = "", [], ""
            for raw in resp:
                line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                if not line:
                    if ev:
                        yield ev, ha, parse_items("\n".join(data))
                    ev, data, ha = "", [], ""
                    continue
                if line.startswith(":"):
                    continue
                key, _, val = line.partition(":")
                val = val[1:] if val.startswith(" ") else val
                if key == "event":
                    ev = val
                elif key == "data":
                    data.append(val)
                elif key == "id":
                    ha = val


def stream(client: HomeConnect, put, log=print, sleep=time.sleep) -> None:
    """Background thread: puts ("snapshot", "", appliances) and (event, haId, items) tuples. Never returns."""
    backoff, last_snap = 60.0, -1e9
    while True:
        wait = None
        try:
            if time.monotonic() - last_snap > 1800:
                put(("snapshot", "", client.snapshot()))
                last_snap = time.monotonic()
            for ev, ha, items in client.events():
                put((ev, ha, items))
                backoff = 60.0
        except HCError as exc:
            log(f"{datetime.now():%H:%M} Home Connect: {exc}")
            if exc.status == 429:      # 1000 calls a day; it says when to come back
                wait = max(exc.retry_after, 900.0)
            elif exc.status in (400, 401, 403):
                wait = 3600.0
        except Exception as exc:       # Wi-Fi hiccup, stream closed
            log(f"{datetime.now():%H:%M} Home Connect stream: {exc}")
        sleep(wait or backoff)
        if wait is None:
            backoff = min(backoff * 2, 1800.0)


def parse_items(data: str) -> list[dict]:
    if not data.strip():
        return []
    try:
        return json.loads(data).get("items", [])
    except (ValueError, AttributeError):
        return []


# ---------------------------------------------------------------- run log

def log_run(row: dict, path: str = RUN_LOG) -> None:
    new = not os.path.exists(path)
    with open(path, "a", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        if new:
            w.writerow(["start", "end", "appliance", "type", "program", "kwh", "cost"])
        w.writerow([row["start"].isoformat(timespec="minutes"), row["end"].isoformat(timespec="minutes"),
                    row["name"], row["type"], row["program"],
                    "" if row["kwh"] is None else f"{row['kwh']:.3f}",
                    "" if row["cost"] is None else f"{row['cost']:.3f}"])


def read_runs(path: str = RUN_LOG) -> list[dict]:
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            try:
                out.append({"start": datetime.fromisoformat(r["start"]), "end": datetime.fromisoformat(r["end"]),
                            "name": r["appliance"], "type": r["type"], "program": r["program"],
                            "kwh": float(r["kwh"]) if r["kwh"] else None,
                            "cost": float(r["cost"]) if r["cost"] else None})
            except (KeyError, ValueError):
                continue
    return out


def typical_kwh(runs: list[dict], app_type: str, default: float) -> float:
    """Median measured energy of the last 10 runs of this type; `default` until there are 3."""
    vals = [r["kwh"] for r in runs if r["type"] == app_type and r["kwh"]][-10:]
    return round(statistics.median(vals), 2) if len(vals) >= 3 else default


# ---------------------------------------------------------------- live tracking

@dataclass
class App:
    ha: str
    name: str
    type: str
    connected: bool = True
    state: str = ""
    door: str = ""
    remote: bool = False
    program: str = ""
    run_start: datetime | None = None
    baseline: float = 0.0
    baseline_known: bool = False
    wh: float = 0.0
    cost: float = 0.0
    priced: bool = True
    mixed: bool = False
    last_t: datetime | None = None
    last_advice: float = -1e9
    alarms: dict = field(default_factory=dict)


class Tracker:
    """Turns Home Connect events and power readings into messages and run-log rows. No network here.

    advise(app, now) -> text or None    called when the dishwasher is ready for Remote Start
    price_at(now) -> €/kWh or None      all-in price for the run cost estimate
    log(row)                            stores a finished run
    """

    def __init__(self, advise, price_at, log=log_run, done_messages: bool = True):
        self.apps: dict[str, App] = {}
        self.advise, self.price_at, self.log = advise, price_at, log
        self.done_messages = done_messages
        self.recent: list[tuple[datetime, float]] = []

    # appliances
    def load(self, snapshot: list[dict], now: datetime) -> list[str]:
        msgs = []
        for a in snapshot:
            app = self.apps.get(a["haId"])
            if not app:
                app = self.apps[a["haId"]] = App(a["haId"], a.get("name") or a.get("type", "Appliance"),
                                                 a.get("type", ""))
            app.connected = bool(a.get("connected"))
            msgs += self.apply(a["haId"], a.get("status", []), now, quiet_advice=True)
        return msgs

    def busy(self) -> bool:
        return any(a.run_start for a in self.apps.values())

    def event(self, kind: str, ha: str, items: list[dict], now: datetime) -> list[str]:
        app = self.apps.get(ha)
        if kind in ("CONNECTED", "PAIRED"):
            if app:
                app.connected = True
            return []
        if kind in ("DISCONNECTED", "DEPAIRED"):
            if app:
                app.connected = False
            return []
        if kind in ("STATUS", "NOTIFY", "EVENT"):
            return self.apply(ha, items, now)
        return []

    def apply(self, ha: str, items: list[dict], now: datetime, quiet_advice: bool = False) -> list[str]:
        app = self.apps.get(ha)
        if not app:
            app = self.apps[ha] = App(ha, "Appliance", ha.split("-")[1] if ha.count("-") >= 2 else "")
        msgs: list[str] = []
        arm = False
        for it in items:
            key, val = it.get("key", ""), it.get("value")
            if key == OP:
                msgs += self._state(app, short(val), now)
            elif key == DOOR:
                app.door = short(val)
            elif key == REMOTE_START:
                if bool(val) and not app.remote:
                    arm = True
                app.remote = bool(val)
            elif key in (ACTIVE, SELECTED) and val:
                app.program = program_name(val)
            elif key in ALARMS:
                if short(val) == "Present" and time.monotonic() - app.alarms.get(key, -1e9) > ALARM_REPEAT_S:
                    app.alarms[key] = time.monotonic()
                    msgs.append(ALARMS[key])
        if (arm and not quiet_advice and app.type == "Dishwasher" and app.state not in RUNNING
                and app.state != "DelayedStart" and time.monotonic() - app.last_advice > ADVICE_REPEAT_S):
            app.last_advice = time.monotonic()
            text = self.advise(app, now)
            if text:
                msgs.append(text)
        return msgs

    def _state(self, app: App, new: str, now: datetime) -> list[str]:
        old, app.state = app.state, new
        if new in RUNNING and app.run_start is None:
            app.run_start, app.wh, app.cost, app.priced, app.mixed, app.last_t = now, 0.0, 0.0, True, False, now
            recent = [w for t, w in self.recent if (now - t).total_seconds() <= 600]
            app.baseline = statistics.median(recent) if recent else 0.0
            app.baseline_known = bool(recent)
            return []
        if app.run_start is not None and new not in RUNNING:
            return self._finish(app, now)
        return []

    def _finish(self, app: App, now: datetime) -> list[str]:
        start, app.run_start = app.run_start, None
        minutes = (now - start).total_seconds() / 60
        if minutes < 3:
            return []
        good = app.baseline_known and not app.mixed and app.wh >= 50
        kwh = app.wh / 1000 if good else None
        cost = app.cost if good and app.priced else None
        self.log({"start": start, "end": now, "name": app.name, "type": app.type, "program": app.program,
                  "kwh": kwh, "cost": cost})
        if not self.done_messages or app.type not in ("Dishwasher", "Washer", "Dryer", "WasherDryer"):
            return []
        when = f"{app.program}, " if app.program else ""
        what = f"{EMOJI.get(app.type, '✅')} {app.name} finished ({when}{start:%H:%M}–{now:%H:%M})"
        if kwh is not None:
            what += f": about {kwh:.1f} kWh" + (f" ≈ €{cost:.2f}" if cost is not None else "")
        return [what + "."]

    def power(self, watts: float, now: datetime) -> None:
        """Home consumption (or net P1 power) reading, every poll."""
        self.recent.append((now, watts))
        self.recent = [(t, w) for t, w in self.recent if (now - t).total_seconds() <= 600]
        for app in self.apps.values():
            if app.run_start is None:
                continue
            if app.last_t is not None:
                hours = (now - app.last_t).total_seconds() / 3600
                if 0 < hours <= 0.25:
                    extra = watts - app.baseline
                    if extra > MAX_APPLIANCE_W:
                        app.mixed = True
                    wh = max(0.0, extra) * hours
                    app.wh += wh
                    price = self.price_at(now)
                    if price is None:
                        app.priced = False
                    else:
                        app.cost += wh / 1000 * price
            app.last_t = now


# ---------------------------------------------------------------- dishwasher advice

def advice_text(name: str, now: datetime, prices: dict, import_price, hours: int, kwh: float,
                within_h: int = 16, plan: list[tuple[datetime, float]] | None = None,
                min_saving: float = 0.05) -> str | None:
    """Cheapest start in the next `within_h` hours vs starting now.

    prices: hourly market prices (keys: local hour starts); import_price(market) -> €/kWh all-in.
    plan: (start, cost) from the daily plan, which also counts expected solar.
    """
    kw = kwh / hours

    def cost_from(start: datetime) -> float | None:
        total, t, left = 0.0, start, float(hours)
        while left > 1e-9:
            h = t.replace(minute=0, second=0, microsecond=0)
            if h not in prices:
                return None
            part = min(left, 1 - (t - h).total_seconds() / 3600)
            total += kw * part * import_price(prices[h])
            t, left = h + timedelta(hours=1), left - part
        return total

    now_cost = cost_from(now)
    if now_cost is None:
        return None
    options: list[tuple[float, datetime, bool]] = [(now_cost, now, False)]
    h = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    while h <= now + timedelta(hours=within_h):
        c = cost_from(h)
        if c is not None:
            options.append((c, h, False))
        h += timedelta(hours=1)
    for start, cost in plan or []:
        if now < start <= now + timedelta(hours=within_h):
            options.append((cost, start, True))
    best_cost, best, solar = min(options, key=lambda o: (round(o[0], 4), o[1]))
    saving = now_cost - best_cost
    emoji = EMOJI.get("Dishwasher")
    if best == now or saving < min_saving:
        return f"{emoji} {name} is ready. Starting now is fine: waiting saves less than €{min_saving:.2f}."
    delay = max(1, round((best - now).total_seconds() / 3600))
    day = "tomorrow " if best.date() > now.date() and best.hour >= 6 else ""
    why = "with your solar" if solar else "cheaper power"
    end = best + timedelta(hours=hours)
    return (f"{emoji} {name} is ready. Best start: {day}{best:%H:%M} ({why}, saves about €{saving:.2f} "
            f"vs now). Set the delay timer to start in {delay} h, so it's done around {end:%H:%M}.")


def plan_starts(store: dict, now: datetime, name: str = "Dishwasher") -> list[tuple[datetime, float]]:
    """(start, cost) for this appliance from the stored daily plans for today and tomorrow."""
    out = []
    for d in (now.date(), now.date() + timedelta(days=1)):
        app = store.get("plans", {}).get(d.isoformat(), {}).get("apps", {}).get(name)
        if app:
            hh, mm = (int(x) for x in app["start"].split(":"))
            out.append((datetime(d.year, d.month, d.day, hh, mm, tzinfo=now.tzinfo), float(app["cost"])))
    return out


# ---------------------------------------------------------------- summaries

def week_lines(runs: list[dict], start: datetime, end: datetime, bands: dict | None = None) -> list[str]:
    """One line per appliance type that ran in start..end."""
    by: dict[str, list[dict]] = {}
    for r in runs:
        if start <= r["start"] <= end:
            by.setdefault(r["type"] or r["name"], []).append(r)
    lines = []
    for typ, rs in sorted(by.items(), key=lambda kv: -sum(r["kwh"] or 0 for r in kv[1])):
        n = len(rs)
        line = f"{EMOJI.get(typ, '🔌')} {rs[0]['name']}: {n} run{'s' if n != 1 else ''}"
        measured = [r for r in rs if r["kwh"]]
        if measured:
            kwh = sum(r["kwh"] for r in measured) * n / len(measured)
            line += f", ~{kwh:.1f} kWh"
            costs = [r["cost"] for r in measured if r["cost"] is not None]
            if costs:
                line += f" ≈ €{sum(costs) * n / len(costs):.2f}"
        if bands:
            cheap = sum(1 for r in rs if bands.get(r["start"].replace(minute=0, second=0, microsecond=0)) == "cheap")
            line += f", {cheap} in cheap hours"
        lines.append(line)
    return lines


def runs_kwh(runs: list[dict], start: datetime, end: datetime) -> dict[str, tuple[str, float]]:
    """type -> (name, kWh) for the period; runs without a measurement count at the measured average."""
    by: dict[str, list[dict]] = {}
    for r in runs:
        if start <= r["start"] <= end:
            by.setdefault(r["type"] or r["name"], []).append(r)
    out = {}
    for typ, rs in by.items():
        measured = [r["kwh"] for r in rs if r["kwh"]]
        if measured:
            out[typ] = (rs[0]["name"], sum(measured) * len(rs) / len(measured))
    return out


# ---------------------------------------------------------------- by hand

def main() -> int:
    tokens = load_tokens()
    if not tokens:
        print("Not logged in. Run: sh ~/zontijd/setup_homeconnect.sh")
        return 1
    hc = HomeConnect(tokens)
    apps = hc.snapshot()
    if not apps:
        print("Logged in, but no appliances found. Add them in the Home Connect app first.")
        return 1
    for a in apps:
        st = {short(s["key"]): s.get("value") for s in a.get("status", [])}
        if a.get("connected"):
            extra = f"{short(st.get('OperationState')) or 'on'}"
            if "RemoteControlStartAllowed" in st:
                extra += f", Remote Start {'on' if st['RemoteControlStartAllowed'] else 'off'}"
            print(f"   OK: {a.get('brand', '')} {a.get('name') or a.get('type')} ({a.get('type')}): {extra}")
        else:
            print(f"   OFFLINE: {a.get('name') or a.get('type')} ({a.get('type')}). "
                  "Reconnect it to Wi-Fi in the Home Connect app.")
    return 0


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "login":
        cid = sys.argv[2] if len(sys.argv) > 2 else input("Client ID: ").strip()
        secret = os.environ.get("HC_SECRET", "").strip()
        try:
            device_login(cid, secret)
        except HCError as exc:
            print(f"Login failed: {exc}")
            sys.exit(1)
        print("Logged in.")
        sys.exit(main())
    sys.exit(main())
