#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-only
# Original composition and offline arrangement for the 63rd KCC annual party.
# Music-related source/assets only; this does not license the website code.
"""Render a gentle, original 24-bar winter loop using the supplied SoundFont.

Needs Python 3 + NumPy, libfluidsynth, and ffmpeg. No network or audio device is
used. Repeated copies are rendered continuously; a middle copy retains the
previous copy's natural release/reverb tails. A 120 ms equal-power seam blend
makes the final 79.88-second loop continuous. No existing song is quoted.
"""
from __future__ import annotations
import argparse
import ctypes as C
import ctypes.util
import json
from pathlib import Path
import random
import re
import subprocess
import wave
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
RATE = 44_100
BPM = 72
BEAT = 60 / BPM
BARS = 24
CYCLE_SECONDS = BARS * 4 * BEAT
# D major/add9 harmony, newly arranged for this loop. Each tuple contains a
# quiet bass root, four piano/pad chord tones, and original celesta gestures.
HARMONY = [
    (50, (54, 57, 61, 64), ((78, .7), (81, 2.65))),
    (49, (52, 57, 59, 64), ((76, 1.35),)),
    (47, (54, 57, 61, 62), ((73, .4), (74, 2.5))),
    (43, (50, 54, 57, 59), ((71, .9), (69, 2.85))),
    (40, (52, 55, 59, 66), ((71, .6), (78, 2.5))),
    (45, (50, 55, 59, 64), ((74, 1.), (73, 2.6))),
    (42, (49, 52, 57, 61), ((73, .6), (76, 2.4))),
    (43, (50, 52, 57, 59), ((74, 1.1), (71, 3.0))),
]

def score():
    """Return one complete, editable cycle of MIDI-like note/CC events."""
    rng = random.Random(63)
    events = []
    def add(at, kind, channel, key, value=0):
        events.append((round(at * RATE), kind, channel, key, value))
    def note(at, channel, pitch, velocity, beats):
        add(at, 'on', channel, pitch, velocity)
        add(at + beats * BEAT, 'off', channel, pitch)
    for bar in range(BARS):
        root, chord, melody = HARMONY[bar % 8]
        phrase = bar // 8
        if bar == BARS - 1:
            root, chord, melody = 45, (50, 55, 59, 64), ((74, .85), (73, 2.65))
        at = bar * 4 * BEAT
        # Restrained pedal and overlapping decays give the piano room to breathe.
        add(at, 'cc', 0, 64, 0)
        add(at + .05 * BEAT, 'cc', 0, 64, 92)
        add(at + 3.86 * BEAT, 'cc', 0, 64, 0)
        note(at + .08 * BEAT, 0, root, 43 + rng.randrange(4), 1.5)
        pattern = [(0.62, chord[0]), (1.25, chord[2]),
                   (2.03, chord[1] + 12), (2.75, chord[3]),
                   (3.33, chord[(phrase + bar) % len(chord)] + 12)]
        for beat, pitch in pattern:
            note(at + beat * BEAT + rng.uniform(-.008, .008), 0,
                 pitch, 43 + rng.randrange(10), .86)
        # A very soft pad supports harmony, without a choir, drums or vocals.
        for index, pitch in enumerate(chord):
            note(at + (.12 + index * .015) * BEAT, 2, pitch,
                 20 + (index % 2) * 2, 3.65)
        # Small, widely spaced celesta details; phrase two is intentionally quieter.
        for index, (pitch, beat) in enumerate(melody):
            if phrase == 1 and bar % 3 == 1 and index > 0:
                continue
            if phrase == 2 and bar % 4 == 0 and index == 0:
                pitch -= 12
            note(at + beat * BEAT, 1, pitch,
                 34 + rng.randrange(8) - (4 if phrase == 1 else 0), 1.5)
    return sorted(events, key=lambda item: (item[0], item[1] == 'on'))

