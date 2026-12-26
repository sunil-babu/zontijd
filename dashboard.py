#!/usr/bin/env python3
"""ZonTijd dashboard: a simple page with your weekly trends, served by the phone on home Wi-Fi.

Why on the phone and not on GitHub Pages: the meter data only exists on the phone, and the
repository is public, so a GitHub page would show your usage to anyone. This page never
leaves your home network.

live_surplus.py serves it at http://<phone-ip>:8765 (the weekly notification has the link).
Open that on any phone or laptop on your home Wi-Fi. DASHBOARD_PORT=off turns it off.

Run by hand:   python dashboard.py          writes ~/zontijd-dashboard.html
               python dashboard.py --serve  serves it on port 8765
"""

from __future__ import annotations

import html
import math
import mimetypes
import os
import socket
import sys
import threading
import time
import urllib.parse
from datetime import date, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import feedback
import heating
import homeconnect
import loonhet
import monthly
import selfuse
import vault
import weekly
import yearcard
import zontijd as z

WEEKS = 8
# The public website, for the top bar on the phone's own dashboard (ZONTIJD_SITE to change it).
SITE = os.environ.get("ZONTIJD_SITE", "https://zontijd.nl/")
# Same menu as the website (web/assets/zt.js): the friends' setup pages stay out of it.
SITE_LINKS = [("Insights", "#", True), ("One place", "alles/", False), ("Devices", "apparaten/", False),
              ("Free or Plus", "plus/", False), ("Home check", "check/", False),
              ("2027 report", "rapport/", False)]
PLUS_FEE = 2.99   # the planned ZonTijd Plus price a month (or €29 a year)
OUT_FILE = os.path.expanduser("~/zontijd-dashboard.html")


# ---------------------------------------------------------------- numbers

def collect(today: date, usage: dict, prices: dict, tariff, ev_sessions: list[dict], store: dict,
            solar: dict | None = None, solar_source: str | None = None, heat: dict | None = None,
            dish_runs: list[dict] | None = None) -> dict:
    """Everything the page shows, as plain numbers (kept separate so it can be tested)."""
    this_monday = weekly.week_start(today)
    future = selfuse.after_tariff(today)
    solar = solar or {}
    weeks = []
    for k in range(WEEKS - 1, -1, -1):
        first = this_monday - timedelta(days=7 * k)
        start, end = weekly.bounds(first, 7)
        st = weekly.period_stats(usage, prices, tariff, start, end)
        su = selfuse.self_use_stats(usage, solar, prices, tariff, start, end, future) if solar else None
        lost = selfuse.export_lost(usage, prices, future, start, end)
        ev = feedback.ev_summary([s for s in ev_sessions if start <= s["start"] <= end], prices, tariff,
                                 store.get("plans", {}))
        l_days, _, l_saving = weekly.laundry_between(store, first, first + timedelta(days=6))
        gas_m3, gas_days = heating.gas_between((heat or {}).get("gas", {}), start, end)
        fl = heating.floor_stats((heat or {}).get("rows", []), start, end, (heat or {}).get("floor_w", 0.0),
                                 prices, tariff) if heat else None
        bh, bw = heating.boiler_split((heat or {}).get("boiler", []), first, first + timedelta(days=6))
        weeks.append({
            "first": first, "current": k == 0, "stats": st, "selfuse": su, "export_lost": lost[1],
            "ev_kwh": ev["kwh"] if ev else 0.0, "ev_cost": ev["cost"] if ev else 0.0,
            "saved": (l_saving if l_days else 0.0) + (ev["saving"] if ev else 0.0),
            "gas_m3": gas_m3 if gas_days else None, "gas_days": gas_days,
            "outdoor": heating.avg_outdoor((heat or {}).get("rows", []), start, end),
            "floor_kwh": fl["kwh"] if fl else None, "floor_cost": fl["cost"] if fl else None,
            "boiler_heat": bh, "boiler_dhw": bw,
        })

    days = []
    for k in range(13, -1, -1):
        d = today - timedelta(days=k)
        st = weekly.period_stats(usage, prices, tariff, *weekly.bounds(d, 1))
        days.append({"day": d, "import": st["import"] if st else None, "cost": st["cost"] if st else None,
                     "export": st["export"] if st else None})

    # Average grid use per hour of the day over the last 28 days, and which hours are usually pricey.
    since, until = weekly.bounds(today - timedelta(days=27), 28)
    per_hour: dict[int, list[float]] = {h: [] for h in range(24)}
    for h, u in usage.items():
        if since <= h <= until:
            per_hour[h.hour].append(u[0])
    bands = weekly.price_bands({h: p for h, p in prices.items() if since <= h <= until})
    pricey = {h: 0 for h in range(24)}
    seen = {h: 0 for h in range(24)}
    for h, b in bands.items():
        seen[h.hour] += 1
        pricey[h.hour] += b == "expensive"
    profile = [sum(v) / len(v) if v else None for v in (per_hour[h] for h in range(24))]
    expensive_hours = {h for h in range(24) if seen[h] and pricey[h] / seen[h] >= 0.5}
    try:
        battery = selfuse.battery_estimate(usage, solar, today)
    except Exception as exc:
        print(f"Battery estimate failed: {exc}", file=sys.stderr)
        battery = None
    try:
        inp = loonhet.gather((heat or {}).get("gas") or None, (heat or {}).get("price_m3"))
        upgrades = loonhet.check(today, inp, with_battery=False) if inp else None
    except Exception as exc:
        print(f"Upgrade check failed: {exc}", file=sys.stderr)
        upgrades = None
    rows = (heat or {}).get("rows", [])
    latest = rows[-1] if rows else None
    savings = month_savings(today, prices, tariff, ev_sessions, store, dish_runs)
    return {"today": today, "weeks": weeks, "savings": savings, "contract": contract_info(today, prices, tariff), "gas_price": (heat or {}).get("price_m3", heating.gas_price()),
            "heat_now": latest, "days": days, "profile": profile,
            "solar_source": solar_source, "battery": battery, "upgrades": upgrades, "net_metering": tariff.net_metering,
            "expensive_hours": expensive_hours, "profile_days": len({h.date() for h in usage if since <= h <= until})}


def month_start(d: date) -> date:
    return d.replace(day=1)


def month_savings(today: date, prices: dict, tariff, ev_sessions: list[dict], store: dict,
                  dish_runs: list[dict] | None = None, months: int = 2) -> list[dict]:
    """Money saved by acting on ZonTijd, per calendar month (this month first, then earlier ones).

    Laundry: the evening answers ("did you wash at the tip time?") against that day's average
    price. Car: each charge against charging at the day's average price. Dishwasher: each Home
    Connect run against the day's average price. Real prices, estimated comparison.
    """
    by_day: dict[date, list[float]] = {}
    for h, p in prices.items():
        by_day.setdefault(h.date(), []).append(tariff.import_price(p, h))
    day_avg = {d: sum(v) / len(v) for d, v in by_day.items()}
    out = []
    first = month_start(today)
    for _ in range(months):
        nxt = (first + timedelta(days=32)).replace(day=1)
        last = min(nxt - timedelta(days=1), today)
        start, end = weekly.bounds(first, (last - first).days + 1)
        l_days, l_tip, laundry = weekly.laundry_between(store, first, last)
        ev = feedback.ev_summary([s for s in ev_sessions if start <= s["start"] <= end], prices, tariff,
                                 store.get("plans", {}))
        dish = 0.0
        n_dish = 0
        for r in dish_runs or []:
            t = r["start"]
            if not (first <= t.date() <= last) or not r.get("kwh") or t.date() not in day_avg:
                continue
            h = t.replace(minute=0, second=0, microsecond=0)
            paid = r["cost"] / r["kwh"] if r.get("cost") else (tariff.import_price(prices[h], h) if h in prices else None)
            if paid is None:
                continue
            dish += r["kwh"] * (day_avg[t.date()] - paid)
            n_dish += 1
        has_prices = any(first <= d <= last for d in day_avg)
        car = ev["saving"] if ev else 0.0
        total = laundry + car + dish
        days = (last - first).days + 1
        month_days = (nxt - first).days
        out.append({"first": first, "days": days, "month_days": month_days, "complete": last == nxt - timedelta(days=1),
                    "laundry": laundry, "laundry_days": l_tip, "ev": car, "ev_kwh": ev["kwh"] if ev else 0.0,
                    "dish": dish, "dish_runs": n_dish, "total": total, "has_prices": has_prices,
                    "projected": total / days * month_days if days >= 3 and last != nxt - timedelta(days=1) else None,
                    "has_data": bool(l_days or ev or n_dish)})
        first = month_start(first - timedelta(days=1))
    return out


