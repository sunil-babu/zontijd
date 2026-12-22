#!/usr/bin/env python3
"""House-sale pack: one printable page about the house's technology, for the estate agent and the buyer.

Built from what the phone already knows:
  device vault   every device with brand, model, serial, install date, warranty end, service history,
                 upkeep plan and which papers are on file (vault.py)
  solar log      kWh produced, last 12 months (Enphase, ~/zontijd-solar.csv)
  meter log      kWh from and to the grid (HomeWizard P1, ~/zontijd-meter.csv)
  gas log        m³ gas (P1), or YEAR_GAS_M3 from your yearly bill

Open http://<phone>:8765/vault/pack on your home Wi-Fi, check it, and press "Print or save as PDF".
Dutch by default (the buyer and agent are Dutch); ?lang=en for English. Prices you paid are left
out unless you add ?prices=1.

Nothing is uploaded: the page is made on the phone, and the PDF is yours to send.
Hand over the full vault (zip with invoices and manuals) with the keys.

  python housepack.py        write ~/zontijd-huispaspoort.html (open it in a browser, print to PDF)
"""

from __future__ import annotations

import html
import os
import sys
from datetime import date, datetime, timedelta

import vault

OUT_FILE = os.path.expanduser("~/zontijd-huispaspoort.html")
# Share of a year's solar per month in the Netherlands (same table as selfuse.MONTH_SHARE).
MONTH_SHARE = [0.030, 0.045, 0.080, 0.115, 0.135, 0.135, 0.135, 0.115, 0.090, 0.060, 0.035, 0.025]
FULL_YEAR_DAYS = 330      # this many days of data in the last 365 counts as a measured year
MIN_DAYS = 14             # fewer days than this: too little to say anything

