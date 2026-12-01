"""End of net metering: feed-in pricing, self-consumption, battery estimate, Enphase, 2027 messages."""

import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from datetime import date, datetime, timedelta
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dashboard  # noqa: E402
import enphase  # noqa: E402
import live_surplus  # noqa: E402
import selfuse  # noqa: E402
import weekly  # noqa: E402
import zontijd as z  # noqa: E402

MON = date(2027, 6, 7)   # a Monday in summer, after net metering
SAL = z.Tariff(markup=0.02, energy_tax=0.09, vat=0.21, net_metering=True)
DYN = z.Tariff(markup=0.02, energy_tax=0.09, vat=0.21, net_metering=False, dynamic=True)
FIX = z.Tariff(markup=0.02, energy_tax=0.09, vat=0.21, net_metering=False, dynamic=False)


def hours(first: date, days: int):
    for d in range(days):
        for h in range(24):
            yield datetime(first.year, first.month, first.day, h, tzinfo=z.TZ) + timedelta(days=d)


def summer(first: date, days: int):
    """Solar 10-17 (2 kWh/h), the house uses 0.5 kWh/h; export = what's left over."""
    usage, solar, prices = {}, {}, {}
    for t in hours(first, days):
        prod = 2.0 if 10 <= t.hour < 17 else 0.0
        use = 0.5
        usage[t] = (max(0.0, use - prod), max(0.0, prod - use))
        solar[t] = prod
        prices[t] = 0.03 if 10 <= t.hour < 17 else 0.12
    return usage, solar, prices


class TariffTest(unittest.TestCase):
    def test_net_metering_makes_solar_worth_the_full_price(self):
        self.assertAlmostEqual(SAL.solar_value(0.10), SAL.import_price(0.10))
        self.assertAlmostEqual(SAL.self_use_value(0.10), 0.0)

    def test_dynamic_feed_in_is_the_market_price(self):
        self.assertAlmostEqual(DYN.solar_value(0.05), 0.05 * 1.21)
        self.assertLess(DYN.solar_value(-0.02), 0)          # negative prices cost money
        self.assertAlmostEqual(DYN.self_use_value(0.05), (0.05 + 0.11) * 1.21 - 0.05 * 1.21)

    def test_vandebron_rate_card(self):
        """Vandebron dynamic: buy = (hourly + 0.0124 + 0.09161) + VAT, sell = (hourly - 0.01763) + VAT."""
        with mock.patch.dict(os.environ, {}, clear=True):
            t = z.tariff_from_env(date(2027, 3, 1))
        self.assertAlmostEqual(t.import_price(0.10), 0.10 * 1.21 + 0.01500 + 0.11085, places=4)
        self.assertAlmostEqual(t.solar_value(0.10), 0.10 * 1.21 - 0.02133, places=4)

    def test_fixed_contract_uses_the_legal_minimum(self):
        self.assertAlmostEqual(FIX.solar_value(0.10), 0.5 * (0.10 + 0.02))

    def test_feed_in_and_terugleverkosten_from_settings(self):
        t = z.Tariff(0.02, 0.09, 0.21, False, False, feed_in=0.08, feed_in_cost=0.03)
        self.assertAlmostEqual(t.solar_value(0.30), 0.05)

    def test_tariff_from_env_by_date(self):
        with mock.patch.dict(os.environ, {"FEED_IN_COST": "0.02"}, clear=False):
            dec, jan, feb = (z.tariff_from_env(d) for d in (date(2026, 12, 31), date(2027, 1, 15), date(2027, 2, 1)))
        self.assertTrue(dec.net_metering)
        self.assertFalse(jan.net_metering)
        self.assertFalse(jan.dynamic)
        self.assertTrue(feb.dynamic)
        self.assertAlmostEqual(feb.feed_in_cost, 0.02)