def contract_info(today: date, prices: dict, tariff) -> dict:
    """The contract as ZonTijd already prices it: fixed time-of-use rates until DYNAMIC_FROM,
    then hourly prices. All rates per kWh incl. VAT, so they match the bill."""
    switch = z.dynamic_from()
    table, default = z.fixed_rate_table()
    by_price: dict[float, list[int]] = {}
    for h in range(24):
        by_price.setdefault(table.get(h, default), []).append(h)
    vat = 1 + tariff.vat
    return {
        "supplier": z.env_str("SUPPLIER", "Vandebron"),
        "dynamic": tariff.dynamic, "switch": switch, "days_left": (switch - today).days,
        "bands": sorted(by_price.items()),
        "today": {h.hour: tariff.import_price(p, h) for h, p in prices.items() if h.date() == today},
        "purchase_fee": tariff.markup * vat, "energy_tax": tariff.energy_tax * vat,
        "feed_in_fee": tariff.feed_in_fee * vat, "net_metering": tariff.net_metering,
        "feed_in": tariff.feed_in, "feed_in_cost": tariff.feed_in_cost,
        "gas_price": heating.gas_price(), "gas_fixed": heating.gas_fixed_year(), "gas_until": heating.gas_until(),
    }


def hour_ranges(hours: list[int]) -> str:
    """[0, 1, 2, 16, 17, ..., 23] -> '16–03' style ranges, joining across midnight."""
    runs: list[list[int]] = []
    for h in sorted(hours):
        if runs and h == runs[-1][1]:
            runs[-1][1] = h + 1
        else:
            runs.append([h, h + 1])
    if len(runs) > 1 and runs[0][0] == 0 and runs[-1][1] == 24:
        runs[0][0] = runs.pop()[0]
        runs.sort()
    return " and ".join(f"{a:02d}–{b % 24:02d}" for a, b in runs)


# ---------------------------------------------------------------- drawing
#
# Everything is plain HTML, CSS and inline SVG, so the page works offline on the phone and
# needs no fonts or scripts from the internet. Charts are drawn with a fixed height and
# stretch to the card's width; their axis labels are HTML so text stays sharp on a phone.

def nice_max(v: float) -> tuple[float, float]:
    """A round axis top and step (1, 2, 2.5 or 5 x 10^n) for values up to v, about 4 gridlines."""
    if v <= 0:
        return 1.0, 0.5
    mag = 10 ** math.floor(math.log10(v / 4))
    step = next(m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= v / 4)
    return step * math.ceil(v / step - 1e-9), step


_ids = [0]


def _uid(prefix: str) -> str:
    _ids[0] += 1
    return f"{prefix}{_ids[0]}"


def smooth(pts: list[tuple[float, float]]) -> list[tuple[float, ...]]:
    """Monotone cubic curve through the points (no overshoot below zero), as Bezier segments."""
    n = len(pts)
    if n < 2:
        return []
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [d[0]] + [0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2 for i in range(1, n - 1)] + [d[-1]]
    for i in range(n - 1):
        if d[i] == 0:
            m[i] = m[i + 1] = 0.0
            continue
        a, b = m[i] / d[i], m[i + 1] / d[i]
        if a * a + b * b > 9:
            t = 3 / math.sqrt(a * a + b * b)
            m[i], m[i + 1] = t * a * d[i], t * b * d[i]
    segs = []
    for i in range(n - 1):
        h = (xs[i + 1] - xs[i]) / 3
        segs.append((xs[i], ys[i], xs[i] + h, ys[i] + m[i] * h, xs[i + 1] - h, ys[i + 1] - m[i + 1] * h,
                     xs[i + 1], ys[i + 1]))
    return segs


def _curve(segs) -> str:
    return "".join(f"C{a:.1f},{b:.2f} {c:.1f},{e:.2f} {f:.1f},{g:.2f}" for _, _, a, b, c, e, f, g in segs)


def chart(labels: list[str], series: list[tuple[str, str, list]], unit: str, fmt: str, title: str,
          sub: str = "", kind: str = "area", shade: set[int] | None = None, tips: list[str] | None = None,
          partial_last: bool = False, height: int = 200, cls: str = "", highlight: int | None = None,
          extra: str = "") -> str:
    """A chart card. series = [(name, colour name, values)]; None values draw nothing.

    kind "area": smooth lines with a soft fill (the last point dashed when partial_last).
    kind "bar":  rounded bars, grouped when there is more than one series.
    """
    vals = [v for _, _, vs in series for v in vs if v is not None]
    top, step = nice_max(max(vals) if vals else 0)
    n = len(labels)
    tick_fmt = ".0f" if step >= 1 else (".1f" if step >= 0.1 else ".2f")

    def pct(v: float) -> float:
        return max(0.0, min(100.0, v / top * 100))

    ticks, grid = [], []
    t = 0.0
    while t <= top + 1e-9:
        ticks.append(f'<span style="bottom:{pct(t):.2f}%">{t:{tick_fmt}}</span>')
        grid.append(f'<i style="bottom:{pct(t):.2f}%"></i>')
        t += step

    layers = [f'<div class="gl">{"".join(grid)}</div>']
    if shade:
        layers.append('<div class="cols">' + "".join(
            f'<b class="{"sh" if i in shade else ""}"></b>' for i in range(n)) + "</div>")

    if kind == "area":
        defs, fills, lines = [], [], []
        for _, colour, vs in series:
            gid = _uid("g")
            defs.append(f'<linearGradient id="{gid}" x1="0" y1="0" x2="0" y2="1">'
                        f'<stop offset="0" style="stop-color:var(--{colour});stop-opacity:.34"/>'
                        f'<stop offset="1" style="stop-color:var(--{colour});stop-opacity:.03"/></linearGradient>')
            runs, run = [], []
            for i, v in enumerate(vs):
                if v is None:
                    if run:
                        runs.append(run)
                    run = []
                else:
                    run.append(i)
            if run:
                runs.append(run)
            for run in runs:
                pts = [((i + 0.5) / n * 1000, 100 - pct(vs[i])) for i in run]
                if len(pts) == 1:   # a lone point: a short flat stroke
                    x, y = pts[0]
                    pts = [(x - 300 / n, y), (x + 300 / n, y)]
                segs = smooth(pts)
                start = f"M{pts[0][0]:.1f},{pts[0][1]:.2f}"
                fills.append(f'<path fill="url(#{gid})" d="M{pts[0][0]:.1f},100L{pts[0][0]:.1f},{pts[0][1]:.2f}'
                             f'{_curve(segs)}L{pts[-1][0]:.1f},100Z"/>')
                dashed = partial_last and run[-1] == n - 1 and len(run) >= 2
                solid = segs[:-1] if dashed else segs
                if solid:
                    lines.append(f'<path class="ln" style="stroke:var(--{colour})" d="{start}{_curve(solid)}"/>')
                if dashed:
                    a = segs[-1]
                    lines.append(f'<path class="ln dash" style="stroke:var(--{colour})" '
                                 f'd="M{a[0]:.1f},{a[1]:.2f}{_curve(segs[-1:])}"/>')
        layers.append('<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">'
                      f'<defs>{"".join(defs)}</defs>{"".join(fills)}{"".join(lines)}</svg>')
    else:
        k = len(series)
        cols = []
        for i in range(n):
            bars = "".join(f'<b style="height:{pct(vs[i]):.2f}%;background:var(--{colour})"></b>'
                           if vs[i] is not None and vs[i] > 0 else "<b></b>" for _, colour, vs in series)
            dim = " dim" if highlight is not None and i != highlight else ""
            cols.append(f'<div class="grp{dim}" style="--k:{k}">{bars}</div>')
        layers.append(f'<div class="bars">{"".join(cols)}</div>')

    hits = []
    for i, lab in enumerate(labels):
        parts = [f"{name}: {vs[i]:{fmt}} {unit}" for name, _, vs in series if vs[i] is not None]
        tip = (tips[i] if tips else lab) + ("<br>" + "<br>".join(parts) if parts else "<br>no data")
        hits.append(f'<b class="hit" data-tip="{html.escape(tip)}"></b>')
    layers.append(f'<div class="cols hits">{"".join(hits)}</div>')

    every = 3 if n > 16 else 1
    xl = "".join(f'<span class="{"odd" if i % 2 else ""}">{html.escape(lab) if i % every == 0 else ""}</span>'
                 for i, lab in enumerate(labels))
    thin = " thin" if 12 <= n <= 16 else ""

    legend = ""
    if len(series) > 1 or shade or partial_last:
        items = [f'<span><i style="background:var(--{c})"></i>{html.escape(nm)}</span>' for nm, c, _ in series]
        if shade:
            items.append('<span><i class="shade-key"></i>Usually the priciest hours</span>')
        if partial_last:
            items.append('<span class="muted">- - - this week so far</span>')
        legend = f'<div class="legend">{"".join(items)}</div>'

    return (f'<figure class="card chart {cls}" role="img" aria-label="{html.escape(title)}">'
            f'<figcaption>{html.escape(title)}</figcaption>'
            + (f'<p class="csub">{html.escape(sub)}</p>' if sub else "")
            + f'<div class="plot" style="--h:{height}px"><div class="yax">{"".join(ticks)}</div>'
              f'<div class="pa">{"".join(layers)}</div></div>'
              f'<div class="xax{thin}">{xl}</div>{legend}{extra}</figure>')


