#!/usr/bin/env python3
"""Writes today's and tomorrow's hourly Dutch power prices for the tip of the day (site/vandaag/prices.json).

Same free sources as the phone (zontijd.fetch_dynamic_prices). The deploy runs every afternoon, when
tomorrow's prices are out, so the page has today's prices from the day before. Without prices the file
holds no days and the page falls back to a typical day, and says so; the build never fails on it.

File: {"days": {"2026-12-22": [24 x EUR/kWh excl. VAT and energy tax]}}

Run: python web/day_prices.py [output path]
"""

from __future__ import annotations

import json
import os
import sys
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import zontijd as z  # noqa: E402


def to_days(prices: dict[datetime, float]) -> dict[str, list[float]]:
    """Dutch clock hours per day. A day with missing hours is left out, except the hour that the
    switch to summer time skips (that one gets the hour before it)."""
    hours: dict[str, dict[int, float]] = {}
    for h, p in prices.items():
        t = h.astimezone(z.TZ)
        hours.setdefault(t.date().isoformat(), {}).setdefault(t.hour, p)
    out = {}
    for d, by in sorted(hours.items()):
        if len(by) == 23 and 2 not in by:
            by[2] = by[1]
        if len(by) == 24:
            out[d] = [round(by[i], 4) for i in range(24)]
    return out


def main(argv: list[str]) -> int:
    out = argv[0] if argv else "site/vandaag/prices.json"
    today = datetime.now(z.TZ).date()
    start = datetime(today.year, today.month, today.day, tzinfo=z.TZ)
    end: date = today + timedelta(days=2)
    try:
        days = to_days(z.fetch_dynamic_prices(start, datetime(end.year, end.month, end.day, tzinfo=z.TZ) - timedelta(seconds=1)))
    except Exception as exc:   # never break the deploy over prices
        print(f"Day prices failed: {exc}", file=sys.stderr)
        days = {}
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"days": days}, fh, separators=(",", ":"))
    print(f"Wrote {out}: {', '.join(days) or 'no days (the page uses a typical day)'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
