"""Book a service: a ready-to-send email to the installer when a device's service or filters are due.

When the device vault (vault.py) says a service or filter change is due (or within 30 days), this drafts
the email that books it: device, brand, model, serial number, install date, last service and what is due,
with the installer's email from the device's Seller field. Your name, phone, address and the days that
suit you go in as [placeholders] or, filled in on the page, straight into the text. Dutch or English.

Where it shows up:
  phone   http://<phone>:8765/vault/book            devices with upkeep due, each with its email
          http://<phone>:8765/vault/book/<device>   the email for one device (copy, or open in the mail app)
          The daily ntfy reminder opens it with one tap; with email alerts (mail.py) the email itself
          has the draft inside, ready to forward.
  website https://zontijd.nl/apparaten/ (web/apparaten/vault.js booking(), the same text as here)

Installer stopped (installer_status "gone")? The email goes to a new company instead, with a pointer to
https://zontijd.nl/installateur-weg/.

Try it by hand:  python booking.py
"""

from __future__ import annotations

from datetime import date

import claims
import vault

TASK_WORDS = {"service": ("onderhoudsbeurt", "service"), "filters": ("nieuwe filters", "new filters")}
LAST_WORDS = {"service": ("Laatste onderhoudsbeurt", "Last service"),
              "filters": ("Laatste filterwissel", "Filters last changed")}
SITE = "https://zontijd.nl"
HOMES_MAX = 50                    # "Samen met de straat": at most this many homes in one group request


def kind_text(cat: str, nl: bool) -> str:
    if nl:
        return claims.KIND_NL.get(cat, "apparaat")
    label = vault.CATEGORIES[cat][0]
    return label if len(label) > 1 and label[1].isupper() else label[:1].lower() + label[1:]


def due_tasks(dev: dict, today: date) -> list[dict]:
    """Upkeep that is due now or within SERVICE_WARN_DAYS (the same window as the reminders)."""
    return [t for t in vault.status(dev, today)["tasks"] if t["in"] is not None and t["in"] <= vault.SERVICE_WARN_DAYS]


def due_devices(data: dict, today: date) -> list[dict]:
    return [d for d in data.get("devices", []) if due_tasks(d, today)]


