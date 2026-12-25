// Makes web/huischeck/og.jpg: the picture WhatsApp and others show with a link to zontijd.nl/huischeck/.
// It shows the page's own made-up example, marked as one. The year on it is the year of the check: make it again each November.
// Serve web/ first, then:  node tools/huischeck_og.js http://localhost:8811
const { chromium } = require('playwright');
const base = process.argv[2] || 'http://localhost:8811';
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1200, height: 630 }, locale: 'nl-NL' });
  await p.goto(base + '/huischeck/?lang=nl&test');
  await p.waitForTimeout(800);
  await p.evaluate(() => {
    const src = document.getElementById('card').toDataURL(), year = document.querySelector('[data-year]').textContent;
    document.body.innerHTML = `<div style="width:1200px;height:630px;background:#f8f6f1;color:#13213a;display:flex;align-items:center;gap:60px;padding:0 70px;overflow:hidden;font-family:Manrope">
      <div style="flex:1"><div style="font-size:30px;font-weight:800">ZonTijd</div>
      <div style="font-size:64px;line-height:1.08;font-weight:800;letter-spacing:-.03em;margin:22px 0">Is jouw huis klaar voor ${year}?</div>
      <div style="font-size:29px;line-height:1.4;color:#5d6574">12 punten, ongeveer 15 minuten.<br>Een zelfcheck, gratis, zonder account.</div></div>
      <img src="${src}" style="height:560px;border-radius:26px;box-shadow:0 24px 60px -18px rgba(19,33,58,.45)"></div>`;
  });
  await p.waitForTimeout(400);
  await p.screenshot({ path: 'web/huischeck/og.jpg', type: 'jpeg', quality: 86 });
  await b.close();
})();
