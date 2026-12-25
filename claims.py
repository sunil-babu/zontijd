"""Warranty claim helper: a ready-to-send claim email with the proof attached.

When the panel fault check (panels.py) finds a panel or microinverter that gives clearly less than
it normally does, or nothing at all, this drafts the email to the installer: serial number, install
date and warranty from the device vault (vault.py), plus the proof (each day's output of that panel
next to the middle panel on the same roof, so the weather is ruled out). Works for any device in the
vault too: say what is wrong and since when.

Phone pages (home Wi-Fi only, nothing is uploaded):
  http://<phone>:8765/claim                 panels that look faulty + every device in the vault
  http://<phone>:8765/claim/panel/<id>      draft for one panel, with a chart and table as proof
  http://<phone>:8765/claim/<device id>     draft for any vault device
  http://<phone>:8765/claim/panels.csv      every panel's kWh per day (attach it to the email)
No phone? The same email for any device, typed in by hand: https://zontijd.nl/garantie/

Try it by hand:  python claims.py
"""

from __future__ import annotations

import html
import re
import statistics
import urllib.parse
from datetime import date

import panels
import vault

EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
MONTHS_NL = ("januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september",
             "oktober", "november", "december")
TABLE_DAYS = 21
KIND_NL = {"solar_inverter": "omvormer", "solar_gateway": "zonnepanelen-gateway", "solar_panels": "zonnepanelen",
           "battery": "thuisbatterij", "boiler": "cv-ketel", "heat_pump": "warmtepomp", "ev_charger": "laadpaal",
           "energy_meter": "energiemeter", "ventilation": "ventilatie-unit (WTW)", "floor_heating": "vloerverwarming",
           "dishwasher": "vaatwasser", "washer": "wasmachine", "dryer": "droger", "fridge": "koelkast / vriezer",
           "oven": "oven / kookplaat", "other": "apparaat"}
BASIS_NL = {"estimate": "schatting", "maker's standard": "standaardgarantie van het merk", "your papers": "je papieren"}
CHART_DAYS = 45
# Expected years of use by purchase price (price below this, years): UNETO-VNI, November 2014. Same table and
# rule as web/garantie/advice.js, which has the source and the other product groups; a test keeps them equal.
LIFESPAN = ((200, 2), (300, 3), (400, 4), (500, 5), (600, 6), (700, 7), (None, 8))
LIFESPAN_KINDS = ("washer", "dryer", "dishwasher", "fridge", "oven")
MAYBE_YEARS = 2                                # our own choice: still worth a claim this long past the table
GOODWILL_AGE, GOODWILL_AGE_PANELS = 10, 25     # our own choice: older than this and no table to go by


def _e(v) -> str:
    return html.escape("" if v is None else str(v), quote=True)


def day_text(d: date | None, lang: str) -> str:
    if not d:
        return ""
    if lang == "nl":
        return f"{d.day} {MONTHS_NL[d.month - 1]} {d.year}"
    return f"{d.day} {d:%B %Y}"


def num(x: float, lang: str, digits: int = 1) -> str:
    s = f"{x:.{digits}f}"
    return s.replace(".", ",") if lang == "nl" else s


# ---------------------------------------------------------------- panel proof

def weak_panels(st: dict, drop: float | None = None) -> list[dict]:
    """Panels that are silent or clearly below their own normal share right now, with the proof.
    Same rules as panels.find_faults, but read-only and without the 7-day alert pause."""
    days = st.get("days", [])
    if not days:
        return []
    drop = float(panels.env("PANEL_DROP", "20")) / 100 if drop is None else drop
    ids = sorted({pid for d in days for pid in d["ratio"]})
    name = panels.labels(ids)
    last_day = days[-1]["date"]
    out = []
    for pid in ids:
        mine = [d for d in days if pid in d["ratio"]]
        if not mine or mine[-1]["date"] != last_day:
            continue
        ratios = [d["ratio"][pid] for d in mine]
        if ratios[-1] < 0.05:
            kind, run = "silent", 0
            while run < len(ratios) and ratios[-1 - run] < 0.05:
                run += 1
            normal = statistics.median(ratios[:-run][-30:]) if len(ratios) > run else 1.0
        else:
            # the longest run of low days at the end, each compared with the normal from before that run
            # (so a panel that has been weak for weeks is still measured against its healthy weeks)
            kind, run, normal = "weak", 0, 0.0
            for k in range(panels.RECENT_DAYS, len(ratios) - panels.MIN_HISTORY + 1):
                base = statistics.median(ratios[:-k][-30:])
                if base > 0 and all(r < base * (1 - drop) for r in ratios[-k:]):
                    run, normal = k, base
            if not run:
                continue
        bad = mine[-run:]
        now = statistics.mean(ratios[-run:])
        lost = 0.0
        for d in bad:
            kwh = d.get("kwh") or {}
            if pid in kwh and kwh:
                lost += max(0.0, normal * statistics.median(kwh.values()) - kwh[pid])
        out.append({"id": pid, "name": name[pid], "kind": kind, "since": date.fromisoformat(bad[0]["date"]),
                    "days_bad": run, "normal": normal, "now": now, "less": 1 - now / normal if normal else 1.0,
                    "lost_kwh": round(lost, 1), "others": len(ids) - 1, "history": mine})
    return out


