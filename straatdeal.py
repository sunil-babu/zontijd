#!/usr/bin/env python3
"""Straatdeal: neighbours who share one contractor (zontijd.nl/straatdeal/). This is the owner's side.

  python straatdeal.py add                        a new offer from a contractor (asks what it needs)
  python straatdeal.py list                       offers and streets, with the number of homes
  python straatdeal.py date <street> 2027-03-12 --time "09:00-13:00"    propose a day; everyone gets a mail
  python straatdeal.py export <street>            the list for the contractor: only homes that said yes
  python straatdeal.py done <street> --homes 5    the work is done (and what to invoice, if he pays a fee)
  python straatdeal.py close <street or offer>    stop; everyone who takes part gets a mail

<street> is the code of 6 characters in the list. `daily` is for the GitHub job (plus.yml): it closes the
answering time, sends waiting mails and deletes old data. It prints numbers only, because its log is public.
Switch it on first: sh setup_straatdeal.sh test   (only you see it), later: on
Uses the address and job token in ~/.zontijd-plus (setup_plus.sh), or PLUS_API and PLUS_JOB_TOKEN.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
import urllib.error
import urllib.parse
from datetime import date, timedelta

import gift
import plus_cloud

SERVICES = {"panel": "Solar panel cleaning", "goot": "Gutter cleaning", "raam": "Window cleaning", "combi": "Solar panels and gutters"}
# What each service covers, as a first suggestion: [Dutch, English].
WHAT = {"panel": ("Tot 12 zonnepanelen", "Up to 12 solar panels"), "goot": ("Dakgoot voor en achter", "Gutter, front and back"),
        "raam": ("Alle ramen aan de buitenkant", "All windows, on the outside"), "combi": ("Tot 12 zonnepanelen, en de dakgoot voor en achter", "Up to 12 solar panels, and the gutter, front and back")}
ERRORS = {"street_off": "Straatdeal is switched off. Run: sh setup_straatdeal.sh test   (or: on)",
          "not_open": "This street has a date already, or it is closed. See: python straatdeal.py list",
          "not_set": "This street has no fixed day yet, or the day still has to come. See: python straatdeal.py list",
          "unknown_group": "No such street or offer. See: python straatdeal.py list",
          "forbidden": gift.ERRORS["forbidden"], "not_found": "The Worker does not know Straatdeal yet. Run: sh setup_straatdeal.sh test"}


def call(method: str, path: str, body=None) -> dict:
    base, token, _ = gift.config()
    if not base or not token:
        raise SystemExit("No address or job token: run this where ~/.zontijd-plus is, or set PLUS_API and PLUS_JOB_TOKEN.")
    try:
        return plus_cloud.api(base, token, method, "/api/job/street" + path, body)
    except urllib.error.HTTPError as exc:
        try:
            b = json.loads(exc.read())
        except ValueError:
            b = {}
        code = b.get("error", "")
        if code == "bad_deal":
            raise SystemExit(f"The offer was not saved: check '{b.get('field')}'.") from None
        if code == "too_few":
            raise SystemExit(f"Only {b['homes']} homes so far; this contractor needs {b['min_homes']}.") from None
        if code == "bad_day":
            raise SystemExit(f"Pick a day after {gift.day(b['answer_by'])} (people get until then to answer) and not after {gift.day(b['valid_until'])}.") from None
        if code == "bad_count":
            raise SystemExit(f"{b['yes']} homes said yes, so it can't be more than that.") from None
        raise SystemExit(ERRORS.get(code) or f"The Worker said {exc.code} {code}") from None
    except urllib.error.URLError as exc:
        raise SystemExit(f"No connection to the Worker: {exc.reason}") from None


def euro(cents: int) -> str:
    return f"€{cents / 100:.2f}".removesuffix(".00")


def cents(text: str) -> int:
    """'89', '69,50' or '€ 69.50' in cents."""
    t = text.replace("€", "").strip().replace(",", ".")
    if not re.fullmatch(r"\d{1,5}(\.\d{1,2})?", t):
        raise ValueError("an amount like 89 or 69,50")
    whole, _, part = t.partition(".")
    return int(whole) * 100 + int((part + "00")[:2])


def ask(question: str, read=lambda t: t, default: str = "") -> object:
    while True:
        got = input(question + (f" [{default}]" if default else "") + ": ").strip() or default
        try:
            if not got:
                raise ValueError("something")
            return read(got)
        except ValueError as exc:
            print(f"  Fill in {exc}.")


def _service(t: str) -> str:
    if t not in SERVICES:
        raise ValueError("one of: " + ", ".join(SERVICES))
    return t


def _kvk(t: str) -> str:
    t = t.replace(" ", "")
    if not re.fullmatch(r"\d{8}", t):
        raise ValueError("8 digits")
    return t


def _area(t: str) -> list[str]:
    got = re.findall(r"\d+", t)
    if not got or not all(re.fullmatch(r"[1-9]\d{3}", x) for x in got):
        raise ValueError("4-digit postcodes, like 2151, 2152")
    return got


def _day(t: str) -> str:
    try:
        return date.fromisoformat(t).isoformat()
    except ValueError:
        raise ValueError("a date like 2027-06-30") from None


def _number(t: str) -> int:
    if not re.fullmatch(r"\d{1,2}", t) or int(t) < 1:
        raise ValueError("a number from 1")
    return int(t)


def _yes(t: str) -> bool:
    return t.lower() in ("yes", "y", "ja", "j")


def add() -> None:
    print("A new offer. Use only what the contractor agreed to in writing; it is on the page as you type it.\n")
    for k, v in SERVICES.items():
        print(f"  {k:6} {v}")
    d: dict = {"service": ask("Which service", _service)}
    d["contractor"] = ask("Name of the contractor")
    d["contact"] = ask("His phone number or email address (on the page and in the mails)")
    d["kvk"] = ask("KVK number", _kvk)
    seen = ask("Did you see his KVK registration AND his liability insurance yourself? yes/no", _yes, "no")
    d["checked"] = date.today().isoformat() if seen else None
    d["area"] = ask("Which postcodes, only the 4 digits", _area)
    while True:
        d["p1"], d["p3"], d["p6"] = (ask(f"Price per home incl. VAT, {t}", cents) for t in ("1 or 2 homes", "from 3 homes", "from 6 homes"))
        if d["p1"] >= d["p3"] >= d["p6"] > 0:
            break
        print("  With more homes the price must stay the same or go down.")
    nl, en = WHAT[d["service"]]
    d["what_nl"], d["what_en"] = ask("What people get, in Dutch", default=nl), ask("The same in English", default=en)
    d["not_nl"], d["not_en"] = ask("What is NOT included, in Dutch", default="Moeilijk bereikbare of hoge daken"), ask("The same in English", default="Roofs that are high or hard to reach")
    d["min_homes"] = ask("From how many homes does he come", _number, "3")
    d["valid_until"] = ask("Until when are these prices valid (YYYY-MM-DD)", _day)
    d["fee"] = ask("What does he pay ZonTijd per finished home (0 = nothing; if he pays, the page says so)", cents, "0")
    print(f"\n{SERVICES[d['service']]} by {d['contractor']}: {euro(d['p1'])}, from 3 homes {euro(d['p3'])}, from 6 homes {euro(d['p6'])}, incl. VAT.")
    print(f"Postcodes {', '.join(d['area'])}. Fee per home: {euro(d['fee'])}. " + ("" if d["checked"] else "The page will NOT say that you checked him."))
    if not ask("Save this offer? yes/no", _yes, "no"):
        print("Nothing saved.")
        return
    print(f"Saved. Offer {call('POST', '/deal', d)['deal']['id']}. See it: python straatdeal.py list")


def show() -> None:
    r = call("GET", "")
    print({"test": "TEST: only visible after opening zontijd.nl/straatdeal/?test\n", "on": "ON: everybody can see it\n"}.get(r["mode"], ""))
    if not r["deals"]:
        print("No offers yet. Make one: python straatdeal.py add")
    for d in r["deals"]:
        state = "closed" if d["status"] != "open" else "ran out" if d["valid_until"] < date.today().isoformat() else "open"
        print(f"Offer {d['id']}  {SERVICES[d['service']]}, {d['contractor']}  ({state}, until {gift.day(d['valid_until'])})")
        for g in (x for x in r["groups"] if x["deal"] == d["id"]):
            text = {"open": f"{g['homes']} of {d['min_homes']} homes" + ("  → propose a date" if g["homes"] >= d["min_homes"] else ""),
                    "dated": f"asked for {gift.day(g['day'])} at {euro(g['price'] or 0)}: {g['yes']} yes, answers until {gift.day(g['answer_by'])}" if g["day"] else "",
                    "set": f"goes ahead on {gift.day(g['day'])} with {g['yes']} homes at {euro(g['price'] or 0)}" if g["day"] else "",
                    "done": f"done, {g['homes_done']} homes" + (f", invoice {euro((g['homes_done'] or 0) * d['fee'])}" if d["fee"] else ""), "closed": "stopped"}[g["status"]]
            print(f"   Street {g['id']}  ({g['pc4']})  {text}")


def mailed(r: dict) -> None:
    """Sends what is left: one call handles a few mails."""
    m, sent = r["mail"], r["mail"]["sent"]
    for _ in range(20):
        if not m["left"] or not m["sent"]:
            break
        m = call("POST", "/run", {})["mail"]
        sent += m["sent"]
    print(f"{sent} mail{'s' if sent != 1 else ''} sent." + (f" {m['left']} failed; the daily job tries again." if m["left"] else ""))


def safe_cell(text: str) -> str:
    """What a visitor typed must not become a formula in the contractor's spreadsheet."""
    return "'" + text if text[:1] in ("=", "+", "-", "@") and not re.fullmatch(r"[+\d\s().-]+", text) else text


