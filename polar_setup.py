#!/usr/bin/env python3
"""Polar (polar.sh) as the shop for ZonTijd: the merchant of record. Polar is the seller to the buyer,
charges and pays the VAT, sends receipts and handles refunds; ZonTijd gets the payout.

Two parts, both safe to run again (they reuse what already exists):

  report   The €9.99 2027 report: one product + one checkout link that returns to
           https://zontijd.nl/rapport/?paid=<unlock word>. Prints the two GitHub settings to copy
           (variable REPORT_LINK, secret REPORT_KEY). No Cloudflare needed.
  plus     Plus and Plus Live (used by plus_cloud.py setup): monthly/yearly subscriptions (card,
           Apple/Google Pay) plus a one-time "1 year" pass each, which can be paid with iDEAL
           (Polar only allows iDEAL for one-time payments). Checkout links return to
           /plus/mijn/?session_id=<checkout id>, and a webhook goes to the Plus Worker.

Needs an Organization Access Token from Polar (Settings > Developers > New token, all scopes).
Make it in sandbox.polar.sh to test, in polar.sh to sell; the token works only where it was made.

Run: sh setup_report.sh   (or: python polar_setup.py report)
"""

from __future__ import annotations

import json
import os
import secrets
import sys
import urllib.error
import urllib.request

API = {"live": "https://api.polar.sh/v1", "sandbox": "https://sandbox-api.polar.sh/v1"}
UA = {"User-Agent": "zontijd-setup/1.0"}
CONFIG = os.path.expanduser("~/.zontijd-polar")

REPORT = ("report", "ZonTijd 2027-rapport", 999, None,
          "Je persoonlijke 2027-rapport: goedkoopste contract, gascontract, batterij, warmtepomp en je top-3 gewoontes. "
          "Digitale inhoud die direct opent: met je akkoord vervalt daarna de bedenktijd van 14 dagen. "
          "Scheelt het rapport je minder dan €50 per jaar, dan krijg je je geld terug.")
PLUS_TEXT = ("Seintjes voor jouw huis: subsidie, goedkoper contract, batterijprijs, nieuwe regels, en een maandbon. "
             "Binnen 14 dagen herroepen via zontijd.nl/plus/mijn/ = volledig geld terug.")
LIVE_TEXT = ("Alles van Plus, plus live dashboard en zon-over-seintjes vanaf je eigen P1-lezer, op je eigen telefoon of "
             "Raspberry Pi. Binnen 14 dagen herroepen via zontijd.nl/plus/mijn/ = volledig geld terug.")
ONCE_TEXT = " Eenmalig betalen (ook iDEAL), loopt na 1 jaar vanzelf af: geen abonnement."
PLUS = [  # key, name, euro cents, interval (None = one-time), description
    ("plus_month", "ZonTijd Plus (maand)", 299, "month", PLUS_TEXT + " Maandelijks opzegbaar."),
    ("plus_year", "ZonTijd Plus (jaar)", 2900, "year", PLUS_TEXT + " Jaarlijks, opzegbaar per het einde van het jaar."),
    ("live_month", "ZonTijd Plus Live (maand)", 499, "month", LIVE_TEXT + " Maandelijks opzegbaar."),
    ("live_year", "ZonTijd Plus Live (jaar)", 4900, "year", LIVE_TEXT + " Jaarlijks, opzegbaar per het einde van het jaar."),
    ("plus_once", "ZonTijd Plus, 1 jaar (iDEAL)", 2900, None, PLUS_TEXT + ONCE_TEXT),
    ("live_once", "ZonTijd Plus Live, 1 jaar (iDEAL)", 4900, None, LIVE_TEXT + ONCE_TEXT),
]
EVENTS = ["order.paid", "order.refunded", "subscription.created", "subscription.active", "subscription.updated",
          "subscription.canceled", "subscription.uncanceled", "subscription.revoked", "subscription.past_due"]


class Polar:
    def __init__(self, token: str, mode: str):
        self.token, self.mode, self.base = token, mode, API[mode]

    def __call__(self, method: str, path: str, body: dict | None = None) -> dict:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method, headers={
            **UA, "Authorization": f"Bearer {self.token}", "Accept": "application/json",
            **({"Content-Type": "application/json"} if data else {})})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            try:
                detail = json.loads(exc.read()).get("detail", "")
            except ValueError:
                detail = ""
            hint = " (is the token from the right place: sandbox.polar.sh vs polar.sh?)" if exc.code in (401, 403) else ""
            raise SystemExit(f"Polar said {exc.code}: {str(detail)[:300]}{hint}") from None

    def items(self, path: str) -> list:
        out, page = [], 1
        while True:
            got = self("GET", path + ("&" if "?" in path else "?") + f"limit=100&page={page}")
            out += got.get("items", [])
            if page >= (got.get("pagination") or {}).get("max_page", 1):
                return out
            page += 1


def price_of(product: dict) -> int | None:
    for p in product.get("prices") or []:
        if p.get("amount_type") == "fixed" and not p.get("is_archived"):
            return p.get("price_amount")
    return None