T = {
    "nl": {
        "title": "Huispaspoort", "sub": "Techniek, garanties en energie van dit huis",
        "print": "Afdrukken of opslaan als PDF", "back": "Terug naar de kluis", "other": "English",
        "made": "Gemaakt op {d}", "label": "Energielabel", "built": "Bouwjaar",
        "t_devices": "apparaten", "t_warranty": "met garantie", "t_solar": "kWh zon per jaar",
        "t_cost": "energiekosten per jaar",
        "h_energy": "Energie", "h_devices": "Apparaten en garantie", "h_plan": "Onderhoud komende 12 maanden",
        "h_history": "Onderhoudshistorie", "h_papers": "Papieren in de overdracht", "h_handover": "Bij de overdracht",
        "c_device": "Apparaat", "c_brand": "Merk en type", "c_serial": "Serienummer", "c_installed": "Geplaatst",
        "c_warranty": "Garantie tot", "c_price": "Prijs", "c_date": "Datum", "c_what": "Wat", "c_cost": "Kosten",
        "c_due": "Gepland", "c_papers": "Papieren",
        "e_solar": "Zonnepanelen", "e_produced": "Opgewekt", "e_import": "Van het net", "e_export": "Teruggeleverd",
        "e_use": "Totaal stroomverbruik", "e_gas": "Gas", "e_cost_e": "Stroom (van het net)",
        "e_cost_g": "Gas (incl. vaste kosten)",
        "measured": "gemeten, laatste 12 maanden", "est_days": "schatting uit {n} dagen meting",
        "expected": "verwachting", "bill": "volgens jaarafrekening", "weather": "gemeten, voor het weer gecorrigeerd",
        "unknown": "nog niet bekend", "now": "nu (gepland {d})",
        "panels": "{n} micro-omvormers", "kwp": "{k} kWp",
        "w_papers": "uw papieren", "w_maker": "standaard van de fabrikant", "w_est": "schatting",
        "w_none": "onbekend", "w_ended": "verlopen ({d})",
        "service": "Onderhoud", "filters": "Nieuwe filters", "repair": "Reparatie", "note": "Notitie",
        "no_history": "Nog niets vastgelegd.", "no_plan": "Niets gepland.",
        "f_plate": "typeplaatje", "f_invoice": "factuur", "f_manual": "handleiding", "f_other": "bestand",
        "no_papers": "Nog geen papieren opgeslagen.",
        "handover": [
            "De verkoper geeft de complete kluis (zip met facturen, handleidingen en foto's) mee met de sleutels.",
            "Garantie van de fabrikant gaat meestal over op de nieuwe eigenaar: check per merk de voorwaarden "
            "en bewaar de facturen.",
            "Laat de installateur het onderhoud op naam van de nieuwe eigenaar zetten (cv-ketel, ventilatie).",
            "Zet logins van slimme apparaten (zonnepanelen-app, laadpaal, cv-app) over of laat ze resetten.",
        ],
        "foot": "Gemaakt met ZonTijd op de telefoon van de eigenaar, uit de eigen meters en systemen van dit huis. "
                "Energiecijfers zijn schattingen tegen de huidige tarieven (stroom €{e}/kWh, gas €{g}/m³), zonder "
                "vaste stroomkosten en zonder vergoeding voor teruglevering; vanaf 2027 levert teruglevering minder op. "
                "Garantiedata zijn een schatting tenzij er 'uw papieren' of 'standaard van de fabrikant' staat. "
                "Geen taxatie of bouwkundig rapport.",
    },
    "en": {
        "title": "House passport", "sub": "Technology, warranties and energy of this house",
        "print": "Print or save as PDF", "back": "Back to the vault", "other": "Nederlands",
        "made": "Made on {d}", "label": "Energy label", "built": "Built",
        "t_devices": "devices", "t_warranty": "under warranty", "t_solar": "kWh solar a year",
        "t_cost": "energy cost a year",
        "h_energy": "Energy", "h_devices": "Devices and warranty", "h_plan": "Upkeep in the next 12 months",
        "h_history": "Service history", "h_papers": "Papers in the handover", "h_handover": "At the handover",
        "c_device": "Device", "c_brand": "Brand and model", "c_serial": "Serial number", "c_installed": "Installed",
        "c_warranty": "Warranty until", "c_price": "Price", "c_date": "Date", "c_what": "What", "c_cost": "Cost",
        "c_due": "Due", "c_papers": "Papers",
        "e_solar": "Solar panels", "e_produced": "Produced", "e_import": "From the grid", "e_export": "Sent back",
        "e_use": "Total electricity use", "e_gas": "Gas", "e_cost_e": "Electricity (from the grid)",
        "e_cost_g": "Gas (incl. fixed costs)",
        "measured": "measured, last 12 months", "est_days": "estimate from {n} days of readings",
        "expected": "expected", "bill": "from the yearly bill", "weather": "measured, corrected for weather",
        "unknown": "not known yet", "now": "now (due {d})",
        "panels": "{n} microinverters", "kwp": "{k} kWp",
        "w_papers": "your papers", "w_maker": "maker's standard", "w_est": "estimate",
        "w_none": "unknown", "w_ended": "ended ({d})",
        "service": "Service", "filters": "New filters", "repair": "Repair", "note": "Note",
        "no_history": "Nothing logged yet.", "no_plan": "Nothing planned.",
        "f_plate": "type plate", "f_invoice": "invoice", "f_manual": "manual", "f_other": "file",
        "no_papers": "No papers stored yet.",
        "handover": [
            "The seller hands over the complete vault (zip with invoices, manuals and photos) with the keys.",
            "Maker's warranties usually pass to the new owner: check each brand's terms and keep the invoices.",
            "Ask the installer to put the service contract in the new owner's name (boiler, ventilation).",
            "Transfer or reset the logins of smart devices (solar app, charger, boiler app).",
        ],
        "foot": "Made with ZonTijd on the owner's phone, from this house's own meters and systems. Energy figures "
                "are estimates at current rates (electricity €{e}/kWh, gas €{g}/m³), without fixed electricity "
                "charges and without feed-in credit; from 2027 feeding in pays less. Warranty dates are estimates "
                "unless marked 'your papers' or 'maker's standard'. Not a valuation or survey.",
    },
}
BASIS = {"your papers": "w_papers", "maker's standard": "w_maker", "estimate": "w_est"}


def _e(v) -> str:
    return html.escape(str(v if v is not None else ""), quote=True)


def _day(d: date | None, lang: str) -> str:
    if not d:
        return ""
    if lang == "nl":
        months = "jan feb mrt apr mei jun jul aug sep okt nov dec".split()
        return f"{d.day} {months[d.month - 1]} {d.year}"
    return f"{d.day} {d:%b} {d.year}"


def brand_model(d: dict) -> str:
    """'Zaptec' + 'Zaptec Go' -> 'Zaptec Go', not 'Zaptec Zaptec Go'."""
    brand, model = (d.get("brand") or "").strip(), (d.get("model") or "").strip()
    if brand and model.lower().startswith(brand.lower()):
        return model
    return " ".join(x for x in (brand, model) if x)


def _n(x: float, lang: str) -> str:
    s = f"{x:,.0f}"
    return s.replace(",", ".") if lang == "nl" else s


# ---------------------------------------------------------------- yearly figures from the phone's logs

