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
import os
import socket
import sys
import threading
import time
from datetime import date, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import feedback
import heating
import monthly
import selfuse
import weekly
import zontijd as z

WEEKS = 8
OUT_FILE = os.path.expanduser("~/zontijd-dashboard.html")


# ---------------------------------------------------------------- numbers

def collect(today: date, usage: dict, prices: dict, tariff, ev_sessions: list[dict], store: dict,
            solar: dict | None = None, solar_source: str | None = None, heat: dict | None = None) -> dict:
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
    rows = (heat or {}).get("rows", [])
    latest = rows[-1] if rows else None
    return {"today": today, "weeks": weeks, "gas_price": (heat or {}).get("price_m3", heating.gas_price()),
            "heat_now": latest, "days": days, "profile": profile,
            "solar_source": solar_source, "battery": battery, "net_metering": tariff.net_metering,
            "expensive_hours": expensive_hours, "profile_days": len({h.date() for h in usage if since <= h <= until})}


# ---------------------------------------------------------------- drawing

def nice_max(v: float) -> tuple[float, float]:
    """A round axis top and step (1, 2, 2.5 or 5 x 10^n) for values up to v, about 4 gridlines."""
    if v <= 0:
        return 1.0, 0.5
    mag = 10 ** math.floor(math.log10(v / 4))
    step = next(m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= v / 4)
    return step * math.ceil(v / step - 1e-9), step


def bar_chart(labels: list[str], series: list[tuple[str, str, list]], unit: str, fmt: str,
              title: str, shade: set[int] | None = None, tips: list[str] | None = None) -> str:
    """Inline SVG bar chart. series = [(name, css colour var, values)]; None values draw nothing."""
    w, h, left, bottom, top_pad = 360, 170, 34, 22, 8
    plot_w, plot_h = w - left - 8, h - bottom - top_pad
    vals = [v for _, _, vs in series for v in vs if v is not None]
    top, step = nice_max(max(vals) if vals else 0)
    n, k = len(labels), len(series)
    slot = plot_w / n
    gap = 2
    bar_w = max(2.0, min(18.0, (slot * 0.7 - gap * (k - 1)) / k))
    group_w = bar_w * k + gap * (k - 1)

    def y(v):
        return top_pad + plot_h - v / top * plot_h

    out = [f'<svg viewBox="0 0 {w} {h}" role="img" aria-label="{html.escape(title)}">']
    for i in sorted(shade or ()):
        out.append(f'<rect class="shade" x="{left + i * slot:.1f}" y="{top_pad}" width="{slot:.1f}" height="{plot_h}"/>')
    t = 0.0
    while t <= top + 1e-9:
        out.append(f'<line class="grid" x1="{left}" x2="{w - 8}" y1="{y(t):.1f}" y2="{y(t):.1f}"/>'
                   f'<text class="tick" x="{left - 6}" y="{y(t) + 4:.1f}" text-anchor="end">{t:{".0f" if step >= 1 else ".1f"}}</text>')
        t += step
    out.append(f'<line class="axis" x1="{left}" x2="{w - 8}" y1="{y(0):.1f}" y2="{y(0):.1f}"/>')
    every = 1 if n <= 14 else 3
    for i, lab in enumerate(labels):
        x0 = left + i * slot + (slot - group_w) / 2
        tip_parts = []
        for j, (name, colour, vs) in enumerate(series):
            v = vs[i]
            if v is None:
                continue
            tip_parts.append(f"{name}: {v:{fmt}} {unit}")
            if v <= 0:
                continue
            x, yt, hh = x0 + j * (bar_w + gap), y(v), y(0) - y(v)
            r = min(4.0, bar_w / 2, hh)
            out.append(f'<path fill="var({colour})" d="M{x:.1f},{y(0):.1f}V{yt + r:.1f}'
                       f'Q{x:.1f},{yt:.1f} {x + r:.1f},{yt:.1f}H{x + bar_w - r:.1f}'
                       f'Q{x + bar_w:.1f},{yt:.1f} {x + bar_w:.1f},{yt + r:.1f}V{y(0):.1f}Z"/>')
        tip = (tips[i] if tips else lab) + ("<br>" + "<br>".join(tip_parts) if tip_parts else "<br>no data")
        out.append(f'<rect class="hit" x="{left + i * slot:.1f}" y="{top_pad}" width="{slot:.1f}" '
                   f'height="{plot_h}" data-tip="{html.escape(tip)}"/>')
        if i % every == 0:
            out.append(f'<text class="tick" x="{left + (i + 0.5) * slot:.1f}" y="{h - 6}" '
                       f'text-anchor="middle">{html.escape(lab)}</text>')
    out.append("</svg>")
    legend = ""
    if k > 1 or shade:
        items = [f'<span><i style="background:var({c})"></i>{html.escape(nm)}</span>' for nm, c, _ in series]
        if shade:
            items.append('<span><i class="shade-key"></i>Usually the priciest hours</span>')
        legend = f'<div class="legend">{"".join(items)}</div>'
    return f'<figure><figcaption>{html.escape(title)}</figcaption>{legend}{"".join(out)}</figure>'