def panel_rows(st: dict, pid: str, n: int = TABLE_DAYS) -> list[dict]:
    """Last n days: this panel's kWh and share next to the middle panel's kWh."""
    rows = []
    for d in st.get("days", []):
        if pid not in d["ratio"]:
            continue
        kwh = d.get("kwh") or {}
        rows.append({"date": d["date"], "share": d["ratio"][pid],
                     "kwh": kwh.get(pid), "mid": statistics.median(kwh.values()) if kwh else None})
    return rows[-n:]


def panels_csv(st: dict) -> str:
    """Every panel's kWh per day and share of the middle panel, as proof for the installer."""
    days = st.get("days", [])
    ids = sorted({pid for d in days for pid in d["ratio"]})
    name = panels.labels(ids)
    head = ["date"] + [f"{name[p]} kWh" for p in ids] + [f"{name[p]} share of middle panel" for p in ids]
    lines = [",".join('"' + h.replace('"', "'") + '"' for h in head)]
    for d in days:
        kwh = d.get("kwh") or {}
        lines.append(",".join([d["date"]] + [f"{kwh[p]:.3f}" if p in kwh else "" for p in ids]
                              + [f"{d['ratio'][p]:.3f}" if p in d["ratio"] else "" for p in ids]))
    return "\n".join(lines) + "\n"


def device_for_panel(data: dict, pid: str) -> dict | None:
    """The vault device whose serial list holds this panel's id, else the solar inverter or panels entry."""
    for dev in data.get("devices", []):
        if pid in re.split(r"[\s,;]+", dev.get("serial", "")):
            return dev
    for cat in ("solar_inverter", "solar_panels"):
        for dev in data.get("devices", []):
            if vault.category(dev) == cat:
                return dev
    return None


# ---------------------------------------------------------------- the email

def _euro(v) -> float | None:
    """"€ 1.299,00", "699,95" or "699" -> a number."""
    t = re.sub(r",-+$", "", re.sub(r"[€\s]", "", str(v or "")))
    if re.fullmatch(r"\d{1,3}(\.\d{3})+(,\d+)?", t):
        t = t.replace(".", "")
    elif re.fullmatch(r"\d{1,3}(,\d{3})+(\.\d+)?", t):
        t = t.replace(",", "")
    t = t.replace(",", ".")
    return float(t) if re.fullmatch(r"\d+(\.\d+)?", t) else None


def goodwill(cat: str, price: float | None, start: date | None, today: date) -> bool:
    """Too old to claim the legal guarantee: ask for goodwill instead. Same rule as goodwill() in advice.js."""
    if not start:
        return False
    if cat in LIFESPAN_KINDS:
        years = [y for below, y in LIFESPAN if below is None or (price and price < below)][0]   # no price: the longest
        limit = years + MAYBE_YEARS
    else:
        limit = GOODWILL_AGE_PANELS if cat == "solar_panels" else GOODWILL_AGE
    return today > vault.add_years(start, limit)


def recipient(dev: dict) -> str:
    for field in ("seller", "notes"):
        m = EMAIL.search(dev.get(field) or "")
        if m:
            return m.group(0)
    return ""


