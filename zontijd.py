#!/usr/bin/env python3
"""ZonTijd: a daily message telling you when to run the washer, dryer and EV charger.

Uses only the Python standard library. Settings come from environment variables
(set them as GitHub Actions secrets/variables); see README.md.

Data sources (free, no API key):
  - Dutch day-ahead prices: EnergyZero API, with Fraunhofer Energy-Charts as backup
    (same market prices Vandebron's dynamic contract follows)
  - Solar forecast: Forecast.Solar public API
Notifications: ntfy (phone app) and/or Telegram bot.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

try:
    TZ = ZoneInfo("Europe/Amsterdam")
except Exception:  # e.g. Android/Termux without tzdata: use the device's local time zone
    TZ = datetime.now().astimezone().tzinfo
UA = {"User-Agent": "zontijd/1.0"}


# ---------------------------------------------------------------- settings

def env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    return float(raw) if raw else default


def env_str(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


@dataclass
class Appliance:
    name: str
    emoji: str
    hours: int          # how long it runs
    kwh: float          # energy per run
    earliest: int       # earliest start hour (local)
    latest_end: int     # must be finished by this hour (local, 24 = midnight)

    @property
    def kw(self) -> float:
        return self.kwh / self.hours


def appliances_from_env() -> list[Appliance]:
    return [
        Appliance("Washer", "👕", int(env_float("WASHER_HOURS", 2)), env_float("WASHER_KWH", 1.0),
                  int(env_float("HANDS_ON_FROM", 7)), int(env_float("HANDS_ON_UNTIL", 23))),
        Appliance("Dryer", "🌀", int(env_float("DRYER_HOURS", 2)), env_float("DRYER_KWH", 2.5),
                  int(env_float("HANDS_ON_FROM", 7)), int(env_float("HANDS_ON_UNTIL", 23))),
        Appliance("EV charging", "🚗", int(env_float("EV_HOURS", 4)), env_float("EV_KWH", 30.0),
                  int(env_float("EV_FROM", 0)), int(env_float("EV_UNTIL", 24))),
    ] + ([] if env_str("DISHWASHER", "on").lower() == "off" else [
        # runs by itself on the delay timer, so any hour is fine
        Appliance("Dishwasher", "🍽️", int(env_float("DISH_HOURS", 3)), env_float("DISH_KWH", 0.9), 0, 24),
    ])


# ---------------------------------------------------------------- data fetching

def http_json(url: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    headers = {**UA, "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:300].decode("utf-8", "replace")
        raise RuntimeError(f"HTTP {exc.code} from {url.split('?')[0]}: {detail}") from exc


def fetch_energyzero(start: datetime, end: datetime) -> dict[datetime, float]:
    q = urllib.parse.urlencode({
        "fromDate": start.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "toDate": end.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.999Z"),
        "tillDate": end.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.999Z"),
        "interval": 4,      # hourly
        "usageType": 1,     # electricity
        "inclBtw": "false",
    })
    data = http_json(f"https://api.energyzero.nl/v1/energyprices?{q}")
    return to_hourly(data.get("Prices", []))


def fetch_frank(start: datetime, end: datetime) -> dict[datetime, float]:
    """Frank Energie's public GraphQL API (no key). marketPrice is EUR/kWh excl. VAT and tax."""
    day_after = (end + timedelta(seconds=1)).date()
    query = (f'query {{ marketPrices(startDate: "{start.date().isoformat()}", endDate: "{day_after.isoformat()}") '
             "{ electricityPrices { from till marketPrice } } }")
    data = http_json("https://graphql.frankenergie.nl/", {"query": query})
    if data.get("errors"):
        raise RuntimeError(f"Frank Energie API error: {data['errors']}")
    rows = data["data"]["marketPrices"]["electricityPrices"]
    return to_hourly([{"readingDate": r["from"], "price": r["marketPrice"]} for r in rows])


def fetch_energycharts(start: datetime, end: datetime) -> dict[datetime, float]:
    """Fraunhofer ISE Energy-Charts (no key): Dutch day-ahead prices in EUR/MWh."""
    q = urllib.parse.urlencode({"bzn": "NL", "start": int(start.timestamp()), "end": int(end.timestamp())})
    data = http_json(f"https://api.energy-charts.info/price?{q}")
    rows = [{"readingDate": datetime.fromtimestamp(t, timezone.utc).isoformat(), "price": p / 1000}
            for t, p in zip(data.get("unix_seconds", []), data.get("price", [])) if p is not None]
    return to_hourly(rows)


