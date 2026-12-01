#!/usr/bin/env python3
"""ZonTijd self-consumption: how much of your solar you use yourself, and what a home battery would save.

From 1 Jan 2027 net metering (salderingsregeling) ends. A kWh you send back then earns only
the feed-in price (market price on a dynamic contract, at least 50% of the bare supply rate on
a fixed one, minus any terugleverkosten), while a kWh you buy costs the full rate with taxes.
So every kWh of solar you use yourself is worth several times more than one you export.

Data:
  - P1 meter (hourly log on the phone): what went in and out of the house
  - Enphase gateway (optional, setup_enphase.sh): what the panels produced, logged every hour
    to ~/zontijd-solar.csv. Self-used = produced - exported.
  - Without Enphase: an estimate from Open-Meteo sunshine data if LAT, LON and KWP are set.

The battery estimate replays your real hourly meter data through a simulated battery for the
months the phone has logged, and uses a typical Dutch solar year for the other months, so it
gets more accurate as the year fills in.

Run by hand:   python selfuse.py        (last 4 weeks, plus the battery estimate)
"""

from __future__ import annotations

import calendar
import csv
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta

import zontijd as z

SOLAR_LOG = os.path.expanduser("~/zontijd-solar.csv")
SALDERING_END = date(2027, 1, 1)

# Share of a year's solar per month for a south-ish roof in the Netherlands (sums to 1).
MONTH_SHARE = [0.030, 0.045, 0.080, 0.115, 0.135, 0.135, 0.135, 0.115, 0.090, 0.060, 0.035, 0.025]


# ---------------------------------------------------------------- solar production log