def draft(dev: dict, today: date, lang: str = "nl", panel: dict | None = None, fault: str = "",
          since: str = "", house: dict | None = None) -> dict:
    """{"to", "subject", "body", "tips"}. tips are for the owner, not part of the email."""
    nl = lang == "nl"
    cat = vault.category(dev)
    kind = KIND_NL.get(cat, "apparaat") if nl else vault.CATEGORIES[cat][0]
    brand = (dev.get("brand") or "").strip()
    model = (dev.get("model") or "").strip()
    what = " ".join(x for x in (brand, model) if x) or dev.get("name") or kind
    serial = (panel or {}).get("id") if panel and panel["id"] in (dev.get("serial") or "") else ""
    serial = serial or (dev.get("serial") or "").strip()
    if len(serial) > 60:                      # a list of all microinverters: name only the faulty one
        serial = ""
    if panel and not serial and panel["id"].isdigit():
        serial = panel["id"]
    installed = vault.parse_day(dev.get("installed"))
    bought = vault.parse_day(dev.get("bought"))
    end, basis = vault.warranty_end(dev)
    seller = (dev.get("seller") or "").strip()
    seller_name = EMAIL.sub("", seller).strip(" ,;<>()") if seller else ""
    enphase = "enphase" in brand.lower() or "enphase" in (dev.get("source") or "").lower()
    house = house or {}
    where = ", ".join(x for x in (house.get("address"), house.get("postcode")) if x)
    papers = [f for f in dev.get("files", []) if f.get("kind") in ("invoice", "receipt", "warranty")]
    maker = dev.get("installer_status") == "gone"     # installer stopped or bankrupt: write to the brand instead
    tips = []
    soft = False                                      # asks for goodwill instead of making a claim

    facts = [("Apparaat" if nl else "Device", what if what == kind else f"{what} ({kind.lower()})"),
             ("Serienummer" if nl else "Serial number", serial),
             ("Geïnstalleerd op" if nl else "Installed on", day_text(installed, lang)),
             ("Gekocht op" if nl else "Bought on", day_text(bought, lang) if bought != installed else ""),
             (("Geïnstalleerd door" if nl else "Installed by") if maker else ("Gekocht bij" if nl else "Bought from"),
              seller_name + ((" (bestaat niet meer)" if nl else " (no longer in business)") if maker and seller_name else "")),
             ("Adres" if nl else "Address", where)]
    lines = [f"- {k}: {v}" for k, v in facts if v]

    # what is wrong
    if panel:
        pname = panel["name"]
        sd = day_text(panel["since"], lang)
        if panel["kind"] == "silent":
            prob = (f"Sinds {sd} levert {pname} niets meer (0 W), terwijl de andere {panel['others']} panelen op "
                    "hetzelfde dak gewoon stroom leveren." if nl else
                    f"Since {sd}, {pname} has produced nothing (0 W), while the other {panel['others']} panels on "
                    "the same roof produce as normal.")
        else:
            prob = (f"Sinds {sd} levert {pname} {num(panel['less'] * 100, lang, 0)}% minder dan normaal, vergeleken "
                    f"met de andere {panel['others']} panelen op hetzelfde dak. Normaal levert dit paneel "
                    f"{num(panel['normal'] * 100, lang, 0)}% van het middelste paneel, de laatste "
                    f"{panel['days_bad']} dagen gemiddeld {num(panel['now'] * 100, lang, 0)}%." if nl else
                    f"Since {sd}, {pname} has produced {panel['less']:.0%} less than normal, compared with the other "
                    f"{panel['others']} panels on the same roof. It normally gives {panel['normal']:.0%} of the "
                    f"middle panel; over the last {panel['days_bad']} days {panel['now']:.0%} on average.")
        prob += (" Het weer raakt alle panelen even hard, dus het ligt niet aan het weer." if nl else
                 " The weather affects all panels the same way, so it isn't the weather.")
        if panel["lost_kwh"] >= 0.5:
            prob += (f" Geschat verlies tot nu toe: {num(panel['lost_kwh'], lang)} kWh." if nl else
                     f" Estimated loss so far: {panel['lost_kwh']:.1f} kWh.")
        prob += (" In de bijlage stuur ik de metingen per dag (pdf en csv)." if nl else
                 " The daily readings are attached (PDF and CSV).")
        subject_issue = ("geeft geen stroom meer" if panel["kind"] == "silent" else
                         f"{num(panel['less'] * 100, lang, 0)}% minder opbrengst") if nl else \
            ("produces nothing" if panel["kind"] == "silent" else f"{panel['less']:.0%} less output")
    else:
        fault = fault.strip() or ("[beschrijf wat er mis is]" if nl else "[describe what is wrong]")
        sd = day_text(vault.parse_day(since), lang) if since else ""
        prob = (f"Sinds {sd}: {fault}" if sd else fault) if nl else (f"Since {sd}: {fault}" if sd else fault)
        if not fault.endswith((".", "!", "?", "]")):
            prob += "."
        subject_issue = "defect" if nl else "fault"
        if not since:
            tips.append("Add since when it happens: installers ask." if not nl else
                        "Zet erbij sinds wanneer het speelt: daar vraagt de installateur naar.")

    # warranty
    if end and end >= today:
        if basis == "your papers":
            warr = (f"Volgens de garantiepapieren loopt de garantie tot {day_text(end, lang)}." if nl else
                    f"According to the warranty papers, the warranty runs until {day_text(end, lang)}.")
        else:
            warr = (f"Volgens mijn gegevens valt het apparaat nog binnen de garantie (tot {day_text(end, lang)})."
                    if nl else f"As far as I know the device is still under warranty (until {day_text(end, lang)}).")
            tips.append(("De garantiedatum is een schatting ({}). Check je factuur of garantiebewijs voor je verstuurt."
                         if nl else "The warranty date is an estimate ({}). Check your invoice or warranty papers "
                         "before you send it.").format(BASIS_NL.get(basis, basis) if nl else basis))
    elif end and goodwill(cat, _euro(dev.get("price")), bought or installed, today):
        soft = True
        age = round((today - (bought or installed)).days / 365.25)
        warr = (f"Ik heb het apparaat ongeveer {age} jaar. Ik begrijp dat de garantie voorbij is en vraag u daarom om "
                "een oplossing uit coulance, of om advies over reparatie." if nl else
                f"I have had the device for about {age} years. I understand that the warranty is over, so I ask you "
                "for a goodwill solution, or advice on a repair.")
        tips.append("Op deze leeftijd is de kans op een claim klein. Daarom vraagt deze e-mail om coulance en doet hij "
                    "geen beroep op de wettelijke garantie." if nl else
                    "At this age a claim has a small chance. That is why this email asks for goodwill and does not "
                    "claim the legal guarantee.")
    elif end and maker:
        warr = (f"Volgens mijn gegevens liep de fabrieksgarantie tot {day_text(end, lang)}. Een {kind.lower()} hoort "
                "echter langer mee te gaan. Ik vraag u daarom om een oplossing uit coulance." if nl else
                f"As far as I know the manufacturer's warranty ran until {day_text(end, lang)}. A {kind.lower()} should "
                "however last longer, so I ask you for a goodwill solution.")
        tips.append("Garantie verlopen en de installateur weg? Vraag het merk toch om coulance." if nl else
                    "Warranty over and the installer gone? Ask the maker for goodwill anyway.")
    elif end:
        start = bought or installed           # the legal guarantee counts from the purchase
        age = (today - start).days / 365.25 if start else 0
        warr = (f"De fabrieksgarantie liep volgens mijn gegevens tot {day_text(end, lang)}. Een {kind.lower()} hoort "
                f"echter langer mee te gaan dan {num(age, lang)} jaar. Ik doe daarom ook een beroep op de wettelijke "
                "garantie (conformiteit, artikel 7:17 BW): het product moet de normale levensduur halen." if nl else
                f"As far as I know the maker's warranty ran until {day_text(end, lang)}. A {kind.lower()} should "
                f"however last longer than {age:.1f} years, so I also rely on the legal guarantee (Dutch Civil Code "
                "7:17): a product must last its normal lifetime.")
        tips.append("Garantie verlopen? Vraag het toch: veel installateurs en merken helpen uit coulance, en de "
                    "wettelijke garantie geldt zolang de normale levensduur." if nl else
                    "Warranty over? Ask anyway: many installers and brands help as a goodwill gesture, and the legal "
                    "guarantee lasts as long as the normal lifetime.")
    else:
        warr = ("Ik ga ervan uit dat dit onder de garantie valt." if nl else
                "I assume this is covered by the warranty.")
        tips.append("Geen aankoop- of installatiedatum bekend: vul die in de kluis in, dan rekent ZonTijd de "
                    "garantie uit." if nl else "No purchase or install date yet: add it in the vault and ZonTijd "
                    "works out the warranty.")
    if papers:
        warr += (" De factuur zit in de bijlage." if nl else " The invoice is attached.")

    if soft:
        ask = ("Wilt u met mij meedenken over een oplossing, bijvoorbeeld een reparatie of een tegemoetkoming in de "
               "kosten? Laat u mij vooraf weten wat het mij kost." if nl else
               "Could you help me find a solution, for example a repair or a contribution to the cost? Please tell me "
               "beforehand what it would cost me.")
    elif maker:
        ask = ("Wilt u mij laten weten hoe ik deze garantie bij u kan claimen? Kunt u ook een erkende installateur bij "
               "mij in de buurt noemen die de reparatie of vervanging namens u kan doen? Laat u mij weten of er kosten "
               "voor mij zijn, bijvoorbeeld voor arbeid." if nl else
               "Could you tell me how to claim this warranty with you? Could you also name a certified installer near "
               "me who can do the repair or replacement on your behalf? Please let me know if any costs are involved "
               "for me, for example labour.")
    elif enphase:
        ask = ("Enphase regelt vervanging via de installateur (een RMA-aanvraag). Wilt u een RMA aanvragen en een "
               "afspraak maken om de micro-omvormer te vervangen? Laat u mij weten of er kosten voor mij zijn." if nl
               else "Enphase handles replacements through the installer (an RMA request). Could you request an RMA "
               "and plan a visit to replace the microinverter? Please let me know if any costs are involved for me.")
    else:
        ask = ("Wilt u het apparaat kosteloos repareren of vervangen? Laat u mij weten wanneer u "
               "langs kunt komen of wat u verder van mij nodig heeft." if nl else
               "Could you repair or replace it free of charge? Please let me know when you can "
               "come by or what else you need from me.")

    if maker:
        greet = (f"Beste klantenservice{' van ' + brand if brand else ''}," if nl else
                 f"Dear {brand + ' ' if brand else ''}customer service,")
    else:
        greet = (f"Beste {seller_name}," if seller_name else "Geachte heer, mevrouw,") if nl else \
        (f"Dear {seller_name}," if seller_name else "Dear Sir or Madam,")
    intro = ("Ik wil graag een garantieclaim indienen voor het volgende apparaat:" if nl else
             "I would like to make a warranty claim for the following device:")
    if soft:
        intro = ("Ik vraag uw hulp bij het volgende apparaat:" if nl else
                 "I would like to ask for your help with the following device:")
    if maker:
        who = f" ({seller_name})" if seller_name else ""
        intro = (f"De installateur{who} bestaat niet meer, dus ik neem rechtstreeks contact met u op over uw "
                 "fabrieksgarantie. " if nl else f"The installer{who} is no longer in business, so I am contacting "
                 "you directly about your manufacturer's warranty. ") + intro
    h_prob, h_warr = ("Wat is er aan de hand", "Garantie") if nl else ("What is wrong", "Warranty")
    bye = "Met vriendelijke groet," if nl else "Kind regards,"
    you = "[uw naam]\n[telefoonnummer]" if nl else "[your name]\n[phone number]"
    body = "\n".join([greet, "", intro, "", *lines, "", h_prob, prob, "", h_warr, warr, "", ask, "", bye, "", you])
    head = ("Vraag om hulp" if nl else "Request for help") if soft else ("Garantieclaim" if nl else "Warranty claim")
    subject = f"{head}: {what}" + \
        (f", serienummer {serial}" if nl and serial else f", serial {serial}" if serial else "") + f" ({subject_issue})"
    to = "" if maker else recipient(dev)
    if maker:
        tips.append("Het e-mailadres of contactformulier van het merk staat op hun website onder Contact, Support of "
                    "Garantie. Meer tips: https://zontijd.nl/installateur-weg/" if nl else
                    "The maker's email or contact form is on their website under Contact, Support or Warranty. More "
                    "tips: https://zontijd.nl/installateur-weg/")
    elif not to:
        tips.append("Geen e-mailadres van de installateur in de kluis: vul het in bij 'Seller' (bijv. Solar BV, "
                    "info@solarbv.nl), dan staat het er de volgende keer in." if nl else
                    "No installer email in the vault: add it under 'Seller' (e.g. Solar Ltd, info@solar.example) and "
                    "it is filled in next time.")
    return {"to": to, "subject": subject, "body": body, "tips": tips}