# Frank Energie answered "Graphql validation error" in Dec 2026; kept last in case it comes back.
PRICE_SOURCES = (("EnergyZero", fetch_energyzero), ("Energy-Charts", fetch_energycharts),
                 ("Frank Energie", fetch_frank))


def fetch_dynamic_prices(start: datetime, end: datetime) -> dict[datetime, float]:
    """Hourly market price in EUR/kWh, excl. VAT and energy tax, keyed by local hour start.

    Tries several free sources; they all publish the same Dutch day-ahead (EPEX) prices.
    """
    for name, fn in PRICE_SOURCES:
        try:
            prices = fn(start, end)
        except Exception as exc:
            print(f"Price source {name} failed: {exc}", file=sys.stderr)
            continue
        if prices:
            print(f"Prices from {name}: {len(prices)} hours", file=sys.stderr)
            return prices
        print(f"Price source {name} returned no prices", file=sys.stderr)
    return {}


# ---------------------------------------------------------------- fixed tariff until the dynamic contract starts
#
# Until DYNAMIC_FROM (default 1 Feb 2027) Vandebron charges fixed time-of-use rates, so
# ZonTijd uses those instead of the day-ahead market. The dynamic code above stays in
# place and takes over automatically from that date. Rates are incl. 21% VAT.

DEFAULT_FIXED_RATES = "1-6=0.199783,12-16=0.216481,*=0.270084"   # autumn/winter 1 Oct - 31 Mar


def dynamic_from() -> date:
    return date.fromisoformat(env_str("DYNAMIC_FROM", "2027-02-01"))


def fixed_rate_table() -> tuple[dict[int, float], float]:
    table: dict[int, float] = {}
    default = 0.27
    for part in env_str("FIXED_RATES", DEFAULT_FIXED_RATES).split(","):
        hours, price = part.split("=")
        if hours.strip() == "*":
            default = float(price)
            continue
        a, b = (int(x) for x in hours.split("-"))
        for h in range(a, b):
            table[h] = float(price)
    return table, default


def fixed_prices(start: datetime, end: datetime) -> dict[datetime, float]:
    """Fixed all-in rates, expressed as an equivalent market price so the Tariff maths stays the same."""
    t = tariff_from_env(date.today())
    table, default = fixed_rate_table()
    out: dict[datetime, float] = {}
    h = start.astimezone(TZ).replace(minute=0, second=0, microsecond=0)
    while h <= end:
        all_in = table.get(h.hour, default)
        out[h] = all_in / (1 + t.vat) - t.markup - t.at(h).energy_tax   # the tax import_price adds back for that hour
        h = (h + timedelta(hours=1)).astimezone(TZ)
    return out


def fetch_market_prices(start: datetime, end: datetime) -> dict[datetime, float]:
    """Fixed rates before the dynamic contract starts, day-ahead market prices after."""
    switch = dynamic_from()
    prices = {h: p for h, p in fixed_prices(start, end).items() if h.date() < switch}
    if end.astimezone(TZ).date() >= switch:
        prices.update({h: p for h, p in fetch_dynamic_prices(start, end).items() if h.date() >= switch})
    return dict(sorted(prices.items()))


def to_hourly(rows: list[dict]) -> dict[datetime, float]:
    """Average any sub-hourly (e.g. 15-minute) prices into local clock hours."""
    buckets: dict[datetime, list[float]] = {}
    for row in rows:
        ts = datetime.fromisoformat(row["readingDate"].replace("Z", "+00:00")).astimezone(TZ)
        hour = ts.replace(minute=0, second=0, microsecond=0)
        buckets.setdefault(hour, []).append(float(row["price"]))
    return {h: sum(v) / len(v) for h, v in sorted(buckets.items())}


def fetch_solar_kw(lat: float, lon: float, tilt: float, azimuth: float, kwp: float) -> dict[datetime, float]:
    """Expected average solar output (kW) per local hour, from Forecast.Solar."""
    url = f"https://api.forecast.solar/estimate/watthours/period/{lat}/{lon}/{tilt}/{azimuth}/{kwp}"
    data = http_json(url)
    return solar_from_period(data.get("result", {}))


