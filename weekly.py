#!/usr/bin/env python3
"""ZonTijd weekly summary: last week's electricity in one notification, compared with the week before.

Runs on the phone as part of live_surplus.py (Monday morning, after 09:00), from the same
data as the monthly report: the hourly meter log (~/zontijd-meter.csv), prices from
zontijd.py, car charging from Zaptec, and your laundry answers from feedback.py.

Run by hand for last week:           python weekly.py
For the week starting on a Monday:   python weekly.py 2026-11-30
Print without sending:               python weekly.py --dry
"""

from __future__ import annotations

import sys
from datetime import date, datetime, timedelta

import feedback
import monthly
import selfuse
import zontijd as z


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def bounds(first: date, days: int) -> tuple[datetime, datetime]:
    start = datetime(first.year, first.month, first.day, tzinfo=z.TZ)
    return start, start + timedelta(days=days) - timedelta(seconds=1)


def price_bands(prices: dict) -> dict[datetime, str]:
    """'cheap' / 'mid' / 'expensive' per hour, by thirds of that day's prices.

    With dynamic prices that is the 8 cheapest and 8 priciest hours. With Vandebron's fixed
    rates it gives 01-06 cheap, 12-16 mid and the peak hours (06-12, 16-01) expensive.
    """
    by_day: dict[date, list[float]] = {}
    for h, p in prices.items():
        by_day.setdefault(h.date(), []).append(p)
    cuts = {}
    for d, ps in by_day.items():
        s = sorted(ps)
        k = len(s) // 3
        cuts[d] = (s[0], s[k], s[-1 - k], s[-1])
    out = {}
    for h, p in prices.items():
        lowest, lo, hi, highest = cuts[h.date()]
        if highest - lowest < 1e-9:
            out[h] = "mid"
        elif p < lo or p == lowest:
            out[h] = "cheap"
        elif p > hi or p == highest:
            out[h] = "expensive"
        else:
            out[h] = "mid"
    return out


def period_stats(usage: dict, prices: dict, tariff, start: datetime, end: datetime) -> dict | None:
    """Grid and solar numbers for start..end. None if there is no meter data in that period."""
    hours = {h: u for h, u in usage.items() if start <= h <= end and h in prices}
    if not hours:
        return None
    bands = price_bands({h: prices[h] for h in prices if start <= h <= end})
    imp = sum(u[0] for u in hours.values())
    exp = sum(u[1] for u in hours.values())
    imp_cost = sum(u[0] * tariff.import_price(prices[h]) for h, u in hours.items())
    exp_value = sum(u[1] * tariff.solar_value(prices[h]) for h, u in hours.items())
    flat_avg = sum(tariff.import_price(prices[h]) for h in hours) / len(hours)
    daily: dict[date, list[float]] = {}
    for h, u in hours.items():
        d = daily.setdefault(h.date(), [0.0, 0.0, 0.0])
        d[0] += u[0]
        d[1] += u[1]
        d[2] += u[0] * tariff.import_price(prices[h])
    return {
        "import": imp, "export": exp, "cost": imp_cost, "export_value": exp_value,
        "net": imp_cost - exp_value, "avg_paid": imp_cost / imp if imp else 0.0, "flat_avg": flat_avg,
        "timing": (flat_avg - (imp_cost / imp if imp else 0.0)) * imp,
        "cheap_share": sum(u[0] for h, u in hours.items() if bands.get(h) == "cheap") / imp if imp else 0.0,
        "expensive_share": sum(u[0] for h, u in hours.items() if bands.get(h) == "expensive") / imp if imp else 0.0,
        "days": len(daily), "daily": daily,
    }


def laundry_between(store: dict, first: date, last: date) -> tuple[int, int, float]:
    """(laundry days, days at the tip time, real saving) from the evening answers."""
    days = tip = 0
    saving = 0.0
    for day, ans in store.get("answers", {}).items():
        if not first.isoformat() <= day <= last.isoformat() or ans.get("laundry") not in ("tip", "other"):
            continue
        days += 1
        if ans["laundry"] == "tip":
            tip += 1
            apps = store.get("plans", {}).get(day, {}).get("apps", {})
            saving += sum(apps[n]["avg"] - apps[n]["cost"] for n in ("Washer", "Dryer") if n in apps)
    return days, tip, saving


def trend(now: float, before: float | None, good_down: bool = True) -> str:
    """' (↓ 12% vs last week)' style suffix, or '' when there is nothing sensible to compare."""
    if before is None or before <= 0 or abs(now - before) < 0.05 * before:
        return " (about the same as last week)" if before and before > 0 else ""
    pct = (now - before) / before
    arrow = "↓" if pct < 0 else "↑"
    good = (pct < 0) == good_down
    return f" ({arrow} {abs(pct):.0%} vs last week{' 👍' if good else ''})"