def year_total(hourly: dict, today: date, seasonal: bool = False) -> tuple[float, int] | None:
    """(amount per year, days of data) from hourly values over the last 365 days.

    A full year is summed as it is. Fewer days are scaled up: evenly, or by the solar month shares
    when seasonal=True (a December of solar says little about a year by itself)."""
    start = datetime.combine(today - timedelta(days=365), datetime.min.time())
    end = datetime.combine(today, datetime.min.time())
    total, days = 0.0, set()
    for h, v in hourly.items():
        naive = h.replace(tzinfo=None)
        if start <= naive < end:
            total += v
            days.add(naive.date())
    n = len(days)
    if n < MIN_DAYS:
        return None
    if n >= FULL_YEAR_DAYS:
        return total, n
    if seasonal:
        share = sum(MONTH_SHARE[d.month - 1] / 30.4 for d in days)
        return (total / share if share else 0.0), n
    return total * 365 / n, n


def energy(today: date) -> dict:
    """Yearly solar, grid and gas figures with where each comes from. Missing logs give None."""
    out: dict = {"solar": None, "import": None, "export": None, "gas": None}
    try:
        import selfuse
        got = year_total(selfuse.hourly_solar(selfuse.read_solar_log()), today, seasonal=True)
        if got:
            out["solar"] = (got[0], "measured" if got[1] >= FULL_YEAR_DAYS else "est", got[1])
        else:
            yk = selfuse.year_kwh()
            if yk:
                out["solar"] = (yk, "expected", 0)
    except Exception:
        pass
    try:
        import monthly
        usage = monthly.hourly_usage(monthly.read_log())
        part = None
        for key, idx in (("import", 0), ("export", 1)):
            got = year_total({h: u[idx] for h, u in usage.items()}, today, seasonal=(key == "export"))
            if got and got[1] >= FULL_YEAR_DAYS:
                out[key] = (got[0], "measured", got[1])
            elif got:
                if part is None:   # with panels a few winter weeks say little about a year: use the model
                    import selfuse
                    import yearcard
                    part = yearcard.partial_year(usage, selfuse.hourly_solar(selfuse.read_solar_log()),
                                                 selfuse.year_kwh()) or ()
                out[key] = (part[idx] if part else got[0], "est", got[1])
    except Exception:
        pass
    try:
        import loonhet
        g = loonhet.gas_year()
        if g:
            out["gas"] = (g[0], {"meter": "weather", "bill": "bill"}.get(g[1], g[1]), g[2])
    except Exception:
        pass
    return out


def rates(today: date) -> tuple[float, float, float]:
    """(electricity €/kWh, gas €/m³, gas fixed €/yr), all incl. VAT. ELEC_PRICE wins; else the fixed
    contract's day average, else the dynamic tariff at a typical market price."""
    import heating
    import zontijd as z
    if z.env_str("ELEC_PRICE"):
        elec = z.env_float("ELEC_PRICE", 0.26)
    elif today < z.dynamic_from():
        table, default = z.fixed_rate_table()
        elec = sum(table.get(h, default) for h in range(24)) / 24
    else:
        elec = z.tariff_from_env(today).import_price(z.env_float("AVG_MARKET", 0.09))
    return elec, heating.gas_price(), heating.gas_fixed_year()


# ---------------------------------------------------------------- the page

def _source(t: dict, kind: str, days: int) -> str:
    return {"measured": t["measured"], "est": t["est_days"].format(n=days), "expected": t["expected"],
            "bill": t["bill"], "weather": t["weather"]}.get(kind, "")