def solar_from_period(result: dict[str, float]) -> dict[datetime, float]:
    """Forecast.Solar 'watthours/period' gives Wh produced in the period ending at each timestamp."""
    out: dict[datetime, float] = {}
    for stamp, wh in result.items():
        end = datetime.strptime(stamp, "%Y-%m-%d %H:%M:%S").replace(tzinfo=TZ)
        hour = (end - timedelta(seconds=1)).replace(minute=0, second=0, microsecond=0)
        out[hour] = out.get(hour, 0.0) + float(wh) / 1000.0
    return out


# ---------------------------------------------------------------- pricing model

# Energiebelasting per kWh excl. VAT (first band), by year. Add a row each December.
# 2026: belastingdienst.nl, tabel energiebelasting (0.09161). 2027: Ministry of Finance, corrected
# sleuteltabel Belastingplan 2027 (8.80 ct) and Vattenfall's 2027 rates (0.08802). Checked 26 Dec 2026.
ENERGY_TAX = {2026: 0.0916, 2027: 0.0880}
SALDERING_END = date(2027, 1, 1)


def energy_tax_for(day: date) -> float:
    """The rate of that year; a year outside the table gets the nearest one."""
    return ENERGY_TAX[min(max(day.year, min(ENERGY_TAX)), max(ENERGY_TAX))]


@dataclass
class Tariff:
    markup: float          # supplier markup per kWh, excl. VAT
    energy_tax: float      # energiebelasting per kWh, excl. VAT
    vat: float             # 0.21
    net_metering: bool     # salderingsregeling (ends 1 Jan 2027)
    dynamic: bool = True   # dynamic contract (hourly prices) or fixed rates
    feed_in: float | None = None   # FEED_IN: fixed feed-in payment per kWh, if your supplier states one
    feed_in_cost: float = 0.0      # FEED_IN_COST: terugleverkosten per exported kWh (incl. VAT)
    feed_in_fee: float = 0.0       # FEED_IN_FEE: dynamic contract's fee off the hourly sell price, excl. VAT
    tax_by_date: bool = False      # energy tax follows the year of each hour (no ENERGY_TAX setting)
    nm_by_date: bool = False       # net metering follows the date of each hour (NET_METERING=auto)

    def at(self, when: datetime | None) -> Tariff:
        """This tariff with the energy tax and net metering of that hour (Dutch time), for prices
        that cross New Year's Eve. Leave `when` out to price something under one fixed set of rules."""
        if when is None or not (self.tax_by_date or self.nm_by_date):
            return self
        day = when.astimezone(TZ).date()
        tax = energy_tax_for(day) if self.tax_by_date else self.energy_tax
        nm = day < SALDERING_END if self.nm_by_date else self.net_metering
        return self if (tax, nm) == (self.energy_tax, self.net_metering) else replace(self, energy_tax=tax, net_metering=nm)

    def import_price(self, market: float, when: datetime | None = None) -> float:
        return (market + self.markup + self.at(when).energy_tax) * (1 + self.vat)

    def solar_value(self, market: float, when: datetime | None = None) -> float:
        """What a kWh of your own solar earns if you export it instead of using it.

        Until 31 Dec 2026 it is netted 1:1 against what you use (saldering). From 1 Jan 2027:
        - dynamic contract: the hourly market price minus the supplier's fee, plus VAT (Vandebron's
          verkoopvergoeding is €0.01763 excl. / €0.02133 incl. VAT); negative prices cost you,
        - fixed contract: at least 50% of the bare supply rate (excl. taxes), the legal minimum
          for 2027-2029, unless FEED_IN gives your supplier's actual rate,
        minus any terugleverkosten (FEED_IN_COST).
        """
        if self.at(when).net_metering:
            return self.import_price(market, when)
        if self.feed_in is not None:
            base = self.feed_in
        elif self.dynamic:
            base = (market - self.feed_in_fee) * (1 + self.vat)
        else:
            base = 0.5 * (market + self.markup)
        return base - self.feed_in_cost

    def self_use_value(self, market: float, when: datetime | None = None) -> float:
        """What each kWh of solar used at home (instead of exported) saves."""
        return self.import_price(market, when) - self.solar_value(market, when)


