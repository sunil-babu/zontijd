#!/usr/bin/env python3
"""Your energy year card, filled in from your own meter.

The trends page on the phone (or Pi) gets a button that opens zontijd.nl/jaar/ with your yearly kWh and m³
already filled in. The figures travel behind the # of the link: a browser never sends that part to a
website, so they go from your page to your browser and nowhere else.

Any reader p1.py knows works the same (HomeWizard, SlimmeLezer+ and other ESPHome readers, DSMR), because
they all fill the same logs. Where each figure comes from, best first:
  measured   330 or more of the last 365 days are in the log
  bill       YEAR_IMPORT_KWH / YEAR_EXPORT_KWH / YEAR_GAS_M3, from your yearly bill
  estimate   14 days or more in the log, scaled to a year. The card says so, with the number of days.

  python yearcard.py        show the figures and the link
"""

from __future__ import annotations

import sys
import urllib.parse
from datetime import date, datetime

import housepack
import zontijd as z


def partial_year(usage: dict, solar: dict, year_kwh: float | None) -> tuple[float, float] | None:
    """(import, export) kWh a year from a partial log, as in the supplier check: logged months as they are,
    a typical month for the rest. Simply multiplying a few winter weeks would give a solar home far too much
    import. With panels the yearly production has to be known; without it there is no fair estimate (None)."""
    if not year_kwh and sum(e for _, e in usage.values()) > 1:
        return None
    import overstap
    y = overstap.my_year(usage, solar, year_kwh, {})
    return (y["import"], y["export"]) if y else None


def figures(today: date, usage: dict, solar: dict, year_kwh: float | None, gas: dict, ev: bool = False) -> dict | None:
    """What the card needs, with where it comes from. usage/solar/gas are the hourly logs. None = nothing to show yet."""
    import loonhet
    out: dict = {"ev": ev}
    midnight = datetime.combine(today, datetime.min.time())
    full = {h: u for h, u in usage.items() if h.replace(tzinfo=None) < midnight}     # today isn't over yet
    got = housepack.year_total({h: u[0] for h, u in full.items()}, today)
    if got and got[1] >= housepack.FULL_YEAR_DAYS:
        sent = housepack.year_total({h: u[1] for h, u in full.items()}, today)
        out.update(imp=got[0], exp=sent[0] if sent else 0.0, power="measured", power_days=got[1])
    elif z.env_float("YEAR_IMPORT_KWH", 0) > 0:
        out.update(imp=z.env_float("YEAR_IMPORT_KWH", 0), exp=z.env_float("YEAR_EXPORT_KWH", 0), power="bill")
    elif got:
        est = partial_year(full, solar, year_kwh)
        if est:
            out.update(imp=est[0], exp=est[1], power="est", power_days=got[1])

    gas = {h: v for h, v in gas.items() if h.replace(tzinfo=None) < midnight}
    got = housepack.year_total(gas, today)
    if got and got[1] >= housepack.FULL_YEAR_DAYS:
        out.update(gas=got[0], gas_from="measured", gas_days=got[1])
    elif z.env_float("YEAR_GAS_M3", 0) > 0:
        out.update(gas=z.env_float("YEAR_GAS_M3", 0), gas_from="bill")
    elif got and loonhet.year_from_log(gas):
        out.update(gas=loonhet.year_from_log(gas)[0], gas_from="est", gas_days=got[1])
    return out if "imp" in out or "gas" in out else None


def link(fig: dict, site: str) -> str:
    """The card page with the figures behind the #. Only yearly totals: no name, address or hourly data."""
    q: dict = {"live": 1}
    if "imp" in fig:
        q.update(imp=round(fig["imp"]), exp=round(fig["exp"]), power=fig["power"], pd=fig.get("power_days", 0))
    if "gas" in fig:
        q.update(gas=round(fig["gas"]), gasfrom=fig["gas_from"], gd=fig.get("gas_days", 0))
    if fig.get("ev"):
        q["ev"] = 1
    return site.rstrip("/") + "/jaar/#" + urllib.parse.urlencode(q)


def main() -> int:
    import dashboard
    import heating
    import monthly
    import selfuse
    fig = figures(datetime.now(z.TZ).date(), monthly.hourly_usage(monthly.read_log()), selfuse.load_solar()[0],
                  selfuse.year_kwh(), heating.hourly_gas(heating.read_gas()))
    if not fig:
        print(f"Not enough meter data yet: this needs {housepack.MIN_DAYS} days.")
        return 1
    print(fig)
    print(link(fig, dashboard.SITE))
    return 0


if __name__ == "__main__":
    sys.exit(main())