def donut(items: list[tuple[str, str, float]], title: str, sub: str, centre: str, centre_label: str,
          cls: str = "") -> str:
    """A donut card with a legend of shares. items = [(name, colour name, value)]."""
    items = [(nm, c, v) for nm, c, v in items if v and v > 0]
    total = sum(v for _, _, v in items)
    if total <= 0:
        return ""
    r = 64
    circ = 2 * math.pi * r
    gap = 3.0 if len(items) > 1 else 0.0
    arcs, off = [], 0.0
    for _, c, v in items:
        length = v / total * circ
        arcs.append(f'<circle cx="90" cy="90" r="{r}" style="stroke:var(--{c})" '
                    f'stroke-dasharray="{max(length - gap, 0.5):.2f} {circ:.2f}" stroke-dashoffset="{-off:.2f}"/>')
        off += length
    rows = "".join(f'<li><span><i style="background:var(--{c})"></i>{html.escape(nm)}</span>'
                   f'<b>{v / total:.0%}</b></li>' for nm, c, v in items)
    return (f'<figure class="card donut {cls}"><figcaption>{html.escape(title)}</figcaption>'
            f'<p class="csub">{html.escape(sub)}</p>'
            f'<svg viewBox="0 0 180 180" role="img" aria-label="{html.escape(title)}">'
            f'<g transform="rotate(-90 90 90)">{"".join(arcs)}</g>'
            f'<text x="90" y="88" class="dc">{html.escape(centre)}</text>'
            f'<text x="90" y="108" class="dl">{html.escape(centre_label)}</text></svg>'
            f'<ul class="shares">{rows}</ul></figure>')


ICONS = {
    "bolt": '<path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12z"/>',
    "car": '<path d="M5 16.5h14v-4l-2-5H7l-2 5z"/><path d="M5 12.5h14"/><circle cx="8" cy="16.5" r="1.6"/>'
           '<circle cx="16" cy="16.5" r="1.6"/>',
    "flame": '<path d="M12 3c.6 3.4 5 5.6 5 10.2A5 5 0 0 1 7 13.2c0-2.4 1.4-3.6 2-5.4 1.2.9 1.7 2.2 1.7 3.4'
             'C12 10 12.6 6.6 12 3z"/>',
    "euro": '<path d="M17.5 6.6A7 7 0 1 0 17.5 17.4"/><path d="M4.5 10h8M4.5 14h8"/>',
    "sun": '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4'
           'M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    "home": '<path d="M3.5 11 12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/>',
    "send": '<path d="M12 19V5M6 11l6-6 6 6"/>',
    "leaf": '<path d="M5 19c.5-8 5.5-13 15-14-.5 9.5-6 14.5-14 15"/><path d="M5 19l7-7"/>',
    "therm": '<path d="M14 14.6V5a2 2 0 0 0-4 0v9.6a4 4 0 1 0 4 0z"/>',
    "gauge": '<path d="M4.5 17a8.5 8.5 0 1 1 15 0"/><path d="m12 13 3.5-4"/>',
    "drop": '<path d="M12 3.5c3 4 6 7 6 10.5a6 6 0 0 1-12 0c0-3.5 3-6.5 6-10.5z"/>',
}


def icon(name: str) -> str:
    return (f'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" '
            f'stroke-linecap="round" stroke-linejoin="round">{ICONS[name]}</svg>')


def eur(v: float) -> str:
    return f"€{v:,.2f}"


def tile(label: str, value: str, now: float | None, before: float | None, good_down: bool = True,
         ico: str = "bolt", tone: str = "elec", note: str = "") -> str:
    delta = f'<div class="delta">{html.escape(note)}</div>' if note else ""
    if now is not None and before:
        pct = (now - before) / before
        if abs(pct) >= 0.05:
            good = (pct < 0) == good_down
            delta = (f'<div class="delta {"good" if good else "bad"}">{"↓" if pct < 0 else "↑"} {abs(pct):.0%} '
                     f'vs week before</div>')
        else:
            delta = '<div class="delta">about the same as the week before</div>'
    return (f'<div class="card tile"><div class="th"><span class="label">{label}</span>'
            f'<span class="ic {tone}">{icon(ico)}</span></div><div class="value">{value}</div>{delta}</div>')


def row(*cards: str) -> str:
    cards = tuple(c for c in cards if c)
    if not cards:
        return ""
    return f'<div class="row{" two" if len(cards) > 1 else ""}">{"".join(cards)}</div>'


def note(text: str) -> str:
    return f"<p class='note'>{text}</p>"