def tariff_from_env(today: date) -> Tariff:
    nm_raw = env_str("NET_METERING", "auto").lower()
    net_metering = today < SALDERING_END if nm_raw == "auto" else nm_raw in ("1", "true", "yes")
    feed_in = env_str("FEED_IN")
    return Tariff(
        markup=env_float("SUPPLIER_MARKUP", 0.0124),   # Vandebron dynamic inkoopvergoeding, excl. VAT
        energy_tax=env_float("ENERGY_TAX", energy_tax_for(today)),
        vat=env_float("VAT", 0.21),
        net_metering=net_metering,
        dynamic=today >= dynamic_from(),
        feed_in=float(feed_in) if feed_in else None,
        feed_in_cost=env_float("FEED_IN_COST", 0.0),
        feed_in_fee=env_float("FEED_IN_FEE", 0.01763),   # Vandebron dynamic verkoopvergoeding, excl. VAT
        tax_by_date=not env_str("ENERGY_TAX"),
        nm_by_date=nm_raw == "auto",
    )


def hour_cost(kw: float, market: float, solar_kw: float, t: Tariff, when: datetime | None = None) -> float:
    from_solar = min(kw, solar_kw)
    from_grid = kw - from_solar
    return from_grid * t.import_price(market, when) + from_solar * t.solar_value(market, when)


@dataclass
class Slot:
    start: datetime
    hours: int
    cost: float
    solar_share: float
    worst_cost: float
    avg_cost: float = 0.0   # average over all allowed start times: "what a random time costs"


def all_slots(app: Appliance, prices: dict[datetime, float], solar: dict[datetime, float],
              t: Tariff, not_before: datetime | None = None) -> list[Slot]:
    hours = sorted(prices)
    options: list[Slot] = []
    for i in range(len(hours) - app.hours + 1):
        window = hours[i:i + app.hours]
        if any(window[k + 1] - window[k] != timedelta(hours=1) for k in range(len(window) - 1)):
            continue
        start = window[0]
        end_hour = start.hour + app.hours
        if start.hour < app.earliest or end_hour > app.latest_end:
            continue
        if not_before and start < not_before:
            continue
        cost = sum(hour_cost(app.kw, prices[h], solar.get(h, 0.0), t, h) for h in window)
        sol = sum(min(app.kw, solar.get(h, 0.0)) for h in window)
        options.append(Slot(start, app.hours, cost, sol / app.kwh if app.kwh else 0, 0))
    worst = max((o.cost for o in options), default=0)
    avg = sum(o.cost for o in options) / len(options) if options else 0
    for o in options:
        o.worst_cost = worst
        o.avg_cost = avg
    return options


def best_slot(app: Appliance, prices: dict[datetime, float], solar: dict[datetime, float],
              t: Tariff, not_before: datetime | None = None) -> Slot | None:
    options = all_slots(app, prices, solar, t, not_before)
    return min(options, key=lambda s: s.cost) if options else None


def best_pair(first: Appliance, second: Appliance, prices: dict[datetime, float],
              solar: dict[datetime, float], t: Tariff) -> tuple[Slot, Slot] | None:
    """Best washer + dryer combination, with the dryer starting after the washer finishes."""
    a_opts = all_slots(first, prices, solar, t)
    b_opts = all_slots(second, prices, solar, t)
    pairs = [(a, b) for a in a_opts for b in b_opts if b.start >= a.start + timedelta(hours=a.hours)]
    return min(pairs, key=lambda ab: ab[0].cost + ab[1].cost) if pairs else None


def choose_slots(apps: list[Appliance], prices: dict[datetime, float], solar: dict[datetime, float],
                 t: Tariff) -> dict[str, Slot]:
    chosen: dict[str, Slot] = {}
    by_name = {a.name: a for a in apps}
    if "Washer" in by_name and "Dryer" in by_name:
        pair = best_pair(by_name["Washer"], by_name["Dryer"], prices, solar, t)
        if pair:
            chosen["Washer"], chosen["Dryer"] = pair
    for app in apps:
        if app.name not in chosen:
            slot = best_slot(app, prices, solar, t)
            if slot:
                chosen[app.name] = slot
    return chosen


