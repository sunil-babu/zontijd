"""The start page leads with 2027, the business details of the seller, and the pictures shown with a shared link."""

import json
import os
import re
import shutil
import struct
import subprocess
import unittest
from datetime import datetime

import demo
import zontijd as z

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


def jpeg_size(path):
    with open(path, "rb") as fh:
        data = fh.read()
    at = 2
    while at < len(data):
        marker, length = data[at + 1], struct.unpack(">H", data[at + 2:at + 4])[0]
        if marker in (0xC0, 0xC1, 0xC2):
            high, wide = struct.unpack(">HH", data[at + 5:at + 9])
            return wide, high
        at += 2 + length
    raise ValueError("not a JPEG: " + path)


class Start(unittest.TestCase):
    def test_2027_comes_first_on_a_dark_blue_card(self):
        html = read("web", "index.html")
        first = re.search(r'<ul class="rows pick">\s*<li([^>]*)><a href="([^"]+)">', html)
        self.assertEqual((' class="y2027"', "rapport/"), first.groups())
        self.assertIn(".pick .y2027>a{background:var(--ink)", html)
        self.assertRegex(read("web", "assets", "zt.css"), r"--ink:\s*#13213a")
        self.assertIn("Begin met 2027.", html)
        self.assertIn("Start with 2027.", html)


class Business(unittest.TestCase):
    JS = """
const { chromium } = require('playwright'), fs = require('fs');
(async () => {
  const b = await chromium.launch(), out = {}, root = process.argv[1];
  for (const [key, name, kvk] of [['empty', '', ''], ['half', 'Voorbeeld', ''], ['full', 'Voorbeeld', '12345678']]) {
    const p = await b.newPage({ viewport: { width: 360, height: 740 }, locale: 'nl-NL' });
    await p.route('**/*', (r) => {
      const u = new URL(r.request().url());
      if (u.origin !== 'http://site.test') return r.abort();
      const f = root + '/web' + u.pathname + (u.pathname.endsWith('/') ? 'index.html' : '');
      if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
      if (f.endsWith('/zt.js')) return r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8').replace(/var BUSINESS = .*/, 'var BUSINESS = ' + JSON.stringify({ name, kvk }) + ';') });
      return r.fulfill({ path: f });
    });
    await p.goto('http://site.test/voorwaarden/?lang=nl&test');
    out[key] = await p.evaluate(() => ({
      foot: document.querySelector('.foot').innerText, wide: document.documentElement.scrollWidth,
      seen: [...document.querySelectorAll('[data-business]')].filter((e) => e.offsetParent).map((e) => e.innerText) }));
    await p.close();
  }
  console.log(JSON.stringify(out)); await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
"""

    def test_name_and_number_are_both_filled_in_or_both_empty(self):
        name, kvk = re.search(r'var BUSINESS = \{ name: "([^"]*)", kvk: "([^"]*)" \};', read("web", "assets", "zt.js")).groups()
        self.assertEqual(bool(name), bool(kvk))
        self.assertRegex(kvk, r"^(\d{8})?$")
        self.assertEqual(2, read("web", "voorwaarden", "index.html").count("<p data-business hidden></p>"))

    def test_shown_only_when_complete(self):
        env = dict(os.environ)
        if not shutil.which("node") or subprocess.run(["node", "-e", "require('playwright')"], capture_output=True, env=env).returncode:
            self.skipTest("needs node and Playwright")
        run = subprocess.run(["node", "-e", self.JS, ROOT], capture_output=True, text=True, timeout=120, env=env)
        self.assertEqual(0, run.returncode, run.stderr)
        got = json.loads(run.stdout)
        for key in ("empty", "half"):
            self.assertNotIn("KVK", got[key]["foot"])
            self.assertEqual([], got[key]["seen"])
        self.assertIn("Voorbeeld · KVK-nummer 12345678", got["full"]["foot"])
        self.assertEqual(["Voorbeeld · KVK-nummer 12345678"], got["full"]["seen"])
        self.assertLessEqual(got["full"]["wide"], 360)


class SharePictures(unittest.TestCase):
    def check(self, html, picture):
        tags = dict(re.findall(r"""<meta (?:property|name)=["']((?:og|twitter):[^"']+)["'] content=["']([^"']+)["']>""", html))
        self.assertEqual("https://zontijd.nl/assets/share/" + picture, tags["og:image"])
        self.assertEqual("summary_large_image", tags["twitter:card"])
        self.assertTrue(tags["og:title"] and tags["og:description"])
        path = os.path.join(ROOT, "web", "assets", "share", picture)   # pages.yml publishes all of web/assets
        self.assertEqual((int(tags["og:image:width"]), int(tags["og:image:height"])), jpeg_size(path))
        self.assertLess(os.path.getsize(path), 300_000)   # WhatsApp skips large pictures

    def test_start_page(self):
        self.check(read("web", "index.html"), "start.jpg")

    def test_demo_page(self):
        html = demo.make_demo(datetime(2026, 12, 26, 12, tzinfo=z.TZ))
        self.check(html, "demo.jpg")
        self.assertIn("noindex", html)


if __name__ == "__main__":
    unittest.main()
