"""ZonTijd Plus alerts for your own house (runs on the phone, inside live_surplus.py).

Once a day it reruns the checks ZonTijd already has, on your own meter data:
  - "Is it worth it?" (loonhet.py): heat pump, insulation, solar, with this year's subsidies
  - the battery check (battery.py catalogue and prices)
  - the switch check (overstap.py offers, priced on your real usage)
  - energy rules: energy tax, your purchase and feed-in fees
and messages you only when something moved enough to matter for YOUR house:
  "🎯 Hybrid heat pump now pays back in 9.1 years (was 14.0): subsidy €1,505 → €2,105."

When does something move? When a table in the code is updated (new ISDE amounts, a battery
price drop, new supplier offers, new tax rates) and the phone picks up the update, or when
your own usage shifts the numbers. The GitHub "ZonTijd watch" job tells you the day an rvo.nl,
Belastingdienst or gemeente page changes; once the table is updated, this reruns it for you.

Also here:
  - the monthly "ZonTijd saved you €X" receipt (added to the 1st-of-month report)
  - a daily auto-update (git pull at night; the watcher restarts itself on new code).
    Switch it off with AUTO_UPDATE=off in ~/.zontijd-env.

Try it by hand:  python plus.py          (prints today's numbers and what would be sent)
Switch off:      PLUS_ALERTS=off in ~/.zontijd-env
"""

from __future__ import annotations

import os
import subprocess
import sys
from datetime import date, datetime, timedelta

import zontijd as z

PLUS_MONTH = 2.99      # the planned ZonTijd Plus price, a month
PLUS_YEAR = 29.0       # or a year

# Energy tax per kWh and per m³ incl. VAT, by year (first band). Update each Prinsjesdag.
# 2026: belastingdienst.nl (gas 0.60066 excl. VAT). 2027: Ministry of Finance, corrected sleuteltabel
# Belastingplan 2027 (gas 0.6163 excl. VAT): power down, gas up. Checked 26 Dec 2026.
RULES = {
    2026: {"elec_tax": 0.1108, "gas_tax": 0.7268},
    2027: {"elec_tax": 0.1065, "gas_tax": 0.7457},
}
# Rule news that changes no number in ZonTijd but matters for your choices. Sent once each.
RULE_NEWS = [
    ("2026-12-battery-tax",
     {"nl": "🔋 Vanaf 1 januari 2027 mogen leveranciers stoppen met dubbel energiebelasting rekenen op stroom die een "
            "thuisbatterij opslaat en terug het net op stuurt (Rijksoverheid, 7 dec 2026). Dat telt alleen als een batterij "
            "met het net handelt; de batterijcheck van ZonTijd rekent met opslaan van je eigen zonnestroom, dus je cijfers "
            "veranderen niet. Vraag je leverancier of ze het toepassen voordat je een handelende batterij koopt.",
      "en": "🔋 From 1 Jan 2027 suppliers may stop charging energy tax twice on power a home battery stores "
     "and sends back to the grid (Rijksoverheid, 7 Dec 2026). Only matters if a battery trades with the "
     "grid; ZonTijd's battery check assumes it only stores your own solar, so your numbers don't change. "
     "Ask your supplier whether they apply it before buying a trading battery."}),
]

# How much must move before you hear about it.
MIN_YEARS = 1.0        # payback at least a year shorter
MIN_SUBSIDY = 100      # subsidy at least €100 higher
MIN_PRICE = 150        # battery at least €150 cheaper
MIN_SWITCH = 50        # switching saves at least €50 a year more than when you last heard
MIN_RULE_EUR = 10      # a rule change that moves your year by at least €10

UPDATE_HOUR = 4        # local time for the nightly git pull
CHECK_HOUR = 10        # local time for the daily check
REPO = os.path.dirname(os.path.abspath(__file__))


def nl() -> bool:
    """Dutch messages? LANGUAGE=nl (the web subscribers' choice is passed in the same way)."""
    return z.env_str("LANGUAGE", "en").lower().startswith("nl")


def tr(en: str, nl_text: str) -> str:
    return nl_text if nl() else en


def web() -> bool:
    """Running for a website subscriber (plus_cloud.py), not on a phone with its own logs."""
    return z.env_str("PLUS_WHERE") == "web"


def eur(x: float) -> str:
    s = f"€{x:,.0f}"
    return s.replace(",", ".") if nl() else s


def yrs(x: float) -> str:
    s = f"{x:.1f}"
    return s.replace(".", ",") if nl() else s


def rate(x: float, d: int = 4) -> str:
    s = f"€{x:.{d}f}"
    return s.replace(".", ",") if nl() else s


