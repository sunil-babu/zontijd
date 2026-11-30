#!/usr/bin/env python3
"""ZonTijd live: alert when your solar panels are exporting power right now.

Runs at home (Raspberry Pi, NAS or PC) because the HomeWizard P1 meter can only be
read on your home network. Uses only the Python standard library.

Before starting: in the HomeWizard Energy app, go to Settings -> Meters -> your P1
meter -> turn on "Local API". Note the meter's IP address shown there.

Settings (environment variables):
  P1_HOST            IP address of the HomeWizard P1 meter, e.g. 192.168.1.50  (required)
  NTFY_TOPIC         same topic as the daily message                          (required)
  NTFY_SERVER        default https://ntfy.sh
  SMALL_W            export level for "start the washer/dryer", default 1000 W
  BIG_W              export level for "charge the car", default 3000 W
  AVERAGE_MINUTES    how long the export must last, default 5
  COOLDOWN_MINUTES   minimum time between alerts, default 90
  POLL_SECONDS       how often to read the meter, default 30
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.parse
import urllib.request
from collections import deque
from datetime import datetime

UA = {"User-Agent": "zontijd-live/1.0"}


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


def read_power_w(host: str) -> float:
    """Net power in watts: positive = importing from the grid, negative = exporting."""
    with urllib.request.urlopen(f"http://{host}/api/v1/data", timeout=10) as resp:
        data = json.load(resp)
    return float(data["active_power_w"])


def send_ntfy(topic: str, title: str, text: str, server: str) -> None:
    req = urllib.request.Request(
        f"{server.rstrip('/')}/{urllib.parse.quote(topic)}",
        data=text.encode("utf-8"),
        headers={**UA, "Title": title, "Tags": "sunny"},
        method="POST",
    )
    urllib.request.urlopen(req, timeout=30).read()


class SurplusWatcher:
    """Decides when to alert, from a stream of meter readings. Kept separate for testing."""

    def __init__(self, small_w: float, big_w: float, window: int, cooldown_s: float):
        self.small_w = small_w
        self.big_w = big_w
        self.readings: deque[float] = deque(maxlen=window)
        self.cooldown_s = cooldown_s
        self.last_alert: float | None = None
        self.last_level = 0

    def add(self, power_w: float, now: float) -> str | None:
        self.readings.append(power_w)
        if len(self.readings) < self.readings.maxlen:
            return None
        export = -sum(self.readings) / len(self.readings)   # average export in W
        level = 2 if export >= self.big_w else 1 if export >= self.small_w else 0
        if level == 0:
            return None
        in_cooldown = self.last_alert is not None and now - self.last_alert < self.cooldown_s
        # Alert on a new surplus, or when it grows from "small" to "big" even during cooldown.
        if in_cooldown and level <= self.last_level:
            return None
        self.last_alert = now
        self.last_level = level
        kw = export / 1000
        if level == 2:
            return f"You're sending {kw:.1f} kW back to the grid. Good time to charge the car 🚗 or run the dryer 🌀."
        return f"You're sending {kw:.1f} kW back to the grid. Good time to start the washer 👕 or dishwasher."


def main() -> int:
    host, topic = env("P1_HOST"), env("NTFY_TOPIC")
    if not host or not topic:
        print("Set P1_HOST and NTFY_TOPIC first (see the top of this file).", file=sys.stderr)
        return 1
    server = env("NTFY_SERVER", "https://ntfy.sh")
    poll = float(env("POLL_SECONDS", "30"))
    window = max(1, int(float(env("AVERAGE_MINUTES", "5")) * 60 / poll))
    watcher = SurplusWatcher(float(env("SMALL_W", "1000")), float(env("BIG_W", "3000")),
                             window, float(env("COOLDOWN_MINUTES", "90")) * 60)

    print(f"Watching P1 meter at {host} every {poll:.0f}s", flush=True)
    while True:
        try:
            power = read_power_w(host)
            msg = watcher.add(power, time.monotonic())
            if msg:
                print(f"{datetime.now():%H:%M} {msg}", flush=True)
                send_ntfy(topic, "ZonTijd: free solar now", msg, server)
        except Exception as exc:  # keep running through Wi-Fi hiccups
            print(f"{datetime.now():%H:%M} reading failed: {exc}", file=sys.stderr, flush=True)
        time.sleep(poll)


if __name__ == "__main__":
    sys.exit(main())