def draft(dev: dict, today: date, lang: str = "nl", house: dict | None = None, you: dict | None = None) -> dict:
    """{"to", "subject", "body", "tips", "due"}. tips are for the owner, not part of the email.
    you: optional {"name", "phone", "address", "dates"}; what is missing becomes a [placeholder].
    With {"homes": 2 or more, "brands"} it asks a group price for the street instead of planning one visit."""
    nl = lang != "en"
    lang = "nl" if nl else "en"
    you = {k: str(v or "").strip() for k, v in (you or {}).items()}
    st = vault.status(dev, today)
    todo = [t for t in st["tasks"] if t["in"] is not None and t["in"] <= vault.SERVICE_WARN_DAYS]
    due = bool(todo)
    service_task = [t for t in st["tasks"] if t["task"] == "service"]
    homes = min(int(vault._num(you.get("homes")) or 0), HOMES_MAX) if service_task else 0
    homes = homes if homes >= 2 else 0
    if not todo or homes:  # nothing due yet: book the next service anyway (or whatever upkeep it has)
        todo = service_task or st["tasks"]
    names = [t["task"] for t in todo]
    service = "service" in names or not names
    cat = vault.category(dev)
    kind = kind_text(cat, nl)
    brand = (dev.get("brand") or "").strip()
    model = (dev.get("model") or "").strip()
    what = " ".join(x for x in (brand, model) if x) or (dev.get("name") or "").strip() or kind
    serial = (dev.get("serial") or "").strip()
    if len(serial) > 60:
        serial = ""
    installed, bought = vault.parse_day(dev.get("installed")), vault.parse_day(dev.get("bought"))
    seller = (dev.get("seller") or "").strip()
    seller_name = claims.EMAIL.sub("", seller).strip(" ,;<>()") if seller else ""
    gone = dev.get("installer_status") == "gone"
    house = house or {}
    where = you.get("address") or ", ".join(x for x in (house.get("address"), house.get("postcode")) if x)

    if installed:
        start = ("Geïnstalleerd op" if nl else "Installed on", claims.day_text(installed, lang))
    elif bought:
        start = ("Gekocht op" if nl else "Bought on", claims.day_text(bought, lang))
    elif dev.get("date_known") == "house":
        year = str(dev.get("about_year") or "").strip()
        start = ("Geïnstalleerd" if nl else "Installed",
                 ("zat al in het huis" if nl else "came with the house")
                 + ((f", gemaakt rond {year}" if nl else f", made around {year}") if year.isdigit() else ""))
    else:
        start = ("", "")

    def when(t: dict) -> str:
        if t.get("unknown"):
            return "laatste keer niet bekend" if nl else "last time not known"
        if not t["next"]:
            return ""
        d = claims.day_text(t["next"], lang)
        if t["in"] <= 0:
            return f"nodig sinds {d}" if nl else f"due since {d}"
        if t["in"] <= vault.SERVICE_WARN_DAYS:
            return f"nodig op {d}" if nl else f"due on {d}"
        return f"volgende keer op {d}" if nl else f"next on {d}"

    needs = []
    for t in todo:
        word = TASK_WORDS.get(t["task"], (t["label"].lower(), t["label"].lower()))[0 if nl else 1]
        every = f"elke {t['months']} maanden" if nl else f"every {t['months']} months"
        w = when(t)
        needs.append(f"{word} ({every})" + (f", {w}" if w else ""))
    lasts = []
    for t in todo:
        label = LAST_WORDS.get(t["task"], (t["label"], t["label"]))[0 if nl else 1]
        lasts.append((label, claims.day_text(t["last"], lang) if t["last"] else ("niet bekend" if nl else "not known")))

    facts = [("Apparaat" if nl else "Device", what if what == kind else f"{what}, {kind}"),
             ("Serienummer" if nl else "Serial number", serial), start, *lasts,
             ("Wat er nodig is" if nl else "What is due", "; ".join(needs)),
             ("Geïnstalleerd door" if nl else "Installed by",
              seller_name + (" (bestaat niet meer)" if nl else " (no longer in business)") if gone and seller_name else ""),
             ("Adres" if nl else "Address", where or ("[adres]" if nl else "[address]"))]
    lines = [f"- {k}: {v}" for k, v in facts if k and v]

    if gone or not seller_name:
        greet = "Geachte heer, mevrouw," if nl else "Dear Sir or Madam,"
    else:
        greet = f"Beste {seller_name}," if nl else f"Dear {seller_name},"
    if service:
        intro = ("Graag maak ik een afspraak voor onderhoud aan het volgende apparaat:" if nl else
                 "I would like to book a service for the following device:")
    else:
        intro = (f"Mijn {kind} heeft nieuwe filters nodig. Het gaat om dit apparaat:" if nl else
                 f"My {kind} needs new filters. This is the device:")
    if homes:
        intro = ("Graag vraag ik een groepsprijs aan voor onderhoud. Bij mij gaat het om dit apparaat:" if nl else
                 "I would like to ask for a group price for a service. In my home it is this device:")
    if gone:
        who = f" ({seller_name})" if seller_name else ""
        intro = (f"Het bedrijf dat dit apparaat installeerde{who} bestaat niet meer. Daarom zoek ik een nieuw bedrijf "
                 "voor het onderhoud. " if nl else f"The company that installed this device{who} is no longer in "
                 "business, so I am looking for a new company to service it. ") + intro

    dates = you.get("dates") or ("[2 of 3 dagen die mij uitkomen]" if nl else "[2 or 3 days that suit me]")
    if service:
        ask = (f"Kunt u een afspraak met mij inplannen? Deze dagen komen mij goed uit: {dates}. Laat u ook weten wat "
               "de beurt kost, of dat hij onder mijn onderhoudscontract valt?" if nl else
               f"Could you schedule a visit? These days suit me: {dates}. Could you also tell me what the service "
               "costs, or whether it falls under my service contract?")
        if "filters" in names:
            ask += " Wilt u bij de beurt ook nieuwe filters plaatsen?" if nl else \
                " Could you also fit new filters during the visit?"
    else:
        ask = (f"Kunt u nieuwe filters leveren? Laat u weten welk type ik nodig heb en wat ze kosten. Komt u ze liever "
               f"zelf vervangen, dan komen deze dagen mij goed uit: {dates}." if nl else
               "Could you supply new filters? Please let me know which type I need and what they cost. If you'd "
               f"rather come and replace them, these days suit me: {dates}.")
    if homes:
        brands = " ".join((you.get("brands") or "").split())[:300]
        ask = (f"We zijn met {homes} woningen in dezelfde straat die onderhoud willen laten doen. Merken: "
               f"{brands or '[merken en types]'}. Wat is uw prijs per woning als u alles op één dag doet? Kunt u al deze "
               "merken onderhouden, en blijft de fabrieksgarantie daarbij geldig? Elke woning maakt zelf de afspraak en "
               "betaalt zelf." if nl else
               f"We are {homes} homes in the same street that want a service. Brands: {brands or '[brands and types]'}. "
               "What is your price per home if you do them all on one day? Can you service all these brands, and does "
               "the maker's warranty stay valid? Each home makes its own appointment and pays its own bill.")
    paras = [greet, "", intro, "", *lines, ""]
    if service and st["warranty_end"] and st["days_left"] is not None and st["days_left"] >= 0:
        paras += [(f"Het apparaat valt nog onder de garantie (tot {claims.day_text(st['warranty_end'], lang)}). Ik laat "
                   "het onderhoud graag op tijd doen, zodat die blijft gelden." if nl else
                   f"The device is still under warranty (until {claims.day_text(st['warranty_end'], lang)}). I want "
                   "the service done on time so the warranty stays valid."), ""]
    bye = "Met vriendelijke groet," if nl else "Kind regards,"
    paras += [ask, "", bye, "", you.get("name") or ("[uw naam]" if nl else "[your name]"),
              you.get("phone") or ("[telefoonnummer]" if nl else "[phone number]")]
    body = "\n".join(paras)

    head = (f"Onderhoud inplannen: {what}" if nl else f"Booking a service: {what}") if service else \
        (f"Nieuwe filters: {what}" if nl else f"New filters: {what}")
    if homes:
        head = f"Groepsprijs voor onderhoud, {homes} woningen: {what}" if nl else \
            f"Group price for a service, {homes} homes: {what}"
    subject = head + ((f", serienummer {serial}" if nl else f", serial {serial}") if serial else "")
    to = "" if gone else claims.recipient(dev)

    tips = []
    if gone:
        tips.append("Je installateur is gestopt: elk erkend installatiebedrijf in de buurt kan het onderhoud doen. Zet "
                    f"hun e-mailadres bij 'Aan'. Tips: {SITE}/installateur-weg/" if nl else
                    "Your installer has stopped: any certified installer nearby can do the service. Put their email "
                    f"under 'To'. Tips: {SITE}/installateur-weg/")
    elif not to:
        tips.append("Geen e-mailadres van de installateur bekend: zet het bij 'Verkoper' (bijv. Zon BV, info@zonbv.nl), "
                    "dan staat het er de volgende keer in." if nl else
                    "No installer email yet: add it under 'Seller' (e.g. Solar Ltd, info@solar.example) and it is "
                    "filled in next time.")
    if "filters" in names:
        tips.append("Filters vervangen lukt meestal ook zelf: het type staat in de handleiding of op de unit." if nl else
                    "You can usually replace filters yourself: the type is in the manual or on the unit.")
    if homes:
        tips.append("Vergelijk de groepsprijs met je normale prijs, en kijk eerst in je eigen onderhoudscontract." if nl
                    else "Compare the group price with your normal price, and check your own service contract first.")
    tips.append("Is het gedaan? Noteer het bij het apparaat, dan rekent ZonTijd de volgende keer uit." if nl else
                "Done? Log it with the device and ZonTijd works out the next one.")
    return {"to": to, "subject": subject, "body": body, "tips": tips, "due": due}