def rules_for(year: int) -> dict:
    known = [y for y in RULES if y <= year] or [min(RULES)]
    return RULES[max(known)]


# ---------------------------------------------------------------- today's numbers for your house

def snapshot(today: date | None = None, upgrades: dict | None = None, switch: tuple | None = None) -> dict:
    """The numbers Plus watches. Missing parts (not enough data yet) are left out."""
    today = today or date.today()
    snap: dict = {"date": today.isoformat(), "upgrades": {}, "battery": None, "switch": None, "rules": {}}
    if upgrades is None:
        try:
            import loonhet
            upgrades = loonhet.check(today)
        except Exception as exc:
            print(f"Plus: upgrade check failed: {exc}", file=sys.stderr)
    if upgrades:
        for r in upgrades["heating"] + upgrades["insulation"] + [p for p in upgrades["power"] if p]:
            row = {"name": r["name"], "payback": round(r["payback"], 1) if r["payback"] else None,
                   "subsidy": round(r["subsidy"]), "net": round(r["net"]), "cost": round(r["cost"]),
                   "saving": round(r["saving"]), "pays_off": bool(r["pays_off"])}
            if r["key"] == "battery":
                snap["battery"] = row
            else:
                snap["upgrades"][r["key"]] = row
        snap["gas_m3"] = round(upgrades["inputs"].gas_m3)
    if switch is None:
        try:
            import overstap
            switch = overstap.my_compare()
        except Exception as exc:
            print(f"Plus: switch check failed: {exc}", file=sys.stderr)
    if switch and switch[2] and switch[2]["current"]:
        year, _, c = switch
        best, cur = c["rows"][0], c["current"]
        import overstap
        snap["switch"] = {"best": overstap.label(best["offer"]), "best_key": best["offer"].key,
                          "gain": round(cur["total"] - best["total"]), "current": round(cur["total"])}
        snap["import_kwh"] = round(year["import"])
        snap["export_kwh"] = round(year["export"])
    t = z.tariff_from_env(max(today, date(2027, 2, 1)))
    vat = 1 + t.vat
    snap["rules"] = {"elec_tax": round(rules_for(today.year + (today.month == 12))["elec_tax"], 4),
                     "gas_tax": round(rules_for(today.year + (today.month == 12))["gas_tax"], 4),
                     "purchase_fee": round(t.markup * vat, 4), "feed_in_fee": round(t.feed_in_fee * vat, 4)}
    return snap


# ---------------------------------------------------------------- what changed

