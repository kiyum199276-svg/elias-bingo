#!/usr/bin/env python3
"""Split the supplied original ELIAS BINGO caller recording into B1–O75 clips."""
import base64
import json
import re
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HTML = ROOT / "ELIAS_BINGO_300_CARDS_MOBILE.html"
CHUNKS = [ROOT / "audio" / f"bingo-caller-user-{part}.txt" for part in ("00", "01", "02")]
OUT = ROOT / "audio" / "segments"

html = HTML.read_text(encoding="utf-8")
match = re.search(r"const PLAYER_ORIGINAL_CALL_SEGMENTS\s*=\s*(\[[\s\S]*?\]);", html)
if not match:
    raise SystemExit("Could not find the 75 original segment timestamps in the player HTML.")
segments = json.loads(match.group(1))
if len(segments) != 75:
    raise SystemExit(f"Expected 75 timestamps, found {len(segments)}.")

encoded = "".join(path.read_text(encoding="utf-8").strip() for path in CHUNKS)
audio_bytes = base64.b64decode(encoded, validate=True)
OUT.mkdir(parents=True, exist_ok=True)

with tempfile.TemporaryDirectory() as temp_dir:
    source = Path(temp_dir) / "original-bingo-caller.mp3"
    source.write_bytes(audio_bytes)
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", str(source)],
        check=True, capture_output=True, text=True,
    )
    duration = float(probe.stdout.strip())
    max_end = max(float(end) for _, end in segments)
    if duration < max_end:
        raise SystemExit(f"Original audio is only {duration:.2f}s; timestamps require {max_end:.2f}s.")

    columns = ("B", "I", "N", "G", "O")
    for index, (start, end) in enumerate(segments, start=1):
        letter = columns[(index - 1) // 15]
        number = index + 0  # Bingo call number (1–75)
        name = f"{letter}{number}.mp3"
        target = OUT / name
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
             "-i", str(source), "-ss", str(float(start)),
             "-t", str(float(end) - float(start)),
             "-vn", "-codec:a", "libmp3lame", "-q:a", "3",
             "-map_metadata", "-1", str(target)],
            check=True,
        )
        if not target.exists() or target.stat().st_size < 1000:
            raise SystemExit(f"Generated segment is missing or unexpectedly small: {name}")
        print(f"{name}: {float(start):.2f}s–{float(end):.2f}s ({target.stat().st_size} bytes)")

print(f"Successfully generated {len(segments)} original-voice clips in {OUT.relative_to(ROOT)}/")