def mailto(d: dict) -> str:
    q = urllib.parse.urlencode({"subject": d["subject"], "body": d["body"]}, quote_via=urllib.parse.quote)
    return f"mailto:{urllib.parse.quote(d['to'], safe='@')}?{q}"


# ---------------------------------------------------------------- pages

CLAIM_CSS = """
.cgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px}
.card{background:var(--surface);border-radius:18px;padding:18px 20px;box-shadow:var(--shadow);border:1px solid var(--ring)}
.card h3{margin:0 0 4px;font-size:18px}.csub{color:var(--ink2);font-size:14px;margin:0 0 10px}
.cbtn,button{display:inline-block;font:inherit;font-weight:600;background:var(--pill);color:var(--pill-ink);border:0;
border-radius:12px;padding:10px 18px;cursor:pointer;text-decoration:none;margin:4px 8px 4px 0}
.cbtn.alt{background:var(--chip);color:var(--ink)}
.ctop{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-bottom:18px}.ctop a,.clink{color:var(--car)}
.cmail label{display:block;font-size:13px;color:var(--ink2);margin:10px 0 4px}
.cmail input,.cmail textarea,.cform input,.cform textarea{font:inherit;font-size:15px;color:var(--ink);background:var(--tint);
border:1px solid var(--line);border-radius:10px;padding:9px 10px;width:100%}
.cmail textarea{min-height:420px;font-size:14px;line-height:1.5}
.cform{margin-bottom:16px;display:grid;grid-template-columns:2fr 1fr;gap:10px 14px}.cform .wide{grid-column:1/-1}
.cform label{display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--ink2)}
.ctips{background:var(--elec-soft);border-radius:12px;padding:10px 14px;margin:12px 0;font-size:14px}
.ctips p{margin:4px 0}
table.cproof{border-collapse:collapse;width:100%;font-size:13.5px;font-variant-numeric:tabular-nums}
.cproof th,.cproof td{text-align:right;padding:5px 4px;border-bottom:1px solid var(--line)}
.cproof th:first-child,.cproof td:first-child{text-align:left}.cproof .low{color:var(--bad);font-weight:700}
.cchart{width:100%;height:auto;display:block;margin:6px 0}
.cchart text{fill:var(--ink2);font-size:10px}.cchart .ax{stroke:var(--grid)}.cchart .bar{fill:var(--elec)}
.cchart .bar.low{fill:var(--gas)}.cchart .norm{stroke:var(--ink);stroke-dasharray:5 4;stroke-width:1.5}
.cchart .hit:hover+.bar,.cchart rect.bar:hover{opacity:.75}
.cnote{color:var(--ink2);font-size:13px}
@media (max-width:640px){.cform{grid-template-columns:1fr}}
@media print{.zbar,.ctop,.noprint{display:none!important}main{padding:0}.card{box-shadow:none;border:1px solid #ccc}
.cmail textarea{border:0;min-height:0;height:auto;resize:none}}
"""


