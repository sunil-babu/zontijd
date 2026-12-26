#!/usr/bin/env python3
"""ZonTijd Plus for website subscribers: the daily alert run, and the one-time setup.

How the self-service subscription works (nothing to do per customer):
  1. Someone pays on zontijd.nl/plus/ (Stripe Payment Link). Stripe sends them back to /plus/mijn/,
     which swaps the checkout id for a personal link at the Plus Worker (plus_worker.js, Cloudflare).
  2. On /rapport/ they load their meter file and tick "Add Plus alerts": the browser uploads a small
     year summary (an average day per month, sunny and grey; gas; contract) and their ntfy topic.
  3. Every morning GitHub Actions (plus.yml) runs `python plus_cloud.py`: it fetches the active
     subscribers from the Worker, reruns the Plus checks (plus.py: subsidies and upgrades, battery,
     cheaper contract, rule changes) on each summary and sends what moved to their ntfy topic.
     On the 1st of the month everyone gets a short receipt.
  4. Cancel, withdraw and "delete my data" are buttons on /plus/mijn/; when Stripe ends a
     subscription, the Worker deletes everything about that customer.

Plus Live customers run ZonTijd on their own phone or Raspberry Pi (see /plus/live/); their device
only asks the Worker whether the subscription is active (licence.py). Their data stays at home.

Off by default: no PLUS_API / PLUS_JOB_TOKEN = nothing happens.

  python plus_cloud.py              the daily run (needs PLUS_API and PLUS_JOB_TOKEN)
  python plus_cloud.py --dry        the same, but print instead of sending or saving
  python plus_cloud.py demo         print what a made-up subscriber would get
  python plus_cloud.py setup        one-time: Stripe products, links, portal, webhook + the Worker
                                    (run sh setup_plus.sh, which asks for the keys)
  python plus_cloud.py free-setup on|off   free daily tips: self sign-up on zontijd.nl (sh setup_free.sh)
  python plus_cloud.py gift-setup on|off   gift years: codes for zontijd.nl/cadeau/ (sh setup_gift.sh; codes: gift.py)
  python plus_cloud.py street-setup test|on|off   Straatdeal: zontijd.nl/straatdeal/ (sh setup_straatdeal.sh; offers: straatdeal.py)
"""

from __future__ import annotations

import contextlib
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta

import zontijd as z

UA = {"User-Agent": "zontijd-plus/1.0"}
HERE = os.path.dirname(os.path.abspath(__file__))
PRICES = {             # lookup key: (product, euro cents, interval)
    "plus_month": ("plus", 299, "month"), "plus_year": ("plus", 2900, "year"),
    "live_month": ("live", 499, "month"), "live_year": ("live", 4900, "year"),
}


# ---------------------------------------------------------------- summary → the hours the checks need

def check_summary(s: dict) -> bool:
    """Same rules as validSummary() in plus_worker.js (the job never trusts its input either)."""
    try:
        if s.get("v") != 1 or not 1 <= len(s["days"]) <= 36:
            return False
        for d in s["days"]:
            if not (1 <= int(d["m"]) <= 12 and 0 <= float(d["w"]) <= 31 and len(d["imp"]) == 24 and len(d["exp"]) == 24):
                return False
            if not all(0 <= float(x) <= 60 for x in d["imp"] + d["exp"]):
                return False
        c = s.get("contract")
        if c is not None:
            if not isinstance(c, dict) or set(c) - {"kind", "end", "bill"}:
                return False
            if c.get("kind", "unknown") not in ("fixed", "tou", "variable", "dynamic", "unknown"):
                return False
            for k in ("end", "bill"):
                if k in c:
                    date.fromisoformat(c[k])
        return True
    except (KeyError, TypeError, ValueError, AttributeError):
        return False


# ---------------------------------------------------------------- contract end and the yearly bill

def contract_alerts(state: dict, contract: dict | None, today: date, send) -> None:
    """Heads-ups from the contract check (zontijd.nl/contract/): 60 and 14 days before the contract
    (or its fixed price) ends, and a year after the bill a reminder to re-check the new yearly bill.
    Each once (state key contract_sent), so a new end date or bill starts fresh."""
    import plus
    if not contract:
        return
    sent = state.setdefault("contract_sent", [])
    link = "zontijd.nl/contract/"
    end = contract.get("end")
    if end:
        left = (date.fromisoformat(end) - today).days
        for when in (60, 14):
            key = f"end{when}:{end}"
            if 0 <= left <= when and key not in sent and not (when == 60 and left <= 14):
                sent.append(key)
                d = date.fromisoformat(end)
                send(plus.tr(f"Your energy contract ends in {left} days", f"Je energiecontract loopt over {left} dagen af"),
                     plus.tr(f"Your contract (or its fixed price) ends on {d:%d %b %Y}. Do nothing and it usually carries on at the "
                             f"supplier's variable rate, often more than new customers pay. Your comparison and ready-written email: {link}",
                             f"Je contract (of je vaste prijs) loopt af op {d.day}-{d.month}-{d.year}. Doe je niets, dan loopt het meestal door "
                             f"tegen het variabele tarief van je leverancier, vaak duurder dan wat nieuwe klanten betalen. "
                             f"Je vergelijking en je mail staan klaar: {link}"))
    bill = contract.get("bill")
    if bill:
        due = date.fromisoformat(bill) + timedelta(days=380)
        key = f"bill:{bill}"
        if today >= due and key not in sent and today <= due + timedelta(days=60):
            sent.append(key)
            send(plus.tr("Time for your yearly contract check", "Tijd voor je jaarlijkse contract-check"),
                 plus.tr(f"Your new yearly bill should be in. Upload it at {link}: in a minute you see whether your contract "
                         "still fits your usage, and your heads-ups move to the new end date.",
                         f"Je nieuwe jaarafrekening is er waarschijnlijk. Upload hem op {link}: in een minuut zie je of je contract "
                         "nog bij je verbruik past, en je seintjes schuiven mee naar de nieuwe einddatum."))
    state["contract_sent"] = sent[-12:]


# ---------------------------------------------------------------- the Bill Guard's monthly reminder

GUARD_EVERY = 28       # days after the last check


def check_guard(g) -> bool:
    """Same rules as validGuard() in plus_worker.js."""
    try:
        if set(g) - {"at", "to", "pay", "set", "balance"}:
            return False
        date.fromisoformat(g["at"])
        date.fromisoformat(g["to"])
        return 0 <= float(g["pay"]) <= 5000 and 0 <= float(g["set"]) <= 5000 and abs(float(g["balance"])) <= 50000
    except (KeyError, TypeError, ValueError):
        return False