# Palette: warm off-white page, white cards, navy ink. Amber = electricity, teal = car,
# coral = gas and heating, slate blue = solar sent back to the grid.
CSS = """
:root{color-scheme:light;--page:#f8f6f1;--surface:#ffffff;--ink:#13213a;--ink2:#5d6574;--grid:#ece7de;--line:#e8e2d7;--chip:#efe9de;
--ring:rgba(19,33,58,.07);--shadow:0 1px 2px rgba(19,33,58,.04),0 6px 20px rgba(19,33,58,.05);
--pill:#15324a;--pill-ink:#ffffff;--tint:#fbf8f2;
--elec:#e6a51f;--car:#0f9a90;--gas:#e0573a;--sent:#5a7fb8;--floor:#ef8a6a;
--elec-soft:#fbf0d4;--car-soft:#d8f0ed;--gas-soft:#fbe2da;--sent-soft:#e2e9f5;
--shade:rgba(224,87,58,.08);--good:#18865a;--bad:#c2452b}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--page:#171511;--line:#34302a;--chip:#2c2924;
--surface:#221f1a;--ink:#f2ede4;--ink2:#a7a092;--grid:#35302a;--ring:rgba(255,255,255,.07);
--shadow:0 1px 2px rgba(0,0,0,.3);--pill:#e9e3d7;--pill-ink:#13213a;--tint:#1d1b17;
--elec:#f0b437;--car:#26b2a6;--gas:#f06a4c;--sent:#7d9fd3;--floor:#f59c80;
--elec-soft:#3d3220;--car-soft:#1d3835;--gas-soft:#41261f;--sent-soft:#25303f;
--shade:rgba(240,106,76,.07);--good:#4cc28c;--bad:#f0805f}}
:root[data-theme="dark"]{color-scheme:dark;--page:#171511;--line:#34302a;--chip:#2c2924;--surface:#221f1a;--ink:#f2ede4;--ink2:#a7a092;
--grid:#35302a;--ring:rgba(255,255,255,.07);--shadow:0 1px 2px rgba(0,0,0,.3);--pill:#e9e3d7;--pill-ink:#13213a;
--tint:#1d1b17;--elec:#f0b437;--car:#26b2a6;--gas:#f06a4c;--sent:#7d9fd3;--floor:#f59c80;--elec-soft:#3d3220;
--car-soft:#1d3835;--gas-soft:#41261f;--sent-soft:#25303f;--shade:rgba(240,106,76,.07);--good:#4cc28c;--bad:#f0805f}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);
font:15px/1.5 Manrope,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:1200px;margin:0 auto;padding:clamp(28px,5vw,56px) clamp(18px,4vw,40px) 48px}
header{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px 20px;margin-bottom:28px}
.eyebrow{color:var(--ink2);font-size:15px;font-weight:500;margin:0}
h1{font-size:clamp(32px,4.6vw,48px);line-height:1.08;letter-spacing:-.03em;margin:6px 0 0;font-weight:800}
.pill{background:var(--pill);color:var(--pill-ink);border-radius:999px;padding:9px 18px;font-size:14px;
font-weight:500;white-space:nowrap}
.h2r{float:right;text-transform:none;letter-spacing:0;color:var(--ink);font-weight:600}
h2{font-size:13px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--ink2);margin:34px 0 12px}
.card{background:var(--surface);border:1px solid var(--ring);border-radius:20px;box-shadow:var(--shadow)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:16px;margin-bottom:16px}
.tile{padding:18px 20px 16px}.th{display:flex;justify-content:space-between;align-items:center;gap:8px}
.label{color:var(--ink2);font-size:14px}
.ic{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;flex:none}
.ic svg{width:19px;height:19px}.ic.elec{background:var(--elec-soft);color:var(--elec)}
.ic.car{background:var(--car-soft);color:var(--car)}.ic.gas{background:var(--gas-soft);color:var(--gas)}
.ic.sent{background:var(--sent-soft);color:var(--sent)}
.value{font-size:28px;font-weight:700;letter-spacing:-.01em;margin-top:8px;font-variant-numeric:tabular-nums}
.delta{color:var(--ink2);font-size:13px;margin-top:2px}.delta.good{color:var(--good)}.delta.bad{color:var(--bad)}
.row{display:grid;gap:16px;margin-bottom:16px}.row.two{grid-template-columns:minmax(0,1.8fr) minmax(0,1fr)}
figure{margin:0}.chart,.donut{padding:22px 22px 16px}
figcaption,.ctitle{font-weight:600;font-size:17px}.csub{color:var(--ink2);margin:2px 0 14px;font-size:14px}
.plot{display:grid;grid-template-columns:38px minmax(0,1fr);height:var(--h)}
.yax{position:relative;margin-right:8px}.yax span{position:absolute;right:0;transform:translateY(50%);
color:var(--ink2);font-size:12px;font-variant-numeric:tabular-nums;line-height:1}
.pa{position:relative;height:100%}.pa>*{position:absolute;inset:0}
.gl i{position:absolute;left:0;right:0;border-top:1px solid var(--grid)}
.pa svg{width:100%;height:100%;overflow:visible}
.ln{fill:none;stroke-width:2.5;vector-effect:non-scaling-stroke;stroke-linejoin:round;stroke-linecap:round}
.ln.dash{stroke-dasharray:5 5}
.cols{display:flex}.cols>b{flex:1}.cols>b.sh{background:var(--shade)}
.bars{display:flex}.grp{flex:1;display:flex;align-items:flex-end;justify-content:center;gap:2px;padding:0 3px;min-width:0}
.grp b{flex:1;max-width:22px;min-width:0;border-radius:5px 5px 2px 2px;min-height:0}
.grp.dim b{opacity:.32}.hit{cursor:default}
.rates{list-style:none;margin:14px 0 0;padding:0}.rates li{display:flex;justify-content:space-between;gap:12px;
align-items:baseline;padding:9px 12px;border-radius:12px;font-size:14.5px}.rates li+li{margin-top:2px}
.rates li.on{background:var(--elec-soft)}.rates b{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.rates small{color:var(--ink2);font-size:12.5px;display:block}.rates li.gas.on{background:var(--gas-soft)}
.tag{display:inline-block;font-size:11.5px;font-weight:600;color:var(--pill-ink);background:var(--pill);
border-radius:999px;padding:1px 8px;margin-left:6px;vertical-align:1px}
.cnote{color:var(--ink2);font-size:13px;margin:12px 0 0}.hit:hover{background:var(--ink);opacity:.05}
.xax{display:flex;margin-left:38px;margin-top:6px}.xax span{flex:1;text-align:center;color:var(--ink2);
font-size:12px;white-space:nowrap;overflow:visible}
.legend{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 16px;color:var(--ink2);font-size:13.5px;
margin-top:12px}
.legend i{display:inline-block;width:11px;height:11px;border-radius:50%;margin-right:6px;vertical-align:-1px}
.legend i.shade-key{background:var(--shade);border-radius:3px;outline:1px solid var(--ring)}
.muted{color:var(--ink2)}
.donut svg{display:block;width:100%;max-width:210px;margin:6px auto 14px}
.donut circle{fill:none;stroke-width:24}
.dc{text-anchor:middle;font-size:21px;font-weight:700;fill:var(--ink)}
.dl{text-anchor:middle;font-size:11.5px;fill:var(--ink2)}
.shares{list-style:none;margin:0;padding:0}.shares li{display:flex;justify-content:space-between;padding:6px 0;
font-size:15px}.shares b{font-weight:600;font-variant-numeric:tabular-nums}
.shares i{display:inline-block;width:11px;height:11px;border-radius:50%;margin-right:10px}
.note{background:var(--tint);border:1px dashed var(--grid);border-radius:16px;padding:14px 18px;color:var(--ink2);
margin:0 0 16px}
code{font-size:13px;background:var(--grid);padding:1px 5px;border-radius:5px}
.scroll{overflow-x:auto;padding:6px 8px;margin-bottom:16px}
.upg td:first-child{white-space:normal;min-width:150px}.upg small{color:var(--ink2);font-size:12px}
.upg tr.ugrp td{color:var(--ink2);font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;
padding-top:16px}
.pb{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12.5px;font-weight:600}
.pb.good{background:color-mix(in srgb,var(--car) 16%,transparent);color:color-mix(in srgb,var(--car) 55%,var(--ink))}
.pb.ok{background:color-mix(in srgb,var(--elec) 18%,transparent);color:var(--ink)}
.pb.bad{background:color-mix(in srgb,var(--gas) 14%,transparent);color:var(--gas)}
@media (max-width:560px){.upg .pay{display:none}.upg th,.upg td{padding:10px 8px}.upg td:first-child{min-width:0}}
.ycard{display:flex;gap:16px;align-items:center;padding:18px 20px;line-height:1.45}.ycard>div{flex:1}
.ycard p{margin:4px 0 0;color:var(--ink2);font-size:14px}.ycard a{background:var(--pill);color:var(--pill-ink);
border-radius:999px;padding:11px 20px;font-weight:600;text-decoration:none;white-space:nowrap}
@media (max-width:640px){.ycard{flex-wrap:wrap}.ycard>div{flex:1 1 60%}.ycard a{flex:1 1 100%;text-align:center}}
.alert{display:flex;gap:12px;align-items:flex-start;padding:14px 18px;margin-bottom:16px;line-height:1.45}
table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}
th,td{padding:10px 12px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--grid)}
th:first-child,td:first-child{text-align:left}tr:last-child td{border:0}th{color:var(--ink2);font-weight:500}
#tip{position:fixed;pointer-events:none;background:var(--pill);color:var(--pill-ink);padding:7px 11px;
border-radius:10px;font-size:12.5px;display:none;z-index:9;max-width:230px;box-shadow:var(--shadow)}
footer{color:var(--ink2);font-size:12.5px;margin-top:28px}
@media (max-width:820px){.row.two{grid-template-columns:minmax(0,1fr)}}
@media (max-width:560px){main{padding:20px 16px 40px}h1{font-size:28px}
.tiles{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.tile{padding:14px 14px 12px}
.value{font-size:22px}.ic{width:30px;height:30px}.ic svg{width:16px;height:16px}.label{font-size:13px}
.chart,.donut{padding:18px 14px 14px}.xax.thin span.odd{visibility:hidden}.plot{grid-template-columns:32px minmax(0,1fr)}
.xax{margin-left:32px}.xax span{font-size:11px}.grp{padding:0 1.5px}}
.zbar{background:var(--surface);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:5}
.zbar>div{max-width:1200px;margin:0 auto;padding:0 clamp(18px,4vw,40px);display:flex;align-items:center;gap:16px;min-height:72px}
.zbrand{display:flex;align-items:center;gap:12px;text-decoration:none;color:var(--ink)}
.zlogo{width:42px;height:42px;border-radius:50%;background:var(--elec-soft);display:grid;place-items:center;color:var(--ink)}
.zlogo svg{width:24px;height:24px}
.zbrand b{font-size:22px;font-weight:700;letter-spacing:-.02em}
.zbrand small{font-size:13.5px;color:var(--ink2);border-left:1px solid var(--line);padding-left:12px;white-space:nowrap}
.zlinks{display:flex;gap:4px;margin-left:auto;overflow-x:auto;scrollbar-width:none}
.zlinks a{color:var(--ink);text-decoration:none;font-size:15.5px;font-weight:500;padding:9px 16px;border-radius:12px;white-space:nowrap;display:flex;align-items:center;gap:6px}
.zlinks a:hover{background:var(--tint)}.zlinks a[aria-current]{background:var(--chip)}
.zlinks svg{width:15px;height:15px;color:var(--car)}
.zbanner{background:var(--elec-soft);color:var(--ink);text-align:center;padding:10px 16px;font-size:14px}
.zbanner a{color:inherit;font-weight:600}
@media (max-width:900px){.zbrand small{display:none}}
@media (max-width:640px){.zbar>div{flex-wrap:wrap;gap:4px;min-height:0;padding-top:10px}.zlinks{width:100%;margin:0 0 6px}
.zlinks{gap:2px 0;flex-wrap:wrap;overflow:visible}.zlinks a{font-size:14px;padding:7px 9px}.zlinks svg{display:none}.zlogo{width:36px;height:36px}.zbrand b{font-size:20px}}
"""

JS = """
const tip=document.getElementById('tip');
document.querySelectorAll('.hit').forEach(r=>{
 const show=e=>{tip.innerHTML=r.dataset.tip;tip.style.display='block';
  const x=(e.touches?e.touches[0]:e).clientX,y=(e.touches?e.touches[0]:e).clientY;
  tip.style.left=Math.max(8,Math.min(x+12,innerWidth-tip.offsetWidth-8))+'px';
  tip.style.top=Math.max(8,y-tip.offsetHeight-12)+'px';};
 r.addEventListener('mousemove',show);r.addEventListener('touchstart',show,{passive:true});
 r.addEventListener('mouseleave',()=>tip.style.display='none');});
document.addEventListener('touchstart',e=>{if(!e.target.classList.contains('hit'))tip.style.display='none'},{passive:true});
"""