def export(group: str) -> None:
    r = call("GET", "/export?group=" + urllib.parse.quote(group, safe=""))
    name = f"straatdeal-{r['group']['id']}.csv"
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with open(fd, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh, delimiter=";")
        w.writerow(["Postcode", "Huisnummer", "Naam", "Telefoon", "E-mail", "Bericht"])
        for h in r["homes"]:
            w.writerow([safe_cell(str(h[k])) for k in ("postcode", "nr", "name", "phone", "email", "message")])
    print(f"{len({(h['postcode'], h['nr']) for h in r['homes']})} homes on {gift.day(r['group']['day'])} at {euro(r['group']['price'])}. Saved as {name}.")
    print(f"Send it only to {r['deal']['contractor']}, and delete the file after the job.")


def daily() -> int:
    """For the GitHub job. Quiet when Straatdeal is off or not there yet."""
    base, token, _ = gift.config()
    if not base or not token:
        print("Straatdeal: not set up")
        return 0
    total = {"set": 0, "changed": 0, "off": 0, "sent": 0}
    left = 0
    for _ in range(40):
        try:
            r = plus_cloud.api(base, token, "POST", "/api/job/street/run", {})
        except urllib.error.HTTPError as exc:
            if exc.code in (404, 503):
                print("Straatdeal: off")
                return 0
            print(f"Straatdeal: the Worker said {exc.code}", file=sys.stderr)
            return 1
        for k in ("set", "changed", "off"):
            total[k] += r[k]
        total["sent"] += r["mail"]["sent"]
        left = r["mail"]["left"]
        if not r["more"]:
            break
    print(f"Straatdeal: {total['set']} set, {total['changed']} asked again, {total['off']} without enough homes, {total['sent']} mails sent, {left} waiting")
    return 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Straatdeal, the owner's side")
    sub = ap.add_subparsers(dest="do", required=True)
    sub.add_parser("add", help="a new offer")
    sub.add_parser("list", help="offers and streets")
    sub.add_parser("daily", help="for the GitHub job")
    p = sub.add_parser("date", help="propose a day to a street")
    p.add_argument("street")
    p.add_argument("day", type=_day, help="YYYY-MM-DD")
    p.add_argument("--time", default="", help='for example "09:00-13:00"')
    p.add_argument("--answer-days", type=int, default=5, help="how many days people get to say yes or no (1 to 21)")
    sub.add_parser("export", help="the contractor's list").add_argument("street")
    p = sub.add_parser("done", help="the work is done")
    p.add_argument("street")
    p.add_argument("--homes", type=int, help="how many homes were really done (default: all that said yes)")
    sub.add_parser("close", help="stop a street or an offer").add_argument("id")
    a = ap.parse_args(argv)
    if a.do == "add":
        add()
    elif a.do == "list":
        show()
    elif a.do == "daily":
        return daily()
    elif a.do == "date":
        if not 1 <= a.answer_days <= 21:
            raise SystemExit("--answer-days can be 1 to 21.")
        by = date.today() + timedelta(days=a.answer_days)
        print(f"Everyone in street {a.street} gets a mail: {gift.day(a.day)}{' ' + a.time if a.time else ''}, answer until {by:%d-%m-%Y}.")
        if input("Did the contractor confirm this day? Type yes: ").strip().lower() not in ("yes", "ja"):
            print("Nothing sent.")
            return 0
        r = call("POST", "/date", {"group": a.street, "day": a.day, "slot": a.time, "days": a.answer_days})
        print(f"{r['homes']} homes, {euro(r['price'])} each.")
        mailed(r)
    elif a.do == "export":
        export(a.street)
    elif a.do == "done":
        r = call("POST", "/done", {"group": a.street, **({"homes": a.homes} if a.homes is not None else {})})
        print(f"Done: {r['homes']} homes." + (f" To invoice: {r['homes']} x {euro(r['fee'])} = {euro(r['total'])}." if r["fee"] else " No fee agreed."))
    else:
        if input(f"Stop {a.id}? Everyone who takes part gets a mail. This can't be undone. Type yes: ").strip().lower() not in ("yes", "ja"):
            print("Nothing changed.")
            return 0
        mailed(call("POST", "/close", {"id": a.id}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
