#!/usr/bin/env python3
"""Find a P1 meter reader on your home Wi-Fi: HomeWizard P1, an ESPHome reader (SlimmeLezer+)
or a raw DSMR stream (port 8088). Read-only: it only knocks on port 80 and 8088 of each address.

  python find_reader.py            list what it finds (takes about 10-20 seconds)
"""

from __future__ import annotations

import json
import socket
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

UA = {"User-Agent": "zontijd-live/1.0"}


def local_ip() -> str | None:
    """This device's address on the home network (no data is sent)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 80))      # a documentation address: nothing goes out for UDP connect
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def port_open(ip: str, port: int, timeout: float = 0.5) -> bool:
    try:
        with socket.create_connection((ip, port), timeout=timeout):
            return True
    except OSError:
        return False


def get_json(url: str, timeout: float = 2.0):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
        return json.loads(r.read(20000))


def identify(ip: str) -> tuple[str, str, str] | None:
    """(address, P1_TYPE, label) if this address is a P1 reader."""
    if port_open(ip, 80):
        try:
            d = get_json(f"http://{ip}/api")
            if isinstance(d, dict) and "P1" in str(d.get("product_type", "")).upper():
                return ip, "homewizard", f"HomeWizard {d.get('product_name') or 'P1'}"
        except Exception:
            pass
        try:
            d = get_json(f"http://{ip}/sensor/power_consumed")
            if isinstance(d, dict) and "value" in d:
                return ip, "esphome", "ESPHome P1 reader (SlimmeLezer+ or similar)"
        except Exception:
            pass
    if port_open(ip, 8088):
        try:
            with socket.create_connection((ip, 8088), timeout=3) as s:
                s.settimeout(12)
                data = b""
                while len(data) < 4000 and b"1-0:1.8." not in data:
                    chunk = s.recv(1024)
                    if not chunk:
                        break
                    data += chunk
            if b"1-0:1.8." in data:
                return f"{ip}:8088", "dsmr", "DSMR stream (port 8088)"
        except OSError:
            pass
    return None


def scan(ip: str | None = None, workers: int = 64) -> list[tuple[str, str, str]]:
    ip = ip or local_ip()
    if not ip or ip.startswith("127."):
        return []
    net = ip.rsplit(".", 1)[0]
    hosts = [f"{net}.{i}" for i in range(1, 255) if f"{net}.{i}" != ip]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return [r for r in pool.map(identify, hosts) if r]


def main() -> int:
    ip = local_ip()
    print(f"This device: {ip or 'no network?'}. Looking for a P1 reader on {ip.rsplit('.', 1)[0] + '.x' if ip else '-'} ...")
    found = scan(ip)
    for addr, kind, label in found:
        print(f"  {addr}   P1_TYPE={kind}   {label}")
    if not found:
        print("Nothing found. Is the reader powered (meter LED) and on the same Wi-Fi? See the troubleshooting guide.")
    return 0 if found else 1


if __name__ == "__main__":
    sys.exit(main())
