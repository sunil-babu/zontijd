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

// ---- the example home (made up) ----
const F = (kind, name, added) => ({ kind, name: `${added.replace(/-/g, '')}-101500-${kind}-${name}`, added });
const DEVICES = [
  { id: 'a1b2c3d4', category: 'boiler', name: ['CV-ketel', 'Boiler'], brand: 'Intergas', model: 'HRE 28/24', installed: '2023-11-10',
    seller: 'Installateur A', warranty_years: '5', service_months: '12', last_service: '2025-11-10',
    history: [{ date: '2024-11-12', kind: 'service', what: '' }, { date: '2025-11-10', kind: 'service', what: '' }],
    files: [F('plate', 'plate.jpg', '2026-12-17'), F('invoice', 'invoice.jpg', '2026-12-17'), F('report', 'report.pdf', '2026-12-17')] },
  { id: 'b2c3d4e5', category: 'ventilation', name: ['Ventilatie', 'Ventilation'], brand: 'Zehnder', model: 'ComfoAir Q350', installed: '2021-06-03',
    seller: 'Installateur A', last_service: '2025-06-12', history: [{ date: '2026-06-20', kind: 'filters', what: '' }],
    files: [F('plate', 'plate.jpg', '2026-12-17'), F('manual', 'manual.pdf', '2026-12-17')] },
  { id: 'c3d4e5f6', category: 'dishwasher', name: ['Vaatwasser', 'Dishwasher'], brand: 'Bosch', model: 'Serie 6', bought: '2025-02-20',
    seller: 'Winkel B', files: [F('invoice', 'invoice.jpg', '2026-12-17')] },
  { id: 'd4e5f6a7', category: 'solar_inverter', name: ['Omvormers', 'Inverters'], brand: 'Enphase', model: 'IQ8', installed: '2022-04-14',
    seller: 'Installateur C', files: [F('plate', 'plate.jpg', '2026-12-17'), F('warranty', 'warranty.pdf', '2026-12-17')] },
  { id: 'e5f6a7b8', category: 'ev_charger', name: ['Laadpaal', 'EV charger'], brand: 'Zaptec', model: 'Go', installed: '2024-03-02',
    seller: 'Installateur C', files: [F('invoice', 'invoice.jpg', '2026-12-17')] },
  { id: 'f6a7b8c9', category: 'washer', name: ['Wasmachine', 'Washing machine'], brand: 'Miele', model: 'W1', bought: '2019-05-11',
    seller: 'Winkel B', files: [F('invoice', 'invoice.jpg', '2026-12-17'), F('plate', 'plate.jpg', '2026-12-17')] },
];
// filters: the vault reads the last filter change from history
const YOU = { name: 'Sam Jansen', phone: '06 12345678' };
const HOUSE = { name: 'Thuis', address: 'Voorbeeldstraat 1', postcode: '1234 AB' };

async function seed(p, lang) {
  await p.evaluate(async ({ devs, lang, you, house }) => {
    // Draw a pretend type plate or invoice, so the thumbnails look like the real thing.
    function paper(kind, seed) {
      const c = document.createElement('canvas'); c.width = 360; c.height = 360; const g = c.getContext('2d');
      if (kind === 'plate') {
        g.fillStyle = '#c9ccd1'; g.fillRect(0, 0, 360, 360);
        g.fillStyle = '#eef0f2'; g.fillRect(30, 60, 300, 240);
        g.fillStyle = '#2a2f38'; g.fillRect(30, 60, 300, 44);
        g.fillStyle = '#9aa1ab'; for (let i = 0; i < 7; i++) g.fillRect(48, 124 + i * 22, 120 + ((seed * 37 + i * 53) % 140), 8);
        g.fillStyle = '#2a2f38'; for (let i = 0; i < 40; i++) g.fillRect(200 + i * 3, 262, (i * seed) % 3 ? 1 : 2, 24);
      } else {
        g.fillStyle = '#dcd6cb'; g.fillRect(0, 0, 360, 360);
        g.save(); g.translate(180, 180); g.rotate(-0.06); g.fillStyle = '#fbfaf7'; g.fillRect(-130, -170, 260, 340);
        g.fillStyle = '#e0742b'; g.fillRect(-110, -148, 70, 18);
        g.fillStyle = '#b5b0a6'; for (let i = 0; i < 10; i++) g.fillRect(-110, -100 + i * 22, 90 + ((seed * 29 + i * 41) % 130), 7);
        g.fillStyle = '#5d6574'; g.fillRect(30, 140, 80, 10); g.restore();
      }
      return new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.8));
    }
    const db = await new Promise((ok, no) => { const r = indexedDB.open('zontijd-vault', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('files'); };
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    const put = (s, k, v) => new Promise((ok, no) => { const t = db.transaction(s, 'readwrite'); t.objectStore(s).put(v, k); t.oncomplete = ok; t.onerror = no; });
    const L = lang === 'en' ? 1 : 0;
    const devices = devs.map(d => Object.assign({ key: '', source: 'you' }, d, { name: d.name[L] }));
    await put('kv', 'vault', { devices, house });
    await put('kv', 'meta', { you, backup: '2026-12-17' });
    let n = 1;
    for (const d of devices) for (const f of d.files) {
      const blob = /\.pdf$/.test(f.name) ? new Blob(['%PDF-1.4\n% example\n'.padEnd(46000 + n * 7300, ' ')], { type: 'application/pdf' }) : await paper(f.kind, n);
      await put('files', d.id + '/' + f.name, blob); n++;
    }
    db.close();
  }, { devs: DEVICES, lang, you: YOU, house: HOUSE });
}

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
