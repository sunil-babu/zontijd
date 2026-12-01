"""Zaptec cloud connection for ZonTijd live alerts (notifications only, never controls the charger).

Login details are read from ~/.zontijd-zaptec (created by setup_zaptec.sh, readable only
by you) or from the ZAPTEC_USERNAME / ZAPTEC_PASSWORD environment variables.
"""

from __future__ import annotations

import json
import os
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta

API = "https://api.zaptec.com"
UA = {"User-Agent": "zontijd-live/1.0"}
CRED_FILE = os.path.expanduser("~/.zontijd-zaptec")

# Zaptec OperatingMode values
DISCONNECTED, WAITING, CHARGING, FINISHED = 1, 2, 3, 5
PLUGGED = {WAITING, CHARGING, FINISHED}


def load_credentials() -> tuple[str, str] | None:
    user, pw = os.environ.get("ZAPTEC_USERNAME", ""), os.environ.get("ZAPTEC_PASSWORD", "")
    if not (user and pw) and os.path.exists(CRED_FILE):
        with open(CRED_FILE, encoding="utf-8") as fh:
            lines = [ln.rstrip("\n") for ln in fh]
        if len(lines) >= 2:
            user, pw = lines[0], lines[1]
    return (user, pw) if user and pw else None


class ZaptecClient:
    def __init__(self, username: str, password: str):
        self.username, self.password = username, password
        self.token, self.expires = "", 0.0

    def _login(self) -> None:
        body = urllib.parse.urlencode({"grant_type": "password", "username": self.username,
                                       "password": self.password}).encode()
        req = urllib.request.Request(f"{API}/oauth/token", data=body, headers=UA)
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.load(resp)
        self.token = data["access_token"]
        self.expires = time.time() + float(data.get("expires_in", 3600)) - 120

    def chargers(self) -> list[dict]:
        if not self.token or time.time() > self.expires:
            self._login()
        req = urllib.request.Request(f"{API}/api/chargers", headers={**UA, "Authorization": f"Bearer {self.token}"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.load(resp)
        return data.get("Data", data if isinstance(data, list) else [])

    def sessions(self, start: datetime, end: datetime, tz) -> list[dict]:
        """Charging sessions between start and end: [{start, end, kwh}]."""
        from datetime import timezone
        out = []
        for ch in self.chargers()[:1]:
            q = urllib.parse.urlencode({
                "ChargerId": ch["Id"], "PageSize": 500, "DetailLevel": 1,   # 1 = include energy per interval
                "From": start.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "To": end.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            })
            req = urllib.request.Request(f"{API}/api/chargehistory?{q}",
                                         headers={**UA, "Authorization": f"Bearer {self.token}"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.load(resp)
            for s in data.get("Data", []):
                if s.get("Energy") and s.get("StartDateTime"):
                    st = _parse_time(s["StartDateTime"], tz)
                    en = _parse_time(s.get("EndDateTime") or s["StartDateTime"], tz)
                    kwh = float(s["Energy"])
                    out.append({"start": st, "end": en, "kwh": kwh,
                                "hourly": hourly_energy(s.get("EnergyDetails") or [], kwh, tz)})
        return out


def hourly_energy(details: list[dict], total: float, tz) -> dict | None:
    """kWh per local clock hour from Zaptec's EnergyDetails, or None if they don't add up.

    Handles both per-interval values and a running total, since the API docs don't say which.
    """
    rows = []
    for d in details:
        try:
            rows.append((_parse_time(d["Timestamp"], tz), float(d["Energy"])))
        except (KeyError, TypeError, ValueError):
            continue
    if not rows or total <= 0:
        return None
    rows.sort()
    values = [e for _, e in rows]
    if abs(sum(values) - total) > 0.2 * total:
        if all(b >= a for a, b in zip(values, values[1:])) and abs(values[-1] - total) <= 0.2 * total:
            values = [values[0]] + [b - a for a, b in zip(values, values[1:])]   # running total
        else:
            return None
    out: dict = {}
    for (ts, _), e in zip(rows, values):
        h = ts.replace(minute=0, second=0, microsecond=0)
        out[h] = out.get(h, 0.0) + e
    return out


def _parse_time(value: str, tz) -> datetime:
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:                 # Zaptec returns UTC times
        from datetime import timezone
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(tz)


def cheapest_block(prices: dict, now: datetime, hours: int, tariff, tz) -> tuple[float, float, datetime] | None:
    """(average all-in price for the next `hours`, cheapest block average, cheapest block start)."""
    now_hour = now.astimezone(tz).replace(minute=0, second=0, microsecond=0)
    future = sorted(h for h in prices if h >= now_hour)
    if not future or future[0] != now_hour:
        return None
    blocks = []
    for i in range(len(future) - hours + 1):
        win = future[i:i + hours]
        if win[-1] - win[0] == timedelta(hours=hours - 1):
            blocks.append((sum(tariff.import_price(prices[h]) for h in win) / hours, win[0]))
    if not blocks:
        return None
    first = future[:hours]
    now_avg = sum(tariff.import_price(prices[h]) for h in first) / len(first)
    best_avg, best_start = min(blocks)
    return now_avg, best_avg, best_start


def fmt_block(start: datetime, hours: int, now: datetime) -> str:
    day = "tomorrow " if start.date() > now.date() else ""
    return f"{day}{start:%H:%M}–{start + timedelta(hours=hours):%H:%M}"


class ZaptecWatcher:
    """Turns charger status changes into at most a few useful messages."""

    def __init__(self, hours: int, kwh: float, min_saving: float, reminder_hour: int):
        self.hours, self.kwh, self.min_saving = hours, kwh, min_saving
        self.reminder_hour = reminder_hour
        self.prev: int | None = None
        self.reminded_on = None

    def update(self, mode: int, now: datetime, prices: dict, tariff, tz) -> str | None:
        prev, self.prev = self.prev, mode
        blk = cheapest_block(prices, now, self.hours, tariff, tz)
        saving = (blk[0] - blk[1]) * self.kwh if blk else 0.0
        better_later = blk is not None and saving >= self.min_saving and blk[2] > now.astimezone(tz).replace(
            minute=0, second=0, microsecond=0)

        if prev is None:                      # first reading after start: just learn the state
            return None

        if prev == DISCONNECTED and mode in PLUGGED:
            if mode == CHARGING and better_later:
                return (f"🔌 Car plugged in and charging at about €{blk[0]:.2f}/kWh. Cheapest {self.hours} hours: "
                        f"{fmt_block(blk[2], self.hours, now)} at €{blk[1]:.2f}. Pausing in the Zaptec app "
                        f"and charging then saves about €{saving:.2f}.")
            if mode == CHARGING:
                return "🔌 Car plugged in and charging. Good timing, now is one of the cheapest moments ✅"
            if blk:
                return (f"🔌 Car plugged in. Cheapest {self.hours} hours to charge: "
                        f"{fmt_block(blk[2], self.hours, now)} at about €{blk[1]:.2f}/kWh.")
            return "🔌 Car plugged in."

        if prev == WAITING and mode == CHARGING and better_later:
            return (f"🚗 Charging just started at about €{blk[0]:.2f}/kWh. Cheapest {self.hours} hours: "
                    f"{fmt_block(blk[2], self.hours, now)} at €{blk[1]:.2f}. Waiting saves about €{saving:.2f}.")

        if prev == CHARGING and mode == FINISHED:
            return "🔋 The car has finished charging."

        local = now.astimezone(tz)
        if (mode == DISCONNECTED and local.hour == self.reminder_hour and self.reminded_on != local.date()
                and blk and blk[2] > local):
            self.reminded_on = local.date()
            end = blk[2] + timedelta(hours=self.hours)
            return (f"🌙 The car isn't plugged in. Cheapest charging tonight: "
                    f"{blk[2]:%H:%M}–{end:%H:%M} at about €{blk[1]:.2f}/kWh.")
        return None