def changes(base: dict, now: dict) -> tuple[list[tuple[str, str]], dict]:
    """[(title, text)] worth sending, and the new baseline.

    The baseline is what you last heard (or the first day). Better by enough = a message and a new
    baseline; worse = quietly a new baseline, so a later improvement is measured from there.
    """
    out: list[tuple[str, str]] = []
    nb = {k: v for k, v in now.items()}
    nb["upgrades"] = dict(base.get("upgrades") or {})

    # Subsidies / upgrades
    lines = []
    for key, n in now["upgrades"].items():
        b = (base.get("upgrades") or {}).get(key)
        if not b:
            nb["upgrades"][key] = n
            continue
        why = []
        if n["subsidy"] - b["subsidy"] >= MIN_SUBSIDY:
            why.append(tr("subsidy", "subsidie") + f" {eur(b['subsidy'])} → {eur(n['subsidy'])}")
        if n["cost"] < b["cost"] - MIN_SUBSIDY:
            why.append(tr("price", "prijs") + f" {eur(b['cost'])} → {eur(n['cost'])}")
        better = (n["payback"] is not None and (b["payback"] is None or b["payback"] - n["payback"] >= MIN_YEARS))
        if better or why:
            was = yrs(b["payback"]) if b["payback"] else tr("never", "nooit")
            now_pb = yrs(n["payback"]) + tr(" years", " jaar") if n["payback"] else tr("not at all", "helemaal niet")
            ok = tr(" ✅ pays off within its life now", " ✅ verdient zich nu binnen zijn levensduur terug") \
                if n["pays_off"] and not b["pays_off"] else ""
            lines.append(f"🎯 {n['name']}: " + tr("pays back in", "terug in") + f" {now_pb} (" + tr("was", "was") + f" {was}){ok}"
                         + (tr(". Why: ", ". Waarom: ") + ", ".join(why) + "." if why
                            else tr(". Your own use changed it.", ". Je eigen verbruik veranderde het.")))
            nb["upgrades"][key] = n
        elif n["payback"] is None or (b["payback"] is not None and n["payback"] > b["payback"]) \
                or n["subsidy"] < b["subsidy"]:
            nb["upgrades"][key] = n          # worse: start counting from here
    if lines:
        more = (tr("Full check: zontijd.nl/check/. Always get a quote.", "Hele check: zontijd.nl/check/. Vraag altijd een offerte.")
                if web() else "Full check: python loonhet.py on the phone, or the dashboard. Always get a quote.")
        out.append((tr("ZonTijd Plus: subsidy and upgrades", "ZonTijd Plus: subsidie en verbeteringen"),
                    "\n".join([tr("Rechecked for your house:", "Opnieuw doorgerekend voor jouw huis:")] + lines + [more])))

    # Battery
    b, n = base.get("battery"), now.get("battery")
    nb["battery"] = b or n
    if b and n:
        price_drop = b["cost"] - n["cost"] if b["name"] == n["name"] else 0
        faster = n["payback"] is not None and (b["payback"] is None or b["payback"] - n["payback"] >= MIN_YEARS)
        if faster or price_drop >= MIN_PRICE:
            bits = [tr(f"🔋 Best battery for you: {n['name']} at {eur(n['cost'])}, saves ~{eur(n['saving'])} a year",
                       f"🔋 Beste batterij voor jou: {n['name']} voor {eur(n['cost'])}, bespaart ~{eur(n['saving'])} per jaar")]
            if n["payback"]:
                was = yrs(b["payback"]) if b["payback"] else tr("never", "nooit")
                bits.append(tr(f"pays back in {yrs(n['payback'])} years (was {was})",
                               f"terug in {yrs(n['payback'])} jaar (was {was})"))
            if price_drop >= MIN_PRICE:
                bits.append(tr(f"price dropped {eur(price_drop)}", f"prijs {eur(price_drop)} lager"))
            elif b["name"] != n["name"]:
                bits.append(tr(f"before: {b['name']} at {eur(b['cost'])}", f"eerst: {b['name']} voor {eur(b['cost'])}"))
            if n["pays_off"] and n["payback"] <= 8:
                bits.append(tr("worth a serious look now", "nu serieus het bekijken waard"))
            out.append((tr("ZonTijd Plus: battery", "ZonTijd Plus: batterij"), ", ".join(bits) + "."))
            nb["battery"] = n
        elif n["payback"] is None or (b["payback"] is not None and n["payback"] > b["payback"]):
            nb["battery"] = n

    # Cheaper contract
    b, n = base.get("switch"), now.get("switch")
    nb["switch"] = b or n
    if b and n:
        if n["gain"] >= 75 and (n["gain"] - max(b["gain"], 0) >= MIN_SWITCH or
                                (n["best_key"] != b["best_key"] and b["gain"] < 75)):
            other = b["best_key"] != n["best_key"]
            details = (tr("Details: zontijd.nl/rapport/. Check the offer before you sign.",
                          "Details: zontijd.nl/rapport/. Check het aanbod voordat je tekent.") if web()
                       else "Details: python overstap.py on the phone. Check the offer before you sign.")
            out.append((tr("ZonTijd Plus: cheaper contract", "ZonTijd Plus: goedkoper contract"),
                        tr(f"🔁 {n['best']} would now save you about {eur(n['gain'])} a year on your real usage "
                           f"(you pay ~{eur(n['current'])}). When you last heard it was {eur(max(b['gain'], 0))}"
                           f"{' with ' + b['best'] if other else ''}. ",
                           f"🔁 {n['best']} scheelt je nu zo'n {eur(n['gain'])} per jaar op je echte verbruik "
                           f"(je betaalt ~{eur(n['current'])}). Vorige keer was dat {eur(max(b['gain'], 0))}"
                           f"{' met ' + b['best'] if other else ''}. ") + details))
            nb["switch"] = n
        elif n["gain"] < b["gain"]:
            nb["switch"] = n

    # Rules: energy tax and your fees
    br, nr = base.get("rules") or {}, now.get("rules") or {}
    kwh_in = now.get("import_kwh") or base.get("import_kwh") or 0
    kwh_out = now.get("export_kwh") or base.get("export_kwh") or 0
    gas = now.get("gas_m3") or base.get("gas_m3") or 0
    use = {"elec_tax": (tr("energy tax on power", "energiebelasting op stroom"), kwh_in, "kWh", +1),
           "gas_tax": (tr("energy tax on gas", "energiebelasting op gas"), gas, "m³", +1),
           "purchase_fee": (tr("your purchase fee", "je inkoopvergoeding"), kwh_in, "kWh", +1),
           "feed_in_fee": (tr("your feed-in fee", "je terugleverkosten"), kwh_out, "kWh", +1)}
    lines = []
    for k, (label, amount, unit, _) in use.items():
        if k not in br or k not in nr or abs(nr[k] - br[k]) < 0.0005:
            continue
        cost = (nr[k] - br[k]) * amount
        if amount and abs(cost) >= MIN_RULE_EUR:
            sign = "+" if cost > 0 else "−"
            lines.append(f"📜 {label[0].upper() + label[1:]}: {rate(br[k])} → {rate(nr[k])} " + tr("per", "per") + f" {unit}. "
                         + tr(f"For your {amount:,.0f} {unit} a year that's {sign}{eur(abs(cost))} a year.",
                              f"Bij jouw {amount:,.0f} {unit} per jaar is dat {sign}{eur(abs(cost))} per jaar.".replace(",", ".")))
    if lines:
        out.append((tr("ZonTijd Plus: rule change", "ZonTijd Plus: nieuwe regels"), "\n".join(lines)))
    return out, nb


