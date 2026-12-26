"""The two voices (Piper). See README.md for where they come from and their licences."""
import glob,wave
from piper import PiperVoice,SynthesisConfig
V={'nl':'nl_BE-rdh-medium','en':'en_GB-cori-high'}
def load(l): return PiperVoice.load(glob.glob(f'/tmp/v/x/vits-piper-{V[l]}/*.onnx')[0])
def say(v,text,path,ls=1.0):
    with wave.open(path,'wb') as w: v.synthesize_wav(text,w,syn_config=SynthesisConfig(length_scale=ls))
    with wave.open(path) as w: return w.getnframes()/w.getframerate()