def render(data: dict, today: date, en: dict | None = None, rate: tuple | None = None, lang: str = "nl",
           prices: bool = False, local: bool = True) -> str:
    """The pack as one HTML page. en/rate are passed in by tests; on the phone they come from the logs."""
    lang = lang if lang in T else "nl"
    t = T[lang]
    en = energy(today) if en is None else en
    elec_p, gas_p, gas_fixed = rates(today) if rate is None else rate
    house = data.get("house") or {}
    devs = sorted(data.get("devices", []), key=lambda d: (vault.category(d), (d.get("name") or "").lower()))
    stats = [(d, vault.status(d, today)) for d in devs]

    # header
    where = ", ".join(x for x in (house.get("address"), house.get("postcode")) if x)
    facts = []
    if house.get("energy_label"):
        facts.append(f"{t['label']} <b>{_e(house['energy_label'])}</b>")
    if house.get("built"):
        facts.append(f"{t['built']} {_e(house['built'])}")
    facts.append(t["made"].format(d=_day(today, lang)))
    other = "en" if lang == "nl" else "nl"
    q = "&prices=1" if prices else ""
    bar = (f"<div class='bar'><button onclick='window.print()'>{t['print']}</button>"
           f"<a href='/vault/pack?lang={other}{q}'>{t['other']}</a><a href='/vault'>{t['back']}</a></div>"
           if local else "")
    parts = [bar, f"<p class='eyebrow'>{t['title']}</p><h1>{_e(where or house.get('name') or t['title'])}</h1>"
                  f"<p class='sub'>{t['sub']} · {' · '.join(facts)}</p>"]

    # tiles
    warranty_ok = sum(1 for _, s in stats if s["days_left"] is not None and s["days_left"] >= 0)
    cost = 0.0
    if en.get("import"):
        cost += en["import"][0] * elec_p
    if en.get("gas"):
        cost += en["gas"][0] * gas_p + gas_fixed
    tiles = [(str(len(devs)), t["t_devices"]), (str(warranty_ok), t["t_warranty"])]
    if en.get("solar"):
        tiles.append((_n(en["solar"][0], lang), t["t_solar"]))
    if cost:
        tiles.append(("€" + _n(cost, lang), t["t_cost"]))
    parts.append("<div class='tiles'>" + "".join(f"<div><b>{v}</b><span>{_e(k)}</span></div>" for v, k in tiles)
                 + "</div>")

    # energy
    rows = []
    micro = sum(int((d.get("extra") or {}).get("count") or 1) for d in devs if vault.category(d) == "solar_inverter")
    kwp = os.environ.get("KWP", "").strip()
    if micro or kwp:
        bits = ([t["panels"].format(n=micro)] if micro else []) + ([t["kwp"].format(k=_e(kwp))] if kwp else [])
        rows.append((t["e_solar"], ", ".join(bits), ""))

    def line(label, key, unit):
        v = en.get(key)
        if v:
            rows.append((label, f"{_n(v[0], lang)} {unit}", _source(t, v[1], v[2])))
        return v

    line(t["e_produced"], "solar", "kWh")
    imp = line(t["e_import"], "import", "kWh")
    exp = line(t["e_export"], "export", "kWh")
    if imp and exp and en.get("solar"):
        use = imp[0] - exp[0] + en["solar"][0]
        rows.append((t["e_use"], f"{_n(use, lang)} kWh", t["est_days"].format(n=min(imp[2], exp[2]))
                     if "est" in (imp[1], exp[1]) else _source(t, en["solar"][1], en["solar"][2])))
    gas = line(t["e_gas"], "gas", "m³")
    if imp:
        rows.append((t["e_cost_e"], "€" + _n(imp[0] * elec_p, lang), ""))
    if gas:
        rows.append((t["e_cost_g"], "€" + _n(gas[0] * gas_p + gas_fixed, lang), ""))
    if not rows:
        rows.append((t["h_energy"], t["unknown"], ""))
    parts.append(f"<h2>{t['h_energy']}</h2><table class='facts'>"
                 + "".join(f"<tr><th>{_e(a)}</th><td>{b}</td><td class='src'>{_e(c)}</td></tr>" for a, b, c in rows)
                 + "</table>")

    # devices
    head = [t["c_device"], t["c_brand"], t["c_serial"], t["c_installed"], t["c_warranty"]] + (
        [t["c_price"]] if prices else [])
    body = []
    for d, s in stats:
        end = s["warranty_end"]
        if end is None:
            war = t["w_none"]
        elif s["days_left"] < 0:
            war = t["w_ended"].format(d=_day(end, lang))
        else:
            war = f"{_day(end, lang)} <span class='src'>{t[BASIS.get(s['basis'], 'w_est')]}</span>"
        brand = brand_model(d)
        cells = [f"<b>{_e(d.get('name'))}</b><br><span class='src'>{_e(vault.CATEGORIES[vault.category(d)][0])}</span>",
                 _e(brand), f"<span class='mono'>{_e(d.get('serial'))}</span>",
                 _e(_day(vault.parse_day(d.get("installed")) or vault.parse_day(d.get("bought")), lang)), war]
        if prices:
            cells.append("€" + _e(d["price"]) if d.get("price") else "")
        body.append("<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>")
    parts.append(f"<h2>{t['h_devices']}</h2>" + (
        "<table class='list'><tr>" + "".join(f"<th>{_e(h)}</th>" for h in head) + "</tr>" + "".join(body) + "</table>"
        if body else f"<p class='sub'>{t['unknown']}</p>"))

    # upkeep in the next 12 months
    horizon = today + timedelta(days=365)
    plan = sorted(((tk["next"], d.get("name"), t.get(tk["task"], tk["label"]))
                   for d, s in stats for tk in s["tasks"] if tk["next"] and tk["next"] <= horizon),
                  key=lambda r: r[0])
    parts.append(f"<h2>{t['h_plan']}</h2>" + (
        f"<table class='list'><tr><th>{t['c_due']}</th><th>{t['c_device']}</th><th>{t['c_what']}</th></tr>"
        + "".join(f"<tr><td{' class=due' if when <= today else ''}>"
                  f"{t['now'].format(d=_day(when, lang)) if when <= today else _day(when, lang)}</td><td>{_e(name)}</td>"
                  f"<td>{_e(what)}</td></tr>" for when, name, what in plan) + "</table>"
        if plan else f"<p class='sub'>{t['no_plan']}</p>"))

    # history
    hist = sorted(((vault.parse_day(h.get("date")), d.get("name"), h) for d in devs for h in d.get("history", [])
                   if vault.parse_day(h.get("date"))), key=lambda r: r[0], reverse=True)
    cost_col = prices and any(h.get("cost") for _, _, h in hist)
    parts.append(f"<h2>{t['h_history']}</h2>" + (
        f"<table class='list'><tr><th>{t['c_date']}</th><th>{t['c_device']}</th><th>{t['c_what']}</th>"
        + (f"<th>{t['c_cost']}</th>" if cost_col else "") + "</tr>"
        + "".join(f"<tr><td>{_day(day, lang)}</td><td>{_e(name)}</td>"
                  f"<td>{_e(t.get(h.get('kind', 'service'), h.get('kind')))}{': ' + _e(h['what']) if h.get('what') else ''}"
                  f"</td>" + (f"<td>{'€' + _e(h['cost']) if h.get('cost') else ''}</td>" if cost_col else "") + "</tr>"
                  for day, name, h in hist) + "</table>"
        if hist else f"<p class='sub'>{t['no_history']}</p>"))

    # papers
    papers = []
    for d in devs:
        kinds = sorted({t.get("f_" + (f.get("kind") or "other").split("-")[0], t["f_other"])
                        for f in d.get("files", [])})
        if kinds or d.get("manual"):
            if d.get("manual") and t["f_manual"] not in kinds:
                kinds.append(t["f_manual"] + " (link)")
            papers.append(f"<tr><td>{_e(d.get('name'))}</td><td>{_e(', '.join(kinds))}</td></tr>")
    parts.append(f"<h2>{t['h_papers']}</h2>" + (
        f"<table class='list'><tr><th>{t['c_device']}</th><th>{t['c_papers']}</th></tr>{''.join(papers)}</table>"
        if papers else f"<p class='sub'>{t['no_papers']}</p>"))

    parts.append(f"<h2>{t['h_handover']}</h2><ul>" + "".join(f"<li>{_e(x)}</li>" for x in t["handover"]) + "</ul>")
    parts.append(f"<footer>{_e(t['foot'].format(e=f'{elec_p:.2f}', g=f'{gas_p:.2f}'))}</footer>")
    return (f"<!doctype html><html lang='{lang}'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'><meta name='robots' content='noindex'>"
            f"<title>{t['title']} · {_e(where or house.get('name') or 'ZonTijd')}</title>"
            f"<style>{vault.SHEET_CSS}{PACK_CSS}</style></head><body><main>{''.join(parts)}</main></body></html>")


PACK_CSS = """
.eyebrow{margin:0;color:#c27a12;font-weight:700;text-transform:uppercase;letter-spacing:.08em;font-size:12px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:6px 0 4px}
.tiles div{background:#faf6ef;border:1px solid #e8e2d7;border-radius:12px;padding:10px 12px}
.tiles b{display:block;font-size:22px}.tiles span{color:#5d6574;font-size:12px}
.src{color:#5d6574;font-size:12px}.list td,.list th{font-size:13px}ul{margin:4px 0;padding-left:20px}
@media print{.tiles div{break-inside:avoid}tr{break-inside:avoid}}
"""


def main(argv: list[str]) -> int:
    lang = "en" if "en" in argv else "nl"
    page = render(vault.load(), date.today(), lang=lang, prices="prices" in argv, local=False)
    with open(OUT_FILE, "w", encoding="utf-8") as fh:
        fh.write(page)
    print(f"Saved {OUT_FILE}. Better: open http://<phone>:8765/vault/pack and press Print.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
