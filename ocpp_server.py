"""ZonTijd local OCPP server: lets most wallboxes talk straight to ZonTijd on your home network.

Most chargers (Alfen, Wallbox, Peblar, ABB, Schneider, Autel, EN+ and many more) speak OCPP, an open
standard. Normally the charger talks OCPP to a company's cloud ("back office"). Point it at this phone
(or a Raspberry Pi) instead, and ZonTijd sees the car plugging in, charging and finishing, and can
pause and resume charging. Nothing goes through a cloud: your data stays at home.

Supports OCPP 1.6J and 2.0.1, one charger. Pause = a charging profile with 0 A (the session stays open,
so no RFID card or app is needed to carry on), resume = removing that profile again.

Safety: every pause carries an end time (validTo) at the last safe moment to start charging
(READY_BY - EV_HOURS - EV_BUFFER_HOURS). So even if this phone dies, a charger that honours validTo
starts charging on its own in time.

Settings (environment variables or ~/.zontijd-env):
  CHARGER=ocpp        use this instead of Zaptec (setup_ocpp.sh sets it)
  OCPP_PORT           default 9000. Charger URL: ws://<phone IP>:9000/  (the charger adds its own ID)
  OCPP_PASSWORD       optional: ask the charger for this password (OCPP Basic Auth, security profile 1)
  OCPP_ID             optional: only accept the charger with this ID

Test on its own:  python ocpp_server.py --wait 600   (waits for the charger, prints what it says)
"""

from __future__ import annotations

import asyncio
import base64
import itertools
import json
import os
import sys
import threading
import time
from datetime import datetime, timedelta, timezone

import zaptec   # the Zaptec status codes and error are the common language for every charger

STATUS_FILE = os.path.expanduser("~/.zontijd-ocpp.json")
PROFILE_ID = 9301
STACK_LEVEL = 9
STALE_S = 15 * 60
DIS, WAIT, CHG, FIN = zaptec.DISCONNECTED, zaptec.WAITING, zaptec.CHARGING, zaptec.FINISHED

# OCPP 1.6 connector status -> (mode, paused by the charger/us)
STATUS_16 = {"Available": (DIS, False), "Unavailable": (DIS, False), "Faulted": (DIS, False),
             "Preparing": (WAIT, False), "Reserved": (WAIT, False), "Charging": (CHG, False),
             "SuspendedEVSE": (FIN, True), "SuspendedEV": (FIN, False), "Finishing": (FIN, False)}
# OCPP 2.0.1 transaction chargingState
STATE_201 = {"Charging": (CHG, False), "EVConnected": (WAIT, False), "SuspendedEVSE": (FIN, True),
             "SuspendedEV": (FIN, False)}


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


def latest_safe_start(now: datetime) -> datetime:
    """Same rule as smart_charge: the moment charging must start to be done by READY_BY."""
    ready = int(float(env("READY_BY", "7")))
    hours = float(env("EV_HOURS", "4")) + float(env("EV_BUFFER_HOURS", "1"))
    local = now.astimezone()
    d = local.replace(hour=ready, minute=0, second=0, microsecond=0)
    if d <= local:
        d += timedelta(days=1)
    start = d - timedelta(hours=hours)
    return max(start, local + timedelta(hours=1))


def meter(values: list, v201: bool) -> tuple[float | None, float | None]:
    """(power W, energy kWh) from a MeterValues/TransactionEvent meterValue list."""
    power = energy = None
    for mv in values or []:
        for sv in mv.get("sampledValue", []):
            meas = sv.get("measurand", "Energy.Active.Import.Register")
            if sv.get("phase"):            # per-phase values: the totals are enough
                continue
            unit = (sv.get("unitOfMeasure", {}) or {}).get("unit") if v201 else sv.get("unit")
            try:
                val = float(sv.get("value"))
            except (TypeError, ValueError):
                continue
            if meas == "Energy.Active.Import.Register":
                energy = val if unit == "kWh" else val / 1000
            elif meas == "Power.Active.Import":
                power = val * 1000 if unit == "kW" else val
    return power, energy


