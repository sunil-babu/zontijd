#!/usr/bin/env python3
"""Gift years of ZonTijd Plus: make, list, reprint and void codes (zontijd.nl/cadeau/).

  python gift.py make --count 3 --from "Makelaar X"    new codes, with a link to the page that prints the cards
  python gift.py list                                  every batch, and how many codes were used
  python gift.py show <batch>                          the codes of one batch again (a lost card)
  python gift.py void <batch>                          make the unused codes of a batch invalid

Uses the address and job token in ~/.zontijd-plus (setup_plus.sh). On another computer, set PLUS_API and
PLUS_JOB_TOKEN instead. Gifts must be switched on first: sh setup_gift.sh on
"""

from __future__ import annotations

import argparse
import os
import sys
import urllib.error
import urllib.parse
from datetime import date, datetime

import plus_cloud
import zontijd as z

ERRORS = {"gift_off": "Gift years are switched off. Run: sh setup_gift.sh on",
          "not_open": "The Plus Worker is not set up yet. Run: sh setup_plus.sh",
          "forbidden": "The job token is not right (job in ~/.zontijd-plus, or PLUS_JOB_TOKEN).",
          "not_found": "The Worker does not know gifts yet. Run: sh setup_gift.sh on",
          "unknown_batch": "No such batch. See: python gift.py list",
          "bad_count": "Make 1 to 50 codes at a time."}


def config() -> tuple[str, str, str]:
    """(Worker address, job token, website)."""
    cfg = {}
    if os.path.exists(plus_cloud.CONFIG):
        with open(plus_cloud.CONFIG, encoding="utf-8") as fh:
            cfg = dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    return (os.environ.get("PLUS_API", "").strip() or cfg.get("url", ""),
            os.environ.get("PLUS_JOB_TOKEN", "").strip() or cfg.get("job", ""), cfg.get("site") or "https://zontijd.nl")


def call(method: str, path: str, body=None) -> dict:
    base, token, _ = config()
    if not base or not token:
        raise SystemExit("No address or job token: run this where ~/.zontijd-plus is, or set PLUS_API and PLUS_JOB_TOKEN.")
    try:
        return plus_cloud.api(base, token, method, path, body)
    except urllib.error.HTTPError as exc:
        import json
        try:
            code = json.loads(exc.read()).get("error", "")
        except ValueError:
            code = ""
        raise SystemExit(ERRORS.get(code) or f"The Worker said {exc.code} {code}") from None
    except urllib.error.URLError as exc:
        raise SystemExit(f"No connection to the Worker: {exc.reason}") from None


def card_link(site: str, label: str, codes: list[str]) -> str:
    """The print page with everything after the #, which never reaches a server."""
    return f"{site.rstrip('/')}/cadeau/kaart/#codes={','.join(codes)}&van={urllib.parse.quote(label, safe='')}"


def day(iso: str) -> str:
    return f"{date.fromisoformat(iso):%d-%m-%Y}"


def show(b: dict) -> None:
    print(f"Batch {b['id']}" + (f", from {b['label']}" if b["label"] else "") + f". Valid until {day(b['valid_until'])}.")
    print()
    for c in b["codes"]:
        print(f"  {c['num']:>2}  {c['code']}" + ("" if c["status"] == "open" else f"  ({c['status']})"))
    ready = [c["code"] for c in b["codes"] if c["status"] == "open"]
    if ready and b["valid_until"] >= datetime.now(z.TZ).date().isoformat():
        print()
        print("Print the cards (the codes are in this link, so share it with nobody):")
        print(card_link(config()[2], b["label"], ready))


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Gift years of ZonTijd Plus")
    sub = ap.add_subparsers(dest="do", required=True)
    m = sub.add_parser("make", help="new codes")
    m.add_argument("--count", type=int, default=1, help="1 to 50")
    m.add_argument("--from", dest="label", default="", help="the giver's name on the card, at most 60 characters")
    sub.add_parser("list", help="all batches")
    for name in ("show", "void"):
        sub.add_parser(name).add_argument("batch")
    a = ap.parse_args(argv)
    if a.do == "make":
        if not 1 <= a.count <= 50:
            raise SystemExit(ERRORS["bad_count"])
        if len(a.label.strip()) > 60:
            raise SystemExit("The giver's name can be at most 60 characters.")
        show(call("POST", "/api/job/gift", {"count": a.count, "label": a.label}))
    elif a.do == "list":
        rows = call("GET", "/api/job/gift")["batches"]
        if not rows:
            print('No codes yet. Make some: python gift.py make --count 3 --from "Makelaar X"')
        for b in rows:
            void = f", {b['void']} void" if b["void"] else ""
            print(f"{b['id']}  {datetime.fromtimestamp(b['created'], z.TZ):%d-%m-%Y}  {b['used']} of {b['count']} used{void}"
                  f"  valid until {day(b['valid_until'])}  {b['label'] or '(no name)'}")
    else:
        batch = urllib.parse.quote(a.batch, safe="")
        b = call("GET", f"/api/job/gift?batch={batch}")
        if a.do == "show":
            show(b)
            return 0
        n = sum(c["status"] == "open" for c in b["codes"])
        if not n:
            print("This batch has no unused codes.")
            return 0
        answer = input(f"Make {n} unused code{'s' if n != 1 else ''} of batch {b['id']} ({b['label'] or 'no name'}) invalid? "
                       "This can't be undone. Type yes: ")
        if answer.strip().lower() not in ("yes", "ja"):
            print("Nothing changed.")
            return 0
        print(f"{call('POST', '/api/job/gift/void', {'batch': b['id']})['voided']} codes are invalid now.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
