#!/usr/bin/env python3
"""Acoustic QA for the original bingo clips using Whisper transcription."""
import re
from pathlib import Path
from faster_whisper import WhisperModel

ROOT = Path(__file__).resolve().parents[1]
CLIPS = ROOT / "audio" / "segments"
WORDS = {
    "zero": 0, "oh": 0, "one": 1, "two": 2, "three": 3, "four": 4,
    "for": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "ate": 8,
    "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13,
    "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17,
    "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30,
    "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70,
}
def number_tokens(text):
    tokens = re.findall(r"[a-z]+|\d+", text.lower())
    found = set()
    for t in tokens:
        if t.isdigit():
            found.add(int(t))
        elif t in WORDS:
            found.add(WORDS[t])
    for i in range(len(tokens) - 1):
        a, b = tokens[i], tokens[i + 1]
        if a in WORDS and b in WORDS:
            av, bv = WORDS[a], WORDS[b]
            if av >= 20 and av % 10 == 0 and 0 < bv < 10:
                found.add(av + bv)
    return found

model = WhisperModel("small", device="cpu", compute_type="int8")
bad = []
for n in range(1, 76):
    letter = "BINGO"[(n - 1) // 15]
    path = CLIPS / f"{letter}{n}.mp3"
    if n == 46:
        continue  # Keep the user-supplied G46 correction unchanged.
    segments, info = model.transcribe(str(path), beam_size=5, vad_filter=False)
    transcript = " ".join(s.text.strip() for s in segments).strip()
    nums = number_tokens(transcript)
    ok = n in nums
    print(f"{letter}{n}: {'PASS' if ok else 'CHECK'} | {transcript or '[no speech detected]'}", flush=True)
    if not ok:
        bad.append((letter + str(n), transcript))
if bad:
    print(f"\nAUDIO_QA_FAILED: {len(bad)} clips need timestamp correction.", flush=True)
    raise SystemExit(2)
print("AUDIO_QA_PASSED: all 74 clips acoustically contain their expected number.", flush=True)