def eur(v: float) -> str:
    return f"€{v:,.2f}"


def tile(label: str, value: str, now: float | None, before: float | None, good_down: bool = True) -> str:
    delta = ""
    if now is not None and before:
        pct = (now - before) / before
        if abs(pct) >= 0.05:
            good = (pct < 0) == good_down
            delta = (f'<div class="delta {"good" if good else ""}">{"↓" if pct < 0 else "↑"} {abs(pct):.0%} '
                     f'vs week before</div>')
        else:
            delta = '<div class="delta">about the same as the week before</div>'
    return f'<div class="tile"><div class="label">{label}</div><div class="value">{value}</div>{delta}</div>'


CSS = """
:root{color-scheme:light;--page:#f9f9f9;--surface:#ffffff;--ink:#191919;--ink2:#666666;--grid:#e7e7e7;
--axis:#c2c2c2;--ring:rgba(11,11,11,.10);--s1:#257de0;--s2:#f47230;--s3:#00b894;--s4:#d9480f;--shade:rgba(236,70,71,.08);
--good:#006c10}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--page:#0b0b0b;
--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--ring:rgba(255,255,255,.10);
--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#f0703a;--shade:rgba(235,98,99,.12);--good:#53c556}}
:root[data-theme="dark"]{color-scheme:dark;--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;
--grid:#303030;--axis:#474747;--ring:rgba(255,255,255,.10);--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#f0703a;
--shade:rgba(235,98,99,.12);--good:#53c556}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);
font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:760px;margin:0 auto;padding:20px 16px 40px}h1{font-size:22px;margin:0 0 2px}
.sub{color:var(--ink2);margin:0 0 18px}h2{font-size:16px;margin:28px 0 10px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}
.tile,figure,.note,table{background:var(--surface);border:1px solid var(--ring);border-radius:12px}
.tile{padding:12px 14px}.label{color:var(--ink2);font-size:13px}.value{font-size:22px;font-weight:600}
.delta{color:var(--ink2);font-size:12px}.delta.good{color:var(--good)}
figure{margin:0 0 12px;padding:12px 12px 6px}figcaption{font-weight:600;margin-bottom:4px}
svg{width:100%;height:auto;display:block}.grid{stroke:var(--grid);stroke-width:1}
.axis{stroke:var(--axis);stroke-width:1}.tick{fill:var(--ink2);font-size:11.5px;font-variant-numeric:tabular-nums}
.shade{fill:var(--shade)}.hit{fill:transparent}.hit:hover{fill:var(--grid);fill-opacity:.35}
.legend{display:flex;flex-wrap:wrap;gap:14px;color:var(--ink2);font-size:13px;margin-bottom:4px}
.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}
.legend i.shade-key{background:var(--shade);outline:1px solid var(--ring)}
.note{padding:12px 14px;color:var(--ink2)}
.scroll{overflow-x:auto}table{border-collapse:separate;border-spacing:0;width:100%;font-size:13px;
font-variant-numeric:tabular-nums}th,td{padding:7px 10px;text-align:right;white-space:nowrap;
border-bottom:1px solid var(--grid)}th:first-child,td:first-child{text-align:left}tr:last-child td{border:0}
th{color:var(--ink2);font-weight:500}
#tip{position:fixed;pointer-events:none;background:var(--ink);color:var(--surface);padding:6px 9px;
border-radius:8px;font-size:12px;display:none;z-index:9;max-width:220px}
footer{color:var(--ink2);font-size:12px;margin-top:24px}
"""

