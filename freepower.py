"""Free-power alerts: "power is free from 13:00 to 15:00, use it now".

On sunny, windy days the day-ahead market price drops below zero. On a dynamic contract you
then pay only taxes and the supplier fee, and when the market falls far enough below zero even
those are covered: power is free or you get paid to use it. Sending solar back at those hours
costs you money (from 2027, without net metering).

Works with any dynamic supplier: prices come from the day-ahead market (EnergyZero or
Energy-Charts, see zontijd.py) and your own fees (SUPPLIER_MARKUP, ENERGY_TAX, FEED_IN_FEE).
  - The daily plan names tomorrow's free and negative hours.
  - The phone sends a heads-up FREE_LEAD minutes (default 15) before such a window starts.
  - FREE_BELOW (default 0.00) = all-in price per kWh that counts as "free".
  - FREE_ALERTS=off stops the phone alerts.
Before your dynamic contract starts (DYNAMIC_FROM) your fixed rates apply, so the phone stays
quiet and the daily plan only mentions negative market hours as a preview.
"""

from __future__ import annotations

import os
from datetime import date, datetime, timedelta

USE_IT = "washer, dryer, dishwasher, car, boiler/heat pump"


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


def free_below() -> float:
    return float(env("FREE_BELOW", "0"))


def runs(hours: list[datetime]) -> list[tuple[datetime, datetime]]:
    """Consecutive hours -> [(first hour, end)], end = the hour after the last."""
    out: list[tuple[datetime, datetime]] = []
    for h in sorted(hours):
        if out and h - out[-1][1] < timedelta(minutes=61):
            out[-1] = (out[-1][0], h + timedelta(hours=1))
        else:
            out.append((h, h + timedelta(hours=1)))
    return out


def span(a: datetime, b: datetime) -> str:
    return f"{a:%H}:00–{b:%H}:00"


def windows(prices: dict[datetime, float], t, day: date | None = None) -> list[dict]:
    """Free windows (all-in price at or below FREE_BELOW) and negative-market windows.

    [{"start", "end", "kind": "free"|"negative", "low": cheapest all-in €/kWh, "export_costs": bool}]
    Only on a dynamic contract: with fixed rates the market price doesn't reach your bill.
    """
    if not t.dynamic:
        return []
    hours = {h: p for h, p in prices.items() if day is None or h.date() == day}
    limit = free_below()
    free = [h for h, p in hours.items() if t.import_price(p, h) <= limit]
    neg = [h for h, p in hours.items() if p < 0 and h not in free]
    out = []
    for kind, hs in (("free", free), ("negative", neg)):
        for a, b in runs(hs):
            inside = [(p, h) for h, p in hours.items() if a <= h < b]
            out.append({"start": a, "end": b, "kind": kind,
                        "low": min(t.import_price(p, h) for p, h in inside),
                        "export_costs": not t.at(a).net_metering and min(t.solar_value(p, h) for p, h in inside) < 0})
    return sorted(out, key=lambda w: w["start"])


def plan_lines(prices: dict[datetime, float], t, day: date) -> list[str]:
    """Lines for the daily plan."""
    out = []
    for w in windows(prices, t, day):
        export = " Sending solar back then costs you money." if w["export_costs"] else ""
        if w["kind"] == "free":
            head = "You get paid to use power" if w["low"] < 0 else "Power is free"
            out.append(f"🆓 {head} {span(w['start'], w['end'])} (down to €{w['low']:.2f}/kWh all-in). "
                       f"Save the {USE_IT} for then!{export}")
        else:
            out.append(f"💸 Negative market prices {span(w['start'], w['end'])}: power costs only "
                       f"€{w['low']:.2f}/kWh then. Use it!{export}")
    return out


def preview_line(market: dict[datetime, float], t_dynamic, day: date, switch: date) -> str | None:
    """Before the dynamic contract: tomorrow's negative market hours, and what they'd cost on dynamic rates."""
    neg = [h for h, p in market.items() if h.date() == day and p < 0]
    if not neg:
        return None
    a, b = runs(neg)[0]
    low = min(t_dynamic.import_price(market[h], h) for h in neg)
    word = "free" if low <= free_below() else f"€{low:.2f}/kWh"
    return (f"💡 Market price below zero {span(a, b)}. Your fixed rates don't change, but from "
            f"{switch:%d %b} power would cost {word} then and I'll tell you to use it.")


class LiveAlert:
    """Phone heads-up shortly before (or as soon as it notices) a free or negative window."""

    def __init__(self, lead_min: float | None = None):
        self.lead = timedelta(minutes=float(env("FREE_LEAD", "15")) if lead_min is None else lead_min)

    def check(self, now: datetime, prices: dict[datetime, float], t, state: dict) -> str | None:
        if env("FREE_ALERTS").lower() == "off":
            return None
        for w in windows(prices, t):
            if w["kind"] == "negative" and not w["export_costs"]:
                continue          # cheap but not free, and exporting is fine: the plan said it, no ping
            if not (w["start"] - self.lead <= now < w["end"]):
                continue
            key = w["start"].isoformat()
            if key in state.get("free_sent", []):
                continue
            state["free_sent"] = (state.get("free_sent", []) + [key])[-10:]
            when = f"from {w['start']:%H}:00 to {w['end']:%H}:00" if now < w["start"] else f"until {w['end']:%H}:00"
            if w["kind"] == "free":
                head = "you get paid to use power" if w["low"] < 0 else "power is free"
                msg = f"🆓 {head[0].upper() + head[1:]} {when}, use it now: {USE_IT}."
            else:
                msg = (f"💸 Sending solar back costs you money {when} (market price below zero). "
                       f"Use it at home now: {USE_IT}. Power from the grid costs only €{w['low']:.2f}/kWh.")
            if w["kind"] == "free" and w["export_costs"]:
                msg += " Sending solar back costs money then, so use your own first."
            return msg
        return None
