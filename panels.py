"""Panel fault check: notice when one solar panel produces clearly less than it normally does.

It compares panels with each other, not with a forecast. Clouds, haze and the season hit every
panel on the roof the same way, so a panel whose share of the total drops is the odd one out:
dirt, a new shadow, a loose plug or a failing (micro)inverter. Each panel is measured against
its OWN normal share (a panel next to the chimney may always give 15% less), so fixed shade
never raises an alarm.

Works with any system that can report per panel, per microinverter or per string:
  PANEL_SOURCE=auto           (default) Enphase if setup_enphase.sh was run, else nothing
  PANEL_SOURCE=enphase        Enphase IQ Gateway on your Wi-Fi: one reading per microinverter
  PANEL_SOURCE=opendtu        Hoymiles via OpenDTU, PANEL_HOST=ip: one reading per panel input
  PANEL_SOURCE=ahoy           Hoymiles via AhoyDTU, PANEL_HOST=ip: one reading per panel input
  PANEL_SOURCE=apsystems      APsystems EZ1 local API, PANEL_HOST=ip1,ip2 (port 8050): per panel
  PANEL_SOURCE=homeassistant  any brand Home Assistant knows (SolarEdge optimizers, SMA/Huawei/
                              GoodWe/Growatt strings, Tigo, ...): HA_URL, HA_TOKEN and
                              PANEL_SENSORS=sensor.panel_1_power,sensor.panel_2_power,...
  PANEL_SOURCE=url            your own JSON at PANEL_URL: {"Panel 1": 231, "Panel 2": 228, ...}
Strings only compare well with strings of the same size and direction; leave others out.
Optional: PANEL_NAMES=482012345678=Panel 7,482012345679=Panel 8 to use your own names.
PANEL_DROP (default 20) = how many % below normal counts as a fault. PANEL_CHECK=off stops it.

The phone (live_surplus.py) takes a reading every 15 minutes in daylight and checks each
evening. Try it by hand:  python panels.py
"""

from __future__ import annotations

import json
import os
import statistics
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta

UA = {"User-Agent": "zontijd-live/1.0"}
STATE_FILE = os.path.expanduser("~/.zontijd-panels.json")
MIN_W = 30            # ignore readings when the middle panel gives less than this (dawn, dusk, snow)
MIN_SAMPLES = 8       # a day counts only with 2+ hours of usable light
HISTORY_DAYS = 60
RECENT_DAYS = 3       # a drop must last this many usable days in a row
MIN_HISTORY = 10      # usable days needed before "less than normal" can be judged
STALE_S = 3600        # a panel that hasn't reported for an hour while others have counts as 0 W
COOLDOWN_DAYS = 7
SAMPLE_H = 0.25       # one reading per 15 minutes, so a day's sum of watts x 0.25 = watt-hours


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


# ---------------------------------------------------------------- readers
# Each returns {panel id: watts}. A panel that didn't report recently gets None.

def http_json(url: str, headers: dict | None = None, timeout: float = 15):
    with urllib.request.urlopen(urllib.request.Request(url, headers={**UA, **(headers or {})}),
                                timeout=timeout) as r:
        return json.load(r)


def read_enphase() -> dict[str, float | None]:
    import enphase
    s = enphase.load_settings()
    if not s or not s.get("host"):
        raise RuntimeError("Enphase not set up: run sh ~/zontijd/setup_enphase.sh")
    return parse_enphase(enphase.Envoy(s)._get("/api/v1/production/inverters"))


def parse_enphase(rows: list) -> dict[str, float | None]:
    """/api/v1/production/inverters: [{"serialNumber", "lastReportDate", "lastReportWatts"}, ...]"""
    ref = max((int(r.get("lastReportDate") or 0) for r in rows), default=0)   # the newest report
    out: dict[str, float | None] = {}
    for r in rows:
        sn = str(r.get("serialNumber", ""))
        if not sn:
            continue
        fresh = ref - int(r.get("lastReportDate") or 0) <= STALE_S
        out[sn] = float(r.get("lastReportWatts") or 0) if fresh else None
    return out


def read_opendtu(host: str) -> dict[str, float | None]:
    base = f"http://{host}/api/livedata/status"
    data = http_json(base)
    invs = data.get("inverters", [])
    full = []
    for inv in invs:
        if "DC" not in inv and inv.get("serial"):   # newer OpenDTU: details per inverter
            try:
                inv = (http_json(f"{base}?inv={urllib.parse.quote(str(inv['serial']))}").get("inverters") or [inv])[0]
            except Exception:
                pass
        full.append(inv)
    return parse_opendtu(full)


def parse_opendtu(invs: list) -> dict[str, float | None]:
    out: dict[str, float | None] = {}
    for inv in invs:
        serial = str(inv.get("serial", inv.get("name", "?")))
        up = inv.get("reachable", True)
        for ch, d in sorted((inv.get("DC") or {}).items()):
            name = ((d.get("name") or {}).get("u") or "").strip() or f"{inv.get('name') or serial} input {int(ch) + 1}"
            p = (d.get("Power") or {}).get("v")
            out[name] = float(p) if up and p is not None else None
    return out


