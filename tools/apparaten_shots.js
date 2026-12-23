// Makes the example screenshots on /apparaten/ ("This is what you get") from the real vault page.
// The vault below is MADE UP: no real model or serial numbers, sellers, installers, prices or
// addresses, and the "photos" of type plates and invoices are drawn here, not real papers.
// Serve web/ (or a built site/) first, e.g. python3 -m http.server 8811 -d web, then:
//   node tools/apparaten_shots.js http://localhost:8811
// Writes web/apparaten/img/<part>-<nl|en>[-dark].webp (Pillow converts the PNG).
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const base = process.argv[2] || 'http://localhost:8811';
const out = 'web/apparaten/img';
fs.mkdirSync(out, { recursive: true });
const TODAY = new Date('2026-12-17T11:00:00');

const { seed } = require('./example_home');

async function shot(el, name) {
  const png = `/tmp/${name}.png`;
  await el.screenshot({ path: png });
  execFileSync('python3', ['-c', `from PIL import Image; Image.open('${png}').convert('RGB').save('${out}/${name}.webp', quality=80)`]);
}

(async () => {
  const b = await chromium.launch();
  for (const dark of [false, true]) for (const lang of ['nl', 'en']) {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: lang === 'nl' ? 'nl-NL' : 'en-GB', colorScheme: dark ? 'dark' : 'light' });
    const p = await ctx.newPage();
    await p.clock.setFixedTime(TODAY);
    const url = `${base}/apparaten/?lang=${lang}`;
    await p.goto(url, { waitUntil: 'networkidle' });
    await seed(p, lang);
    await p.goto(url, { waitUntil: 'networkidle' });
    await p.waitForSelector('#d-a1b2c3d4');
    await p.waitForTimeout(600);
    const tidy = () => p.evaluate(() => {
      document.querySelector('header.nav').style.display = 'none';
      document.querySelectorAll('.vmsg').forEach(e => { e.hidden = true; });
    });
    await tidy();
    const sfx = `-${lang}${dark ? '-dark' : ''}`;
    // 1 · coming up: the list plus the calendar card under it
    await p.evaluate(() => {
      const box = document.createElement('div'); box.id = 'shotbox'; box.style.cssText = 'display:flex;flex-direction:column;gap:14px;padding:6px 4px';
      const sec = document.querySelector('#coming').closest('section'), tools = sec.querySelector('.tools');
      sec.prepend(box); box.append(...sec.querySelectorAll('h2.sec'), document.querySelector('#coming').closest('.card'), tools);
      tools.style.cssText = 'margin:0;grid-template-columns:minmax(0,1fr)'; [...tools.children].slice(1).forEach(c => { c.style.display = 'none'; });
      document.querySelector('#missing').hidden = true;
      box.querySelectorAll('h2.sec').forEach(x => { x.style.margin = '0'; });
    });
    await shot(await p.$('#shotbox'), 'coming' + sfx);
    // 2 · boiler card with service due, 3 · ventilation with the filter nudge, 4 · washing machine (warranty over)
    for (const [id, name] of [['a1b2c3d4', 'boiler'], ['b2c3d4e5', 'ventilation'], ['f6a7b8c9', 'washer']]) {
      await p.evaluate(id => { document.querySelectorAll('#d-' + id + ' details').forEach(d => { d.style.display = 'none'; }); }, id);
      await shot(await p.$('#d-' + id), name + sfx);
    }
    // 5 · the ready-made email to the installer
    await p.click('#d-a1b2c3d4 [data-book]');
    await p.waitForSelector('[data-bkpanel="a1b2c3d4"]');
    await p.fill('[data-bkpanel="a1b2c3d4"] [data-bk="dates"]', lang === 'nl' ? 'di 5 jan ochtend, do 7 jan' : 'Tue 5 Jan morning, Thu 7 Jan');
    await p.waitForTimeout(300);
    await tidy();
    await p.evaluate(() => { const t = document.querySelector('[data-bkpanel="a1b2c3d4"] textarea'); t.style.height = (t.scrollHeight + 4) + 'px'; });
    await shot(await p.$('[data-bkpanel="a1b2c3d4"]'), 'email' + sfx);
    await ctx.close();
  }
  await b.close();
})();