def email_text(data: dict, dev_ids: list[str], today: date, lang: str = "nl", base: str = "") -> str:
    """The drafts to put under a reminder email (mail.py), one per device, ready to forward."""
    nl = lang != "en"
    out = []
    for dev_id in dev_ids:
        dev = vault.find(data, dev_id)
        if not dev:
            continue
        d = draft(dev, today, lang, house=data.get("house"))
        head = (f"Kant-en-klare e-mail om {dev.get('name') or 'het apparaat'} in te plannen. Kopieer hem, vul de "
                "[haakjes] in en stuur hem naar je installateur:" if nl else
                f"A ready-made email to book {dev.get('name') or 'the device'}. Copy it, fill in the [brackets] and "
                "send it to your installer:")
        page = (f"\nOp je telefoon (thuis-wifi): {base}/vault/book/{dev_id}" if nl else
                f"\nOn your phone (home Wi-Fi): {base}/vault/book/{dev_id}") if base else ""
        out.append("\n".join([
            "—" * 20, head + page, "",
            f"{'Aan' if nl else 'To'}: {d['to'] or ('[e-mail van de installateur]' if nl else '[installer email]')}",
            f"{'Onderwerp' if nl else 'Subject'}: {d['subject']}", "", d["body"]]))
    return ("\n\n" + "\n\n".join(out)) if out else ""


