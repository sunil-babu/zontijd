"""ZonTijd feedback: did you actually follow the tips, and what did that really save?

Runs on the phone as part of live_surplus.py.

- Each afternoon the daily run posts tomorrow's plan (with costs) to the hidden "-sys" ntfy
  topic. The phone copies it into ~/zontijd-feedback.json.
- In the evening the phone asks "Did you do laundry today?" with three buttons. Tapping one
  posts your answer to the hidden topic, and the phone stores it.
- Car charging needs no question: Zaptec reports when the car actually charged.
- The monthly report then counts only what really happened.
"""

from __future__ import annotations

import json
import os
import urllib.request
from datetime import date, datetime, timedelta

import zontijd as z

STORE_FILE = os.path.expanduser("~/zontijd-feedback.json")
KEEP_DAYS = 120
ANSWERS = {"tip": "✅ At tip time", "other": "🕒 Other time", "none": "❌ No laundry"}


def load(path: str = STORE_FILE) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception:
        data = {}
    data.setdefault("plans", {})
    data.setdefault("answers", {})
    data.setdefault("asked", "")
    return data


def save(store: dict, path: str = STORE_FILE) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(store, fh)
    os.replace(tmp, path)


def ingest(store: dict, msgs: list[dict], today: date) -> bool:
    """Copy plans and answers from the hidden topic into the store. True if anything changed."""
    changed = False
    for m in msgs:
        text = m["message"]
        if text.startswith("plan "):
            try:
                plan = json.loads(text[5:])
            except ValueError:
                continue
            if store["plans"].get(plan.get("day")) != plan:
                store["plans"][plan["day"]] = plan
                changed = True
        elif text.startswith("fb "):
            parts = text.split()
            if len(parts) == 4 and parts[3] in ANSWERS:
                _, day, what, answer = parts
                if store["answers"].setdefault(day, {}).get(what) != answer:
                    store["answers"][day][what] = answer
                    changed = True
    cutoff = (today - timedelta(days=KEEP_DAYS)).isoformat()
    for key in ("plans", "answers"):
        for day in [d for d in store[key] if d < cutoff]:
            del store[key][day]
            changed = True
    return changed


def laundry_slot(plan: dict) -> tuple[str, str] | None:
    """('10:00', '14:00') covering washer then dryer, from a stored plan."""
    apps = plan.get("apps", {})
    w, d = apps.get("Washer"), apps.get("Dryer")
    if not w:
        return None
    last = d or w
    h, m = (int(x) for x in last["start"].split(":"))
    end = (datetime(2000, 1, 1, h, m) + timedelta(hours=last["hours"])).strftime("%H:%M")
    return w["start"], end


def question_due(store: dict, now: datetime, ask_at: str) -> bool:
    day = now.date().isoformat()
    h, m = (int(x) for x in ask_at.split(":"))
    return (now.hour, now.minute) >= (h, m) and store["asked"] != day and day in store["plans"] \
        and "laundry" not in store["answers"].get(day, {}) and laundry_slot(store["plans"][day]) is not None


def send_question(store: dict, now: datetime, topic: str, sys_topic: str, server: str) -> None:
    day = now.date().isoformat()
    start, end = laundry_slot(store["plans"][day])
    url = f"{server.rstrip('/')}/{sys_topic}"
    body = {
        "topic": topic, "title": "ZonTijd: quick check", "tags": ["basket"],
        "message": f"Did you do laundry today? The tip was {start}–{end}. "
                   "One tap helps ZonTijd show what you really saved.",
        "actions": [{"action": "http", "label": label, "url": url, "method": "POST",
                     "body": f"fb {day} laundry {key}", "clear": True}
                    for key, label in ANSWERS.items()],
    }
    req = urllib.request.Request(server.rstrip("/") + "/", data=json.dumps(body).encode("utf-8"),
                                 headers={**z.UA, "Content-Type": "application/json"}, method="POST")
    urllib.request.urlopen(req, timeout=30).read()
    store["asked"] = day