def plan_payload(day: date, chosen: dict[str, Slot]) -> dict:
    """Machine-readable plan for the phone, so it can check later whether you followed it."""
    return {"day": day.isoformat(), "apps": {
        name: {"start": s.start.strftime("%H:%M"), "hours": s.hours,
               "cost": round(s.cost, 4), "avg": round(s.avg_cost, 4)}
        for name, s in chosen.items()}}


def expensive_hours(prices: dict[datetime, float], n: int = 3) -> list[datetime]:
    return sorted(sorted(prices, key=prices.get, reverse=True)[:n])


# ---------------------------------------------------------------- message

def fmt_range(start: datetime, hours: int) -> str:
    end = start + timedelta(hours=hours)
    return f"{start:%H:%M}–{end:%H:%M}"


# ---------------------------------------------------------------- weather

WEATHER = [  # WMO weather codes used by Open-Meteo
    ((0,), "☀️", "sunny"), ((1,), "🌤️", "mostly sunny"), ((2,), "⛅", "partly cloudy"),
    ((3,), "☁️", "cloudy"), ((45, 48), "🌫️", "foggy"), ((51, 53, 55, 56, 57), "🌦️", "drizzle"),
    ((61, 63, 65, 66, 67, 80, 81, 82), "🌧️", "rain"), ((71, 73, 75, 77, 85, 86), "🌨️", "snow"),
    ((95, 96, 99), "⛈️", "thunderstorms"),
]


def fetch_weather(lat: float, lon: float, day: date) -> dict | None:
    """Tomorrow's weather from Open-Meteo (free, no key)."""
    q = urllib.parse.urlencode({
        "latitude": lat, "longitude": lon, "timezone": "Europe/Amsterdam", "forecast_days": 3,
        "daily": "weather_code,temperature_2m_max,precipitation_sum,sunshine_duration",
    })
    d = http_json(f"https://api.open-meteo.com/v1/forecast?{q}")["daily"]
    if day.isoformat() not in d["time"]:
        return None
    i = d["time"].index(day.isoformat())
    return {"code": int(d["weather_code"][i]), "temp": d["temperature_2m_max"][i],
            "rain": d["precipitation_sum"][i], "sun_h": (d["sunshine_duration"][i] or 0) / 3600}


def weather_lines(w: dict | None, solar_kwh: float | None, ev_kwh: float, net_metering: bool) -> list[str]:
    out = []
    if w:
        emoji, text = next(((e, t) for codes, e, t in WEATHER if w["code"] in codes), ("🌡️", "mixed"))
        line = f"{emoji} Tomorrow: {text}, {w['temp']:.0f}°C, {w['sun_h']:.1f} h sun"
        if w["rain"] >= 0.5:
            line += f", {w['rain']:.0f} mm rain"
        out.append(line)
    if solar_kwh is not None:
        out.append(f"🔆 Expected solar: about {solar_kwh:.0f} kWh")
        # With net metering (until 31 Dec 2026) exported solar earns the full rate back,
        # so the cheap night rate still beats charging on solar; the tip only applies after.
        if not net_metering and solar_kwh >= max(6.0, ev_kwh * 0.3):
            out.append("🚗☀️ Sunny enough to charge the car on your own solar at midday if it's home")
        elif solar_kwh < 2:
            out.append("🚗🌙 Little sun, so charge the car at night")
    return out