def brand_bar(links: list[tuple[str, str, bool]] | None = None) -> str:
    """The ZonTijd top bar, as on the public pages. links: (label, href, current); the last one
    gets an arrow, like 'Home check' on the website."""
    nav = ""
    if links:
        arrow = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M7 17 17 7M8 7h9v9"/></svg>'
        items = []
        for i, (label, href, cur) in enumerate(links):
            here = " aria-current='page'" if cur else ""
            tail = arrow if i == len(links) - 1 else ""
            items.append(f"<a href='{href}'{here}>{html.escape(label)}{tail}</a>")
        nav = "<nav class='zlinks'>" + "".join(items) + "</nav>"
    return (f"<div class='zbar'><div><span class='zbrand'><span class='zlogo'>{icon('sun')}</span><b>ZonTijd</b>"
            f"<small>Everything technical in your house — monitored, maintained, never forgotten</small></span>{nav}</div></div>")


def render(data: dict, generated: datetime, links: list[tuple[str, str, bool]] | None = None,
           banner: str = "") -> str:
    weeks, days = data["weeks"], data["days"]
    has_meter = any(w["stats"] for w in weeks)
    full = [w for w in weeks if not w["current"]]
    last, before = full[-1], full[-2]
    ls, bs = last["stats"], before["stats"]
    if bs and ls and bs["days"] < ls["days"]:
        bs = None   # half-logged week before: don't compare

    def g(st, key):
        return st[key] if st else None

    cost8 = sum(w["stats"]["cost"] for w in weeks if w["stats"])
    pill = f"<span class='pill'>{eur(cost8)} grid cost · {len(weeks)} weeks</span>" if has_meter else ""
    parts = [f"<header><div><p class='eyebrow'>Home energy · updated {generated:%a %-d %b, %H:%M}</p>"
             f"<h1>Energy insights</h1></div>{pill}</header>"]
    if data.get("contract"):
        parts.append(contract_section(data["contract"], generated))
    parts.append(savings_section(data.get("savings") or [], generated))
    parts.append(card_section(data.get("yearcard")))
    if not has_meter and not any(w["ev_kwh"] or w.get("gas_m3") or w.get("floor_kwh") for w in weeks):
        parts.append(note("No data yet. The phone logs your meter every hour, so the first "
                          "charts appear after a day and the weekly trends fill in over the coming weeks."))
    else:
        wk = f"week {last['first'].isocalendar()[1]} ({last['first']:%-d %b}–{last['first'] + timedelta(days=6):%-d %b})"
        parts.append(f"<h2>Last week, {wk}</h2><div class='tiles'>")
        parts.append(tile("Electricity", f"{ls['import']:.0f} kWh" if ls else "–", g(ls, "import"), g(bs, "import"),
                          ico="bolt", tone="elec", note="from the grid"))
        parts.append(tile("Car charging", f"{last['ev_kwh']:.0f} kWh", last["ev_kwh"] or None,
                          before["ev_kwh"] or None, ico="car", tone="car",
                          note=eur(last["ev_cost"]) + " to charge" if last["ev_kwh"] else "no charging"))
        if last.get("gas_m3") is not None:
            pg = before.get("gas_m3") if before.get("gas_days", 0) >= last.get("gas_days", 0) else None
            parts.append(tile("Gas", f"{last['gas_m3']:.0f} m³", last["gas_m3"], pg, ico="flame", tone="gas"))
        else:
            parts.append(tile("Sent back", f"{ls['export']:.0f} kWh" if ls else "–", g(ls, "export"),
                              g(bs, "export"), good_down=False, ico="send", tone="sent"))
        parts.append(tile("Grid cost", eur(ls["cost"]) if ls else "–", g(ls, "cost"), g(bs, "cost"),
                          ico="euro", tone="elec"))
        parts.append(tile("Saved by tips", eur(last["saved"]), None, None, ico="leaf", tone="car",
                          note="laundry and car at the right time"))
        parts.append("</div>")

        labels = [("Now" if w["current"] else f"{w['first']:%-d/%-m}") for w in weeks]
        wtips = [f"Week of {w['first']:%-d %b}" + (" (so far)" if w["current"] else "") for w in weeks]
        parts.append(row(
            chart(labels, [("From the grid", "elec", [g(w["stats"], "import") for w in weeks]),
                           ("Sent back", "sent", [g(w["stats"], "export") for w in weeks]),
                           ("Car", "car", [w["ev_kwh"] or None for w in weeks])],
                  "kWh", ".0f", "Week by week", "kWh per week by source", tips=wtips, partial_last=True,
                  height=230),
            where_it_goes(last)))

        cost_chart = chart(labels, [("Grid cost", "elec", [g(w["stats"], "cost") for w in weeks])],
                           "€", ".2f", "Grid cost per week", "Euros, excluding fixed costs", tips=wtips,
                           partial_last=True)
        if any(v is not None for v in data["profile"]):
            n = data["profile_days"]
            parts.append(row(
                chart([f"{h:02d}" for h in range(24)], [("Average", "elec", data["profile"])], "kWh", ".2f",
                      "When you use grid power",
                      f"Average kWh per hour of the day, last {n} day{'s' if n != 1 else ''}", kind="bar",
                      shade=data["expensive_hours"], tips=[f"{h:02d}:00–{(h + 1) % 24:02d}:00" for h in range(24)]),
                cost_chart))
        else:
            parts.append(row(cost_chart))

        parts.append(solar_section(data, labels, wtips))
        parts.append(heating_section(data, labels, wtips))
        parts.append(upgrades_section(data))

        parts.append("<h2>Last 14 days</h2>")
        parts.append(row(chart([f"{d['day']:%a}"[:2] for d in days],
                               [("From the grid", "elec", [d["import"] for d in days]),
                                ("Sent back", "sent", [d["export"] for d in days])],
                               "kWh", ".0f", "Energy per day", "kWh from and to the grid", kind="bar",
                               tips=[f"{d['day']:%a %-d %b}" + (f" · {eur(d['cost'])}" if d["cost"] is not None
                                                                else "") for d in days])))

        rows = []
        for w in reversed(weeks):
            st = w["stats"]
            name = f"{w['first']:%-d %b}" + (" (so far)" if w["current"] else "")
            rows.append("<tr>" + "".join(f"<td>{c}</td>" for c in (
                name,
                f"{st['import']:.0f}" if st else "–", eur(st["cost"]) if st else "–",
                f"{st['export']:.0f}" if st else "–",
                f"{w['ev_kwh']:.0f}" if w["ev_kwh"] else "–",
                f"€{st['avg_paid']:.3f}" if st and st["import"] else "–",
                f"{st['cheap_share']:.0%}" if st else "–",
                eur(w["saved"]) if w["saved"] else "–")) + "</tr>")
        parts.append("<h2>The numbers</h2><div class='card scroll' tabindex='0'><table><thead><tr><th>Week of</th><th>Grid kWh</th>"
                     "<th>Grid €</th><th>Sent back kWh</th><th>Car kWh</th><th>Avg €/kWh</th>"
                     "<th>In cheap hours</th><th>Saved by tips</th></tr></thead><tbody>"
                     + "".join(rows) + "</tbody></table></div>")
    parts.append("<footer>Estimates from your P1 meter, Enphase, Zaptec, boiler and day-ahead prices, excluding "
                 "fixed costs. Only reachable on your home Wi-Fi, or online behind your password.</footer>")
    return ("<!doctype html><html lang='en'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<meta name='theme-color' content='#ffffff'>"
            f"<title>ZonTijd trends</title><style>{CSS}</style></head><body>{brand_bar(links)}{banner}"
            f"<main>{''.join(parts)}</main>"
            f"<div id='tip'></div><script>{JS}</script></body></html>")


