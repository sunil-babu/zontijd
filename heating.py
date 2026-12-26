#!/usr/bin/env python3
"""Gas, boiler and floor heating in ZonTijd. Read-only: it never changes a setting.

Three sources, each optional:

1. Gas meter, through the HomeWizard P1 (no setup). The P1 already passes on the gas meter
   reading (total_gas_m3). The phone logs it every hour in ~/zontijd-gas.csv, so the weekly
   summary and the dashboard show gas m³ and cost. GAS_PRICE (€/m³ incl. tax, default 1.264886),
   GAS_FIXED (€/year, default 362.45) and GAS_UNTIL (end of the fixed price, default 2027-01-31).

2. Remeha boiler (Remeha Home app; Baxi / De Dietrich apps use the same BDR Thermea login).
   `sh ~/zontijd/setup_heating.sh` logs in once; the login is kept only on the phone in
   ~/.zontijd-remeha. Every 5 minutes it reads room temperature, setpoint, outside temperature,
   water pressure and hot water status into ~/zontijd-heating.csv, and once a day the boiler's
   own split of yesterday's gas into heating and hot water (~/zontijd-boiler.csv).
   Alerts: water pressure low, a boiler fault, boiler offline for an hour.
   This uses the same unofficial cloud API as the Remeha Home app (as the Home Assistant
   integration does). Remeha can change it without notice.

3. Magnum MRC floor heating thermostat (Wi-Fi, Tuya inside). Read locally on home Wi-Fi with
   tinytuya: floor temperature, setpoint, mode and whether it is heating. Magnum floor heating
   is electric, so the hours it heats × FLOOR_W give its kWh and cost. Needs the thermostat's
   Tuya device ID and local key once (`sh ~/zontijd/setup_floor.sh`, see the README).

Test by hand:  python heating.py          (reads everything that is set up, prints it)
               python heating.py floor    (prints the thermostat's raw data points)
"""

from __future__ import annotations

import base64
import csv
import hashlib
import http.cookiejar
import json
import os
import secrets
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

GAS_LOG = os.path.expanduser("~/zontijd-gas.csv")
HEAT_LOG = os.path.expanduser("~/zontijd-heating.csv")
BOILER_LOG = os.path.expanduser("~/zontijd-boiler.csv")
REMEHA_FILE = os.path.expanduser("~/.zontijd-remeha")
FLOOR_FILE = os.path.expanduser("~/.zontijd-floor")
UA = {"User-Agent": "ZonTijd/1.0"}
KWH_PER_M3 = 9.77            # Dutch gas (Groningen quality), upper heating value
HEAT_FIELDS = ["time", "room", "setpoint", "outdoor", "pressure", "zone_mode", "dhw", "fault",
               "floor", "floor_set", "floor_mode", "floor_heating"]


def env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


def gas_price() -> float:
    return env_float("GAS_PRICE", 1.264886)     # Vandebron VastePrijsGas, incl. tax, until 31 Jan 2027


def gas_fixed_year() -> float:
    """Fixed gas costs per year (vastrecht and network), incl. VAT. GAS_FIXED."""
    return env_float("GAS_FIXED", 362.45)


def gas_until() -> date | None:
    """Last day of the fixed gas price (GAS_UNTIL, YYYY-MM-DD; empty for no end date)."""
    raw = os.environ.get("GAS_UNTIL", "2027-01-31").strip()
    try:
        return date.fromisoformat(raw) if raw else None
    except ValueError:
        return None


def _num(v) -> float | None:
    try:
        return None if v is None or v == "" else float(v)
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- 1. gas from the P1 meter

