"""Email alerts next to ntfy: the choice (mail.py), the Worker's mail + unsubscribe, Plus routing."""

import io
import json
import os
import shutil
import subprocess
import sys
import unittest
from contextlib import redirect_stdout
from datetime import date
from unittest import mock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import mail  # noqa: E402
import plus_cloud  # noqa: E402


def getter(d):
    return lambda k, default="": d.get(k, default)


class ChoiceTest(unittest.TestCase):
    def test_defaults_keep_old_setups_on_ntfy(self):
        self.assertEqual(mail.choice(getter({"NTFY_TOPIC": "t"})), "ntfy")
        self.assertEqual(mail.choice(getter({"EMAIL": "a@b.nl"})), "email")
        self.assertEqual(mail.choice(getter({"NTFY_TOPIC": "t", "EMAIL": "a@b.nl"})), "both")
        self.assertEqual(mail.choice(getter({})), "")
        self.assertEqual(mail.choice(getter({"NTFY_TOPIC": "t", "EMAIL": "a@b.nl", "ALERTS": "Email"})), "email")

    def test_email_needs_a_way_to_send(self):
        g = {"ALERTS": "email", "EMAIL": "a@b.nl"}
        self.assertFalse(mail.wants_email(getter(g)))
        self.assertTrue(mail.wants_email(getter({**g, "MAIL_API": "https://w", "MAIL_TOKEN": "x"})))
        self.assertTrue(mail.wants_email(getter({**g, "RESEND_KEY": "re_x", "MAIL_FROM": "Z <z@z.nl>"})))
        self.assertFalse(mail.wants_email(getter({**g, "EMAIL": "nope", "RESEND_KEY": "re_x", "MAIL_FROM": "z"})))

    def test_ntfy_only_when_chosen(self):
        self.assertFalse(mail.wants_ntfy(getter({"NTFY_TOPIC": "t", "ALERTS": "email"})))
        self.assertTrue(mail.wants_ntfy(getter({"NTFY_TOPIC": "t", "ALERTS": "both"})))

    def test_subject(self):
        self.assertEqual(mail.subject_for("ZonTijd", "\n🧺 Was morgen om 13:00\nmeer"), "ZonTijd: 🧺 Was morgen om 13:00")
        self.assertEqual(mail.subject_for("ZonTijd week", "x"), "ZonTijd week")

    def test_deliver_routes(self):
        posts, pushed = [], []
        g = getter({"NTFY_TOPIC": "t", "ALERTS": "both", "EMAIL": "a@b.nl", "MAIL_API": "https://w/", "MAIL_TOKEN": "tok",
                    "LANGUAGE": "en"})
        with mock.patch.object(mail, "_post", lambda url, body, h: posts.append((url, body, h)) or {"sent": True}):
            self.assertTrue(mail.deliver("ZonTijd", "Plan\nline", lambda: pushed.append(1), g))
        self.assertEqual(pushed, [1])
        url, body, h = posts[0]
        self.assertEqual(url, "https://w/api/mail")
        self.assertEqual((body["to"], body["lang"], body["subject"]), ("a@b.nl", "en", "ZonTijd: Plan"))
        self.assertEqual(h["Authorization"], "Bearer tok")

    def test_email_failure_never_stops_ntfy(self):
        pushed = []
        g = getter({"NTFY_TOPIC": "t", "ALERTS": "both", "EMAIL": "a@b.nl", "RESEND_KEY": "re_x", "MAIL_FROM": "z"})

        def boom(*a):
            raise OSError("down")
        with mock.patch.object(mail, "_post", boom), redirect_stdout(io.StringIO()):
            self.assertTrue(mail.deliver("ZonTijd", "x", lambda: pushed.append(1), g))
        self.assertEqual(pushed, [1])

    def test_own_resend_has_stop_line(self):
        posts = []
        g = getter({"ALERTS": "email", "EMAIL": "a@b.nl", "RESEND_KEY": "re_x", "MAIL_FROM": "Z <z@z.nl>"})
        with mock.patch.object(mail, "_post", lambda url, body, h: posts.append((url, body)) or {"id": "1"}):
            self.assertTrue(mail.deliver("ZonTijd", "x", None, g))
        self.assertEqual(posts[0][0], "https://api.resend.com/emails")
        self.assertIn("STOP", posts[0][1]["text"])
        self.assertIn("List-Unsubscribe", posts[0][1]["headers"])

    def test_plus_live_device_uses_its_link(self):
        posts = []
        g = getter({"PLUS_LINK": "https://zontijd.nl/plus/mijn/#abcdefghijklmnopqrstuvwxyz", "PLUS_API": "https://w",
                    "ALERTS": "email"})
        with mock.patch.object(mail, "_post", lambda url, body, h: posts.append((url, body, h)) or {"sent": True}):
            self.assertTrue(mail.deliver("ZonTijd week", "x", None, g))
        self.assertEqual(posts[0][2]["Authorization"], "Bearer abcdefghijklmnopqrstuvwxyz")
        self.assertNotIn("to", posts[0][1])            # the Worker uses the address chosen on My Plus


