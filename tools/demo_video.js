// Makes the 30-second demo video on the home page (web/assets/video/demo-<nl|en>-<wide|tall>.mp4 + poster .jpg).
// Everything on screen is the real site with its own made-up examples. Serve a built site first
// The video on the site shows the pages of before 25 Dec 2026. Since then each page has three steps, so check
// the selectors in SCENES (click, from, css) before making a new one.
// (the steps of .github/workflows/pages.yml, in /tmp/site), then:
//   python3 -m http.server 8811 -d /tmp/site
//   node tools/demo_video.js http://localhost:8811              all four videos (needs ffmpeg)
//   node tools/demo_video.js http://localhost:8811 nl-wide      one video
//   node tools/demo_video.js http://localhost:8811 nl-wide 12.5 one still at 12.5 s, in /tmp/demo-video/
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { seed } = require('./example_home');

const base = process.argv[2] || 'http://localhost:8811', only = process.argv[3], still = process.argv[4];
const out = path.join(__dirname, '..', 'web', 'assets', 'video'), tmp = '/tmp/demo-video';
const TODAY = new Date('2027-01-14T11:00:00');   // a Thursday after 1 January, so the video shows the 2027 rules and subsidies
const FPS = 30, INTRO = 2.8, SCENE = 3.45, END = 3.05, FADE = 0.55, TOTAL = INTRO + 7 * SCENE + END;   // 30 s
const SIZE = { wide: [1920, 1080], tall: [1080, 1350] };

// A made-up streak: four full weeks, and Monday to Wednesday of this one.
const STREAK = {};
for (const d of ['12-14', '12-15', '12-17', '12-21', '12-22', '12-24', '12-28', '12-30', '12-31']) STREAK['2026-' + d] = 0.12;
for (const d of ['01-04', '01-06', '01-08', '01-11', '01-12', '01-13']) STREAK['2027-' + d] = 0.12;

// from + h: the part of the page on screen, h px down from the top of `from`; the video glides down it slowly.
// css: leaves out blocks that count down to a date, name a brand or make the scene too busy.
const SCENES = [
  { id: 'contract', url: '/contract/', click: '#sample', from: '#free', css: '.leak{display:none!important}', h: 580,
    nl: ['Past je energiecontract bij jou?', 'Upload je jaarafrekening en zie wat je kunt besparen.', 'Gratis'],
    en: ['Does your energy contract fit you?', 'Upload your yearly bill and see what a better one saves.', 'Free'] },
  { id: 'rekening', url: '/rekening/', click: '#sample', from: '#out', h: 610,
    nl: ['Betaal je genoeg per maand?', 'De Rekeningwacht laat nu al zien waar je op uitkomt.', 'Eerste check gratis'],
    en: ['Do you pay enough a month?', 'Bill Guard shows where you will end up, ahead of time.', 'First check free'] },
  { id: 'vandaag', url: '/vandaag/', store: { 'zt-today': { kind: 'dynamic', have: ['dish', 'wash'], done: STREAK } }, from: '#tip', css: '#tip p{display:none!important}', h: 580,
    nl: ['Elke dag één kleine tip', 'Haalbaar, in een minuut. En je bouwt een reeks op.', 'Gratis'],
    en: ['One small tip a day', 'Doable, in a minute. And you build a streak.', 'Free'] },
  { id: 'jaar', url: '/jaar/', from: '#card', h: 520,
    nl: ['Jouw energiejaar op één kaart', 'Vergelijk je huis met huizen zoals dat van jou.', 'Gratis'],
    en: ['Your energy year on one card', 'See your home next to homes like yours.', 'Free'] },
  { id: 'check', url: '/check/', from: '#r-hybrid', css: '#res>:not(#r-hybrid):not(#r-battery){display:none!important}', h: 620,
    nl: ['Loont een warmtepomp of batterij?', 'Zie wat het bespaart en wanneer het is terugverdiend.', 'Gratis'],
    en: ['Is a heat pump or battery worth it?', 'See what it saves and when it has paid for itself.', 'Free'] },
  { id: 'apparaten', url: '/apparaten/', seed: true, from: '#scorebox', css: '#shots{display:none}#score{padding-bottom:0}#have>.band:first-child{margin-top:26px!important;padding-top:0;border:0}', h: 640,
    nl: ['Vergeet nooit meer een garantie', 'Al je apparaten, papieren en onderhoud bij elkaar.', 'Gratis'],
    en: ['Never forget a warranty again', 'All your devices, papers and services in one place.', 'Free'] },
  { id: 'demo', url: '/demo/', from: '#from', h: 700,
    nl: ['Stroom, auto en gas live in beeld', 'Met een slimme-meterlezer en een oude telefoon of Pi.', 'Plus Live · vanaf 1 maart 2027'],
    en: ['Power, car and gas, live', 'With a smart meter reader and an old phone or Pi.', 'Plus Live · from 1 March 2027'] },
];
const TEXT = {
  nl: { tag: 'Voorbeeld · verzonnen gegevens', intro: 'Grip op energie en techniek in je huis.', sub: 'Dit is ZonTijd, in 30 seconden.', go: 'Begin gratis', noacc: 'Geen account nodig', also: ['2027-rapport', 'Gratis dagtips', 'Garantieclaim', 'Huispaspoort'], alsoT: 'Ook op zontijd.nl' },
  en: { tag: 'Example · made-up data', intro: 'Get a grip on the energy and devices in your home.', sub: 'This is ZonTijd, in 30 seconds.', go: 'Start free', noacc: 'No account needed', also: ['2027 report', 'Free daily tips', 'Warranty claim', 'House passport'], alsoT: 'Also on zontijd.nl' },
};

