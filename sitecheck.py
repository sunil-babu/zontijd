#!/usr/bin/env python3
"""Does zontijd.nl still work? Pings you once when something breaks and once when it works again.

Runs from .github/workflows/health.yml, which starts every hour. This check does its work once a day
(from 08:00 Dutch time), and every hour while something is down. It opens the main pages and every
script and style they load, asks the Plus and the backup server for /config, and looks at the payment
links and the date of the power prices. A problem must be there three times in about 10 minutes.

It only reads: plain GET requests with ?test, no page scripts (so it is no visitor), no login, no
order. The message goes to your own ntfy topic and nowhere else. It can't see whether Creem really
takes a payment, and it is silent when GitHub itself is down.

State file: {"day": last day checked, "down": {key: [what is wrong, what works again]}}

Run: python sitecheck.py --state site-state.json [--now]     (--now = also when today is done)
     python sitecheck.py --dry-run                            (look once, print, send and save nothing)
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

import zontijd as z

SITE = "https://zontijd.nl/"
PAGES = ["", "contract/", "rekening/", "rapport/", "check/", "jaar/", "vandaag/", "setup/", "start/", "garantie/", "apparaten/",
         "huispaspoort/", "makelaars/", "huischeck/", "oppaskaart/", "plus/", "plus/mijn/", "plus/meter/", "cadeau/", "over/", "privacy/", "voorwaarden/"]
FILES = ["check/data.json", "rapport/pay.json", "launch.json"]   # what a page fetches itself; the other files are read below
BUY = ["plus_once", "plus_month"]                                # the two buttons on /plus/
TIMEOUT = 20           # seconds; a server that needs longer is no use to a visitor either
TRIES, WAIT = 3, 300   # three looks, five minutes apart
FROM_HOUR = 8          # Dutch time
MAX_PRICE_AGE = 3      # days; the site is built twice a day and then holds the prices up to yesterday

Problems = dict[str, list[str]]


def get(url: str) -> tuple[int, str]:
    """Status and text; 0 = no answer (also when it is too slow)."""
    began = time.monotonic()
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=z.UA), timeout=TIMEOUT) as r:
            text = r.read().decode("utf-8", "replace")
            return (r.status, text) if time.monotonic() - began <= TIMEOUT else (0, "")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except (OSError, ValueError):   # no connection, time-out, bad address
        return 0, ""


class Loads(HTMLParser):
    """The scripts and styles a page loads."""

    def __init__(self) -> None:
        super().__init__()
        self.urls: list[str] = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "script" and a.get("src"):
            self.urls.append(a["src"])
        elif tag == "link" and "stylesheet" in (a.get("rel") or "") and a.get("href"):
            self.urls.append(a["href"])


def as_json(got: tuple[int, str]) -> dict | None:
    try:
        d = json.loads(got[1]) if got[0] == 200 else None
    except ValueError:
        return None
    return d if isinstance(d, dict) else None


def look(today: date, fetch=get) -> Problems:
    """One look at everything. {key: [what is wrong, what to say when it is fixed]}"""
    out: Problems = {}
    host, files, dead = urlsplit(SITE).netloc, [], []
    for p in PAGES:
        status, text = fetch(SITE + p + "?test")
        if status != 200 or "</html>" not in text.lower():
            dead.append(p)
            if dead == PAGES[:2]:   # the first two already: don't wait for all the others
                return {"site": ["the site doesn’t open", "the site opens"]}
            continue
        page = Loads()
        page.feed(text)
        for u in page.urls:
            full = urljoin(SITE + p, u)
            if urlsplit(full).netloc == host and full not in files:
                files.append(full)
    for p in dead:
        name = f"the page /{p}" if p else "the start page"
        out["page:" + p] = [f"{name} doesn’t open", f"{name} opens"]
    for full in files:
        status, text = fetch(full)
        if status != 200 or not text.strip():
            name = urlsplit(full).path.lstrip("/")
            out["file:" + name] = [f"the file {name} is missing", f"the file {name} is there"]
    for name in FILES:
        if as_json(fetch(SITE + name + "?test")) is None:
            out["file:" + name] = [f"the file {name} is missing", f"the file {name} is there"]

    for key, name, settings in (("plus", "Plus", "plus/config.json"), ("backup", "backup", "assets/backup.json")):
        api = (as_json(fetch(SITE + settings + "?test")) or {}).get("api") or ""
        if not api.startswith("https://"):
            out[key] = [f"the site doesn’t know the {name} server ({settings})", f"the site knows the {name} server"]
            continue
        conf = as_json(fetch(api + "/config"))
        if conf is None:
            out[key] = [f"the {name} server doesn’t answer", f"the {name} server answers"]
        elif not conf.get("open"):
            out[key] = [f"the {name} server says it is switched off", f"the {name} server is on"]
        elif key == "plus" and (conf.get("mode") != "live" or
                                not all(str((conf.get("links") or {}).get(k, "")).startswith("https://") for k in BUY)):
            out["links"] = ["Plus can’t be bought: a payment link is missing", "the Plus payment links are there"]

    prices = as_json(fetch(SITE + "rapport/prices.json?test")) or {}
    hours, start = prices.get("p"), prices.get("start")
    if not hours or not start:
        out["prices"] = ["the file with power prices is empty or missing", "the power prices are up to date"]
    else:
        last = datetime.fromtimestamp(start + 3600 * (len(hours) - 1), z.TZ).date()
        if today - last > timedelta(days=MAX_PRICE_AGE):
            out["prices"] = [f"the power prices stop at {last.day} {last:%B}", "the power prices are up to date"]
    return out


def due(state: dict, now: datetime) -> bool:
    return bool(state.get("down")) or (state.get("day") != now.date().isoformat() and now.hour >= FROM_HOUR)


def confirmed(known: Problems, look_once, wait) -> Problems:
    """What is wrong at every look. No waiting when nothing is new."""
    bad = look_once()
    for _ in range(TRIES - 1):
        if not set(bad) - set(known):
            break
        wait(WAIT)
        again = look_once()
        bad = {k: again[k] for k in bad if k in again}
    return bad


def some(texts: list[str]) -> str:
    return "; ".join(texts[:4]) + (f"; and {len(texts) - 4} more" if len(texts) > 4 else "")


def decide(known: Problems, bad: Problems) -> tuple[Problems, tuple[str, str, str] | None]:
    """(what is down now, message or None). One message per problem, and one when everything works again."""
    new = [v[0] for k, v in bad.items() if k not in known]
    if new:
        return {**known, **bad}, ("ZonTijd: site problem", f"⚠️ zontijd.nl has a problem: {some(new)}. "
                                  f"Tried {TRIES} times in {(TRIES - 1) * WAIT // 60} minutes.", "warning")
    if known and not bad:
        return {}, ("ZonTijd: site works again", f"✅ zontijd.nl works again: {some([v[1] for v in known.values()])}.", "white_check_mark")
    return known, None


def main(argv: list[str], fetch=get, wait=time.sleep, now: datetime | None = None) -> int:
    now = now or datetime.now(z.TZ)
    if "--dry-run" in argv:
        bad = look(now.date(), fetch)
        print("\n".join(v[0] for v in bad.values()) or "Everything works.")
        return 0
    path, state = argv[argv.index("--state") + 1], {}
    try:
        with open(path, encoding="utf-8") as fh:
            state = json.load(fh)
    except (OSError, ValueError):
        pass
    if "--now" not in argv and not due(state, now):
        print("Already checked today.")
        return 0
    known = state.get("down") or {}
    bad = confirmed(known, lambda: look(now.date(), fetch), wait)
    down, msg = decide(known, bad)
    print("\n".join(v[0] for v in bad.values()) or "Everything works.")
    if msg:
        topic = z.env_str("NTFY_TOPIC")
        if not topic:
            print("Set NTFY_TOPIC first.", file=sys.stderr)
            return 1
        # Not sent = an error here and nothing saved, so the next hour tries again.
        z.send_ntfy(topic, msg[1], z.env_str("NTFY_SERVER", "https://ntfy.sh"), msg[0], msg[2])
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"day": now.date().isoformat(), "down": down}, fh, ensure_ascii=False)
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as fh:
            fh.write("saved=yes\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
