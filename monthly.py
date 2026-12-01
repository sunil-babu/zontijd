#!/usr/bin/env python3
"""ZonTijd monthly overview: what your electricity cost last month, and what timing saved.

Data comes from the hourly meter log that live_surplus.py writes on the phone
(~/zontijd-meter.csv: time, total import kWh, total export kWh), prices from zontijd.py
(fixed rates before the dynamic contract starts, day-ahead prices after), and car
charging sessions from Zaptec if it is connected. Whether you followed the tips comes from
feedback.py (your answers to the evening question, and Zaptec's charging times).

Run by hand for the month so far:   python monthly.py
For a given month:                  python monthly.py 2026-12
"""

from __future__ import annotations

import csv
import os
import sys
from datetime import date, datetime, timedelta

import feedback
import zontijd as z

METER_LOG = os.path.expanduser("~/zontijd-meter.csv")


def log_meter(ts: datetime, import_kwh: float, export_kwh: float, path: str = METER_LOG) -> None:
    new = not os.path.exists(path)
    with open(path, "a", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        if new:
            w.writerow(["time", "import_kwh", "export_kwh"])
        w.writerow([ts.isoformat(timespec="minutes"), f"{import_kwh:.3f}", f"{export_kwh:.3f}"])


def read_log(path: str = METER_LOG) -> list[tuple[datetime, float, float]]:
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as fh:
        return [(datetime.fromisoformat(r["time"]), float(r["import_kwh"]), float(r["export_kwh"]))
                for r in csv.DictReader(fh)]


def hourly_usage(rows: list[tuple[datetime, float, float]]) -> dict[datetime, tuple[float, float]]:
    """Import/export kWh per clock hour. Gaps (phone offline) are spread evenly over the missing hours."""
    out: dict[datetime, tuple[float, float]] = {}
    for (t0, i0, e0), (t1, i1, e1) in zip(rows, rows[1:]):
        h0 = t0.replace(minute=0, second=0, microsecond=0)
        h1 = t1.replace(minute=0, second=0, microsecond=0)
        n = max(1, round((h1 - h0).total_seconds() / 3600))
        di, de = max(0.0, i1 - i0), max(0.0, e1 - e0)
        for k in range(n):
            h = h0 + timedelta(hours=k)
            pi, pe = out.get(h, (0.0, 0.0))
            out[h] = (pi + di / n, pe + de / n)
    return out


def month_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    start = datetime(year, month, 1, tzinfo=z.TZ)
    nxt = datetime(year + (month == 12), month % 12 + 1, 1, tzinfo=z.TZ)
    return start, nxt - timedelta(seconds=1)


def build_report(year: int, month: int, usage: dict, prices: dict, tariff, ev_sessions: list[dict],
                 store: dict | None = None, solar: dict | None = None, solar_source: str | None = None) -> str:
    start, end = month_bounds(year, month)
    hours = {h: u for h, u in usage.items() if start <= h <= end and h in prices}
    title = f"📊 ZonTijd {start:%B %Y}"
    lines = [title]
    if hours:
        imp = sum(u[0] for u in hours.values())
        exp = sum(u[1] for u in hours.values())
        imp_cost = sum(u[0] * tariff.import_price(prices[h]) for h, u in hours.items())
        exp_value = sum(u[1] * tariff.solar_value(prices[h]) for h, u in hours.items())
        avg_paid = imp_cost / imp if imp else 0
        flat_avg = sum(tariff.import_price(prices[h]) for h in hours) / len(hours)
        saved = (flat_avg - avg_paid) * imp

        days = len({h.date() for h in hours})
        if days < (end.date() - start.date()).days + 1:
            lines[0] += f" ({days} day{'s' if days != 1 else ''} of meter data)"
        lines.append(f"🔌 From the grid: {imp:.0f} kWh ≈ €{imp_cost:.2f}")
        if exp >= 0.5:
            label = "credited (net metering)" if tariff.net_metering else "worth roughly"
            lines.append(f"☀️ Sent back: {exp:.0f} kWh, {label} ≈ €{exp_value:.2f}")
            lines.append(f"💶 Net energy cost ≈ €{imp_cost - exp_value:.2f}")
        import selfuse
        lines += selfuse.weekly_lines(usage, solar or {}, solar_source, prices, tariff, start, end)
        lines.append(f"⚖️ You paid €{avg_paid:.3f}/kWh on average, vs €{flat_avg:.3f} if spread evenly over the day")
        if saved >= 0.5:
            lines.append(f"🎉 Timing saved you about €{saved:.2f} this month")
        elif saved <= -0.5:
            lines.append(f"💡 Shifting more use to cheap hours could save about €{-saved:.2f}")
    else:
        lines.append("🔌 No home meter data for this month yet (the phone logs it from now on).")

    tips = feedback.report_lines(store or {"plans": {}, "answers": {}}, year, month,
                                 feedback.ev_summary(ev_sessions, prices, tariff, (store or {}).get("plans", {})))
    lines += tips
    if not hours and not tips:
        return "\n".join(lines)
    lines.append("Estimates, excluding fixed monthly costs.")
    return "\n".join(lines)


def ev_sessions_for(year: int, month: int) -> list[dict]:
    try:
        import zaptec
        creds = zaptec.load_credentials()
        if not creds:
            return []
        start, end = month_bounds(year, month)
        return zaptec.ZaptecClient(*creds).sessions(start, end, z.TZ)
    except Exception as exc:
        print(f"Zaptec sessions unavailable: {exc}", file=sys.stderr)
        return []


def make_report(year: int, month: int) -> str:
    start, end = month_bounds(year, month)
    prices = z.fetch_market_prices(start, end)
    usage = hourly_usage(read_log())
    import selfuse
    solar, source = selfuse.load_solar()
    return build_report(year, month, usage, prices, z.tariff_from_env(start.date()), ev_sessions_for(year, month),
                        feedback.load(), solar, source)


def main() -> int:
    if len(sys.argv) > 1:
        y, m = (int(x) for x in sys.argv[1].split("-"))
    else:
        today = date.today()
        y, m = today.year, today.month
    msg = make_report(y, m)
    print(msg)
    topic = z.env_str("NTFY_TOPIC")
    if topic:
        z.send_ntfy(topic, msg, z.env_str("NTFY_SERVER", "https://ntfy.sh"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
