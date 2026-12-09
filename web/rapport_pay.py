#!/usr/bin/env python3
"""Writes the payment settings for the 2027 report (site/rapport/pay.json) at deploy time.

Nothing about payments lives in the code. The deploy (pages.yml) reads three settings from the
repository (Settings > Secrets and variables > Actions):

  REPORT_LINK_19  variable: payment link for the €19 report (Stripe Payment Link or Mollie)
  REPORT_LINK_12  variable: payment link for the €12 report (optional; with both, the €12/€19 test goes on)
  REPORT_KEY      secret:   the unlock word. Set the payment link's "after payment" address to
                            https://<you>.github.io/zontijd/rapport/?paid=<REPORT_KEY>
                            Several words, comma separated, are fine (e.g. a separate one for friends).

Only a SHA-256 hash of each word goes into pay.json, so the public site doesn't show it. With no
link set, the page keeps the free "Reserve" button (the interest test) and nobody can buy.

This is an honesty lock, not a vault: the report runs in the buyer's browser, so someone handy
could get round it. For a €12–19 report that is fine; a real check needs a server (see README).

Run: python web/rapport_pay.py [output path]
"""

from __future__ import annotations

import hashlib
import json
import os
import sys


def config(env: dict) -> dict:
    links = {}
    for p in ("12", "19"):
        url = (env.get(f"REPORT_LINK_{p}") or "").strip()
        if url.startswith("https://"):
            links[p] = url
    words = [w.strip() for w in (env.get("REPORT_KEY") or "").split(",") if w.strip()]
    return {"links": links, "keys": [hashlib.sha256(w.encode("utf-8")).hexdigest() for w in words]}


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
