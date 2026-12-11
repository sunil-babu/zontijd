#!/usr/bin/env python3
"""Writes the payment settings for the 2027 report (site/rapport/pay.json) at deploy time.

Nothing about payments lives in the code. The deploy (pages.yml) reads three settings from the
repository (Settings > Secrets and variables > Actions):

  REPORT_LINK     variable: payment link for the €9.99 report. Polar checkout link (made by
                  sh setup_report.sh; Polar is merchant of record), or a Stripe/Mollie payment link.
                  One price for everyone. (REPORT_LINK_19, the old name, still works.)
  REPORT_KEY      secret:   the unlock word. Set the payment link's "after payment" address to
                            https://zontijd.nl/rapport/?paid=<REPORT_KEY>
                            Several words, comma separated, are fine (e.g. a separate one for friends).

Only a SHA-256 hash of each word goes into pay.json, so the public site doesn't show it. Before paying, the
buyer must tick that they want the report straight away and that the 14-day right of withdrawal
ends when they open it; back from paying, the report opens only on "Open my report", and until
then "Cancel my purchase" is offered (an email to the contact address). With no
link set, the page keeps the free "Reserve" button (the interest test) and nobody can buy.

This is an honesty lock, not a vault: the report runs in the buyer's browser, so someone handy
could get round it. For a €9.99 report that is fine; a real check needs a server (see README).

Run: python web/rapport_pay.py [output path]
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import urllib.parse


def config(env: dict) -> dict:
    links = {}
    url = (env.get("REPORT_LINK") or env.get("REPORT_LINK_19") or "").strip()
    if url.startswith("https://"):
        links["report"] = url
    words = [w.strip() for w in (env.get("REPORT_KEY") or "").split(",") if w.strip()]
    host = urllib.parse.urlparse(url).hostname or ""
    via = "polar" if host == "polar.sh" or host.endswith(".polar.sh") else ("stripe" if "stripe" in host else "")
    return {"links": links, "keys": [hashlib.sha256(w.encode("utf-8")).hexdigest() for w in words], "via": via}


def main(argv: list[str]) -> int:
    out = argv[0] if argv else "site/rapport/pay.json"
    data = config(dict(os.environ))
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
    state = ", ".join(f"€{p}" for p in data["links"]) or "none (Reserve button stays)"
    print(f"Wrote {out}: payment links {state}; {len(data['keys'])} unlock word(s)")
    if data["links"] and not data["keys"]:
        print("Warning: a payment link is set but REPORT_KEY is empty, so buyers can't unlock.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
