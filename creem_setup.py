#!/usr/bin/env python3
"""Creem (creem.io) as the shop for ZonTijd: the merchant of record. Creem (Armitage Labs OÜ, Estonia)
is the seller to the buyer, charges and pays the VAT, sends receipts and handles refunds; ZonTijd
gets the payout.

Two parts, both safe to run again (they reuse products that already exist):

  report   The €9.99 2027 report: one product whose "after payment" address is
           https://zontijd.nl/rapport/?paid=<unlock word>. Prints the two GitHub settings to copy
           (variable REPORT_LINK, secret REPORT_KEY). No Cloudflare needed.
  plus     Plus and Plus Live (used by plus_cloud.py setup): monthly/yearly subscriptions (card,
           Apple/Google Pay) plus a one-time "1 year" pass each, which can be paid with iDEAL
           (Creem allows iDEAL for one-time payments only). They return to /plus/mijn/.

Needs a Creem API key: Creem dashboard > Developers > API keys. The test-mode key (switch "Test mode"
on first) only works in test mode, the live key only live.

Run: sh setup_report.sh   (or: python creem_setup.py report)
"""

from __future__ import annotations

import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request

API = {"live": "https://api.creem.io/v1", "test": "https://test-api.creem.io/v1"}
UA = {"User-Agent": "zontijd-setup/1.0"}
CONFIG = os.path.expanduser("~/.zontijd-creem")

REPORT = ("report", "ZonTijd 2027-rapport", 999, None, "digital-goods-service",
          "Je persoonlijke 2027-rapport: goedkoopste contract, gascontract, batterij, warmtepomp en je top-3 gewoontes. "
          "Digitale inhoud die direct opent: met je akkoord vervalt je bedenktijd van 14 dagen zodra je het rapport opent. "
          "Nog niet geopend? Annuleren kan via zontijdrapport@gmail.com. "
          "Scheelt het rapport je minder dan €50 per jaar, dan krijg je je geld terug.")
PLUS_TEXT = ("Seintjes voor jouw huis: subsidie, goedkoper contract, batterijprijs, nieuwe regels, en een maandbon. "
             "Binnen 14 dagen herroepen via zontijd.nl/plus/mijn/ = volledig geld terug.")
LIVE_TEXT = ("Alles van Plus, plus live dashboard en zon-over-seintjes vanaf je eigen P1-lezer, op je eigen telefoon of "
             "Raspberry Pi. Binnen 14 dagen herroepen via zontijd.nl/plus/mijn/ = volledig geld terug.")
ONCE_TEXT = " Eenmalig betalen (ook iDEAL), loopt na 1 jaar vanzelf af: geen abonnement."
PLUS = [  # key, name, euro cents, billing period (None = one-time), tax category, description
    ("plus_month", "ZonTijd Plus (maand)", 299, "every-month", "saas", PLUS_TEXT + " Maandelijks opzegbaar."),
    ("plus_year", "ZonTijd Plus (jaar)", 2900, "every-year", "saas", PLUS_TEXT + " Jaarlijks, opzegbaar per het einde van het jaar."),
    ("live_month", "ZonTijd Plus Live (maand)", 499, "every-month", "saas", LIVE_TEXT + " Maandelijks opzegbaar."),
    ("live_year", "ZonTijd Plus Live (jaar)", 4900, "every-year", "saas", LIVE_TEXT + " Jaarlijks, opzegbaar per het einde van het jaar."),
    ("plus_once", "ZonTijd Plus, 1 jaar (iDEAL)", 2900, None, "saas", PLUS_TEXT + ONCE_TEXT),
    ("live_once", "ZonTijd Plus Live, 1 jaar (iDEAL)", 4900, None, "saas", LIVE_TEXT + ONCE_TEXT),
]


def mode_of(key: str) -> str:
    return "test" if key.startswith("creem_test_") else "live"


class Creem:
    def __init__(self, key: str, mode: str):
        self.key, self.mode, self.base = key, mode, API[mode]

    def __call__(self, method: str, path: str, body: dict | None = None) -> dict:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method, headers={
            **UA, "x-api-key": self.key, "Accept": "application/json",
            **({"Content-Type": "application/json"} if data else {})})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            try:
                msg = json.loads(exc.read()).get("message", "")
            except ValueError:
                msg = ""
            hint = " (test key with test mode, live key with live?)" if exc.code in (401, 403) else ""
            raise SystemExit(f"Creem said {exc.code}: {str(msg)[:300]}{hint}") from None

    def products(self) -> list:
        out, page = [], 1
        while page < 50:
            got = self("GET", f"/products/search?page_number={page}&page_size=100")
            items = got.get("items") or []
            out += items
            pg = got.get("pagination") or {}
            if not items or not pg.get("next_page"):
                return out
            page += 1
        return out