def welcome(now: dict, today: date | None = None) -> str:
    """The first message: what Plus is watching for you, with today's numbers."""
    today = today or date.today()
    lines = [tr("⭐ ZonTijd Plus alerts are on for your house. You'll hear when one of these moves:",
                "⭐ ZonTijd Plus-seintjes staan aan voor jouw huis. Je hoort het als een van deze verandert:")]
    ups = [u for u in now["upgrades"].values() if u["payback"]]
    if ups:
        top = min(ups, key=lambda u: u["payback"])
        lines.append(tr(f"🎯 Subsidies and upgrades: best now is {top['name']}, {yrs(top['payback'])} years "
                        f"after {eur(top['subsidy'])} subsidy.",
                        f"🎯 Subsidie en verbeteringen: nu het beste is {top['name']}, {yrs(top['payback'])} jaar "
                        f"na {eur(top['subsidy'])} subsidie."))
    if now.get("battery"):
        bt = now["battery"]
        pb = (yrs(bt["payback"]) + tr(" years", " jaar")) if bt["payback"] else tr("doesn't pay back", "verdient zich niet terug")
        lines.append(tr(f"🔋 Battery: {bt['name']} at {eur(bt['cost'])}, {pb}.",
                        f"🔋 Batterij: {bt['name']} voor {eur(bt['cost'])}, {pb}."))
    if now.get("switch"):
        sw = now["switch"]
        lines.append(tr(f"🔁 Contract: cheapest for you is {sw['best']}", f"🔁 Contract: het goedkoopst voor jou is {sw['best']}") +
                     (tr(f", {eur(sw['gain'])} a year less than yours.", f", {eur(sw['gain'])} per jaar minder dan het jouwe.")
                      if sw["gain"] > 0 else tr(", which is yours.", ", en dat heb je al.")))
    r, kwh, gas = now["rules"], now.get("import_kwh") or 0, now.get("gas_m3") or 0
    this, nxt = rules_for(today.year), rules_for(today.year + 1)
    if nxt != this and (kwh or gas):
        d = (nxt["elec_tax"] - this["elec_tax"]) * kwh + (nxt["gas_tax"] - this["gas_tax"]) * gas
        sign = "+" if d > 0 else "−"
        lines.append(tr(f"📜 Rules: energy tax next year power {rate(this['elec_tax'], 3)} → {rate(nxt['elec_tax'], 3)}/kWh, "
                        f"gas {rate(this['gas_tax'], 3)} → {rate(nxt['gas_tax'], 3)}/m³: {sign}{eur(abs(d))} a year for you.",
                        f"📜 Regels: energiebelasting volgend jaar stroom {rate(this['elec_tax'], 3)} → {rate(nxt['elec_tax'], 3)}/kWh, "
                        f"gas {rate(this['gas_tax'], 3)} → {rate(nxt['gas_tax'], 3)}/m³: {sign}{eur(abs(d))} per jaar voor jou."))
    elif "feed_in_fee" in r:
        lines.append(f"📜 Rules: energy tax {rate(r['elec_tax'])}/kWh, feed-in fee {rate(r['feed_in_fee'])}/kWh.")
    else:
        lines.append(tr(f"📜 Rules: energy tax {rate(r['elec_tax'])}/kWh.", f"📜 Regels: energiebelasting {rate(r['elec_tax'])}/kWh."))
    if web():
        lines.append(tr("On the 1st of each month: a short receipt of what Plus checked and found. Nothing to do.",
                        "Op de 1e van elke maand: een korte bon van wat Plus controleerde en vond. Je hoeft niets te doen."))
    else:
        lines.append("Plus a monthly “ZonTijd saved you” receipt on the 1st. Nothing to do.")
    return "\n".join(lines)


