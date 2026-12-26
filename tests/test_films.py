"""The films on the site (web/assets/film.js): every file exists, is the right length, has sound and stays small."""

import os
import re
import struct
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VIDEO = os.path.join(ROOT, "web", "assets", "video")
FILMS = {"demo-nl": 70, "demo-en": 71, "makelaars-nl": 41}


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


def head(path):
    with open(path, "rb") as fh:
        return fh.read(200_000)


def seconds(data):
    """Length from the mp4's mvhd box (version 0)."""
    at = data.index(b"mvhd") + 4
    scale, length = struct.unpack(">II", data[at + 12:at + 20])
    return length / scale


class Films(unittest.TestCase):
    def test_every_film_and_shape(self):
        for name, length in FILMS.items():
            for shape in ("wide", "tall"):
                path = os.path.join(VIDEO, f"{name}-{shape}")
                data = head(path + ".mp4")
                self.assertAlmostEqual(seconds(data), length, delta=1, msg=path)
                self.assertIn(b"mp4a", data, path)
                self.assertLess(os.path.getsize(path + ".mp4"), 6_000_000)
                self.assertLess(os.path.getsize(path + ".jpg"), 200_000)

    def test_no_film_without_a_page(self):
        self.assertEqual({f.rsplit("-", 1)[0] for f in os.listdir(VIDEO)}, set(FILMS))

    def test_nothing_loads_or_sounds_before_play(self):
        js = read("web", "assets", "film.js")
        self.assertIn('<video playsinline preload="none">', js)
        self.assertNotIn("autoplay", js)
        for page, film in (("contract", "demo"), ("makelaars", "makelaars")):
            html = read("web", page, "index.html")
            self.assertRegex(html, r'data-film="%s"' % film)
            self.assertIn("../assets/film.js", html)

    def test_prices_in_the_film_are_the_prices_on_the_site(self):
        words = read("tools", "film", "script.json")
        self.assertEqual(set(re.findall(r"€[\d.,]*\d", words)), {"€9,99", "€9.99", "€29"})
        self.assertIn('id="repPrice">€9,99<', read("web", "rapport", "index.html"))
        self.assertIn('data-yp="price">€29<', read("web", "assets", "zt.js"))


class Agents(unittest.TestCase):
    def test_example_opens_from_the_link(self):
        self.assertIn('href="../huispaspoort/?voorbeeld"', read("web", "makelaars", "index.html"))
        self.assertRegex(read("web", "huispaspoort", "pack.js"), r"voorbeeld\|example.*tool\.sample\(\)")

    def test_says_what_it_is_not(self):
        page = read("web", "makelaars", "index.html")
        self.assertIn("geen taxatie en geen bouwkundig rapport", page)


if __name__ == "__main__":
    unittest.main()
