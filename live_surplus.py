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
  EV_W               grid draw that means "the car is charging", default 6000 W
  EV_HOURS, EV_KWH   typical charge (as in the daily message), default 4 h / 30 kWh
  EV_MIN_SAVING      only alert if waiting saves at least this much, default 1.00 (EUR)
  FEEDBACK_AT        time for the evening "did you do laundry?" question, default 21:30 ("off" = never)
  P1_DOWN_MINUTES    alert if the meter can't be read for this long, default 30
  DASHBOARD_PORT     port for the trends page on home Wi-Fi, default 8765 ("off" = no page)

Every Monday after 09:00 it sends last week's summary (weekly.py) with a link to the page.
With Home Connect set up (setup_homeconnect.sh) it watches your Bosch/Siemens appliances
(homeconnect.py): best dishwasher start time when you press Remote Start, run log, alarms.
  DISH_HOURS, DISH_KWH  typical dishwasher run, default 3 h / 0.9 kWh (learned from the meter after 3 runs)
  DISH_WITHIN           look this many hours ahead for the best start, default 16
  APPLIANCE_DONE        "off" = no "finished" messages
With Enphase set up (setup_enphase.sh) it also logs your solar production every hour, for the
self-consumption numbers and battery estimate (selfuse.py).
Every day after 10:00 it checks the device vault (vault.py): warranty ends in 90/30 days, service due.
The vault page is http://<phone>:8765/vault (home Wi-Fi only, never uploaded).
Panel fault check (panels.py): compares your panels with each other and warns when one gives
clearly less than its normal share (Enphase, Hoymiles OpenDTU/AhoyDTU, APsystems, Home
Assistant or your own URL). PANEL_CHECK=off stops it.
Free-power alerts (freepower.py): on a dynamic contract, a heads-up just before power is free
or sending solar back costs money. FREE_ALERTS=off stops them.
Once after an update, on 10 Jan and every quarter it sends the switch check (overstap.py):
which supplier and contract is cheapest for your own usage. SWITCH_CHECK=off stops it.

It also posts a heartbeat every 30 minutes to the hidden "<topic>-sys" ntfy topic, so the
hourly health check on GitHub can tell you when this phone goes quiet.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.parse
import urllib.request
from collections import deque
from datetime import datetime, timedelta

UA = {"User-Agent": "zontijd-live/1.0"}


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


def read_meter(host: str) -> dict:
    """HomeWizard local API by default; P1_TYPE=esphome or dsmr for an open P1 reader (see p1.py)."""
    import p1
    return p1.read(host)


def read_power_w(host: str) -> float:
    """Net power in watts: positive = importing from the grid, negative = exporting."""
    return float(read_meter(host)["active_power_w"])


STATE_FILE = os.path.expanduser("~/.zontijd-state.json")