def ensure_products(polar: Polar, wanted: list[tuple]) -> dict:
    """{key: product id}. Reuses a product with the same zontijd key and price; a changed price gets a
    new product (the old one is archived, so old links stop selling it)."""
    have = {}
    for p in polar.items("/products/?is_archived=false"):
        key = (p.get("metadata") or {}).get("zontijd")
        if key:
            have.setdefault(key, []).append(p)
    ids = {}
    for key, name, cents, interval, desc in wanted:
        match = [p for p in have.get(key, []) if price_of(p) == cents and p.get("recurring_interval") == interval]
        if match:
            ids[key] = match[0]["id"]
            continue
        for old in have.get(key, []):
            polar("PATCH", f"/products/{old['id']}", {"is_archived": True})
        body = {"name": name, "description": desc, "recurring_interval": interval, "metadata": {"zontijd": key},
                "prices": [{"amount_type": "fixed", "price_amount": cents, "price_currency": "eur", "tax_behavior": "inclusive"}]}
        ids[key] = polar("POST", "/products/", body)["id"]
        print(f"   product {name}: €{cents / 100:.2f}" + (f" a {interval}" if interval else " once"))
    return ids


def ensure_links(polar: Polar, products: dict, success_url: str) -> dict:
    """{key: checkout link url}, one link per product, returning to success_url."""
    links = {}
    existing = polar.items("/checkout-links/")
    for key, pid in products.items():
        found = [cl for cl in existing if (cl.get("metadata") or {}).get("zontijd") == key]
        same = [cl for cl in found if cl.get("success_url") == success_url and
                [p.get("id") for p in cl.get("products") or []] == [pid]]
        if same:
            links[key] = same[0]["url"]
            continue
        for old in found:
            polar("DELETE", f"/checkout-links/{old['id']}")
        cl = polar("POST", "/checkout-links/", {"payment_processor": "stripe", "products": [pid], "success_url": success_url,
                                               "label": f"zontijd {key}", "metadata": {"zontijd": key},
                                               "allow_discount_codes": True})
        links[key] = cl["url"]
        print(f"   checkout link {key}: {cl['url']}")
    return links


def ensure_webhook(polar: Polar, url: str) -> str:
    """A fresh webhook endpoint (its secret can't be read back later, so an old one is replaced)."""
    for wh in polar.items("/webhooks/endpoints"):
        if wh.get("url") == url:
            polar("DELETE", f"/webhooks/endpoints/{wh['id']}")
    wh = polar("POST", "/webhooks/endpoints", {"url": url, "format": "raw", "events": EVENTS, "name": "ZonTijd Plus"})
    return wh["secret"]


def plus(token: str, mode: str, site: str, worker_url: str) -> dict:
    polar = Polar(token, mode)
    products = ensure_products(polar, PLUS)
    links = ensure_links(polar, products, f"{site}/plus/mijn/?session_id={{CHECKOUT_ID}}")
    secret = ensure_webhook(polar, worker_url.rstrip("/") + "/polar")
    return {"mode": "live" if mode == "live" else "test", "links": links, "webhook_secret": secret}


def load() -> dict:
    try:
        with open(CONFIG, encoding="utf-8") as fh:
            return dict(line.rstrip("\n").split("=", 1) for line in fh if "=" in line)
    except OSError:
        return {}


def save(cfg: dict) -> None:
    old = os.umask(0o077)
    try:
        with open(CONFIG, "w", encoding="utf-8") as fh:
            fh.writelines(f"{k}={v}\n" for k, v in cfg.items())
    finally:
        os.umask(old)


def ask_token(cfg: dict) -> tuple[str, str]:
    import getpass
    mode = (input("Test first in the Polar sandbox? [y/n] ").strip().lower() or "y")
    mode = "sandbox" if mode.startswith("y") else "live"
    tok = getpass.getpass(f"Polar access token from {'sandbox.polar.sh' if mode == 'sandbox' else 'polar.sh'} "
                          "(polar_oat_..., Enter = the saved one): ").strip() or cfg.get("token_" + mode, "")
    if not tok.startswith("polar_"):
        raise SystemExit("Need a Polar Organization Access Token (starts with polar_oat_).")
    return tok, mode


def report() -> int:
    cfg = load()
    print("ZonTijd 2027 report on Polar. The token is typed hidden and kept only in ~/.zontijd-polar.")
    tok, mode = ask_token(cfg)
    site = os.environ.get("REPORT_SITE", cfg.get("site", "https://zontijd.nl")).rstrip("/")
    word = cfg.get("report_key_" + mode) or ("zt" + secrets.token_urlsafe(9).replace("-", "x").replace("_", "y"))
    polar = Polar(tok, mode)
    products = ensure_products(polar, [REPORT])
    link = ensure_links(polar, products, f"{site}/rapport/?paid={word}")["report"]
    cfg.update({"token_" + mode: tok, "report_key_" + mode: word, "site": site})
    save(cfg)
    print()
    print(f"Done ({mode}). In GitHub, repo zontijd, Settings > Secrets and variables > Actions:")
    print("  Variables tab: REPORT_LINK =")
    print(link)
    print("  Secrets tab: REPORT_KEY =")
    print(word)
    print("Then run the 'Demo page' workflow once.")
    if mode == "sandbox":
        print("Sandbox: pay with card 4242 4242 4242 4242. Run again with 'n' to make the real link.")
    return 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["report"]:
        sys.exit(report())
    print(__doc__)
    sys.exit(0)
