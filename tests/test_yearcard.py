"""The energy year card filled in from the home's own meter log (yearcard.py, dashboard.py, web/jaar)."""

import os
import re
import sys
import unittest
import urllib.parse
from datetime import date, datetime, timedelta
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import battery  # noqa: E402
import dashboard  # noqa: E402
import yearcard  # noqa: E402

TODAY = date(2026, 12, 22)
BILL = ("YEAR_IMPORT_KWH", "YEAR_EXPORT_KWH", "YEAR_GAS_M3")


def log(days, value, end=TODAY):
    start = datetime.combine(end - timedelta(days=days), datetime.min.time(), tzinfo=dashboard.z.TZ)
    return {start + timedelta(hours=k): value for k in range(days * 24)}


class Figures(unittest.TestCase):
    def setUp(self):
        env = mock.patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        for k in BILL:
            os.environ.pop(k, None)

    def test_a_whole_year_is_measured(self):
        f = yearcard.figures(TODAY, log(365, (0.3, 0.1)), {}, 3900, log(365, 0.08))
        self.assertEqual((f["power"], f["gas_from"]), ("measured", "measured"))
        self.assertAlmostEqual(f["imp"], 0.3 * 8760)
        self.assertAlmostEqual(f["gas"], 0.08 * 8760)

    def test_the_bill_wins_over_a_few_weeks(self):
        os.environ.update(YEAR_IMPORT_KWH="2100", YEAR_EXPORT_KWH="2500", YEAR_GAS_M3="700")
        f = yearcard.figures(TODAY, log(20, (0.6, 0.0)), {}, 3900, log(20, 0.15))
        self.assertEqual((f["imp"], f["exp"], f["gas"], f["power"], f["gas_from"]), (2100, 2500, 700, "bill", "bill"))

    def test_winter_weeks_of_a_solar_home_are_not_multiplied(self):
        f = yearcard.figures(TODAY, log(22, (0.4, 0.001)), {}, 3900, {})
        self.assertEqual((f["power"], f["power_days"]), ("est", 22))
        self.assertLess(f["imp"], 0.4 * 8760 * 0.8)      # the panels cover part of the summer
        self.assertGreater(f["exp"], 1000)
        self.assertNotIn("gas", f)

    def test_estimate_finds_back_a_modelled_year(self):
        # Log three weeks of November from a home whose whole year is known, and compare.
        sun = battery.hour_shape(11)
        day = 3900 * 0.035 / 30.4
        usage, solar = {}, {}
        for h in log(19, 0, date(2026, 11, 20)):
            s = day * sun[h.hour]
            net = 0.35 * yearcard_use(11) - s
            usage[h], solar[h] = (max(net, 0), max(-net, 0)), s
        imp, exp = yearcard.partial_year(usage, solar, 3900)
        self.assertAlmostEqual(imp - exp, 0.35 * 8760 - 3900, delta=80)

    def test_no_guess_without_knowing_the_panels(self):
        self.assertIsNone(yearcard.figures(TODAY, log(22, (0.4, 0.05)), {}, None, {}))
        self.assertIsNone(yearcard.figures(TODAY, log(5, (0.4, 0)), {}, None, log(5, 0.1)))
        self.assertAlmostEqual(yearcard.figures(TODAY, log(22, (0.3, 0)), {}, None, {})["imp"], 0.3 * 8760 / 1.18, delta=60)

    def test_figures_only_behind_the_hash(self):
        url = yearcard.link({"imp": 2345.6, "exp": 1800.2, "power": "est", "power_days": 22, "gas": 701.4,
                             "gas_from": "bill", "ev": True}, "https://zontijd.nl/")
        before, _, frag = url.partition("#")
        self.assertEqual(before, "https://zontijd.nl/jaar/")
        self.assertEqual(dict(urllib.parse.parse_qsl(frag)), {"live": "1", "imp": "2346", "exp": "1800", "power": "est",
                         "pd": "22", "gas": "701", "gasfrom": "bill", "gd": "0", "ev": "1"})

    def test_button_on_the_trends_page(self):
        self.assertEqual(dashboard.card_section(None), "")
        page = dashboard.card_section({"imp": 2345.6, "exp": 1800, "power": "est", "power_days": 22, "gas": 700, "gas_from": "bill"})
        self.assertIn("estimate for a whole year from 22 days", page)
        self.assertIn("noreferrer", page)
        self.assertIn("2,346 kWh", page)
        self.assertIn("Power is left empty", dashboard.card_section({"gas": 700, "gas_from": "bill"}))


def yearcard_use(month):
    import overstap
    return overstap.USE_MONTH[month - 1]


class Page(unittest.TestCase):
    def test_the_page_clears_the_address_and_labels_estimates(self):
        with open(os.path.join(ROOT, "web/jaar/jaar.js"), encoding="utf-8") as fh:
            src = fh.read()
        body = re.search(r"function fromLink\(\) \{.*?\n  \}", src, re.S).group(0)
        self.assertIn("history.replaceState", body)
        with open(os.path.join(ROOT, "web/jaar/card.js"), encoding="utf-8") as fh:
            self.assertIn("SCHATTING UIT ", fh.read())


if __name__ == "__main__":
    unittest.main()