class DailyPlanTest(unittest.TestCase):
    def test_solar_window_line_only_after_net_metering(self):
        day = MON
        _, solar, prices = summer(day, 1)
        kw = {h: v for h, v in solar.items()}
        self.assertIsNone(z.solar_window_line(day, prices, kw, SAL))
        line = z.solar_window_line(day, prices, kw, DYN)
        self.assertIn("10:00–17:00", line)
        self.assertIn("saves ~€", line)

    def test_solar_window_picks_longest_run(self):
        base = datetime(2027, 6, 7, tzinfo=z.TZ)
        solar = {base + timedelta(hours=h): v for h, v in
                 {9: 1.2, 10: 0.5, 11: 1.5, 12: 2.0, 13: 1.1, 14: 0.2}.items()}
        self.assertEqual([h.hour for h in z.solar_window(MON, solar, 1.0)], [11, 12, 13])


class SelfUseTest(unittest.TestCase):
    def test_hourly_solar_from_lifetime_counter(self):
        t0 = datetime(2027, 6, 7, 10, 0, tzinfo=z.TZ)
        rows = [(t0, 100.0), (t0 + timedelta(hours=1), 102.0), (t0 + timedelta(hours=3), 106.0)]
        out = selfuse.hourly_solar(rows)
        self.assertAlmostEqual(out[t0], 2.0)
        self.assertAlmostEqual(out[t0 + timedelta(hours=1)], 2.0)
        self.assertAlmostEqual(out[t0 + timedelta(hours=2)], 2.0)

    def test_counter_reset_is_ignored(self):
        t0 = datetime(2027, 6, 7, 10, tzinfo=z.TZ)
        self.assertEqual(selfuse.hourly_solar([(t0, 5000.0), (t0 + timedelta(hours=1), 0.0)]), {t0: 0.0})

    def test_self_use_stats(self):
        usage, solar, prices = summer(MON, 7)
        st = selfuse.self_use_stats(usage, solar, prices, DYN, *weekly.bounds(MON, 7))
        self.assertAlmostEqual(st["produced"], 7 * 14)
        self.assertAlmostEqual(st["self_used"], 7 * 3.5)
        self.assertAlmostEqual(st["self_share"], 0.25)
        self.assertAlmostEqual(st["self_sufficiency"], 3.5 / 12)
        self.assertGreater(st["value"], 0)

    def test_net_metering_week_shows_2027_value(self):
        usage, solar, prices = summer(date(2026, 12, 7), 7)
        st = selfuse.self_use_stats(usage, solar, prices, SAL, *weekly.bounds(date(2026, 12, 7), 7), DYN)
        self.assertAlmostEqual(st["value"], 0)
        self.assertGreater(st["future_value"], 0)

    def test_estimate_below_export_is_raised(self):
        t = datetime(2027, 6, 7, 12, tzinfo=z.TZ)
        st = selfuse.self_use_stats({t: (0.0, 2.0)}, {t: 1.0}, {t: 0.03}, DYN, t, t)
        self.assertAlmostEqual(st["self_used"], 0.0)

    def test_weekly_lines(self):
        usage, solar, prices = summer(MON, 7)
        with mock.patch.dict(os.environ, {"DYNAMIC_FROM": "2027-02-01"}):
            lines = selfuse.weekly_lines(usage, solar, "Enphase", prices, DYN, *weekly.bounds(MON, 7))
        self.assertIn("25% of 98 kWh", lines[0])
        self.assertIn("would have saved", lines[1])

    def test_weekly_lines_p1_only_before_2027(self):
        first = date(2026, 12, 7)
        usage, _, prices = summer(first, 7)
        lines = selfuse.weekly_lines(usage, {}, None, prices, SAL, *weekly.bounds(first, 7))
        self.assertEqual(len(lines), 1)
        self.assertIn("From 1 Jan", lines[0])

    def test_open_meteo_hours_are_shifted_back(self):
        data = {"hourly": {"time": ["2027-06-07T13:00"], "global_tilted_irradiance": [800]}}
        out = selfuse.solar_from_open_meteo(data, 4.0, 0.85)
        self.assertAlmostEqual(out[datetime(2027, 6, 7, 12, tzinfo=z.TZ)], 0.8 * 4 * 0.85)