def savings_section(months: list[dict], now: datetime) -> str:
    """'Money saved this month': what acting on ZonTijd saved, against the planned Plus price."""
    if not months or not any(m["has_data"] for m in months):
        return ""
    cur = months[0]
    prev = months[1] if len(months) > 1 and months[1]["has_data"] else None

    def parts(m: dict) -> str:
        bits = []
        if m["laundry_days"]:
            bits.append(f"laundry {eur(m['laundry'])} ({m['laundry_days']} day{'s' if m['laundry_days'] != 1 else ''} on tip)")
        if m["ev_kwh"]:
            bits.append(f"car {eur(m['ev'])} ({m['ev_kwh']:.0f} kWh)")
        if m["dish_runs"]:
            bits.append(f"dishwasher {eur(m['dish'])} ({m['dish_runs']} run{'s' if m['dish_runs'] != 1 else ''})")
        return " · ".join(bits) or "nothing logged yet"

    name = f"{cur['first']:%B}"
    on_track = ""
    if cur["projected"] is not None:
        end = cur["first"].replace(day=cur["month_days"])
        on_track = f"on track for ~{eur(cur['projected'])} by {end:%-d %b}"
    tiles = [tile(f"Saved so far in {name}", eur(cur["total"]), None, None, ico="leaf", tone="car",
                  note=on_track or f"{cur['days']} day{'s' if cur['days'] != 1 else ''} so far")]
    if prev:
        tiles.append(tile(f"Saved in {prev['first']:%B}", eur(prev["total"]), None, None, ico="leaf", tone="car",
                          note="whole month" if prev["complete"] else f"{prev['days']} days logged"))
    ref = prev if prev and prev["complete"] else cur
    basis = ref["total"] if ref is prev else (cur["projected"] if cur["projected"] is not None else cur["total"])
    times = basis / PLUS_FEE
    when = f"{ref['first']:%B}" + ("" if ref is prev else " (expected)")
    tiles.append(tile("Plus would cost", f"{eur(PLUS_FEE)}<small style='font-size:14px;color:var(--ink2);font-weight:500'> /month</small>",
                      None, None, ico="euro", tone="elec",
                      note=f"{when} saved {times:.1f}× that" if times >= 1 else f"{when} saved less than that"))
    lines = f"<p class='cnote'><b>{name}:</b> {parts(cur)}" + (
        f"<br><b>{prev['first']:%B}:</b> {parts(prev)}" if prev else "") + "</p>"
    return ("<h2>Money saved by ZonTijd</h2><div class='tiles'>" + "".join(tiles) + "</div>"
            "<div class='card' style='padding:16px 20px;margin-bottom:16px'>" + lines +
            "<p class='cnote'>Compared with running the same thing at that day's average price, using real "
            "hourly prices. Laundry counts the evenings you answered “at the tip time”. ZonTijd Plus is planned, "
            "not for sale: €2.99 a month or €29 a year.</p></div>")


def rate(v: float) -> str:
    return f"€{v:.4f}".rstrip("0").rstrip(".") if round(v, 2) != round(v, 4) else f"€{v:.2f}"


def contract_section(c: dict, now: datetime) -> str:
    """'Your contract': today's price per hour with the current hour lit, the rates, and gas."""
    hour = now.hour
    today = c["today"]
    price_now = today.get(hour)
    if not c["dynamic"]:
        table = {h: p for p, hs in c["bands"] for h in hs}
        price_now = table.get(hour, price_now)
    pill = f" · now {rate(price_now)}/kWh" if price_now is not None else ""
    head = "<h2>Your contract</h2>"
    vals = [today.get(h) for h in range(24)]
    if c["dynamic"]:
        title, sub = f"{c['supplier']} dynamic", "Today's price per kWh incl. taxes, by hour"
        known = {h: p for h, p in today.items()}
        rows = []
        if price_now is not None:
            rows.append(f"<li class='on'><span>Now, {hour:02d}:00<span class='tag'>now</span></span>"
                        f"<b>{rate(price_now)}</b></li>")
        if known:
            lo, hi = min(known, key=known.get), max(known, key=known.get)
            rows.append(f"<li><span>Cheapest today, {lo:02d}:00</span><b>{rate(known[lo])}</b></li>")
            rows.append(f"<li><span>Priciest today, {hi:02d}:00</span><b>{rate(known[hi])}</b></li>")
        rows.append(f"<li><span>Purchase fee<small>on top of the hourly price</small></span>"
                    f"<b>{rate(c['purchase_fee'])}</b></li>")
        rows.append(f"<li><span>Energy tax</span><b>{rate(c['energy_tax'])}</b></li>")
        foot = "Hourly prices change every day; all rates are per kWh incl. VAT."
    else:
        title = f"{c['supplier']} fixed time-of-use"
        sub = f"Price per kWh incl. taxes, by hour · until {c['switch'] - timedelta(days=1):%-d %b %Y}"
        vals = [table.get(h) for h in range(24)]
        names = ["Cheapest", "Middle", "Peak"] if len(c["bands"]) == 3 else [""] * len(c["bands"])
        if len(c["bands"]) == 2:
            names = ["Cheaper", "Peak"]
        rows = []
        for name, (p, hs) in zip(names, c["bands"]):
            on = hour in hs
            rows.append(f"<li class='{'on' if on else ''}'><span>{name + ' · ' if name else ''}"
                        f"{hour_ranges(hs)}{'<span class=tag>now</span>' if on else ''}</span><b>{rate(p)}</b></li>")
        d = c["days_left"]
        foot = (f"Your dynamic contract starts {c['switch']:%-d %b %Y}"
                + (f" (in {d} day{'s' if d != 1 else ''})" if 0 < d <= 120 else "")
                + ". This card switches to the hourly prices by itself.")
    if c["net_metering"]:
        back = "netted 1:1 against what you use (saldering) until 31 Dec 2026"
    elif c["feed_in"] is not None:
        back = f"{rate(c['feed_in'])} per kWh"
    elif c["dynamic"]:
        back = f"the hourly price minus a {rate(c['feed_in_fee'])} fee"
    else:
        back = "at least half the bare supply rate (legal minimum)"
    if c["feed_in_cost"]:
        back += f", minus {rate(c['feed_in_cost'])} feed-in cost"
    rows.append(f"<li><span>Solar you send back<small>{back}</small></span><b></b></li>")
    elec = chart([f"{h:02d}" for h in range(24)], [("Price", "elec", vals)], "€/kWh", ".3f", title, sub,
                 kind="bar", tips=[f"{h:02d}:00–{(h + 1) % 24:02d}:00" for h in range(24)], height=150,
                 highlight=hour, extra=f"<ul class='rates'>{''.join(rows)}</ul><p class='cnote'>{foot}</p>")

    gp, gf, until = c["gas_price"], c["gas_fixed"], c["gas_until"]
    ended = until is not None and now.date() > until
    gas_rows = [f"<li class='gas on'><span>Gas price<small>per m³ incl. taxes</small></span><b>{rate(gp)}</b></li>",
                f"<li><span>Fixed costs<small>{eur(gf / 12)} a month</small></span><b>{eur(gf)}/yr</b></li>"]
    if until:
        gas_rows.append(f"<li><span>{'Ended' if ended else 'Fixed until'}</span><b>{until:%-d %b %Y}</b></li>")
    gnote = ("Your fixed gas price has ended. Put the new rates in <code>~/.zontijd-env</code> as GAS_PRICE, "
             "GAS_FIXED and GAS_UNTIL." if ended else
             "A m³ of gas gives about 9.8 kWh of heat, so heating with gas costs about "
             f"{rate(gp / heating.KWH_PER_M3)} per kWh.")
    gas = (f"<section class='card chart'><div class='th'><span class='ctitle'>Gas</span>"
           f"<span class='ic gas'>{icon('flame')}</span></div><p class='csub'>{html.escape(c['supplier'])} "
           f"VastePrijsGas</p><ul class='rates'>{''.join(gas_rows)}</ul><p class='cnote'>{gnote}</p></section>")
    return head.replace("</h2>", f"<span class='h2r'>{html.escape(pill.lstrip(' ·'))}</span></h2>") + row(elec, gas)


def where_it_goes(week: dict) -> str:
    """Donut of last week's energy: house electricity, car, and gas (as kWh)."""
    st, su = week["stats"], week.get("selfuse")
    car = week["ev_kwh"] or 0.0
    house = max((st["import"] if st else 0.0) - car, 0.0) + (su["self_used"] if su else 0.0)
    gas = (week.get("gas_m3") or 0.0) * heating.KWH_PER_M3
    total = house + car + gas
    return donut([("Home electricity", "elec", house), ("Car", "car", car), ("Gas (heating)", "gas", gas)],
                 "Where it goes", "Share of last week's energy" + (", gas as kWh" if gas else ""),
                 f"{total:,.0f}", "kWh last week")


