#!/usr/bin/env python3
"""Writes the hourly Dutch day-ahead prices the 2027 report uses (site/rapport/prices.json).

The report (web/rapport/) replays a buyer's own year of meter data in their browser. For dynamic
contracts every hour needs that hour's real market price, so the deploy (pages.yml) saves the
prices from 1 January last year until yesterday next to the page. Same free sources as the phone
(zontijd.fetch_dynamic_prices: EnergyZero, then Energy-Charts). If they all fail the file is
empty and the report falls back to typical prices; the build never fails on it.

File: {"start": <unix seconds of the first hour, UTC>, "p": [EUR/MWh excl. VAT, or null], "at": date}

Run: python web/rapport_prices.py [output path]
"""

from __future__ import annotations

import json
import os
import sys
import time
from datetime import date, datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import zontijd as z  # noqa: E402

CHUNK_DAYS = 31
MAX_SECONDS = 180   # stop fetching after this; the rest of the hours use typical prices


def to_file(prices: dict[datetime, float], today: date) -> dict:
    """Hour-by-hour list from the first known hour; gaps become null."""
    if not prices:
        return {"start": 0, "p": [], "at": today.isoformat()}
    by_utc = {int(h.astimezone(timezone.utc).timestamp()) // 3600: p for h, p in prices.items()}
    first, last = min(by_utc), max(by_utc)
    out = []
    for k in range(first, last + 1):
        p = by_utc.get(k)
        out.append(None if p is None else round(p * 1000, 1))
    return {"start": first * 3600, "p": out, "at": today.isoformat()}


def fetch(today: date) -> dict[datetime, float]:
    start = date(today.year - 1, 1, 1)
    prices: dict[datetime, float] = {}
    day, began = start, time.monotonic()
    while day < today:
        if time.monotonic() - began > MAX_SECONDS:
            print(f"Price fetch took too long; stopping at {day}", file=sys.stderr)
            break
        end = min(day + timedelta(days=CHUNK_DAYS), today)
        a = datetime(day.year, day.month, day.day, tzinfo=z.TZ)
        b = datetime(end.year, end.month, end.day, tzinfo=z.TZ) - timedelta(seconds=1)
        try:
            prices.update(z.fetch_dynamic_prices(a, b))
        except Exception as exc:   # never break the deploy over prices
            print(f"Prices {day}..{end} failed: {exc}", file=sys.stderr)
        day = end
    return prices


def main(argv: list[str]) -> int:
    out = argv[0] if argv else "site/rapport/prices.json"
    today = date.today()
    data = to_file(fetch(today), today)
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(data, fh, separators=(",", ":"))
    n = sum(1 for p in data["p"] if p is not None)
    print(f"Wrote {out}: {n} hours of prices" + ("" if n else " (none: the report uses typical prices)"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