def build_message(day: date, apps: list[Appliance], prices: dict[datetime, float],
                  solar: dict[datetime, float], t: Tariff, weather: dict | None = None,
                  market: dict[datetime, float] | None = None) -> str:
    """market: real day-ahead prices while still on fixed rates, for the negative-price preview."""
    lines = [f"⚡ ZonTijd for {day:%A %d %b}"]
    if not prices:
        return lines[0] + "\nPrices for tomorrow aren't published yet. I'll try again later."
    day_solar = sum(kw for h, kw in solar.items() if h.date() == day) if solar else None
    ev_kwh = next((a.kwh for a in apps if a.name == "EV charging"), 30.0)
    lines += weather_lines(weather, day_solar, ev_kwh, t.net_metering)

    chosen = choose_slots(apps, prices, solar, t)
    for app in apps:
        slot = chosen.get(app.name)
        if not slot:
            continue
        extra = []
        if slot.solar_share >= 0.25:
            extra.append(f"{slot.solar_share:.0%} solar")
        saving = slot.worst_cost - slot.cost
        if saving >= 0.05:
            extra.append(f"saves ~€{saving:.2f} vs worst time")
        tail = f" ({', '.join(extra)})" if extra else ""
        lines.append(f"{app.emoji} {app.name}: {fmt_range(slot.start, slot.hours)}{tail}")

    if day < dynamic_from():
        lines.append(f"(Fixed day/night rates until {dynamic_from():%d %b}, dynamic prices after that)")
    peaks = expensive_hours(prices)
    if day >= dynamic_from():   # with fixed rates every peak hour costs the same, so this line adds nothing
        lines.append("🚫 Avoid: " + ", ".join(f"{h:%H}:00" for h in peaks))

    cheapest = min(prices, key=prices.get)
    lines.append(f"Cheapest hour {cheapest:%H}:00 at €{t.import_price(prices[cheapest], cheapest):.2f}/kWh, "
                 f"priciest €{t.import_price(prices[peaks[0]], peaks[0]) if peaks else 0:.2f}/kWh "
                 f"(all-in estimate)")
    import freepower
    lines += freepower.plan_lines(prices, t, day)
    if market and day < dynamic_from():
        preview = freepower.preview_line(market, replace(t, dynamic=True), day, dynamic_from())
        if preview:
            lines.append(preview)
    tip = solar_window_line(day, prices, solar, t)
    if tip:
        lines.append(tip)
    return "\n".join(lines)


def solar_window(day: date, solar: dict[datetime, float], min_kw: float) -> list[datetime]:
    """The longest run of hours on `day` with at least min_kw of expected solar."""
    best: list[datetime] = []
    run: list[datetime] = []
    for h in sorted(x for x in solar if x.date() == day):
        if solar[h] >= min_kw:
            run.append(h)
            if len(run) > len(best):
                best = list(run)
        else:
            run = []
    return best


def solar_window_line(day: date, prices: dict[datetime, float], solar: dict[datetime, float], t: Tariff) -> str | None:
    """From 2027 (no more saldering): when to use your own solar, and what each kWh used then saves."""
    if t.net_metering or not solar:
        return None
    hours = [h for h in solar_window(day, solar, env_float("SELF_USE_KW", 1.0)) if h in prices]
    if len(hours) < 2:
        return None
    value = sum(t.self_use_value(prices[h], h) for h in hours) / len(hours)
    return (f"☀️ Own solar {hours[0]:%H}:00–{hours[-1] + timedelta(hours=1):%H}:00: every kWh you use then "
            f"instead of sending it back saves ~€{value:.2f} (dishwasher, laundry, car, heating water)")


# ---------------------------------------------------------------- notify

def send_ntfy(topic: str, text: str, server: str = "https://ntfy.sh", title: str = "ZonTijd",
              tags: str = "zap", actions: str = "") -> None:
    headers = {**UA, "Title": title, "Tags": tags}
    if actions:
        headers["Actions"] = actions
    req = urllib.request.Request(
        f"{server.rstrip('/')}/{urllib.parse.quote(topic)}",
        data=text.encode("utf-8"), headers=headers, method="POST",
    )
    urllib.request.urlopen(req, timeout=30).read()


def send_telegram(token: str, chat_id: str, text: str) -> None:
    body = urllib.parse.urlencode({"chat_id": chat_id, "text": text}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=body, headers=UA)
    urllib.request.urlopen(req, timeout=30).read()


def notify(text: str, title: str = "ZonTijd", tags: str = "zap") -> bool:
    """Send to every configured channel (ntfy and/or email, see mail.py; Telegram). False if none is set."""
    import mail   # ntfy, email or both, as the household chose (ALERTS / EMAIL)
    sent = mail.deliver(title, text, lambda: send_ntfy(env_str("NTFY_TOPIC"), text, env_str("NTFY_SERVER", "https://ntfy.sh"),
                                                       title, tags), env_str)
    if env_str("TELEGRAM_BOT_TOKEN") and env_str("TELEGRAM_CHAT_ID"):
        send_telegram(env_str("TELEGRAM_BOT_TOKEN"), env_str("TELEGRAM_CHAT_ID"), f"{title}\n{text}")
        sent = True
    return sent


# A second, hidden ntfy topic that nobody subscribes to. ZonTijd uses it as a tiny shared
# notice board between GitHub Actions and the phone: the daily plan, phone heartbeats and
# your feedback answers. ntfy keeps messages for 12 hours, which is all we need.