def run(state: dict, send, today: date | None = None, snap: dict | None = None) -> int:
    """The daily step. send(title, text). Returns how many messages went out; updates state."""
    today = today or date.today()
    now = snap or snapshot(today)
    sent = 0
    base = state.get("plus_base")
    if not base:
        send("ZonTijd Plus", welcome(now, today))
        state["plus_base"] = now
        sent += 1
    else:
        msgs, state["plus_base"] = changes(base, now)
        for title, text in msgs:
            send(title, text)
            sent += 1
    done = set(state.get("plus_news", []))
    for key, text in RULE_NEWS:
        if key not in done:
            if isinstance(text, dict):
                text = text["nl" if nl() else "en"]
            send(tr("ZonTijd Plus: rule change", "ZonTijd Plus: nieuwe regels"), text)
            done.add(key)
            sent += 1
    state["plus_news"] = sorted(done)
    state["plus_day"] = today.isoformat()
    return sent


def due(local: datetime, state: dict) -> bool:
    return (z.env_str("PLUS_ALERTS").lower() != "off" and local.hour >= CHECK_HOUR
            and state.get("plus_day") != local.date().isoformat())


# ---------------------------------------------------------------- monthly receipt

def receipt(year: int, month: int, prices: dict | None = None, tariff=None, ev: list | None = None,
            store: dict | None = None, dish: list | None = None) -> str:
    """'ZonTijd saved you €X in November', against the Plus price. Empty if nothing was logged."""
    import dashboard
    import feedback
    import monthly
    import weekly
    first = date(year, month, 1)
    last = (first + timedelta(days=32)).replace(day=1) - timedelta(days=1)
    start, end = monthly.month_bounds(year, month)
    if prices is None:
        prices = z.fetch_market_prices(start, end)
    tariff = tariff or z.tariff_from_env(first)
    ev = ev if ev is not None else weekly.ev_sessions_between(start, end)
    store = store if store is not None else feedback.load()
    dish = dish if dish is not None else dashboard.read_dish_runs()
    m = dashboard.month_savings(last, prices, tariff, ev, store, dish, months=1)[0]
    if not m["has_data"]:
        return ""
    bits = []
    if m["ev_kwh"]:
        car = eur(m["ev"]) if m["ev"] >= 10 else f"€{m['ev']:.2f}"     # Python 3.11 safe (Raspberry Pi OS)
        bits.append(f"car {car}")
    if m["laundry_days"]:
        bits.append(f"laundry €{m['laundry']:.2f}")
    if m["dish_runs"]:
        bits.append(f"dishwasher €{m['dish']:.2f}")
    times = m["total"] / PLUS_MONTH
    verdict = (f"{times:.1f}× what Plus would cost (€{PLUS_MONTH:.2f})" if times >= 1
               else f"less than Plus would cost (€{PLUS_MONTH:.2f}); free is enough this month")
    return (f"🧾 ZonTijd saved you €{m['total']:.2f} in {first:%B}" +
            (f" ({', '.join(bits)})" if bits else "") + f": {verdict}.")


# ---------------------------------------------------------------- nightly update

def update_due(local: datetime, state: dict) -> bool:
    return (z.env_str("AUTO_UPDATE").lower() != "off" and local.hour == UPDATE_HOUR
            and state.get("update_day") != local.date().isoformat())


def git_update(repo: str = REPO) -> bool:
    """git pull; True if new code arrived (the watcher should restart to use it)."""
    def head() -> str:
        return subprocess.run(["git", "-C", repo, "rev-parse", "HEAD"], capture_output=True, text=True,
                              timeout=30).stdout.strip()
    before = head()
    res = subprocess.run(["git", "-C", repo, "pull", "-q", "--ff-only"], capture_output=True, text=True, timeout=120)
    if res.returncode != 0:
        print(f"Auto-update failed: {res.stderr.strip()}", file=sys.stderr)
        return False
    return bool(before) and head() != before


def main(argv: list[str]) -> int:
    snap = snapshot()
    import json
    print(json.dumps(snap, indent=1, ensure_ascii=False))
    print()
    print(welcome(snap))
    m = date.today().replace(day=1) - timedelta(days=1)
    try:
        print(receipt(m.year, m.month) or "No receipt: nothing logged last month.")
    except Exception as exc:
        print(f"Receipt unavailable: {exc}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