def build_weekly(first: date, usage: dict, prices: dict, tariff, ev_sessions: list[dict],
                 store: dict | None = None, solar: dict | None = None, solar_source: str | None = None) -> str:
    store = store or {"plans": {}, "answers": {}}
    last = first + timedelta(days=6)
    start, end = bounds(first, 7)
    prev_start, prev_end = bounds(first - timedelta(days=7), 7)
    cur = period_stats(usage, prices, tariff, start, end)
    prev = period_stats(usage, prices, tariff, prev_start, prev_end)
    # Only compare like with like: a half-logged previous week would make every arrow wrong.
    if prev and cur and prev["days"] < cur["days"]:
        prev = None

    week_no = first.isocalendar()[1]
    span = f"{first:%-d %b}–{last:%-d %b}" if first.month != last.month else f"{first:%-d}–{last:%-d %b}"
    lines = [f"📅 ZonTijd week {week_no} ({span})"]
    if cur:
        if cur["days"] < 7:
            lines[0] += f", {cur['days']} day{'s' if cur['days'] != 1 else ''} of meter data"
        lines.append(f"🔌 From the grid: {cur['import']:.0f} kWh ≈ €{cur['cost']:.2f}"
                     + trend(cur["import"], prev and prev["import"]))
        if cur["export"] >= 0.5:
            lines.append(f"☀️ Sent back: {cur['export']:.0f} kWh ≈ €{cur['export_value']:.2f}"
                         + trend(cur["export"], prev and prev["export"], good_down=False))
            lines.append(f"💶 Net energy cost ≈ €{cur['net']:.2f}")
        lines += selfuse.weekly_lines(usage, solar or {}, solar_source, prices, tariff, start, end)
        lines.append(f"🌙 {cur['cheap_share']:.0%} of grid power in the cheapest hours, "
                     f"{cur['expensive_share']:.0%} in the priciest")
        if cur["daily"]:
            dear = max(cur["daily"].items(), key=lambda kv: kv[1][2])
            lines.append(f"📈 Biggest day: {dear[0]:%A} ({dear[1][0]:.0f} kWh, €{dear[1][2]:.2f})")
    else:
        lines.append("🔌 No home meter data for this week (is the phone running?).")

    l_days, l_tip, l_saving = laundry_between(store, first, last)
    real = 0.0
    if l_days:
        lines.append(f"👕 Laundry: {l_days} day{'s' if l_days != 1 else ''}, {l_tip} at the tip time"
                     + (f", saving ≈ €{l_saving:.2f}" if l_tip else ""))
        real += l_saving
    ev = feedback.ev_summary([s for s in ev_sessions if start <= s["start"] <= end], prices, tariff,
                             store.get("plans", {}))
    if ev:
        lines.append(f"🚗 Car: {ev['charges']} charge{'s' if ev['charges'] != 1 else ''}, "
                     f"{ev['kwh']:.0f} kWh ≈ €{ev['cost']:.2f}"
                     + (f" (€{ev['cost'] / ev['kwh']:.3f}/kWh)" if ev["kwh"] else ""))
        real += ev["saving"]
    if l_days or ev:
        lines.append(f"✅ Saved by following tips ≈ €{real:.2f}")
    if cur or l_days or ev:
        lines.append("Estimates, excluding fixed costs.")
    return "\n".join(lines)


def ev_sessions_between(start: datetime, end: datetime) -> list[dict]:
    try:
        import zaptec
        creds = zaptec.load_credentials()
        return zaptec.ZaptecClient(*creds).sessions(start, end, z.TZ) if creds else []
    except Exception as exc:
        print(f"Zaptec sessions unavailable: {exc}", file=sys.stderr)
        return []


def make_weekly(first: date) -> str:
    start, _ = bounds(first - timedelta(days=7), 14)
    _, end = bounds(first, 7)
    prices = z.fetch_market_prices(start, end)
    solar, source = selfuse.load_solar()
    return build_weekly(first, monthly.hourly_usage(monthly.read_log()), prices, z.tariff_from_env(first),
                        ev_sessions_between(*bounds(first, 7)), feedback.load(), solar, source)


def main(argv: list[str]) -> int:
    args = [a for a in argv if not a.startswith("--")]
    first = week_start(date.fromisoformat(args[0])) if args else week_start(date.today()) - timedelta(days=7)
    msg = make_weekly(first)
    print(msg)
    topic = z.env_str("NTFY_TOPIC")
    if topic and "--dry" not in argv:
        z.send_ntfy(topic, msg, z.env_str("NTFY_SERVER", "https://ntfy.sh"), title="ZonTijd week")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