def sys_topic() -> str:
    return env_str("SYS_TOPIC") or (env_str("NTFY_TOPIC") + "-sys" if env_str("NTFY_TOPIC") else "")


def poll_ntfy(topic: str, server: str = "https://ntfy.sh", since: str = "12h") -> list[dict]:
    """Messages still cached on a topic: [{"time": unix seconds, "message": text}], oldest first."""
    url = f"{server.rstrip('/')}/{urllib.parse.quote(topic)}/json?poll=1&since={since}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as resp:
        rows = [json.loads(line) for line in resp.read().decode("utf-8").splitlines() if line.strip()]
    return sorted(({"time": r["time"], "message": r.get("message", "")} for r in rows
                   if r.get("event") == "message"), key=lambda r: r["time"])


def post_sys(text: str) -> None:
    topic = sys_topic()
    if topic:
        send_ntfy(topic, text, env_str("NTFY_SERVER", "https://ntfy.sh"), "zontijd-sys", "gear")


# ---------------------------------------------------------------- dynamic-price checks

def check_dynamic_prices(prices: dict[datetime, float], day: date) -> list[str]:
    """Problems with a day of dynamic prices, or [] if they look usable."""
    hours = [h for h in prices if h.date() == day]
    problems = []
    if len(hours) < 23:   # 23 or 25 on clock-change days
        problems.append(f"only {len(hours)} hourly prices for {day:%d %b}")
    odd = [h for h in hours if not -1.0 <= prices[h] <= 3.0]
    if odd:
        problems.append(f"{len(odd)} prices outside -1..3 EUR/kWh, e.g. {prices[odd[0]]:.3f} at {odd[0]:%H}:00")
    return problems


def gather(day: date) -> tuple[dict[datetime, float], dict[datetime, float], dict | None]:
    start = datetime.combine(day, datetime.min.time(), TZ)
    end = start + timedelta(days=1) - timedelta(seconds=1)
    prices = {h: p for h, p in fetch_market_prices(start, end).items() if h.date() == day}

    solar: dict[datetime, float] = {}
    if env_str("LAT") and env_str("LON") and env_str("KWP"):
        try:
            solar = fetch_solar_kw(env_float("LAT", 0), env_float("LON", 0), env_float("TILT", 35),
                                   env_float("AZIMUTH", 0), env_float("KWP", 0))
        except Exception as exc:  # solar is a nice-to-have; prices still work without it
            print(f"Solar forecast unavailable: {exc}", file=sys.stderr)

    weather = None
    if env_str("LAT") and env_str("LON"):
        try:
            weather = fetch_weather(env_float("LAT", 0), env_float("LON", 0), day)
        except Exception as exc:
            print(f"Weather unavailable: {exc}", file=sys.stderr)
    return prices, solar, weather


def source_report(day: date) -> list[str]:
    """One line per price source for `day`, so a failing source shows up in the log early."""
    start = datetime.combine(day, datetime.min.time(), TZ)
    end = start + timedelta(days=1) - timedelta(seconds=1)
    out = []
    for name, fn in PRICE_SOURCES:
        try:
            p = {h: v for h, v in fn(start, end).items() if h.date() == day}
            sample = ", ".join(f"{h:%H}:00 {p[h]:.3f}" for h in sorted(p)[::8])
            out.append(f"{name}: {len(p)} hours ({sample})" if p else f"{name}: no prices")
        except Exception as exc:
            out.append(f"{name}: failed ({str(exc)[:120]})")
    return out