def log_gas(ts: datetime, m3: float, path: str = GAS_LOG) -> None:
    new = not os.path.exists(path)
    with open(path, "a", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        if new:
            w.writerow(["time", "gas_m3"])
        w.writerow([ts.isoformat(timespec="minutes"), f"{m3:.3f}"])


def read_gas(path: str = GAS_LOG) -> list[tuple[datetime, float]]:
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            try:
                out.append((datetime.fromisoformat(r["time"]), float(r["gas_m3"])))
            except (KeyError, ValueError):
                continue
    return out


def hourly_gas(rows: list[tuple[datetime, float]]) -> dict[datetime, float]:
    """m³ per clock hour. Gaps (phone offline) are spread evenly over the missing hours."""
    out: dict[datetime, float] = {}
    for (t0, g0), (t1, g1) in zip(rows, rows[1:]):
        h0 = t0.replace(minute=0, second=0, microsecond=0)
        h1 = t1.replace(minute=0, second=0, microsecond=0)
        n = max(1, round((h1 - h0).total_seconds() / 3600))
        d = max(0.0, g1 - g0)
        for k in range(n):
            h = h0 + timedelta(hours=k)
            out[h] = out.get(h, 0.0) + d / n
    return out


def gas_between(hourly: dict[datetime, float], start: datetime, end: datetime) -> tuple[float, int]:
    """(m³, days with data) between start and end."""
    hours = {h: v for h, v in hourly.items() if start <= h <= end}
    return sum(hours.values()), len({h.date() for h in hours})


# ---------------------------------------------------------------- 2. Remeha boiler (BDR Thermea cloud)

B2C = "https://remehalogin.bdrthermea.net/bdrb2cprod.onmicrosoft.com"
POLICY = "B2C_1A_RPSignUpSignInNewRoomV3.1"
CLIENT_ID = "6ce007c6-0628-419e-88f4-bee2e6418eec"
REDIRECT = "com.b2c.remehaapp://login-callback"
SCOPE = "openid https://bdrb2cprod.onmicrosoft.com/iotdevice/user_impersonation offline_access"
API = "https://api.bdrthermea.net/Mobile/api"
API_KEY = "df605c5470d846fc91e848b1cc653ddf"   # the app's public subscription key


class RemehaError(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def load_json(path: str) -> dict | None:
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def save_json(data: dict, path: str) -> None:
    tmp = path + ".tmp"
    old = os.umask(0o077)
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh)
        os.replace(tmp, path)
    finally:
        os.umask(old)


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


class Remeha:
    """Read-only client for the Remeha Home cloud. Keeps its tokens in ~/.zontijd-remeha."""

    def __init__(self, settings: dict, path: str = REMEHA_FILE):
        self.s, self.path = settings, path

    # -- login
    def login(self) -> None:
        """Email + password login, the same steps the app takes (Azure B2C with PKCE)."""
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        verifier = secrets.token_urlsafe(64)
        params = {
            "response_type": "code", "client_id": CLIENT_ID, "redirect_uri": REDIRECT, "scope": SCOPE,
            "state": secrets.token_urlsafe(), "code_challenge": b64url(hashlib.sha256(verifier.encode()).digest()),
            "code_challenge_method": "S256", "p": POLICY, "brand": self.s.get("brand") or "remeha",
            "lang": "en", "nonce": "defaultNonce", "prompt": "login", "signUp": "False",
        }
        with opener.open(urllib.request.Request(f"{B2C}/oauth2/v2.0/authorize?" + urllib.parse.urlencode(params),
                                                headers=UA), timeout=30) as resp:
            request_id = resp.headers.get("x-request-id")
            resp.read()
        csrf = next((c.value for c in jar if c.name == "x-ms-cpim-csrf"), None)
        if not request_id or not csrf:
            raise RemehaError("Remeha login page changed (no request id / CSRF token)")
        tx = "StateProperties=" + b64url(json.dumps({"TID": request_id}, separators=(",", ":")).encode())
        policy = "B2C_1A_RPSignUpSignInNewRoomv3.1"
        form = urllib.parse.urlencode({"request_type": "RESPONSE", "signInName": self.s["email"],
                                       "password": self.s["password"]}).encode()
        req = urllib.request.Request(f"{B2C}/{policy}/SelfAsserted?" + urllib.parse.urlencode({"tx": tx, "p": policy}),
                                     data=form, headers={**UA, "x-csrf-token": csrf,
                                                         "Content-Type": "application/x-www-form-urlencoded"})
        with opener.open(req, timeout=30) as resp:
            body = resp.read().decode(errors="replace")
        try:
            ok = json.loads(body).get("status") == "200"
        except ValueError:
            ok = False
        if not ok:
            raise RemehaError("Remeha login refused: check the email and password of your Remeha Home app")
        no_redirect = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar), _NoRedirect)
        url = f"{B2C}/{policy}/api/CombinedSigninAndSignup/confirmed?" + urllib.parse.urlencode(
            {"rememberMe": "false", "csrf_token": csrf, "tx": tx, "p": policy})
        try:
            with no_redirect.open(urllib.request.Request(url, headers=UA), timeout=30) as resp:
                location = resp.headers.get("location", "")
        except urllib.error.HTTPError as exc:      # the 302 to the app comes back as an "error"
            location = exc.headers.get("location", "")
        code = urllib.parse.parse_qs(urllib.parse.urlparse(location).query).get("code", [""])[0]
        if not code:
            raise RemehaError("Remeha login did not return a code")
        self._token({"grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT,
                     "code_verifier": verifier, "client_id": CLIENT_ID})

    def _token(self, form: dict) -> None:
        req = urllib.request.Request(f"{B2C}/oauth2/v2.0/token?p={POLICY}", data=urllib.parse.urlencode(form).encode(),
                                     headers={**UA, "Content-Type": "application/x-www-form-urlencoded"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                tok = json.load(resp)
        except urllib.error.HTTPError as exc:
            raise RemehaError(f"Remeha token {exc.code}: {exc.read().decode(errors='replace')[:200]}") from None
        self.s["access_token"] = tok["access_token"]
        self.s["refresh_token"] = tok.get("refresh_token") or self.s.get("refresh_token", "")
        self.s["expires_at"] = time.time() + float(tok.get("expires_in", 3600)) - 120
        save_json(self.s, self.path)

    def access_token(self) -> str:
        if self.s.get("access_token") and time.time() < float(self.s.get("expires_at", 0)):
            return self.s["access_token"]
        if self.s.get("refresh_token"):
            try:
                self._token({"grant_type": "refresh_token", "refresh_token": self.s["refresh_token"],
                             "client_id": CLIENT_ID})
                return self.s["access_token"]
            except RemehaError:
                pass     # refresh sometimes fails with 400; a fresh login fixes it
        self.login()
        return self.s["access_token"]

    # -- reading
    def get(self, path: str, params: dict | None = None):
        url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
        for attempt in (0, 1):
            req = urllib.request.Request(url, headers={**UA, "Authorization": f"Bearer {self.access_token()}",
                                                       "Ocp-Apim-Subscription-Key": API_KEY})
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    return json.load(resp)
            except urllib.error.HTTPError as exc:
                if exc.code == 401 and attempt == 0:
                    self.s["expires_at"] = 0
                    continue
                raise RemehaError(f"Remeha {exc.code} on {path}") from None

    def dashboard(self) -> dict:
        return self.get("/homes/dashboard", {"t": int(time.time())})

    def daily_use(self, appliance_id: str, first: date, last: date, tz) -> list[dict]:
        """Boiler's own daily gas split: [{"day", "heating", "hot_water"}] in kWh (gas energy)."""
        def stamp(d: date) -> str:
            t = datetime(d.year, d.month, d.day, tzinfo=tz).astimezone(timezone.utc)
            return t.strftime("%Y-%m-%d %H:%M:%S.000Z")
        data = self.get(f"/appliances/{appliance_id}/energyconsumption/daily",
                        {"startDate": stamp(first), "endDate": stamp(last + timedelta(days=1))})
        out = []
        for row in (data or {}).get("data", []):
            try:
                day = datetime.fromisoformat(str(row["timeStamp"]).replace("Z", "+00:00")).astimezone(tz).date()
            except (KeyError, ValueError):
                continue
            out.append({"day": day, "heating": _num(row.get("heatingEnergyConsumed")) or 0.0,
                        "hot_water": _num(row.get("hotWaterEnergyConsumed")) or 0.0})
        return out


def boiler_summary(dash: dict) -> dict:
    """The fields ZonTijd uses, from the Remeha dashboard JSON (first appliance, first zones)."""
    apps = (dash or {}).get("appliances") or []
    if not apps:
        return {}
    a = apps[0]
    zone = (a.get("climateZones") or [{}])[0]
    dhw = (a.get("hotWaterZones") or [{}])[0]
    out_t = a.get("outdoorTemperatureInformation") or {}
    outdoor = next((_num(out_t.get(k)) for k in ("applianceOutdoorTemperature", "cloudOutdoorTemperature",
                                                   "internetOutdoorTemperature") if _num(out_t.get(k)) is not None), None)
    return {
        "id": a.get("applianceId"), "online": a.get("applianceOnline", True) is not False,
        "fault": str(a.get("errorStatus") or ""), "mode": str(a.get("operatingMode") or ""),
        "pressure": _num(a.get("waterPressure")), "pressure_ok": a.get("waterPressureOK", True) is not False,
        "kwh_per_m3": _num(a.get("gasCalorificValue")),
        "zone": zone.get("name") or "", "room": _num(zone.get("roomTemperature")),
        "setpoint": _num(zone.get("setPoint")), "zone_mode": str(zone.get("zoneMode") or ""),
        "dhw": str(dhw.get("dhwStatus") or ""), "dhw_temp": _num(dhw.get("dhwTemperature")),
        "outdoor": outdoor,
    }


def fault_text(fault: str) -> str | None:
    """None when the boiler is fine. Remeha reports 'Running' (or nothing) when there's no fault."""
    f = fault.strip()
    return None if f.lower() in ("", "running", "none", "ok", "noerror") else f


# ---------------------------------------------------------------- 3. Magnum MRC floor thermostat (Tuya, local)

FLOOR_DEFAULTS = {"id": "", "ip": "", "key": "", "version": "3.3", "watts": "",
                  "dp_temp": "24", "dp_set": "16", "dp_mode": "2", "dp_state": "3"}


def load_floor(path: str = FLOOR_FILE) -> dict | None:
    if not os.path.exists(path):
        return None
    s = dict(FLOOR_DEFAULTS)
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            k, _, v = line.rstrip("\n").partition("=")
            if k in s and v.strip():
                s[k] = v.strip()
    return s if s["id"] and s["ip"] and s["key"] else None


def tenths(v) -> float | None:
    """Tuya thermostats send 206 for 20.6 °C; some send 20.6. Anything above 60 is tenths."""
    x = _num(v)
    return None if x is None else (x / 10 if abs(x) > 60 else x)


def floor_values(dps: dict, s: dict) -> dict:
    state = str(dps.get(s["dp_state"], "")).lower()
    return {"floor": tenths(dps.get(s["dp_temp"])), "floor_set": tenths(dps.get(s["dp_set"])),
            "floor_mode": str(dps.get(s["dp_mode"], "")),
            "floor_heating": None if state == "" else state in ("heating", "heat", "1", "true", "on", "open")}


class Floor:
    def __init__(self, settings: dict):
        self.s = settings

    def raw(self) -> dict:
        try:
            import tinytuya
        except ImportError:
            raise RuntimeError("tinytuya is missing. Run: pkg install python-cryptography && pip install tinytuya") from None
        dev = tinytuya.Device(self.s["id"], self.s["ip"], self.s["key"], version=float(self.s["version"]))
        dev.set_socketTimeout(6)
        st = dev.status() or {}
        if "dps" not in st:
            raise RuntimeError(f"thermostat not readable: {st.get('Error') or st}")
        return {str(k): v for k, v in st["dps"].items()}

    def read(self) -> dict:
        return floor_values(self.raw(), self.s)


# ---------------------------------------------------------------- the watcher in the live script

def log_heat(row: dict, path: str = HEAT_LOG) -> None:
    new = not os.path.exists(path)
    with open(path, "a", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=HEAT_FIELDS, extrasaction="ignore")
        if new:
            w.writeheader()
        w.writerow({k: ("" if row.get(k) is None else row[k]) for k in HEAT_FIELDS})


def read_heat(path: str = HEAT_LOG) -> list[dict]:
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            try:
                r["time"] = datetime.fromisoformat(r["time"])
            except (KeyError, ValueError):
                continue
            for k in ("room", "setpoint", "outdoor", "pressure", "floor", "floor_set"):
                r[k] = _num(r.get(k))
            fh_ = r.get("floor_heating")
            r["floor_heating"] = None if fh_ in ("", None) else fh_ == "True"
            out.append(r)
    return out


def save_boiler_days(days: list[dict], path: str = BOILER_LOG) -> None:
    """Merge daily boiler numbers into the CSV (one row per day, newest values win)."""
    rows = {r["day"]: r for r in read_boiler(path)}
    for d in days:
        rows[d["day"]] = d
    tmp = path + ".tmp"
    with open(tmp, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["day", "heating_kwh", "hot_water_kwh"])
        for day in sorted(rows):
            w.writerow([day.isoformat(), f"{rows[day]['heating']:.2f}", f"{rows[day]['hot_water']:.2f}"])
    os.replace(tmp, path)


def read_boiler(path: str = BOILER_LOG) -> list[dict]:
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as fh:
        out = []
        for r in csv.DictReader(fh):
            try:
                out.append({"day": date.fromisoformat(r["day"]), "heating": float(r["heating_kwh"]),
                            "hot_water": float(r["hot_water_kwh"])})
            except (KeyError, ValueError):
                continue
        return out


class HeatWatcher:
    """Polls the boiler and floor thermostat, logs a row, and decides on alerts. No network in here
    except through the readers passed in, so it can be tested."""

    def __init__(self, read_boiler_fn, read_floor_fn, notify, log=print,
                 low_bar: float = 1.0, offline_s: float = 3600, repeat_s: float = 12 * 3600):
        self.read_boiler, self.read_floor, self.notify, self.log = read_boiler_fn, read_floor_fn, notify, log
        self.low_bar, self.offline_s, self.repeat_s = low_bar, offline_s, repeat_s
        self.sent: dict[str, float] = {}
        self.last_seen: float | None = None
        self.floor_fail = 0

    def _alert(self, key: str, text: str, now_s: float) -> None:
        if now_s - self.sent.get(key, -1e18) >= self.repeat_s:
            self.sent[key] = now_s
            self.notify(text)

    def tick(self, now: datetime, now_s: float) -> dict:
        row: dict = {"time": now.isoformat(timespec="minutes")}
        if self.read_boiler:
            try:
                b = self.read_boiler()
            except Exception as exc:
                b = None
                self.log(f"boiler read failed: {exc}")
            if b and b.get("online"):
                if self.sent.pop("offline", None) is not None:
                    self.notify("✅ The boiler is online again.")
                self.last_seen = now_s
                row.update({k: b.get(k) for k in ("room", "setpoint", "outdoor", "pressure", "zone_mode", "dhw")})
                fault = fault_text(b.get("fault", ""))
                row["fault"] = fault or ""
                if fault:
                    self._alert("fault", f"🔥 The boiler reports a fault: {fault}. Check the Remeha app or the boiler display.", now_s)
                p = b.get("pressure")
                if p is not None and (p < self.low_bar or not b.get("pressure_ok", True)):
                    self._alert("pressure", f"💧 Boiler water pressure is low ({p:.1f} bar). Top it up to about "
                                            "1.5–2 bar (the filling tap under the boiler), or the heating will stop.", now_s)
            else:
                if self.last_seen is None:
                    self.last_seen = now_s
                if now_s - self.last_seen >= self.offline_s:
                    self._alert("offline", "📴 The boiler has been offline for an hour (no Wi-Fi or no power?). "
                                           "Heating keeps working; ZonTijd just can't see it.", now_s)
        if self.read_floor:
            try:
                row.update(self.read_floor())
                self.floor_fail = 0
            except Exception as exc:
                self.floor_fail += 1
                if self.floor_fail in (1, 12):
                    self.log(f"floor thermostat read failed: {exc}")
        return row


def start(notify, log=print, tz=None, poll_s: float = 300) -> str | None:
    """Start the background poller if a boiler or floor thermostat is set up. Returns what it watches."""
    rs = load_json(REMEHA_FILE)
    remeha = Remeha(rs) if rs and rs.get("email") else None
    fs = load_floor()
    floor = Floor(fs) if fs else None
    if not remeha and not floor:
        return None
    state = {"id": None}

    def boiler():
        b = boiler_summary(remeha.dashboard())
        state["id"] = b.get("id") or state["id"]
        return b

    watcher = HeatWatcher(boiler if remeha else None, floor.read if floor else None, notify, log,
                          low_bar=env_float("BOILER_MIN_BAR", 1.0))

    def loop():
        last_day = None
        while True:
            now = datetime.now(tz)
            try:
                row = watcher.tick(now, time.monotonic())
                if len(row) > 1:
                    log_heat(row)
                if remeha and state["id"] and now.hour >= 6 and last_day != now.date():
                    days = remeha.daily_use(state["id"], now.date() - timedelta(days=8),
                                            now.date() - timedelta(days=1), tz)
                    save_boiler_days(days)
                    last_day = now.date()
            except Exception as exc:
                log(f"heating poll failed: {exc}")
            time.sleep(poll_s)

    threading.Thread(target=loop, daemon=True).start()
    return " and ".join(x for x, on in (("boiler", remeha), ("floor heating", floor)) if on)


# ---------------------------------------------------------------- reports

def heating_degree_days(rows: list[dict], start: datetime, end: datetime, base: float = 18.0) -> float | None:
    """Sum over days of max(0, base - average outdoor temperature), from the boiler's outdoor sensor."""
    by_day: dict[date, list[float]] = {}
    for r in rows:
        if start <= r["time"] <= end and r.get("outdoor") is not None:
            by_day.setdefault(r["time"].date(), []).append(r["outdoor"])
    if not by_day:
        return None
    return sum(max(0.0, base - sum(v) / len(v)) for v in by_day.values())


def avg_outdoor(rows: list[dict], start: datetime, end: datetime) -> float | None:
    vals = [r["outdoor"] for r in rows if start <= r["time"] <= end and r.get("outdoor") is not None]
    return sum(vals) / len(vals) if vals else None


def floor_hours(rows: list[dict], start: datetime, end: datetime, poll_s: float = 300) -> dict[datetime, float]:
    """Hours the floor heating was on, per clock hour, from the 5-minute samples."""
    out: dict[datetime, float] = {}
    for r in rows:
        if start <= r["time"] <= end and r.get("floor_heating"):
            h = r["time"].replace(minute=0, second=0, microsecond=0)
            out[h] = min(1.0, out.get(h, 0.0) + poll_s / 3600)
    return out


def floor_stats(rows: list[dict], start: datetime, end: datetime, watts: float, prices: dict, tariff,
                bands: dict | None = None) -> dict | None:
    """kWh, cost and share in the priciest hours of the electric floor heating."""
    hours = floor_hours(rows, start, end)
    if not watts or not any(start <= r["time"] <= end and r.get("floor_heating") is not None for r in rows):
        return None
    kwh = {h: on * watts / 1000 for h, on in hours.items()}
    total = sum(kwh.values())
    cost = sum(k * tariff.import_price(prices[h], h) for h, k in kwh.items() if h in prices)
    dear = sum(k for h, k in kwh.items() if (bands or {}).get(h) == "expensive")
    return {"hours": sum(hours.values()), "kwh": total, "cost": cost,
            "expensive_share": dear / total if total else 0.0}


def boiler_split(days: list[dict], first: date, last: date) -> tuple[float, float]:
    sel = [d for d in days if first <= d["day"] <= last]
    return sum(d["heating"] for d in sel), sum(d["hot_water"] for d in sel)


def week_lines(first: date, start: datetime, end: datetime, gas_hourly: dict, heat_rows: list[dict],
               boiler_days: list[dict], prices: dict, tariff, bands: dict | None = None,
               price_m3: float | None = None, floor_w: float = 0.0) -> tuple[list[str], list[tuple[str, float]]]:
    """Weekly summary lines for gas and heating, plus (label, kWh) of electric heating for 'biggest users'."""
    price_m3 = gas_price() if price_m3 is None else price_m3
    lines: list[str] = []
    users: list[tuple[str, float]] = []
    prev_start, prev_end = start - timedelta(days=7), end - timedelta(days=7)
    m3, gdays = gas_between(gas_hourly, start, end)
    heat_kwh, dhw_kwh = boiler_split(boiler_days, first, first + timedelta(days=6))
    if not gdays and heat_kwh + dhw_kwh > 0:
        m3, gdays = (heat_kwh + dhw_kwh) / KWH_PER_M3, 7    # no gas from the P1: use the boiler's own count
    if gdays:
        p_m3, p_days = gas_between(gas_hourly, prev_start, prev_end)
        hdd, p_hdd = heating_degree_days(heat_rows, start, end), heating_degree_days(heat_rows, prev_start, prev_end)
        line = f"🔥 Gas: {m3:.0f} m³ ≈ €{m3 * price_m3:.2f}"
        if p_days >= gdays and p_m3 > 0:
            pct = (m3 - p_m3) / p_m3
            if abs(pct) >= 0.05:
                line += f" ({'↓' if pct < 0 else '↑'} {abs(pct):.0%} vs last week"
                if hdd and p_hdd and hdd > 1 and p_hdd > 1:
                    adj = (m3 / hdd - p_m3 / p_hdd) / (p_m3 / p_hdd)
                    line += f"; {'↓' if adj < 0 else '↑'} {abs(adj):.0%} after the weather" if abs(adj) >= 0.05 \
                        else "; the same after the weather"
                line += ")"
            else:
                line += " (about the same as last week)"
        lines.append(line)
        if heat_kwh + dhw_kwh > 0:
            share = heat_kwh / (heat_kwh + dhw_kwh)
            lines.append(f"♨️ Boiler: {share:.0%} heating, {1 - share:.0%} hot water")
        out_t = avg_outdoor(heat_rows, start, end)
        if out_t is not None:
            lines.append(f"🌡️ Average outside {out_t:.1f} °C" + (f", {hdd:.0f} heating degree days" if hdd else ""))
    fl = floor_stats(heat_rows, start, end, floor_w, prices, tariff, bands)
    if fl and fl["kwh"] >= 0.1:
        line = f"🦶 Floor heating: {fl['hours']:.0f} h on, ≈ {fl['kwh']:.0f} kWh ≈ €{fl['cost']:.2f}"
        if fl["expensive_share"] >= 0.5:
            line += f" ({fl['expensive_share']:.0%} in the priciest hours; an earlier Auto program saves money)"
        lines.append(line)
        users.append(("🦶 floor heating", fl["kwh"]))
    return lines, users


# ---------------------------------------------------------------- by hand

def main(argv: list[str]) -> int:
    if argv[:1] == ["floor"]:
        fs = load_floor()
        if not fs:
            print("Floor thermostat not set up: sh ~/zontijd/setup_floor.sh")
            return 1
        raw = Floor(fs).raw()
        print("Raw data points:", json.dumps(raw))
        print("ZonTijd reads:", floor_values(raw, fs))
        return 0
    if argv[:1] == ["login"]:
        rs = load_json(REMEHA_FILE) or {}
        Remeha(rs).login()
        print("   Logged in to Remeha.")
    any_set = False
    rs = load_json(REMEHA_FILE)
    if rs and rs.get("email"):
        any_set = True
        b = boiler_summary(Remeha(rs).dashboard())
        if not b:
            print("Remeha login works, but no boiler found on this account.")
        else:
            print(f"Boiler: {'online' if b['online'] else 'OFFLINE'}, room {b['room']} °C (set {b['setpoint']} °C), "
                  f"outside {b['outdoor']} °C, pressure {b['pressure']} bar, hot water {b['dhw'] or '–'}, "
                  f"fault: {fault_text(b['fault']) or 'none'}")
    fs = load_floor()
    if fs:
        any_set = True
        f = Floor(fs).read()
        print(f"Floor heating: floor {f['floor']} °C, set {f['floor_set']} °C, mode {f['floor_mode'] or '–'}, "
              f"{'heating' if f['floor_heating'] else 'idle'}")
    rows = read_gas()
    if rows:
        any_set = True
        print(f"Gas meter (via P1): {rows[-1][1]:.3f} m³ at {rows[-1][0]:%d %b %H:%M}")
    if not any_set:
        print("Nothing set up yet. Gas comes from the P1 by itself; see the README for the boiler and floor heating.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
