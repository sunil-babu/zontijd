// Makes web/assets/share/start.jpg and demo.jpg: the pictures WhatsApp, LinkedIn and others show with a link to
// zontijd.nl and zontijd.nl/demo/. The demo picture shows the real demo page, with its made-up numbers, marked as such.
// Build and serve the site first (python demo.py, then copy web/ into site/ as pages.yml does), then:
//   node tools/share_og.js http://localhost:8811
const { chromium } = require('playwright');
const base = process.argv[2] || 'http://localhost:8811';
const card = (title, sub, right, bg) => `<div style="width:1200px;height:630px;background:${bg};color:#13213a;display:flex;align-items:center;gap:50px;padding:0 0 0 70px;box-sizing:border-box;overflow:hidden;font-family:Manrope">
  <div style="flex:0 0 510px"><div style="font-size:32px;font-weight:800">ZonTijd</div>
  <div style="font-size:68px;line-height:1.06;font-weight:800;letter-spacing:-.03em;margin:22px 0">${title}</div>
  <div style="font-size:30px;line-height:1.4">${sub}</div></div>${right}</div>`;
(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 1200, height: 630 }, locale: 'nl-NL', reducedMotion: 'reduce' });
  const p = await c.newPage();
  await c.route((u) => u.origin !== new URL(base).origin, (r) => r.abort());

  await p.goto(base + '/demo/');
  await p.waitForTimeout(600);
  await p.evaluate(() => {   // no supplier's name in a picture that is shared
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) w.currentNode.data = w.currentNode.data.replace('Vandebron dynamic', 'Dynamic contract');
  });
  const shot = (await p.screenshot({ type: 'png' })).toString('base64');

  await p.goto(base + '/?lang=nl&test');
  await p.waitForTimeout(600);
  await p.evaluate(([html]) => {
    const house = document.querySelector('.housepic').outerHTML;
    document.body.innerHTML = html.replace('HOUSE', house); document.body.style.cssText = 'margin:0;padding:0';
  }, [card('Wat kost 2027 jou precies?', 'Salderen stopt. Zie wat dat jou kost. De eerste uitkomst is gratis.', '<div style="flex:0 0 520px">HOUSE</div>', '#ffd257')]);
  await p.waitForTimeout(300);
  await p.screenshot({ path: 'web/assets/share/start.jpg', type: 'jpeg', quality: 86 });

  await p.evaluate((html) => { document.body.innerHTML = html; }, card('One home, hour by hour', 'A demo with made-up numbers',
    `<img src="data:image/png;base64,${shot}" style="height:500px;border-radius:22px;box-shadow:0 24px 60px -18px rgba(19,33,58,.45)">`, '#c5ebe2'));
  await p.waitForTimeout(400);
  await p.screenshot({ path: 'web/assets/share/demo.jpg', type: 'jpeg', quality: 86 });
  await b.close();
})();