def guard_alerts(state: dict, guard: dict | None, today: date, send) -> None:
    """Bill Guard (zontijd.nl/rekening/): four weeks after the last check, and then every four weeks until
    there is a new one, a reminder to check the meter with last time's outcome; and one when the bill
    year is over, to check the yearly bill itself."""
    import plus
    if not guard or not check_guard(guard):
        return
    link = "zontijd.nl/rekening/"
    end = date.fromisoformat(guard["to"])
    if today >= end + timedelta(days=21):              # the bill usually arrives within a few weeks
        if state.get("guard_bill") != guard["to"]:
            state["guard_bill"] = guard["to"]
            send(plus.tr("Is your yearly bill right?", "Klopt je jaarafrekening?"),
                 plus.tr(f"Your bill year ended on {end.day}-{end.month}-{end.year}, so the bill should be in. Compare it with your contract "
                         f"and your meter, and start a new bill year: {link}#jaar",
                         f"Je rekeningjaar eindigde op {end.day}-{end.month}-{end.year}, dus de afrekening is er waarschijnlijk. Leg hem naast "
                         f"je contract en je meter, en begin een nieuw rekeningjaar: {link}#jaar"))
        return
    last = max(guard["at"], state.get("guard_sent") or "")
    if today >= end or (today - date.fromisoformat(last)).days < GUARD_EVERY:
        return
    state["guard_sent"] = today.isoformat()
    b, pay, best = float(guard["balance"]), float(guard["pay"]), float(guard["set"])
    if abs(b) < 25:
        was = plus.tr("Last time you were on track.", "Vorige keer zat je goed.")
    elif b > 0:
        was = plus.tr(f"Last time you were heading for about {plus.eur(b)} extra to pay (you pay {plus.eur(pay)} a month, our advice was {plus.eur(best)}).",
                      f"Vorige keer koerste je af op ongeveer {plus.eur(b)} bijbetalen (je betaalt {plus.eur(pay)} per maand, ons advies was {plus.eur(best)}).")
    else:
        was = plus.tr(f"Last time you were heading for about {plus.eur(-b)} back.", f"Vorige keer koerste je af op ongeveer {plus.eur(-b)} terug.")
    send(plus.tr("Bill Guard: time for your monthly check", "Rekeningwacht: tijd voor je maandcheck"),
         was + " " + plus.tr(f"Fill in your meter or the usage from your supplier's app; it takes a minute: {link}",
                             f"Vul je meter in of het verbruik uit de app van je leverancier; het kost een minuut: {link}"))


def month_prices(m: int) -> list[float]:
    """Typical day-ahead price per hour of day for month m, scaled to MARKET_AVG like overstap.my_year."""
    import battery
    import overstap
    typ = battery.typical_prices(datetime(2027, m, 1, tzinfo=z.TZ), 1)
    vals = [typ[k] for k in sorted(typ)]
    k = z.env_float("MARKET_AVG", overstap.MARKET_AVG) / (sum(vals) / len(vals))
    return [p * k for p in vals]


def hours_of(summary: dict) -> list[tuple]:
    """[(import, export, market, weight, hour of day)] for every hour of every summary day."""
    out = []
    for d in summary["days"]:
        prices = month_prices(int(d["m"]))
        out += [(float(d["imp"][h]), float(d["exp"][h]), prices[h], float(d["w"]), h) for h in range(24)]
    return out


def usage_of(summary: dict) -> dict:
    """A whole 2027 calendar of hourly (import, export): each month's days filled with its summary days
    in proportion to their weight, so the battery check replays every month as 'real'."""
    out: dict = {}
    for m in range(1, 13):
        days = [d for d in summary["days"] if int(d["m"]) == m and float(d["w"]) > 0]
        if not days:
            continue
        first = date(2027, m, 1)
        ndays = ((first + timedelta(days=32)).replace(day=1) - first).days
        total = sum(float(d["w"]) for d in days)
        plan: list = []
        for d in days:
            plan += [d] * max(1, round(float(d["w"]) / total * ndays))
        plan = (plan + [days[-1]] * ndays)[:ndays]
        for i, d in enumerate(plan):
            start = datetime(2027, m, i + 1, tzinfo=z.TZ)
            for h in range(24):
                out[start + timedelta(hours=h)] = (float(d["imp"][h]), float(d["exp"][h]))
    return out


# ---------------------------------------------------------------- the subscriber's contract

