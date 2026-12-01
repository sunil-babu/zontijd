"""Enphase solar production for ZonTijd, read from the IQ Gateway (Envoy) on your home network.

The P1 meter only sees what goes in and out of the house. To know how much of your solar
you use yourself, ZonTijd also needs what the panels produced. The Enphase gateway knows
that, and the phone can read it locally every hour.

Newer gateways (firmware 7 and up) need a token. ZonTijd gets one from Enphase with your
Enlighten login (the same as the Enphase app) and renews it by itself when it runs out.
Login details are read from ~/.zontijd-enphase (created by setup_enphase.sh, readable only
by you) or from ENVOY_HOST / ENPHASE_EMAIL / ENPHASE_PASSWORD / ENVOY_TOKEN.

The gateway uses a self-signed certificate, so its certificate is not checked. That is only
done for the gateway's address on your own network; Enphase's servers are checked as usual.
"""

from __future__ import annotations

import json
import os
import re
import socket
import ssl
from concurrent.futures import ThreadPoolExecutor
import urllib.error
import urllib.parse
import urllib.request

UA = {"User-Agent": "ZonTijd/1.2"}
CRED_FILE = os.path.expanduser("~/.zontijd-enphase")
LOGIN_URL = "https://enlighten.enphaseenergy.com/login/login.json"
TOKEN_URL = "https://entrez.enphaseenergy.com/tokens"


def load_settings(path: str = CRED_FILE) -> dict | None:
    """{"host", "email", "password", "token", "year_kwh"} or None if Enphase isn't set up."""
    keys = ("host", "email", "password", "token", "year_kwh")
    s = dict.fromkeys(keys, "")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                k, _, v = line.rstrip("\n").partition("=")
                if k in s:
                    s[k] = v
    for k, name in (("host", "ENVOY_HOST"), ("email", "ENPHASE_EMAIL"), ("password", "ENPHASE_PASSWORD"),
                    ("token", "ENVOY_TOKEN")):
        s[k] = os.environ.get(name, "").strip() or s[k]
    s["host"] = clean_host(s["host"])
    return s if s["host"] or os.path.exists(path) else None


def clean_host(text: str) -> str:
    """'https://envoy.local/home#auth ' -> 'envoy.local'. Keeps only the address part."""
    h = re.sub(r"^[a-z]+:/*", "", text.strip(), flags=re.I)
    return re.split(r"[/?#\s]", h, maxsplit=1)[0]


def resolves(host: str) -> bool:
    try:
        socket.getaddrinfo(host.split(":")[0], 443)
        return True
    except (OSError, UnicodeError):
        return False