class ChargePoint:
    """The OCPP conversation with one charger, without the network part (so it can be tested)."""

    def __init__(self, cp_id: str, protocol: str, log=print):
        self.id, self.v201, self.log = cp_id, protocol == "ocpp2.0.1", log
        self.protocol = "2.0.1" if self.v201 else "1.6"
        self.status = ""            # last connector status / charging state, as the charger said it
        self.mode, self.suspended = DIS, False
        self.connector = 1
        self.tx: str | int | None = None
        self.power_w: float | None = None
        self.energy_kwh: float | None = None
        self.vendor = self.model = ""
        self.last_seen = time.time()
        self._tx_ids = itertools.count(int(time.time()) % 100000)
        self._msg_ids = itertools.count(1)
        self.pending: dict[str, asyncio.Future] = {}

    # ---- messages from the charger
    def handle(self, text: str) -> str | None:
        """One incoming OCPP-J frame. Returns the reply frame (or None for answers to our calls)."""
        self.last_seen = time.time()
        try:
            msg = json.loads(text)
            kind, mid = msg[0], str(msg[1])
        except (ValueError, IndexError, KeyError, TypeError):
            return None
        if kind in (3, 4):
            fut = self.pending.pop(mid, None)
            if fut and not fut.done():
                fut.set_result(msg)
            return None
        if kind != 2:
            return None
        action, payload = msg[2], msg[3] if len(msg) > 3 and isinstance(msg[3], dict) else {}
        try:
            reply = self.on_call(action, payload)
        except Exception as exc:   # never drop the connection over one odd message
            self.log(f"OCPP {action} from {self.id} not understood: {exc}")
            return json.dumps([4, mid, "InternalError", str(exc)[:200], {}])
        return json.dumps([3, mid, reply])

    def on_call(self, action: str, p: dict) -> dict:
        ok = {"status": "Accepted"}
        if action == "BootNotification":
            cs = p.get("chargingStation", p)
            self.vendor = cs.get("vendorName") or cs.get("chargePointVendor") or ""
            self.model = cs.get("model") or cs.get("chargePointModel") or ""
            self.log(f"OCPP charger {self.id} started: {self.vendor} {self.model} (OCPP {self.protocol})".strip())
            return {"status": "Accepted", "currentTime": now_iso(), "interval": 300}
        if action == "Heartbeat":
            return {"currentTime": now_iso()}
        if action == "StatusNotification":
            if self.v201:
                st = p.get("connectorStatus", "")
                self.connector = p.get("evseId") or self.connector
                if st in ("Available", "Unavailable", "Faulted"):
                    self._set(st, DIS, False)
                elif st == "Occupied" and self.mode == DIS:
                    self._set(st, WAIT, False)
            else:
                cid = int(p.get("connectorId") or 0)
                if cid:                 # connector 0 = the whole charger
                    self.connector = cid
                    st = p.get("status", "")
                    self._set(st, *STATUS_16.get(st, (self.mode, self.suspended)))
            return {}
        if action == "MeterValues":
            self._meter(p.get("meterValue"))
            return {}
        if action == "Authorize":
            return {"idTokenInfo": ok} if self.v201 else {"idTagInfo": ok}
        if action == "StartTransaction":
            self.tx = next(self._tx_ids)
            self.connector = int(p.get("connectorId") or self.connector)
            return {"transactionId": self.tx, "idTagInfo": ok}
        if action == "StopTransaction":
            self.tx, self.power_w = None, 0.0
            return {"idTagInfo": ok}
        if action == "TransactionEvent":
            info = p.get("transactionInfo", {})
            evse = p.get("evse") or {}
            self.connector = evse.get("id") or self.connector
            self._meter(p.get("meterValue"))
            if p.get("eventType") == "Ended":
                self.tx, self.power_w = None, 0.0
                self._set("Ended", WAIT if self.mode != DIS else DIS, False)
            else:
                self.tx = info.get("transactionId") or self.tx
                st = info.get("chargingState")
                if st == "Idle":
                    self._set(st, DIS if p.get("triggerReason") == "EVDeparted" else self.mode, False)
                elif st in STATE_201:
                    self._set(st, *STATE_201[st])
            return {"idTokenInfo": ok} if p.get("idToken") else {}
        if action == "DataTransfer":
            return {"status": "UnknownVendorId"}
        return {}     # FirmwareStatus, DiagnosticsStatus, NotifyReport, NotifyEvent, SecurityEvent, ...

    def _set(self, status: str, mode: int, suspended: bool) -> None:
        if status != self.status:
            self.log(f"{datetime.now():%H:%M} charger {self.id}: {status}")
        self.status, self.mode, self.suspended = status, mode, suspended

    def _meter(self, values) -> None:
        power, energy = meter(values, self.v201)
        if power is not None:
            self.power_w = power
        if energy is not None:
            self.energy_kwh = energy

    # ---- messages to the charger
    def call_frame(self, action: str, payload: dict) -> tuple[str, str]:
        mid = f"zt{next(self._msg_ids)}"
        return mid, json.dumps([2, mid, action, payload])

    def pause_request(self, valid_to: datetime) -> tuple[str, dict]:
        sched = {"chargingRateUnit": "A", "chargingSchedulePeriod": [{"startPeriod": 0, "limit": 0}]}
        until = valid_to.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        if self.v201:
            return "SetChargingProfile", {"evseId": 0, "chargingProfile": {
                "id": PROFILE_ID, "stackLevel": STACK_LEVEL, "chargingProfilePurpose": "TxDefaultProfile",
                "chargingProfileKind": "Relative", "validTo": until, "chargingSchedule": [{"id": 1, **sched}]}}
        return "SetChargingProfile", {"connectorId": 0, "csChargingProfiles": {
            "chargingProfileId": PROFILE_ID, "stackLevel": STACK_LEVEL, "chargingProfilePurpose": "TxDefaultProfile",
            "chargingProfileKind": "Relative", "validTo": until, "chargingSchedule": sched}}

    def resume_request(self) -> tuple[str, dict]:
        return "ClearChargingProfile", ({"chargingProfileId": PROFILE_ID} if self.v201 else {"id": PROFILE_ID})


