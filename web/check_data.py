#!/usr/bin/env python3
"""Writes the numbers the public "Loont het?" website uses (site/check/data.json).

The website does its sums in the browser (web/check/calc.js), but every subsidy, cost and battery
price comes from the same tables the phone and the template use (loonhet.py, battery.py, overstap.py). So the
yearly update of SUBSIDIES or the battery prices reaches the website on the next deploy.

Run: python web/check_data.py [output path]
"""

from __future__ import annotations

import json
import os
import sys
from dataclasses import asdict

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import battery  # noqa: E402
import loonhet  # noqa: E402
import overstap  # noqa: E402

# Energy tax on electricity per kWh, excl. VAT, 2027 (0.1065 incl. VAT; Belastingplan 2027 as corrected).
ENERGY_TAX_2027 = 0.0880
SOLAR_NEW_PER_KWP = 1300


def data() -> dict:
    return {
        "checked": loonhet.CHECKED,
        "battery_checked": battery.PRICES_CHECKED,
        "subsidies": {str(y): r for y, r in loonhet.SUBSIDIES.items()},
        "old_rate_buy_by": loonhet.OLD_RATE_BUY_BY.isoformat(),
        "min_area": loonhet.MIN_AREA,
        # Whole new solar system per kWp, installed, incl. 0% VAT: a rough Dec 2026 market figure
        # (extra panels on an existing system are cheaper; that one is loonhet's solar_per_kwp).
        "costs": {**loonhet.COSTS, "solar_new_per_kwp": SOLAR_NEW_PER_KWP},
        "ref_m2": loonhet.REF_M2,
        "area_per_m2": loonhet.AREA_PER_M2,
        "gas_share": loonhet.GAS_SHARE,
        "life": loonhet.LIFE,
        "heat_per_m3": loonhet.HEAT_PER_M3,
        "hot_water_m3": loonhet.HOT_WATER_M3,
        "energy_tax": ENERGY_TAX_2027,
        "vat": 0.21,
        "batteries": [asdict(b) for b in battery.CATALOGUE],
        # Supplier offers for "switch supplier?" (overstap.py), same table the phone uses.
        "offers": [asdict(o) for o in overstap.OFFERS],
        "switch": {"checked": overstap.CHECKED, "tax": overstap.ENERGY_TAX_KWH, "gas_base": overstap.GAS_DYN_BASE,
                   "gas_markup_guess": overstap.GAS_MARKUP_GUESS, "fee_guess": overstap.FEE_GUESS,
                   "market_avg": overstap.MARKET_AVG, "small": overstap.SMALL},
    }


def main(argv: list[str]) -> int:
    out = argv[0] if argv else "site/check/data.json"
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(data(), fh, ensure_ascii=False, indent=1)
    print(f"Wrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
