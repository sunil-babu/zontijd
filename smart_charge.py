"""ZonTijd smart charging: pause the Zaptec at expensive times and resume it at the cheapest
block (or on solar surplus), always leaving enough time to charge before the morning.

Four modes, set on the phone with `sh ~/zontijd/ev.sh off|dry|on|window` (read every check, no restart):
  off     never touches the charger
  dry     (default) works out what it would do and tells you, but never touches the charger
  on      really pauses and resumes charging, following the prices
  window  fixed hours: the car only charges from 01:00 to 05:00 (EV_WINDOW, default "1-5").
          Any charge outside those hours is paused, it resumes at 01:00 and pauses again at 05:00.
          Tap Resume in the Zaptec app twice to charge now anyway (the first one gets paused again,
          because some cars restart by themselves); that lasts until the next 01:00.

Safety rules (on):
  - Only pauses in the first 15 minutes after charging starts (never a charge that's under way),
    only while the car is actually charging, and only if waiting saves at least
    EV_MIN_SAVING and the cheap block still finishes before READY_BY.
  - Always resumes by READY_BY - EV_HOURS - EV_BUFFER_HOURS, even if that's not cheap.
  - Resumes straight away if prices can't be loaded, or when you switch to off or dry.
  - If you resume charging yourself in the Zaptec app, it leaves that charge alone.
  - At most one command every 15 minutes and EV_MAX_COMMANDS per plug-in.
  - Its memory is saved in ~/.zontijd-ev.json, so a phone restart doesn't lose a paused car.

Settings (environment variables):
  READY_BY          hour the car must be charged by, default 7
  EV_HOURS, EV_KWH  how long a typical charge takes / how much, default 4 h / 30 kWh
  EV_BUFFER_HOURS   extra margin before READY_BY, default 1
  EV_MIN_SAVING     only pause if it saves at least this much, default 1.00 (EUR)
  EV_MIN_PRICE_GAP  only pause if the price now is this much above the cheap block, default 0.03 (EUR/kWh)
                    (on the fixed rates: evenings and mornings yes, the 12-16 afternoon rate no)
  SOLAR_RESUME_W    resume while paused if exporting this much solar for 10 min, default 3500
                    (only from 2027: with net metering, exported solar is already worth the full price)
  SOLAR_STOP_W      after a solar start, pause again if importing this much for 10 min, default 2500
  EV_MAX_COMMANDS   per plug-in, default 6
  EV_WINDOW         hours for window mode, default "1-5" (01:00 to 05:00)
"""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta

import zaptec

MODE_FILE = os.path.expanduser("~/.zontijd-ev-mode")
STATE_FILE = os.path.expanduser("~/.zontijd-ev.json")
MIN_GAP_S = 15 * 60


def env(name: str, default: str) -> str:
    return os.environ.get(name, "").strip() or default


def read_mode() -> str:
    try:
        with open(MODE_FILE, encoding="utf-8") as fh:
            mode = fh.read().strip().lower()
    except OSError:
        mode = ""
    return mode if mode in ("off", "dry", "on", "window") else "dry"


@dataclass
class Settings:
    ready_by: int = 7
    hours: int = 4
    kwh: float = 30.0
    buffer_h: float = 1.0
    min_saving: float = 1.0
    min_gap: float = 0.03
    solar_resume_w: float = 3500.0
    solar_stop_w: float = 2500.0
    max_commands: int = 6
    window: tuple[int, int] = (1, 5)

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(ready_by=int(float(env("READY_BY", "7"))), hours=int(float(env("EV_HOURS", "4"))),
                   kwh=float(env("EV_KWH", "30")), buffer_h=float(env("EV_BUFFER_HOURS", "1")),
                   min_saving=float(env("EV_MIN_SAVING", "1.00")), min_gap=float(env("EV_MIN_PRICE_GAP", "0.03")),
                   solar_resume_w=float(env("SOLAR_RESUME_W", "3500")),
                   solar_stop_w=float(env("SOLAR_STOP_W", "2500")),
                   max_commands=int(float(env("EV_MAX_COMMANDS", "6"))),
                   window=parse_window(env("EV_WINDOW", "1-5")))


def parse_window(text: str) -> tuple[int, int]:
    try:
        a, b = (int(float(x)) % 24 for x in text.replace(":00", "").split("-"))
        return (a, b) if a != b else (1, 5)
    except ValueError:
        return (1, 5)


