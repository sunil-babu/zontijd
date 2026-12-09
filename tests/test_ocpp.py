"""Local OCPP server: the conversation with a charger (1.6J and 2.0.1) and pause/resume over a real socket."""

import asyncio
import json
import os
import socket
import sys
import threading
import time
import unittest
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import chargers  # noqa: E402
import ocpp_server as oc  # noqa: E402
import zaptec  # noqa: E402


def call(cp, action, payload, mid="1"):
    return json.loads(cp.handle(json.dumps([2, mid, action, payload])))


class ChargePoint16(unittest.TestCase):
    def setUp(self):
        self.cp = oc.ChargePoint("ALF123", "ocpp1.6", log=lambda t: None)

    def test_boot_and_status(self):
        r = call(self.cp, "BootNotification", {"chargePointVendor": "Alfen BV", "chargePointModel": "Eve Single"})
        self.assertEqual(r[2]["status"], "Accepted")
        self.assertEqual((self.cp.vendor, self.cp.model), ("Alfen BV", "Eve Single"))
        for status, mode in (("Available", zaptec.DISCONNECTED), ("Preparing", zaptec.WAITING),
                             ("Charging", zaptec.CHARGING), ("SuspendedEV", zaptec.FINISHED)):
            call(self.cp, "StatusNotification", {"connectorId": 1, "status": status, "errorCode": "NoError"})
            self.assertEqual(self.cp.mode, mode, status)
        call(self.cp, "StatusNotification", {"connectorId": 1, "status": "SuspendedEVSE", "errorCode": "NoError"})
        self.assertTrue(self.cp.suspended)
        # connector 0 is the whole charger, not the plug
        call(self.cp, "StatusNotification", {"connectorId": 0, "status": "Available", "errorCode": "NoError"})
        self.assertEqual(self.cp.mode, zaptec.FINISHED)

    def test_transaction_and_meter(self):
        r = call(self.cp, "Authorize", {"idTag": "ABC"})
        self.assertEqual(r[2], {"idTagInfo": {"status": "Accepted"}})
        r = call(self.cp, "StartTransaction", {"connectorId": 1, "idTag": "ABC", "meterStart": 0,
                                               "timestamp": "2026-12-09T20:00:00Z"})
        self.assertIsInstance(r[2]["transactionId"], int)
        call(self.cp, "MeterValues", {"connectorId": 1, "meterValue": [{"timestamp": "x", "sampledValue": [
            {"value": "12345", "measurand": "Energy.Active.Import.Register", "unit": "Wh"},
            {"value": "7.2", "measurand": "Power.Active.Import", "unit": "kW"},
            {"value": "2400", "measurand": "Power.Active.Import", "unit": "W", "phase": "L1"}]}]})
        self.assertAlmostEqual(self.cp.energy_kwh, 12.345)
        self.assertAlmostEqual(self.cp.power_w, 7200)
        call(self.cp, "StopTransaction", {"transactionId": r[2]["transactionId"], "meterStop": 1, "timestamp": "x"})
        self.assertIsNone(self.cp.tx)

    def test_unknown_and_garbage(self):
        self.assertEqual(call(self.cp, "FirmwareStatusNotification", {"status": "Idle"})[2], {})
        self.assertEqual(call(self.cp, "DataTransfer", {"vendorId": "x"})[2], {"status": "UnknownVendorId"})
        self.assertIsNone(self.cp.handle("not json"))

    def test_pause_request_has_safe_end(self):
        action, p = self.cp.pause_request(datetime(2026, 12, 10, 2, 0, tzinfo=timezone.utc))
        self.assertEqual(action, "SetChargingProfile")
        prof = p["csChargingProfiles"]
        self.assertEqual(prof["chargingSchedule"]["chargingSchedulePeriod"][0]["limit"], 0)
        self.assertEqual(prof["validTo"], "2026-12-10T02:00:00Z")
        self.assertEqual(self.cp.resume_request(), ("ClearChargingProfile", {"id": oc.PROFILE_ID}))


class ChargePoint201(unittest.TestCase):
    def test_transaction_event_states(self):
        cp = oc.ChargePoint("PEB1", "ocpp2.0.1", log=lambda t: None)
        r = call(cp, "BootNotification", {"reason": "PowerUp", "chargingStation": {"vendorName": "Peblar",
                                                                                   "model": "Home"}})
        self.assertEqual(r[2]["status"], "Accepted")
        call(cp, "StatusNotification", {"timestamp": "x", "connectorStatus": "Occupied", "evseId": 1,
                                        "connectorId": 1})
        self.assertEqual(cp.mode, zaptec.WAITING)
        for st, mode in (("Charging", zaptec.CHARGING), ("SuspendedEVSE", zaptec.FINISHED)):
            call(cp, "TransactionEvent", {"eventType": "Updated", "seqNo": 1, "timestamp": "x",
                                          "triggerReason": "ChargingStateChanged", "evse": {"id": 1},
                                          "transactionInfo": {"transactionId": "t1", "chargingState": st},
                                          "meterValue": [{"timestamp": "x", "sampledValue": [
                                              {"value": 3.5, "measurand": "Power.Active.Import",
                                               "unitOfMeasure": {"unit": "kW"}}]}]})
            self.assertEqual(cp.mode, mode)
        self.assertEqual(cp.power_w, 3500)
        call(cp, "TransactionEvent", {"eventType": "Ended", "seqNo": 2, "timestamp": "x", "triggerReason": "EVDeparted",
                                      "transactionInfo": {"transactionId": "t1"}})
        call(cp, "StatusNotification", {"timestamp": "x", "connectorStatus": "Available", "evseId": 1,
                                        "connectorId": 1})
        self.assertEqual(cp.mode, zaptec.DISCONNECTED)
        action, p = cp.pause_request(datetime(2026, 12, 10, 2, tzinfo=timezone.utc))
        self.assertEqual(p["chargingProfile"]["chargingSchedule"][0]["chargingSchedulePeriod"][0]["limit"], 0)
        self.assertEqual(cp.resume_request(), ("ClearChargingProfile", {"chargingProfileId": oc.PROFILE_ID}))