def page(title: str, body: str) -> str:
    import dashboard
    return ("<!doctype html><html lang='en'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'><meta name='robots' content='noindex'>"
            f"<title>{_e(title)}</title><style>{dashboard.CSS}{CLAIM_CSS}</style></head><body>"
            f"{dashboard.brand_bar([('Insights', '/', False), ('Devices', '/vault', False), ('Claims', '/claim', True)])}"
            f"<main>{body}</main></body></html>")


def chart_svg(panel: dict, lang: str = "en") -> str:
    """Daily share of the middle panel for this panel; the dashed line is its own normal.
    Bad days in coral. One series, so no legend; the table below carries the numbers."""
    hist = panel["history"][-CHART_DAYS:]
    if not hist:
        return ""
    pid, n = panel["id"], len(hist)
    w, h, left, bottom, top = 380, 170, 30, 20, 12
    plot_w, plot_h = w - left - 6, h - bottom - top
    top_val = max(1.2, max(d["ratio"][pid] for d in hist) * 1.05, panel["normal"] * 1.1)
    y = lambda v: top + plot_h * (1 - v / top_val)   # noqa: E731
    step = plot_w / n
    bw = max(2.0, step - 2)
    first_bad = panel["since"].isoformat()
    out = [f"<svg class='cchart' viewBox='0 0 {w} {h}' role='img' aria-label='{_e(panel['name'])}: "
           f"{'share of the middle panel per day' if lang != 'nl' else 'aandeel van het middelste paneel per dag'}'>"]
    for v in (0, 0.5, 1.0):
        out.append(f"<line class='ax' x1='{left}' x2='{w - 6}' y1='{y(v):.1f}' y2='{y(v):.1f}'/>"
                   f"<text x='{left - 6}' y='{y(v) + 4:.1f}' text-anchor='end'>{v:.0%}</text>")
    for i, d in enumerate(hist):
        v = d["ratio"][pid]
        x = left + i * step + (step - bw) / 2
        hh = max(0.0, y(0) - y(v))
        r = min(4.0, bw / 2, hh)
        low = " low" if d["date"] >= first_bad else ""
        tip = f"{d['date']}: {v:.0%}" + (f", {d['kwh'][pid]:.2f} kWh" if pid in (d.get("kwh") or {}) else "")
        # rounded data end at the top, square at the baseline
        out.append(f"<path class='bar{low}' d='M{x:.1f},{y(0):.1f} V{y(0) - hh + r:.1f} "
                   f"Q{x:.1f},{y(0) - hh:.1f} {x + r:.1f},{y(0) - hh:.1f} H{x + bw - r:.1f} "
                   f"Q{x + bw:.1f},{y(0) - hh:.1f} {x + bw:.1f},{y(0) - hh + r:.1f} V{y(0):.1f} Z'>"
                   f"<title>{_e(tip)}</title></path>")
    ny = y(panel["normal"])
    out.append(f"<line class='norm' x1='{left}' x2='{w - 6}' y1='{ny:.1f}' y2='{ny:.1f}'/>"
               f"<text x='{w - 8}' y='{ny - 5:.1f}' text-anchor='end'>"
               f"{'normaal' if lang == 'nl' else 'normal'} {panel['normal']:.0%}</text>")
    for i in (0, n - 1):
        out.append(f"<text x='{left + i * step + step / 2:.1f}' y='{h - 6}' text-anchor='{'start' if i == 0 else 'end'}'>"
                   f"{hist[i]['date'][5:]}</text>")
    out.append("</svg>")
    return "".join(out)