def in_window(now: datetime, window: tuple[int, int]) -> bool:
    a, b = window
    return a <= now.hour < b if a < b else (now.hour >= a or now.hour < b)


def next_window_start(now: datetime, window: tuple[int, int]) -> datetime:
    d = now.replace(hour=window[0], minute=0, second=0, microsecond=0)
    return d if d > now else d + timedelta(days=1)


@dataclass
class Session:
    paused: bool = False          # paused by ZonTijd (in dry mode: would have paused)
    reason: str = ""              # why charging is running: "", "plan", "safety", "solar", "user"
    hands_off: bool = False       # don't touch this charge any more
    commands: int = 0
    last_cmd: float = 0.0         # unix time
    resumed_at: float = 0.0
    charging_since: float = 0.0   # when this charge started (unix time)
    dry: bool = False
    extra: dict = field(default_factory=dict)


def deadline(now: datetime, ready_by: int) -> datetime:
    d = now.replace(hour=ready_by, minute=0, second=0, microsecond=0)
    return d if d > now else d + timedelta(days=1)


def plan(prices: dict, now: datetime, s: Settings, tariff) -> tuple[datetime, float, float] | None:
    """Cheap block of s.hours that ends by the deadline: (start, block avg, avg if charging now)."""
    now_hour = now.replace(minute=0, second=0, microsecond=0)
    end = deadline(now, s.ready_by)
    hours = sorted(h for h in prices if now_hour <= h < end)
    if not hours or hours[0] != now_hour:
        return None
    blocks = []
    for i in range(len(hours) - s.hours + 1):
        win = hours[i:i + s.hours]
        if win[-1] - win[0] == timedelta(hours=s.hours - 1) and win[-1] + timedelta(hours=1) <= end:
            hp = [tariff.import_price(prices[h]) for h in win]
            blocks.append((sum(hp) / s.hours, win[0], max(hp)))
    if not blocks:
        return None
    first = hours[:s.hours]
    now_avg = sum(tariff.import_price(prices[h]) for h in first) / len(first)
    # Earliest block whose every hour is within min_gap of the cheapest block's average
    # (no point waiting all day to save 2 cents).
    cheapest = min(b[0] for b in blocks)
    best_avg, best_start, _ = min((b for b in blocks if b[0] == cheapest or b[2] <= cheapest + s.min_gap + 1e-9), key=lambda b: b[1])
    return best_start, best_avg, now_avg