def typical_fixed():
    import overstap
    fixed = sorted((o for o in overstap.OFFERS if o.kind == "fixed1"), key=lambda o: o.kwh)
    return fixed[len(fixed) // 2]


def own_cost(c: dict, hours: list[tuple], gas_m3: float) -> dict:
    """Year cost of the subscriber's own rates (same rules as ownOffer/currentCost in report.js)."""
    import overstap
    t = c.get("type") or "fixed"
    lo_from = c.get("lowFrom") if c.get("lowFrom") is not None else 23
    lo_to = c.get("lowTo") if c.get("lowTo") is not None else 7

    def low(h: int) -> bool:
        return lo_from <= h < lo_to if lo_from < lo_to else (h >= lo_from or h < lo_to)
    feed = c.get("feed") if c.get("feed") is not None else (0.0 if t == "dynamic" else 0.01)
    markup = c.get("markup") if c.get("markup") is not None else 0.02

    def buy(m: float, h: int) -> float:
        if t == "dynamic":
            return m * 1.21 + overstap.ENERGY_TAX_KWH + markup
        if t == "tou":
            return float(c["low"] if low(h) else c["high"])
        return float(c["kwh"])

    def sell(m: float, h: int) -> float:
        return m * 1.21 + feed if t == "dynamic" else feed
    elec = sum(w * (i * buy(m, h) - e * sell(m, h)) for i, e, m, w, h in hours)
    gas_price = c.get("gas") if (c.get("gas") or 0) > 0 else typical_fixed().gas
    gas = gas_m3 * gas_price if gas_m3 > 0 else 0.0
    fees = 12 * (c["fees"] if c.get("fees") is not None else overstap.FEE_GUESS * (2 if gas_m3 > 0 else 1))
    return {"total": elec + gas + fees, "gas_price": gas_price,
            "elec_price": buy(0.11, 18) if t != "tou" else 0.6 * float(c["high"]) + 0.4 * float(c["low"])}


def valid_own(c) -> bool:
    if not isinstance(c, dict):
        return False
    t = c.get("type") or "fixed"
    if t == "tou":
        return (c.get("low") or 0) > 0 and (c.get("high") or 0) > 0
    return t == "dynamic" or (c.get("kwh") or 0) > 0


# ---------------------------------------------------------------- today's Plus numbers for one subscriber

@contextlib.contextmanager
def subscriber_env(sub: dict):
    """Language and 'web' mode for plus.py/loonhet.py, for one subscriber; restored afterwards."""
    want = {"LANGUAGE": "en" if sub.get("lang") == "en" else "nl", "PLUS_WHERE": "web"}
    old = {k: os.environ.get(k) for k in want}
    os.environ.update(want)
    try:
        yield
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def snapshot_for(summary: dict, today: date) -> dict:
    import battery
    import loonhet
    import overstap
    import plus
    hours = hours_of(summary)
    gas = float(summary.get("gasM3") or 0)
    cur = summary.get("current")
    flat = [(i, e, m, w) for i, e, m, w, _ in hours]
    c = overstap.compare(flat, gas, cur if isinstance(cur, str) else "")
    if valid_own(cur):
        own = own_cost(cur, hours, gas)
        c["current"] = {"offer": overstap.Offer("own", "", "fixed1", 0, 0, own["gas_price"], None, None), "total": own["total"]}
        gas_price, elec_price = own["gas_price"], own["elec_price"]
    else:
        if not c["current"]:                               # "don't know": a typical fixed contract
            mid = typical_fixed()
            c["current"] = next(r for r in c["rows"] if r["offer"].key == mid.key)
        o = c["current"]["offer"]
        gas_price, elec_price = overstap.gas_price(o), overstap.buy(o, 0.11)
    year = {"import": sum(i * w for i, _, _, w in flat), "export": sum(e * w for _, e, _, w in flat)}

    upgrades = None
    if gas > 0:
        inp = loonhet.Inputs(gas_m3=gas, gas_src="bill", gas_days=0, gas_price=gas_price,
                             gas_fixed=z.env_float("GAS_FIXED", 362.45), elec_price=elec_price,
                             house_m2=float(summary.get("house_m2") or 120), insulated=set(summary.get("insulated") or []))
        upgrades = loonhet.check(today, inp=inp, with_battery=False)
    else:
        upgrades = {"heating": [], "insulation": [], "power": [], "inputs": None}
    # Battery: replayed on a dynamic contract (where a battery earns most), like the report.
    yr = battery.yearly(usage_of(summary), {}, 1.0, z.tariff_from_env(date(2027, 2, 1)), battery.catalogue())
    if yr and yr.get("results"):
        ok = [r for r in yr["results"] if r.get("payback")]
        top = min(ok, key=lambda r: r["payback"]) if ok else max(yr["results"], key=lambda r: r["saving"])
        b = top["battery"]
        upgrades["power"].insert(0, loonhet.result("battery", b.name, b.price, 0.0,
                                                   max(0.0, top["saving"]), b.life_years))
    snap = plus.snapshot(today, upgrades=upgrades if upgrades.get("inputs") or upgrades["power"] else {}, switch=(year, None, c))
    if gas <= 0:
        snap.pop("gas_m3", None)
    if snap.get("switch") and plus.nl():
        best = next(r["offer"] for r in c["rows"] if r["offer"].key == snap["switch"]["best_key"])
        kind = {"fixed1": "vast 1 jaar", "fixed3": "vast 3 jaar", "variable": "variabel", "dynamic": "dynamisch"}[best.kind]
        snap["switch"]["best"] = f"{best.supplier} {kind}"
    # Purchase and feed-in fees in plus.snapshot are the phone owner's own contract: not for subscribers.
    snap["rules"] = {k: v for k, v in snap["rules"].items() if k in ("elec_tax", "gas_tax")}
    return snap


def receipt(state: dict, snap: dict, month: date, plan: str, started: int | None, once: bool = False,
            gift: bool = False) -> str:
    """The 1st-of-month note: what Plus checked and found last month, next to what it cost."""
    import plus
    key = month.strftime("%Y-%m")
    alerts = (state.get("alerts") or {}).get(key, 0)
    first = month.replace(day=1)
    last = (first + timedelta(days=32)).replace(day=1) - timedelta(days=1)
    begin = max(first, datetime.fromtimestamp(started, z.TZ).date()) if started else first
    days = max(0, (last - begin).days + 1)
    fee = plus.PLUS_MONTH if plan != "live" else 4.99
    names = (["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober",
              "november", "december"] if plus.nl() else
             ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
              "November", "December"])
    mname = names[month.month - 1]
    lines = [plus.tr(f"🧾 ZonTijd Plus in {mname}: {days} daily checks of your house, {alerts} alert{'s' if alerts != 1 else ''}.",
                     f"🧾 ZonTijd Plus in {mname}: {days} dagelijkse checks van je huis, {alerts} seintje{'s' if alerts != 1 else ''}.")]
    open_now = []
    sw = snap.get("switch")
    if sw and sw["gain"] >= 75:
        open_now.append(plus.tr(f"switching to {sw['best']} (~{plus.eur(sw['gain'])} a year)",
                                f"overstappen naar {sw['best']} (~{plus.eur(sw['gain'])} per jaar)"))
    bt = snap.get("battery")
    if bt and bt.get("pays_off") and bt.get("payback") and bt["payback"] <= 10:
        open_now.append(plus.tr(f"{bt['name']} (back in {plus.yrs(bt['payback'])} years)",
                                f"{bt['name']} (terug in {plus.yrs(bt['payback'])} jaar)"))
    ups = [u for u in (snap.get("upgrades") or {}).values() if u.get("pays_off") and u.get("payback")]
    if ups:
        u = min(ups, key=lambda x: x["payback"])
        open_now.append(plus.tr(f"{u['name']} (back in {plus.yrs(u['payback'])} years)",
                                f"{u['name']} (terug in {plus.yrs(u['payback'])} jaar)"))
    if open_now:
        lines.append(plus.tr("Open to you now: ", "Wat nu voor je openstaat: ") + "; ".join(open_now) + ".")
    else:
        lines.append(plus.tr("Nothing worth acting on right now; Plus keeps watching.",
                             "Nu niets dat de moeite loont; Plus blijft opletten."))
    if gift:                                           # somebody else gave it: nothing was paid here
        lines.append(plus.tr("Your gift year ends by itself. Everything about it: zontijd.nl/plus/mijn/",
                             "Je cadeaujaar loopt vanzelf af. Alles erover: zontijd.nl/plus/mijn/"))
        return "\n".join(lines)
    if once:                                           # a year pass: paid once, nothing this month
        lines.append(plus.tr("Your year is paid; it ends by itself. Everything about it: zontijd.nl/plus/mijn/",
                             "Je jaar is betaald en loopt vanzelf af. Alles erover: zontijd.nl/plus/mijn/"))
        return "\n".join(lines)
    lines.append(plus.tr(f"Plus cost you €{fee:.2f}. Stop or change any time: zontijd.nl/plus/mijn/",
                         f"Plus kostte je €{fee:.2f}".replace(".", ",") + ". Stoppen of wijzigen kan altijd: zontijd.nl/plus/mijn/"))
    return "\n".join(lines)


