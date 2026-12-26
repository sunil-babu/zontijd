// Makes the example screenshots on /rapport/ ("This is what you get") from the real report page.
// The figures are a real report of the maker's own home (Dec 2026, a year of meter data), typed in
// below; supplier and battery names are swapped for letters and numbers, as on every example.
// Serve a built site first (see pages.yml), then: node tools/rapport_shots.js http://localhost:8811
// Writes web/rapport/img/<part>-<nl|en>.webp (Pillow converts the PNG).
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const base = process.argv[2] || 'http://localhost:8811';
const out = 'web/rapport/img';
fs.mkdirSync(out, { recursive: true });

// ---- the real report (names left out) ----
const K = { f3: ['vast 3 jaar', 'fixed 3 yr'], f1: ['vast 1 jaar', 'fixed 1 yr'], dyn: ['dynamisch', 'dynamic'] };
const CONTRACTS = [ // supplier, kind, power, gas, fixed fees, a year
  ['A', 'f3', 1568, 893, 168, 2629], ['B', 'dyn', 1609, 895, 144, 2647], ['C', 'dyn', 1624, 904, 150, 2678],
  ['D', 'dyn', 1704, 903, 84, 2691], ['E', 'dyn', 1649, 904, 174, 2727], ['F', 'dyn', 1682, 904, 156, 2741]];
const NOW = ['G', 'f1', 1721, 976, 168, 2865];
const BATTERIES = [ // name nl/en, price, brings a year, pays back
  [['Batterij 1', 'Battery 1'], 1150, 224, 5.1], [['Batterij 2', 'Battery 2'], 1095, 167, 6.6],
  [['2× Batterij 2', '2× Battery 2'], 2190, 236, 9.3], [['Batterij 3 (vast)', 'Battery 3 (installed)'], 3700, 222, 16.7],
  [['Batterij 4 (vast)', 'Battery 4 (installed)'], 5399, 291, 18.6], [['Batterij 5 (vast)', 'Battery 5 (installed)'], 5426, 243, 22.3]];
const GAS = [['D', 'dyn', 1.601, 945], ['H', 'dyn', 1.582, 964], ['B', 'dyn', 1.586, 966], ['F', 'dyn', 1.602, 975], ['A', 'f3', 1.583, 977]];
const GAS_NOW = [1.731, 1060];
const HEAT = [[['Hybride warmtepomp', 'Hybrid heat pump'], 2995, 177, 16.9], [['Volledig elektrisch', 'All-electric'], 10255, 472, 21.7]];