# ---------------------------------------------------------------- monthly numbers

def laundry_summary(store: dict, year: int, month: int) -> tuple[int, int, int, float]:
    """(days at tip time, days at another time, days answered, real saving in EUR)."""
    prefix = f"{year:04d}-{month:02d}-"
    tip = other = answered = 0
    saving = 0.0
    for day, ans in store["answers"].items():
        if not day.startswith(prefix) or "laundry" not in ans:
            continue
        answered += 1
        if ans["laundry"] == "tip":
            tip += 1
            apps = store["plans"].get(day, {}).get("apps", {})
            for name in ("Washer", "Dryer"):
                if name in apps:
                    saving += apps[name]["avg"] - apps[name]["cost"]
        elif ans["laundry"] == "other":
            other += 1     # unknown time: counted as an average time, so no saving claimed
    return tip, other, answered, saving


def ev_summary(sessions: list[dict], prices: dict, tariff, plans: dict) -> dict | None:
    """Real car charging cost and saving vs charging at an average time of the same day.

    Uses Zaptec's per-hour energy when available; otherwise spreads each charge evenly over
    the time the car was plugged in (an estimate, and said so).
    """
    if not sessions:
        return None
    by_day: dict[date, list[float]] = {}
    for h, p in prices.items():
        by_day.setdefault(h.date(), []).append(tariff.import_price(p, h))
    day_avg = {d: sum(v) / len(v) for d, v in by_day.items()}

    kwh = cost = saving = in_tip = 0.0
    estimated = False
    for s in sessions:
        hourly = s.get("hourly")
        if not hourly:
            estimated = True
            hs = [h for h in prices if s["start"] - timedelta(hours=1) < h < s["end"]]
            hs = hs or [s["start"].replace(minute=0, second=0, microsecond=0)]
            hourly = {h: s["kwh"] / len(hs) for h in hs}
        for h, e in hourly.items():
            if h not in prices:
                continue
            price = tariff.import_price(prices[h], h)
            kwh += e
            cost += e * price
            saving += e * (day_avg.get(h.date(), price) - price)
            ev = plans.get(h.date().isoformat(), {}).get("apps", {}).get("EV charging")
            if ev:
                sh, sm = (int(x) for x in ev["start"].split(":"))
                start = h.replace(hour=sh, minute=sm)
                if start <= h < start + timedelta(hours=ev["hours"]):
                    in_tip += e
    return {"charges": len(sessions), "kwh": kwh, "cost": cost, "saving": saving,
            "tip_share": in_tip / kwh if kwh else 0.0, "estimated": estimated,
            "has_plans": any(d.startswith(f"{sessions[0]['start']:%Y-%m}") for d in plans)}


def report_lines(store: dict, year: int, month: int, ev: dict | None) -> list[str]:
    lines = []
    tip, other, answered, l_saving = laundry_summary(store, year, month)
    real = 0.0
    if answered:
        n = tip + other
        lines.append(f"👕 Laundry: {n} day{'s' if n != 1 else ''}, {tip} at the tip time"
                     + (f", saving ≈ €{l_saving:.2f}" if tip else ""))
        real += l_saving
    if ev:
        line = f"🚗 Car: {ev['charges']} charges, {ev['kwh']:.0f} kWh ≈ €{ev['cost']:.2f}"
        if ev["kwh"]:
            line += f" (€{ev['cost'] / ev['kwh']:.3f}/kWh)"
        lines.append(line)
        if ev["has_plans"]:
            lines.append(f"   {ev['tip_share']:.0%} of it in the tip hours")
        word = "saved" if ev["saving"] >= 0 else "cost an extra"
        lines.append(f"   Timing {word} ≈ €{abs(ev['saving']):.2f} vs an average time"
                     + (" (estimate: no hourly data from Zaptec)" if ev["estimated"] else ""))
        real += ev["saving"]
    if answered or ev:
        lines.append(f"✅ Saved by following tips ≈ €{real:.2f} (only what really happened)")
    return lines
