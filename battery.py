#!/usr/bin/env python3
"""ZonTijd battery check: would a home battery save you money, and which one?

Replays your real hourly P1 data (what went in and out of the house) through a simulated
battery, hour by hour, for several real batteries: plug-in ones you put in a socket yourself,
and installed ones. Each battery:
  - stores solar you would otherwise send back, and uses it when the house draws from the grid
    ("nul op de meter"),
  - and, like the smart modes of these batteries, also charges from the grid in the day's
    cheapest hours when the price gap to the priciest hours pays for the losses.

On the 1st of every month (from 1 Jan 2027) the phone sends last month's result: what each
battery would have saved on your fixed rates and on dynamic prices, a yearly estimate and the
payback time, and which one fits best.

Run by hand:   python battery.py            last month
               python battery.py 2027-01    a given month
"""

from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta

import zontijd as z

PRICES_CHECKED = "Dec 2026"


@dataclass
class Battery:
    key: str
    name: str
    plug_in: bool          # plug into a socket yourself (max 800 W back into a shared group)
    kwh: float             # usable capacity
    charge_w: float
    discharge_w: float
    eff: float             # round trip
    price: float           # EUR incl. VAT; installed ones incl. standard installation
    standby_w: float
    life_years: float
    note: str = ""


# Prices from the makers' sites and Dutch comparison sites, Dec 2026. Override any price with
# BATTERY_PRICE_<KEY>, e.g. BATTERY_PRICE_HOMEWIZARD=995.
CATALOGUE = [
    Battery("homewizard", "HomeWizard Plug-In Battery", True, 2.7, 800, 800, 0.80, 1095, 1, 10,
            "works with your P1 meter and app"),
    Battery("homewizard2", "2× HomeWizard Plug-In", True, 5.4, 1600, 800, 0.80, 2190, 2, 10,
            "two units, still 800 W out on one group"),
    Battery("marstek", "Marstek Venus E 3.0", True, 4.6, 2500, 800, 0.85, 1150, 5, 10,
            "5.12 kWh (about 4.6 usable), 800 W out as plug-in"),
    Battery("sessy", "Sessy 5 kWh (installed)", False, 5.0, 2200, 1700, 0.85, 3700, 10, 12,
            "Dutch, works with dynamic contracts"),
    Battery("enphase", "Enphase IQ Battery 5P (installed)", False, 5.0, 3840, 3840, 0.90, 5426, 5, 15,
            "fits your Enphase system and app"),
    Battery("sessy10", "Sessy 10 kWh (installed)", False, 10.0, 3700, 3400, 0.85, 5399, 15, 12,
            "big; mostly pays through price trading"),
]


def catalogue() -> list[Battery]:
    out = []
    for b in CATALOGUE:
        raw = z.env_str(f"BATTERY_PRICE_{b.key.upper()}")
        out.append(replace(b, price=float(raw)) if raw else b)
    return out


# ---------------------------------------------------------------- simulation

def plan_grid_charging(day_hours: list[datetime], prices: dict, t: z.Tariff, b: Battery) -> set[datetime]:
    """Cheapest hours of the day to charge from the grid, if the gap to the priciest hours pays."""
    if len(day_hours) < 12:
        return set()
    pi = {h: t.import_price(prices[h]) for h in day_hours}
    n_dis = max(1, math.ceil(b.kwh / (b.discharge_w / 1000)))
    peak = sum(sorted(pi.values(), reverse=True)[:n_dis]) / n_dis
    n_ch = max(1, math.ceil(b.kwh / (b.charge_w / 1000)))
    cheap = sorted(day_hours, key=pi.get)[:n_ch]
    return {h for h in cheap if b.eff * peak - pi[h] > 0.01}


