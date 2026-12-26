// Films ZonTijd's real pages (served from a built site) frame by frame. See README.md.
// node film.js <features|agents> <nl|en> <wide|tall> [seconds,seconds]   (with seconds: only stills)
const { chromium } = require('playwright'); const fs = require('fs'); const { spawn } = require('child_process');
const [film, lang, shape, still] = process.argv.slice(2), base = 'http://localhost:8811', D = __dirname, FPS = 30;
const scenes = JSON.parse(fs.readFileSync(D + '/script.json'))[film], time = JSON.parse(fs.readFileSync(`${D}/${film}-${lang}.json`));
const wide = shape === 'wide', [W, H] = wide ? [1920, 1080] : [1080, 1350], nl = lang === 'nl', shots = `${D}/shots`;
const name = `zontijd-${film === 'agents' ? 'makelaars' : 'film'}-${lang}-${shape}`;

// ---- the pages. from: selector at the top of the picture; h: how many page pixels it may scroll through
const P = {
  home: { url: '/', from: 'body', h: 1010 }, contract: { url: '/contract/', h: 700 }, maand: { url: '/rekening/', h: 700 }, jaar: { url: '/rekening/', hash: '#jaar', h: 690 },
  rapport: { url: '/rapport/', h: 640 }, check: { url: '/check/', h: 700 }, garantie: { url: '/garantie/', h: 790 }, apparaten: { url: '/apparaten/', h: 760 },
  oppas: { url: '/oppaskaart/', h: 1130, skip: 1 }, papieren: { url: '/huispaspoort/', h: 560 }, tip: { url: '/vandaag/', from: 'body', h: 620, plain: 1 }, plus: { url: '/plus/', from: 'plus', h: 760, plain: 1 },
  pas1: { url: '/huispaspoort/', from: 'body', h: 620, plain: 1 }, pas2: { url: '/huispaspoort/', step2: 1, h: 600 }, pas3: { url: '/huispaspoort/', from: '#pack', h: 1180, w: 640 }, huischeck: { url: '/huischeck/', h: 660 },
};
async function capture(b, id) {
  const s = P[id], w = s.w || 400, ctx = await b.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 2, locale: nl ? 'nl-NL' : 'en-GB', timezoneId: 'Europe/Amsterdam', colorScheme: 'light', reducedMotion: 'reduce' });
  await ctx.route(u => u.origin !== base, r => r.abort());                         // no visitor counts from here
  const patch = (glob, f) => ctx.route(glob, async r => { const x = await r.fetch(), t = await x.text(), y = f(t); if (y === t) throw new Error('nothing patched in ' + glob); r.fulfill({ response: x, body: y }); });
  if (id === 'rapport') await patch('**/rapport/?**', t => t.replace('open = unlocked || isSample', 'open = unlocked'));   // show what a visitor sees for free, not the paid report
  if (id === 'pas3') await patch('**/huispaspoort/pack.js*', t => t.replace('v[0].brand = "Voorbeeld";', 'v[0].brand = "Merk A"; v[0].model = "Ketel 24"; v[0].serial = "A-000123"; v[1].brand = "Merk B"; v[1].model = "Was 8 kg"; v[1].serial = "B-000456"; v[2].brand = "Merk C"; v[2].model = "Paneel 400"; v[2].serial = "C-000789";'));
  const p = await ctx.newPage(); await p.clock.setFixedTime(new Date('2027-01-14T11:00:00'));
  await p.goto(`${base}${s.url}?lang=${lang}&test${s.hash || ''}`, { waitUntil: 'load' }); await p.waitForTimeout(700);
  if (s.step2) { await p.locator('[data-hand]:visible').first().click(); await p.locator('[data-next]:visible').click(); }
  else if (!s.plain && id !== 'home') await p.locator('[data-sample]:visible').first().click();
  await p.waitForTimeout(900);
  await p.addStyleTag({ content: 'header.nav,.bar,[data-own]{display:none!important}*{animation:none!important;transition:none!important}:focus{outline:0!important}body{padding-top:0!important}.top,.head{padding-top:26px!important}' + (s.skip ? '#res .body>h3,#res ol.do{display:none!important}' : '') });
  if (id === 'check') await p.evaluate(x => { const w = document.createTreeWalker(document.querySelector('#res'), 4); while (w.nextNode()) w.currentNode.nodeValue = w.currentNode.nodeValue.replace(/(Bijvoorbeeld de |For example the )[^.]*?(3\.0|[A-Z]\w+)\. /, x); }, '');   // no brand names
  const y = await p.evaluate(q => { if (q === 'plus') return [...document.querySelectorAll('h2')].find(e => e.offsetParent && /Gratis of Plus|Free or Plus/.test(e.textContent)).getBoundingClientRect().top + scrollY - 18;
    const e = q ? document.querySelector(q) : [...document.querySelectorAll('.step,section')].filter(e => e.offsetParent && e.querySelector('.steps')).pop().querySelector('.top'); return Math.max(0, e.getBoundingClientRect().top + scrollY); }, s.from);
  const full = await p.evaluate(q => q === '#pack' ? document.querySelector(q).getBoundingClientRect().bottom + scrollY : document.documentElement.scrollHeight, s.from);
  await p.screenshot({ path: `${shots}/${lang}-${id}.png`, fullPage: true, clip: { x: 0, y, width: w, height: Math.min(s.h * w / 400, full - y) } });
  let svg = ''; if (id === 'home') { svg = await p.evaluate(() => { const v = [...document.querySelectorAll('svg')].sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0]; return v.outerHTML; }); fs.writeFileSync(`${shots}/house.svg.txt`, svg); }
  await ctx.close();
}
const LOGO = fs.readFileSync('/tmp/site/assets/zt.js', 'utf8').match(/var LOGO = ([\s\S]*?<\/svg>')/)[1]; const logo = eval(LOGO);
const tag = nl ? 'Voorbeeld met verzonnen gegevens. Bedragen zijn schattingen.' : 'Example with made-up data. Amounts are estimates.';

function stage(house) {
  const F = wide ? { x: 110, w: 960, top: 150, bot: 130, h1: 82, sm: 60, lab: 33, px: 1200, py: 64, pw: 610, ph: 952 } : { x: 64, w: 952, top: 112, bot: 0, h1: 64, sm: 46, lab: 31, px: 190, py: 590, pw: 700, ph: 900 };
  const inner = F.pw - 28;
  const words = t => { let n = 0; return t.split('\n').map(l => l.split(' ').map(w => `<span class="w" data-n="${n++}">${w}</span>`).join(' ')).join('<br>'); };
  return `<!doctype html><html><head><meta charset="utf-8"><base href="${base}/"><link rel="stylesheet" href="assets/zt.css"><style>
html,body{margin:0!important;padding:0!important;width:${W}px;height:${H}px;overflow:hidden;background:#ffd257;color:#13213a;font-family:Manrope,sans-serif}
.bg{position:absolute;inset:0;opacity:0}
.s{position:absolute;left:${F.x}px;width:${F.w}px;top:${F.top}px;${wide ? `height:${H - F.top - F.bot}px;justify-content:center` : 'height:460px;justify-content:center'};display:flex;flex-direction:column;opacity:0}
.s h1{font-size:${F.h1}px;line-height:1.1;font-weight:800;letter-spacing:-.03em;margin:0 0 ${wide ? 44 : 28}px;text-wrap:balance}.s.sm h1{font-size:${F.sm}px;line-height:1.18}
.lab{display:flex;align-items:center;gap:20px;font-size:${F.lab}px;font-weight:600;line-height:1.3;margin-top:${wide ? 18 : 12}px}
.lab b{flex:none;font-weight:800;border-radius:99px;padding:.32em .85em;background:#fff}.lab.dark b{background:#13213a;color:#ffd257}
.fon{position:absolute;left:${F.px}px;top:${F.py}px;width:${F.pw}px;height:${F.ph}px;box-sizing:border-box;border:14px solid #13213a;border-radius:64px;background:#fff;overflow:hidden;box-shadow:0 34px 70px -24px rgba(19,33,58,.5);opacity:0}
.fon img{position:absolute;left:0;top:0;width:${inner}px;display:block}
${`.fon.paper{border:0;border-radius:16px;left:${wide?1080:90}px;width:${wide?760:900}px}.fon.paper img{width:100%}`}
.full{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;opacity:0;padding:0 80px;box-sizing:border-box}
.full .h{width:${wide ? 620 : 700}px;margin-bottom:${wide ? 26 : 50}px}.full .h svg{width:100%;height:auto;display:block;overflow:visible}
.full h1{font-size:${wide ? 84 : 74}px;font-weight:800;letter-spacing:-.03em;line-height:1.1;margin:0 0 ${wide ? 30 : 40}px;max-width:1640px}.full.long h1{font-size:${wide ? 72 : 60}px}
.full .go{display:flex;gap:26px;align-items:center;font-size:36px;font-weight:700}.full .go b{background:#13213a;color:#fff;border-radius:99px;padding:20px 46px;font-weight:800}
#brand{position:absolute;left:${F.x}px;top:${wide ? 58 : 38}px;display:flex;align-items:center;gap:16px;font-size:38px;font-weight:800}#brand svg{width:56px;height:56px}
#tag{position:absolute;font-weight:600;font-size:${wide ? 25 : 22}px;${wide ? `left:${F.x}px;bottom:52px` : 'right:64px;top:42px;width:380px;text-align:right;line-height:1.3'}}
</style></head><body>
${scenes.map(s => `<div class="bg" style="background:${s.color}"></div>`).join('')}
<div id="brand">${logo}ZonTijd</div><div id="tag">${tag}</div>
${scenes.map((s, i) => { const [t, l] = s[lang], h1 = `<h1>${words(t)}</h1>`;
    if (s.id === 'end' || s.id === 'house') return `<div class="full scene ${t.length > 36 && s.id === 'end' ? 'long' : ''}" data-i="${i}"><div class="h">${house}</div>${h1}${l.length ? `<div class="go L"><b>${l[0][0]}</b><span>${l[0][1]}</span></div>` : ''}</div>`;
    return `<div class="s scene ${s.small ? 'sm' : ''}" data-i="${i}">${h1}${l.map(x => `<div class="lab L ${/Plus|€/.test(x[0]) ? 'dark' : ''}"><b>${x[0]}</b><span>${x[1]}</span></div>`).join('')}</div>`
      + [s.id, s.id2].filter(Boolean).map((p, k) => `<div class="fon ${p === 'pas3' ? 'paper' : ''}" data-i="${i}" data-k="${k}" data-two="${s.id2 ? 1 : ''}"><img src="__shot/${lang}-${p}.png"></div>`).join(''); }).join('')}
<script>
const T=${JSON.stringify(time.scenes)},TOTAL=${time.total},N=T.length,VIS=${wide ? F.ph - 28 : H - F.py - 14};
const io=x=>{x=Math.min(1,Math.max(0,x));return x*x*(3-2*x)},r=x=>Math.round(x*1000)/1000;
function at(t){let key='';const set=(e,k,v)=>{e.style[k]=v;key+=v+'|'};
  document.querySelectorAll('.bg').forEach((e,i)=>set(e,'opacity',i?r(io((t-T[i].start+.25)/.5)):1));
  document.querySelectorAll('.scene').forEach(e=>{const i=+e.dataset.i,s=T[i],a=t-s.start,o=i===N-1?io(a/.35):Math.min(i?io(a/.35):1,io((s.start+s.len-t)/.3));
    set(e,'opacity',r(o));if(!o)return;const w=[...e.querySelectorAll('.w')],tot=w.reduce((n,x)=>n+x.textContent.length+2,0);let n=0;
    w.forEach(x=>{const p=s.lead-.12+s.voice*.95*n/tot;n+=x.textContent.length+2;const q=t<.2&&i===0?0:io((a-p)/.25);set(x,'opacity',r(q))});
    e.querySelectorAll('.L').forEach((x,k)=>{const q=io((a-s.lead-Math.min(s.voice*.6,2.6)-k*.45)/.4);set(x,'opacity',r(q));set(x,'transform','translateY('+r((1-q)*18)+'px)')})});
  document.querySelectorAll('.fon').forEach(e=>{const i=+e.dataset.i,k=+e.dataset.k,s=T[i],two=e.dataset.two,half=s.start+s.lead+s.voice*.52,b=k?half:s.start,z=two&&!k?half+.35:s.start+s.len;
    const inn=io((t-b)/.55),out=(two&&!k)?(t>z?0:1):io((z-t)/.3),o=Math.min(inn,out);set(e,'opacity',r(o));if(!o)return;
    set(e,'transform','translateY('+r((1-inn)*70)+'px)');const im=e.firstChild,run=Math.max(0,im.offsetHeight-VIS),f=b+(two?.9:1.5),g=(two&&!k?half:s.start+s.len)-.7;
    set(im,'transform','translateY('+r(-run*io((t-f)/(g-f)))+'px)')});
  return key}
</script></body></html>`;
}
(async () => {
  fs.mkdirSync(shots, { recursive: true }); const b = await chromium.launch();
  const ids = [...new Set(['home', ...scenes.flatMap(s => [s.id, s.id2])].filter(x => P[x]))];
  if (!process.env.KEEP) await Promise.all(ids.map(id => capture(b, id)));
  const house = fs.readFileSync(`${shots}/house.svg.txt`, 'utf8'), ctx = await b.newContext({ viewport: { width: W, height: H } });
  await ctx.route('**/__stage', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: stage(house) }));
  await ctx.route('**/__shot/*', r => r.fulfill({ path: `${shots}/${r.request().url().split('/').pop()}` }));
  const p = await ctx.newPage(); await p.goto(`${base}/__stage`, { waitUntil: 'load' });
  await p.addStyleTag({ content: '*{animation:none!important;transition:none!important}' });
  await p.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map(i => i.decode())]));
  const shot = () => p.screenshot({ type: 'jpeg', quality: 93 });
  if (still) { for (const t of still.split(',')) { await p.evaluate(t => at(t), +t); fs.writeFileSync(`${D}/still-${name}-${t}.jpg`, await shot()); } return b.close(); }
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', String(FPS), '-i', '-', '-i', `${D}/${film}-${lang}.wav`, '-vf', 'scale=in_range=full:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-threads', '2', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', `${D}/${name}.mp4`], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((ok, no) => ff.on('close', c => c ? no(new Error('ffmpeg ' + c)) : ok())); let last = '', img, drawn = 0; const t0 = Date.now(), n = Math.round(time.total * FPS);
  for (let i = 0; i < n; i++) { const k = await p.evaluate(t => at(t), i / FPS); if (k !== last) { img = await shot(); last = k; drawn++; } if (!ff.stdin.write(img)) await new Promise(ok => ff.stdin.once('drain', ok)); }
  ff.stdin.end(); await done; console.log(name, n, 'frames,', drawn, 'drawn,', Math.round((Date.now() - t0) / 1000), 's'); await b.close();
})().catch(e => { console.error(e); process.exit(1); });
