#!/usr/bin/env python3
"""ZonTijd interest test: counts who would reserve the personal 2027 report (€9.99 since 10 Dec 2026; €12/€19 test before).

The website (/check/ and /rapport/, via web/assets/zt.js) posts anonymous events to a public ntfy topic (INTEREST_TOPIC):
  "visit p=19"    someone opened the check (once per browser)
  "check p=19"    they changed an answer, so they really used it (once per browser)
  "report p=19"   they opened the /rapport/ page, where the offer is (once per browser)
  "reserve p=19"  they pressed "Reserve" (or, once payments are on, "Make my report") on
                  /rapport/ (once per browser)
  "upload p=19"   they loaded their own meter file on /report/ (once per browser)
  "paid p=19"     they came back from the payment page with a valid unlock (once per browser)
  "result p=10"   they saw their own outcome on /contract/ or /rekening/ (once per browser)
  "buy p=10"      they pressed a Plus buy button; "plus p=10": they came back from paying for Plus
p is the price that browser was shown (now €9.99 for everyone; before 10 Dec half saw €12, half €19). Nothing personal is sent.

ntfy only keeps messages for 12 hours, so a GitHub workflow (interest.yml) runs this every
hour, adds the new events to a small JSON file on the "stats" branch, and once a day sends you
the totals. Run by hand:
  python interest.py stats/interest.json            # poll and update the file
  python interest.py stats/interest.json --report   # also send the summary now
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

INTEREST_TOPIC = "zontijd-interest-3b385324"   # same name as in web/assets/zt.js
NEWS_TOPIC = "zontijd-nieuws-8b81eeb5"         # launch news, people subscribe in the ntfy app
PRICES = ("12", "19", "10")   # "10" = €9.99, the one price since 10 Dec 2026 (no more A/B)
LABEL = {"12": "€12", "19": "€19", "10": "€9.99"}
KINDS = ("visit", "check", "report", "reserve", "upload", "paid", "result", "buy", "plus")
GO_RATE = 0.02            # go if at least 2% of the people who saw the offer reserve
TEST_DAYS = 7
REPORT_UTC_HOUR = 8       # first run after 09:00 Dutch winter time sends the day's summary
SEEN_KEEP_S = 26 * 3600   # longer than ntfy's 12 h cache, so nothing is counted twice
EVENT = re.compile(r"^(visit|check|report|reserve|upload|paid|result|buy|plus) p=(12|19|10)$")
UA = {"User-Agent": "ZonTijd/1.0"}


def empty(now: float) -> dict:
    return {"start": now, "seen": {}, "counts": {p: {k: 0 for k in KINDS} for p in PRICES}, "days": {}}


def merge(store: dict, rows: list[dict], now: float) -> int:
    """Add events not counted before. Returns how many were new."""
    new = 0
    for r in rows:
        mid, msg = r.get("id"), (r.get("message") or "").strip()
        m = EVENT.match(msg)
        if not mid or not m or mid in store["seen"]:
            continue
        kind, price = m.groups()
        store["seen"][mid] = r.get("time", now)
        c = store["counts"].setdefault(price, {k: 0 for k in KINDS})
        c[kind] = c.get(kind, 0) + 1   # files from before "upload"/"paid" existed lack those keys
        day = datetime.fromtimestamp(r.get("time", now), timezone.utc).strftime("%Y-%m-%d")
        d = store["days"].setdefault(day, {k: 0 for k in KINDS})
        d[kind] = d.get(kind, 0) + 1
        new += 1
    store["seen"] = {k: t for k, t in store["seen"].items() if now - t < SEEN_KEEP_S}
    return new


def seen(c: dict) -> int:
    """People who saw the offer: visitors of /rapport/ (since 9 Dec it has its own page). Before
    that the offer sat under the check, so real checks were the base."""
    return c.get("report", 0) or c.get("check", 0)


def rate(c: dict) -> float:
    n = seen(c)
    return c.get("reserve", 0) / n if n else 0.0


def summary(store: dict, now: float) -> str:
    day = int((now - store["start"]) // 86400) + 1
    for p in PRICES:
        store["counts"].setdefault(p, {k: 0 for k in KINDS})
    tot = {k: sum(store["counts"][p].get(k, 0) for p in PRICES) for k in KINDS}
    lines = [f"Day {min(day, TEST_DAYS)} of {TEST_DAYS}" + (" (test finished)" if day > TEST_DAYS else "") + ".",
             f"Visitors {tot['visit']}, real checks {tot['check']}, report page {tot['report']}, "
             f"reservations {tot['reserve']} ({rate(tot):.1%} of those who saw the offer; go bar {GO_RATE:.0%})."]
    for p in PRICES:
        c = store["counts"][p]
        if not seen(c) and not c.get("reserve"):
            continue
        lines.append(f"{LABEL[p]}: {seen(c)} saw it, {c.get('reserve', 0)} reserved ({rate(c):.1%})"
                     + (f", {c.get('paid', 0)} paid" if tot["paid"] else "") + ".")
    if tot["result"] or tot["buy"] or tot["plus"]:
        lines.append(f"Plus test: {tot['result']} finished a free bill check, {tot['buy']} pressed buy, {tot['plus']} paid. "
                     "Goal: 2 to 3 paid per 100 finished checks.")
    if tot["upload"] or tot["paid"]:
        lines.append(f"Report page: {tot['upload']} uploaded a meter file, {tot['paid']} paid.")
    if seen(tot) < 50:
        lines.append("Too few visitors to decide yet: share /rapport/ in a forum or with friends.")
    elif rate(tot) >= GO_RATE:
        lines.append("Above the bar: worth registering with KVK and adding payments.")
    else:
        lines.append("Below the bar so far: keep ZonTijd free, or change the offer.")
    return "\n".join(lines)


def fetch(topic: str, since: str = "12h") -> list[dict]:
    url = f"https://ntfy.sh/{urllib.parse.quote(topic)}/json?poll=1&since={since}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as resp:
        rows = [json.loads(x) for x in resp.read().decode("utf-8").splitlines() if x.strip()]
    return [r for r in rows if r.get("event") == "message"]


def send(topic: str, text: str) -> None:
    req = urllib.request.Request(f"https://ntfy.sh/{urllib.parse.quote(topic)}", data=text.encode("utf-8"),
                                 headers={**UA, "Title": "ZonTijd report test", "Tags": "bar_chart"}, method="POST")
    urllib.request.urlopen(req, timeout=30).read()


def main(argv: list[str]) -> int:
    if not argv:
        print(__doc__)
        return 2
    path, report = argv[0], "--report" in argv
    now = time.time()
    try:
        with open(path, encoding="utf-8") as f:
            store = json.load(f)
    except FileNotFoundError:
        store = empty(now)
    new = merge(store, fetch(INTEREST_TOPIC), now)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(store, f, indent=1, sort_keys=True)
    text = summary(store, now)
    print(f"{new} new events.\n{text}")
    today = datetime.fromtimestamp(now, timezone.utc).strftime("%Y-%m-%d")
    due = datetime.fromtimestamp(now, timezone.utc).hour >= REPORT_UTC_HOUR and store.get("reported") != today
    if report or due:
        store["reported"] = today
        with open(path, "w", encoding="utf-8") as f:
            json.dump(store, f, indent=1, sort_keys=True)
        topic = os.environ.get("NTFY_TOPIC", "")
        if topic:
            send(topic, text)
            print("Summary sent.")
        else:
            print("NTFY_TOPIC not set, summary not sent.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