function parts(L) {
  const nl = L === 'nl', T = (a, b) => (nl ? a : b);
  const eur = (v, d = 0) => '€' + v.toLocaleString(nl ? 'nl-NL' : 'en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
  const num = v => v.toLocaleString(nl ? 'nl-NL' : 'en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const name = (s, k) => T('Leverancier ', 'Supplier ') + s + ' ' + K[k][nl ? 0 : 1];
  const note = t => `<p class="hint" style="margin-top:10px">${t}</p>`;
  const yr = T('/jr', '/yr'), yrs = T(' jr', ' yrs');
  const c0 = CONTRACTS[0];
  const contract = `<p><b>${name(c0[0], c0[1])}</b> ${T('is voor jou het goedkoopst in 2027', 'is cheapest for you in 2027')}: ${eur(c0[5])} ${T('per jaar', 'a year')}, ${eur(NOW[5] - c0[5])} ${T('minder dan', 'less than')} ${name(NOW[0], NOW[1])}.</p>
<p>${T('Welkomstkorting in het eerste jaar', 'Welcome discount in the first year')}: ${eur(192)} ${T('(verandert vaak, check bij de leverancier)', '(changes often, check with the supplier)')}.</p>
<div class="tabwrap"><table class="tab"><thead><tr><th>Contract</th><th class="n">${T('Stroom', 'Power')}</th><th class="n">Gas</th><th class="n sm-hide">${T('Vaste kosten', 'Fixed fees')}</th><th class="n">${T('Per jaar', 'A year')}</th></tr></thead><tbody>
${CONTRACTS.map((c, i) => `<tr class="${i ? '' : 'me'}"><td>${name(c[0], c[1])}</td><td class="n">${eur(c[2])}</td><td class="n">${eur(c[3])}</td><td class="n sm-hide">${eur(c[4])}</td><td class="n">${eur(c[5])}</td></tr>`).join('')}
<tr class="cur"><td>${T('Nu', 'Now')}: ${name(NOW[0], NOW[1])}</td><td class="n">${eur(NOW[2])}</td><td class="n">${eur(NOW[3])}</td><td class="n sm-hide">${eur(NOW[4])}</td><td class="n">${eur(NOW[5])}</td></tr></tbody></table></div>
${note(T('Prijzen van 9 dec 2026, incl. btw, energiebelasting 2027 en terugleverkosten. Netbeheer en belastingkorting zijn weggelaten: die zijn overal gelijk.', 'Prices from 9 Dec 2026, incl. VAT, 2027 energy tax and feed-in fees. Grid costs and the tax refund are left out: they are the same everywhere.'))}`;
  const b0 = BATTERIES[0];
  const battery = `<p>${T('Beste keuze', 'Best choice')}: <b>${b0[0][nl ? 0 : 1]}</b> (${T('4,6', '4.6')} kWh) ${T('met', 'with')} ${name(c0[0], c0[1])}. ${T('Die levert', 'It brings')} ${eur(b0[2])} ${T('per jaar op tegenover het beste contract zonder batterij, en is in ongeveer', 'a year compared with the best contract without a battery, and pays back in about')} ${num(b0[3])} ${T('jaar terugverdiend (levensduur ~10 jaar)', 'years (life ~10 years)')}.</p>
<div class="tabwrap"><table class="tab"><thead><tr><th>${T('Batterij', 'Battery')}</th><th class="n">${T('Prijs', 'Price')}</th><th class="n">${T('Levert op', 'Brings')}</th><th class="n">${T('Terug in', 'Pays back')}</th></tr></thead><tbody>
${BATTERIES.map((b, i) => `<tr class="${i ? '' : 'me'}"><td>${b[0][nl ? 0 : 1]}</td><td class="n">${eur(b[1])}</td><td class="n">${eur(b[2])}${yr}</td><td class="n">${num(b[3])}${yrs}</td></tr>`).join('')}</tbody></table></div>
${note(T('Elk uur van je jaar opnieuw afgespeeld met de batterij: zon opslaan in plaats van terug leveren. Prijzen van dec 2026, vaste batterijen incl. installatie.', 'Every hour of your year replayed with the battery: storing sun instead of sending it back. Prices from Dec 2026, installed batteries incl. installation.'))}`;
  const g0 = GAS[0];
  const gas = `<p>${T('Je betaalt nu', 'You now pay')} ${eur(GAS_NOW[0], 3)} ${T('per m³. Het goedkoopste gas is', 'per m³. The cheapest gas is')} <b>${name(g0[0], g0[1])}</b> ${T('voor', 'at')} ${eur(g0[2], 3)} ${T('per m³: op je 564 m³ is dat', 'per m³: on your 564 m³ that is')} ${eur(73)} ${T('per jaar minder', 'a year less')}.</p>
<p>${T('Stroom en gas mogen bij verschillende leveranciers. Neem je stroom van', 'Power and gas may come from different suppliers. Take power from')} ${name(c0[0], c0[1])} ${T('en je gas van', 'and gas from')} ${name(g0[0], g0[1])}${T(', dan scheelt dat nog', ' to save another')} ${eur(32)} ${T('per jaar extra (incl. vaste kosten)', 'a year (incl. fixed fees)')}.</p>
<div class="tabwrap"><table class="tab"><thead><tr><th>Gas</th><th class="n">${T('Per m³', 'Per m³')}</th><th class="n">${T('Per jaar', 'A year')}</th></tr></thead><tbody>
${GAS.map((g, i) => `<tr class="${i ? '' : 'me'}"><td>${name(g[0], g[1])}</td><td class="n">${eur(g[2], 3)}</td><td class="n">${eur(g[3])}</td></tr>`).join('')}
<tr class="cur"><td>${T('Nu', 'Now')}</td><td class="n">${eur(GAS_NOW[0], 3)}</td><td class="n">${eur(GAS_NOW[1])}</td></tr></tbody></table></div>
${note(T('Prijzen van 9 dec 2026, incl. energiebelasting en btw; per jaar incl. vaste leveringskosten gas.', 'Prices from 9 Dec 2026, incl. energy tax and VAT; a year incl. fixed gas supply fees.'))}`;
  const heat = `<p>${T('Bij jouw gasverbruik en prijzen verdient geen warmtepomp zich binnen zijn levensduur terug. Gaat je cv-ketel binnenkort stuk? Kijk dan opnieuw: dan telt alleen de meerprijs.', 'At your gas use and prices no heat pump pays back within its life. Is your boiler about to break? Look again then: only the extra cost counts.')}</p>
<div class="tabwrap"><table class="tab"><thead><tr><th>${T('Keuze', 'Option')}</th><th class="n">${T('Na subsidie', 'After subsidy')}</th><th class="n">${T('Bespaart', 'Saves')}</th><th class="n">${T('Terug in', 'Pays back')}</th></tr></thead><tbody>
${HEAT.map(h => `<tr><td>${h[0][nl ? 0 : 1]} <span class="badge no">${T('Loont niet', "Doesn't pay off")}</span></td><td class="n">${eur(h[1])}</td><td class="n">${eur(h[2])}${yr}</td><td class="n">${num(h[3])}${yrs}</td></tr>`).join('')}</tbody></table></div>
${note(T('Gerekend met je 564 m³ gas, gas voor €1,58 per m³ en stroom in de winter voor €0,28 per kWh (zonder salderen). Hybride: ~60% minder gas voor verwarming; volledig elektrisch: geen gas meer. Typische prijzen incl. installatie; ISDE-subsidie 2027.', 'Using your 564 m³ of gas, gas at €1.58 per m³ and winter power at €0.28 per kWh (no net metering). Hybrid: ~60% less gas for heating; all-electric: no gas at all. Typical prices incl. installation; ISDE subsidy 2027.'))}`;
  return { 'p-contract': contract, 'p-battery': battery, 'p-gas': gas, 'p-heat': heat };
}

async function shot(el, name) {
  const png = `/tmp/${name}.png`;
  await el.screenshot({ path: png });
  execFileSync('python3', ['-c', `from PIL import Image; Image.open('${png}').convert('RGB').save('${out}/${name}.webp', quality=80)`]);
}

(async () => {
  const b = await chromium.launch();
  for (const lang of ['nl', 'en']) {
    const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: lang === 'nl' ? 'nl-NL' : 'en-GB' });
    await p.goto(`${base}/rapport/?lang=${lang}`, { waitUntil: 'networkidle' });
    // Render the example year with gas, so every part exists, then put the real figures in.
    await p.evaluate(() => {
      document.querySelector('[data-sample]').click();
    });
    await p.waitForTimeout(1500);
    await p.evaluate((P) => {
      document.querySelectorAll('header.nav,.bar').forEach(e => { e.style.display = 'none'; });
      for (const id in P) {
        const el = document.getElementById(id), h3 = el.querySelector('summary');
        if (id === 'p-battery') h3.querySelector('.badge').outerHTML = '<span class="badge yes">' + (document.documentElement.lang === 'en' ? 'Pays off' : 'Loont') + '</span>';
        el.innerHTML = h3.outerHTML + '<div>' + P[id] + '</div>'; el.open = true;
      }
    }, parts(lang));
    for (const id of ['contract', 'battery', 'gas', 'heat']) await shot(await p.$('#p-' + id), `${id}-${lang}`);
    // The free daily plan, the message everyone gets. It is in English for now, so it stands only on the English page.
    await p.goto(`${base}/plus/?lang=en#berichten`, { waitUntil: 'networkidle' });
    await p.evaluate((lang) => {
      document.querySelectorAll('header.nav,.bar').forEach(e => { e.style.display = 'none'; });
      const ph = document.querySelector('#berichten .phone[data-l="en"]');
      ph.querySelectorAll('.ntf').forEach((n, i) => { if (i) n.remove(); });
      if (lang === 'nl') { ph.querySelector('small').textContent = 'Voorbeeld'; ph.querySelector('.tag').textContent = 'Gratis'; }
    }, lang);
    await shot(await p.$('#berichten .phone[data-l="en"]'), `alert-${lang}`);
    await p.close();
  }
  await b.close();
})();