def heating_section(data: dict, labels: list[str], wtips: list[str]) -> str:
    """Gas per week (P1 gas meter), boiler split, floor heating, and the latest temperatures."""
    weeks = data["weeks"]
    if not any(w.get("gas_m3") or w.get("floor_kwh") for w in weeks) and not data.get("heat_now"):
        return ""
    out = ["<h2>Gas and heating</h2>"]
    last = next((w for w in reversed(weeks) if not w["current"]), None)
    prev = weeks[-3] if len(weeks) >= 3 else None
    price = data.get("gas_price") or 0
    now = data.get("heat_now") or {}
    out.append("<div class='tiles'>")
    if last and last.get("gas_m3") is not None:
        pg = prev.get("gas_m3") if prev and prev.get("gas_days", 0) >= last.get("gas_days", 0) else None
        out.append(tile("Gas last week", f"{last['gas_m3']:.0f} m³", last["gas_m3"], pg, ico="flame", tone="gas"))
        out.append(tile("Gas cost", eur(last["gas_m3"] * price), None, None, ico="euro", tone="gas",
                        note=f"at €{price:.2f} per m³"))
    if last and last.get("floor_kwh") is not None:
        out.append(tile("Floor heating", f"{last['floor_kwh']:.0f} kWh", None, None, ico="bolt", tone="gas",
                        note=eur(last["floor_cost"]) if last.get("floor_cost") is not None else ""))
    if now.get("room") is not None:
        out.append(tile("Room now", f"{now['room']:.1f} °C", None, None, ico="home", tone="gas"))
    if now.get("floor") is not None:
        out.append(tile("Floor now", f"{now['floor']:.1f} °C", None, None, ico="therm", tone="gas"))
    if now.get("pressure") is not None:
        out.append(tile("Boiler pressure", f"{now['pressure']:.1f} bar", None, None, ico="gauge", tone="gas"))
    out.append("</div>")
    gas_chart = floor_chart = split = ""
    if any(w.get("gas_m3") for w in weeks):
        gas_chart = chart(labels, [("Gas", "gas", [w.get("gas_m3") for w in weeks])], "m³", ".0f",
                          "Gas per week", "m³ from your gas meter; colder weeks use more", partial_last=True,
                          tips=[t + (f" · {w['outdoor']:.1f} °C outside" if w.get("outdoor") is not None else "")
                                for t, w in zip(wtips, weeks)])
    if any(w.get("floor_kwh") for w in weeks):
        floor_chart = chart(labels, [("Floor heating", "floor", [w.get("floor_kwh") for w in weeks])], "kWh",
                            ".0f", "Electric floor heating per week", "kWh", tips=wtips, partial_last=True)
    if last and last["boiler_heat"] + last["boiler_dhw"] > 0:
        split = donut([("Heating", "gas", last["boiler_heat"]), ("Hot water", "elec", last["boiler_dhw"])],
                      "Heating / hot water", "What the boiler did last week",
                      f"{last['boiler_heat'] + last['boiler_dhw']:,.0f}", "kWh of heat")
    if gas_chart and split:
        out.append(row(gas_chart, split))
        out.append(row(floor_chart))
    else:
        out.append(row(gas_chart, floor_chart))
    out.append(note(f"Gas from your gas meter through the P1, at €{price:.2f}/m³ (GAS_PRICE). "
                    "Colder weeks use more gas; the weekly message also compares after the weather."))
    return "".join(out)


def payback_text(years: float | None) -> str:
    return f"~{years:.0f} years" if years else "–"


def solar_section(data: dict, labels: list[str], wtips: list[str]) -> str:
    """Own solar used at home vs sent back, and the home battery estimate."""
    weeks = data["weeks"]
    out = ["<h2>Your solar at home</h2>"]
    su = [w["selfuse"] for w in weeks]
    last = next((w for w in reversed(weeks) if not w["current"]), None)
    ls = last["selfuse"] if last else None
    if any(su):
        est = " (estimated)" if data.get("solar_source") == "estimate" else ""
        if ls:
            out.append("<div class='tiles'>")
            out.append(tile("Solar produced", f"{ls['produced']:.0f} kWh", None, None, ico="sun", tone="elec",
                            note="last week"))
            out.append(tile("Solar used at home", f"{ls['self_share']:.0%}", None, None, ico="home", tone="elec",
                            note=f"{ls['self_used']:.0f} kWh"))
            out.append(tile("Sent back", f"{ls['exported']:.0f} kWh", None, None, ico="send", tone="sent"))
            out.append(tile("House on own solar", f"{ls['self_sufficiency']:.0%}", None, None, ico="leaf",
                            tone="car"))
            out.append("</div>")
        out.append(row(
            chart(labels, [("Used at home", "elec", [x["self_used"] if x else None for x in su]),
                           ("Sent back", "sent", [x["exported"] if x else None for x in su])],
                  "kWh", ".0f", f"Solar per week{est}", "kWh used at home and sent back", tips=wtips,
                  partial_last=True),
            donut([("Used at home", "elec", ls["self_used"]), ("Sent back", "sent", ls["exported"])],
                  "Where your solar goes", "Last week", f"{ls['produced']:,.0f}", "kWh produced") if ls else ""))
    else:
        out.append(note("Connect your Enphase solar (<code>sh ~/zontijd/setup_enphase.sh</code>) to see "
                        "how much of your solar you use yourself."))
    lost = last["export_lost"] if last else 0
    if lost >= 0.1:
        when = "From 1 Jan, using" if data.get("net_metering") else "Using"
        out.append(note(f"{when} last week's sent-back solar yourself instead of exporting it would "
                        f"save about {eur(lost)} a week. Run the dishwasher, laundry and car in the sunny hours."))
    b = data.get("battery")
    if b:
        rows = "".join(
            f"<tr><td>{html.escape(x['name'])}{' ⭐' if x['name'] == b.get('best') else ''}</td><td>{x['kwh']:g} kWh</td>"
            f"<td>€{x['price']:,.0f}</td><td>€{x['saving']:,.0f}</td><td>{payback_text(x['payback'])}</td></tr>"
            for x in b["sizes"])
        real = len(b["real_months"])
        out.append("<h2>Would a home battery pay off?</h2><div class='card scroll' tabindex='0'><table><thead><tr><th>Battery</th>"
                   "<th>Usable</th><th>Price</th><th>Saves/year</th><th>Payback</th>"
                   f"</tr></thead><tbody>{rows}</tbody></table></div>")
        out.append(note("Plug-in batteries go in a wall socket; installed prices include standard "
                        "installation (incl. VAT, checked Dec 2026). Each battery is replayed hour by hour on your meter "
                        f"data after net metering: storing solar you'd send back (worth ≈ €{b['v_exp']:.2f}) for when "
                        f"you buy (≈ €{b['p_eve']:.2f}), plus charging in cheap hours. Based on {real} month"
                        f"{'s' if real != 1 else ''} of your own data and a typical solar year of "
                        f"{b['year_kwh']:,.0f} kWh for the rest, so it gets better as the year fills in. ⭐ = best fit. "
                        "From 1 Jan the phone also sends a battery check on the 1st of each month."))
    return "".join(out)


def card_section(fig: dict | None) -> str:
    """The button to the energy year card on the website, filled in from this home's meter (yearcard.py)."""
    if not fig:
        return ""
    days = [fig[k] for f, k in (("power", "power_days"), ("gas_from", "gas_days")) if fig.get(f) == "est"]
    bits = [f"{fig['imp']:,.0f} kWh from the grid" if "imp" in fig else "", f"{fig['gas']:,.0f} m³ gas" if "gas" in fig else ""]
    src = (f"an estimate for a whole year from {min(days)} days of your own meter; it gets better every week" if days
           else "from your own meter" if "measured" in (fig.get("power"), fig.get("gas_from")) else "from your yearly bill")
    more = "" if "imp" in fig else " Power is left empty: that needs a longer log, your panels' yearly kWh or your bill."
    return ("<h2>Your energy year card</h2><div class='card ycard'><span class='ic elec'>" + icon("sun") + "</span><div>"
            f"<b>How does your home compare with homes like yours?</b><p>{' and '.join(b for b in bits if b)}: {src}.{more} "
            "The figures go straight to your own browser and are not sent to the website.</p></div>"
            f"<a href='{html.escape(yearcard.link(fig, SITE), quote=True)}' target='_blank' rel='noopener noreferrer'>"
            "Make my card</a></div>")


def upgrades_section(data: dict) -> str:
    """'Loont het?': each upgrade's price after subsidy, yearly saving and payback."""
    c = data.get("upgrades")
    out = ["<h2>Loont het? Upgrades after subsidy</h2>"]
    if not c:
        out.append(note("Once the phone has a week of gas readings (or you set <code>YEAR_GAS_M3</code>), this shows "
                        "whether a heat pump, insulation or more solar pays for itself after ISDE subsidy."))
        return "".join(out)
    inp = c["inputs"]
    d = c.get("deadline")
    if d:
        out.append(f"<div class='card alert'><span class='ic gas'>{icon('flame')}</span><div><b>Heat pump? Buy before "
                   f"31 Dec 2026.</b> A signed quote keeps €{d['per_old']:.0f} per kW subsidy; from 2027 it is "
                   f"€{d['per_new']:.0f}. At {d['kw']:.0f} kW that is €{d['diff']:,.0f} more.</div></div>")
    items = c["heating"] + c["insulation"] + [p for p in c["power"] if p]
    best = min((r for r in items if r["pays_off"]), key=lambda r: r["payback"], default=None)
    groups = (("Heating", c["heating"]), ("Insulation", c["insulation"]), ("Electricity", [p for p in c["power"] if p]))
    body = []
    for title, rs in groups:
        if not rs:
            continue
        body.append(f"<tr class='ugrp'><td>{title}</td><td class='pay'></td><td></td><td></td></tr>")
        for r in rs:
            if r["pays_off"] and r["payback"] <= 10:
                tone, word = "good", f"~{r['payback']:.0f} yr"
            elif r["pays_off"]:
                tone, word = "ok", f"~{r['payback']:.0f} yr"
            else:
                tone, word = "bad", "doesn't pay back"
            sub = f"<small>€{r['cost']:,.0f} − €{r['subsidy']:,.0f} subsidy = €{r['net']:,.0f}</small>" if r["subsidy"] else \
                f"<small>no subsidy</small>"
            star = " ⭐" if r is best else ""
            body.append(f"<tr><td>{html.escape(r['name'])}{star}<br>{sub}</td><td class='pay'>€{r['net']:,.0f}</td>"
                        f"<td>€{max(0.0, r['saving']):,.0f}</td><td><span class='pb {tone}'>{word}</span></td></tr>")
    out.append("<div class='card scroll upg' tabindex='0'><table><thead><tr><th>Upgrade</th><th class='pay'>You pay</th><th>Saves/yr</th>"
               f"<th>Payback</th></tr></thead><tbody>{''.join(body)}</tbody></table></div>")
    src = (f"{inp.gas_days} days of your gas meter, scaled to a year" if inp.gas_src == "meter" else "your yearly bill")
    out.append(note(f"Based on {inp.gas_m3:,.0f} m³ gas a year ({src}), gas €{inp.gas_price:.2f}/m³ and "
                    f"€{inp.elec_price:.2f}/kWh for a heat pump. ISDE subsidy for {c['year']}; insulation "
                    "subsidy is doubled when you do 2+ measures within 24 months. Prices are rough averages for "
                    f"a {inp.house_m2:.0f} m² home, assuming no insulation yet: set <code>INSULATED</code> to "
                    "what you have. Battery: see above. A Nationaal Warmtefonds loan is 0% up to €60,000 household "
                    f"income. ⭐ = best first step. Checked {loonhet.CHECKED}; always get a quote."))
    return "".join(out)