def read_ahoy(host: str) -> dict[str, float | None]:
    out: dict[str, float | None] = {}
    for inv in http_json(f"http://{host}/api/inverter/list").get("inverter", []):
        if inv.get("enabled") is False:
            continue
        out.update(parse_ahoy(http_json(f"http://{host}/api/inverter/id/{inv['id']}"), inv.get("name")))
    return out


def parse_ahoy(d: dict, name: str | None = None) -> dict[str, float | None]:
    """AhoyDTU /api/inverter/id/N: "ch" = [AC fields, DC1 fields, ...], "fld_names" names the fields."""
    names = d.get("fld_names") or []
    idx = names.index("P_DC") if "P_DC" in names else None
    chans = d.get("ch") or []
    labels = d.get("ch_name") or []
    out: dict[str, float | None] = {}
    if idx is None:
        return out
    alive = d.get("is_avail", True)
    for i, ch in enumerate(chans[1:], start=1):
        label = (labels[i] if i < len(labels) and labels[i] else f"{name or d.get('name', 'inverter')} input {i}")
        out[str(label)] = float(ch[idx]) if alive and idx < len(ch) else None
    return out


def read_apsystems(hosts: str) -> dict[str, float | None]:
    out: dict[str, float | None] = {}
    for host in [h.strip() for h in hosts.split(",") if h.strip()]:
        addr = host if ":" in host else f"{host}:8050"
        try:
            data = http_json(f"http://{addr}/getOutputData", timeout=8).get("data") or {}
        except Exception:
            data = None
        for k in ("p1", "p2", "p3", "p4"):
            if data is None:
                out[f"{host} panel {k[1]}"] = None
            elif k in data:
                out[f"{host} panel {k[1]}"] = float(data[k] or 0)
    return out


def read_homeassistant(url: str, token: str, sensors: str) -> dict[str, float | None]:
    out: dict[str, float | None] = {}
    for ent in [s.strip() for s in sensors.split(",") if s.strip()]:
        try:
            d = http_json(f"{url.rstrip('/')}/api/states/{ent}", {"Authorization": f"Bearer {token}"})
            v = float(d["state"])
            if (d.get("attributes") or {}).get("unit_of_measurement") == "kW":
                v *= 1000
            out[ent] = v
        except (KeyError, ValueError, TypeError):
            out[ent] = None          # 'unavailable' / 'unknown'
    return out


def read_url(url: str) -> dict[str, float | None]:
    d = http_json(url)
    return {str(k): (None if v is None else float(v)) for k, v in d.items()}


def source() -> str:
    how = env("PANEL_SOURCE", "auto").lower()
    if how != "auto":
        return how
    import enphase
    s = enphase.load_settings()
    return "enphase" if s and s.get("host") else ""


def read_panels(how: str | None = None) -> dict[str, float | None]:
    how = source() if how is None else how
    if how == "enphase":
        raw = read_enphase()
    elif how == "opendtu":
        raw = read_opendtu(env("PANEL_HOST"))
    elif how == "ahoy":
        raw = read_ahoy(env("PANEL_HOST"))
    elif how == "apsystems":
        raw = read_apsystems(env("PANEL_HOST"))
    elif how == "homeassistant":
        raw = read_homeassistant(env("HA_URL"), env("HA_TOKEN"), env("PANEL_SENSORS"))
    elif how == "url":
        raw = read_url(env("PANEL_URL"))
    else:
        raise RuntimeError(f"Unknown PANEL_SOURCE '{how}'")
    return raw


# ---------------------------------------------------------------- the check

def load_state(path: str = STATE_FILE) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def save_state(st: dict, path: str = STATE_FILE) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(st, fh)
    os.replace(tmp, path)


def labels(ids: list[str]) -> dict[str, str]:
    """Panel 1..N in a stable order, unless PANEL_NAMES gives your own names."""
    own = {}
    for part in env("PANEL_NAMES").split(","):
        k, _, v = part.partition("=")
        if k.strip() and v.strip():
            own[k.strip()] = v.strip()
    out = {}
    for i, pid in enumerate(sorted(ids), start=1):
        if pid in own:
            out[pid] = own[pid]
        elif pid.isdigit() and len(pid) > 6:          # a serial number: show the end, as the app does
            out[pid] = f"Panel {i} (serial …{pid[-4:]})"
        elif pid.startswith("sensor."):
            out[pid] = pid[7:].replace("_", " ")
        else:
            out[pid] = pid
    return out


def add_sample(st: dict, day: date, readings: dict[str, float | None]) -> bool:
    """Add one reading to today's totals. False if it was too dark to tell anything."""
    vals = [v for v in readings.values() if v is not None]
    if len(readings) < 2 or not vals or statistics.median(vals) < MIN_W:
        return False
    t = st.get("today")
    if not t or t.get("date") != day.isoformat():
        t = st["today"] = {"date": day.isoformat(), "n": 0, "sum": {}}
    t["n"] += 1
    for pid, v in readings.items():
        t["sum"][pid] = t["sum"].get(pid, 0.0) + (v or 0.0)    # silent while others produce = 0 W
    return True


