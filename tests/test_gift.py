"""Gift years of Plus: the Worker (gift_worker_check.mjs), the setup and terminal tool, and the pages."""
import json
import os
import shutil
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)


def read(*parts):
    with open(os.path.join(HERE, *parts), encoding="utf-8") as fh:
        return fh.read()


@unittest.skipUnless(shutil.which("node"), "needs node")
class GiftWorkerTest(unittest.TestCase):
    """Each group and check is written out in gift_worker_check.mjs, with the answer it should give."""

    @classmethod
    def setUpClass(cls):
        res = subprocess.run(["node", "--no-warnings", os.path.join(HERE, "tests", "gift_worker_check.mjs"),
                              os.path.join(HERE, "plus_worker.js"), os.path.join(HERE, "backup_worker.js")],
                             capture_output=True, text=True, timeout=60)
        if res.returncode:
            raise AssertionError(res.stderr)
        cls.r = json.loads(res.stdout)

    def group(self, name):
        self.assertTrue(self.r[name])
        for check, (got, want) in self.r[name].items():
            with self.subTest(check):
                self.assertEqual(got, want)

    def test_off_until_set_up_and_free_tips_separate(self):
        self.group("off")

    def test_owner_makes_lists_and_voids_codes(self):
        self.group("owner")

    def test_typing_a_code(self):
        self.group("typing")

    def test_each_state_has_its_own_answer(self):
        self.group("answers")

    def test_new_recipient(self):
        self.group("new recipient")

    def test_two_at_the_same_moment(self):
        self.group("same moment")

    def test_retry_after_a_failed_write(self):
        self.group("retry")

    def test_every_kind_of_recipient(self):
        self.group("recipients")

    def test_gift_record_never_reaches_a_payment_service(self):
        self.group("gift record")

    def test_guessing_is_limited(self):
        self.group("guessing")

    def test_cleanup(self):
        self.group("cleanup")

    def test_device_vault_sees_the_gift(self):
        self.group("device vault")


if __name__ == "__main__":
    unittest.main()