class SmartCharger:
    """Decides pause/resume from charger state, prices and the P1 meter. send() does the commands."""

    def __init__(self, settings: Settings, send, notify, now_ts, state_file: str | None = STATE_FILE):
        self.s, self.send, self.notify, self.now_ts = settings, send, notify, now_ts
        self.state_file = state_file
        self.sess = self._load()
        self.disabled = False      # set after a 403: the account may not control the charger

    # ---- memory
    def _load(self) -> Session:
        if self.state_file:
            try:
                with open(self.state_file, encoding="utf-8") as fh:
                    return Session(**json.load(fh))
            except Exception:
                pass
        return Session()

    def _save(self) -> None:
        if self.state_file:
            with open(self.state_file, "w", encoding="utf-8") as fh:
                json.dump(asdict(self.sess), fh)

    # ---- actions
    def _command(self, cmd: int, dry: bool) -> bool:
        if dry:
            return True
        try:
            self.send(cmd)
        except zaptec.ZaptecError as exc:
            if exc.status in (401, 403):
                self.disabled = True
                self.notify("⚠️ Zaptec says this account can't pause or resume the charger, so smart charging "
                            "is off. Alerts still work. Ask your installer to make you the installation owner.")
            else:
                self.notify(f"⚠️ Zaptec didn't accept the {'pause' if cmd == zaptec.CMD_PAUSE else 'resume'} "
                            f"command ({exc.status}). Check the Zaptec app.")
            return False
        return True

    def _resume(self, why: str, text: str, dry: bool) -> None:
        if self._command(zaptec.CMD_RESUME, dry):
            self.sess.paused, self.sess.reason = False, why
            self.sess.commands += 1
            self.sess.last_cmd = self.sess.resumed_at = self.now_ts()
            if why == "safety":
                self.sess.hands_off = True
            self.notify(("🧪 Dry run: I would now resume charging. " if dry else "⚡ Charging resumed. ") + text)
        elif not dry:
            # Couldn't resume: never keep trying to manage this charge.
            self.sess.paused, self.sess.hands_off = False, True
            self.notify("⚠️ Please tap Resume in the Zaptec app so the car charges tonight.")
        self._save()

    # ---- main entry, called every Zaptec check
    def update(self, mode: str, st: dict | None, now: datetime, prices: dict | None, tariff,
               export_w: float | None, import_w: float | None) -> None:
        """st = charger state from zaptec.state(); export_w/import_w = 10-minute P1 averages."""
        sess, s = self.sess, self.s
        dry = mode == "dry"
        if st is None:
            return
        charging = st["mode"] == zaptec.CHARGING
        paused_on_charger = st["mode"] == zaptec.FINISHED and st["final_stop"]

        if st["mode"] == zaptec.DISCONNECTED:
            if sess != Session():
                self.sess = Session()
                self._save()
            return

        if mode == "window" and not self.disabled:
            self._window(st, now)
            return
        # Switched off (or to dry) while we had the car paused for real: give it back.
        if sess.paused and not sess.dry and mode != "on":
            if paused_on_charger:
                self._resume("user", "Smart charging is off.", dry=False)
            else:
                sess.paused, sess.hands_off = False, True
                self._save()
            return
        # Switched from dry to on during a pretend pause: forget the pretend pause.
        if sess.paused and sess.dry and not dry:
            sess.paused = False
            self._save()
        if mode == "off" or self.disabled or sess.hands_off:
            return
        if not sess.paused:
            sess.dry = dry

        # Someone pressed Resume in the Zaptec app (or the car restarted itself): leave it be.
        if sess.paused and not dry and charging:
            sess.paused, sess.hands_off, sess.reason = False, True, "user"
            self._save()
            self.notify("👍 Charging was resumed outside ZonTijd, so I'll leave this charge alone.")
            return

        now_ts = self.now_ts()
        gap_ok = now_ts - sess.last_cmd >= MIN_GAP_S
        latest_start = deadline(now, s.ready_by) - timedelta(hours=s.hours + s.buffer_h)
        p = plan(prices, now, s, tariff) if prices else None
        now_hour = now.replace(minute=0, second=0, microsecond=0)
        ready = f"{deadline(now, s.ready_by):%H:%M}"

        if sess.paused:
            if p is None:
                self._resume("safety", "I couldn't load prices, so I'm not taking any chances.", dry)
            elif now >= latest_start:
                self._resume("safety", f"Last safe moment to be charged by {ready}.", dry)
            elif p[0] <= now_hour:
                self._resume("plan", f"Cheapest block now, about €{p[1]:.2f}/kWh.", dry)
            elif (not tariff.net_metering and export_w is not None and export_w >= s.solar_resume_w and gap_ok):
                self._resume("solar", f"Sending {export_w / 1000:.1f} kW of solar to the grid, using it for the car.",
                             dry)
            return

        if not charging:
            return
        if not sess.charging_since:
            sess.charging_since = now_ts
            self._save()
        if sess.commands >= s.max_commands or not gap_ok or p is None:
            return
        if sess.reason in ("plan", "safety", "user"):
            return          # resumed for the cheap block or to be safe: let it finish
        if sess.reason == "solar":
            # Started on sunshine: pause again only if the sun has gone and we're drawing a lot from the grid.
            if import_w is None or import_w < s.solar_stop_w or now_ts - sess.resumed_at < 30 * 60:
                return
        start, best_avg, now_avg = p
        if now >= latest_start:
            sess.hands_off = True   # charging into the morning: never pause it now
            self._save()
            return
        if start <= now_hour and not sess.reason:
            sess.reason = "plan"    # already charging in the cheapest block: let it finish
            self._save()
            return
        if sess.reason != "solar" and now_ts - sess.charging_since > MIN_GAP_S:
            sess.hands_off = True   # charge has been running a while at an OK price: never pause it midway
            self._save()
            return
        saving = (now_avg - best_avg) * s.kwh
        price_now = tariff.import_price(prices[now_hour])
        if saving < s.min_saving or price_now - best_avg < s.min_gap:
            return
        if self._command(zaptec.CMD_PAUSE, dry):
            sess.paused, sess.reason, sess.dry = True, "", dry
            sess.commands += 1
            sess.last_cmd = now_ts
            self._save()
            end = start + timedelta(hours=s.hours)
            day = "tomorrow " if start.date() > now.date() else ""
            head = "🧪 Dry run: I would pause charging now." if dry else "⏸️ Charging paused."
            self.notify(f"{head} Now €{price_now:.2f}/kWh; I'll resume {day}{start:%H:%M}–{end:%H:%M} at "
                        f"€{best_avg:.2f} (saves ~€{saving:.2f}), and by {latest_start:%H:%M} at the latest so "
                        f"it's charged by {ready}." + ("" if dry else " Need it now? Tap Resume in the Zaptec app."))

    # ---- window mode: charge only between fixed hours (default 01:00-05:00)
    def _window(self, st: dict, now: datetime) -> None:
        sess, s, x = self.sess, self.s, self.sess.extra
        a, b = s.window
        hours = f"{a:02d}:00–{b:02d}:00"
        charging = st["mode"] == zaptec.CHARGING
        paused_on_charger = st["mode"] == zaptec.FINISHED and st["final_stop"]
        now_ts = self.now_ts()
        gap_ok = now_ts - sess.last_cmd >= MIN_GAP_S
        start = next_window_start(now, s.window)
        if x.get("override_until", 0) and now_ts >= x["override_until"]:
            x.pop("override_until")
            x.pop("restarts", None)
            sess.hands_off = False

        if in_window(now, s.window):
            key = f"{now:%Y-%m-%d}" if now.hour >= a or a < b else f"{now - timedelta(days=1):%Y-%m-%d}"
            if charging:
                if sess.paused:
                    sess.paused = False
                    self._save()
                return
            if (paused_on_charger or sess.paused) and x.get("resumed_for") != key and gap_ok:
                x["resumed_for"], x["restarts"] = key, 0
                try:
                    self.send(zaptec.CMD_RESUME)
                except zaptec.ZaptecError as exc:
                    self._window_error(exc, "resume", now)
                    self.notify(f"⚠️ I couldn't start charging at {now:%H:%M}. Please tap Resume in the Zaptec app.")
                else:
                    self.notify(f"⚡ Charging started ({hours}).")
                sess.paused, sess.reason, sess.last_cmd = False, "window", now_ts
                self._save()
            return

        # Outside the window
        if not charging or x.get("override_until") or not gap_ok:
            return
        if sess.paused:
            # It started again after we paused it: the Zaptec app, or the car restarting by itself.
            x["restarts"] = x.get("restarts", 0) + 1
            if x["restarts"] >= 2:
                sess.paused, x["override_until"] = False, start.timestamp()
                self._save()
                self.notify(f"👍 Charging was started again, so I'll leave it running. Back to {hours} "
                            f"from {start:%H:%M}.")
                return
        try:
            self.send(zaptec.CMD_PAUSE)
        except zaptec.ZaptecError as exc:
            self._window_error(exc, "pause", now)
            sess.last_cmd = now_ts
            self._save()
            return
        x["fails"] = 0
        was_window = sess.reason == "window"
        sess.paused, sess.reason, sess.last_cmd = True, "", now_ts
        self._save()
        day = "tomorrow " if start.date() > now.date() and now.hour >= 12 else ""
        if was_window:
            self.notify(f"⏸️ {now:%H:%M}: charging window over, paused. Next start {day}{start:%H:%M} "
                        "if it's still plugged in.")
        elif x.get("restarts"):
            self.notify(f"⏸️ Charging started again at {now:%H:%M}, so I paused it again (some cars restart "
                        f"by themselves). It starts at {start:%H:%M}. To charge now, tap Resume once more.")
        else:
            self.notify(f"⏸️ Paused: the car only charges {hours}. It starts {day}at {start:%H:%M}. "
                        "Need it now? Tap Resume in the Zaptec app twice.")

    def _window_error(self, exc: "zaptec.ZaptecError", what: str, now: datetime) -> None:
        x = self.sess.extra
        if exc.status in (401, 403):
            self.disabled = True
            self.notify("⚠️ Zaptec says this account can't pause or resume the charger, so the 01:00–05:00 "
                        "window can't work from the phone. Use Scheduled charging in the Zaptec app instead.")
            return
        x["fails"] = x.get("fails", 0) + 1
        if x["fails"] >= 3:
            x["override_until"], x["fails"] = next_window_start(now, self.s.window).timestamp(), 0
            self.notify(f"⚠️ Zaptec keeps refusing to {what} ({exc.status}). I'll stop trying until the next "
                        "window. Check the Zaptec app.")