class Messages(unittest.TestCase):
    def test_localize(self):
        ch = oc.OcppCharger(status_file=None)
        self.assertIn("ev.sh off", ch.localize("⏸️ Charging paused. Need it now? Tap Resume in the Zaptec app."))
        self.assertNotIn("Zaptec", ch.localize("⚠️ Zaptec didn't accept the pause command (528). Check the Zaptec app."))
        self.assertIn("OCPP", ch.localize("⚠️ Zaptec says this account can't pause or resume the charger, ..."))
        self.assertEqual(chargers.ZaptecCharger.localize("Zaptec app"), "Zaptec app")

    def test_kind(self):
        old = os.environ.get("CHARGER")
        try:
            os.environ["CHARGER"] = "OCPP"
            self.assertEqual(chargers.kind(), "ocpp")
        finally:
            os.environ.pop("CHARGER") if old is None else os.environ.__setitem__("CHARGER", old)

    def test_paused_charger_saying_charging_counts_as_paused(self):
        ch = oc.OcppCharger(status_file=None)
        ch.cp = oc.ChargePoint("x", "ocpp1.6", log=lambda t: None)
        ch.ws = object()
        ch.cp.mode, ch.paused = zaptec.CHARGING, True
        self.assertEqual(ch.state()["mode"], zaptec.FINISHED)
        ch.cp.power_w = 7000          # really charging: someone overrode it
        self.assertEqual(ch.state()["mode"], zaptec.CHARGING)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


@unittest.skipUnless(__import__("importlib").util.find_spec("websockets"), "websockets not installed")
class OverTheNetwork(unittest.TestCase):
    """A fake wallbox connects, the phone pauses and resumes it."""

    def test_pause_and_resume(self):
        from websockets.asyncio.client import connect
        port = free_port()
        logs, got = [], []
        ch = oc.OcppCharger(port=port, password="geheim", log=logs.append, status_file=None).start()

        async def wallbox():
            import base64
            auth = base64.b64encode(b"WB1:geheim").decode()
            async with connect(f"ws://127.0.0.1:{port}/ocpp/WB1", subprotocols=["ocpp1.6"],
                               additional_headers={"Authorization": f"Basic {auth}"}) as ws:
                await ws.send(json.dumps([2, "b1", "BootNotification", {"chargePointVendor": "Wallbox",
                                                                        "chargePointModel": "Pulsar"}]))
                await ws.send(json.dumps([2, "s1", "StatusNotification", {"connectorId": 1, "status": "Charging",
                                                                          "errorCode": "NoError"}]))
                end = time.time() + 15
                while time.time() < end:
                    try:
                        msg = json.loads(await asyncio.wait_for(ws.recv(), 1))
                    except asyncio.TimeoutError:
                        continue
                    if msg[0] != 2:
                        continue
                    got.append((msg[2], msg[3]))
                    await ws.send(json.dumps([3, msg[1], {"status": "Accepted"}]))
                    if msg[2] == "SetChargingProfile":
                        await ws.send(json.dumps([2, "s2", "StatusNotification", {
                            "connectorId": 1, "status": "SuspendedEVSE", "errorCode": "NoError"}]))
                    if msg[2] == "ClearChargingProfile" and any(a == "SetChargingProfile" for a, _ in got):
                        await ws.send(json.dumps([2, "s3", "StatusNotification", {
                            "connectorId": 1, "status": "Charging", "errorCode": "NoError"}]))
                        await asyncio.sleep(0.5)
                        return

        t = threading.Thread(target=lambda: asyncio.run(wallbox()))
        t.start()
        for _ in range(100):
            if ch.state() and ch.state()["mode"] == zaptec.CHARGING and len(got) >= 4:
                break
            time.sleep(0.1)
        self.assertEqual(ch.cp.vendor, "Wallbox")
        ch.command(zaptec.CMD_PAUSE)
        time.sleep(0.5)
        self.assertEqual(ch.state(), {"mode": zaptec.FINISHED, "final_stop": True, "scheduled": False})
        ch.command(zaptec.CMD_RESUME)
        t.join(20)
        self.assertEqual(ch.state()["mode"], zaptec.CHARGING)
        actions = [a for a, _ in got]
        self.assertIn("TriggerMessage", actions)
        self.assertIn("SetChargingProfile", actions)
        self.assertTrue(any("WB1" in line for line in logs))

    def test_wrong_password_refused(self):
        from websockets.asyncio.client import connect
        port = free_port()
        oc.OcppCharger(port=port, password="geheim", log=lambda t: None, status_file=None).start()

        async def try_it():
            async with connect(f"ws://127.0.0.1:{port}/WB1", subprotocols=["ocpp1.6"]):
                pass
        with self.assertRaises(Exception):
            asyncio.run(try_it())


if __name__ == "__main__":
    unittest.main()
