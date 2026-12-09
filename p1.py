"""Read the P1 smart meter: HomeWizard, an ESPHome reader (SlimmeLezer+) or any raw DSMR stream.

Every reader returns the same dict as the HomeWizard local API, so the rest of ZonTijd doesn't care:
  {"active_power_w": W (negative = sending back), "total_power_import_kwh": kWh,
   "total_power_export_kwh": kWh, "total_gas_m3": m³ or None}

Choose with P1_TYPE in ~/.zontijd-env (default homewizard):
  homewizard  http://<P1_HOST>/api/v1/data (HomeWizard Energy app: Local API on)
  esphome     an ESPHome P1 reader such as the SlimmeLezer+, with `web_server:` in its YAML.
              Reads http://<P1_HOST>/sensor/<id>. Sensor ids follow the SlimmeLezer example config;
              other names: ESPHOME_IDS=power_in,power_out,import_t1,import_t2,export_t1,export_t2,gas
  dsmr        a raw DSMR telegram over TCP (ESPHome stream_server, Tasmota, ser2net, P1 Wi-Fi
              gateways). P1_HOST=ip:port, default port 8088.
"""

from __future__ import annotations

import json
import os
import re
import socket
import urllib.error
import urllib.request

UA = {"User-Agent": "zontijd-live/1.0"}
ESPHOME_DEFAULT = ["power_consumed", "power_produced", "energy_consumed_tariff_1", "energy_consumed_tariff_2",
                   "energy_produced_tariff_1", "energy_produced_tariff_2", "gas_consumed"]


def kind() -> str:
    return (os.environ.get("P1_TYPE", "").strip().lower() or "homewizard")


def read(host: str, how: str | None = None) -> dict:
    how = how or kind()
    if how == "esphome":
        return read_esphome(host)
    if how == "dsmr":
        return read_dsmr(host)
    with urllib.request.urlopen(urllib.request.Request(f"http://{host}/api/v1/data", headers=UA), timeout=10) as r:
        return json.load(r)


# ---------------------------------------------------------------- ESPHome web_server

def _esphome_value(host: str, sid: str) -> float | None:
    try:
        with urllib.request.urlopen(urllib.request.Request(f"http://{host}/sensor/{sid}", headers=UA), timeout=10) as r:
            v = json.load(r).get("value")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise
    return float(v) if isinstance(v, (int, float)) else None


def read_esphome(host: str) -> dict:
    ids = [x.strip() for x in os.environ.get("ESPHOME_IDS", "").split(",") if x.strip()] or ESPHOME_DEFAULT
    ids += ESPHOME_DEFAULT[len(ids):]
    v = [_esphome_value(host, sid) if sid != "-" else None for sid in ids]
    if v[0] is None:
        raise OSError(f"ESPHome reader at {host} has no sensor '{ids[0]}' (is web_server: on?)")
    return to_meter(v[0], v[1] or 0.0, (v[2] or 0.0) + (v[3] or 0.0), (v[4] or 0.0) + (v[5] or 0.0), v[6])


# ---------------------------------------------------------------- raw DSMR telegram

OBIS = re.compile(r"^(\d+-\d+:\d+\.\d+\.\d+)((?:\([^)]*\))+)", re.M)


def parse_telegram(text: str) -> dict:
    """DSMR 4/5 (and 2.2 gas) telegram -> meter dict. Power in kW, energy in kWh, gas in m³."""
    vals: dict[str, list[str]] = {}
    for code, groups in OBIS.findall(text):
        vals[code] = re.findall(r"\(([^)]*)\)", groups)

    def num(code: str, idx: int = -1) -> float:
        g = vals.get(code)
        if not g:
            return 0.0
        m = re.match(r"\s*([-\d.]+)", g[idx])
        return float(m.group(1)) if m else 0.0

    if "1-0:1.7.0" not in vals:
        raise ValueError("no current power (1-0:1.7.0) in telegram")
    gas = None
    for code in ("0-1:24.2.1", "0-2:24.2.1", "0-3:24.2.1", "0-4:24.2.1", "0-1:24.3.0"):
        if code in vals:
            gas = num(code)
            break
    return to_meter(num("1-0:1.7.0"), num("1-0:2.7.0"), num("1-0:1.8.1") + num("1-0:1.8.2"),
                    num("1-0:2.8.1") + num("1-0:2.8.2"), gas)


def read_dsmr(host: str, timeout: float = 15) -> dict:
    addr, _, port = host.partition(":")
    with socket.create_connection((addr, int(port or 8088)), timeout=timeout) as s:
        buf = ""
        while True:
            chunk = s.recv(4096)
            if not chunk:
                raise OSError("DSMR stream closed before a full telegram")
            buf += chunk.decode("ascii", "replace")
            start = buf.find("/")
            end = buf.find("!", start + 1) if start >= 0 else -1
            if start >= 0 and end > start:
                return parse_telegram(buf[start:end])
            if len(buf) > 20000:
                buf = buf[-4000:]


def to_meter(kw_in: float, kw_out: float, kwh_in: float, kwh_out: float, gas: float | None) -> dict:
    return {"active_power_w": round((kw_in - kw_out) * 1000, 1), "total_power_import_kwh": kwh_in,
            "total_power_export_kwh": kwh_out, "total_gas_m3": gas}


if __name__ == "__main__":
    import sys
    host = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("P1_HOST", "")
    print(json.dumps(read(host, sys.argv[2] if len(sys.argv) > 2 else None), indent=1))