class BatteryTest(unittest.TestCase):
    def test_simulation_moves_surplus_to_evening(self):
        day = [(0.0, 3.0)] * 3 + [(1.0, 0.0)] * 10
        charged, delivered = selfuse.simulate_hours(day, cap=5.0, kw=2.5, eff=0.9)
        self.assertAlmostEqual(charged, 5 / 0.9 ** 0.5)
        self.assertAlmostEqual(delivered, 5 * 0.9 ** 0.5)

    def test_power_limit(self):
        charged, _ = selfuse.simulate_hours([(0.0, 10.0)], cap=10.0, kw=2.5, eff=1.0)
        self.assertAlmostEqual(charged, 2.5)

    def test_estimate_is_sane_and_bigger_saves_more(self):
        usage, solar, _ = summer(MON, 28)
        with mock.patch.dict(os.environ, {"SOLAR_KWH_YEAR": "3900", "DYNAMIC_FROM": "2027-02-01"}), \
                mock.patch.object(selfuse, "year_kwh", return_value=3900.0):
            est = selfuse.battery_estimate(usage, solar, MON + timedelta(days=28))
        small, big = est["sizes"]
        self.assertGreater(big["saving"], small["saving"])
        self.assertTrue(50 < small["saving"] < 800, small)
        self.assertTrue(3 < small["payback"] < 40, small)
        self.assertEqual(est["real_months"], [6])
        self.assertTrue(selfuse.battery_lines(est)[0].startswith("🔋 5 kWh"))

    def test_no_estimate_without_data(self):
        with mock.patch.object(selfuse, "year_kwh", return_value=3900.0):
            self.assertIsNone(selfuse.battery_estimate({}, {}, MON))


class MessagesTest(unittest.TestCase):
    def test_headsup_due_once(self):
        self.assertIsNone(selfuse.headsup_due(date(2026, 12, 10), {}))
        self.assertEqual(selfuse.headsup_due(date(2026, 12, 15), {}), "headsup")
        self.assertIsNone(selfuse.headsup_due(date(2026, 12, 20), {"nm_headsup": True}))
        self.assertEqual(selfuse.headsup_due(date(2027, 1, 1), {"nm_headsup": True}), "ended")
        self.assertIsNone(selfuse.headsup_due(date(2027, 1, 3), {"nm_ended": True}))
        self.assertIsNone(selfuse.headsup_due(date(2027, 3, 1), {}))

    def test_headsup_message(self):
        usage, solar, _ = summer(date(2026, 11, 23), 21)
        with mock.patch.object(selfuse, "year_kwh", return_value=3900.0):
            msg = selfuse.headsup_message(usage, solar, date(2026, 12, 15))
        self.assertIn("ends on 1 January", msg)
        self.assertIn("kWh a year", msg)
        self.assertIn("🔋", msg)

    def test_live_surplus_note(self):
        now = datetime(2027, 3, 1, 12, 10, tzinfo=z.TZ)
        hour = now.replace(minute=0)
        with mock.patch.dict(os.environ, {"DYNAMIC_FROM": "2027-02-01"}):
            self.assertIn("saves about €", live_surplus.surplus_value_note(lambda n: {hour: 0.04}, now))
            self.assertIn("negative", live_surplus.surplus_value_note(lambda n: {hour: -0.01}, now))
            self.assertEqual(live_surplus.surplus_value_note(lambda n: {hour: 0.04}, now.replace(year=2026)), "")
            self.assertEqual(live_surplus.surplus_value_note(lambda n: {}, now), "")