def run_one(sub: dict, today: date, send) -> tuple[dict, int]:
    """Plus for one subscriber. Returns (new state, messages sent). send(title, text)."""
    import plus
    state = json.loads(json.dumps(sub.get("state") or {}))
    with subscriber_env(sub):
        snap = snapshot_for(sub["summary"], today)
        sent_box = [0]
        month = today.strftime("%Y-%m")

        def counted(title, text):
            send(title, text)
            sent_box[0] += 1
        first_time = not state.get("plus_base")
        plus.run(state, counted, today, snap)
        contract_alerts(state, sub["summary"].get("contract"), today, counted)
        guard_alerts(state, sub.get("guard"), today, counted)
        if not first_time and sent_box[0]:
            state.setdefault("alerts", {})[month] = state.get("alerts", {}).get(month, 0) + sent_box[0]
        prev = today.replace(day=1) - timedelta(days=1)
        if not first_time and state.get("receipt") != prev.strftime("%Y-%m"):
            state["receipt"] = prev.strftime("%Y-%m")
            counted("ZonTijd Plus", receipt(state, snap, prev, sub.get("plan", "plus"), sub.get("started"),
                                            bool(sub.get("once")), bool(sub.get("gift"))))
        if first_time:
            state["receipt"] = prev.strftime("%Y-%m")      # first receipt next month, not for a month they weren't in
        state["alerts"] = {k: v for k, v in (state.get("alerts") or {}).items() if k >= (today - timedelta(days=95)).strftime("%Y-%m")}
    return state, sent_box[0]


# ---------------------------------------------------------------- talking to the Worker and ntfy