def ensure_products(creem: Creem, wanted: list[tuple], success_url: str) -> dict:
    """{key: product}. Reuses a product with the same name, price, period and return address; anything
    else gets a new product (Creem products can't be edited through the API)."""
    have = creem.products()
    out = {}
    for key, name, cents, period, cat, desc in wanted:
        btype = "recurring" if period else "onetime"
        match = [p for p in have if p.get("name") == name and p.get("price") == cents and p.get("billing_type") == btype
                 and (not period or p.get("billing_period") == period) and p.get("default_success_url") == success_url
                 and p.get("status", "active") == "active"]
        if match:
            out[key] = match[0]
            continue
        body = {"name": name, "description": desc, "price": cents, "currency": "EUR", "billing_type": btype,
                "tax_mode": "inclusive", "tax_category": cat, "default_success_url": success_url}
        if period:
            body["billing_period"] = period
        out[key] = creem("POST", "/products", body)
        print(f"   product {name}: €{cents / 100:.2f}" + (f" ({period})" if period else " once"))
    return out


HERE = os.path.dirname(os.path.abspath(__file__))


def launch() -> dict | None:
    """The launch offer from web/launch.json (also what the website shows), or None when it's over."""
    from datetime import date
    try:
        with open(os.path.join(HERE, "web", "launch.json"), encoding="utf-8") as fh:
            c = json.load(fh)
    except (OSError, ValueError):
        return None
    if not c.get("pct") or not c.get("until") or date.fromisoformat(c["until"]) < date.today():
        return None
    return c


def ensure_discount(creem: Creem, kind: str, product_ids: list[str], months: int | None = None) -> dict | None:
    """The launch discount code (RAPPORT30 / PLUS30 / JAAR30) for these products, ending with the offer.
    Upserted by external_id, so running setup again changes nothing (or updates products/end date)."""
    c = launch()
    if not c or not product_ids:
        return None
    body = {"external_id": f"zontijd-launch-{kind}", "name": f"ZonTijd introductie {kind}", "code": c["codes"][kind],
            "type": "percentage", "percentage": c["pct"], "duration": "repeating" if months else "once",
            "expiry_date": c["until"] + "T22:59:59Z",          # end of that day, Dutch winter time
            "applies_to_products": product_ids}
    if months:
        body["duration_in_months"] = months
    d = creem("POST", "/discounts", body)
    print(f"   launch code {d.get('code', body['code'])}: {c['pct']}% off until {c['until']}")
    return d


def link_of(product: dict, key: str) -> str:
    url = product.get("product_url") or ""
    return url + ("&" if "?" in url else "?") + urllib.parse.urlencode({"metadata[zontijd]": key})


def plus(key: str, site: str) -> dict:
    creem = Creem(key, mode_of(key))
    prods = ensure_products(creem, PLUS, f"{site}/plus/mijn/")
    ensure_discount(creem, "subs", [p["id"] for k, p in prods.items() if not k.endswith("_once")], months=12)
    ensure_discount(creem, "once", [p["id"] for k, p in prods.items() if k.endswith("_once")])
    return {"mode": creem.mode, "links": {k: link_of(p, k) for k, p in prods.items()},
            "products": {p["id"]: k for k, p in prods.items()}}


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


def report() -> int:
    import getpass
    cfg = load()
    print("ZonTijd 2027 report on Creem. The key is typed hidden and kept only in ~/.zontijd-creem.")
    key = getpass.getpass("Creem API key (test mode key first; Enter = the saved one): ").strip() or cfg.get("key", "")
    if not key.startswith("creem_"):
        raise SystemExit("Need a Creem API key (starts with creem_). Creem > Developers > API keys.")
    mode = mode_of(key)
    site = os.environ.get("REPORT_SITE", cfg.get("site", "https://zontijd.nl")).rstrip("/")
    word = cfg.get("report_key_" + mode) or ("zt" + secrets.token_urlsafe(9).replace("-", "x").replace("_", "y"))
    creem = Creem(key, mode)
    prod = ensure_products(creem, [REPORT], f"{site}/rapport/?paid={word}")["report"]
    ensure_discount(creem, "report", [prod["id"]])
    cfg.update({"key": key, "report_key_" + mode: word, "site": site})
    save(cfg)
    print()
    print(f"Done ({mode} mode). In GitHub, repo zontijd, Settings > Secrets and variables > Actions:")
    print("  Variables tab: REPORT_LINK =")
    print(prod.get("product_url", ""))
    print("  Secrets tab: REPORT_KEY =")
    print(word)
    print("Then run the 'Demo page' workflow once.")
    if mode == "test":
        print("Test mode: pay with card 4111 1111 1111 1111. Run again with the live key for the real link.")
    return 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["report"]:
        sys.exit(report())
    print(__doc__)
    sys.exit(0)