class OcppCharger:
    """Runs the OCPP server in a background thread and looks like a Zaptec to smart_charge.py:
    state() -> {'mode', 'final_stop', 'scheduled'} and command(zaptec.CMD_PAUSE / CMD_RESUME)."""

    name = "charger"
    app = "OCPP"

    def __init__(self, port: int = 9000, password: str = "", only_id: str = "", log=print,
                 status_file: str | None = STATUS_FILE):
        self.port, self.password, self.only_id, self.log = port, password, only_id, log
        self.status_file = status_file
        self.cp: ChargePoint | None = None
        self.ws = None
        self.loop: asyncio.AbstractEventLoop | None = None
        self.ready = threading.Event()
        self.error: Exception | None = None
        mem = self._read_status()
        self.paused = bool(mem.get("paused"))
        self.valid_to = mem.get("valid_to", 0.0)

    @classmethod
    def from_env(cls, log=print) -> "OcppCharger":
        return cls(int(float(env("OCPP_PORT", "9000"))), env("OCPP_PASSWORD"), env("OCPP_ID"), log)

    # ---- memory, also read by check.py and the dashboard
    def _read_status(self) -> dict:
        if not self.status_file:
            return {}
        try:
            with open(self.status_file, encoding="utf-8") as fh:
                return json.load(fh)
        except (OSError, ValueError):
            return {}

    def save_status(self) -> None:
        if not self.status_file:
            return
        cp = self.cp
        data = {"paused": self.paused, "valid_to": self.valid_to, "port": self.port}
        if cp:
            data.update(id=cp.id, protocol=cp.protocol, vendor=cp.vendor, model=cp.model, status=cp.status,
                        power_w=cp.power_w, energy_kwh=cp.energy_kwh, last_seen=cp.last_seen,
                        connected=self.ws is not None)
        try:
            with open(self.status_file, "w", encoding="utf-8") as fh:
                json.dump(data, fh)
        except OSError:
            pass

    # ---- server
    def start(self) -> "OcppCharger":
        threading.Thread(target=self._run, daemon=True, name="ocpp").start()
        self.ready.wait(10)
        if self.error:
            raise self.error
        return self

    def _run(self) -> None:
        try:
            asyncio.run(self._serve())
        except Exception as exc:
            self.error = exc
            self.ready.set()

    async def _serve(self) -> None:
        try:
            from websockets.asyncio.server import serve
        except ImportError:
            raise RuntimeError("OCPP needs the websockets package: pip install websockets") from None
        self.loop = asyncio.get_running_loop()
        async with serve(self._handler, "0.0.0.0", self.port, subprotocols=["ocpp1.6", "ocpp2.0.1"],
                         process_request=self._check_request, ping_interval=None, max_size=2 ** 20):
            self.log(f"OCPP server listening on port {self.port}")
            self.ready.set()
            await asyncio.Future()

    def _check_request(self, connection, request):
        from http import HTTPStatus
        cp_id = request.path.rstrip("/").rsplit("/", 1)[-1]
        if self.only_id and cp_id != self.only_id:
            self.log(f"OCPP: ignored charger '{cp_id}' (OCPP_ID is {self.only_id})")
            return connection.respond(HTTPStatus.NOT_FOUND, "Unknown charger\n")
        if self.password:
            auth = request.headers.get("Authorization", "")
            try:
                _, _, pw = base64.b64decode(auth.split(" ", 1)[1]).decode().partition(":")
            except Exception:
                pw = None
            if pw != self.password:
                resp = connection.respond(HTTPStatus.UNAUTHORIZED, "Password needed\n")
                resp.headers["WWW-Authenticate"] = 'Basic realm="ZonTijd"'
                return resp
        return None

    async def _handler(self, ws) -> None:
        cp_id = ws.request.path.rstrip("/").rsplit("/", 1)[-1] or "charger"
        old = self.cp
        cp = ChargePoint(cp_id, ws.subprotocol or "ocpp1.6", self.log)
        if old and old.id == cp_id:          # reconnect: keep what we knew
            for k in ("status", "mode", "suspended", "connector", "tx", "power_w", "energy_kwh", "vendor", "model"):
                setattr(cp, k, getattr(old, k))
        self.cp, self.ws = cp, ws
        self.log(f"OCPP charger connected: {cp_id} (OCPP {cp.protocol})")
        asyncio.get_running_loop().create_task(self._after_connect(cp))
        try:
            async for text in ws:
                reply = cp.handle(text)
                if reply:
                    await ws.send(reply)
                self.save_status()
        except Exception as exc:
            self.log(f"OCPP charger {cp_id} connection lost: {exc}")
        finally:
            if self.ws is ws:
                self.ws = None
                self.save_status()
            self.log(f"OCPP charger {cp_id} disconnected")

    async def _call(self, action: str, payload: dict, timeout: float = 30) -> list:
        cp, ws = self.cp, self.ws
        if not cp or not ws:
            raise zaptec.ZaptecError(503, "the charger isn't connected to ZonTijd")
        mid, frame = cp.call_frame(action, payload)
        fut = asyncio.get_running_loop().create_future()
        cp.pending[mid] = fut
        await ws.send(frame)
        try:
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            cp.pending.pop(mid, None)
            raise zaptec.ZaptecError(504, f"no answer to {action}") from None

    async def _after_connect(self, cp: ChargePoint) -> None:
        await asyncio.sleep(3)
        try:
            if not cp.v201:
                for key, val in (("MeterValueSampleInterval", "60"),
                                 ("MeterValuesSampledData", "Energy.Active.Import.Register,Power.Active.Import")):
                    await self._call("ChangeConfiguration", {"key": key, "value": val})
            await self._call("TriggerMessage", {"requestedMessage": "StatusNotification"})
            # Our pause outlives a phone restart; put the charger back in line with what we remember.
            if self.paused and self.valid_to > time.time():
                await self._apply(True, datetime.fromtimestamp(self.valid_to, timezone.utc))
            else:
                await self._call(*cp.resume_request())
                self.paused = False
            self.save_status()
        except Exception as exc:
            self.log(f"OCPP setup of {cp.id}: {exc}")

    async def _apply(self, pause: bool, valid_to: datetime | None = None) -> None:
        cp = self.cp
        if not cp:
            raise zaptec.ZaptecError(503, "the charger isn't connected to ZonTijd")
        req = cp.pause_request(valid_to) if pause else cp.resume_request()
        ans = await self._call(*req)
        if ans[0] == 4:
            code = 403 if ans[2] in ("NotImplemented", "NotSupported") else 528
            raise zaptec.ZaptecError(code, f"{ans[2]}: {ans[3] if len(ans) > 3 else ''}")
        status = (ans[2] or {}).get("status", "Accepted")
        if status != "Accepted" and not (not pause and status == "Unknown"):   # Unknown = nothing to clear
            if pause and not cp.v201 and cp.connector:
                # Some 1.6 chargers want the profile on the connector instead of connector 0.
                action, payload = req
                payload = {**payload, "connectorId": cp.connector}
                ans = await self._call(action, payload)
                if ans[0] == 3 and (ans[2] or {}).get("status") == "Accepted":
                    return
            raise zaptec.ZaptecError(528, f"charger said {status}")

    # ---- what smart_charge.py and live_surplus.py use
    def state(self) -> dict | None:
        cp = self.cp
        if not cp or (self.ws is None and time.time() - cp.last_seen > STALE_S):
            return None
        mode, final_stop = cp.mode, cp.suspended
        # Some chargers keep saying "Charging" at 0 A: trust our own pause unless power is flowing.
        if self.paused and mode == CHG and (cp.power_w is None or cp.power_w < 300):
            mode, final_stop = FIN, True
        return {"mode": mode, "final_stop": final_stop, "scheduled": False}

    def command(self, cmd: int) -> None:
        if not self.loop:
            raise zaptec.ZaptecError(503, "OCPP server not running")
        pause = cmd == zaptec.CMD_PAUSE
        valid_to = latest_safe_start(datetime.now(timezone.utc)) if pause else None
        fut = asyncio.run_coroutine_threadsafe(self._apply(pause, valid_to), self.loop)
        fut.result(timeout=70)
        self.paused = pause
        self.valid_to = valid_to.timestamp() if valid_to else 0.0
        self.save_status()

    def localize(self, text: str) -> str:
        """smart_charge.py and zaptec.py talk about the Zaptec app; say what works for an OCPP charger."""
        if "can't pause or resume" in text:
            return ("⚠️ The charger doesn't accept pause commands over OCPP (its smart charging feature is off "
                    "or missing), so smart charging is off. Alerts still work.")
        for old, new in (("Tap Resume in the Zaptec app twice", "Run: sh ~/zontijd/ev.sh off"),
                         ("tap Resume once more", "run: sh ~/zontijd/ev.sh off"),
                         ("Tap Resume in the Zaptec app", "Run: sh ~/zontijd/ev.sh off"),
                         ("tap Resume in the Zaptec app", "run: sh ~/zontijd/ev.sh off"),
                         ("Pausing in the Zaptec app", "Pausing (sh ~/zontijd/ev.sh on)"),
                         ("in the Zaptec app", "on the charger"), ("Check the Zaptec app", "Check the charger"),
                         ("Zaptec didn't", "The charger didn't"), ("Zaptec keeps", "The charger keeps"),
                         ("Zaptec", "the charger")):
            text = text.replace(old, new)
        return text


