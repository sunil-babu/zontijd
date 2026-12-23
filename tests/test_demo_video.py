"""The 30-second demo on the home page (web/contract/demo.js): all videos exist, are the right length and stay small."""

import os
import struct
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VIDEO = os.path.join(ROOT, "web", "assets", "video")


def seconds(path):
    """Length from the mp4's mvhd box (version 0)."""
    with open(path, "rb") as fh:
        head = fh.read(65536)
    at = head.index(b"mvhd") + 4
    scale, length = struct.unpack(">II", head[at + 12:at + 20])
    return length / scale


class DemoVideo(unittest.TestCase):
    def test_every_language_and_shape(self):
        for lang in ("nl", "en"):
            for shape in ("wide", "tall"):
                path = os.path.join(VIDEO, f"demo-{lang}-{shape}")
                self.assertAlmostEqual(seconds(path + ".mp4"), 30, delta=0.2)
                self.assertLess(os.path.getsize(path + ".mp4"), 5_000_000)
                self.assertLess(os.path.getsize(path + ".jpg"), 200_000)

    def test_home_page_loads_nothing_before_play(self):
        with open(os.path.join(ROOT, "web", "contract", "index.html"), encoding="utf-8") as fh:
            page = fh.read()
        self.assertIn('id="demoVid" muted playsinline preload="none"', page)
        self.assertIn("demo.js", page)


if __name__ == "__main__":
    unittest.main()
