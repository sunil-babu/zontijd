"""Plus Live on your own phone or Raspberry Pi: is the subscription still active?

Set by the installer (start.sh) in ~/.zontijd-env:
  PLUS_LINK   your personal link from zontijd.nl/plus/mijn/ (or just the code after the #)
  PLUS_API    the Plus service address (the installer looks it up on zontijd.nl)

Once a day the device asks the Plus service "is this link active?". Only that question goes out:
no meter data, no usage. If the internet is down, the last good answer counts for 7 days.
No PLUS_LINK (friends' and self-hosted installs) = no check at all; everything runs as before.

  python licence.py      show the status
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request

CACHE = os.path.expanduser("~/.zontijd-licence.json")
SITE_CONFIG = "https://zontijd.nl/plus/config.json"
GRACE_S = 7 * 86400
EVERY_S = 86400
UA = {"User-Agent": "zontijd-live/1.0"}


def token_from(link: str) -> str:
    """The code from a personal link: https://zontijd.nl/plus/mijn/#CODE, or the bare CODE."""
    link = (link or "").strip().strip("'\"")
    return link.split("#", 1)[1].strip() if "#" in link else link


def api_base() -> str:
    base = os.environ.get("PLUS_API", "").strip()
    if base:
        return base.rstrip("/")
    with urllib.request.urlopen(urllib.request.Request(SITE_CONFIG, headers=UA), timeout=20) as r:
        return (json.load(r).get("api") or "").rstrip("/")


def ask(token: str, base: str | None = None, device: bool = True) -> dict:
    """The account as the Plus service sees it: {status, plan, topic, ...}. Raises on network trouble;
    returns {"status": "unknown_link"} when the service doesn't know the link."""
    base = base or api_base()
    if not base:
        raise RuntimeError("Plus is not open yet (no service address on zontijd.nl)")
    req = urllib.request.Request(f"{base}/api/me" + ("?device=1" if device else ""),
                                 headers={**UA, "Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.load(r)
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 404):
            return {"status": "unknown_link"}
        raise


def load_cache(path: str = CACHE) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def save_cache(c: dict, path: str = CACHE) -> None:
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(c, fh)


def check(now: float | None = None, asker=ask, path: str = CACHE, force: bool = False) -> dict:
    """{"on": bool, "state": "free" | "active" | "ended" | "offline", "plan": ..., "say": text to send once or None}."""
    now = now or time.time()
    link = os.environ.get("PLUS_LINK", "").strip()
    if not link:
        return {"on": True, "state": "free", "say": None}
    c = load_cache(path)
    if not force and c.get("checked") and now - c["checked"] < EVERY_S and c.get("state") in ("active", "ended"):
        return {"on": c["state"] == "active", "state": c["state"], "plan": c.get("plan"), "say": None}
    try:
        me = asker(token_from(link))
    except Exception as exc:
        ok = c.get("good_at") and now - c["good_at"] < GRACE_S
        return {"on": bool(ok) or not c, "state": "offline", "plan": c.get("plan"), "error": str(exc),
                "say": None}
    active = me.get("status") == "active" and me.get("plan") == "live"
    state = "active" if active else "ended"
    say = None
    if state == "ended" and c.get("state") != "ended":
        if me.get("status") == "active":
            say = ("Je abonnement is Plus, niet Plus Live. Live-seintjes en dashboard staan uit; kies Plus Live op "
                   "zontijd.nl/plus/meter/ om ze aan te zetten. / Your subscription is Plus, not Plus Live: live alerts are off.")
        else:
            say = ("ZonTijd Plus Live is gestopt (abonnement beëindigd of link onbekend). Live-seintjes en dashboard "
                   "staan uit tot je weer abonneert op zontijd.nl/plus/meter/. / Plus Live has ended; live alerts are off.")
    elif state == "active" and c.get("state") == "ended":
        say = "ZonTijd Plus Live staat weer aan. / Plus Live is on again."
    c.update({"checked": now, "state": state, "plan": me.get("plan"), "status": me.get("status"),
              "alerts": me.get("alerts") or "ntfy"})        # ntfy / email / both, chosen on My Plus (mail.py)
    if active:
        c["good_at"] = now
    save_cache(c, path)
    return {"on": active, "state": state, "plan": me.get("plan"), "say": say}


def main() -> int:
    for line in open(os.path.expanduser("~/.zontijd-env"), encoding="utf-8") if os.path.exists(os.path.expanduser("~/.zontijd-env")) else []:
        k, _, v = line.strip().partition("=")
        if k and v and not k.startswith("#"):
            os.environ.setdefault(k, v)
    r = check(force=True)
    print({"free": "No Plus link set: free / self-hosted install, nothing to check.",
           "active": "Plus Live is active ✅",
           "ended": "Plus Live is not active ❌ (ended, or the link is Plus without Live, or unknown).",
           "offline": f"Can't reach the Plus service: {r.get('error')}. Live keeps running for 7 days on the last good answer."}[r["state"]])
    return 0 if r["on"] else 1


if __name__ == "__main__":
    sys.exit(main())