class EnphaseTest(unittest.TestCase):
    def test_settings_file_round_trip(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "cfg")
            enphase.save_settings({"host": "10.0.0.5", "email": "a@b.c", "password": "x=y", "year_kwh": "3900"}, p)
            self.assertEqual(oct(os.stat(p).st_mode & 0o777), "0o600")
            with mock.patch.dict(os.environ, {}, clear=True):
                s = enphase.load_settings(p)
            self.assertEqual(s["password"], "x=y")
            self.assertEqual(s["year_kwh"], "3900")
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertIsNone(enphase.load_settings(os.path.join(d, "missing")))

    def test_clean_host(self):
        for raw in ("envoy.local", " https://envoy.local/home#auth ", "http://envoy.local/", "envoy.local?x"):
            self.assertEqual(enphase.clean_host(raw), "envoy.local", raw)
        self.assertEqual(enphase.clean_host("192.168.1.40"), "192.168.1.40")
        self.assertEqual(enphase.clean_host(""), "")

    def test_empty_host_still_counts_as_set_up(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "cfg")
            with open(p, "w") as fh:
                fh.write("host=\nemail=a@b.c\n")
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertEqual(enphase.load_settings(p)["host"], "")

    def test_production_json_prefers_meter(self):
        d = {"production": [{"type": "inverters", "wNow": 1000, "whLifetime": 5_000_000},
                            {"type": "eim", "activeCount": 1, "wNow": 1100, "whLifetime": 5_100_000}]}
        self.assertEqual(enphase.parse_production_json(d), (1100.0, 5100.0))
        d["production"][1]["activeCount"] = 0
        self.assertEqual(enphase.parse_production_json(d), (1000.0, 5000.0))

    def test_expired_token_is_renewed_once(self):
        saved = []
        env = enphase.Envoy({"host": "envoy", "email": "a", "password": "b", "token": "old"}, save=saved.append)
        calls = []

        def fake_urlopen(req, timeout=0, context=None):
            url = req.full_url
            calls.append((url, req.headers.get("Authorization")))
            if url.endswith("/api/v1/production"):
                if req.headers.get("Authorization") == "Bearer old":
                    raise urllib.error.HTTPError(url, 401, "Unauthorized", {}, None)
                return io.BytesIO(json.dumps({"wattsNow": 1500, "wattHoursLifetime": 4_200_000}).encode())
            if url.endswith("/info"):
                return io.BytesIO(b"<envoy_info><device><sn>122233334444</sn></device></envoy_info>")
            if url == enphase.LOGIN_URL:
                return io.BytesIO(b'{"session_id": "s1"}')
            if url == enphase.TOKEN_URL:
                self.assertEqual(json.loads(req.data)["serial_num"], "122233334444")
                return io.BytesIO(b"aaa.bbb.ccc")
            raise AssertionError(url)

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            self.assertEqual(env.production(), (1500.0, 4200.0))
        self.assertEqual(env.s["token"], "aaa.bbb.ccc")
        self.assertEqual(len(saved), 1)


class DashboardTest(unittest.TestCase):
    def test_page_has_solar_and_battery_sections(self):
        usage, solar, prices = summer(MON - timedelta(days=28), 35)
        with mock.patch.object(selfuse, "year_kwh", return_value=3900.0), \
                mock.patch.dict(os.environ, {"DYNAMIC_FROM": "2027-02-01"}):
            data = dashboard.collect(MON + timedelta(days=3), usage, prices, DYN, [], {"plans": {}, "answers": {}},
                                     solar, "Enphase")
            page = dashboard.render(data, datetime(2027, 6, 10, 9, tzinfo=z.TZ))
        self.assertIn("Your solar at home", page)
        self.assertIn("Solar used at home", page)
        self.assertIn("Would a home battery pay off?", page)
        self.assertIn("years", page)

    def test_page_without_solar_suggests_enphase(self):
        usage, _, prices = summer(MON - timedelta(days=14), 17)
        with mock.patch.object(selfuse, "year_kwh", return_value=None):
            data = dashboard.collect(MON + timedelta(days=3), usage, prices, DYN, [], {"plans": {}, "answers": {}})
            page = dashboard.render(data, datetime(2027, 6, 10, 9, tzinfo=z.TZ))
        self.assertIn("setup_enphase.sh", page)
        self.assertNotIn("home battery pay off", page)


if __name__ == "__main__":
    unittest.main()