class Synth:
    def __init__(self, font: Path):
        self.lib = C.CDLL(ctypes.util.find_library('fluidsynth') or 'libfluidsynth.so.3')
        signatures = {
            'new_fluid_settings': (C.c_void_p, []),
            'delete_fluid_settings': (None, [C.c_void_p]),
            'fluid_settings_setnum': (C.c_int, [C.c_void_p, C.c_char_p, C.c_double]),
            'fluid_settings_setint': (C.c_int, [C.c_void_p, C.c_char_p, C.c_int]),
            'new_fluid_synth': (C.c_void_p, [C.c_void_p]),
            'delete_fluid_synth': (None, [C.c_void_p]),
            'fluid_synth_sfload': (C.c_int, [C.c_void_p, C.c_char_p, C.c_int]),
            'fluid_synth_program_change': (C.c_int, [C.c_void_p, C.c_int, C.c_int]),
            'fluid_synth_cc': (C.c_int, [C.c_void_p, C.c_int, C.c_int, C.c_int]),
            'fluid_synth_noteon': (C.c_int, [C.c_void_p, C.c_int, C.c_int, C.c_int]),
            'fluid_synth_noteoff': (C.c_int, [C.c_void_p, C.c_int, C.c_int]),
            'fluid_synth_write_float': (C.c_int, [C.c_void_p, C.c_int, C.c_void_p, C.c_int, C.c_int, C.c_void_p, C.c_int, C.c_int]),
        }
        for name, (result, arguments) in signatures.items():
            function = getattr(self.lib, name)
            function.restype = result
            function.argtypes = arguments
        self.settings = self.lib.new_fluid_settings()
        for name, value in [('synth.sample-rate', RATE), ('synth.gain', .45),
                            ('synth.reverb.room-size', .42), ('synth.reverb.damp', .6),
                            ('synth.reverb.width', 70), ('synth.reverb.level', .18)]:
            self.lib.fluid_settings_setnum(self.settings, name.encode(), value)
        for name, value in [('synth.polyphony', 128), ('synth.cpu-cores', 1),
                            ('synth.threadsafe-api', 0), ('synth.reverb.active', 1),
                            ('synth.chorus.active', 0)]:
            self.lib.fluid_settings_setint(self.settings, name.encode(), value)
        self.synth = self.lib.new_fluid_synth(self.settings)
        if self.lib.fluid_synth_sfload(self.synth, str(font).encode(), 1) < 0:
            raise RuntimeError('Could not load SoundFont')
        # General MIDI, zero based: acoustic grand piano, celesta, warm pad.
        for channel, program, volume, pan in [(0, 0, 87, 53), (1, 8, 78, 78), (2, 89, 47, 64)]:
            self.lib.fluid_synth_program_change(self.synth, channel, program)
            self.lib.fluid_synth_cc(self.synth, channel, 7, volume)
            self.lib.fluid_synth_cc(self.synth, channel, 10, pan)
        self.left = np.empty(8192, dtype=np.float32)
        self.right = np.empty(8192, dtype=np.float32)
    def event(self, kind, channel, key, value):
        if kind == 'on': self.lib.fluid_synth_noteon(self.synth, channel, key, value)
        elif kind == 'off': self.lib.fluid_synth_noteoff(self.synth, channel, key)
        else: self.lib.fluid_synth_cc(self.synth, channel, key, value)
    def render(self, frames, output):
        if frames < 0:
            raise ValueError("Events must be rendered in chronological order")
        while frames:
            count = min(frames, len(self.left))
            self.lib.fluid_synth_write_float(self.synth, count,
                self.left.ctypes.data, 0, 1, self.right.ctypes.data, 0, 1)
            stereo = np.column_stack((self.left[:count], self.right[:count]))
            output.writeframesraw((np.clip(stereo, -1, 1) * 32767).astype('<i2').tobytes())
            frames -= count
    def close(self):
        self.lib.delete_fluid_synth(self.synth)
        self.lib.delete_fluid_settings(self.settings)