def proof_table(st: dict, panel: dict, lang: str) -> str:
    nl = lang == "nl"
    rows = panel_rows(st, panel["id"])
    first_bad = panel["since"].isoformat()
    head = ("<tr><th>Datum</th><th>Dit paneel</th><th>Middelste paneel</th><th>Aandeel</th></tr>" if nl else
            "<tr><th>Date</th><th>This panel</th><th>Middle panel</th><th>Share</th></tr>")
    body = "".join(
        f"<tr><td>{r['date']}</td><td>{'' if r['kwh'] is None else num(r['kwh'], lang, 2) + ' kWh'}</td>"
        f"<td>{'' if r['mid'] is None else num(r['mid'], lang, 2) + ' kWh'}</td>"
        f"<td{' class=low' if r['date'] >= first_bad else ''}>{r['share']:.0%}</td></tr>" for r in rows)
    return f"<div style='overflow-x:auto'><table class='cproof'>{head}{body}</table></div>"


def lang_links(path: str, query: dict, lang: str) -> str:
    def link(code, label):
        q = dict(query, lang=code)
        here = " style='font-weight:700'" if code == lang else ""
        return f"<a class='clink'{here} href='{_e(path)}?{_e(urllib.parse.urlencode(q))}'>{label}</a>"
    return f"<span>{link('nl', 'Nederlands')} · {link('en', 'English')}</span>"