# ---------------------------------------------------------------- live data and serving

def make_html(now: datetime | None = None, local: bool = False) -> str:
    """local=True: the phone's own page, with a link to the device vault (never in the uploaded copies)."""
    now = now or datetime.now(z.TZ)
    today = now.date()
    first = weekly.week_start(today) - timedelta(days=7 * (WEEKS - 1))
    first = min(first, month_start(month_start(today) - timedelta(days=1)))   # whole of last month too
    start, end = weekly.bounds(first, (today - first).days + 1)
    prices = z.fetch_market_prices(start, end)
    ev = weekly.ev_sessions_between(start, end)
    solar, source = selfuse.load_solar()
    usage, heat = monthly.hourly_usage(monthly.read_log()), weekly.heat_data()
    data = collect(today, usage, prices, z.tariff_from_env(today), ev,
                   feedback.load(), solar, source, heat, read_dish_runs())
    try:
        data["yearcard"] = yearcard.figures(today, usage, solar, selfuse.year_kwh(), heat["gas"], bool(ev))
    except Exception as exc:
        print(f"Year card figures failed: {exc}", file=sys.stderr)
    links = [(label, href if href == "#" else SITE.rstrip("/") + "/" + href, cur) for label, href, cur in SITE_LINKS]
    if local:   # on the phone, Devices opens the phone's own vault instead of the website one
        links = [("Devices", "/vault", False) if label == "Devices" else (label, href, cur) for label, href, cur in links]
    return render(data, now, links=links)


def read_dish_runs() -> list[dict]:
    try:
        return [r for r in homeconnect.read_runs() if r["type"] == "Dishwasher"]
    except Exception as exc:
        print(f"Dishwasher runs unreadable: {exc}", file=sys.stderr)
        return []


def lan_ip() -> str:
    """The phone's address on the home network (no traffic is sent)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.168.1.1", 9))
        return s.getsockname()[0]
    except OSError:
        return "localhost"
    finally:
        s.close()


def serve(port: int, max_age_s: float = 900) -> ThreadingHTTPServer:
    """Serve the page in a background thread, rebuilding it at most every 15 minutes."""
    cache = {"at": -1e9, "html": b""}
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def _send(self, body: bytes, ctype: str, extra: dict | None = None):
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            """Device vault forms. Only from the vault page itself (no other site can post here)."""
            if self.path.split("?")[0] != "/vault":
                self.send_error(404)
                return
            origin = self.headers.get("Origin") or self.headers.get("Referer") or ""
            if origin and urllib.parse.urlsplit(origin).netloc != self.headers.get("Host", ""):
                self.send_error(403, "Form from another site")
                return
            size = int(self.headers.get("Content-Length") or 0)
            if size > vault.MAX_UPLOAD:
                self.send_error(413, "Too big (max 60 MB at once)")
                return
            try:
                fields, files = vault.parse_form(self.headers.get("Content-Type", ""), self.rfile.read(size))
                msg = vault.handle_post(fields, files)
            except Exception as exc:
                msg = f"Something went wrong: {exc}"
            self.send_response(303)
            self.send_header("Location", "/vault?msg=" + urllib.parse.quote(msg[:300]))
            self.end_headers()

        def do_GET(self):
            route = self.path.split("?")[0]
            if route == "/vault":
                query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                page = vault.render_page(vault.load(), datetime.now(z.TZ).date(), (query.get("msg") or [""])[0])
                self._send(page.encode("utf-8"), "text/html; charset=utf-8")
                return
            if route == "/vault/export.zip":
                self._send(vault.export_zip(), "application/zip",
                           {"Content-Disposition": f"attachment; filename=zontijd-vault-{date.today()}.zip"})
                return
            if route == "/vault/pack":
                import housepack
                query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                page = housepack.render(vault.load(), datetime.now(z.TZ).date(), lang=(query.get("lang") or ["nl"])[0],
                                        prices=bool(query.get("prices")))
                self._send(page.encode("utf-8"), "text/html; charset=utf-8")
                return
            if route.startswith("/vault/sheet/"):
                page = vault.render_sheet(vault.load(), route.rsplit("/", 1)[-1], datetime.now(z.TZ).date())
                if not page:
                    self.send_error(404)
                    return
                self._send(page.encode("utf-8"), "text/html; charset=utf-8")
                return
            if route.startswith("/vault/file/"):
                bits = urllib.parse.unquote(route).split("/")
                fpath = vault.file_path(bits[3], bits[4]) if len(bits) == 5 else None
                if not fpath:
                    self.send_error(404)
                    return
                with open(fpath, "rb") as fh:
                    self._send(fh.read(), mimetypes.guess_type(fpath)[0] or "application/octet-stream")
                return
            if route == "/vault/book" or route.startswith("/vault/book/"):
                import booking
                q = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).items()}
                today, bits = datetime.now(z.TZ).date(), urllib.parse.unquote(route).split("/")
                if route == "/vault/book":
                    page = booking.render_index(vault.load(), today)
                elif len(bits) == 4:
                    page = booking.render_device(vault.load(), bits[3], today, "en" if q.get("lang") == "en" else "nl",
                                                 booking.query_you(q))
                else:
                    page = None
                if not page:
                    self.send_error(404)
                    return
                self._send(page.encode("utf-8"), "text/html; charset=utf-8")
                return
            if route == "/claim" or route.startswith("/claim/"):
                import claims
                import panels
                q = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).items()}
                lang = "en" if q.get("lang") == "en" else "nl"
                today, bits = datetime.now(z.TZ).date(), urllib.parse.unquote(route).split("/")
                if route == "/claim/panels.csv":
                    self._send(claims.panels_csv(panels.load_state()).encode("utf-8"), "text/csv; charset=utf-8",
                               {"Content-Disposition": f"attachment; filename=zontijd-panels-{today}.csv"})
                    return
                if route == "/claim":
                    page = claims.render_index(vault.load(), panels.load_state(), today)
                elif len(bits) == 4 and bits[2] == "panel":
                    page = claims.render_panel(vault.load(), panels.load_state(), bits[3], today, lang)
                elif len(bits) == 3:
                    page = claims.render_device(vault.load(), bits[2], today, lang, q.get("fault", "")[:500],
                                                q.get("since", "")[:10])
                else:
                    page = None
                if not page:
                    self.send_error(404)
                    return
                self._send(page.encode("utf-8"), "text/html; charset=utf-8")
                return
            if route not in ("/", "/index.html"):
                self.send_error(404)
                return
            with lock:
                if time.monotonic() - cache["at"] > max_age_s or "refresh" in self.path:
                    try:
                        cache["html"] = make_html(local=True).encode("utf-8")
                        cache["at"] = time.monotonic()
                    except Exception as exc:
                        if not cache["html"]:
                            self.send_error(503, f"Dashboard not ready: {exc}")
                            return
                body = cache["html"]
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def main(argv: list[str]) -> int:
    if "--serve" in argv:
        port = int(z.env_str("DASHBOARD_PORT", "8765"))
        serve(port)
        print(f"Dashboard on http://{lan_ip()}:{port} (Ctrl+C to stop)")
        while True:
            time.sleep(3600)
    page = make_html()
    with open(OUT_FILE, "w", encoding="utf-8") as fh:
        fh.write(page)
    print(f"Wrote {OUT_FILE}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