class PlusRoutingTest(unittest.TestCase):
    def test_each_subscriber_gets_their_channel(self):
        import battery  # noqa: F401  (run_one needs the real checks; we only care about routing)
        sent, mails = [], []
        subs = [{"sid": "a" * 32, "topic": "t-ntfy", "alerts": "ntfy"},
                {"sid": "b" * 32, "topic": "t-mail", "alerts": "email", "email": "m@x.nl", "lang": "en"},
                {"sid": "c" * 32, "topic": "t-both", "alerts": "both", "email": "b@x.nl"},
                {"sid": "d" * 32, "topic": "t-noaddr", "alerts": "email", "email": ""}]

        def api(base, token, method, path, body=None):
            if path.startswith("/api/job/subscribers"):
                return {"subs": [dict(s, summary={"v": 1}, state={}) for s in subs], "cursor": None}
            if path == "/api/mail":
                mails.append((body["to"], body["lang"]))
                return {"sent": True}
            return {"ok": True}

        def run_one(sub, today, send):
            send("ZonTijd Plus", "hello")
            return {}, 1
        with mock.patch.object(plus_cloud, "api", api), mock.patch.object(plus_cloud, "check_summary", lambda s: True), \
                mock.patch.object(plus_cloud, "run_one", run_one), \
                mock.patch.object(plus_cloud, "send_ntfy", lambda topic, t, x: sent.append(topic)), redirect_stdout(io.StringIO()):
            plus_cloud.daily("https://w", "job", date(2026, 12, 17))
        self.assertEqual(sorted(sent), ["t-both", "t-noaddr", "t-ntfy"])
        self.assertEqual(sorted(mails), [("b@x.nl", "nl"), ("m@x.nl", "en")])


@unittest.skipUnless(shutil.which("node"), "needs node")
class WorkerMailTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        res = subprocess.run(["node", os.path.join(HERE, "tests", "mail_worker_check.mjs"), os.path.join(HERE, "plus_worker.js")],
                             capture_output=True, text=True, timeout=60)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.r = json.loads(res.stdout)

    def test_mail_works_before_plus_is_for_sale(self):
        self.assertEqual(self.r["closedPlus"], 503)
        self.assertEqual(self.r["send"], {"sent": True})
        self.assertEqual(self.r["noAuth"], 403)
        self.assertEqual(self.r["mailOff"], 503)

    def test_every_mail_has_one_click_unsubscribe(self):
        m = self.r["mail"]
        self.assertEqual(m["to"], ["jan@example.nl"])
        self.assertTrue(m["hasLink"] and m["listUnsub"] and m["nl"])
        self.assertEqual(m["oneClick"], "List-Unsubscribe=One-Click")

    def test_unsubscribe_and_back(self):
        self.assertTrue(self.r["unsubGet"]["asks"])
        self.assertTrue(self.r["afterGetStillSends"])          # opening the link changes nothing
        self.assertEqual(self.r["afterUnsub"], {"sent": False, "reason": "unsubscribed"})
        self.assertEqual(self.r["badSig"], 400)
        self.assertTrue(self.r["afterResub"])

    def test_plus_choice_and_device(self):
        self.assertEqual(self.r["deviceEmailOff"]["reason"], "email_off")
        self.assertEqual((self.r["badChoice"], self.r["needEmail"]), (400, 400))
        self.assertEqual((self.r["choose"]["alerts"], self.r["choose"]["email"]), ("both", "piet@example.nl"))
        self.assertEqual(self.r["deviceTo"], ["piet@example.nl"])   # never the address the device asked for
        self.assertTrue(self.r["deviceEn"])
        self.assertEqual(self.r["deviceCapped"]["reason"], "too_many_today")
        self.assertEqual(self.r["backToNtfy"]["email"], "")
        self.assertIsNone(self.r["storedEmail"])                # address deleted when email is switched off


class WiringTest(unittest.TestCase):
    def test_workflow_passes_mail_settings(self):
        with open(os.path.join(HERE, ".github", "workflows", "daily.yml"), encoding="utf-8") as fh:
            wf = fh.read()
        for k in ("secrets.EMAIL", "vars.ALERTS", "vars.MAIL_API", "secrets.MAIL_TOKEN"):
            self.assertIn(k, wf)

    def test_live_watcher_sends_reports_by_mail_but_instant_alerts_by_ntfy(self):
        with open(os.path.join(HERE, "live_surplus.py"), encoding="utf-8") as fh:
            src = fh.read()
        self.assertIn('send_slow(topic, "ZonTijd week"', src)
        self.assertIn('send_ntfy(topic, "ZonTijd: free solar now"', src)


if __name__ == "__main__":
    unittest.main()