def log_solar(ts: datetime, lifetime_kwh: float, path: str = SOLAR_LOG) -> None:
    new = not os.path.exists(path)
    with open(path, "a", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        if new:
            w.writerow(["time", "produced_kwh"])
        w.writerow([ts.isoformat(timespec="minutes"), f"{lifetime_kwh:.3f}"])


def read_solar_log(path: str = SOLAR_LOG) -> list[tuple[datetime, float]]:
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as fh:
        return [(datetime.fromisoformat(r["time"]), float(r["produced_kwh"])) for r in csv.DictReader(fh)]


def hourly_solar(rows: list[tuple[datetime, float]]) -> dict[datetime, float]:
    """kWh produced per clock hour. Gaps (phone offline) are spread evenly over the missing hours."""
    out: dict[datetime, float] = {}
    for (t0, p0), (t1, p1) in zip(rows, rows[1:]):
        h0 = t0.replace(minute=0, second=0, microsecond=0)
        h1 = t1.replace(minute=0, second=0, microsecond=0)
        n = max(1, round((h1 - h0).total_seconds() / 3600))
        dp = max(0.0, p1 - p0)
        if dp > 2 * n * 10:      # gateway replaced or counter reset: skip, don't invent 1000s of kWh
            continue
        for k in range(n):
            h = h0 + timedelta(hours=k)
            out[h] = out.get(h, 0.0) + dp / n
    return out


# ---------------------------------------------------------------- estimate without Enphase

_est_cache: dict = {"at": -1e9, "data": {}}


def estimate_solar(days_back: int = 92) -> dict[datetime, float]:
    """Estimated kWh per hour for the last days_back days, from Open-Meteo radiation on your roof angle.

    Needs LAT, LON and KWP (TILT and AZIMUTH optional, as for the daily plan). Cached for 6 hours.
    """
    if not (z.env_str("LAT") and z.env_str("LON") and z.env_str("KWP")):
        return {}
    if time.monotonic() - _est_cache["at"] < 6 * 3600:
        return _est_cache["data"]
    q = urllib.parse.urlencode({
        "latitude": z.env_str("LAT"), "longitude": z.env_str("LON"), "hourly": "global_tilted_irradiance",
        "tilt": z.env_float("TILT", 35), "azimuth": z.env_float("AZIMUTH", 0),
        "past_days": min(92, days_back), "forecast_days": 1, "timezone": "Europe/Amsterdam"})
    data = z.http_json(f"https://api.open-meteo.com/v1/forecast?{q}")
    _est_cache.update(at=time.monotonic(), data=solar_from_open_meteo(data, z.env_float("KWP", 0)))
    return _est_cache["data"]


def solar_from_open_meteo(data: dict, kwp: float, performance: float | None = None) -> dict[datetime, float]:
    """Open-Meteo radiation is the mean of the hour *before* each timestamp."""
    pr = performance if performance is not None else z.env_float("SOLAR_PR", 0.85)
    h = data.get("hourly", {})
    out = {}
    for stamp, gti in zip(h.get("time", []), h.get("global_tilted_irradiance", [])):
        if gti is None:
            continue
        end = datetime.fromisoformat(stamp).replace(tzinfo=z.TZ)
        out[end - timedelta(hours=1)] = max(0.0, gti) / 1000 * kwp * pr
    return out


def load_solar() -> tuple[dict[datetime, float], str | None]:
    """(kWh per hour, source). Enphase hours win; the estimate fills hours the log doesn't cover."""
    real = hourly_solar(read_solar_log())
    try:
        est = estimate_solar()
    except Exception as exc:
        print(f"Solar estimate unavailable: {exc}", file=sys.stderr)
        est = {}
    if not real and not est:
        return {}, None
    merged = {**est, **real}
    return merged, ("Enphase" if real else "estimate")


def year_kwh() -> float | None:
    """Expected solar production per year: from setup_enphase.sh, SOLAR_KWH_YEAR, or KWP x 900."""
    try:
        import enphase
        s = enphase.load_settings()
        if s and s.get("year_kwh"):
            return float(s["year_kwh"])
    except Exception:
        pass
    if z.env_str("SOLAR_KWH_YEAR"):
        return z.env_float("SOLAR_KWH_YEAR", 0)
    if z.env_str("KWP"):
        return z.env_float("KWP", 0) * 900
    return None


# ---------------------------------------------------------------- self-consumption numbers

def after_tariff(today: date) -> z.Tariff:
    """The tariff that applies once net metering is gone (and, if planned, the dynamic contract runs)."""
    return z.tariff_from_env(max(today, SALDERING_END, z.dynamic_from()))


def self_use_stats(usage: dict, solar: dict, prices: dict, tariff: z.Tariff, start: datetime, end: datetime,
                   future: z.Tariff | None = None) -> dict | None:
    """Solar produced, used at home and exported between start and end. None without solar data.

    'value' is what using solar yourself saved under `tariff`; with net metering that is 0, so
    `future` (the 2027 tariff) gives the 'from 2027 this would be worth' numbers.
    """
    hours = [h for h in usage if start <= h <= end and h in solar and h in prices]
    if not hours:
        return None
    produced = exported = self_used = imported = value = future_value = lost = 0.0
    fut = future or tariff
    for h in hours:
        imp, exp = usage[h]
        prod = max(solar[h], exp)            # an estimate below the real export is clearly too low
        used = prod - exp
        produced += prod
        exported += exp
        self_used += used
        imported += imp
        value += used * tariff.self_use_value(prices[h])
        future_value += used * fut.self_use_value(prices[h])
        lost += exp * fut.self_use_value(prices[h])
    if produced < 0.5:
        return None
    home = imported + self_used
    return {"produced": produced, "exported": exported, "self_used": self_used,
            "self_share": self_used / produced, "self_sufficiency": self_used / home if home else 0.0,
            "value": value, "future_value": future_value, "export_lost": lost,
            "days": len({h.date() for h in hours})}


def export_lost(usage: dict, prices: dict, tariff: z.Tariff, start: datetime, end: datetime) -> tuple[float, float]:
    """(kWh exported, what using it at home instead would have saved under `tariff`). P1 data only."""
    kwh = value = 0.0
    for h, (_, exp) in usage.items():
        if start <= h <= end and h in prices and exp > 0:
            kwh += exp
            value += exp * tariff.self_use_value(prices[h])
    return kwh, value


def weekly_lines(usage: dict, solar: dict, source: str | None, prices: dict, tariff: z.Tariff,
                 start: datetime, end: datetime) -> list[str]:
    """Lines for the weekly summary and monthly report."""
    fut = after_tariff(start.date())
    st = self_use_stats(usage, solar, prices, tariff, start, end, fut) if solar else None
    lines = []
    if st:
        est = " (estimate)" if source == "estimate" else ""
        lines.append(f"♻️ Own solar used at home: {st['self_share']:.0%} of {st['produced']:.0f} kWh{est}, "
                     f"{st['self_sufficiency']:.0%} of what the house used")
    exp_kwh, exp_lost = export_lost(usage, prices, fut, start, end)
    if exp_kwh >= 1 and exp_lost >= 0.1:
        if tariff.net_metering:
            lines.append(f"💡 From 1 Jan the {exp_kwh:.0f} kWh you sent back earns much less: using it yourself "
                         f"would save ≈ €{exp_lost:.2f}")
        else:
            lines.append(f"💡 Using the {exp_kwh:.0f} kWh you sent back yourself would have saved ≈ €{exp_lost:.2f}")
    return lines


# ---------------------------------------------------------------- home battery estimate

def battery_settings() -> dict:
    return {
        "sizes": [float(x) for x in z.env_str("BATTERY_SIZES", "5,10").split(",") if x.strip()],   # usable kWh
        "kw": z.env_float("BATTERY_KW", 2.5),            # charge/discharge power
        "eff": z.env_float("BATTERY_EFF", 0.90),         # round trip
        "fixed_eur": z.env_float("BATTERY_FIXED_EUR", 1500),   # installation, inverter
        "eur_per_kwh": z.env_float("BATTERY_EUR_PER_KWH", 500),
        # Typical day-ahead market prices (EUR/kWh, excl. tax) for the modelled months
        "evening_market": z.env_float("EVENING_MARKET", 0.13),
        "night_market": z.env_float("NIGHT_MARKET", 0.08),
        "midday_market": z.env_float("MIDDAY_MARKET", 0.04),
    }


def daily_profile(usage: dict, solar: dict, until: datetime, days: int = 28) -> dict | None:
    """Average day/night home use from the last `days` days of meter data."""
    since = until - timedelta(days=days)
    hrs = [h for h in usage if since <= h <= until]
    n = len({h.date() for h in hrs})
    if n < 3:
        return None
    day = night = 0.0
    for h in hrs:
        imp, exp = usage[h]
        own = max(0.0, solar.get(h, 0.0) - exp)
        if 9 <= h.hour < 17:
            day += imp + own
        else:
            night += imp
    return {"day_use": day / n, "night_use": night / n, "days": n}


def simulate_hours(hours: list[tuple[float, float]], cap: float, kw: float, eff: float) -> tuple[float, float]:
    """Replay hourly (import, export) through a battery. Returns (kWh charged from solar, kWh delivered)."""
    e_in = e_out = eff ** 0.5
    soc = charged = delivered = 0.0
    for imp, exp in hours:
        c = min(exp, kw, (cap - soc) / e_in)
        soc += c * e_in
        charged += c
        d = min(imp, kw, soc * e_out)
        soc -= d / e_out
        delivered += d
    return charged, delivered


def battery_estimate(usage: dict, solar: dict, today: date, settings: dict | None = None) -> dict | None:
    """Yearly saving and payback per battery size, after net metering. None without enough data."""
    bs = settings or battery_settings()
    ykwh = year_kwh()
    prof = daily_profile(usage, solar, datetime.combine(today, datetime.min.time(), z.TZ))
    if not ykwh or not prof:
        return None
    t = after_tariff(today)
    p_eve = t.import_price(bs["evening_market"])
    p_night = t.import_price(bs["night_market"])
    v_exp = t.solar_value(bs["midday_market"])
    eff = bs["eff"]

    # Real hourly data per calendar month (any year), for months with at least 20 logged days.
    by_month: dict[int, dict[date, list]] = {}
    for h in sorted(usage):
        by_month.setdefault(h.month, {}).setdefault(h.date(), []).append(usage[h])
    real_months = {m: d for m, d in by_month.items() if len(d) >= 20}

    out = {"sizes": [], "real_months": sorted(real_months), "days": len({h.date() for h in usage}),
           "p_eve": p_eve, "v_exp": v_exp, "year_kwh": ykwh}
    export_year = 0.0
    for cap in bs["sizes"]:
        saving = shifted = 0.0
        export_year = 0.0
        for m in range(1, 13):
            ndays = calendar.monthrange(2027, m)[1]
            if m in real_months:
                days = real_months[m]
                hours = [u for d in sorted(days) for u in days[d]]
                charged, delivered = simulate_hours(hours, cap, bs["kw"], eff)
                scale = ndays / len(days)
                exp_m = sum(u[1] for u in hours) * scale
                night_left = max(0.0, prof["night_use"] - delivered / len(days))
            else:
                s_day = ykwh * MONTH_SHARE[m - 1] / ndays
                export_d = s_day - 0.8 * min(s_day, prof["day_use"])
                delivered_d = min(export_d * eff, prof["night_use"], cap * eff ** 0.5)
                charged, delivered, scale = delivered_d / eff, delivered_d, ndays
                exp_m = export_d * ndays
                night_left = max(0.0, prof["night_use"] - delivered_d)
            solar_saving = (delivered * p_eve - charged * v_exp) * scale
            # Capacity the sun didn't fill: charge at night, use in the evening, if the price gap pays.
            free = max(0.0, cap - (charged * scale / ndays) * eff ** 0.5)
            x = min(free, night_left / eff, bs["kw"] * 4)
            trade = max(0.0, x * (eff * p_eve - p_night)) * ndays
            saving += solar_saving + trade
            shifted += delivered * scale
            export_year += exp_m
        price = bs["fixed_eur"] + bs["eur_per_kwh"] * cap
        out["sizes"].append({"kwh": cap, "saving": saving, "shifted": shifted, "price": price,
                             "payback": price / saving if saving > 0 else None})
    out["export_year"] = export_year
    out["export_loss"] = export_year * (t.import_price(0.10) - v_exp)   # vs. netting it 1:1 under saldering
    return out


def battery_lines(est: dict | None) -> list[str]:
    if not est:
        return []
    lines = []
    for s in est["sizes"]:
        pb = f"pays back in ~{s['payback']:.0f} years" if s["payback"] else "doesn't pay back"
        lines.append(f"🔋 {s['kwh']:g} kWh usable battery (≈ €{s['price']:,.0f}): saves ≈ €{s['saving']:.0f}/year, {pb}")
    real = len(est["real_months"])
    lines.append(f"Rough estimate: {real} month{'s' if real != 1 else ''} of your own meter data, a typical "
                 "solar year for the rest. Most batteries last 10–15 years.")
    return lines


# ---------------------------------------------------------------- 2027 messages

def headsup_message(usage: dict, solar: dict, today: date) -> str:
    """One-off message in the second half of December 2026."""
    est = battery_estimate(usage, solar, today)
    t = after_tariff(today)
    lines = ["☀️ Net metering (saldering) ends on 1 January.",
             "From then on a kWh you send back earns only the feed-in price (on the dynamic contract the market "
             "price at that moment: often under €0.05 on sunny afternoons, sometimes below zero), "
             f"while one you buy costs about €{t.import_price(0.10):.2f}. Using your own solar is what counts now."]
    if est:
        lines.append(f"📉 You send back about {est['export_year']:,.0f} kWh a year. Without saldering that is "
                     f"≈ €{est['export_loss']:,.0f} a year less on your bill, unless you use more of it yourself.")
    lines += ["What ZonTijd does from 1 Jan:",
              "• the daily plan shows the hours to use your own solar, and what each kWh saves",
              "• live alerts say how much using the surplus now saves",
              "• smart charging also tops up the car from surplus solar",
              "• the weekly summary shows how much of your solar you used yourself"]
    lines += battery_lines(est)
    return "\n".join(lines)


def ended_message() -> str:
    return ("☀️ Net metering ended today. ZonTijd now values sent-back solar at the feed-in price, so the "
            "plan favours running things on your own solar. Tip: run the dishwasher, laundry and car in the "
            "sunny hours rather than at night when the sun is out.")


def headsup_due(today: date, state: dict) -> str | None:
    """'headsup' (15-31 Dec 2026), 'ended' (1-7 Jan 2027) or None, once each."""
    if date(2026, 12, 15) <= today < SALDERING_END and not state.get("nm_headsup"):
        return "headsup"
    if SALDERING_END <= today < SALDERING_END + timedelta(days=7) and not state.get("nm_ended"):
        return "ended"
    return None


# ---------------------------------------------------------------- by hand

def main() -> int:
    import monthly
    today = date.today()
    usage = monthly.hourly_usage(monthly.read_log())
    solar, source = load_solar()
    start = datetime.combine(today - timedelta(days=28), datetime.min.time(), z.TZ)
    end = datetime.combine(today, datetime.min.time(), z.TZ) - timedelta(seconds=1)
    prices = z.fetch_market_prices(start, end)
    print(f"Last 4 weeks (solar data: {source or 'none, run setup_enphase.sh'})")
    for line in weekly_lines(usage, solar, source, prices, z.tariff_from_env(today), start, end):
        print(line)
    est = battery_estimate(usage, solar, today)
    print("\n".join(battery_lines(est)) or "Battery estimate: needs 3 days of meter data and your yearly solar "
          "(setup_enphase.sh, or SOLAR_KWH_YEAR=3900).")
    if "--json" in sys.argv and est:
        print(json.dumps(est, indent=1, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
