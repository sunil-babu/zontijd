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
# 2027: Belastingplan 2027 (energievergelijk.nl, 9 Dec 2026): power down, gas up.
RULES = {
    2026: {"elec_tax": 0.1108, "gas_tax": 0.7270},
    2027: {"elec_tax": 0.1065, "gas_tax": 0.7450},
}
# Rule news that changes no number in ZonTijd but matters for your choices. Sent once each.
RULE_NEWS = [
    ("2026-12-battery-tax",
     "🔋 From 1 Jan 2027 suppliers may stop charging energy tax twice on power a home battery stores "
     "and sends back to the grid (Rijksoverheid, 7 Dec 2026). Only matters if a battery trades with the "
     "grid; ZonTijd's battery check assumes it only stores your own solar, so your numbers don't change. "
     "Ask your supplier whether they apply it before buying a trading battery."),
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


def eur(x: float) -> str:
    return f"€{x:,.0f}"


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
            why.append(f"subsidy {eur(b['subsidy'])} → {eur(n['subsidy'])}")
        if n["cost"] < b["cost"] - MIN_SUBSIDY:
            why.append(f"price {eur(b['cost'])} → {eur(n['cost'])}")
        better = (n["payback"] is not None and (b["payback"] is None or b["payback"] - n["payback"] >= MIN_YEARS))
        if better or why:
            was = f"{b['payback']:.1f}" if b["payback"] else "never"
            now_pb = f"{n['payback']:.1f} years" if n["payback"] else "not at all"
            ok = " ✅ pays off within its life now" if n["pays_off"] and not b["pays_off"] else ""
            lines.append(f"🎯 {n['name']}: pays back in {now_pb} (was {was}){ok}"
                         + (f". Why: {', '.join(why)}." if why else ". Your own use changed it."))
            nb["upgrades"][key] = n
        elif n["payback"] is None or (b["payback"] is not None and n["payback"] > b["payback"]) \
                or n["subsidy"] < b["subsidy"]:
            nb["upgrades"][key] = n          # worse: start counting from here
    if lines:
        out.append(("ZonTijd Plus: subsidy and upgrades",
                    "\n".join(["Rechecked for your house:"] + lines +
                               ["Full check: python loonhet.py on the phone, or the dashboard. Always get a quote."])))

    # Battery
    b, n = base.get("battery"), now.get("battery")
    nb["battery"] = b or n
    if b and n:
        price_drop = b["cost"] - n["cost"] if b["name"] == n["name"] else 0
        faster = n["payback"] is not None and (b["payback"] is None or b["payback"] - n["payback"] >= MIN_YEARS)
        if faster or price_drop >= MIN_PRICE:
            bits = [f"🔋 Best battery for you: {n['name']} at {eur(n['cost'])}, saves ~{eur(n['saving'])} a year"]
            if n["payback"]:
                bits.append(f"pays back in {n['payback']:.1f} years (was "
                            f"{b['payback']:.1f})" if b["payback"] else f"pays back in {n['payback']:.1f} years (was never)")
            if price_drop >= MIN_PRICE:
                bits.append(f"price dropped {eur(price_drop)}")
            elif b["name"] != n["name"]:
                bits.append(f"before: {b['name']} at {eur(b['cost'])}")
            if n["pays_off"] and n["payback"] <= 8:
                bits.append("worth a serious look now")
            out.append(("ZonTijd Plus: battery", ", ".join(bits) + "."))
            nb["battery"] = n
        elif n["payback"] is None or (b["payback"] is not None and n["payback"] > b["payback"]):
            nb["battery"] = n

    # Cheaper contract
    b, n = base.get("switch"), now.get("switch")
    nb["switch"] = b or n
    if b and n:
        if n["gain"] >= 75 and (n["gain"] - max(b["gain"], 0) >= MIN_SWITCH or
                                (n["best_key"] != b["best_key"] and b["gain"] < 75)):
            out.append(("ZonTijd Plus: cheaper contract",
                        f"🔁 {n['best']} would now save you about {eur(n['gain'])} a year on your real usage "
                        f"(you pay ~{eur(n['current'])}). When you last heard it was {eur(max(b['gain'], 0))}"
                        f"{' with ' + b['best'] if b['best_key'] != n['best_key'] else ''}. "
                        "Details: python overstap.py on the phone. Check the offer before you sign."))
            nb["switch"] = n
        elif n["gain"] < b["gain"]:
            nb["switch"] = n

    # Rules: energy tax and your fees
    br, nr = base.get("rules") or {}, now.get("rules") or {}
    kwh_in = now.get("import_kwh") or base.get("import_kwh") or 0
    kwh_out = now.get("export_kwh") or base.get("export_kwh") or 0
    gas = now.get("gas_m3") or base.get("gas_m3") or 0
    use = {"elec_tax": ("energy tax on power", kwh_in, "kWh", +1), "gas_tax": ("energy tax on gas", gas, "m³", +1),
           "purchase_fee": ("your purchase fee", kwh_in, "kWh", +1), "feed_in_fee": ("your feed-in fee", kwh_out, "kWh", +1)}
    lines = []
    for k, (label, amount, unit, _) in use.items():
        if k not in br or k not in nr or abs(nr[k] - br[k]) < 0.0005:
            continue
        cost = (nr[k] - br[k]) * amount
        if amount and abs(cost) >= MIN_RULE_EUR:
            lines.append(f"📜 {label.capitalize()}: €{br[k]:.4f} → €{nr[k]:.4f} per {unit}. For your "
                         f"{amount:,.0f} {unit} a year that's {'+' if cost > 0 else '−'}{eur(abs(cost))} a year.")
    if lines:
        out.append(("ZonTijd Plus: rule change", "\n".join(lines)))
    return out, nb


def welcome(now: dict) -> str:
    """The first message: what Plus is watching for you, with today's numbers."""
    lines = ["⭐ ZonTijd Plus alerts are on for your house. You'll hear when one of these moves:"]
    ups = [u for u in now["upgrades"].values() if u["payback"]]
    if ups:
        top = min(ups, key=lambda u: u["payback"])
        lines.append(f"🎯 Subsidies and upgrades: best now is {top['name']}, {top['payback']:.1f} years "
                     f"after {eur(top['subsidy'])} subsidy.")
    if now.get("battery"):
        bt = now["battery"]
        pb = f"{bt['payback']:.1f} years" if bt["payback"] else "doesn't pay back"
        lines.append(f"🔋 Battery: {bt['name']} at {eur(bt['cost'])}, {pb}.")
    if now.get("switch"):
        s = now["switch"]
        lines.append(f"🔁 Contract: cheapest for you is {s['best']}" +
                     (f", {eur(s['gain'])} a year less than yours." if s["gain"] > 0 else ", which is yours."))
    r, kwh, gas = now["rules"], now.get("import_kwh") or 0, now.get("gas_m3") or 0
    this, nxt = rules_for(date.today().year), rules_for(date.today().year + 1)
    if nxt != this and (kwh or gas):
        d = (nxt["elec_tax"] - this["elec_tax"]) * kwh + (nxt["gas_tax"] - this["gas_tax"]) * gas
        lines.append(f"📜 Rules: energy tax next year power €{this['elec_tax']:.3f} → €{nxt['elec_tax']:.3f}/kWh, "
                     f"gas €{this['gas_tax']:.3f} → €{nxt['gas_tax']:.3f}/m³: {'+' if d > 0 else '−'}{eur(abs(d))} "
                     "a year for you.")
    else:
        lines.append(f"📜 Rules: energy tax €{r['elec_tax']:.4f}/kWh, feed-in fee €{r['feed_in_fee']:.4f}/kWh.")
    lines.append("Plus a monthly “ZonTijd saved you” receipt on the 1st. Nothing to do.")
    return "\n".join(lines)


def run(state: dict, send, today: date | None = None, snap: dict | None = None) -> int:
    """The daily step. send(title, text). Returns how many messages went out; updates state."""
    today = today or date.today()
    now = snap or snapshot(today)
    sent = 0
    base = state.get("plus_base")
    if not base:
        send("ZonTijd Plus", welcome(now))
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
            send("ZonTijd Plus: rule change", text)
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
        bits.append(f"car {eur(m['ev']) if m['ev'] >= 10 else f'€{m['ev']:.2f}'}")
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