JS = """
const tip=document.getElementById('tip');
document.querySelectorAll('.hit').forEach(r=>{
 const show=e=>{tip.innerHTML=r.dataset.tip;tip.style.display='block';
  const x=(e.touches?e.touches[0]:e).clientX,y=(e.touches?e.touches[0]:e).clientY;
  tip.style.left=Math.min(x+12,innerWidth-tip.offsetWidth-8)+'px';tip.style.top=(y-tip.offsetHeight-12)+'px';};
 r.addEventListener('mousemove',show);r.addEventListener('touchstart',show,{passive:true});
 r.addEventListener('mouseleave',()=>tip.style.display='none');});
document.addEventListener('touchstart',e=>{if(!e.target.classList.contains('hit'))tip.style.display='none'},{passive:true});
"""


def render(data: dict, generated: datetime) -> str:
    weeks, days = data["weeks"], data["days"]
    has_meter = any(w["stats"] for w in weeks)
    full = [w for w in weeks if not w["current"]]
    last, before = full[-1], full[-2]
    ls, bs = last["stats"], before["stats"]
    if bs and ls and bs["days"] < ls["days"]:
        bs = None   # half-logged week before: don't compare

    def g(st, key):
        return st[key] if st else None

    parts = [f"<h1>ZonTijd</h1><p class='sub'>Your electricity trends · updated {generated:%a %-d %b, %H:%M}</p>"]
    if not has_meter and not any(w["ev_kwh"] or w.get("gas_m3") or w.get("floor_kwh") for w in weeks):
        parts.append("<p class='note'>No data yet. The phone logs your meter every hour, so the first "
                     "bars appear after a day and the weekly trends fill in over the coming weeks.</p>")
    else:
        wk = f"week {last['first'].isocalendar()[1]} ({last['first']:%-d %b}–{last['first'] + timedelta(days=6):%-d %b})"
        parts.append(f"<h2>Last week, {wk}</h2><div class='tiles'>")
        parts.append(tile("Grid cost", eur(ls["cost"]) if ls else "–", g(ls, "cost"), g(bs, "cost")))
        parts.append(tile("From the grid", f"{ls['import']:.0f} kWh" if ls else "–", g(ls, "import"), g(bs, "import")))
        parts.append(tile("Sent back", f"{ls['export']:.0f} kWh" if ls else "–", g(ls, "export"), g(bs, "export"),
                          good_down=False))
        parts.append(tile("Car", f"{last['ev_kwh']:.0f} kWh", last["ev_kwh"] or None, before["ev_kwh"] or None))
        parts.append(tile("Saved by tips", eur(last["saved"]), None, None))
        parts.append("</div>")

        labels = [("Now" if w["current"] else f"{w['first']:%-d/%-m}") for w in weeks]
        wtips = [f"Week of {w['first']:%-d %b}" + (" (so far)" if w["current"] else "") for w in weeks]
        parts.append("<h2>Week by week</h2>")
        parts.append(bar_chart(labels, [("Grid cost", "--s1", [g(w["stats"], "cost") for w in weeks])],
                               "€", ".2f", "Grid cost per week (€)", tips=wtips))
        parts.append(bar_chart(labels, [("From the grid", "--s1", [g(w["stats"], "import") for w in weeks]),
                                        ("Sent back", "--s2", [g(w["stats"], "export") for w in weeks]),
                                        ("Car", "--s3", [w["ev_kwh"] or None for w in weeks])],
                               "kWh", ".0f", "Energy per week (kWh)", tips=wtips))

        parts.append(solar_section(data, labels, wtips))
        parts.append(heating_section(data, labels, wtips))

        parts.append("<h2>Last 14 days</h2>")
        parts.append(bar_chart([f"{d['day']:%a}"[:2] for d in days],
                               [("From the grid", "--s1", [d["import"] for d in days]),
                                ("Sent back", "--s2", [d["export"] for d in days])],
                               "kWh", ".0f", "Energy per day (kWh)",
                               tips=[f"{d['day']:%a %-d %b}" + (f" · {eur(d['cost'])}" if d["cost"] is not None else "")
                                     for d in days]))

        if any(v is not None for v in data["profile"]):
            n = data["profile_days"]
            parts.append("<h2>When you use grid power</h2>")
            parts.append(bar_chart([f"{h:02d}" for h in range(24)],
                                   [("Average", "--s1", data["profile"])], "kWh", ".2f",
                                   f"Average grid use per hour of the day, last {n} day{'s' if n != 1 else ''} (kWh)",
                                   shade=data["expensive_hours"],
                                   tips=[f"{h:02d}:00–{(h + 1) % 24:02d}:00" for h in range(24)]))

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
        parts.append("<h2>The numbers</h2><div class='scroll'><table><thead><tr><th>Week of</th><th>Grid kWh</th>"
                     "<th>Grid €</th><th>Sent back kWh</th><th>Car kWh</th><th>Avg €/kWh</th>"
                     "<th>In cheap hours</th><th>Saved by tips</th></tr></thead><tbody>"
                     + "".join(rows) + "</tbody></table></div>")
    parts.append("<footer>Estimates from your P1 meter, Zaptec and day-ahead prices, excluding fixed costs. "
                 "This page is only reachable on your home Wi-Fi.</footer>")
    return ("<!doctype html><html lang='en'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            f"<title>ZonTijd trends</title><style>{CSS}</style></head><body><main>{''.join(parts)}</main>"
            f"<div id='tip'></div><script>{JS}</script></body></html>")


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
        out.append(tile("Gas last week", f"{last['gas_m3']:.0f} m³", last["gas_m3"], pg))
        out.append(tile("Gas cost", eur(last["gas_m3"] * price), None, None))
    if last and last["boiler_heat"] + last["boiler_dhw"] > 0:
        share = last["boiler_heat"] / (last["boiler_heat"] + last["boiler_dhw"])
        out.append(tile("Heating / hot water", f"{share:.0%} / {1 - share:.0%}", None, None))
    if last and last.get("floor_kwh") is not None:
        out.append(tile("Floor heating", f"{last['floor_kwh']:.0f} kWh", None, None))
    if now.get("room") is not None:
        out.append(tile("Room now", f"{now['room']:.1f} °C", None, None))
    if now.get("floor") is not None:
        out.append(tile("Floor now", f"{now['floor']:.1f} °C", None, None))
    if now.get("pressure") is not None:
        out.append(tile("Boiler pressure", f"{now['pressure']:.1f} bar", None, None))
    out.append("</div>")
    if any(w.get("gas_m3") for w in weeks):
        out.append(bar_chart(labels, [("Gas", "--s4", [w.get("gas_m3") for w in weeks])], "m³", ".0f",
                             "Gas per week (m³)",
                             tips=[t + (f" · {w['outdoor']:.1f} °C outside" if w.get("outdoor") is not None else "")
                                   for t, w in zip(wtips, weeks)]))
    if any(w.get("floor_kwh") for w in weeks):
        out.append(bar_chart(labels, [("Floor heating", "--s3", [w.get("floor_kwh") for w in weeks])], "kWh", ".0f",
                             "Electric floor heating per week (kWh)", tips=wtips))
    out.append(f"<p class='note'>Gas from your gas meter through the P1, at €{price:.2f}/m³ (GAS_PRICE). "
               "Colder weeks use more gas; the weekly message also compares after the weather.</p>")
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
            out.append(tile("Solar used at home", f"{ls['self_share']:.0%}", None, None))
            out.append(tile("House on own solar", f"{ls['self_sufficiency']:.0%}", None, None))
            out.append(tile("Solar produced", f"{ls['produced']:.0f} kWh", None, None))
            out.append("</div>")
        out.append(bar_chart(labels, [("Used at home", "--s3", [x["self_used"] if x else None for x in su]),
                                      ("Sent back", "--s2", [x["exported"] if x else None for x in su])],
                             "kWh", ".0f", f"Solar per week{est} (kWh)", tips=wtips))
    else:
        out.append("<p class='note'>Connect your Enphase solar (<code>sh ~/zontijd/setup_enphase.sh</code>) to see "
                   "how much of your solar you use yourself.</p>")
    lost = last["export_lost"] if last else 0
    if lost >= 0.1:
        when = "From 1 Jan, using" if data.get("net_metering") else "Using"
        out.append(f"<p class='note'>{when} last week's sent-back solar yourself instead of exporting it would "
                   f"save about {eur(lost)} a week. Run the dishwasher, laundry and car in the sunny hours.</p>")
    b = data.get("battery")
    if b:
        rows = "".join(
            f"<tr><td>{html.escape(x['name'])}{' ⭐' if x['name'] == b.get('best') else ''}</td><td>{x['kwh']:g} kWh</td>"
            f"<td>€{x['price']:,.0f}</td><td>€{x['saving']:,.0f}</td><td>{payback_text(x['payback'])}</td></tr>"
            for x in b["sizes"])
        real = len(b["real_months"])
        out.append("<h2>Would a home battery pay off?</h2><div class='scroll'><table><thead><tr><th>Battery</th>"
                   "<th>Usable</th><th>Price</th><th>Saves/year</th><th>Payback</th>"
                   f"</tr></thead><tbody>{rows}</tbody></table></div>"
                   "<p class='note'>Plug-in batteries go in a wall socket; installed prices include standard "
                   "installation (incl. VAT, checked Dec 2026). Each battery is replayed hour by hour on your meter "
                   f"data after net metering: storing solar you'd send back (worth ≈ €{b['v_exp']:.2f}) for when "
                   f"you buy (≈ €{b['p_eve']:.2f}), plus charging in cheap hours. Based on {real} month"
                   f"{'s' if real != 1 else ''} of your own data and a typical solar year of "
                   f"{b['year_kwh']:,.0f} kWh for the rest, so it gets better as the year fills in. ⭐ = best fit. "
                   "From 1 Jan the phone also sends a battery check on the 1st of each month.</p>")
    return "".join(out)


# ---------------------------------------------------------------- live data and serving

def make_html(now: datetime | None = None) -> str:
    now = now or datetime.now(z.TZ)
    today = now.date()
    first = weekly.week_start(today) - timedelta(days=7 * (WEEKS - 1))
    start, end = weekly.bounds(first, (today - first).days + 1)
    prices = z.fetch_market_prices(start, end)
    ev = weekly.ev_sessions_between(start, end)
    solar, source = selfuse.load_solar()
    data = collect(today, monthly.hourly_usage(monthly.read_log()), prices, z.tariff_from_env(today), ev,
                   feedback.load(), solar, source, weekly.heat_data())
    return render(data, now)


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
        def do_GET(self):
            if self.path.split("?")[0] not in ("/", "/index.html"):
                self.send_error(404)
                return
            with lock:
                if time.monotonic() - cache["at"] > max_age_s or "refresh" in self.path:
                    try:
                        cache["html"] = make_html().encode("utf-8")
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
