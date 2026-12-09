#!/usr/bin/env python3
"""ZonTijd switch check: would another energy supplier or contract be cheaper for *your* home?

Takes your real hourly P1 data (what went in and out of the house, so your own timings: when
the car charges, when the laundry runs, when the sun shines) and prices every hour of it with
the published offers of the main Dutch suppliers: fixed, variable and dynamic. Under 2027 rules
(no net metering), so what each supplier pays or charges for the solar you send back counts.

  - Months with 20+ days of meter data are replayed hour by hour. On dynamic offers those hours
    use the real day-ahead prices of that hour.
  - Months the phone hasn't logged yet use your average day (scaled for the season) and a
    typical solar year, like the battery check. It gets more accurate as the year fills in.
  - Gas: from the P1 gas log or YEAR_GAS_M3 (same as the "is it worth it?" check).
  - YEAR_IMPORT_KWH / YEAR_EXPORT_KWH (from your annual bill) scale the year if set.

Left out, because they are the same at every supplier: grid costs (netbeheer) and the energy
tax refund (vermindering energiebelasting).

The offers are in OFFERS below, with the date they were checked. Update them every few months
(sources: energievergelijk.nl stroom/gas price tables and terugleverkosten 2027 table,
duurzaamthuislab.nl dynamic contracts table, gaslicht.com offer pages).

Run by hand:   python overstap.py           print the check
               python overstap.py --send    and send it to your phone
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from datetime import date, datetime, timedelta

import zontijd as z

CHECKED = "9 Dec 2026"

# 2027 levies, incl. VAT: energy tax per kWh and per m³ (as in the suppliers' 2027 offers).
ENERGY_TAX_KWH = 0.1065
# Dynamic gas: what a m³ costs on a dynamic contract before the supplier's markup, incl. tax
# and VAT (Vandebron dynamic €1.6142 all-in minus its €0.0921 markup, 9 Dec 2026). Gas is
# expensive this winter; set GAS_DYN_BASE to try another level.
GAS_DYN_BASE = 1.522
# Day-ahead average (excl. VAT) assumed for months without real prices. Fixed offers in Dec 2026
# price in about €0.13-0.14; past years averaged about €0.09-0.10. Set MARKET_AVG to try another.
MARKET_AVG = 0.12
FEE_GUESS = 7.0        # fixed fee per product per month where the supplier doesn't publish it
SMALL = 75             # less than this a year: not worth the hassle of switching


@dataclass
class Offer:
    key: str
    supplier: str
    kind: str              # "fixed1", "fixed3", "variable" or "dynamic"
    kwh: float             # fixed/variable: all-in price per kWh (incl. tax, VAT);
                           # dynamic: supplier markup per kWh incl. VAT, on top of market + tax
    feed: float            # fixed/variable: net you get per kWh sent back in 2027 (payment minus
                           # terugleverkosten); dynamic: added per kWh to the market price incl.
                           # VAT (negative = a fee)
    gas: float | None      # fixed/variable: all-in per m³; dynamic: markup per m³ incl. VAT
    fee_e: float | None    # fixed delivery fee electricity per month, incl. VAT (None = FEE_GUESS)
    fee_g: float | None    # same for gas
    feed_pct: float = 0.0  # dynamic: bonus on the market price of solar sent back (0.10 = +10%)
    bonus: float = 0.0     # one-off welcome discount in the first year (changes often)
    note: str = ""


# Published offers, checked 9 Dec 2026. Fixed/variable prices are single-rate (enkeltarief).
# Fixed 1-year: energievergelijk.nl (8 Dec); feed-in 2027 net = TLV - TLK, same table (7 Dec);
# variable contracts assumed to have the same feed-in terms as that supplier's fixed one.
# Dynamic: duurzaamthuislab.nl (checked 9/23 Nov), gaslicht.com (Vandebron, 9 Dec), overstappen.nl.
OFFERS = [
    # fixed, 1 year
    Offer("vattenfall_f1", "Vattenfall", "fixed1", 0.314, 0.0406, 1.731, None, None),
    Offer("eneco_f1", "Eneco", "fixed1", 0.330, 0.0434, 1.765, 7.00, 7.00, bonus=425),
    Offer("essent_f1", "Essent", "fixed1", 0.313, 0.0378, 1.741, None, None),
    Offer("greenchoice_f1", "Greenchoice", "fixed1", 0.308, 0.0025, 1.746, None, None),
    Offer("energiedirect_f1", "Energiedirect", "fixed1", 0.305, 0.0100, 1.720, None, None),
    Offer("engie_f1", "Engie", "fixed1", 0.306, 0.0094, 1.725, None, None),
    Offer("vandebron_f1", "Vandebron", "fixed1", 0.303, 0.0025, 1.676, 7.01, 7.01),
    Offer("budget_f1", "Budget Thuis", "fixed1", 0.329, 0.0250, 1.695, None, None),
    Offer("oxxio_f1", "Oxxio", "fixed1", 0.317, 0.0, 1.731, None, None, note="feed-in not published"),
    Offer("delta_f1", "Delta Energie", "fixed1", 0.324, 0.0350, 1.813, None, None),
    Offer("gewoon_f1", "Gewoon Energie", "fixed1", 0.322, 0.0168, 1.632, None, None),
    Offer("coolblue_f1", "Coolblue Energie", "fixed1", 0.342, 0.0050, 1.787, None, None),
    # fixed, 3 years
    Offer("innova_f3", "Innova Energie", "fixed3", 0.278, 0.0168, 1.5832, None, None, bonus=192),
    # variable
    Offer("vattenfall_v", "Vattenfall", "variable", 0.328, 0.0406, 1.714, None, None),
    Offer("vandebron_v", "Vandebron", "variable", 0.357, 0.0025, 1.825, 7.01, 7.01),
    Offer("energiedirect_v", "Energiedirect", "variable", 0.380, 0.0100, 1.834, None, None),
    Offer("essent_v", "Essent", "variable", 0.387, 0.0378, 1.852, None, None),
    # dynamic
    Offer("vandebron_d", "Vandebron", "dynamic", 0.0150, -0.02133, 0.0921, 7.01, 7.01, bonus=360),
    Offer("anwb_d", "ANWB Energie", "dynamic", 0.0180, 0.0, 0.0768, 8.50, 9.75),
    Offer("easyenergy_d", "easyEnergy", "dynamic", 0.02178, 0.0, 0.079, 3.50, 3.50,
          note="€7 a month per connection"),
    Offer("energiek_d", "Energiek", "dynamic", 0.0180, -0.0180, 0.060, 5.99, 5.99),
    Offer("frank_d", "Frank Energie", "dynamic", 0.0182, 0.0, None, 7.25, 7.25, feed_pct=0.15),
    Offer("tibber_d", "Tibber", "dynamic", 0.0180, 0.0, None, 6.99, 5.99),
    Offer("zonneplan_d", "Zonneplan", "dynamic", 0.0200, 0.0200, 0.080, 6.25, 6.25, feed_pct=0.10),
    Offer("budget_d", "Budget Thuis", "dynamic", 0.0170, 0.0, 0.064, 5.99, 5.99, feed_pct=0.30, bonus=335),
]
GAS_MARKUP_GUESS = 0.08     # dynamic gas markup where the supplier doesn't publish it

KIND = {"fixed1": "fixed 1 yr", "fixed3": "fixed 3 yr", "variable": "variable", "dynamic": "dynamic"}


# ---------------------------------------------------------------- prices per offer

def buy(o: Offer, market: float, vat: float = 0.21) -> float:
    """What a kWh from the grid costs, incl. tax and VAT. market = day-ahead price excl. VAT."""
    if o.kind != "dynamic":
        return o.kwh
    return market * (1 + vat) + ENERGY_TAX_KWH + o.kwh


def sell(o: Offer, market: float, vat: float = 0.21) -> float:
    """What a kWh sent back earns in 2027 (no net metering)."""
    if o.kind != "dynamic":
        return o.feed
    m = market * (1 + vat)
    return m * (1 + o.feed_pct if m > 0 else 1) + o.feed


def gas_price(o: Offer, gas_base: float | None = None) -> float:
    if o.kind != "dynamic":
        return o.gas
    base = gas_base if gas_base is not None else z.env_float("GAS_DYN_BASE", GAS_DYN_BASE)
    return base + (o.gas if o.gas is not None else GAS_MARKUP_GUESS)


def year_cost(o: Offer, hours: list[tuple], gas_m3: float = 0.0, gas_base: float | None = None) -> dict:
    """Yearly cost of offer o. hours: (import kWh, export kWh, market €/kWh excl. VAT, weight),
    where weight scales a sample hour up to the year. Fixed fees for gas only if you use gas."""
    elec = sum(w * (i * buy(o, m) - e * sell(o, m)) for i, e, m, w in hours)
    fe = o.fee_e if o.fee_e is not None else FEE_GUESS
    fg = (o.fee_g if o.fee_g is not None else FEE_GUESS) if gas_m3 > 0 else 0.0
    gas = gas_m3 * gas_price(o, gas_base) if gas_m3 > 0 else 0.0
    fees = 12 * (fe + fg)
    return {"offer": o, "elec": elec, "gas": gas, "fees": fees, "total": elec + gas + fees,
            "first_year": elec + gas + fees - o.bonus,
            "guessed": o.fee_e is None or (gas_m3 > 0 and (o.fee_g is None or
                                                          (o.kind == "dynamic" and o.gas is None)))}


def compare(hours: list[tuple], gas_m3: float, current: str, offers: list[Offer] | None = None) -> dict:
    rows = sorted((year_cost(o, hours, gas_m3) for o in (offers or OFFERS)), key=lambda r: r["total"])
    cur = next((r for r in rows if r["offer"].key == current), None)
    return {"rows": rows, "current": cur}


# ---------------------------------------------------------------- your year, from the phone's logs

USE_MONTH = [1.20, 1.12, 1.04, 0.96, 0.90, 0.86, 0.86, 0.88, 0.94, 1.02, 1.10, 1.18]


def my_year(usage: dict, solar: dict, year_kwh: float | None, real_prices: dict) -> dict | None:
    """Sample hours for a whole year: real months as logged, typical ones for the rest.

    Returns {"hours": [(imp, exp, market, weight)], "real_days": n, "import": kWh, "export": kWh}.
    """
    import battery
    profile = battery.use_profile(usage, solar)
    if not profile:
        return None
    last_month = max(usage).month
    by_month: dict[int, dict] = {}
    for h, u in usage.items():
        by_month.setdefault(h.month, {})[h] = u
    real = {m: u for m, u in by_month.items() if len({h.date() for h in u}) >= 20}
    hours: list[tuple] = []
    for m in range(1, 13):
        ndays = (date(2027 + (m == 12), m % 12 + 1, 1) - date(2027, m, 1)).days
        if m in real:
            u = real[m]
            first = min(u).replace(hour=0)
            typ = battery.typical_prices(first, (max(u) - first).days + 1)
            prices = {h: real_prices.get(h, typ.get(h.replace(minute=0), 0.10)) for h in u}
        else:
            season = USE_MONTH[m - 1] / USE_MONTH[last_month - 1]
            u = battery.typical_month(m, [p * season for p in profile], year_kwh or 0.0)
            typ = battery.typical_prices(datetime(2027, m, 1, tzinfo=z.TZ), 4)
            k = z.env_float("MARKET_AVG", MARKET_AVG) / (sum(typ.values()) / len(typ))
            prices = {h: p * k for h, p in typ.items()}
        w = ndays / len({h.date() for h in u})
        hours += [(i, e, prices.get(h, 0.10), w) for h, (i, e) in u.items()]
    imp = sum(i * w for i, _, _, w in hours)
    exp = sum(e * w for _, e, _, w in hours)
    # The annual bill knows better than a few weeks of data: scale to it if given.
    want_i, want_e = z.env_float("YEAR_IMPORT_KWH", 0), z.env_float("YEAR_EXPORT_KWH", 0)
    fi = want_i / imp if want_i > 0 and imp > 0 else 1.0
    fe = want_e / exp if want_e > 0 and exp > 0 else 1.0
    hours = [(i * fi, e * fe, m, w) for i, e, m, w in hours]
    return {"hours": hours, "real_days": sum(len({h.date() for h in u}) for u in real.values()),
            "logged_days": len({h.date() for h in usage}), "import": imp * fi, "export": exp * fe}


def eur(x: float) -> str:
    return f"€{x:,.0f}"


def label(o: Offer) -> str:
    return f"{o.supplier} {KIND[o.kind]}"


def build_report(year: dict | None, gas: tuple | None, c: dict | None, today: date) -> str:
    lines = ["🔁 Switch check: is another supplier cheaper for you?"]
    if not year or not c:
        lines.append("Not enough meter data yet (needs 3+ days of the phone's P1 log). Try again in a few days.")
        return "\n".join(lines)
    gas_txt = f", {gas[0]:,.0f} m³ gas" if gas else ", no gas use known (set YEAR_GAS_M3)"
    lines.append(f"Your year: {year['import']:,.0f} kWh bought, {year['export']:,.0f} kWh sent back{gas_txt}. "
                 f"From {year['logged_days']} days of your meter (your own timings), the rest a typical year. "
                 "2027 rules: no net metering.")
    cur = c["current"]
    rows = c["rows"]
    if cur:
        lines.append(f"Your contract ({label(cur['offer'])}): ~{eur(cur['total'])} a year")
    lines.append("Cheapest for you (a year, incl. fixed fees):")
    for r in rows[:5]:
        o = r["offer"]
        diff = f" ({'−' if r['total'] < cur['total'] else '+'}{eur(abs(cur['total'] - r['total']))})" if cur and r is not cur else ""
        mine = " ← yours" if r is cur else ""
        bonus = f", +{eur(o.bonus)} welcome bonus" if o.bonus else ""
        lines.append(f"{rows.index(r) + 1}. {label(o)}: {eur(r['total'])}{diff}{bonus}{mine}")
    fixed = next((r for r in rows if r["offer"].kind.startswith("fixed")), None)
    if fixed and fixed not in rows[:5]:
        lines.append(f"Cheapest fixed price (certainty): {label(fixed['offer'])} {eur(fixed['total'])}")
    if cur:
        if cur not in rows[:5]:
            lines.append(f"Yours is number {rows.index(cur) + 1} of {len(rows)}.")
        best = rows[0]
        gain = cur["total"] - best["total"]
        if best is cur:
            lines.append("👉 Stay: your contract is the cheapest of all these offers for you.")
        elif gain < SMALL:
            lines.append(f"👉 Stay: you're within {eur(SMALL)} a year of the cheapest offer, not worth switching for.")
        else:
            lines.append(f"👉 {label(best['offer'])} would save about {eur(gain)} a year.")
            if today < date(2027, 2, 1):
                lines.append("Your fixed Vandebron rates run until 31 Jan 2027: a new contract starting 1 Feb "
                             "avoids an exit fee. Dynamic contracts can be cancelled monthly after that.")
            else:
                lines.append("A dynamic contract can be cancelled monthly; check the exit fee on a fixed one.")
    if any(r["guessed"] for r in rows[:5]):
        lines.append(f"Some fixed fees or gas markups aren't published; €{FEE_GUESS:.0f}/month and "
                     f"€{GAS_MARKUP_GUESS:.2f}/m³ were used.")
    lines.append(f"Dynamic offers: real hourly prices for the days logged, an average of "
                 f"€{z.env_float('MARKET_AVG', MARKET_AVG):.2f}/kWh (excl. VAT) for the rest; "
                 f"dynamic gas €{z.env_float('GAS_DYN_BASE', GAS_DYN_BASE):.2f}/m³ plus markup.")
    lines.append(f"Offers checked {CHECKED}, incl. VAT and 2027 tax. Grid costs and the energy tax refund are the "
                 "same everywhere, so left out. Welcome bonuses change often; check the offer before you sign.")
    return "\n".join(lines)


def make_check(today: date | None = None) -> str:
    today = today or date.today()
    return build_report(*my_compare(), today)


def my_compare() -> tuple[dict | None, tuple | None, dict | None]:
    """(your year, your gas year, every offer priced for you) from the phone's logs."""
    import monthly
    import selfuse
    usage = monthly.hourly_usage(monthly.read_log())
    if usage:      # the last 12 months only, so each calendar month appears once
        usage = {h: v for h, v in usage.items() if h > max(usage) - timedelta(days=365)}
    if not usage:
        return None, None, None
    solar, _ = selfuse.load_solar()
    real_prices: dict = {}
    try:
        start = min(usage).replace(minute=0)
        real_prices = z.fetch_dynamic_prices(start, max(usage))
    except Exception as exc:
        print(f"Market prices unavailable, using typical ones: {exc}", file=sys.stderr)
    year = my_year(usage, solar, selfuse.year_kwh(), real_prices)
    gas = None
    try:
        import loonhet
        gas = loonhet.gas_year()
    except Exception as exc:
        print(f"Gas use unavailable: {exc}", file=sys.stderr)
    c = compare(year["hours"], gas[0] if gas else 0.0, z.env_str("MY_OFFER", "vandebron_d")) if year else None
    return year, gas, c


# Once soon after it is installed, on 10 Jan (in time to switch on 1 Feb) and each quarter.
DUE = ((1, 10), (4, 1), (7, 1), (10, 1))


def check_due(today: date, now_hour: int, state: dict) -> str | None:
    if z.env_str("SWITCH_CHECK") == "off" or now_hour < 10:
        return None
    if "switch_sent" not in state:
        return today.isoformat()
    hits = [f"{today.year}-{m:02d}-{d:02d}" for m, d in DUE if (today.month, today.day) >= (m, d)]
    key = hits[-1] if hits else None
    return key if key and state.get("switch_sent", "") < key else None


def main(argv: list[str]) -> int:
    msg = make_check()
    print(msg)
    topic = z.env_str("NTFY_TOPIC")
    if topic and "--send" in argv:
        z.send_ntfy(topic, msg, z.env_str("NTFY_SERVER", "https://ntfy.sh"), title="ZonTijd switch check")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
