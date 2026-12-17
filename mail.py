"""Email alerts next to ntfy: each household picks ntfy, email or both.

Settings (environment, ~/.zontijd-env, repository variables/secrets or a friend's JSON file):
  ALERTS      ntfy | email | both. Empty = ntfy when NTFY_TOPIC is set, plus email when EMAIL is set.
  EMAIL       where the emails go.

How an email is sent, first one that is set wins:
  MAIL_API + MAIL_TOKEN   the ZonTijd mail service (the Plus Worker, sh setup_mail.sh). It adds a
                          one-click unsubscribe link and never mails someone who unsubscribed.
  PLUS_LINK               Plus Live devices: the same service, to the address chosen on My Plus.
  RESEND_KEY + MAIL_FROM  your own Resend account (self-hosted copies). Unsubscribe = reply STOP.
Nothing set = no email; ntfy works as before.

Email suits the daily plan, reminders, weekly/monthly reports and Plus alerts. Instant alerts
("spare sun now", "car plugged in") stay in the ntfy app: an email arrives too late for those.
"""

from __future__ import annotations

import json
import os
import re
import urllib.request
from typing import Callable

UA = {"User-Agent": "zontijd-mail/1.0"}
CHANNELS = ("ntfy", "email", "both")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
CONTACT = "zontijdrapport@gmail.com"

Getter = Callable[..., str]


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _licence_alerts() -> str:
    """Plus Live: the choice made on My Plus, as the device last heard it (licence.py caches it)."""
    try:
        import licence
        return str(licence.load_cache().get("alerts") or "")
    except Exception:
        return ""


def choice(get: Getter = _env) -> str:
    """'ntfy', 'email', 'both' or '' (nothing set up)."""
    a = (get("ALERTS") or "").strip().lower()
    if a not in CHANNELS and get("PLUS_LINK"):
        a = _licence_alerts()
    if a in CHANNELS:
        return a
    topic, email = bool(get("NTFY_TOPIC")), bool(get("EMAIL"))
    return "both" if topic and email else "ntfy" if topic else "email" if email else ""


def wants_ntfy(get: Getter = _env) -> bool:
    return bool(get("NTFY_TOPIC")) and choice(get) in ("ntfy", "both")


def can_email(get: Getter = _env) -> bool:
    if get("PLUS_LINK"):
        return True
    if not EMAIL_RE.match(get("EMAIL") or ""):
        return False
    return bool((get("MAIL_API") and get("MAIL_TOKEN")) or (get("RESEND_KEY") and get("MAIL_FROM")))


def wants_email(get: Getter = _env) -> bool:
    return choice(get) in ("email", "both") and can_email(get)


def subject_for(title: str, text: str) -> str:
    """The title if it says something; otherwise the message's first line (that's the headline)."""
    first = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")
    if title and title.strip() not in ("ZonTijd", ""):
        return title.strip()[:120]
    return ("ZonTijd: " + first)[:120] if first else "ZonTijd"


def footer(lang: str) -> str:
    if lang == "en":
        return ("\n\n—\nZonTijd · https://zontijd.nl\nYou get this because you chose email alerts. "
                "Rather have them in the ntfy app? Change it where you set ZonTijd up.")
    return ("\n\n—\nZonTijd · https://zontijd.nl\nJe krijgt dit omdat je seintjes per e-mail koos. "
            "Liever in de ntfy-app? Pas het aan waar je ZonTijd instelde.")


def _post(url: str, body: dict, headers: dict) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST",
                                 headers={**UA, "Content-Type": "application/json", **headers})
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read()
    try:
        return json.loads(raw or b"{}")
    except ValueError:
        return {}


def _plus_base(get: Getter) -> str:
    base = get("MAIL_API") or get("PLUS_API")
    if base:
        return base.rstrip("/")
    import licence
    return licence.api_base()


def send_email(subject: str, text: str, get: Getter = _env) -> bool:
    """Send one email the cheapest way that is set up. True when it went out."""
    lang = "en" if (get("LANGUAGE") or "").lower().startswith("en") else "nl"
    to = (get("EMAIL") or "").strip()
    if get("MAIL_API") and get("MAIL_TOKEN") and EMAIL_RE.match(to):
        r = _post(get("MAIL_API").rstrip("/") + "/api/mail", {"to": to, "subject": subject, "text": text, "lang": lang},
                  {"Authorization": "Bearer " + get("MAIL_TOKEN")})
        return bool(r.get("sent"))
    if get("PLUS_LINK"):
        link = get("PLUS_LINK")
        token = link.split("#", 1)[1] if "#" in link else link
        r = _post(_plus_base(get) + "/api/mail", {"subject": subject, "text": text, "lang": lang},
                  {"Authorization": "Bearer " + token.strip()})
        return bool(r.get("sent"))
    if get("RESEND_KEY") and get("MAIL_FROM") and EMAIL_RE.match(to):
        reply = get("MAIL_REPLY") or CONTACT
        body = {"from": get("MAIL_FROM"), "to": [to], "subject": subject, "text": text + footer(lang)
                + ("\nStop? Reply STOP." if lang == "en" else "\nStoppen? Antwoord met STOP."),
                "reply_to": reply, "headers": {"List-Unsubscribe": f"<mailto:{reply}?subject=STOP>"}}
        r = _post("https://api.resend.com/emails", body, {"Authorization": "Bearer " + get("RESEND_KEY")})
        return bool(r.get("id"))
    return False


def deliver(title: str, text: str, ntfy: Callable[[], None] | None, get: Getter = _env,
            email_text: str | None = None) -> bool:
    """Send a (not urgent) message the way the household chose. ntfy() does the ntfy part.
    email_text: a longer text for the email only (e.g. with a ready-to-send booking email inside).
    True if at least one channel took it. An email problem never stops the ntfy message."""
    sent = False
    if ntfy and wants_ntfy(get):
        ntfy()
        sent = True
    if wants_email(get):
        try:
            sent = send_email(subject_for(title, text), email_text or text, get) or sent
        except Exception as exc:      # a mail hiccup must not break the daily run
            print(f"Email not sent: {type(exc).__name__}")
    return sent
