#!/usr/bin/env python3
"""ZonTijd health check: runs every hour on GitHub Actions and pings you when something stops.

- The phone (live_surplus.py) posts a heartbeat to the hidden "-sys" ntfy topic every
  30 minutes. If none arrives for 75 minutes, you get one alert, and one more when it's back.
- Around 18:00 Dutch time it checks that today's daily plan was actually sent (by GitHub or the phone).

No state is stored anywhere: the alerts it sends are also posted to the hidden topic, so the
next run can see it already told you. ntfy keeps messages for 12 hours, so a phone that
stays offline gets a reminder about twice a day.
"""

from __future__ import annotations

import sys
import time
from datetime import datetime, timezone

import zontijd as z

PHONE_QUIET_S = 75 * 60
PLAN_CHECK_UTC_HOUR = 17      # 18:00 in winter, 19:00 in summer: after GitHub's tries (13:30-15:20 UTC)
PLAN_WINDOW_S = 6 * 3600      # and after the phone's back-up send at 18:00 local


def latest(msgs: list[dict], prefix: str) -> dict | None:
    hits = [m for m in msgs if m["message"].startswith(prefix)]
    return hits[-1] if hits else None


def decide(msgs: list[dict], now: float, utc_hour: int) -> list[tuple[str, str, str]]:
    """What to send: [(title, text for you, marker for the hidden topic)]."""
    out = []
    hb = latest(msgs, "hb")
    down = latest(msgs, "alert phone-down")
    up = latest(msgs, "alert phone-up")
    already_down = down is not None and (hb is None or down["time"] > hb["time"]) and (
        up is None or up["time"] < down["time"])

    if hb is None or now - hb["time"] > PHONE_QUIET_S:
        if not already_down:
            when = (f"since {datetime.fromtimestamp(hb['time'], z.TZ):%H:%M}" if hb
                    else "for over 12 hours")
            out.append(("ZonTijd: phone offline",
                        f"📵 The S22 hasn't checked in {when}, so live solar and car alerts are off.\n"
                        "Check that it's on, on Wi-Fi and charging. If Termux was closed, open it "
                        "and run the update line again. If the car is plugged in and paused, tap Resume in "
                        "the Zaptec app.",
                        "alert phone-down"))
    elif down is not None and down["time"] < hb["time"] and (up is None or up["time"] < down["time"]):
        out.append(("ZonTijd: phone back", "✅ The S22 is checking in again. Live alerts are back on.",
                    "alert phone-up"))

    if utc_hour == PLAN_CHECK_UTC_HOUR:
        recent = [m for m in msgs if now - m["time"] <= PLAN_WINDOW_S]
        if not any(m["message"].startswith(("plan ", "daily-failed", "alert no-plan")) for m in recent):
            out.append(("ZonTijd: no plan today",
                        "⚠️ Tomorrow's plan wasn't sent today, not by GitHub and not by the phone. "
                        "Open the repo's Actions tab and press 'Run workflow' on 'ZonTijd daily'.",
                        "alert no-plan"))
    return out


def main() -> int:
    topic = z.sys_topic()
    if not topic:
        print("Set NTFY_TOPIC first.", file=sys.stderr)
        return 1
    server = z.env_str("NTFY_SERVER", "https://ntfy.sh")
    msgs = z.poll_ntfy(topic, server, "12h")
    hb = latest(msgs, "hb")
    print(f"{len(msgs)} messages on the hidden topic; last heartbeat: "
          f"{datetime.fromtimestamp(hb['time'], z.TZ):%d %b %H:%M} ({hb['message']})" if hb else
          f"{len(msgs)} messages on the hidden topic; no heartbeat in the last 12 hours")
    for title, text, marker in decide(msgs, time.time(), datetime.now(timezone.utc).hour):
        print(f"Sending: {text}")
        z.notify(text, title, "warning" if "back" not in title else "white_check_mark")
        z.post_sys(marker)
    return 0


if __name__ == "__main__":
    sys.exit(main())