def load_state() -> dict:
    try:
        with open(STATE_FILE, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return {}


def save_state(state: dict) -> None:
    with open(STATE_FILE, "w", encoding="utf-8") as fh:
        json.dump(state, fh)


def send_ntfy(topic: str, title: str, text: str, server: str, click: str | None = None) -> None:
    headers = {**UA, "Title": title, "Tags": "sunny"}
    if click:   # tapping the notification opens this page
        headers["Click"] = click
        text += f"\n📈 Trends: {click} (home Wi-Fi)"
    req = urllib.request.Request(
        f"{server.rstrip('/')}/{urllib.parse.quote(topic)}",
        data=text.encode("utf-8"),
        headers=headers,
        method="POST",
    )
    urllib.request.urlopen(req, timeout=30).read()


def send_slow(topic: str, title: str, text: str, server: str, click: str | None = None,
              email_text: str | None = None) -> None:
    """Reports and reminders (not urgent): ntfy, email or both, as the household chose (mail.py).
    Instant alerts (spare sun now, car, appliances) always use send_ntfy: an email comes too late."""
    import mail
    mail.deliver(title, text, lambda: send_ntfy(topic, title, text, server, click), lambda k, d="": env(k, d),
                 email_text=email_text)


def vault_message(text: str, due: list[str], vault_url: str | None, day, lang: str = "nl") -> tuple[str, str | None, str | None]:
    """(ntfy text, click URL, email text) for the daily device reminder. When a service or filter change is
    due, a tap opens the ready-made booking email (booking.py) and the email alert carries it inside."""
    if not due:
        return text, vault_url, None
    import booking
    import vault
    base = vault_url[: -len("/vault")] if vault_url and vault_url.endswith("/vault") else ""
    click = f"{vault_url}/book" + (f"/{due[0]}" if len(due) == 1 else "") if vault_url else None
    extra = booking.email_text(vault.load(), due, day, lang, base)
    return text + "\nTap for a ready-made email to book it.", click, (text + extra) if extra else None


class SurplusWatcher:
    """Decides when to alert, from a stream of meter readings. Kept separate for testing."""

    def __init__(self, small_w: float, big_w: float, window: int, cooldown_s: float):
        self.small_w = small_w
        self.big_w = big_w
        self.readings: deque[float] = deque(maxlen=window)
        self.cooldown_s = cooldown_s
        self.last_alert: float | None = None
        self.last_level = 0
        self.last_export = 0.0

    def add(self, power_w: float, now: float) -> str | None:
        self.readings.append(power_w)
        if len(self.readings) < self.readings.maxlen:
            return None
        export = -sum(self.readings) / len(self.readings)   # average export in W
        self.last_export = export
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


class ChargeWatcher:
    """Spots a long, heavy grid draw (the car charging) and says once per session."""

    def __init__(self, ev_w: float, window: int, end_after: int):
        self.ev_w = ev_w
        self.readings: deque[float] = deque(maxlen=window)
        self.end_after = end_after     # readings below threshold before a session counts as ended
        self.low_count = 0
        self.alerted = False

    def add(self, power_w: float) -> bool:
        """True exactly once when a new charging session is detected."""
        self.readings.append(power_w)
        if power_w < self.ev_w:
            self.low_count += 1
            if self.low_count >= self.end_after:
                self.alerted = False
        else:
            self.low_count = 0
        if self.alerted or len(self.readings) < self.readings.maxlen:
            return False
        if sum(self.readings) / len(self.readings) >= self.ev_w:
            self.alerted = True
            return True
        return False


def charging_advice(prices: dict, now: datetime, hours: int, kwh: float, tariff, min_saving: float) -> str | None:
    """Compare charging now with the cheapest block of `hours` in the prices we know about."""
    import zontijd as z
    now_hour = now.astimezone(z.TZ).replace(minute=0, second=0, microsecond=0)
    if now_hour not in prices:
        return None
    future = sorted(h for h in prices if h >= now_hour)
    blocks = []
    for i in range(len(future) - hours + 1):
        win = future[i:i + hours]
        if win[-1] - win[0] == timedelta(hours=hours - 1):
            blocks.append((sum(tariff.import_price(prices[h], h) for h in win) / hours, win[0]))
    if not blocks:
        return None
    now_win = [h for h in future[:hours]]
    now_avg = sum(tariff.import_price(prices[h], h) for h in now_win) / len(now_win)
    best_avg, best_start = min(blocks)
    saving = (now_avg - best_avg) * kwh
    if saving < min_saving or best_start == now_hour:
        return None
    day = "tomorrow " if best_start.date() > now_hour.date() else ""
    end = best_start + timedelta(hours=hours)
    return (f"🚗 The car seems to be charging now at about €{now_avg:.2f}/kWh. "
            f"Cheapest {hours} hours: {day}{best_start:%H:%M}–{end:%H:%M} at about €{best_avg:.2f}/kWh. "
            f"Pausing in the Zaptec app and charging then saves about €{saving:.2f}.")


def surplus_value_note(get_prices, now: datetime) -> str:
    """After net metering: what using the surplus now is worth, and a warning at negative prices."""
    import zontijd as z
    tariff = z.tariff_from_env(now.date())
    if tariff.net_metering:
        return ""
    try:
        market = get_prices(now).get(now.astimezone(z.TZ).replace(minute=0, second=0, microsecond=0))
    except Exception:
        market = None
    if market is None:
        return ""
    if tariff.dynamic and market < 0:
        return " Prices are negative right now, so sending power back costs you money: use it!"
    return f" Each kWh you use now instead of sending it back saves about €{tariff.self_use_value(market):.2f}."


def car_note(now: datetime, export_w: float, big_w: float) -> str:
    """Why a sunny surplus doesn't say "charge the car" (said once a day by the caller).

    Until 31 Dec 2026 exported solar is netted at the full price (saldering), so it is worth
    the same as using it, and a car draws far more than the panels give: the rest would come
    from the grid at the day rate instead of the cheaper night rate. Below BIG_W (winter sun
    rarely reaches it) the car would mostly run on grid power in any year.
    """
    import zontijd as z
    if z.tariff_from_env(now.date()).net_metering:
        return ("\n🚗 Car: keep it on the night charge. Until 31 Dec, solar you send back counts "
                "at the full price, so charging on it now saves nothing and the rest would come "
                "from the grid at the day rate.")
    if export_w < big_w:
        return (f"\n🚗 Car: not yet. The car needs far more than {export_w / 1000:.1f} kW, so most of "
                f"it would come from the grid. I'll say \"charge the car\" from {big_w / 1000:.1f} kW.")
    return ""


def load_prices(now: datetime) -> dict:
    """Today's and (after ~13:00) tomorrow's hourly market prices."""
    import zontijd as z
    start = now.astimezone(z.TZ).replace(hour=0, minute=0, second=0, microsecond=0)
    return z.fetch_market_prices(start, start + timedelta(days=2) - timedelta(seconds=1))


def load_env_file(path: str = os.path.expanduser("~/.zontijd-env")) -> None:
    """Optional NAME=value lines (e.g. LAT, LON, KWP, AZIMUTH) for the phone's back-up plan."""
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                k, _, v = line.strip().partition("=")
                if k and v and not k.startswith("#") and not os.environ.get(k):
                    os.environ[k] = v.strip()
    except OSError:
        pass


def main() -> int:
    load_env_file()
    host, topic = env("P1_HOST"), env("NTFY_TOPIC")
    if not host or not topic:
        print("Set P1_HOST and NTFY_TOPIC first (see the top of this file).", file=sys.stderr)
        return 1
    server = env("NTFY_SERVER", "https://ntfy.sh")
    # Plus Live installs (PLUS_LINK set by start.sh): only run while the subscription is active.
    import licence
    lic = licence.check()
    if lic["say"]:
        send_slow(topic, "ZonTijd Plus Live", lic["say"], server)
    if not lic["on"]:
        print("Plus Live is not active; checking again in 6 hours (python licence.py shows why).", flush=True)
        time.sleep(6 * 3600)
        return 0
    poll = float(env("POLL_SECONDS", "30"))
    window = max(1, int(float(env("AVERAGE_MINUTES", "5")) * 60 / poll))
    watcher = SurplusWatcher(float(env("SMALL_W", "1000")), float(env("BIG_W", "3000")),
                             window, float(env("COOLDOWN_MINUTES", "90")) * 60)

    import zontijd as z
    charger = ChargeWatcher(float(env("EV_W", "6000")), window, end_after=max(1, int(900 / poll)))
    ev_hours, ev_kwh = int(float(env("EV_HOURS", "4"))), float(env("EV_KWH", "30"))
    min_saving = float(env("EV_MIN_SAVING", "1.00"))
    prices: dict = {}
    prices_loaded_at = 0.0

    import chargers
    import smart_charge
    import zaptec
    try:
        zclient = chargers.connect(log=lambda t: print(t, flush=True))   # Zaptec, OCPP charger or None
    except Exception as exc:
        print(f"Charger not started: {exc}", file=sys.stderr, flush=True)
        zclient = None
    zwatch = zaptec.ZaptecWatcher(ev_hours, ev_kwh, min_saving, int(float(env("PLUG_REMINDER_HOUR", "21"))))
    zpoll = zclient.poll_s if zclient else 120.0
    zlast = 0.0
    p1_10min: deque[float] = deque(maxlen=max(1, int(600 / poll)))
    smart = None
    if zclient:
        print(f"{zclient.name} connected: using charger status for car alerts", flush=True)

        def zsend(cmd: int) -> None:
            zclient.command(cmd)

        def znotify(text: str) -> None:
            text = zclient.localize(text)
            print(f"{datetime.now():%H:%M} {text}", flush=True)
            send_ntfy(topic, "ZonTijd: car", text, server)

        smart = smart_charge.SmartCharger(smart_charge.Settings.from_env(), zsend, znotify, time.time)
        print(f"Smart charging mode: {smart_charge.read_mode()}", flush=True)

    import enphase
    import selfuse
    esettings = enphase.load_settings()
    envoy = enphase.Envoy(esettings) if esettings and esettings["host"] else None
    if envoy:
        print(f"Enphase connected at {esettings['host']}: logging solar production", flush=True)

    def fresh_prices(now):
        nonlocal prices, prices_loaded_at
        if time.monotonic() - prices_loaded_at > 3600 or not prices:
            prices = load_prices(now)
            prices_loaded_at = time.monotonic()
        return prices

    import queue
    import threading
    import homeconnect
    hc_queue: queue.Queue = queue.Queue()
    tracker = None
    solar_w, solar_at = None, -1e9
    hc_tokens = homeconnect.load_tokens()
    if hc_tokens:
        def dish_advice(app, now):
            kwh = homeconnect.typical_kwh(homeconnect.read_runs(), "Dishwasher", float(env("DISH_KWH", "0.9")))
            import feedback as fb
            tariff = z.tariff_from_env(now.date())   # priced per hour: the run may cross New Year's Eve
            return homeconnect.advice_text(app.name, now, {h: tariff.import_price(p, h) for h, p in fresh_prices(now).items()},
                                           lambda all_in: all_in,
                                           int(float(env("DISH_HOURS", "3"))), kwh,
                                           int(float(env("DISH_WITHIN", "16"))),
                                           homeconnect.plan_starts(fb.load(), now))

        def price_at(now):
            try:
                market = fresh_prices(now).get(now.replace(minute=0, second=0, microsecond=0))
            except Exception:
                return None
            return None if market is None else z.tariff_from_env(now.date()).import_price(market)

        tracker = homeconnect.Tracker(dish_advice, price_at, done_messages=env("APPLIANCE_DONE", "on") != "off")
        threading.Thread(target=homeconnect.stream, daemon=True,
                         args=(homeconnect.HomeConnect(hc_tokens), hc_queue.put,
                               lambda m: print(m, file=sys.stderr, flush=True))).start()
        print("Home Connect connected: watching your appliances", flush=True)

    def appliances(net_w: float) -> None:
        """Handle queued Home Connect events, then feed the power reading to the run tracker."""
        nonlocal solar_w, solar_at
        now = datetime.now(z.TZ)
        while True:
            try:
                kind, ha, payload = hc_queue.get_nowait()
            except queue.Empty:
                break
            msgs = tracker.load(payload, now) if kind == "snapshot" else tracker.event(kind, ha, payload, now)
            for m in msgs:
                print(f"{now:%H:%M} {m}", flush=True)
                send_ntfy(topic, "ZonTijd: appliances", m, server)
        if envoy and time.monotonic() - solar_at > 120:
            solar_at = time.monotonic()
            try:
                solar_w = envoy.production()[0]
            except Exception:
                pass
        tracker.power(net_w + (solar_w or 0.0), now)

    import heating

    def heat_notify(text: str) -> None:
        print(f"{datetime.now():%H:%M} {text}", flush=True)
        send_ntfy(topic, "ZonTijd: heating", text, server)

    try:
        heat = heating.start(heat_notify, lambda m: print(f"{datetime.now():%H:%M} {m}", file=sys.stderr, flush=True),
                             z.TZ, float(env("HEAT_POLL_SECONDS", "300")))
        if heat:
            print(f"Heating connected: watching the {heat}", flush=True)
    except Exception as exc:
        print(f"Heating not started: {exc}", file=sys.stderr, flush=True)

    import battery
    import loonhet
    import overstap
    import plus
    import feedback
    import monthly
    import vault
    import weekly
    dash_url = vault_url = None
    dash_port = env("DASHBOARD_PORT", "8765")
    if dash_port != "off":
        try:
            import dashboard
            dashboard.serve(int(dash_port))
            dash_url = f"http://{dashboard.lan_ip()}:{dash_port}"
            vault_url = dash_url + "/vault"
            print(f"Dashboard on {dash_url} (home Wi-Fi only)", flush=True)
        except Exception as exc:
            print(f"Dashboard not started: {exc}", file=sys.stderr, flush=True)
    try:
        import cloud
        online = cloud.start_uploader(log=lambda m: print(m, file=sys.stderr, flush=True))
        if online:
            dash_url = online
            print(f"Dashboard online at {online} (password protected)", flush=True)
    except Exception as exc:
        print(f"Online dashboard not started: {exc}", file=sys.stderr, flush=True)
    try:
        import live
        locked = live.start_uploader(log=lambda m: print(m, file=sys.stderr, flush=True))
        if locked:
            dash_url = locked
            print(f"Dashboard on GitHub Pages at {locked} (password locked)", flush=True)
    except Exception as exc:
        print(f"Locked online page not started: {exc}", file=sys.stderr, flush=True)
    state = load_state()
    import freepower
    import panels
    free_alert = freepower.LiveAlert()
    free_at = -1e9
    panel_watch = None
    if env("PANEL_CHECK", "on") != "off":
        try:
            how = panels.source()
            if how:
                panel_watch = panels.Watcher(lambda: panels.read_panels(how))
                print(f"Panel check on ({how}): comparing your panels with each other", flush=True)
        except Exception as exc:
            print(f"Panel check not started: {exc}", file=sys.stderr, flush=True)
    plus_busy = threading.Event()
    last_logged_hour = None
    sys_topic = z.sys_topic()
    ask_at = env("FEEDBACK_AT", "21:30")
    p1_down_s = float(env("P1_DOWN_MINUTES", "30")) * 60
    last_ok = time.monotonic()
    p1_alerted = False
    last_hb = last_sys_poll = -1e9
    plan_backup_hour = int(float(env("PLAN_BACKUP_HOUR", "18")))   # local; GitHub tries until 15:20 UTC

    def housekeeping():
        """Heartbeat, plan/answer sync and the evening question. Never lets an error stop the watcher."""
        nonlocal last_hb, last_sys_poll
        now_m = time.monotonic()
        if os.environ.get("PLUS_LINK"):
            lic = licence.check()                 # cached; asks the Plus service once a day
            if lic["say"]:
                send_slow(topic, "ZonTijd Plus Live", lic["say"], server)
            if not lic["on"]:
                raise SystemExit(0)               # the start loop runs us again; we then wait 6 hours
        if now_m - last_hb >= 1800:
            last_hb = now_m
            z.post_sys("hb ok" if now_m - last_ok < p1_down_s else "hb p1-error")
        if now_m - last_sys_poll >= 600:
            last_sys_poll = now_m
            store = feedback.load()
            local = datetime.now(z.TZ)
            sys_msgs = z.poll_ntfy(sys_topic, server, "12h")
            changed = feedback.ingest(store, sys_msgs, local.date())
            tomorrow = local.date() + timedelta(days=1)
            if (local.hour >= plan_backup_hour and state.get("plan_backup") != local.date().isoformat()
                    and not z.plan_sent_in(sys_msgs, tomorrow)):
                state["plan_backup"] = local.date().isoformat()   # one try a day
                save_state(state)
                print(f"{local:%H:%M} GitHub didn't send tomorrow's plan; sending it from the phone", flush=True)
                threading.Thread(target=z.main, args=(["--once"],), daemon=True).start()
            if ask_at != "off" and feedback.question_due(store, local, ask_at):
                feedback.send_question(store, local, topic, sys_topic, server)
                print(f"{local:%H:%M} asked about today's laundry", flush=True)
                changed = True
            if changed:
                feedback.save(store)

    print(f"Watching P1 meter at {host} every {poll:.0f}s", flush=True)
    while True:
        try:
            try:
                housekeeping()
            except Exception as exc:
                print(f"{datetime.now():%H:%M} housekeeping failed: {exc}", file=sys.stderr, flush=True)
            try:
                meter = read_meter(host)
            except Exception:
                if not p1_alerted and time.monotonic() - last_ok >= p1_down_s:
                    send_slow(topic, "ZonTijd: meter offline",
                              f"🔌 I can't reach the P1 meter at {host} for {p1_down_s / 60:.0f} minutes. "
                              "Is the phone on home Wi-Fi, and is Local API still on in the HomeWizard app?",
                              server)
                    p1_alerted = True
                raise
            last_ok = time.monotonic()
            if p1_alerted:
                p1_alerted = False
                send_slow(topic, "ZonTijd: meter back", "✅ The P1 meter is readable again.", server)
            power = float(meter["active_power_w"])
            p1_10min.append(power)
            local = datetime.now(z.TZ)
            if local.hour != last_logged_hour and "total_power_import_kwh" in meter:
                last_logged_hour = local.hour
                monthly.log_meter(local, float(meter["total_power_import_kwh"]),
                                  float(meter.get("total_power_export_kwh", 0)))
                if meter.get("total_gas_m3") is not None:
                    heating.log_gas(local, float(meter["total_gas_m3"]))
                if envoy:
                    try:
                        selfuse.log_solar(local, envoy.production()[1])
                    except Exception as exc:
                        print(f"{local:%H:%M} Enphase read failed: {exc}", file=sys.stderr, flush=True)
            nm = selfuse.headsup_due(local.date(), state)
            if nm:
                state["nm_" + nm] = True      # set first: one failed try shouldn't repeat every 30 s
                save_state(state)
                if nm == "headsup":
                    text = selfuse.headsup_message(monthly.hourly_usage(monthly.read_log()),
                                                   selfuse.load_solar()[0], local.date())
                else:
                    text = selfuse.ended_message()
                send_slow(topic, "ZonTijd: end of net metering", text, server, click=dash_url)
                print(f"{local:%H:%M} net-metering message sent ({nm})", flush=True)
            prev_month = (local.replace(day=1) - timedelta(days=1))
            month_key = f"{prev_month:%Y-%m}"
            if local.day == 1 and local.hour >= 9 and state.get("report_sent") != month_key:
                report = monthly.make_report(prev_month.year, prev_month.month)
                try:
                    rc = plus.receipt(prev_month.year, prev_month.month)
                    if rc:
                        report += "\n" + rc
                except Exception as exc:
                    print(f"{local:%H:%M} receipt failed: {exc}", file=sys.stderr, flush=True)
                send_slow(topic, f"ZonTijd {prev_month:%B}", report, server)
                state["report_sent"] = month_key
                save_state(state)
                print(f"{local:%H:%M} monthly report sent for {month_key}", flush=True)
            bkey = battery.check_due(local.date(), local.hour, state)
            if bkey:
                state["battery_sent"] = bkey       # set first: one failed try shouldn't repeat every 30 s
                save_state(state)
                y, m = (int(x) for x in bkey.split("-"))
                send_slow(topic, "ZonTijd battery check", battery.make_check(y, m), server, click=dash_url)
                print(f"{local:%H:%M} battery check sent for {bkey}", flush=True)
            lkey = loonhet.check_due(local.date(), local.hour, state)
            if lkey and state.get("loonhet_try") != f"{local:%Y-%m-%d %H}":
                state["loonhet_try"] = f"{local:%Y-%m-%d %H}"   # at most one try an hour
                if loonhet.gather():                     # needs a week of gas readings or YEAR_GAS_M3
                    state["loonhet_sent"] = lkey
                    save_state(state)
                    send_slow(topic, "ZonTijd: is it worth it?", loonhet.build_report(loonhet.check()), server,
                              click=dash_url)
                    print(f"{local:%H:%M} upgrade check sent for {lkey}", flush=True)
            skey = overstap.check_due(local.date(), local.hour, state)
            if skey:
                state["switch_sent"] = skey        # set first: one failed try shouldn't repeat every 30 s
                save_state(state)
                send_slow(topic, "ZonTijd switch check", overstap.make_check(local.date()), server, click=dash_url)
                print(f"{local:%H:%M} switch check sent for {skey}", flush=True)
            if plus.due(local, state) and not plus_busy.is_set():
                state["plus_day"] = local.date().isoformat()   # set first: one try a day
                save_state(state)
                plus_busy.set()

                def plus_job(st=state):
                    try:
                        sent = plus.run(st, lambda title, text: send_slow(topic, title, text, server, click=dash_url))
                        save_state(st)
                        print(f"{datetime.now():%H:%M} Plus check done, {sent} alert(s)", flush=True)
                    except Exception as exc:
                        print(f"{datetime.now():%H:%M} Plus check failed: {exc}", file=sys.stderr, flush=True)
                    finally:
                        plus_busy.clear()
                threading.Thread(target=plus_job, daemon=True).start()
            if plus.update_due(local, state):
                state["update_day"] = local.date().isoformat()
                save_state(state)
                if plus.git_update():
                    print(f"{local:%H:%M} new ZonTijd code pulled; restarting to use it", flush=True)
                    return 0                       # the boot script starts it again within a minute
            if vault.daily_due(local, state):
                try:
                    def vault_notify(text, due):
                        msg, click, mail_text = vault_message(text, due, vault_url, local.date(),
                                                              "en" if env("LANGUAGE").lower().startswith("en") else "nl")
                        send_slow(topic, "ZonTijd: your devices", msg, server, click=click, email_text=mail_text)
                    n = vault.run_daily(local, state, vault_notify)
                    if n:
                        print(f"{local:%H:%M} {n} device reminder(s) sent", flush=True)
                except Exception as exc:
                    print(f"{local:%H:%M} device vault check failed: {exc}", file=sys.stderr, flush=True)
                save_state(state)
            week_key = f"{weekly.week_start(local.date()):%Y-%m-%d}"
            if local.weekday() == 0 and local.hour >= 9 and state.get("weekly_sent") != week_key:
                state["weekly_sent"] = week_key      # set first: one failed try shouldn't repeat every 30 s
                save_state(state)
                report = weekly.make_weekly(weekly.week_start(local.date()) - timedelta(days=7))
                send_slow(topic, "ZonTijd week", report, server, click=dash_url)
                print(f"{local:%H:%M} weekly summary sent", flush=True)
            if panel_watch:
                try:
                    for m in panel_watch.tick(local, time.monotonic()):
                        print(f"{local:%H:%M} {m}", flush=True)
                        send_slow(topic, "ZonTijd: solar panels", m, server,
                                  click=vault_url.replace("/vault", "/claim") if vault_url else dash_url)
                except Exception as exc:
                    print(f"{local:%H:%M} panel check failed: {exc}", file=sys.stderr, flush=True)
            if time.monotonic() - free_at >= 300:
                free_at = time.monotonic()
                try:
                    fmsg = free_alert.check(local, fresh_prices(local), z.tariff_from_env(local.date()), state)
                    if fmsg:
                        save_state(state)
                        print(f"{local:%H:%M} {fmsg}", flush=True)
                        send_ntfy(topic, "ZonTijd: free power", fmsg, server)
                except Exception as exc:
                    print(f"{local:%H:%M} free-power check failed: {exc}", file=sys.stderr, flush=True)
            if tracker:
                try:
                    appliances(power)
                except Exception as exc:
                    print(f"{local:%H:%M} appliances failed: {exc}", file=sys.stderr, flush=True)
            msg = watcher.add(power, time.monotonic())
            if msg:
                msg += surplus_value_note(fresh_prices, datetime.now(z.TZ))
                today = f"{local:%Y-%m-%d}"
                if state.get("car_note_day") != today:
                    note = car_note(datetime.now(z.TZ), watcher.last_export, watcher.big_w)
                    if note:
                        msg += note
                        state["car_note_day"] = today
                        save_state(state)
                print(f"{datetime.now():%H:%M} {msg}", flush=True)
                send_ntfy(topic, "ZonTijd: free solar now", msg, server)
            if zclient and time.monotonic() - zlast >= zpoll:
                zlast = time.monotonic()
                now = datetime.now(z.TZ)
                st = zclient.state()
                tariff = z.tariff_from_env(now.date())
                try:
                    zprices = fresh_prices(now)
                except Exception as exc:
                    print(f"{now:%H:%M} prices failed: {exc}", file=sys.stderr, flush=True)
                    zprices = None
                zwatch.advise_pause = smart_charge.read_mode() == "off"
                if st:
                    zmsg = zwatch.update(st["mode"], now, zprices or {}, tariff, z.TZ)
                    if zmsg:
                        zmsg = zclient.localize(zmsg)
                        print(f"{now:%H:%M} {zmsg}", flush=True)
                        send_ntfy(topic, "ZonTijd: car", zmsg, server)
                avg = sum(p1_10min) / len(p1_10min) if len(p1_10min) == p1_10min.maxlen else None
                smart.update(smart_charge.read_mode(), st, now, zprices, tariff,
                             -avg if avg is not None and avg < 0 else (0.0 if avg is not None else None),
                             avg if avg is not None and avg > 0 else (0.0 if avg is not None else None))
            if not zclient and charger.add(power):
                now = datetime.now(z.TZ)
                fresh_prices(now)
                advice = charging_advice(prices, now, ev_hours, ev_kwh, z.tariff_from_env(now.date()), min_saving)
                print(f"{now:%H:%M} car charging detected; advice: {advice or 'now is fine'}", flush=True)
                if advice:
                    send_ntfy(topic, "ZonTijd: car charging", advice, server)
        except Exception as exc:  # keep running through Wi-Fi hiccups
            print(f"{datetime.now():%H:%M} reading failed: {exc}", file=sys.stderr, flush=True)
        time.sleep(poll)


if __name__ == "__main__":
    sys.exit(main())