def mail_block(d: dict, lang: str, files: list[tuple[str, str]], pdf: bool = True) -> str:
    nl = lang == "nl"
    attach = "".join(f"<li><a class='clink' href='{_e(href)}' target='_blank'>{_e(label)}</a></li>" for label, href in files)
    tips = "".join(f"<p>{_e(t)}</p>" for t in d["tips"])
    return (
        "<div class='card cmail'>"
        + (f"<div class='ctips noprint'>{tips}</div>" if tips else "")
        + f"<label>{'Aan' if nl else 'To'}</label><input id='cto' value='{_e(d['to'])}' "
        f"placeholder='{'e-mail van de installateur' if nl else 'installer email'}'>"
        f"<label>{'Onderwerp' if nl else 'Subject'}</label><input id='csub' value='{_e(d['subject'])}'>"
        f"<label>{'Bericht (pas aan wat je wilt)' if nl else 'Message (change what you like)'}</label>"
        f"<textarea id='cbody'>{_e(d['body'])}</textarea>"
        "<div class='noprint'>"
        f"<a class='cbtn' id='cgo' href='{_e(mailto(d))}'>{'Open in mijn mail-app' if nl else 'Open in my mail app'}</a>"
        f"<button class='alt' type='button' id='ccopy'>{'Kopieer de tekst' if nl else 'Copy the text'}</button>"
        + (f"<button class='alt' type='button' onclick='window.print()'>{'Bewijs als pdf opslaan' if nl else 'Save proof as PDF'}</button>"
           if pdf else "")
        + "</div>"
        + (f"<p class='cnote noprint'>{'Voeg toe als bijlage:' if nl else 'Attach:'}</p><ul class='noprint'>{attach}</ul>"
           if attach else "")
        + "</div>"
        "<script>(function(){var to=document.getElementById('cto'),s=document.getElementById('csub'),"
        "b=document.getElementById('cbody'),go=document.getElementById('cgo');"
        "function upd(){go.href='mailto:'+encodeURIComponent(to.value).replace('%40','@')+'?subject='+"
        "encodeURIComponent(s.value)+'&body='+encodeURIComponent(b.value);}"
        "[to,s,b].forEach(function(el){el.addEventListener('input',upd)});"
        "document.getElementById('ccopy').onclick=function(){var t=s.value+'\\n\\n'+b.value;"
        "(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(function(){"
        f"this.textContent='{'Gekopieerd' if nl else 'Copied'}'}}.bind(this),function(){{b.select();document.execCommand('copy')}});}};"
        "})();</script>")


def paper_links(dev: dict | None, nl: bool = False) -> list[tuple[str, str]]:
    if not dev:
        return []
    names = {"invoice": "factuur", "receipt": "bon", "warranty": "garantiebewijs", "type plate": "typeplaatje",
             "manual": "handleiding"} if nl else {}
    return [(f"{names.get(f['kind'], f['kind'].replace('-', ' '))} ({f['name']})", f"/vault/file/{dev['id']}/{f['name']}")
            for f in dev.get("files", [])]


def render_index(data: dict, st: dict, today: date) -> str:
    weak = weak_panels(st)
    parts = ["<header><div><p class='eyebrow'>On this phone only</p><h1>Warranty claims</h1></div></header>",
             "<div class='ctop'><a href='/vault'>Device vault</a><a href='/'>Back to insights</a></div>",
             "<h2>Solar panels</h2>"]
    if weak:
        cards = []
        for p in weak:
            line = ("Produces nothing since " if p["kind"] == "silent" else f"{p['less']:.0%} less than normal since ") \
                + f"{p['since']:%-d %b %Y}"
            cards.append(f"<div class='card'><h3>{_e(p['name'])}</h3><p class='csub'>{_e(line)}"
                         + (f" · about {p['lost_kwh']:.1f} kWh lost" if p["lost_kwh"] >= 0.5 else "") + "</p>"
                         f"<a class='cbtn' href='/claim/panel/{_e(urllib.parse.quote(p['id']))}'>Draft the claim</a></div>")
        parts.append("<div class='cgrid'>" + "".join(cards) + "</div>")
    elif st.get("days"):
        parts.append(f"<p class='cnote'>All panels look normal ({len(st['days'])} days compared). When one gives "
                     "clearly less for 3 days, or nothing, you get a message and the claim is ready here.</p>")
    else:
        parts.append("<p class='cnote'>No panel data yet. The panel check needs a system that reports per panel "
                     "(Enphase, Hoymiles via OpenDTU/AhoyDTU, APsystems, or Home Assistant): see the top of "
                     "panels.py. After about 2 weeks it can spot a weak panel.</p>")
    if st.get("days"):
        parts.append("<p><a class='clink' href='/claim/panels.csv'>All panels, kWh per day (csv)</a></p>")
    parts.append("<h2>Any other device</h2>")
    devs = data.get("devices", [])
    if devs:
        cards = []
        for dev in devs:
            end, basis = vault.warranty_end(dev)
            w = ("warranty unknown (no date)" if not end else
                 f"warranty ended {end:%-d %b %Y}" if end < today else f"warranty until {end:%-d %b %Y} · {basis}")
            cards.append(f"<div class='card'><h3>{_e(dev.get('name'))}</h3><p class='csub'>{_e(w)}</p>"
                         f"<a class='cbtn alt' href='/claim/{_e(dev['id'])}'>Something broken? Draft a claim</a></div>")
        parts.append("<div class='cgrid'>" + "".join(cards) + "</div>")
    else:
        parts.append("<p class='cnote'>The device vault is empty. <a class='clink' href='/vault'>Fill it in from your "
                     "systems</a> first, so serial numbers and install dates go into the email by themselves.</p>")
    parts.append("<footer>Drafts only: nothing is sent until you press send in your own mail app. Everything stays on "
                 "this phone.</footer>")
    return page("ZonTijd warranty claims", "".join(parts))