def wait_for_charger(seconds: int) -> int:
    """Setup helper: start the server, wait until a charger connects and says what it is."""
    import socket
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("192.0.2.1", 9))
        ip = s.getsockname()[0]
        s.close()
    except OSError:
        ip = "<phone IP>"
    ch = OcppCharger.from_env(log=lambda t: print("   " + t, flush=True))
    try:
        ch.start()
    except Exception as exc:
        print(f"   Could not start the OCPP server: {exc}")
        return 1
    print(f"\n   In your charger's installer app or web page, set the OCPP / back office URL to:\n\n"
          f"      ws://{ip}:{ch.port}/\n\n   (OCPP 1.6 JSON, security profile 0, no TLS). Waiting for it ...", flush=True)
    end = time.time() + seconds
    while time.time() < end:
        st = ch.state()
        if st and ch.cp and ch.cp.status:
            names = {DIS: "no car", WAIT: "car plugged in", CHG: "charging", FIN: "car paused or finished"}
            print(f"\n   OK, {ch.cp.id} is connected ({ch.cp.vendor} {ch.cp.model}, OCPP {ch.cp.protocol}): "
                  f"{names.get(st['mode'], ch.cp.status)}.")
            ch.save_status()
            return 0
        time.sleep(2)
    print("\n   No charger yet. Check the URL, that the phone and charger are on the same network, "
          "and run this again.")
    return 1


if __name__ == "__main__":
    secs = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[1] == "--wait" else 600
    sys.exit(wait_for_charger(secs))