def simulate(usage: dict, prices: dict, t: z.Tariff, b: Battery, smart: bool = True) -> dict:
    """Replay hourly (import, export) kWh with battery b. Returns money and energy totals."""
    e_in = e_out = b.eff ** 0.5
    ch_kw, dis_kw = b.charge_w / 1000, b.discharge_w / 1000
    hours = sorted(h for h in usage if h in prices)
    by_day: dict[date, list[datetime]] = {}
    for h in hours:
        by_day.setdefault(h.date(), []).append(h)
    soc = 0.0
    without = with_ = solar_in = grid_in = out = 0.0
    for day, hs in sorted(by_day.items()):
        grid_hours = plan_grid_charging(hs, prices, t, b) if smart else set()
        export_after = {}
        acc = 0.0
        for h in reversed(hs):
            export_after[h] = acc
            acc += usage[h][1]
        for h in hs:
            imp0, exp0 = usage[h]
            imp, exp = imp0, exp0
            pi, ps = t.import_price(prices[h]), t.solar_value(prices[h])
            c = min(exp, ch_kw, (b.kwh - soc) / e_in)       # store solar instead of sending it back
            soc += c * e_in
            exp -= c
            solar_in += c
            if h in grid_hours:
                room = max(0.0, b.kwh - soc - export_after[h] * e_in)   # leave room for later sun
                g = min(ch_kw - c, room / e_in)
                if g > 0:
                    soc += g * e_in
                    imp += g
                    grid_in += g
            else:
                d = min(imp, dis_kw, soc * e_out)              # cover what the house draws
                soc -= d / e_out
                imp -= d
                out += d
            without += imp0 * pi - exp0 * ps
            with_ += imp * pi - exp * ps
        standby = b.standby_w / 1000 * len(hs)
        with_ += standby * sum(t.import_price(prices[h]) for h in hs) / len(hs)
    days = len(by_day)
    return {"saving": without - with_, "solar_in": solar_in, "grid_in": grid_in, "delivered": out,
            "days": days, "cycles": out / b.kwh if b.kwh else 0.0}


# ---------------------------------------------------------------- typical year (months without data)

def hour_shape(month: int) -> list[float]:
    """Share of a day's solar per local clock hour for a Dutch roof in `month` (sums to 1)."""
    daylen = 12 + 4.3 * math.sin(2 * math.pi * (month - 3.7) / 12)
    noon = 13.6 if 4 <= month <= 10 else 12.6          # summer time shifts the clock
    rise, sett = noon - daylen / 2, noon + daylen / 2
    w = [max(0.0, math.sin(math.pi * (h + 0.5 - rise) / (sett - rise))) if rise < h + 0.5 < sett else 0.0
         for h in range(24)]
    s = sum(w)
    return [x / s for x in w]


def typical_prices(start: datetime, days: int) -> dict:
    """Day-ahead market prices by hour of day, from EVENING_MARKET / NIGHT_MARKET / MIDDAY_MARKET."""
    eve, night, mid = (z.env_float("EVENING_MARKET", 0.13), z.env_float("NIGHT_MARKET", 0.08),
                       z.env_float("MIDDAY_MARKET", 0.04))
    other = (eve + night) / 2
    out = {}
    for d in range(days):
        for h in range(24):
            p = night if h < 6 else mid if 11 <= h < 16 else eve if 17 <= h < 22 else other
            out[start + timedelta(days=d, hours=h)] = p
    return out


def use_profile(usage: dict, solar: dict) -> list[float] | None:
    """Average home use (grid + own solar) per hour of day, from the last 28 days of data."""
    if not usage:
        return None
    last = max(usage)
    hrs = [h for h in usage if h > last - timedelta(days=28)]
    if len({h.date() for h in hrs}) < 3:
        return None
    sums, counts = [0.0] * 24, [0] * 24
    for h in hrs:
        imp, exp = usage[h]
        sums[h.hour] += imp + max(0.0, solar.get(h, 0.0) - exp)
        counts[h.hour] += 1
    return [s / c if c else 0.0 for s, c in zip(sums, counts)]


