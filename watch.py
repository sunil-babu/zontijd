"""ZonTijd watch: tells you the day a subsidy, tax or feed-in page changes its amounts.

Runs once a day in GitHub Actions (.github/workflows/watch.yml). For each page in SOURCES it
keeps only the sentences with money in them (€, %, per kWh/m³/kW), and compares them with the
last run. When those change you get one ntfy message with what's new, and a GitHub issue
"Update the tables" so the numbers in loonhet.py / overstap.py / battery.py / plus.py get updated.
Once they are, the phone picks up the new code at night and plus.py reruns the checks on your
own data: "hybrid heat pump now pays back in 9 years for your house".

Local council (gemeente) schemes: put their page(s) in the repository variable GEMEENTE_URLS
(comma separated), so your location stays out of this public code.

Try it:   python watch.py --state /tmp/watch.json        (first run only remembers the pages)
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import sys
import urllib.request
from datetime import datetime, timezone

import zontijd as z

# (key, what it is, url, which table it feeds)
SOURCES = [
    ("isde_hp", "ISDE heat pump subsidy (rvo.nl)",
     "https://www.rvo.nl/subsidies-financiering/isde/woningeigenaren/warmtepomp", "loonhet.py SUBSIDIES"),
    ("isde_ins", "ISDE insulation subsidy (rvo.nl)",
     "https://www.rvo.nl/subsidies-financiering/isde/woningeigenaren/isolatiemaatregelen", "loonhet.py SUBSIDIES"),
    ("isde_2027", "ISDE changes for 2027 (rvo.nl)",
     "https://www.rvo.nl/subsidies-financiering/isde-wat-wijzigt-er-2027", "loonhet.py SUBSIDIES"),
    ("energy_tax", "Energy tax rates (Belastingdienst)",
     "https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/overige_belastingen/"
     "belastingen_op_milieugrondslag/energiebelasting", "plus.py RULES, overstap.py ENERGY_TAX_KWH"),
    ("bill", "What's on the energy bill (Rijksoverheid)",
     "https://www.rijksoverheid.nl/onderwerpen/energie-thuis/vraag-en-antwoord/opbouw-energierekening",
     "plus.py RULES"),
    ("feed_in", "Feed-in fees per supplier (Consumentenbond)",
     "https://www.consumentenbond.nl/zonnepanelen/terugleverkosten", "overstap.py OFFERS"),
    ("feed_in2", "Feed-in payments per supplier (energievergelijk.nl)",
     "https://www.energievergelijk.nl/onderwerpen/terugleververgoeding", "overstap.py OFFERS"),
]

MONEY = re.compile(r"€\s?\d|\d\s?%|\bper\s+(kwh|m3|m³|kw|m2|m²)\b|\bcent\b", re.I)
DATEONLY = re.compile(r"^(laatst\s+)?(gewijzigd|bijgewerkt|gepubliceerd|update)", re.I)
UA = {"User-Agent": "Mozilla/5.0 (compatible; zontijd-watch/1.0)", "Accept-Language": "nl-NL,nl;q=0.9"}
FAIL_DAYS = 5          # a page that fails this many runs in a row gets one message


def sources() -> list[tuple[str, str, str, str]]:
    out = list(SOURCES)
    for i, url in enumerate(u.strip() for u in z.env_str("GEMEENTE_URLS").split(",") if u.strip()):
        out.append((f"gemeente{i + 1}", f"Local council scheme {i + 1} (gemeente)", url, "plus.py / loonhet.py"))
    return out


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode(resp.headers.get_content_charset() or "utf-8", "replace")


def facts(page: str) -> list[str]:
    """The sentences of a page that carry an amount, cleaned and in page order."""
    page = re.sub(r"(?is)<(script|style|noscript|svg|header|footer|nav)\b.*?</\1>", " ", page)
    page = re.sub(r"(?i)<br\s*/?>|</(p|li|tr|td|th|h\d|div|dd|dt)>", "\n", page)
    text = html.unescape(re.sub(r"<[^>]+>", " ", page)).replace("\xa0", " ")
    out, seen = [], set()
    for line in text.split("\n"):
        line = re.sub(r"\s+", " ", line).strip()
        for part in re.split(r"(?<=[.!?])\s+(?=[A-Z€])", line):
            part = part.strip()
            if 8 <= len(part) <= 400 and MONEY.search(part) and not DATEONLY.match(part) and part not in seen:
                seen.add(part)
                out.append(part)
    return out


def digest(lines: list[str]) -> str:
    return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()[:16]


def compare(state: dict, key: str, lines: list[str]) -> tuple[list[str], list[str]] | None:
    """(added, removed) when the money sentences changed; None when same or first time."""
    old = state.get(key)
    state[key] = {"digest": digest(lines), "lines": lines, "fails": 0,
                  "since": (old or {}).get("since") if old and old.get("digest") == digest(lines)
                  else datetime.now(timezone.utc).date().isoformat()}
    if not old or not old.get("lines") or old.get("digest") == digest(lines):
        return None
    before, after = set(old["lines"]), set(lines)
    added, removed = [x for x in lines if x not in before], [x for x in old["lines"] if x not in after]
    return (added, removed) if added or removed else None


def message(label: str, url: str, feeds: str, added: list[str], removed: list[str]) -> str:
    lines = [f"🔎 {label} changed its amounts."]
    if added:
        lines.append("New: " + " | ".join(a[:180] for a in added[:4]) + (" …" if len(added) > 4 else ""))
    if removed:
        lines.append("Gone: " + " | ".join(r[:180] for r in removed[:3]) + (" …" if len(removed) > 3 else ""))
    lines.append(f"ZonTijd's table ({feeds}) needs a look. Once it's updated, your phone reruns the numbers "
                 "for your house and tells you if it matters.")
    lines.append(url)
    return "\n".join(lines)


def open_issue(title: str, body: str) -> None:
    repo, token = os.environ.get("GITHUB_REPOSITORY"), os.environ.get("GITHUB_TOKEN")
    if not repo or not token:
        return
    req = urllib.request.Request(f"https://api.github.com/repos/{repo}/issues", method="POST",
                                 data=json.dumps({"title": title, "body": body, "labels": ["watch"]}).encode(),
                                 headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                                          "User-Agent": "zontijd-watch"})
    try:
        urllib.request.urlopen(req, timeout=30).read()
    except Exception as exc:
        print(f"Issue not opened: {exc}", file=sys.stderr)


def run(state: dict, get=fetch, send=None, issue=open_issue) -> int:
    send = send or (lambda title, text: z.notify(text, title, "mag"))
    alerts = 0
    for key, label, url, feeds in sources():
        try:
            lines = facts(get(url))
        except Exception as exc:
            st = state.setdefault(key, {})
            st["fails"] = st.get("fails", 0) + 1
            print(f"{key}: fetch failed ({exc}), {st['fails']} run(s) in a row", file=sys.stderr)
            if st["fails"] == FAIL_DAYS:
                send("ZonTijd watch: page unreachable",
                     f"⚠️ {label} couldn't be read for {FAIL_DAYS} days. It may have moved: {url}")
            continue
        if not lines:
            print(f"{key}: no amounts found (page layout changed?)", file=sys.stderr)
            continue
        diff = compare(state, key, lines)
        print(f"{key}: {len(lines)} amount lines, {'CHANGED' if diff else 'same'}")
        if diff:
            text = message(label, url, feeds, *diff)
            send("ZonTijd watch: subsidy or rule change", text)
            issue(f"Update the tables: {label}", text + "\n\n---\n_Opened by the ZonTijd watch job._")
            alerts += 1
    return alerts


def main(argv: list[str]) -> int:
    path = argv[argv.index("--state") + 1] if "--state" in argv else os.path.expanduser("~/.zontijd-watch.json")
    try:
        with open(path, encoding="utf-8") as fh:
            state = json.load(fh)
    except Exception:
        state = {}
    first = not state
    n = run(state)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(state, fh, ensure_ascii=False, indent=1)
    print("First run: pages remembered, nothing sent." if first else f"{n} change(s) sent.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