// 1 · photograph the part of each page that a scene shows
async function capture(b, lang) {
  await Promise.all(SCENES.map(async s => {
    const ctx = await b.newContext({ viewport: { width: 400, height: 900 }, deviceScaleFactor: 2.4, locale: lang === 'nl' ? 'nl-NL' : 'en-GB', timezoneId: 'Europe/Amsterdam', colorScheme: 'light' });
    await ctx.route(u => u.origin !== new URL(base).origin, r => r.abort());   // no visitor counts from here
    const p = await ctx.newPage();
    await p.clock.setFixedTime(TODAY);
    const url = `${base}${s.url}?lang=${lang}&test`;
    await p.goto(url, { waitUntil: 'networkidle' });
    if (s.store) { await p.evaluate(o => { for (const k in o) localStorage.setItem(k, JSON.stringify(o[k])); }, s.store); await p.goto(url, { waitUntil: 'networkidle' }); }
    if (s.seed) { await seed(p, lang); await p.goto(url, { waitUntil: 'networkidle' }); }
    if (s.click) await p.click(s.click);
    await p.waitForTimeout(700);
    await p.addStyleTag({ content: 'header.nav,.bar,.vmsg{display:none!important}*{animation:none!important;transition:none!important}' + (s.css || '') });
    if (s.id === 'demo') await p.evaluate(() => { [...document.querySelectorAll('body *')].find(e => !e.children.length && e.textContent.trim() === 'Week by week').id = 'from'; });
    if (s.id === 'check') await p.evaluate(nm => {   // no brand names in the video; heat pump first
      const bat = document.querySelector('#r-battery'), h = bat.querySelector('h3');
      h.lastChild.textContent = nm; bat.before(document.querySelector('#r-hybrid'));
      document.querySelectorAll('#r-hybrid details,#r-battery details').forEach(d => d.remove());
    }, lang === 'nl' ? 'Thuisbatterij' : 'Home battery');
    const y = await p.evaluate(q => Math.max(0, document.querySelector(q).getBoundingClientRect().top + scrollY - 12), s.from);
    await p.screenshot({ path: `${tmp}/${lang}-${s.id}.png`, fullPage: true, clip: { x: 0, y, width: 400, height: s.h } });
    await ctx.close();
  }));
}