def typical_month(month: int, profile: list[float], year_kwh: float) -> dict:
    """Four synthetic days (sunny, grey, sunny, grey) of hourly (import, export) for `month`."""
    import selfuse
    s_day = year_kwh * selfuse.MONTH_SHARE[month - 1] / 30.4
    shape = hour_shape(month)
    start = datetime(2027, month, 1, tzinfo=z.TZ)
    out = {}
    for d, factor in enumerate((1.6, 0.4, 1.6, 0.4)):
        for h in range(24):
            net = profile[h] - s_day * factor * shape[h]
            out[start + timedelta(days=d, hours=h)] = (max(0.0, net), max(0.0, -net))
    return out


def yearly(usage: dict, solar: dict, year_kwh: float | None, t: z.Tariff, batteries: list[Battery]) -> dict | None:
    """Saving per year per battery: real months (20+ logged days) replayed, a typical year for the rest."""
    profile = use_profile(usage, solar)
    if not profile or not year_kwh:
        return None
    by_month: dict[int, dict] = {}
    for h, u in usage.items():
        by_month.setdefault(h.month, {})[h] = u
    real = {m: u for m, u in by_month.items() if len({h.date() for h in u}) >= 20}
    res = {b.key: {"battery": b, "saving": 0.0, "delivered": 0.0} for b in batteries}
    export_year = 0.0
    for m in range(1, 13):
        ndays = (date(2027 + (m == 12), m % 12 + 1, 1) - date(2027, m, 1)).days
        if m in real:
            u = real[m]
            first = min(u).replace(hour=0)
            prices = typical_prices(first, (max(u) - first).days + 1)
        else:
            u = typical_month(m, profile, year_kwh)
            prices = typical_prices(datetime(2027, m, 1, tzinfo=z.TZ), 4)
        n_logged = len({h.date() for h in u})
        export_year += sum(v[1] for v in u.values()) * ndays / n_logged
        for b in batteries:
            r = simulate(u, prices, t, b)
            if r["days"]:
                res[b.key]["saving"] += r["saving"] * ndays / r["days"]
                res[b.key]["delivered"] += r["delivered"] * ndays / r["days"]
    for r in res.values():
        b = r["battery"]
        r["payback"] = b.price / r["saving"] if r["saving"] > 0 else None
        r["pays_off"] = r["payback"] is not None and r["payback"] <= b.life_years
    return {"results": list(res.values()), "real_months": sorted(real), "export_year": export_year}


def best(year: dict | None) -> dict | None:
    """The battery with the shortest payback, if any pays back within its life."""
    if not year:
        return None
    ok = [r for r in year["results"] if r["pays_off"]]
    return min(ok, key=lambda r: r["payback"]) if ok else None


# ---------------------------------------------------------------- monthly battery check

def month_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    start = datetime(year, month, 1, tzinfo=z.TZ)
    nxt = datetime(year + (month == 12), month % 12 + 1, 1, tzinfo=z.TZ)
    return start, nxt - timedelta(seconds=1)


def month_results(usage: dict, fixed_prices: dict, dyn_prices: dict, month_start: date,
                  batteries: list[Battery]) -> list[dict]:
    """Last month replayed with each battery, under 2027 rules: on fixed rates and on dynamic prices."""
    after = max(month_start, date(2027, 1, 1))
    t_fixed = replace(z.tariff_from_env(after), net_metering=False, dynamic=False)
    t_dyn = replace(z.tariff_from_env(max(after, z.dynamic_from())), net_metering=False, dynamic=True)
    out = []
    for b in batteries:
        f = simulate(usage, fixed_prices, t_fixed, b) if fixed_prices else None
        d = simulate(usage, dyn_prices, t_dyn, b) if dyn_prices else None
        out.append({"battery": b, "fixed": f, "dynamic": d})
    return out