def render_panel(data: dict, st: dict, pid: str, today: date, lang: str = "nl") -> str | None:
    p = next((w for w in weak_panels(st) if w["id"] == pid), None)
    if not p:
        return None
    nl = lang == "nl"
    dev = device_for_panel(data, pid) or {"id": "", "name": "Solar panel", "category": "solar_inverter"}
    d = draft(dev, today, lang, panel=p, house=data.get("house"))
    files = [("Panel readings per day (csv)" if not nl else "Metingen per dag (csv)", "/claim/panels.csv")]
    files += paper_links(dev if dev.get("id") else None, nl)
    parts = [f"<header><div><p class='eyebrow'>{'Garantieclaim' if nl else 'Warranty claim'}</p>"
             f"<h1>{_e(p['name'])}</h1></div></header>",
             f"<div class='ctop'><a href='/claim'>{'Alle claims' if nl else 'All claims'}</a>"
             f"{lang_links('/claim/panel/' + urllib.parse.quote(pid), {}, lang)}</div>"]
    if not dev.get("id"):
        parts.append(f"<p class='ctips noprint'>{'Je zonnepanelen staan nog niet in de kluis, dus serienummer en installatiedatum ontbreken. ' if nl else 'Your solar system is not in the vault yet, so serial number and install date are missing. '}"
                     f"<a class='clink' href='/vault'>{'Vul de kluis' if nl else 'Fill in the vault'}</a></p>")
    parts.append(mail_block(d, lang, files))
    parts.append(f"<h2>{'Bewijs' if nl else 'Proof'}</h2><div class='card'><p class='csub'>"
                 + (f"Elke dag: wat {_e(p['name'])} gaf als deel van het middelste paneel op hetzelfde dak. Het weer "
                    "raakt alle panelen gelijk, dus een lagere balk is het paneel zelf. Rood = sinds de storing."
                    if nl else
                    f"Each day: what {_e(p['name'])} gave as a share of the middle panel on the same roof. Weather "
                    "hits all panels alike, so a lower bar is the panel itself. Coral = since the fault.")
                 + "</p>" + chart_svg(p, lang) + proof_table(st, p, lang) + "</div>")
    return page(f"Claim · {p['name']}", "".join(parts))


def render_device(data: dict, dev_id: str, today: date, lang: str = "nl", fault: str = "",
                  since: str = "") -> str | None:
    dev = vault.find(data, dev_id)
    if not dev:
        return None
    nl = lang == "nl"
    d = draft(dev, today, lang, fault=fault, since=since, house=data.get("house"))
    path = f"/claim/{dev_id}"
    parts = [f"<header><div><p class='eyebrow'>{'Garantieclaim' if nl else 'Warranty claim'}</p>"
             f"<h1>{_e(dev.get('name'))}</h1></div></header>",
             f"<div class='ctop'><a href='/claim'>{'Alle claims' if nl else 'All claims'}</a>"
             f"{lang_links(path, {k: v for k, v in (('fault', fault), ('since', since)) if v}, lang)}</div>",
             f"<form class='card cform noprint' method='get' action='{_e(path)}'><input type='hidden' name='lang' value='{lang}'>"
             f"<label>{'Wat is er mis?' if nl else 'What is wrong?'}<input name='fault' value='{_e(fault)}' "
             f"placeholder=\"{'bijv. geeft foutcode E9 en pompt niet af' if nl else 'e.g. shows error E9 and does not drain'}\"></label>"
             f"<label>{'Sinds wanneer?' if nl else 'Since when?'}<input type='date' name='since' value='{_e(since)}'></label>"
             f"<div class='wide'><button type='submit'>{'Zet het in de e-mail' if nl else 'Put it in the email'}</button></div></form>",
             mail_block(d, lang, paper_links(dev, nl))]
    return page(f"Claim · {dev.get('name')}", "".join(parts))


def main() -> int:
    st = panels.load_state()
    weak = weak_panels(st)
    if not weak:
        print(f"No faulty panels found ({len(st.get('days', []))} days of history). "
              "Pages: http://<phone>:8765/claim")
        return 0
    data = vault.load()
    for p in weak:
        dev = device_for_panel(data, p["id"]) or {"name": "Solar panel", "category": "solar_inverter"}
        d = draft(dev, date.today(), "nl", panel=p, house=data.get("house"))
        print(f"To: {d['to'] or '(installer)'}\nSubject: {d['subject']}\n\n{d['body']}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
