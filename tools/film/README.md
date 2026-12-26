# Making the films on the site

Real pages of the site, made-up De Vries family, original music, computer voice. Film them again when prices or pages change a lot.

Work in a copy, because everything is written next to the scripts: `cp -r tools/film /tmp/f && cd /tmp/f`

1. Build the site as in .github/workflows/pages.yml into /tmp/site and serve it: `python3 -m http.server 8811 -d /tmp/site`
2. In a Python environment: `pip install piper-tts sherpa-onnx numpy`. Voices and the speech checker come from the
   GitHub release `tts-models` / `asr-models` of k2-fsa/sherpa-onnx, unpacked in /tmp/v/x:
   vits-piper-nl_BE-rdh-medium, vits-piper-en_GB-cori-high, sherpa-onnx-whisper-small
3. `python takes.py features nl` speaks each line six times and keeps the clearest take
4. `python audio.py features nl` adds the music and works out when each scene starts
5. `node film.js features nl wide` films it (or tall; add `12,30` for stills at those seconds)
6. `sh web.sh <repository>` makes the small versions and posters in web/assets/video/

Films: features nl, features en, agents nl. All words and labels are in script.json.

## Sound licences
- Music: music.py, every note made in code for ZonTijd. No samples or loops of others.
- Dutch voice: Piper "nl_BE rdh medium", trained from scratch on github.com/r-dh/dutch-vl-tts, CC0 1.0.
- English voice: Piper "en_GB cori high", trained from scratch on LibriVox recordings, public domain.