// 2 · the stage: one page that can show any moment t of the video
const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="#f0b437" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4" fill="#f0b437"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
function stage(lang, shape) {
  const [W, H] = SIZE[shape], T = TEXT[lang], wide = shape === 'wide';
  const V = wide
    ? { h1: 84, sub: 38, pill: 27, x: 120, tw: 830, panel: 'left:1050px;top:120px;width:760px;height:840px', big: 112 }
    : { h1: 70, sub: 36, pill: 28, x: 70, tw: 940, panel: 'left:110px;top:500px;width:860px;height:780px', big: 92 };
  const panelW = wide ? 760 : 860, panelH = wide ? 840 : 780;
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><base href="${base}/"><link rel="stylesheet" href="assets/zt.css"><style>
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#15324a;color:#fff;font-family:Manrope,sans-serif}
body::before{content:"";position:absolute;right:-200px;top:-260px;width:1100px;height:1100px;border-radius:50%;background:radial-gradient(closest-side,rgba(240,180,55,.17),transparent)}
.s,.panel,.full{position:absolute;opacity:0;will-change:transform,opacity}
.s{left:${V.x}px;width:${V.tw}px;${wide ? 'top:0;height:1080px;justify-content:center' : 'top:112px;height:370px;justify-content:center'};display:flex;flex-direction:column;align-items:flex-start}
.s h1{font-size:${V.h1}px;line-height:1.08;font-weight:800;letter-spacing:-.03em;margin:${wide ? '30px 0 26px' : '18px 0 16px'};text-wrap:balance}
.s p{font-size:${V.sub}px;line-height:1.4;font-weight:500;margin:0;color:#dfe5ea;text-wrap:pretty}
.pill{font-size:${V.pill}px;font-weight:800;border-radius:99px;padding:.36em .95em;background:rgba(240,180,55,.17);color:#f6c65b}
.panel{${V.panel};border-radius:40px;background:#f8f6f1;overflow:hidden;box-shadow:0 40px 90px -20px rgba(0,0,0,.55)}
.panel img{position:absolute;left:0;top:0;width:${panelW}px;will-change:transform}
.full{inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:0 90px;box-sizing:border-box}
.full svg{width:${wide ? 150 : 140}px;height:${wide ? 150 : 140}px;margin-bottom:34px}
.full h1{font-size:${V.big}px;line-height:1.07;font-weight:800;letter-spacing:-.035em;margin:0 0 30px;max-width:1500px;text-wrap:balance}
.full p{font-size:${wide ? 42 : 40}px;font-weight:600;color:#dfe5ea;margin:0}
.go{background:#f0b437;color:#13213a;font-weight:800;font-size:46px;padding:22px 52px;border-radius:99px;margin-bottom:26px}
.also{display:flex;flex-wrap:wrap;gap:16px;justify-content:center;margin-top:20px}
.also span{font-size:${wide ? 30 : 31}px;font-weight:700;border:2px solid rgba(255,255,255,.28);border-radius:99px;padding:10px 26px}
#tag{position:absolute;${wide ? 'left:120px;bottom:52px' : 'right:70px;top:46px'};font-size:${wide ? 25 : 26}px;font-weight:600;color:#b9c5cf}
#brand{position:absolute;left:${V.x}px;top:${wide ? 52 : 36}px;display:flex;align-items:center;gap:14px;font-size:38px;font-weight:800;opacity:0}
#brand svg{width:52px;height:52px}
#bar{position:absolute;left:0;bottom:0;height:8px;background:#f0b437;width:${W}px;transform-origin:0 0}
</style></head><body>
<div id="brand">${SUN}ZonTijd</div><div id="tag">${T.tag}</div>
<div class="full" id="intro">${SUN}<h1>${T.intro}</h1><p>${T.sub}</p></div>
${SCENES.map(s => `<div class="s" data-s="${s.id}"><span class="pill">${s[lang][2]}</span><h1>${s[lang][0]}</h1><p>${s[lang][1]}</p></div><div class="panel" data-p="${s.id}"><img src="__shot/${lang}-${s.id}.png" data-h="${s.h * panelW / 400}"></div>`).join('')}
<div class="full" id="end">${SUN}<h1 style="color:#f0b437;margin-bottom:26px">zontijd.nl</h1><div class="go">${T.go}</div><p>${T.noacc}</p><p style="margin-top:${wide ? 56 : 80}px;font-size:30px;color:#b9c5cf">${T.alsoT}</p><div class="also">${T.also.map(a => `<span>${a}</span>`).join('')}</div></div>
<div id="bar"></div>
<script>
const FADE=${FADE},INTRO=${INTRO},SCENE=${SCENE},TOTAL=${TOTAL},PH=${panelH};
const io=x=>{x=Math.min(1,Math.max(0,x));return x*x*(3-2*x)};
const seen=(t,a,b,first,last)=>Math.min(first?1:io((t-a)/FADE),last?1:io((b-t)/FADE));
function at(t){
  const $=q=>document.querySelector(q),n=${SCENES.length},end=INTRO+n*SCENE;
  $('#intro').style.opacity=seen(t,0,INTRO,true);
  $('#end').style.opacity=seen(t,end,TOTAL,false,true);
  $('#brand').style.opacity=$('#tag').style.opacity=Math.min(io((t-INTRO+.3)/.6),io((end-t)/.5));
  document.querySelectorAll('.s').forEach((s,i)=>{
    const a=INTRO+i*SCENE,o=seen(t,a,a+SCENE),r=io((t-a)/.9),p=document.querySelectorAll('.panel')[i],img=p.firstChild;
    s.style.opacity=o;
    // the next screen fades in on top of this one, so the picture is never empty
    p.style.opacity=t>a+SCENE+.35&&i<n-1?0:Math.min(io((t-a+.3)/.65),i<n-1?1:io((a+SCENE-t)/FADE));
    s.style.transform='translateY('+(1-r)*26+'px)';if(!i)p.style.transform='translateY('+(1-r)*60+'px)';
    // read the top first, then glide down slowly
    const run=Math.max(0,+img.dataset.h-PH),x=Math.min(1,Math.max(0,(t-a-1.1)/(SCENE-1.5)));
    img.style.transform='translate3d(0,'+(-run*io(x))+'px,0)';
  });
  $('#bar').style.transform='scaleX('+t/TOTAL+')';
}
</script></body></html>`;
}

// 3 · film it frame by frame, straight into ffmpeg
async function film(b, name) {
  const [lang, shape] = name.split('-'), [width, height] = SIZE[shape];
  const ctx = await b.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  await ctx.route('**/__stage', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: stage(lang, shape) }));
  await ctx.route('**/__shot/*', r => r.fulfill({ path: `${tmp}/${r.request().url().split('/').pop()}` }));
  const p = await ctx.newPage();
  await p.goto(`${base}/__stage`, { waitUntil: 'networkidle' });
  await p.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map(i => i.decode())]));
  const grab = async t => { await p.evaluate(t => at(t), t); return p.screenshot({ type: 'jpeg', quality: 92 }); };
  if (still) { for (const t of still.split(',')) fs.writeFileSync(`${tmp}/${name}-${t}.jpg`, await grab(+t)); return ctx.close(); }
  fs.mkdirSync(out, { recursive: true });
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', String(FPS), '-i', '-',
    '-vf', 'scale=in_range=full:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-movflags', '+faststart', `${out}/demo-${name}.mp4`], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((ok, no) => ff.on('close', c => c ? no(new Error('ffmpeg ' + c)) : ok()));
  const frames = Math.round(TOTAL * FPS);
  for (let i = 0; i < frames; i++) if (!ff.stdin.write(await grab(i / FPS))) await new Promise(ok => ff.stdin.once('drain', ok));
  ff.stdin.end(); await done;
  // poster: the title, with room below it for the page's play button
  fs.writeFileSync(`${tmp}/poster-${name}.jpg`, await grab(1));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${tmp}/poster-${name}.jpg`, '-vf', `scale=${shape === 'wide' ? 1280 : 864}:-2`, '-q:v', '5', `${out}/demo-${name}.jpg`]);
  await ctx.close();
}

(async () => {
  fs.mkdirSync(tmp, { recursive: true });
  const names = only ? [only] : ['nl-wide', 'nl-tall', 'en-wide', 'en-tall'];
  const b = await chromium.launch();
  for (const lang of new Set(names.map(n => n.slice(0, 2)))) await capture(b, lang);
  for (const n of names) { const t = Date.now(); await film(b, n); console.log(n, ((Date.now() - t) / 1000).toFixed(0) + ' s'); }
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