def command(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--font', type=Path, default=ROOT/'assets/music-source/TimGM6mb.sf2')
    parser.add_argument('--output', type=Path, default=ROOT/'public/winter-night.mp3')
    parser.add_argument('--workdir', type=Path, default=ROOT/'.local/music-render')
    args = parser.parse_args()
    args.workdir.mkdir(parents=True, exist_ok=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    raw = args.workdir/'three-cycles.wav'
    loop_file = args.workdir/'loop.wav'
    cycle = round(CYCLE_SECONDS * RATE)
    synth = Synth(args.font)
    try:
        with wave.open(str(raw), 'wb') as output:
            output.setnchannels(2); output.setsampwidth(2); output.setframerate(RATE)
            current = 0
            # Merge cycles before rendering: release events may extend beyond a bar/cycle.
            events = sorted((repeat * cycle + sample, kind, channel, key, value)
                for repeat in range(3) for sample, kind, channel, key, value in score())
            for when, kind, channel, key, value in events:
                if when >= 3 * cycle:
                    break
                synth.render(when - current, output)
                synth.event(kind, channel, key, value)
                current = when
            synth.render(3 * cycle - current, output)
    finally:
        synth.close()
    with wave.open(str(raw), 'rb') as source:
        source.setpos(cycle)
        samples = np.frombuffer(source.readframes(cycle), dtype='<i2').reshape(-1, 2).astype(np.float64) / 32768
    fade = round(.12 * RATE)
    angle = np.linspace(0, np.pi / 2, fade, endpoint=True)[:, None]
    blend = samples[-fade:] * np.cos(angle) + samples[:fade] * np.sin(angle)
    loop = np.concatenate((samples[fade:-fade], blend))
    with wave.open(str(loop_file), 'wb') as output:
        output.setnchannels(2); output.setsampwidth(2); output.setframerate(RATE)
        output.writeframes((np.clip(loop, -1, 1) * 32767).astype('<i2').tobytes())
    measure = command('ffmpeg', '-hide_banner', '-i', str(loop_file), '-af',
        'highpass=f=35,lowpass=f=6200,loudnorm=I=-20:TP=-3:LRA=8:print_format=json',
        '-f', 'null', '-')
    metrics = json.loads(re.search(r'\{\s*"input_i".*?\}', measure.stderr, re.S).group())
    normalize = ('highpass=f=35,lowpass=f=6200,loudnorm=I=-20:TP=-3:LRA=8:'
        f"measured_I={metrics['input_i']}:measured_TP={metrics['input_tp']}:"
        f"measured_LRA={metrics['input_lra']}:measured_thresh={metrics['input_thresh']}:"
        f"offset={metrics['target_offset']}:linear=true:print_format=json")
    encoded = command('ffmpeg', '-y', '-hide_banner', '-i', str(loop_file), '-af', normalize,
        '-ar', str(RATE), '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k',
        '-metadata', 'title=Winter Night - KCC Annual Party',
        '-metadata', 'artist=Original KCC winter loop',
        '-metadata', 'comment=Original score; TimGM6mb SoundFont, GPL-2.0-only. See winter-night-LICENSE.txt.',
        str(args.output))
    final = command('ffmpeg', '-hide_banner', '-i', str(args.output), '-af',
        'loudnorm=I=-20:TP=-3:LRA=8:print_format=json', '-f', 'null', '-')
    final_metrics = json.loads(re.search(r'\{\s*"input_i".*?\}', final.stderr, re.S).group())
    seam = float(np.max(np.abs(loop[0] - loop[-1])))
    result = {'bpm': BPM, 'bars': BARS, 'sourceCycleSeconds': CYCLE_SECONDS,
        'loopSeconds': len(loop)/RATE, 'sampleRate': RATE, 'channels': 2,
        'bitrate': 128000, 'bytes': args.output.stat().st_size,
        'integratedLufs': float(final_metrics['input_i']),
        'truePeakDbtp': float(final_metrics['input_tp']), 'loudnessRangeLu': float(final_metrics['input_lra']),
        'preencodeBoundaryStep': seam, 'sourceFont': str(args.font.relative_to(ROOT)),
        'license': 'GPL-2.0-only', 'output': str(args.output.relative_to(ROOT))}
    (args.workdir/'metrics.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result, indent=2))

if __name__ == '__main__':
    main()