def run_dynamic_check(now: datetime, test_message: bool) -> int:
    """Rehearse the switch to dynamic prices without touching the real daily plan.

    --check-dynamic  quiet weekly check: only pings you if dynamic prices would fail
                     (and once in the last two weeks before the switch, to say all is well).
    --test-dynamic   sends you tomorrow's plan as it would look on dynamic prices.
    """
    day = now.date() + timedelta(days=1)
    switch = dynamic_from()
    if not test_message and day > switch:
        print("Already on dynamic prices; the daily run itself is the check now.")
        return 0
    for line in source_report(now.date()):            # today's prices are always published
        print("Source check (today) " + line, file=sys.stderr)
    if now.hour < 14 and test_message:
        day = now.date()     # tomorrow's prices come out around 13:00, so rehearse with today's
    os.environ["DYNAMIC_FROM"] = day.isoformat()     # pretend the switch is on `day`
    msg = ""
    try:
        prices, solar, weather = gather(day)
        problems = check_dynamic_prices(prices, day) if prices else [
            f"no price source had prices for {day:%d %b}"
            + (" (they're published around 13:00)" if day > now.date() and now.hour < 14 else "")]
        if not problems:
            msg = build_message(day, appliances_from_env(), prices, solar, tariff_from_env(max(day, switch)), weather)
    except Exception as exc:
        problems = [f"crashed: {exc}"]
    finally:
        os.environ["DYNAMIC_FROM"] = switch.isoformat()

    if problems:
        text = (f"⚠️ Dynamic-price check failed: {'; '.join(problems)}.\n"
                f"Your fixed-rate plan is not affected, but the switch on {switch:%d %b %Y} would not work "
                f"like this. The 'ZonTijd daily' run log on GitHub has the details.")
        print(text, file=sys.stderr)
        notify(text, "ZonTijd: check failed", "warning")
        return 1

    print(msg)
    if test_message:
        when = "tomorrow" if day > now.date() else "today"
        notify(f"🧪 Test of the {switch:%d %b} switch: {when} on dynamic prices. "
               f"Your real plan is unchanged.\n\n{msg}", "ZonTijd test", "test_tube")
    elif 0 < (switch - now.date()).days <= 14:
        notify(f"✅ Checked: dynamic prices work. ZonTijd switches by itself on {switch:%d %b}.",
               "ZonTijd", "white_check_mark")
    return 0


# ---------------------------------------------------------------- main

def plan_sent_in(msgs: list[dict], day: date) -> bool:
    """True if the hidden topic holds a plan for `day` (posted by GitHub or by the phone)."""
    for m in msgs:
        if m["message"].startswith("plan "):
            try:
                if json.loads(m["message"][5:]).get("day") == day.isoformat():
                    return True
            except ValueError:
                continue
    return False


def plan_already_sent(day: date) -> bool:
    """GitHub sometimes skips or delays a scheduled run, so the plan has several chances a day
    (extra GitHub schedules, and the phone as a last resort). This keeps it to one message."""
    topic = sys_topic()
    if not topic:
        return False
    try:
        return plan_sent_in(poll_ntfy(topic, env_str("NTFY_SERVER", "https://ntfy.sh"), "12h"), day)
    except Exception as exc:     # can't tell: better a rare double message than none
        print(f"Couldn't check for an earlier plan: {exc}", file=sys.stderr)
        return False


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    now = datetime.now(TZ)
    if "--check-dynamic" in argv or "--test-dynamic" in argv:
        return run_dynamic_check(now, test_message="--test-dynamic" in argv)

    day = now.date() + timedelta(days=1)
    if "--once" in argv and plan_already_sent(day):
        print(f"The plan for {day} was already sent today. Nothing to do.")
        return 0
    prices, solar, weather = gather(day)
    if not prices:
        print("No prices for tomorrow yet (or all price sources failed). Not sending a message.", file=sys.stderr)
        return 1
    if day >= dynamic_from():
        problems = check_dynamic_prices(prices, day)
        if problems:
            print("Warning: " + "; ".join(problems), file=sys.stderr)

    apps = appliances_from_env()
    t = tariff_from_env(day)   # the plan is for tomorrow: 1 Jan / 1 Feb rules apply from that day
    market = None
    if day < dynamic_from():
        try:
            start = datetime.combine(day, datetime.min.time(), TZ)
            market = fetch_dynamic_prices(start, start + timedelta(days=1) - timedelta(seconds=1))
        except Exception as exc:   # only a preview line; never block the plan for it
            print(f"Market prices for the preview unavailable: {exc}", file=sys.stderr)
    msg = build_message(day, apps, prices, solar, t, weather, market)
    print(msg)
    if not notify(msg):
        print("No notification channel set (NTFY_TOPIC or TELEGRAM_*); printed only.", file=sys.stderr)
    try:
        post_sys("plan " + json.dumps(plan_payload(day, choose_slots(apps, prices, solar, t))))
    except Exception as exc:   # the phone's feedback check is optional; never fail the daily message for it
        print(f"Could not post the plan for the phone: {exc}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