# ---------------------------------------------------------------- phone pages

BOOK_CSS = """
.bform{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px 14px;margin-bottom:16px}
.bform label{display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--ink2)}.bform .wide{grid-column:1/-1}
.bform input{font:inherit;font-size:15px;color:var(--ink);background:var(--tint);border:1px solid var(--line);
border-radius:10px;padding:9px 10px;width:100%}
.blist{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:10px}
.blist li{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}
"""


def render_index(data: dict, today: date) -> str:
    due = due_devices(data, today)
    rows = []
    for dev in due:
        t = due_tasks(dev, today)[0]
        late = t.get("unknown") or t["in"] <= 0
        rows.append(f"<li><b>{claims._e(dev.get('name'))}</b><span class='cnote'>{claims._e(t['label'])} "
                    f"{'due now' if late else 'due ' + claims.day_text(t['next'], 'en')}</span>"
                    f"<a class='cbtn' href='/vault/book/{claims._e(dev['id'])}'>Write the email</a></li>")
    body = ("<header><div><p class='eyebrow'>On this phone only</p><h1>Book a service</h1></div></header>"
            "<div class='ctop'><a href='/vault'>Device vault</a></div><div class='card'>"
            + (f"<ul class='blist'>{''.join(rows)}</ul>" if rows else
               "<p>Nothing due in the next 30 days. Each device in the vault also has a "
               "“Book a service” link for any time.</p>")
            + "</div>")
    return claims.page("Book a service", f"<style>{BOOK_CSS}</style>" + body)


def render_device(data: dict, dev_id: str, today: date, lang: str = "nl", you: dict | None = None) -> str | None:
    dev = vault.find(data, dev_id)
    if not dev:
        return None
    nl = lang != "en"
    lang = "nl" if nl else "en"
    you = you or {}
    d = draft(dev, today, lang, house=data.get("house"), you=you)
    path = f"/vault/book/{dev_id}"

    def inp(label, name, hint=""):
        return (f"<label>{label}<input name='{name}' value='{claims._e(you.get(name, ''))}' "
                f"placeholder=\"{claims._e(hint)}\"></label>")
    parts = [f"<header><div><p class='eyebrow'>{'Onderhoud inplannen' if nl else 'Book a service'}</p>"
             f"<h1>{claims._e(dev.get('name'))}</h1></div></header>",
             f"<div class='ctop'><a href='/vault'>{'Apparatenkluis' if nl else 'Device vault'}</a>"
             f"{claims.lang_links(path, {k: v for k, v in you.items() if v}, lang)}</div>",
             f"<form class='card bform noprint' method='get' action='{claims._e(path)}'>"
             f"<input type='hidden' name='lang' value='{lang}'>"
             + inp("Je naam" if nl else "Your name", "name")
             + inp("Telefoon" if nl else "Phone", "phone")
             + inp("Dagen die je uitkomen" if nl else "Days that suit you", "dates",
                   "bijv. di 13 jan ochtend, do 15 jan" if nl else "e.g. Tue 13 Jan morning, Thu 15 Jan")
             + inp("Adres (als het anders is)" if nl else "Address (if different)", "address")
             + f"<div class='wide'><button type='submit'>{'Zet het in de e-mail' if nl else 'Put it in the email'}"
             "</button></div></form>",
             claims.mail_block(d, lang, [], pdf=False)]
    return claims.page(("Onderhoud · " if nl else "Service · ") + str(dev.get("name")),
                       f"<style>{BOOK_CSS}</style>" + "".join(parts))


def query_you(q: dict) -> dict:
    return {k: str(q.get(k, ""))[:200] for k in ("name", "phone", "dates", "address") if q.get(k)}


def main() -> int:
    data = vault.load()
    today = date.today()
    due = due_devices(data, today)
    if not due:
        print("Nothing due in the next 30 days. Pages: http://<phone>:8765/vault/book")
        return 0
    for dev in due:
        d = draft(dev, today, "nl", house=data.get("house"))
        print(f"To: {d['to'] or '(installer)'}\nSubject: {d['subject']}\n\n{d['body']}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