def close_day(st: dict) -> dict | None:
    """Turn today's totals into each panel's share (1.0 = the middle panel). None if too few readings."""
    t = st.pop("today", None)
    if not t or t["n"] < MIN_SAMPLES or len(t["sum"]) < 2:
        return None
    mid = statistics.median(t["sum"].values())
    if mid <= 0:
        return None
    row = {"date": t["date"], "ratio": {pid: round(s / mid, 4) for pid, s in t["sum"].items()},
           "kwh": {pid: round(s * SAMPLE_H / 1000, 3) for pid, s in t["sum"].items()}}   # for warranty claims
    days = [d for d in st.get("days", []) if d["date"] != row["date"]] + [row]
    st["days"] = sorted(days, key=lambda d: d["date"])[-HISTORY_DAYS:]
    return row


def find_faults(st: dict, today: date) -> list[str]:
    """Messages for panels that went silent today or have given clearly less than normal for days."""
    days = st.get("days", [])
    if not days or days[-1]["date"] != today.isoformat():
        return []
    drop = float(env("PANEL_DROP", "20")) / 100
    alerted = st.setdefault("alerted", {})
    ids = sorted({pid for d in days for pid in d["ratio"]})
    name = labels(ids)
    out = []
    for pid in ids:
        last = alerted.get(pid)
        if last and (today - date.fromisoformat(last)).days < COOLDOWN_DAYS:
            continue
        mine = [(d["date"], d["ratio"][pid]) for d in days if pid in d["ratio"]]
        if not mine or mine[-1][0] != today.isoformat():
            continue
        if mine[-1][1] < 0.05:
            out.append(f"🔧 {name[pid]} produced nothing today while your other panels did. "
                       "Check your solar app; snow or leaves, a loose plug or a broken "
                       "microinverter are the usual causes.")
            alerted[pid] = today.isoformat()
            continue
        if len(mine) < MIN_HISTORY + RECENT_DAYS:
            continue
        recent = [r for _, r in mine[-RECENT_DAYS:]]
        normal = statistics.median(r for _, r in mine[:-RECENT_DAYS][-30:])
        if normal <= 0 or not all(r < normal * (1 - drop) for r in recent):
            continue
        less = 1 - statistics.mean(recent) / normal
        out.append(f"🔧 {name[pid]} has produced {less:.0%} less than normal for {RECENT_DAYS} days, "
                   "compared with your other panels (weather affects them all the same, so it isn't "
                   "the weather). Dirt, a new shadow (a branch, an antenna) or the (micro)inverter "
                   "may need checking. If it lasts, ask your installer: panels and inverters are often "
                   "under warranty (tap for a ready-made claim email).")
        alerted[pid] = today.isoformat()
    return out


class Watcher:
    """Called from the phone's loop: readings every 15 minutes, the check once each evening."""

    def __init__(self, read=read_panels, path: str = STATE_FILE, every_s: float = 900, check_hour: int = 22):
        self.read, self.path, self.every_s, self.check_hour = read, path, every_s, check_hour
        self.last = -1e9
        self.st = load_state(path)

    def tick(self, local: datetime, now_m: float) -> list[str]:
        msgs: list[str] = []
        t = self.st.get("today")
        if t and t.get("date") != local.date().isoformat():          # phone was off at check time
            row = close_day(self.st)
            if row:
                msgs += find_faults(self.st, date.fromisoformat(row["date"]))
            save_state(self.st, self.path)
        if local.hour >= self.check_hour:
            if self.st.get("checked") != local.date().isoformat():
                self.st["checked"] = local.date().isoformat()
                if close_day(self.st):
                    msgs += find_faults(self.st, local.date())
                save_state(self.st, self.path)
            return msgs
        if 6 <= local.hour and now_m - self.last >= self.every_s:
            self.last = now_m
            if add_sample(self.st, local.date(), self.read()):
                save_state(self.st, self.path)
        return msgs


def main() -> int:
    how = source()
    if not how:
        print("No per-panel source set up. Set PANEL_SOURCE in ~/.zontijd-env (see the top of panels.py).")
        return 1
    now = read_panels(how)
    st = load_state()
    name = labels(list(now))
    normal = {}
    for pid in now:
        r = [d["ratio"][pid] for d in st.get("days", []) if pid in d["ratio"]][-30:]
        if r:
            normal[pid] = statistics.median(r)
    print(f"{len(now)} panels via {how}, {len(st.get('days', []))} days of history")
    for pid in sorted(now):
        w = now[pid]
        tail = f"   normal share {normal[pid]:.0%}" if pid in normal else ""
        print(f"  {name[pid]:<32} {'no report' if w is None else f'{w:5.0f} W'}{tail}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