def api(base: str, token: str, method: str, path: str, body=None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method, headers={
        **UA, "Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b"{}")


def send_ntfy(topic: str, title: str, text: str) -> None:
    """JSON publish, so titles and text may hold any character."""
    server = os.environ.get("NTFY_SERVER", "https://ntfy.sh").rstrip("/")
    headers = {**UA, "Content-Type": "application/json"}
    if os.environ.get("NTFY_TOKEN"):               # a paid ntfy plan, once there are hundreds of subscribers
        headers["Authorization"] = f"Bearer {os.environ['NTFY_TOKEN']}"
    body = {"topic": topic, "title": title, "message": text, "tags": ["star"], "click": "https://zontijd.nl/plus/mijn/"}
    req = urllib.request.Request(server + "/", data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    urllib.request.urlopen(req, timeout=30).read()


def send_mail(base: str, token: str, to: str, title: str, text: str, lang: str) -> bool:
    """Email alert through the Worker (it adds the unsubscribe link and skips unsubscribed addresses)."""
    try:
        r = api(base, token, "POST", "/api/mail", {"to": to, "subject": title, "text": text, "lang": lang})
        return bool(r.get("sent"))
    except urllib.error.HTTPError:          # mail not set up (503) or a hiccup: ntfy/next day still work
        return False


def strip_day(state: dict) -> dict:
    """The state without what changes every day anyway (today's date), to see if a save is needed."""
    out = {k: v for k, v in state.items() if k != "plus_day"}
    if isinstance(out.get("plus_base"), dict):
        out["plus_base"] = {k: v for k, v in out["plus_base"].items() if k != "date"}
    return out


def daily(base: str, token: str, today: date | None = None, dry: bool = False, log=print) -> dict:
    """Run Plus for every active subscriber. Prints counts only: GitHub logs of a public repo are public."""
    today = today or datetime.now(z.TZ).date()
    totals = {"subscribers": 0, "messages": 0, "saved": 0, "failed": 0}
    cursor = None
    while True:
        page = api(base, token, "GET", "/api/job/subscribers" + (f"?cursor={urllib.parse.quote(cursor)}" if cursor else ""))
        for sub in page.get("subs", []):
            totals["subscribers"] += 1
            if not check_summary(sub.get("summary") or {}):
                totals["failed"] += 1
                continue

            def send(title, text, topic=sub["topic"], alerts=sub.get("alerts") or "ntfy", email=sub.get("email") or "",
                     lang=sub.get("lang") or "nl"):
                if dry:
                    log(f"--- {title}\n{text}")
                    return
                if alerts in ("ntfy", "both") or not email:       # no address = never lose the alert
                    send_ntfy(topic, title, text)
                if alerts in ("email", "both") and email:
                    send_mail(base, token, email, title, text, lang)
            try:
                new, n = run_one(sub, today, send)
            except Exception as exc:               # one bad subscriber must not stop the rest
                totals["failed"] += 1
                print(f"Subscriber {totals['subscribers']} skipped: {type(exc).__name__}", file=sys.stderr)
                continue
            totals["messages"] += n
            # Only write when something a later run needs changed (the free KV plan allows 1,000 writes a day).
            if strip_day(new) != strip_day(sub.get("state") or {}):
                if not dry:
                    api(base, token, "POST", "/api/job/state", {"sid": sub["sid"], "state": new})
                totals["saved"] += 1
        cursor = page.get("cursor")
        if not cursor:
            break
    return totals


# ---------------------------------------------------------------- a made-up subscriber (for trying it out)

def demo_summary() -> dict:
    """About 3,300 kWh bought, 2,100 kWh sent back, 900 m³ gas, a fixed contract."""
    import battery
    import selfuse
    days = []
    for m in range(1, 13):
        ndays = ((date(2027, m, 1) + timedelta(days=32)).replace(day=1) - date(2027, m, 1)).days
        profile = [0.25] * 7 + [0.45, 0.4, 0.3, 0.3, 0.35, 0.35, 0.3, 0.3, 0.35, 0.5, 0.8, 0.9, 0.85, 0.7, 0.55, 0.4, 0.3]
        u = battery.typical_month(m, profile, 3900)
        rows = sorted(u.items())
        for k, w in ((0, ndays / 2), (1, ndays / 2)):
            day = rows[k * 24:(k + 1) * 24]
            days.append({"m": m, "w": w, "imp": [round(v[0], 3) for _, v in day], "exp": [round(v[1], 3) for _, v in day]})
    _ = selfuse
    return {"v": 1, "days": days, "gasM3": 900, "current": "unknown", "house_m2": 110}


# ---------------------------------------------------------------- one-time setup (Creem or Stripe + Cloudflare)

CONFIG = os.path.expanduser("~/.zontijd-plus")
WORKER = "zontijd-plus"
KV_TITLE = "zontijd-plus"
EVENTS = ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated",
          "customer.subscription.deleted"]


def stripe_call(key: str, method: str, path: str, params: list[tuple[str, str]] | None = None) -> dict:
    data = urllib.parse.urlencode(params or []).encode() if method != "GET" else None
    url = "https://api.stripe.com/v1" + path + (("?" + urllib.parse.urlencode(params)) if method == "GET" and params else "")
    req = urllib.request.Request(url, data=data, method=method, headers={
        **UA, "Authorization": f"Bearer {key}", "Stripe-Version": "2024-06-20"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as exc:
        try:
            msg = json.loads(exc.read()).get("error", {}).get("message", "")
        except ValueError:
            msg = ""
        raise SystemExit(f"Stripe said: {msg or exc.code}") from None


def stripe_setup(key: str, site: str, worker_url: str, cfg: dict) -> dict:
    """Products, the four prices, payment links, the customer portal and the webhook. Safe to run again."""
    mode = "live" if "_live_" in key else "test"
    texts = {
        "plus": ("ZonTijd Plus", "Seintjes voor jouw huis: subsidie, goedkoper contract, batterijprijs, nieuwe regels, en een "
                 "maandbon. Maandelijks opzegbaar. Binnen 14 dagen herroepen = volledig geld terug."),
        "live": ("ZonTijd Plus Live", "Alles van Plus, plus live dashboard en zon-over-seintjes vanaf je eigen P1-lezer, op je "
                 "eigen telefoon of Raspberry Pi. Maandelijks opzegbaar. Binnen 14 dagen herroepen = volledig geld terug."),
    }
    found = stripe_call(key, "GET", "/prices", [("lookup_keys[]", k) for k in PRICES] + [("limit", "10")]).get("data", [])
    prices = {p["lookup_key"]: p for p in found if p.get("active")}
    products = {}
    for lk, (prod, cents, interval) in PRICES.items():
        p = prices.get(lk)
        if p and p["unit_amount"] == cents:
            products[prod] = p["product"]
            continue
        if prod not in products:
            name, desc = texts[prod]
            products[prod] = (p or {}).get("product") or stripe_call(key, "POST", "/products", [
                ("name", name), ("description", desc), ("metadata[zontijd]", prod)])["id"]
        prices[lk] = stripe_call(key, "POST", "/prices", [
            ("product", products[prod]), ("currency", "eur"), ("unit_amount", str(cents)),
            ("recurring[interval]", interval), ("lookup_key", lk), ("transfer_lookup_key", "true"),
            ("tax_behavior", "inclusive"), ("metadata[zontijd]", lk)])
        print(f"   price {lk}: €{cents / 100:.2f} a {interval}")
    back = f"{site}/plus/mijn/?session_id={{CHECKOUT_SESSION_ID}}"
    links = {}
    old = cfg.get("links_" + mode)
    old = json.loads(old) if old else {}
    existing = {pl["id"]: pl for pl in stripe_call(key, "GET", "/payment_links", [("limit", "100"), ("active", "true")]).get("data", [])}
    for lk in PRICES:
        prev = old.get(lk)
        if prev and prev.get("id") in existing and prev.get("price") == prices[lk]["id"]:
            links[lk] = prev
            continue
        if prev and prev.get("id") in existing:
            stripe_call(key, "POST", f"/payment_links/{prev['id']}", [("active", "false")])
        pl = stripe_call(key, "POST", "/payment_links", [
            ("line_items[0][price]", prices[lk]["id"]), ("line_items[0][quantity]", "1"),
            ("after_completion[type]", "redirect"), ("after_completion[redirect][url]", back),
            ("allow_promotion_codes", "true"), ("metadata[zontijd]", lk),
            ("custom_text[submit][message]", "Plus start direct. Binnen 14 dagen herroepen via zontijd.nl/plus/mijn/ = volledig "
                                             "geld terug. Daarna opzegbaar per maand of jaar. / Starts now; withdraw within 14 "
                                             "days for a full refund, then cancel any month or year.")])
        links[lk] = {"id": pl["id"], "url": pl["url"], "price": prices[lk]["id"]}
        print(f"   payment link {lk}: {pl['url']}")
    portal = cfg.get("portal_" + mode) or stripe_call(key, "POST", "/billing_portal/configurations", [
        ("business_profile[privacy_policy_url]", f"{site}/privacy/"),
        ("business_profile[terms_of_service_url]", f"{site}/voorwaarden/"),
        ("default_return_url", f"{site}/plus/mijn/"),
        ("features[subscription_cancel][enabled]", "true"), ("features[subscription_cancel][mode]", "at_period_end"),
        ("features[payment_method_update][enabled]", "true"), ("features[invoice_history][enabled]", "true"),
        ("features[customer_update][enabled]", "true"), ("features[customer_update][allowed_updates][]", "email"),
        ("metadata[zontijd]", "portal")])["id"]
    hook_url = worker_url.rstrip("/") + "/stripe"
    for wh in stripe_call(key, "GET", "/webhook_endpoints", [("limit", "100")]).get("data", []):
        if wh.get("url") == hook_url:      # its secret can't be read back, so make a fresh one
            stripe_call(key, "DELETE", f"/webhook_endpoints/{wh['id']}")
    wh = stripe_call(key, "POST", "/webhook_endpoints", [("url", hook_url), ("api_version", "2024-06-20"),
                                                         ("description", "ZonTijd Plus")] +
                     [("enabled_events[]", e) for e in EVENTS])
    return {"mode": mode, "links": links, "portal": portal, "webhook_secret": wh["secret"]}


def deploy(token: str, account: str, kv: str, secrets_: dict, plain: dict) -> None:
    import cloud
    with open(os.path.join(HERE, "plus_worker.js"), "rb") as fh:
        script = fh.read()
    bindings = [{"type": "kv_namespace", "name": "PLUS", "namespace_id": kv}]
    bindings += [{"type": "secret_text", "name": k, "text": v} for k, v in secrets_.items() if v]
    bindings += [{"type": "plain_text", "name": k, "text": v} for k, v in plain.items() if v]
    # keep_bindings: the free sign-ups database and its switch (setup_free.sh), the mail token (setup_mail.sh)
    meta = {"main_module": "worker.js", "compatibility_date": "2024-09-23", "bindings": bindings,
            "keep_bindings": ["d1", "secret_text"]}
    body, ctype = cloud.multipart([("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
                                   ("worker.js", "worker.js", "application/javascript+module", script)])
    cloud.call(token, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}", body, ctype)
    cloud.call(token, "POST", f"/accounts/{account}/workers/scripts/{WORKER}/subdomain",
               {"enabled": True, "previews_enabled": False})


def setup() -> int:
    import getpass
    import secrets
    import cloud
    cfg = cloud.load_config(CONFIG) or {}
    if os.path.exists(CONFIG):
        with open(CONFIG, encoding="utf-8") as fh:
            cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    print("ZonTijd Plus setup. Keys are typed hidden and kept only in Cloudflare and ~/.zontijd-plus.")
    cf = getpass.getpass("1/3 Cloudflare API token ('Edit Cloudflare Workers'), Enter = the saved one: ").strip() or cfg.get("cf", "")
    sk = getpass.getpass("2/3 Creem API key (creem_test_... to try, creem_... to sell),\n"
                         "    or a Stripe secret key (sk_test_/sk_live_): ").strip()
    use_creem = sk.startswith("creem_")
    if not cf or not (use_creem or sk.startswith(("sk_test_", "sk_live_", "rk_test_", "rk_live_"))):
        print("   Need both: a Cloudflare token and a Creem key (creem_...) or Stripe key (sk_test_/sk_live_).")
        return 1
    rs = getpass.getpass("3/3 Resend API key, for the personal link and email alerts (Enter = the saved one / skip): ").strip() \
        or cfg.get("resend", "")
    site = os.environ.get("PLUS_SITE", cfg.get("site", "https://zontijd.nl")).rstrip("/")
    mail_from = cfg.get("mail_from") or os.environ.get("MAIL_FROM", "ZonTijd <plus@zontijd.nl>")
    print("Cloudflare ...")
    account = cloud.find_account(cf)
    old_title, cloud.KV_TITLE = cloud.KV_TITLE, KV_TITLE
    try:
        kv = cloud.find_or_create_kv(cf, account)
    finally:
        cloud.KV_TITLE = old_title
    sub = cloud.workers_subdomain(cf, account)
    url = f"https://{WORKER}.{sub}.workers.dev"
    job = cfg.get("job") or secrets.token_urlsafe(32)
    if use_creem:
        import creem_setup
        print("Creem ...")
        st = creem_setup.plus(sk, site)
        public = st["links"]
        print(f"In Creem ({st['mode']} mode): Developers > Webhooks > Add webhook, URL:")
        print(f"  {url}/creem")
        whs = getpass.getpass("   Paste its signing secret here: ").strip()
        if not whs:
            print("   Need the webhook secret, otherwise payments can't reach the Worker.")
            return 1
        owner = input(f"   ntfy topic for refunds to do by hand (Enter = {cfg.get('owner_topic') or 'skip'}): ").strip() \
            or cfg.get("owner_topic", "")
        print("Worker ...")
        deploy(cf, account, kv, {"CREEM_KEY": sk, "CREEM_WEBHOOK_SECRET": whs, "JOB_TOKEN": job, "RESEND_KEY": rs,
                                 "MAIL_TOKEN": cfg.get("mail_token", "") if rs else ""},
               {"SITE": site, "CREEM_MODE": st["mode"], "LINKS": json.dumps(public), "MODE": st["mode"],
                "PRODUCTS": json.dumps(st["products"]), "OWNER_TOPIC": owner, "MAIL_FROM": mail_from if rs else ""})
        cfg.update({"links_creem_" + st["mode"]: json.dumps(public), "owner_topic": owner})
    else:
        print("Stripe ...")
        st = stripe_setup(sk, site, url, cfg)
        public = {k: v["url"] for k, v in st["links"].items()}
        print("Worker ...")
        deploy(cf, account, kv, {"STRIPE_SECRET": sk, "STRIPE_WEBHOOK_SECRET": st["webhook_secret"], "JOB_TOKEN": job,
                                 "RESEND_KEY": rs, "MAIL_TOKEN": cfg.get("mail_token", "") if rs else ""},
               {"SITE": site, "PORTAL_CONFIG": st["portal"], "LINKS": json.dumps(public), "MODE": st["mode"],
                "MAIL_FROM": mail_from if rs else ""})
        cfg.update({"links_" + st["mode"]: json.dumps(st["links"]), "portal_" + st["mode"]: st["portal"]})
    cfg.update({"cf": cf, "account": account, "kv": kv, "url": url, "job": job, "site": site, "resend": rs,
                "mail_from": mail_from})
    cloud.save_config(cfg, CONFIG)
    print()
    print(f"Done ({st['mode']} mode). Now in GitHub, repo zontijd, Settings > Secrets and variables > Actions:")
    print(f"  Variables tab, New variable   PLUS_API = {url}")
    print("  Secrets tab, New secret        PLUS_JOB_TOKEN = (shown below; long-press to copy)")
    print(job)
    print("Then run the 'Demo page' workflow once, so the site shows the buttons.")
    if os.path.exists(os.path.expanduser("~/.zontijd-backup")):
        print("And once: sh ~/zontijd/setup_backup.sh  (so Devices sees who has Plus)")
    if st["mode"] == "test":
        print("Test mode: the buttons only show on zontijd.nl/plus/?test . Pay with card "
              + ("4111 1111 1111 1111." if use_creem else "4242 4242 4242 4242."))
        print("When it works, run this again with a live key to sell for real.")
    return 0


def mail_setup() -> int:
    """Email alerts only (works before Plus is for sale): the Worker with Resend, a MAIL_TOKEN for the
    daily jobs, and the unsubscribe page. Keeps every key a Plus setup already put there."""
    import getpass
    import secrets
    import cloud
    cfg = {}
    if os.path.exists(CONFIG):
        with open(CONFIG, encoding="utf-8") as fh:
            cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    print("ZonTijd email alerts setup. Keys are typed hidden and kept only in Cloudflare and ~/.zontijd-plus.")
    cf = getpass.getpass("1/2 Cloudflare API token ('Edit Cloudflare Workers'), Enter = the saved one: ").strip() or cfg.get("cf", "")
    rs = getpass.getpass("2/2 Resend API key (re_..., domain zontijd.nl verified), Enter = the saved one: ").strip() \
        or cfg.get("resend", "")
    if not cf or not rs.startswith("re_"):
        print("   Need both: a Cloudflare token and a Resend key (starts with re_).")
        return 1
    mail_from = cfg.get("mail_from") or os.environ.get("MAIL_FROM", "ZonTijd <plus@zontijd.nl>")
    print("Cloudflare ...")
    account = cloud.find_account(cf)
    old_title, cloud.KV_TITLE = cloud.KV_TITLE, KV_TITLE
    try:
        kv = cloud.find_or_create_kv(cf, account)
    finally:
        cloud.KV_TITLE = old_title
    url = f"https://{WORKER}.{cloud.workers_subdomain(cf, account)}.workers.dev"
    token = cfg.get("mail_token") or secrets.token_urlsafe(32)
    with open(os.path.join(HERE, "plus_worker.js"), "rb") as fh:
        script = fh.read()
    # New code, same keys: keep_bindings leaves the Plus payment keys alone if they are there.
    meta = {"main_module": "worker.js", "compatibility_date": "2024-09-23",
            "bindings": [{"type": "kv_namespace", "name": "PLUS", "namespace_id": kv}],
            "keep_bindings": ["secret_text", "plain_text", "d1"]}     # d1 = the free sign-ups (setup_free.sh)
    body, ctype = cloud.multipart([("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
                                   ("worker.js", "worker.js", "application/javascript+module", script)])
    cloud.call(cf, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}", body, ctype)
    for name, value in (("RESEND_KEY", rs), ("MAIL_TOKEN", token), ("MAIL_FROM", mail_from)):
        try:
            cloud.call(cf, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}/secrets",
                       {"name": name, "text": value, "type": "secret_text"})
        except cloud.CloudError as exc:      # MAIL_FROM already set by the Plus setup: keep that one
            print(f"   {name}: kept the existing one ({exc})")
    cloud.call(cf, "POST", f"/accounts/{account}/workers/scripts/{WORKER}/subdomain",
               {"enabled": True, "previews_enabled": False})
    cfg.update({"cf": cf, "account": account, "kv": kv, "url": url, "resend": rs, "mail_token": token,
                "mail_from": mail_from})
    cloud.save_config(cfg, CONFIG)
    print()
    print("Done. In GitHub, repo zontijd-vrienden (and zontijd), Settings > Secrets and variables > Actions:")
    print(f"  Variables tab:  MAIL_API = {url}")
    print("  Secrets tab:    MAIL_TOKEN = (below; long-press to copy)")
    print(token)
    print("Then friends who chose email get the daily plan by mail.")
    return 0


FREE_DB = "zontijd-free"


def free_schema() -> list[str]:
    return worker_schema("FREE_SCHEMA")


def gift_schema() -> list[str]:
    return worker_schema("GIFT_SCHEMA")


def street_schema() -> list[str]:
    return worker_schema("STREET_SCHEMA")


def worker_schema(name: str) -> list[str]:
    """The CREATE statements, read from plus_worker.js so the two can't drift apart."""
    import re
    with open(os.path.join(HERE, "plus_worker.js"), encoding="utf-8") as fh:
        js = fh.read()
    block = re.search(rf"export const {name} = \[(.*?)\];", js, re.S).group(1)
    return re.findall(r'"(CREATE [^"]+)"', block)


def free_db(cf: str, account: str) -> tuple[str, str]:
    """(database id, where it lives): a D1 database in Cloudflare's EU jurisdiction, with its tables."""
    import cloud
    listed = cloud.call(cf, "GET", f"/accounts/{account}/d1/database?name={FREE_DB}&per_page=100").get("result") or []
    found = next((d for d in listed if d.get("name") == FREE_DB), None)
    if found:
        db, where = found["uuid"], found.get("jurisdiction") or found.get("running_in_region") or "?"
    else:
        db = cloud.call(cf, "POST", f"/accounts/{account}/d1/database", {"name": FREE_DB, "jurisdiction": "eu"})["result"]["uuid"]
        where = "eu"
    for sql in free_schema():
        cloud.call(cf, "POST", f"/accounts/{account}/d1/database/{db}/query", {"sql": sql})
    return db, where


def free_setup(switch: str) -> int:
    """Free daily tips: puts the newest Worker code live and switches self sign-up on or off
    (Worker secret FREE). Uses the keys setup_mail.sh saved in ~/.zontijd-plus; asks nothing else.
    Off again = sign-up and the daily list return 503; nobody's data is removed."""
    import cloud
    if switch not in ("on", "off"):
        print("Usage: sh setup_free.sh on   (or: off)")
        return 1
    cfg = {}
    if os.path.exists(CONFIG):
        with open(CONFIG, encoding="utf-8") as fh:
            cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    account, kv = cfg.get("account", ""), cfg.get("kv", "")
    if not (cfg.get("cf") and account and kv and cfg.get("resend")):
        print("Run sh setup_mail.sh first (it saves the Cloudflare and Resend keys this needs).")
        return 1
    import getpass
    cf = cfg["cf"]
    if switch == "on":
        cf = getpass.getpass("Cloudflare API token with D1 Edit (as for setup_backup.sh), Enter = the saved one: ").strip() or cf
    print("Cloudflare ...")
    db, where = free_db(cf, account)       # needs the token's "D1 Edit" permission (as for setup_backup.sh)
    print(f"   Sign-ups database {FREE_DB}: {where}")
    if where != "eu":
        print("   Note: not in the EU jurisdiction; the privacy page says EU. Ask before switching on.")
    with open(os.path.join(HERE, "plus_worker.js"), "rb") as fh:
        script = fh.read()
    meta = {"main_module": "worker.js", "compatibility_date": "2024-09-23",
            "bindings": [{"type": "kv_namespace", "name": "PLUS", "namespace_id": kv},
                         {"type": "d1", "name": "FREEDB", "id": db}],
            "keep_bindings": ["secret_text", "plain_text"]}
    body, ctype = cloud.multipart([("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
                                   ("worker.js", "worker.js", "application/javascript+module", script)])
    cloud.call(cf, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}", body, ctype)
    cloud.call(cf, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}/secrets",
               {"name": "FREE", "text": switch, "type": "secret_text"})
    print()
    if switch == "on":
        print("Free sign-up is ON. Check it: open zontijd.nl/setup/ and sign up with your own address.")
        print(f"The website needs the GitHub variable MAIL_API = {cfg.get('url', '(see setup_mail.sh)')} in the zontijd repo")
        print("(Settings > Secrets and variables > Actions > Variables), then rerun the Demo page workflow.")
    else:
        print("Free sign-up is OFF. Nobody new can sign up and the daily job skips sign-ups; data stays.")
    return 0


def gift_setup(switch: str) -> int:
    """Gift years: puts the newest Worker code live and switches gift codes on or off (Worker secrets GIFT and
    GIFT_KEY, so every other setup script keeps them). Uses the sign-ups database for two tables of its own and
    leaves the free tips switch (FREE) as it is. Off = codes can't be used or made; gift years already running
    carry on."""
    import getpass
    import secrets
    import cloud
    if switch not in ("on", "off"):
        print("Usage: sh setup_gift.sh on   (or: off)")
        return 1
    cfg = {}
    if os.path.exists(CONFIG):
        with open(CONFIG, encoding="utf-8") as fh:
            cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    account, kv, cf = cfg.get("account", ""), cfg.get("kv", ""), cfg.get("cf", "")
    if not (cf and account and kv and cfg.get("job")):
        print("Run sh setup_plus.sh first (it saves the Cloudflare key and the job token this needs).")
        return 1
    if switch == "on":
        cf = getpass.getpass("Cloudflare API token with D1 Edit (as for setup_free.sh), Enter = the saved one: ").strip() or cf
    print("Cloudflare ...")
    db, where = free_db(cf, account)
    query = f"/accounts/{account}/d1/database/{db}/query"
    for sql in gift_schema():
        cloud.call(cf, "POST", query, {"sql": sql})
    print(f"   Gift codes in database {FREE_DB}: {where}")
    if where != "eu":
        print("   Note: not in the EU jurisdiction; the privacy page says EU. Ask before switching on.")
    key = cfg.get("gift_key", "")
    if not key:
        # A new key can't reprint cards made with the old one, so never replace a key that was lost.
        found = cloud.call(cf, "POST", query, {"sql": "SELECT COUNT(*) AS n FROM gift_codes"})["result"][0]["results"][0]["n"]
        if found and switch == "on":
            print(f"   Stopped: there are {found} codes already, but their key (gift_key) is not in {CONFIG} on this device.")
            print("   Run this on the device where you set gifts up first, or copy the gift_key line from there.")
            return 1
        if switch == "on":
            key = cfg["gift_key"] = secrets.token_urlsafe(32)
            cloud.save_config(cfg, CONFIG)             # saved before it is used, so it can't get lost halfway
            print(f"   New key for the codes, saved in {CONFIG}. Keep a copy: without it lost cards can't be reprinted.")
    with open(os.path.join(HERE, "plus_worker.js"), "rb") as fh:
        script = fh.read()
    meta = {"main_module": "worker.js", "compatibility_date": "2024-09-23",
            "bindings": [{"type": "kv_namespace", "name": "PLUS", "namespace_id": kv},
                         {"type": "d1", "name": "FREEDB", "id": db}],
            "keep_bindings": ["secret_text", "plain_text"]}
    body, ctype = cloud.multipart([("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
                                   ("worker.js", "worker.js", "application/javascript+module", script)])
    cloud.call(cf, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}", body, ctype)
    for name, value in (("GIFT_KEY", key), ("GIFT", switch)):
        if value:
            cloud.call(cf, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}/secrets",
                       {"name": name, "text": value, "type": "secret_text"})
    print()
    if switch == "on":
        print('Gift years are ON. Make a code:  python gift.py make --count 1 --from "Your name"')
        print("and try it on zontijd.nl/cadeau/")
    else:
        print("Gift years are OFF: codes can't be used or made. Gift years already running carry on.")
    return 0


def street_setup(switch: str) -> int:
    """Straatdeal: puts the newest Worker code live and sets the switch (Worker secret STREET, so every other setup
    script keeps it). Uses the sign-ups database for three tables of its own; leaves free tips and gifts as they are."""
    import getpass
    import cloud
    if switch not in ("test", "on", "off"):
        print("Usage: sh setup_straatdeal.sh test   (or: on, off)")
        return 1
    cfg = {}
    if os.path.exists(CONFIG):
        with open(CONFIG, encoding="utf-8") as fh:
            cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    account, kv, cf = cfg.get("account", ""), cfg.get("kv", ""), cfg.get("cf", "")
    if not (cf and account and kv and cfg.get("job")):
        print("Run sh setup_plus.sh first (it saves the Cloudflare key and the job token this needs).")
        return 1
    if switch != "off":
        if switch == "on":
            print("On means: everybody can join. The terms and the privacy page must tell about Straatdeal first.")
            if input("Are those texts live? Type yes: ").strip().lower() not in ("yes", "ja"):
                print("Nothing changed. Use test to try it yourself.")
                return 1
        cf = getpass.getpass("Cloudflare API token with D1 Edit (as for setup_free.sh), Enter = the saved one: ").strip() or cf
    print("Cloudflare ...")
    db, where = free_db(cf, account)
    for sql in street_schema():
        cloud.call(cf, "POST", f"/accounts/{account}/d1/database/{db}/query", {"sql": sql})
    print(f"   Straatdeal in database {FREE_DB}: {where}")
    if where != "eu":
        print("   Stopped: this database is not in the EU jurisdiction, and Straatdeal keeps addresses.")
        if switch != "off":
            return 1
    with open(os.path.join(HERE, "plus_worker.js"), "rb") as fh:
        script = fh.read()
    meta = {"main_module": "worker.js", "compatibility_date": "2024-09-23",
            "bindings": [{"type": "kv_namespace", "name": "PLUS", "namespace_id": kv},
                         {"type": "d1", "name": "FREEDB", "id": db}],
            "keep_bindings": ["secret_text", "plain_text"]}
    body, ctype = cloud.multipart([("metadata", "metadata.json", "application/json", json.dumps(meta).encode()),
                                   ("worker.js", "worker.js", "application/javascript+module", script)])
    cloud.call(cf, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}", body, ctype)
    cloud.call(cf, "PUT", f"/accounts/{account}/workers/scripts/{WORKER}/secrets",
               {"name": "STREET", "text": switch, "type": "secret_text"})
    print()
    if switch == "off":
        print("Straatdeal is OFF: nobody can join, and links in mails don't work. Names and addresses are still deleted on time.")
    else:
        print("Straatdeal is ON for everybody." if switch == "on" else "Straatdeal is in TEST: only a browser that opened zontijd.nl/straatdeal/?test sees it.")
        print("Make an offer:  python straatdeal.py add")
    return 0


# ---------------------------------------------------------------- command line

def main(argv: list[str]) -> int:
    if argv[:1] == ["setup"]:
        return setup()
    if argv[:1] == ["mail-setup"]:
        return mail_setup()
    if argv[:1] == ["free-setup"]:
        return free_setup((argv[1:2] or ["on"])[0])
    if argv[:1] == ["gift-setup"]:
        return gift_setup((argv[1:2] or [""])[0])
    if argv[:1] == ["street-setup"]:
        return street_setup((argv[1:2] or [""])[0])
    if argv[:1] == ["demo"]:
        sub = {"summary": demo_summary(), "lang": (argv[1] if len(argv) > 1 else "nl"), "plan": "plus", "state": {}}
        today = date.today()
        state, n = run_one(sub, today, lambda t, x: print(f"--- {t}\n{x}\n"))
        sub["state"] = state
        print(f"({n} messages on day one; tomorrow only what moved.)")
        first = (today.replace(day=1) + timedelta(days=32)).replace(day=1)
        run_one(sub, first, lambda t, x: print(f"--- {first:%d %b}: {t}\n{x}\n") if "🧾" in x else None)
        return 0
    base, token = os.environ.get("PLUS_API", "").strip(), os.environ.get("PLUS_JOB_TOKEN", "").strip()
    if not base or not token:
        print("ZonTijd Plus is not set up (no PLUS_API / PLUS_JOB_TOKEN). Nothing to do.")
        return 0
    try:
        totals = daily(base, token, dry="--dry" in argv)
    except urllib.error.HTTPError as exc:
        if exc.code == 503:
            print("The Plus Worker is not open yet (keys missing). Nothing to do.")
            return 0
        raise
    print(f"Plus: {totals['subscribers']} subscribers, {totals['messages']} messages, "
          f"{totals['saved']} updated, {totals['failed']} skipped.")
    return 1 if totals["failed"] and totals["failed"] == totals["subscribers"] else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