def find_gateway(timeout: float = 1.5) -> str | None:
    """Look for the Enphase gateway on the home network (e.g. when envoy.local doesn't resolve on Android)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.168.1.1", 9))   # no traffic is sent; this just picks the Wi-Fi address
        me = s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()
    prefix = me.rsplit(".", 1)[0]
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE

    def probe(ip: str) -> str | None:
        for scheme in ("https", "http"):
            try:
                with urllib.request.urlopen(urllib.request.Request(f"{scheme}://{ip}/info", headers=UA),
                                            timeout=timeout, context=ctx if scheme == "https" else None) as r:
                    text = r.read(4000).decode("utf-8", "replace")
                if "<sn>" in text and "envoy" in text.lower():
                    return ip
            except Exception:
                continue
        return None

    ips = [f"{prefix}.{i}" for i in range(1, 255) if f"{prefix}.{i}" != me]
    with ThreadPoolExecutor(max_workers=64) as pool:
        for found in pool.map(probe, ips):
            if found:
                return found
    return None


def save_settings(s: dict, path: str = CRED_FILE) -> None:
    old = os.umask(0o077)
    try:
        with open(path, "w", encoding="utf-8") as fh:
            fh.writelines(f"{k}={v}\n" for k, v in s.items() if v)
    finally:
        os.umask(old)
    os.chmod(path, 0o600)


class Envoy:
    def __init__(self, settings: dict, save=save_settings):
        self.s = settings
        self.save = save
        self.local_ssl = ssl.create_default_context()
        self.local_ssl.check_hostname = False
        self.local_ssl.verify_mode = ssl.CERT_NONE   # the gateway's own self-signed certificate

    # -------------------------------------------------------------- token

    def serial(self) -> str:
        for scheme in ("https", "http"):
            try:
                with urllib.request.urlopen(urllib.request.Request(f"{scheme}://{self.s['host']}/info", headers=UA),
                                            timeout=15, context=self.local_ssl if scheme == "https" else None) as r:
                    m = re.search(r"<sn>\s*(\d+)\s*</sn>", r.read().decode("utf-8", "replace"))
                    if m:
                        return m.group(1)
            except (urllib.error.URLError, OSError):
                continue
        raise RuntimeError(f"Can't read the gateway's serial number at {self.s['host']}")

    def fetch_token(self) -> str:
        """A one-year owner token from Enphase, using the Enlighten login."""
        if not (self.s.get("email") and self.s.get("password")):
            raise RuntimeError("The gateway needs a token: run setup_enphase.sh with your Enlighten login")
        body = urllib.parse.urlencode({"user[email]": self.s["email"], "user[password]": self.s["password"]}).encode()
        with urllib.request.urlopen(urllib.request.Request(LOGIN_URL, data=body, headers=UA), timeout=30) as r:
            session = json.load(r).get("session_id")
        if not session:
            raise RuntimeError("Enlighten login failed: check your email and password")
        payload = json.dumps({"session_id": session, "serial_num": self.serial(), "username": self.s["email"]})
        req = urllib.request.Request(TOKEN_URL, data=payload.encode(),
                                     headers={**UA, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            token = r.read().decode().strip()
        if token.count(".") != 2:
            raise RuntimeError("Enphase did not return a token")
        self.s["token"] = token
        self.save(self.s)
        return token

    # -------------------------------------------------------------- reading

    def _get(self, path: str):
        last_exc: Exception | None = None
        for attempt in range(2):
            headers = dict(UA)
            if self.s.get("token"):
                headers["Authorization"] = f"Bearer {self.s['token']}"
            for scheme in ("https", "http"):
                try:
                    req = urllib.request.Request(f"{scheme}://{self.s['host']}{path}", headers=headers)
                    with urllib.request.urlopen(req, timeout=15,
                                                context=self.local_ssl if scheme == "https" else None) as r:
                        return json.load(r)
                except urllib.error.HTTPError as exc:
                    last_exc = exc
                    if exc.code == 401:
                        break
                except (urllib.error.URLError, OSError, ValueError) as exc:
                    last_exc = exc
            if attempt == 0 and isinstance(last_exc, urllib.error.HTTPError) and last_exc.code == 401:
                self.fetch_token()   # missing or expired token: get a new one and try once more
                continue
            break
        raise RuntimeError(f"Enphase gateway at '{self.s['host']}': {last_exc}")

    def production(self) -> tuple[float, float]:
        """(watts now, lifetime kWh produced)."""
        try:
            d = self._get("/api/v1/production")
            return float(d["wattsNow"]), float(d["wattHoursLifetime"]) / 1000
        except (RuntimeError, KeyError, TypeError):
            d = self._get("/production.json")
        return parse_production_json(d)


def parse_production_json(d: dict) -> tuple[float, float]:
    """/production.json: prefer the gateway's own production meter ('eim') when it has one."""
    rows = d.get("production", [])
    eim = next((r for r in rows if r.get("type") == "eim" and r.get("activeCount")), None)
    inv = next((r for r in rows if r.get("type") == "inverters"), None)
    row = eim or inv
    if not row:
        raise RuntimeError("Enphase gateway gave no production data")
    return float(row.get("wNow", 0)), float(row.get("whLifetime", 0)) / 1000


def main() -> int:
    s = load_settings()
    if not s:
        print("Enphase not set up: run sh ~/zontijd/setup_enphase.sh")
        return 1
    if not s["host"] or not resolves(s["host"]):
        print(f"Can't find '{s['host'] or '(empty)'}', searching your Wi-Fi for the gateway ...")
        found = find_gateway()
        if not found:
            print("Gateway not found. Look up its IP in your router (device 'envoy' or 'Enphase') and run setup again.")
            return 1
        print(f"Found the gateway at {found}")
        s["host"] = found
        save_settings(s)
    w, kwh = Envoy(s).production()
    print(f"OK: producing {w:.0f} W now, {kwh:,.0f} kWh since installation")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
