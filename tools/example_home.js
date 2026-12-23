// The made-up example home, shared by apparaten_shots.js and demo_video.js.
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

module.exports = { seed };
