#!/usr/bin/env python3
"""ZonTijd "Loont het?" (is it worth it?): do home upgrades pay for themselves after subsidy?

Checks, from your own gas and electricity numbers:
  - a hybrid heat pump and an all-electric heat pump (ISDE subsidy),
  - roof, cavity wall and floor insulation and HR++ glass (ISDE, doubled for 2+ measures),
  - a home battery (no subsidy; taken from the battery check, so nothing is counted twice),
  - more solar panels (0% VAT, valued without net metering, which ends 1 Jan 2027).

What it needs (repository variables in the template, ~/.zontijd-env on the phone):
  YEAR_GAS_M3      gas per year from your yearly bill. On the phone it is worked out from the
                   P1 gas log once a week of data is in, so this is optional there.
  GAS_PRICE        € per m³ incl. taxes (default 1.26)
  HOUSE_M2         living area, sizes insulation and costs (default 120)
  INSULATED        what you already have, comma separated: roof,wall,floor,glass
  LANGUAGE         nl or en

All subsidy amounts sit in SUBSIDIES below, one block per year, so updating them each year is
one edit. Any amount can be overridden with ISDE_<KEY>, e.g. ISDE_HP_PER_KW=120, and any cost
with COST_<KEY>, e.g. COST_HYBRID=5200.

Run by hand:   python loonhet.py          print the check
               python loonhet.py --send   also send it to your ntfy topic
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from datetime import date, datetime, timedelta

import zontijd as z

CHECKED = "3 Dec 2026"

# ---------------------------------------------------------------- subsidies (update once a year)
# ISDE for home owners, from RVO:
#   https://www.rvo.nl/subsidies-financiering/isde/woningeigenaren/warmtepomp
#   https://www.rvo.nl/subsidies-financiering/isde/woningeigenaren/isolatiemaatregelen
#   https://www.rvo.nl/subsidies-financiering/isde-wat-wijzigt-er-2027
# Heat pump (air-water, hybrid included) = base + kW x per_kw, at least hp_min; +label bonus for
# A+++ and, from 2027, +smart bonus (EEBus, S2 or Matter). Insulation is € per m², doubled when you
# do 2+ measures (or 1 + a heat pump) within 24 months. 2027: roof and floor amounts were not in
# the change list, so they are kept at 2026 levels.
SUBSIDIES = {
    2026: {"hp_base": 1025, "hp_per_kw": 225, "hp_label": 200, "hp_smart": 0, "hp_min": 500,
           "roof": 16.25, "wall": 5.25, "floor": 5.50, "glass": 25.0},
    2027: {"hp_base": 1025, "hp_per_kw": 120, "hp_label": 250, "hp_smart": 200, "hp_min": 500,
           "roof": 16.25, "wall": 6.00, "floor": 5.50, "glass": 30.0},
}
# A heat pump bought (signed order or quote) by this date and installed later keeps the old amount.
OLD_RATE_BUY_BY = date(2026, 12, 31)
# Minimum insulated area per measure for ISDE (m²).
MIN_AREA = {"roof": 20, "wall": 10, "floor": 20, "glass": 3}

# ---------------------------------------------------------------- costs and physics (rough averages)
# Installed prices incl. VAT, Dec 2026, from Dutch comparison sites (Rabobank, ID.nl, Milieu Centraal
# figures). Insulation costs are for a 90 m² corner house and scale with HOUSE_M2.
COSTS = {"hybrid": 4500, "allelectric": 12000, "roof": 4700, "wall": 2200, "floor": 1400,
         "glass": 3700, "solar_per_kwp": 1000}
REF_M2 = 90
# Insulated area per m² of living area (corner house shape) and share of heating gas saved,
# from an uninsulated starting point (Rabobank corner-house examples converted at €1.30/m³).
AREA_PER_M2 = {"roof": 0.6, "wall": 0.7, "floor": 0.5, "glass": 0.18}
GAS_SHARE = {"roof": 0.20, "wall": 0.22, "floor": 0.07, "glass": 0.07}
LIFE = {"hybrid": 15, "allelectric": 18, "roof": 40, "wall": 40, "floor": 40, "glass": 30, "solar": 25}
HEAT_PER_M3 = 9.77 * 0.90        # kWh of heat from 1 m³ gas in a 90% efficient boiler
HOT_WATER_M3 = 250               # gas per year for hot water and cooking (not space heating)
# Heating degree days per month, Dutch normal year (base 18 °C); used to turn a few weeks of gas
# readings into a yearly figure.
HDD = [470, 420, 380, 270, 150, 60, 20, 20, 80, 220, 340, 440]

TEXT = {
    "title": {"nl": "🏠 Loont het? Verduurzamen na subsidie", "en": "🏠 Is it worth it? Upgrades after subsidy"},
    "missing": {"nl": "Vul YEAR_GAS_M3 in (gas per jaar, van je jaarafrekening) voor deze check.",
                "en": "Set YEAR_GAS_M3 (gas per year, from your yearly bill) for this check."},
    "basis": {"nl": "Op basis van {gas} m³ gas per jaar ({src}), gas €{gp:.2f}/m³, stroom €{ep:.2f}/kWh.",
              "en": "Based on {gas} m³ gas a year ({src}), gas €{gp:.2f}/m³, power €{ep:.2f}/kWh."},
    "src_bill": {"nl": "jaarafrekening", "en": "yearly bill"},
    "src_meter": {"nl": "{days} dagen van je gasmeter, omgerekend naar een jaar",
                  "en": "{days} days of your gas meter, scaled to a year"},
    "row": {"nl": "{ok} {name}: €{cost} − subsidie €{sub} = €{net}, bespaart ~€{save}/jr, {pb}",
            "en": "{ok} {name}: €{cost} − subsidy €{sub} = €{net}, saves ~€{save}/yr, {pb}"},
    "row_nosub": {"nl": "{ok} {name}: €{cost}, bespaart ~€{save}/jr, {pb}",
                  "en": "{ok} {name}: €{cost}, saves ~€{save}/yr, {pb}"},
    "pb": {"nl": "terug in ~{y:.0f} jr", "en": "back in ~{y:.0f} yr"},
    "nopb": {"nl": "verdient zich niet terug", "en": "doesn't pay back"},
    "hybrid": {"nl": "Hybride warmtepomp ({kw:.0f} kW)", "en": "Hybrid heat pump ({kw:.0f} kW)"},
    "allelectric": {"nl": "Volledig elektrische warmtepomp ({kw:.0f} kW)", "en": "All-electric heat pump ({kw:.0f} kW)"},
    "roof": {"nl": "Dakisolatie (~{a:.0f} m²)", "en": "Roof insulation (~{a:.0f} m²)"},
    "wall": {"nl": "Spouwmuurisolatie (~{a:.0f} m²)", "en": "Cavity wall insulation (~{a:.0f} m²)"},
    "floor": {"nl": "Vloerisolatie (~{a:.0f} m²)", "en": "Floor insulation (~{a:.0f} m²)"},
    "glass": {"nl": "HR++ glas (~{a:.0f} m²)", "en": "HR++ glass (~{a:.0f} m²)"},
    "battery": {"nl": "Thuisbatterij: {name}", "en": "Home battery: {name}"},
    "solar": {"nl": "{kwp:.1f} kWp extra zonnepanelen (0% btw)", "en": "{kwp:.1f} kWp more solar panels (0% VAT)"},
    "h_heat": {"nl": "Verwarming:", "en": "Heating:"},
    "h_ins": {"nl": "Isolatie (subsidie verdubbeld bij 2+ maatregelen binnen 24 maanden):",
              "en": "Insulation (subsidy doubled for 2+ measures within 24 months):"},
    "h_power": {"nl": "Stroom (salderen stopt 1 jan 2027):", "en": "Electricity (net metering ends 1 Jan 2027):"},
    "deadline": {"nl": "⏰ Warmtepomp? Koop vóór 31 dec 2026 (getekende offerte): dan €{per_old:.0f} per kW subsidie, "
                       "vanaf 2027 €{per_new:.0f}. Bij {kw:.0f} kW scheelt dat €{diff:.0f}.",
                 "en": "⏰ Heat pump? Buy before 31 Dec 2026 (signed quote) to keep €{per_old:.0f} per kW subsidy; "
                       "from 2027 it is €{per_new:.0f}. At {kw:.0f} kW that is €{diff:.0f}."},
    "fixed_gas": {"nl": "Volledig elektrisch en daarna gasaansluiting eraf (elektrisch koken)? Dan nog ~€{eur:.0f}/jr minder vaste kosten.",
                  "en": "All-electric and then drop the gas connection (electric cooking)? Another ~€{eur:.0f}/yr in fixed costs."},
    "battery_none": {"nl": "Thuisbatterij: geen subsidie en 21% btw; zie de batterij-check voor jouw cijfers.",
                     "en": "Home battery: no subsidy and 21% VAT; see the battery check for your numbers."},
    "best": {"nl": "👉 Beste eerste stap: {name}, terug in ~{y:.0f} jaar.",
             "en": "👉 Best first step: {name}, back in ~{y:.0f} years."},
    "none": {"nl": "👉 Niets verdient zich nu snel terug. Zonnestroom zelf gebruiken blijft de goedkoopste winst.",
             "en": "👉 Nothing pays back quickly right now. Using your own solar stays the cheapest win."},
    "loan": {"nl": "💶 Lenen kan bij het Nationaal Warmtefonds: 0% rente bij een inkomen tot €60.000, "
                   "daarboven ~4,6-5,0% (nov 2026).",
             "en": "💶 Nationaal Warmtefonds loan: 0% interest for household income up to €60,000, "
                   "about 4.6-5.0% above that (Nov 2026)."},
    "skip": {"nl": "Al geïsoleerd? Zet INSULATED=roof,wall,floor,glass (wat je hebt) voor een eerlijker beeld.",
             "en": "Already insulated? Set INSULATED=roof,wall,floor,glass (what you have) for a fairer picture."},
    "foot": {"nl": "Ruwe schattingen; subsidies en prijzen gecheckt {d}. Vraag altijd een offerte en check rvo.nl/isde.",
             "en": "Rough estimates; subsidies and prices checked {d}. Always get a quote and check rvo.nl/isde."},
}


def lang() -> str:
    fn = getattr(z, "lang", None)
    if fn:
        return fn()
    return "nl" if z.env_str("LANGUAGE", "en").lower().startswith("nl") else "en"


def t(key: str, **kw) -> str:
    return TEXT[key][lang()].format(**kw)


def eur(x: float) -> str:
    s = f"{x:,.0f}"
    # Dutch: a narrow space as thousands separator, so the decimal-comma pass leaves it alone
    return s.replace(",", "\u202f") if lang() == "nl" else s


# ---------------------------------------------------------------- subsidy rules

def rates(year: int) -> dict:
    """Subsidy table for a year (newest known year if later), with ISDE_<KEY> overrides."""
    known = [y for y in SUBSIDIES if y <= year] or [min(SUBSIDIES)]
    out = dict(SUBSIDIES[max(known)])
    for k in out:
        raw = z.env_str(f"ISDE_{k.upper()}")
        if raw:
            out[k] = float(raw)
    return out


def heat_pump_subsidy(kw: float, year: int, label: bool = False, smart: bool = False) -> float:
    r = rates(year)
    amount = r["hp_base"] + kw * r["hp_per_kw"] + (r["hp_label"] if label else 0) + (r["hp_smart"] if smart else 0)
    return max(r["hp_min"], amount)


def insulation_subsidy(measure: str, area: float, year: int, doubled: bool) -> float:
    if area < MIN_AREA[measure]:
        return 0.0
    return area * rates(year)[measure] * (2 if doubled else 1)


def cost(key: str, default: float) -> float:
    return z.env_float(f"COST_{key.upper()}", default)


# ---------------------------------------------------------------- inputs

@dataclass
class Inputs:
    gas_m3: float
    gas_src: str           # "bill" or "meter"
    gas_days: int
    gas_price: float
    gas_fixed: float
    elec_price: float      # winter import price, what a heat pump pays
    house_m2: float
    insulated: set


def year_from_log(hourly: dict[datetime, float]) -> tuple[float, int] | None:
    """Yearly gas from at least 7 days of hourly P1 gas, scaled by normal heating degree days."""
    days = sorted({h.date() for h in hourly})
    if len(days) < 7:
        return None
    used = sum(hourly.values())
    water_day = HOT_WATER_M3 / 365
    hdd = sum(HDD[d.month - 1] / ((d.replace(day=28) + timedelta(days=4)).replace(day=1) - d.replace(day=1)).days
              for d in days)
    if hdd <= 0:
        return None
    heating = max(0.0, used - water_day * len(days)) * sum(HDD) / hdd
    return HOT_WATER_M3 + heating, len(days)


def gas_year(hourly: dict | None = None) -> tuple[float, str, int] | None:
    """Yearly gas from hourly P1 gas (given, or read from the phone's log), else YEAR_GAS_M3."""
    try:
        if hourly is None:
            import heating   # the phone version logs gas from the P1 meter
            hourly = heating.hourly_gas(heating.read_gas())
        got = year_from_log(hourly)
        if got:
            return got[0], "meter", got[1]
    except Exception:
        pass
    m3 = z.env_float("YEAR_GAS_M3", 0)
    return (m3, "bill", 0) if m3 > 0 else None


def elec_price() -> float:
    """What a kWh for a heat pump costs (mostly winter, mostly from the grid)."""
    if z.env_str("ELEC_PRICE"):
        return z.env_float("ELEC_PRICE", 0.26)
    after = date(2027, 2, 15)
    contract = getattr(z, "contract", None)
    if contract and contract() == "fixed" and z.env_str("FIXED_PRICE"):
        return z.env_float("FIXED_PRICE", 0.26)
    return z.tariff_from_env(after).import_price(z.env_float("WINTER_MARKET", 0.11))


def gather(hourly_gas: dict | None = None, gas_price: float | None = None) -> Inputs | None:
    g = gas_year(hourly_gas)
    if not g:
        return None
    raw = z.env_str("INSULATED").lower().replace(" ", "")
    gas_price = gas_price if gas_price is not None else z.env_float("GAS_PRICE", 1.264886)
    return Inputs(gas_m3=g[0], gas_src=g[1], gas_days=g[2], gas_price=gas_price,
                  gas_fixed=z.env_float("GAS_FIXED", 362.45), elec_price=elec_price(),
                  house_m2=z.env_float("HOUSE_M2", 120), insulated={x for x in raw.split(",") if x})


# ---------------------------------------------------------------- the check

def result(key: str, name: str, price: float, subsidy: float, saving: float, life: float, **extra) -> dict:
    net = max(0.0, price - subsidy)
    payback = net / saving if saving > 0 else None
    return {"key": key, "name": name, "cost": price, "subsidy": subsidy, "net": net, "saving": saving,
            "payback": payback, "life": life, "pays_off": payback is not None and payback <= life, **extra}


def heating_checks(inp: Inputs, year: int) -> list[dict]:
    heat_gas = max(0.0, inp.gas_m3 - HOT_WATER_M3)
    out = []
    kw = z.env_float("HYBRID_KW", 4)
    share = z.env_float("HYBRID_SHARE", 0.6)              # share of space heating it takes over
    gas_saved = heat_gas * share
    kwh = gas_saved * HEAT_PER_M3 / z.env_float("HYBRID_SCOP", 3.8)
    out.append(result("hybrid", t("hybrid", kw=kw), cost("hybrid", COSTS["hybrid"]), heat_pump_subsidy(kw, year),
                      gas_saved * inp.gas_price - kwh * inp.elec_price, LIFE["hybrid"], kw=kw))
    kw = z.env_float("HEATPUMP_KW", 6)
    kwh = heat_gas * HEAT_PER_M3 / 3.4 + HOT_WATER_M3 * 0.8 * HEAT_PER_M3 / 2.5
    out.append(result("allelectric", t("allelectric", kw=kw), cost("allelectric", COSTS["allelectric"]),
                      heat_pump_subsidy(kw, year), inp.gas_m3 * inp.gas_price - kwh * inp.elec_price,
                      LIFE["allelectric"], kw=kw))
    return out


def insulation_checks(inp: Inputs, year: int) -> list[dict]:
    todo = [m for m in ("roof", "wall", "floor", "glass") if m not in inp.insulated]
    heat_gas = max(0.0, inp.gas_m3 - HOT_WATER_M3)
    # Already-insulated parts mean the rest saves a bigger share of a smaller heating bill; keep it
    # simple and take each share of today's heating gas.
    scale = inp.house_m2 / REF_M2
    doubled = len(todo) >= 2
    out = []
    for m in todo:
        area = inp.house_m2 * AREA_PER_M2[m]
        saved = heat_gas * GAS_SHARE[m]
        out.append(result(m, t(m, a=area), cost(m, COSTS[m] * scale), insulation_subsidy(m, area, year, doubled),
                          saved * inp.gas_price, LIFE[m], area=area))
    return out


def battery_check() -> dict | None:
    """Best battery from the existing battery check (template or phone version)."""
    try:
        import battery
        if hasattr(battery, "yearly_check"):          # template: from the yearly bill
            yr = battery.yearly_check()
        else:                                          # phone: from the P1 meter log
            import monthly
            import selfuse
            yr = battery.yearly(monthly.hourly_usage(monthly.read_log()), selfuse.load_solar()[0],
                                selfuse.year_kwh(), selfuse.after_tariff(date.today()), battery.catalogue())
    except Exception as exc:
        print(f"Battery check unavailable: {exc}", file=sys.stderr)
        return None
    if not yr or not yr.get("results"):
        return None
    ok = [r for r in yr["results"] if r.get("payback")]
    top = min(ok, key=lambda r: r["payback"]) if ok else max(yr["results"], key=lambda r: r["saving"])
    b = top["battery"]
    return result("battery", t("battery", name=b.name), b.price, 0.0, max(0.0, top["saving"]), b.life_years)


def solar_check(inp: Inputs) -> dict | None:
    kwp = z.env_float("EXTRA_KWP", 1.6)
    if kwp <= 0:
        return None
    tr = z.tariff_from_env(date(2027, 6, 1))
    kwh = kwp * z.env_float("KWH_PER_KWP", 875)
    self_share = z.env_float("EXTRA_SELF_USE", 0.25)   # most extra solar lands when the house is already covered
    midday = z.env_float("MIDDAY_MARKET", 0.04)
    value = kwh * (self_share * tr.import_price(midday) + (1 - self_share) * tr.solar_value(midday))
    return result("solar", t("solar", kwp=kwp), kwp * cost("solar_per_kwp", COSTS["solar_per_kwp"]), 0.0,
                  value, LIFE["solar"])


def check(today: date | None = None, inp: Inputs | None = None, with_battery: bool = True) -> dict | None:
    today = today or date.today()
    inp = inp or gather()
    if not inp:
        return None
    year = today.year if today > OLD_RATE_BUY_BY else 2026
    out = {"inputs": inp, "year": year, "heating": heating_checks(inp, year),
           "insulation": insulation_checks(inp, year), "power": []}
    if with_battery:
        b = battery_check()
        out["power"].append(b if b else None)
    s = solar_check(inp)
    if s:
        out["power"].append(s)
    if today <= OLD_RATE_BUY_BY:
        old, new = rates(2026)["hp_per_kw"], rates(2027)["hp_per_kw"]
        kw = out["heating"][0]["kw"]
        out["deadline"] = {"per_old": old, "per_new": new, "kw": kw, "diff": (old - new) * kw}
    return out


def build_report(c: dict | None) -> str:
    lines = [t("title")]
    if not c:
        return "\n".join(lines + [t("missing")])
    inp = c["inputs"]
    src = t("src_bill") if inp.gas_src == "bill" else t("src_meter", days=inp.gas_days)
    lines.append(t("basis", gas=eur(inp.gas_m3), src=src, gp=inp.gas_price, ep=inp.elec_price))

    def row(r: dict) -> str:
        pb = t("pb", y=r["payback"]) if r["payback"] else t("nopb")
        ok = "✅" if r["pays_off"] and r["payback"] <= 10 else "🟡" if r["pays_off"] else "❌"
        key = "row" if r["subsidy"] > 0 else "row_nosub"
        return t(key, ok=ok, name=r["name"], cost=eur(r["cost"]), sub=eur(r["subsidy"]), net=eur(r["net"]),
                 save=eur(max(0.0, r["saving"])), pb=pb)

    lines.append(t("h_heat"))
    lines += [row(r) for r in c["heating"]]
    if c.get("deadline"):
        lines.append(t("deadline", **c["deadline"]))
    lines.append(t("fixed_gas", eur=inp.gas_fixed))
    if c["insulation"]:
        lines.append(t("h_ins"))
        lines += [row(r) for r in c["insulation"]]
    lines.append(t("h_power"))
    for r in c["power"]:
        lines.append(row(r) if r else t("battery_none"))
    candidates = [r for r in c["heating"] + c["insulation"] + [p for p in c["power"] if p] if r["pays_off"]]
    if candidates:
        top = min(candidates, key=lambda r: r["payback"])
        lines.append(t("best", name=top["name"], y=top["payback"]))
    else:
        lines.append(t("none"))
    lines.append(t("loan"))
    if not inp.insulated:
        lines.append(t("skip"))
    lines.append(t("foot", d=CHECKED if lang() == "en" else CHECKED.replace("Dec", "dec")))
    return "\n".join(lines)


# ---------------------------------------------------------------- schedule (phone)

def check_due(today: date, now_hour: int, state: dict) -> str | None:
    """Once a quarter, from 10:00 (first one straight away, in time for the 31 Dec deadline)."""
    if now_hour < 10 or z.env_str("LOONHET").lower() == "off":
        return None
    key = f"{today.year}-Q{(today.month - 1) // 3 + 1}"
    return None if state.get("loonhet_sent") == key else key


def main(argv: list[str]) -> int:
    if hasattr(z, "load_all_vars") and not z.SETTINGS:   # template: repository variables
        z.SETTINGS = z.load_all_vars()
    msg = build_report(check())
    loc = getattr(z, "localize", None)
    if loc:
        msg = loc(msg)
    print(msg)
    topic = z.env_str("NTFY_TOPIC")
    if topic and "--send" in argv:
        title = "ZonTijd: Loont het?" if lang() == "nl" else "ZonTijd: is it worth it?"
        try:
            z.send_ntfy(topic, msg, z.env_str("NTFY_SERVER", "https://ntfy.sh"), title=title)
        except TypeError:
            z.send_ntfy(topic, msg, z.env_str("NTFY_SERVER", "https://ntfy.sh"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
