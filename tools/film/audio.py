"""Voice + music for one film. python audio.py <features|agents> <nl|en> -> <film>-<lang>.wav and .json (when each scene starts)."""
import sys, json, re, wave, subprocess, os, numpy as np, music
film, lang = sys.argv[1:]; SR = music.SR
S = [s for s in json.load(open('script.json'))[film]]
LEAD, tl, t, clips = .55, [], 0, []
for i, s in enumerate(S):
    text, labels = s[lang]; p = f'takes/{film}-{lang}-{i}.wav'   # from takes.py
    with wave.open(p) as w: a = np.frombuffer(w.readframes(w.getnframes()), '<i2').astype(np.float32) / 32768; sr = w.getframerate()
    k = np.flatnonzero(abs(a) > .012); a = a[max(0, k[0] - 400):k[-1] + 1500]; d = len(a) / sr
    a = np.interp(np.arange(int(d * SR)) / SR, np.arange(len(a)) / sr, a); a *= .1 / np.sqrt((a[abs(a) > .02] ** 2).mean())
    n = max(5.9 if len(labels) > 1 else 5.1, LEAD + d + 1.3) + (.9 if s.get('id2') else 0) + (1.4 if s['id'] == 'end' else 0) + (1.2 if s['id'] == 'pas3' else 0)
    clips.append((t + LEAD, a)); tl.append(dict(start=round(t, 3), len=round(n, 3), lead=LEAD, voice=round(d, 3))); t += n
total = t; m = music.compose(total); v = np.zeros(len(m)); duck = np.ones(len(m)); T = np.arange(len(m)) / SR
for at, a in clips:
    i = int(at * SR); v[i:i + len(a)] += a; e = at + len(a) / SR
    duck = np.minimum(duck, 1 - .55 * np.clip((T - at + .35) / .35, 0, 1) * np.clip((e + .7 - T) / .7, 0, 1))
y = m * (duck * .42)[:, None] + v[:, None] * 1.5
music.save('raw.%s-%s.wav' % (film, lang), y / max(1, abs(y).max() / .95))
json.dump(dict(total=round(total, 3), scenes=tl), open(f'{film}-{lang}.json', 'w'))
o = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', f'raw.{film}-{lang}.wav', '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], capture_output=True, text=True).stderr
I = float(json.loads(o[o.rindex('{'):])['input_i'])
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', f'raw.{film}-{lang}.wav', '-af', f'volume={-16 - I}dB,alimiter=limit=.84:level=false', '-ar', '44100', f'{film}-{lang}.wav'], check=True)
print(film, lang, 'seconds', round(total, 1), 'loudness before', I)
