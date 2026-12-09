"""Which EV charger ZonTijd talks to. Smart charging and the car alerts work the same for each.

  CHARGER=zaptec   Zaptec cloud (setup_zaptec.sh). The default when a Zaptec login is saved.
  CHARGER=ocpp     any charger that speaks OCPP 1.6J or 2.0.1, locally (setup_ocpp.sh):
                   Alfen, Wallbox, Peblar, ABB, Schneider, Autel, EN+ and many more.
  CHARGER=none     no charger: car charging is guessed from the P1 meter.

Not yet: Easee and Tesla Wall Connector (they only work through their own cloud).

Each charger offers: name, poll_s, state() -> {'mode', 'final_stop', 'scheduled'} using the
zaptec.py status codes, command(zaptec.CMD_PAUSE | CMD_RESUME) raising zaptec.ZaptecError, and
localize(text) to turn "the Zaptec app" in messages into something that fits.
"""

from __future__ import annotations

import os

import zaptec


class ZaptecCharger:
    name = "Zaptec"

    def __init__(self, client: zaptec.ZaptecClient):
        self.client = client
        self.poll_s = float(os.environ.get("ZAPTEC_POLL_SECONDS", "") or 120)

    def state(self) -> dict | None:
        cid = self.client.charger_id()
        return self.client.state(cid) if cid else None

    def command(self, cmd: int) -> None:
        self.client.command(self.client.charger_id(), cmd)

    @staticmethod
    def localize(text: str) -> str:
        return text


def kind() -> str:
    k = (os.environ.get("CHARGER", "") or "").strip().lower()
    if k in ("zaptec", "ocpp", "none"):
        return k
    return "zaptec" if zaptec.load_credentials() else "none"


def connect(log=print):
    """The configured charger, started and ready, or None."""
    k = kind()
    if k == "zaptec":
        creds = zaptec.load_credentials()
        return ZaptecCharger(zaptec.ZaptecClient(*creds)) if creds else None
    if k == "ocpp":
        import ocpp_server
        ch = ocpp_server.OcppCharger.from_env(log=log).start()
        ch.poll_s = float(os.environ.get("OCPP_POLL_SECONDS", "") or 30)
        return ch
    return None
