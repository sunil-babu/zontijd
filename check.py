#!/usr/bin/env python3
"""ZonTijd check: one OK / FAIL line for every part. Read-only; changes nothing.

On the phone:  sh ~/zontijd/check.sh
It reads P1_HOST and NTFY_TOPIC from the Termux boot script, like the live script does.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

BOOT = os.path.expanduser("~/.termux/boot/zontijd.sh")
LOG = os.path.expanduser("~/zontijd-live.log")
OK, FAIL, WARN, SKIP = "✅", "❌", "⚠️", "➖"


def load_boot_env(path: str = BOOT) -> None:
    """Copy `export NAME=value` lines from the boot script into our environment."""
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                m = re.match(r"\s*export\s+([A-Z_][A-Z0-9_]*)=(.*)$", line.strip())
                if m and not os.environ.get(m.group(1)):
                    os.environ[m.group(1)] = m.group(2).strip().strip("'\"")
    except OSError:
        pass


def ago(seconds: float) -> str:
    m = int(seconds // 60)
    return f"{m} min ago" if m < 120 else f"{m // 60} h ago"


# ---------------------------------------------------------------- checks: each returns (mark, text)

def check_running() -> tuple[str, str]:
    pids = []
    for pid in os.listdir("/proc"):
        if pid.isdigit() and pid != str(os.getpid()):
            try:
                with open(f"/proc/{pid}/cmdline", "rb") as fh:
                    argv = fh.read().split(b"\0")
            except OSError:
                continue
            if os.path.basename(argv[0]).startswith(b"python") and any(a.endswith(b"live_surplus.py") for a in argv):
                pids.append(pid)
    fix = restart_hint()
    if not pids:
        return FAIL, f"Live script is not running. Fix: {fix}"
    if len(pids) > 1:
        return WARN, f"Live script runs {len(pids)} times (expect 1). Fix: {fix}"
    return OK, "Live script is running"


def is_termux() -> bool:
    return "com.termux" in os.environ.get("PREFIX", "") or os.path.isdir("/data/data/com.termux")


def plus_live() -> bool:
    """Installed with start.sh for a Plus Live subscription (not Sunil's or a friend's own setup)."""
    return bool(os.environ.get("PLUS_LINK"))


def restart_hint() -> str:
    if not is_termux():
        return "sudo systemctl restart zontijd"
    return "sh ~/zontijd/start.sh" if plus_live() else "sh ~/zontijd/setup_termux.sh <P1-IP> <topic>"


def load_env_file(path: str = os.path.expanduser("~/.zontijd-env")) -> None:
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                k, _, v = line.strip().partition("=")
                if k and v and not k.startswith("#") and not os.environ.get(k):
                    os.environ[k] = v.strip()
    except OSError:
        pass


def check_autostart() -> tuple[str, str]:
    if is_termux():
        if not os.path.exists(BOOT):
            return FAIL, f"No auto-start script. Fix: {restart_hint()}"
        return OK, "Auto-start script present (needs the Termux:Boot app, opened once)"
    if not shutil.which("systemctl"):
        return SKIP, "Auto-start: no systemd on this machine"
    on = subprocess.run(["systemctl", "is-enabled", "zontijd"], capture_output=True, text=True).stdout.strip()
    active = subprocess.run(["systemctl", "is-active", "zontijd"], capture_output=True, text=True).stdout.strip()
    if on != "enabled":
        return FAIL, "Service 'zontijd' doesn't start at boot. Fix: sh ~/zontijd/start.sh"
    return (OK if active == "active" else FAIL), f"Service 'zontijd' {active}" + ("" if active == "active" else
                                                                                ". Fix: sudo systemctl restart zontijd")


def check_plus_live() -> tuple[str, str]:
    if not plus_live():
        return SKIP, "Plus Live: no personal link (own or friends' setup, nothing to check)"
    import licence
    r = licence.check(force=True)
    if r["state"] == "active":
        return OK, "Plus Live subscription active"
    if r["state"] == "offline":
        return WARN, f"Can't reach the Plus service ({str(r.get('error'))[:80]}); keeps running 7 days on the last answer"
    return FAIL, "Plus Live not active (ended, Plus without Live, or old link). Fix: zontijd.nl/plus/mijn/ then sh ~/zontijd/start.sh"


def check_log(path: str = LOG) -> tuple[str, str]:
    if not os.path.exists(path):
        return FAIL, "No live log yet (~/zontijd-live.log)"
    with open(path, encoding="utf-8", errors="replace") as fh:
        tail = fh.readlines()[-200:]
    last = next((ln.strip() for ln in reversed(tail) if ln.strip()), "")
    errors = [ln for ln in tail[-40:] if "failed" in ln.lower() or "traceback" in ln.lower()]
    age = ago(time.time() - os.path.getmtime(path))
    if any("Traceback" in ln for ln in tail[-15:]):
        return FAIL, f"Live log ends in a crash ({age}): {last[:120]}"
    if len(errors) >= 5:
        return WARN, f"{len(errors)} recent errors in the log, last: {errors[-1].strip()[:120]}"
    return OK, f"Live log updated {age}: {last[:100]}"


def check_p1() -> tuple[str, str]:
    host = os.environ.get("P1_HOST", "")
    if not host:
        return FAIL, f"P1_HOST not set. Fix: {restart_hint()}"
    import live_surplus
    try:
        w = float(live_surplus.read_meter(host)["active_power_w"])
    except Exception as exc:
        return FAIL, (f"P1 reader at {host} not answering ({str(exc)[:60]}). Fix: is it powered and on Wi-Fi? "
                      "Find it: python find_reader.py (new address? run start.sh again)")
    word = "exporting" if w < 0 else "using"
    return OK, f"P1 meter at {host}: {word} {abs(w):.0f} W"


def check_enphase() -> tuple[str, str]:
    import enphase
    s = enphase.load_settings()
    if not s or not s.get("host"):
        return SKIP, "Enphase not set up (optional: sh ~/zontijd/setup_enphase.sh)"
    watts, lifetime = enphase.Envoy(s).production()
    return OK, f"Enphase at {s['host']}: {watts:.0f} W now, {lifetime:,.0f} kWh lifetime"


def check_zaptec() -> tuple[str, str]:
    import zaptec
    creds = zaptec.load_credentials()
    if not creds:
        return SKIP, "Zaptec not set up (optional: sh ~/zontijd/setup_zaptec.sh)"
    chargers = zaptec.ZaptecClient(*creds).chargers()
    if not chargers:
        return FAIL, "Zaptec login works but no charger found"
    ch = chargers[0]
    mode = int(ch.get("OperatingMode", 0))
    names = {1: "no car", 2: "car waiting", 3: "charging", 5: "finished"}
    return OK, f"Zaptec charger {ch.get('Name') or ch.get('Id')}: {names.get(mode, f'status {mode}')}"


def check_homeconnect() -> tuple[str, str]:
    import homeconnect
    tokens = homeconnect.load_tokens()
    if not tokens:
        return SKIP, "Home Connect not set up (optional: sh ~/zontijd/setup_homeconnect.sh)"
    apps = homeconnect.HomeConnect(tokens).appliances()
    if not apps:
        return WARN, "Home Connect login works but no appliances. Add them in the Home Connect app"
    off = [a.get("name") or a.get("type") for a in apps if not a.get("connected")]
    names = ", ".join(a.get("name") or a.get("type") for a in apps)
    if off:
        return WARN, f"Home Connect: {', '.join(off)} offline. Reconnect to Wi-Fi in the Home Connect app"
    return OK, f"Home Connect: {names}"


def check_gas() -> tuple[str, str]:
    host = os.environ.get("P1_HOST", "")
    if not host:
        return SKIP, "Gas: P1_HOST not set"
    import live_surplus
    m3 = live_surplus.read_meter(host).get("total_gas_m3")
    if m3 is None:
        return SKIP, "Gas: the P1 doesn't report a gas meter (no gas meter linked to the smart meter)"
    return OK, f"Gas meter via P1: {float(m3):,.3f} m³"


def check_boiler() -> tuple[str, str]:
    import heating
    rs = heating.load_json(heating.REMEHA_FILE)
    if not rs or not rs.get("email"):
        return SKIP, "Boiler not set up (optional: sh ~/zontijd/setup_heating.sh)"
    b = heating.boiler_summary(heating.Remeha(rs).dashboard())
    if not b:
        return WARN, "Remeha login works but no boiler on this account"
    if not b["online"]:
        return WARN, "Boiler is offline in the Remeha app (Wi-Fi?)"
    fault = heating.fault_text(b["fault"])
    if fault:
        return WARN, f"Boiler reports a fault: {fault}"
    return OK, f"Boiler: room {b['room']} °C (set {b['setpoint']}), {b['pressure']} bar"


def check_floor() -> tuple[str, str]:
    import heating
    fs = heating.load_floor()
    if not fs:
        return SKIP, "Floor heating not set up (optional: sh ~/zontijd/setup_floor.sh)"
    f = heating.Floor(fs).read()
    return OK, f"Floor heating: floor {f['floor']} °C, set {f['floor_set']} °C, {'heating' if f['floor_heating'] else 'idle'}"


def charger_kind() -> str:
    """CHARGER from ~/.zontijd-env (zaptec, ocpp or none), as live_surplus.py picks it."""
    import chargers
    if not os.environ.get("CHARGER"):
        try:
            with open(os.path.expanduser("~/.zontijd-env"), encoding="utf-8") as fh:
                for line in fh:
                    if line.startswith("CHARGER="):
                        os.environ["CHARGER"] = line.split("=", 1)[1].strip()
        except OSError:
            pass
    return chargers.kind()


def check_ocpp(status_file: str | None = None) -> tuple[str, str]:
    import ocpp_server
    if charger_kind() != "ocpp":
        return SKIP, "OCPP charger not set up (optional, for Alfen/Wallbox/Peblar/ABB: sh ~/zontijd/setup_ocpp.sh)"
    try:
        with open(status_file or ocpp_server.STATUS_FILE, encoding="utf-8") as fh:
            st = json.load(fh)
    except (OSError, ValueError):
        return FAIL, "OCPP charger never connected. Set its OCPP URL to ws://<phone IP>:9000/ (see setup_ocpp.sh)"
    seen = time.time() - float(st.get("last_seen") or 0)
    name = f"{st.get('vendor', '')} {st.get('model', '')}".strip() or st.get("id", "charger")
    if not st.get("connected") or seen > ocpp_server.STALE_S:
        return FAIL, f"OCPP charger {name} last heard {ago(seen)}. Is the phone's IP still the same?"
    extra = " (paused by ZonTijd)" if st.get("paused") else ""
    return OK, f"OCPP charger {name}: {st.get('status') or 'connected'}{extra}"


def check_smart() -> tuple[str, str]:
    import smart_charge
    if charger_kind() == "none":
        return SKIP, "Smart charging needs a connected charger (Zaptec or OCPP)"
    mode = smart_charge.read_mode()
    text = {"on": "on (ZonTijd starts and pauses charging)", "dry": "dry run (only says what it would do)",
            "off": "off (alerts only)"}.get(mode, mode)
    return OK, f"Smart charging: {text}. Change: sh ~/zontijd/ev.sh on|dry|off"


def check_prices() -> tuple[str, str]:
    import zontijd as z
    now = datetime.now(z.TZ)
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    prices = z.fetch_market_prices(start, start + timedelta(days=2) - timedelta(seconds=1))
    today = [h for h in prices if h.date() == now.date()]
    tomorrow = [h for h in prices if h.date() > now.date()]
    if len(today) < 23:
        return FAIL, f"Only {len(today)} prices for today"
    kind = "fixed rates" if now.date() < z.dynamic_from() else "dynamic prices"
    t = z.tariff_from_env(now.date())
    h = now.replace(minute=0, second=0, microsecond=0)
    price_now = f", now €{t.import_price(prices[h]):.2f}/kWh" if h in prices else ""
    more = "tomorrow's too" if tomorrow else "tomorrow's come after 13:00"
    return OK, f"Prices: today's {kind}{price_now}; {more}"


def check_ntfy() -> tuple[str, str]:
    import zontijd as z
    topic = z.sys_topic()
    if not topic:
        return FAIL, "NTFY_TOPIC not set in the boot script"
    msgs = z.poll_ntfy(topic, z.env_str("NTFY_SERVER", "https://ntfy.sh"), "12h")
    hb = [m for m in msgs if m["message"].startswith("hb")]
    if not hb:
        return WARN, "ntfy reachable, but no heartbeat from this phone in 12 h (live script just started?)"
    age = time.time() - hb[-1]["time"]
    mark = OK if age < 40 * 60 else WARN
    return mark, f"ntfy reachable; last heartbeat {ago(age)} ({hb[-1]['message']})"


def check_dashboard() -> tuple[str, str]:
    port = os.environ.get("DASHBOARD_PORT", "8765")
    if port == "off":
        return SKIP, "Dashboard turned off"
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=40) as r:
        size = len(r.read())
    import dashboard
    return OK, f"Dashboard: http://{dashboard.lan_ip()}:{port} ({size // 1024} KB page)"


def check_cloud() -> tuple[str, str]:
    import cloud
    cfg = cloud.load_config()
    if not cfg:
        return SKIP, "Online dashboard not set up (optional: sh setup_cloud.sh)"
    age = cloud.last_push_age()
    if age is None:
        return WARN, f"Online dashboard {cfg.get('url')}: no upload yet"
    mark = OK if age < 3600 else WARN
    return mark, f"Online dashboard {cfg.get('url')}: last upload {ago(age)}"


def check_live() -> tuple[str, str]:
    import live
    cfg = live.load_config()
    if not cfg:
        return SKIP, "Locked online page not set up (optional: sh setup_live.sh)"
    age = live.last_push_age()
    if age is None:
        return WARN, f"Locked online page {live.pages_url(cfg['repo'])}: nothing sent yet"
    return (OK if age < 2 * 3600 else WARN), f"Locked online page {live.pages_url(cfg['repo'])}: last sent {ago(age)}"


def repo_slug() -> str:
    try:
        url = subprocess.run(["git", "config", "--get", "remote.origin.url"], capture_output=True, text=True,
                             timeout=10, cwd=os.path.dirname(os.path.abspath(__file__))).stdout.strip()
    except Exception:
        url = ""
    m = re.search(r"github\.com[:/](.+?/.+?)(\.git)?$", url)
    return m.group(1) if m else "sunil-babu/zontijd"


def check_github() -> tuple[str, str]:
    if plus_live():
        return SKIP, "Daily plan: sent by this device at 14:00 (Plus Live)"
    url = f"https://api.github.com/repos/{repo_slug()}/actions/workflows/daily.yml/runs?per_page=5"
    req = urllib.request.Request(url, headers={"User-Agent": "zontijd-check", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        runs = json.load(r).get("workflow_runs", [])
    runs = [x for x in runs if x.get("head_branch") == "main"] or runs
    if not runs:
        return WARN, "No daily runs found on GitHub"
    run = runs[0]
    when = datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))
    age = (datetime.now(when.tzinfo) - when).total_seconds()
    if run.get("status") != "completed":
        return OK, f"Daily run on GitHub is running now (started {ago(age)})"
    if run.get("conclusion") != "success":
        return FAIL, f"Last daily run on GitHub {run.get('conclusion')} ({ago(age)}): {run.get('html_url')}"
    mark = OK if age < 26 * 3600 else WARN
    return mark, f"Last daily run on GitHub succeeded {ago(age)}"


def check_code() -> tuple[str, str]:
    here = os.path.dirname(os.path.abspath(__file__))
    try:
        subprocess.run(["git", "fetch", "-q", "origin", "main"], cwd=here, timeout=30, capture_output=True)
        behind = subprocess.run(["git", "rev-list", "--count", "HEAD..origin/main"], cwd=here, timeout=10,
                                capture_output=True, text=True).stdout.strip()
    except Exception as exc:
        return WARN, f"Couldn't compare with GitHub: {exc}"
    if behind and behind != "0":
        return WARN, f"Code is {behind} update(s) behind (updates itself at 04:00). Now: cd ~/zontijd; git pull; then {restart_hint()}"
    return OK, "Code is up to date"


CHECKS = [
    ("plus", check_plus_live), ("live", check_running), ("autostart", check_autostart), ("log", check_log), ("p1", check_p1), ("enphase", check_enphase),
    ("zaptec", check_zaptec), ("ocpp", check_ocpp), ("smart", check_smart), ("homeconnect", check_homeconnect),
    ("gas", check_gas), ("boiler", check_boiler), ("floor", check_floor), ("prices", check_prices), ("ntfy", check_ntfy),
    ("dashboard", check_dashboard), ("cloud", check_cloud), ("pages", check_live), ("github", check_github), ("code", check_code),
]


def run_one(fn) -> tuple[str, str]:
    try:
        return fn()
    except Exception as exc:
        label = fn.__name__.replace("check_", "").replace("_", " ")
        return FAIL, f"{label}: {str(exc)[:150]}"


def main() -> int:
    load_boot_env()
    load_env_file()
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    print("ZonTijd check (read-only) ...")
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda c: run_one(c[1]), CHECKS))
    for mark, text in results:
        print(f"{mark} {text}")
    fails = sum(m == FAIL for m, _ in results)
    warns = sum(m == WARN for m, _ in results)
    print()
    print("All good 👍" if not fails and not warns else
          f"{fails} problem(s), {warns} warning(s). " + ("Stuck? Send a screenshot of this to zontijdrapport@gmail.com."
                                                         if plus_live() else "Send this screen to Claude if unsure."))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
