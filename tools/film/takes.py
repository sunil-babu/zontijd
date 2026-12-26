"""Speak every line a few times and keep the take that speech recognition understands best -> takes/<film>-<lang>-<i>.wav"""
import sys, os, glob, json, wave, difflib, re, shutil, sherpa_onnx, numpy as np, say
from piper import SynthesisConfig
film, lang = sys.argv[1:]; os.makedirs('takes', exist_ok=True)
def spoken(t):
    end = '' if t[-1] in '.?' else '.'
    t = t.replace('\n', ' ').replace('zontijd.nl/huispaspoort', 'zon-tijd punt nl, sles huispaspoort')
    if lang == 'nl': return re.sub('zontijd', 'zon-tijd', t.replace('zontijd.nl', 'zontijd punt nl'), flags=re.I) + end
    return re.sub('zontijd', 'zon tide', t.replace('zontijd.nl', 'zontijd dot N L'), flags=re.I) + end
v = say.load(lang)
d = '/tmp/v/x/sherpa-onnx-whisper-small/small-'
R = sherpa_onnx.OfflineRecognizer.from_whisper(encoder=d+'encoder.int8.onnx', decoder=d+'decoder.int8.onnx', tokens=d+'tokens.txt', language=lang, num_threads=2)
norm = lambda s: re.sub('[^a-z0-9]', '', s.lower().replace('één', 'een').replace('zon-tijd punt nl', 'zontijdnl').replace('zon tide dot n l', 'zontidenl').replace('twenty twenty-seven', '2027').replace('tien', '10').replace('ten', '10'))
for i, s in enumerate(json.load(open('script.json'))[film]):
    text = spoken(s[lang][0]); best = (-1,)
    for k in range(6):
        p = f'takes/tmp-{film}-{lang}-{k}.wav'
        with wave.open(p, 'wb') as w: v.synthesize_wav(text, w, syn_config=SynthesisConfig(length_scale=[1.16, 1.22, 1.28][k % 3] - (.06 if lang == 'en' else 0), noise_scale=[.667, .4][k // 3], noise_w_scale=[.8, .5][k // 3]))
        with wave.open(p) as w: a = np.frombuffer(w.readframes(w.getnframes()), '<i2').astype(np.float32) / 32768; sr = w.getframerate()
        st = R.create_stream(); st.accept_waveform(sr, np.concatenate([np.zeros(sr // 3, np.float32), a, np.zeros(sr // 2, np.float32)])); R.decode_stream(st)
        q = difflib.SequenceMatcher(None, norm(text), norm(st.result.text)).ratio()
        if q > best[0]: best = (q, k, st.result.text); shutil.copy(p, f'takes/{film}-{lang}-{i}.wav')
    print(film, lang, i, round(best[0], 2), best[2], flush=True)
