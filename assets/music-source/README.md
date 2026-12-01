# Winter Night — original stage loop

An original, calm instrumental prepared for the 63대 KCC 본부 애뉴얼파티. The 24-bar score uses a gentle D-major/add9 progression, sparse celesta gestures and a soft pad. It contains no vocals, percussion, existing recording or quoted song melody.

Editable score and renderer: [`../../scripts/generate-stage-music.py`](../../scripts/generate-stage-music.py).

```sh
python3 scripts/generate-stage-music.py
```

Requirements: Python 3 with NumPy, the FluidSynth shared library, and ffmpeg with libmp3lame. Rendering is offline and does not open an audio device. The script defaults to this directory's exact `TimGM6mb.sf2`, renders three identical 80-second cycles, takes the middle cycle with the previous cycle's natural release/reverb tails, then applies a 120 ms loop-boundary crossfade. It exports a 79.88-second, stereo, 44.1 kHz, 128 kbps MP3 at approximately −20 LUFS. Intermediate WAV files and analysis stay in ignored `.local/music-render/`.

## Instruments and source

General MIDI programs (zero based): acoustic grand piano 0, celesta 8 and warm pad 89. The unmodified SoundFont `TimGM6mb.sf2` is included here as the corresponding instrument source.

- SoundFont copyright © 2004 Tim Brechbill; © 2010 David Bolton.
- SoundFont license: GPL version 2. Full text: [`COPYING`](COPYING).
- Exact Debian package provenance and upstream source: [`FONT-COPYRIGHT`](FONT-COPYRIGHT).
- Upstream source snapshot: https://github.com/musescore/musescore-old/commit/90c33ef9d87b3f5ff92efd3b07d89eb455fb1fef

The generated audio and music-generation source are distributed under GPL-2.0-only. This scope covers the music assets and generator; the website's other application code has its own licensing status. The public MP3's attribution and full license are also supplied at `/winter-night-LICENSE.txt`.