def build_check(year: int, month: int, usage: dict, fixed_prices: dict, dyn_prices: dict,
                yr: dict | None, batteries: list[Battery]) -> str:
    start, end = month_bounds(year, month)
    u = {h: v for h, v in usage.items() if start <= h <= end}
    days = len({h.date() for h in u})
    lines = [f"🔋 Battery check for {start:%B %Y}"]
    if days < 7:
        lines.append(f"Only {days} day{'s' if days != 1 else ''} of meter data for this month, so no check yet.")
        return "\n".join(lines)
    exp = sum(v[1] for v in u.values())
    lines.append(f"Based on {days} days of your meter data ({exp:.0f} kWh sent back), "
                 + ("as if net metering had already ended." if start.date() < date(2027, 1, 1) else "with net metering gone."))
    lines.append("Saved last month with a battery (fixed rates / dynamic prices):")
    res = month_results(u, {h: p for h, p in fixed_prices.items() if start <= h <= end},
                        {h: p for h, p in dyn_prices.items() if start <= h <= end}, start.date(), batteries)
    by_key = {r["battery"].key: r for r in (yr or {}).get("results", [])}
    for r in res:
        b = r["battery"]
        f = f"€{r['fixed']['saving']:.2f}" if r["fixed"] else "–"
        d = f"€{r['dynamic']['saving']:.2f}" if r["dynamic"] else "–"
        y = by_key.get(b.key)
        tail = ""
        if y:
            pb = f"pays back in ~{y['payback']:.0f} yr" if y["payback"] else "doesn't pay back"
            tail = f" → ≈ €{y['saving']:.0f}/yr, {pb}"
        lines.append(f"• {b.name} (€{b.price:,.0f}): {f} / {d}{tail}")
    top = best(yr)
    if top:
        b = top["battery"]
        lines.append(f"👉 Best fit: {b.name}, about €{top['saving']:.0f} a year, back in ~{top['payback']:.0f} years "
                     f"(expected life {b.life_years:.0f}). {b.note[:1].upper() + b.note[1:]}.")
    elif yr:
        lines.append("👉 None of these pays for itself within its life at today's prices. Using your solar "
                     "yourself (laundry, car, dishwasher at midday) is the cheaper 'battery' for now.")
    if yr:
        real = len(yr["real_months"])
        lines.append(f"Yearly figures: dynamic prices, {real} month{'s' if real != 1 else ''} of your data and a "
                     "typical solar year for the rest. They get better every month.")
    lines.append(f"Prices checked {PRICES_CHECKED}, incl. VAT; installed ones incl. standard installation. "
                 "Winter months show little: the real test is spring and summer.")
    return "\n".join(lines)


def make_check(year: int, month: int) -> str:
    import monthly
    import selfuse
    start, end = month_bounds(year, month)
    usage = monthly.hourly_usage(monthly.read_log())
    try:
        fixed = z.fixed_prices(start, end)
    except Exception as exc:
        print(f"Fixed prices unavailable: {exc}", file=sys.stderr)
        fixed = {}
    try:
        dyn = z.fetch_dynamic_prices(start, end)
    except Exception as exc:
        print(f"Dynamic prices unavailable: {exc}", file=sys.stderr)
        dyn = {}
    solar, _ = selfuse.load_solar()
    batteries = catalogue()
    yr = yearly(usage, solar, selfuse.year_kwh(), selfuse.after_tariff(start.date()), batteries)
    return build_check(year, month, usage, fixed, dyn, yr, batteries)


def check_due(today: date, now_hour: int, state: dict) -> str | None:
    """The month to report on (YYYY-MM) on the 1st from 09:00, from 1 Jan 2027, once per month."""
    if today < date(2027, 1, 1) or today.day != 1 or now_hour < 9 or z.env_str("BATTERY_CHECK") == "off":
        return None
    prev = today - timedelta(days=1)
    key = f"{prev:%Y-%m}"
    return None if state.get("battery_sent") == key else key


def main(argv: list[str]) -> int:
    if argv and not argv[0].startswith("-"):
        y, m = (int(x) for x in argv[0].split("-"))
    else:
        prev = date.today().replace(day=1) - timedelta(days=1)
        y, m = prev.year, prev.month
    msg = make_check(y, m)
    print(msg)
    topic = z.env_str("NTFY_TOPIC")
    if topic and "--send" in argv:
        z.send_ntfy(topic, msg, z.env_str("NTFY_SERVER", "https://ntfy.sh"), title="ZonTijd battery check")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
