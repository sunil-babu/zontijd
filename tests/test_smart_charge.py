"""Smart charging on the fixed rates: which plug-ins get paused, and when they resume."""

import os
import sys
import unittest
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import smart_charge as sc  # noqa: E402
import zaptec  # noqa: E402
import zontijd as z  # noqa: E402

TARIFF = z.tariff_from_env(date(2026, 12, 1))


def simulate(start, mode="on", minutes=16 * 60, user_resume=None, fail=None):
    clock = [start]
    charger = {"mode": zaptec.DISCONNECTED, "final_stop": False, "scheduled": False}
    sent, msgs = [], []

    def send(cmd):
        if fail:
            raise zaptec.ZaptecError(fail, "no")
        sent.append((f"{clock[0]:%H:%M}", cmd))
        charger.update(mode=5, final_stop=True) if cmd == zaptec.CMD_PAUSE else charger.update(mode=3, final_stop=False)

    smart = sc.SmartCharger(sc.Settings(), send, msgs.append, lambda: clock[0].timestamp(), state_file=None)
    for i in range(minutes // 2):
        now = clock[0]
        if i == 1:
            charger.update(mode=zaptec.CHARGING)
        if user_resume and f"{now:%H:%M}" == user_resume:
            charger.update(mode=zaptec.CHARGING, final_stop=False)
        day = now.replace(hour=0, minute=0, second=0, microsecond=0)
        prices = z.fixed_prices(day, day + timedelta(days=2))
        smart.update(mode, dict(charger), now, prices, TARIFF, 0.0, 0.0)
        clock[0] = now + timedelta(minutes=2)
    return sent, msgs


def at(h, m=0, d=1):
    return datetime(2026, 12, d, h, m, tzinfo=z.TZ)


class SmartChargeTest(unittest.TestCase):
    def test_evening_paused_until_night(self):
        sent, _ = simulate(at(18))
        self.assertEqual(sent, [("18:02", 506), ("01:00", 507)])

    def test_morning_resumes_in_afternoon(self):
        sent, _ = simulate(at(9))
        self.assertEqual(sent, [("09:02", 506), ("12:00", 507)])

    def test_afternoon_charge_left_alone_past_16(self):
        self.assertEqual(simulate(at(12, 10))[0], [])
        self.assertEqual(simulate(at(14, 30))[0], [])

    def test_night_charge_left_alone(self):
        self.assertEqual(simulate(at(1, 30, d=2))[0], [])
        self.assertEqual(simulate(at(2, 30, d=2))[0], [])

    def test_user_resume_is_respected(self):
        sent, msgs = simulate(at(18), user_resume="20:00")
        self.assertEqual(sent, [("18:02", 506)])
        self.assertIn("leave this charge alone", msgs[-1])

    def test_dry_run_sends_nothing(self):
        sent, msgs = simulate(at(18), mode="dry")
        self.assertEqual(sent, [])
        self.assertTrue(msgs[0].startswith("🧪"))

    def test_no_rights_turns_itself_off(self):
        sent, msgs = simulate(at(18), fail=403)
        self.assertEqual(sent, [])
        self.assertEqual(len(msgs), 1)


class StartupTest(unittest.TestCase):
    def test_settings_from_env_defaults(self):
        st = sc.Settings.from_env()
        self.assertEqual((st.ready_by, st.hours, st.min_gap, st.solar_resume_w, st.max_commands),
                         (7, 4, 0.03, 3500.0, 6))

    def test_live_script_starts_with_zaptec(self):
        """Run live_surplus.main() up to its first loop with the network faked out."""
        import live_surplus
        from unittest import mock
        env = {"P1_HOST": "1.2.3.4", "NTFY_TOPIC": "t", "ZAPTEC_USERNAME": "u", "ZAPTEC_PASSWORD": "p"}

        class Stop(Exception):
            pass
        with mock.patch.dict(os.environ, env), \
                mock.patch.object(live_surplus, "read_meter", side_effect=OSError("offline")), \
                mock.patch.object(live_surplus.time, "sleep", side_effect=Stop):
            with self.assertRaises(Stop):
                live_surplus.main()


if __name__ == "__main__":
    unittest.main()
