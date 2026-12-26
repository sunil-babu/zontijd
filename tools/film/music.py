"""Original background music for the ZonTijd films: every note is made here, no samples or loops from others.
python3 music.py <seconds> <out.wav>"""
import sys, wave, numpy as np
SR = 44100
rng = np.random.default_rng(7)
hz = lambda m: 440 * 2 ** ((m - 69) / 12)
BPM = 84; BEAT = 60 / BPM; BAR = 4 * BEAT
CH = [([48, 55, 60, 64, 71], [72, 76, 79, 83, 79, 76]), ([45, 52, 60, 64, 67], [72, 76, 81, 79, 76, 72]),
      ([41, 53, 57, 60, 67], [69, 72, 77, 79, 77, 72]), ([43, 50, 59, 62, 69], [71, 74, 79, 81, 79, 74])]

def compose(sec):
    n = int((sec + 4) * SR); L, R = np.zeros(n), np.zeros(n)
    def add(x, at, pan, g):
        i = int(at * SR)
        if i >= n: return
        x = x[:n - i]; L[i:i + len(x)] += x * g * np.cos(pan * np.pi / 2); R[i:i + len(x)] += x * g * np.sin(pan * np.pi / 2)
    def pad(m, d):
        t = np.arange(int((d + 1.6) * SR)) / SR; f = hz(m)
        e = np.minimum(1, t / 1.1) * np.clip((d + 1.6 - t) / 1.6, 0, 1)
        return [sum(np.sin(2 * np.pi * f * k * det * t + p) / k ** 2.1 for k in (1, 2, 3)) * e for det, p in ((.9985, 0), (1.0015, 1.3))]
    def bell(m):
        t = np.arange(int(1.8 * SR)) / SR; f = hz(m)
        return (np.sin(2 * np.pi * f * t) * np.exp(-t * 3.4) + .28 * np.sin(2 * np.pi * f * 3.98 * t) * np.exp(-t * 11)) * np.minimum(1, t / .004)
    def bass(m, d):
        t = np.arange(int(d * SR)) / SR; f = hz(m)
        return (np.sin(2 * np.pi * f * t) + .3 * np.sin(4 * np.pi * f * t)) * np.minimum(1, t / .02) * np.exp(-t * 1.5)
    bars = int(np.ceil(sec / BAR))
    for b in range(bars):
        at = b * BAR; ch, tune = CH[b % 4]
        for i, m in enumerate(ch):
            a, c = pad(m, BAR); add(a, at, .25 + .1 * i, .05); add(c, at, .75 - .1 * i, .05)
        if b >= 1:                                   # the tune joins after the first bar and leaves out notes, so it stays calm
            for i, m in enumerate(tune):
                if (b * 5 + i * 3) % 7 == 0: continue
                add(bell(m), at + i * BEAT * 2 / 3 + rng.uniform(0, .012), .3 + .4 * ((i % 3) / 2), .085 * rng.uniform(.8, 1.05))
        if b >= 2:
            lo = ch[0] - (0 if ch[0] < 45 else 12)
            add(bass(lo + 12 if lo < 36 else lo, 1.6), at, .5, .13); add(bass(lo + 12 if lo < 36 else lo, 1), at + 2.5 * BEAT, .5, .09)
            for k in range(8):                       # soft shaker
                x = np.diff(rng.standard_normal(int(.06 * SR)), prepend=0) * np.exp(-np.arange(int(.06 * SR)) / SR * 70); add(x, at + k * BEAT / 2, .62, .006 if k % 2 else .0035)
    # room: convolution with a decaying noise tail
    m = int(1.8 * SR); size = 1 << int(np.ceil(np.log2(n + m))); out = []
    for x in (L, R):
        ir = rng.standard_normal(m) * np.exp(-np.arange(m) / SR * 3.2); ir = np.convolve(ir, np.ones(9) / 9, 'same'); ir /= np.sqrt((ir ** 2).sum())
        out.append(x + .22 * np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[:n])
    y = np.stack(out, 1)[:int(sec * SR)]; t = np.arange(len(y)) / SR
    y *= (np.minimum(1, t / 1.2) * np.clip((sec - t) / 2.5, 0, 1))[:, None]
    return y / np.abs(y).max() * .8

def save(path, y):
    with wave.open(path, 'wb') as w:
        w.setparams((y.shape[1], 2, SR, 0, 'NONE', '')); w.writeframes((np.clip(y, -1, 1) * 32767).astype('<i2').tobytes())
if __name__ == '__main__': save(sys.argv[2], compose(float(sys.argv[1])))
