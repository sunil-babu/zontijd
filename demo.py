#!/usr/bin/env python3
"""A demo of the ZonTijd dashboard with made-up numbers, safe to show anyone.

Nothing here comes from a real meter: usage, solar, car charging, gas and prices are
generated for an imaginary Dutch home (4 kWp solar, an electric car, gas heating).
GitHub builds it into a public page (see .github/workflows/pages.yml), so friends can see
what ZonTijd looks like without seeing your own data.

Run by hand:  python demo.py            writes site/demo/index.html
"""

from __future__ import annotations

import math
import os
import random
import sys
from datetime import date, datetime, timedelta
from unittest import mock

import dashboard
import selfuse
import weekly
import zontijd as z

OUT_DIR = os.path.join("site", "demo")   # the home page (site/index.html) leads to the 2027 report
BANNER = ("<div class='zbanner'>Demo with made-up numbers. "
          "<a href='../start/'>Make your own ZonTijd</a></div>")
FOOT = ("<footer>ZonTijd · Independent home energy insights · <a href='../start/#feedback'>Send feedback</a> · "
        "<a href='../start/#privacy'>Privacy</a></footer>")
# The same top bar as the website pages (web/assets/zt.js), with Insights lit.
LINKS = [("Insights", "./", True)] + [(label, "../" + href, cur) for label, href, cur in dashboard.SITE_LINKS[1:]]


def fake_home(today: date, seed: int = 7) -> dict:
    """Hourly meter, solar, prices, car charges, gas and laundry answers for ~10 weeks."""
    rnd = random.Random(seed)
    first = weekly.week_start(today) - timedelta(days=7 * (dashboard.WEEKS + 1))
    usage, solar, prices, gas, rows, ev = {}, {}, {}, {}, [], []
    store = {"plans": {}, "answers": {}}
    d = first
    while d <= today:
        doy = d.timetuple().tm_yday
        season = 0.5 + 0.5 * math.cos((doy - 172) / 365 * 2 * math.pi)        # 1 in June, 0 in December
        sun_day = rnd.uniform(0.25, 1.0)
        outdoor = 4 + 13 * season + rnd.uniform(-3, 3)
        charge_day = d.weekday() in (1, 5) and rnd.random() < 0.8
        for h in range(24):
            t = datetime(d.year, d.month, d.day, h, tzinfo=z.TZ)
            if t.date() > today or (t.date() == today and h > 13):
                break
            daylight = max(0.0, math.sin((h - 5 - 3 * (1 - season)) / (14 - 6 * (1 - season) + 6 * season) * math.pi))
            pv = 3.2 * (0.25 + 0.75 * season) * daylight ** 1.4 * sun_day if 4 <= h <= 21 else 0.0
            use = 0.22 + rnd.uniform(0, 0.12)
            use += 0.6 * (h in (7, 8)) + 0.9 * (h in (17, 18, 19)) + 0.35 * (h in (20, 21, 22))
            if charge_day and 1 <= h < 5:
                use += 7.0
            pv = round(pv, 3)
            usage[t] = (round(max(0.0, use - pv), 3), round(max(0.0, pv - use), 3))
            solar[t] = pv
            peak = 0.06 * (h in (7, 8, 9)) + 0.09 * (h in (17, 18, 19, 20))
            dip = -0.05 * daylight * season
            prices[t] = round(0.085 + peak + dip + rnd.uniform(-0.015, 0.015) + 0.04 * (1 - season), 4)
            heat_need = max(0.0, 16 - outdoor) * (0.035 if 6 <= h <= 22 else 0.012)
            gas[t] = round(heat_need + (0.12 if h == 7 else 0.0), 3)
        rows.append({"time": datetime(d.year, d.month, d.day, 12, tzinfo=z.TZ), "outdoor": round(outdoor, 1)})
        if charge_day:
            start = datetime(d.year, d.month, d.day, 1, tzinfo=z.TZ)
            if start.date() < today or start.hour < 13:
                ev.append({"start": start, "end": start + timedelta(hours=4), "kwh": 28.0})
        if rnd.random() < 0.45 and d < today:
            on_tip = rnd.random() < 0.7
            store["answers"][d.isoformat()] = {"laundry": "tip" if on_tip else "other"}
            store["plans"][d.isoformat()] = {"apps": {"Washer": {"avg": 0.42, "cost": 0.31},
                                                      "Dryer": {"avg": 0.78, "cost": 0.55}}}
        d += timedelta(days=1)
    heat = {"gas": gas, "rows": rows, "boiler": [], "price_m3": 1.26, "floor_w": 0.0}
    return {"usage": usage, "solar": solar, "prices": prices, "ev": ev, "store": store, "heat": heat}


# Manrope from this site (web/assets), not from Google Fonts: no visitor IP goes to Google.
FONT = ("<style>@font-face{font-family:Manrope;font-weight:200 800;font-display:swap;"
        "src:url(../assets/manrope.woff2) format('woff2')}</style>")


# What WhatsApp, LinkedIn and others show with a link to this page. The picture is made by tools/share_og.js.
SHARE = "".join(f"<meta {kind}='{name}' content='{text}'>" for kind, name, text in (
    ("property", "og:type", "website"), ("property", "og:site_name", "ZonTijd"), ("property", "og:locale", "en_GB"),
    ("property", "og:url", "https://zontijd.nl/demo/"),
    ("property", "og:title", "See what ZonTijd shows for a home"),
    ("property", "og:description", "Power, solar, car and gas of one home, hour by hour. All numbers are made up."),
    ("property", "og:image", "https://zontijd.nl/assets/share/demo.jpg"),
    ("property", "og:image:width", "1200"), ("property", "og:image:height", "630"),
    ("name", "twitter:card", "summary_large_image")))


def make_demo(now: datetime | None = None) -> str:
    now = now or datetime.now(z.TZ)
    home = fake_home(now.date())
    tariff = z.Tariff(markup=0.02, energy_tax=z.energy_tax_for(now.date()), vat=0.21,   # excl. VAT, like the real one
                      net_metering=now.date() < z.SALDERING_END, tax_by_date=True, nm_by_date=True)
    with mock.patch.object(selfuse, "year_kwh", return_value=3900.0):
        data = dashboard.collect(now.date(), home["usage"], home["prices"], tariff, home["ev"], home["store"],
                                 home["solar"], "Enphase", home["heat"])
        page = dashboard.render(data, now, links=LINKS, banner=BANNER)
    page = page.replace("</main>", FOOT + "</main>", 1)
    return page.replace("<title>", "<meta name='robots' content='noindex'><link rel='icon' href='../assets/favicon.svg'>"
                        + SHARE + FONT + "<title>", 1)


def main(argv: list[str]) -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, "index.html")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(make_demo())
    print(f"Wrote {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
