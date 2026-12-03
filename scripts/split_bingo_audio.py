#!/usr/bin/env python3
"""Split the supplied original ELIAS BINGO caller recording into B1–O75 clips."""
import json
import re
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HTML = ROOT / "ELIAS_BINGO_300_CARDS_MOBILE.html"
ORIGINAL = ROOT / "bingo-caller.mp3"
OUT = ROOT / "audio" / "segments"

html = HTML.read_text(encoding="utf-8")
match = re.search(r"const PLAYER_ORIGINAL_CALL_SEGMENTS\s*=\s*(\[[\s\S]*?\]);", html)
if not match:
    raise SystemExit("Could not find the 75 original segment timestamps in the player HTML.")
segments = json.loads(match.group(1))
# The timestamp list intentionally omits G46 because that number has its own
# owner-supplied correction recording (bingo-caller-46.mp3).
if len(segments) != 74:
    raise SystemExit(f"Expected 74 original timestamps (G46 is separate), found {len(segments)}.")

if not ORIGINAL.is_file() or ORIGINAL.stat().st_size < 1_000_000:
    raise SystemExit("The full original recording bingo-caller.mp3 is missing or unexpectedly small.")
OUT.mkdir(parents=True, exist_ok=True)

with tempfile.TemporaryDirectory() as temp_dir:
    source = ORIGINAL
    normalized = Path(temp_dir) / "original-bingo-caller-normalized.wav"
    # Decode the full MP3 once to continuous PCM. This removes MP3 timestamp
    # gaps/seek quirks before applying the supplied segment boundaries.
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
         "-i", str(source), "-vn", "-ac", "2", "-ar", "44100",
         "-c:a", "pcm_s16le", str(normalized)],
        check=True,
    )
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", str(normalized)],
        check=True, capture_output=True, text=True,
    )
    duration = float(probe.stdout.strip())
    max_end = max(float(end) for _, end in segments)
    if duration < max_end:
        raise SystemExit(f"Original audio is only {duration:.2f}s; timestamps require {max_end:.2f}s.")

    columns = ("B", "I", "N", "G", "O")
    for index, (start, end) in enumerate(segments):
        # First 45 entries are B1–N45; G46 is supplied separately;
        # remaining timestamps map to G47–G60 and O61–O75.
        number = index + 1 if index < 45 else index + 2
        letter = columns[(number - 1) // 15]
        name = f"{letter}{number}.mp3"
        target = OUT / name
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
             "-i", str(normalized),
             "-af", f"atrim=start={float(start)}:end={float(end)},asetpts=PTS-STARTPTS",
             "-vn", "-codec:a", "libmp3lame", "-q:a", "3",
             "-map_metadata", "-1", str(target)],
            check=True,
        )
        if not target.exists() or target.stat().st_size < 128:
            raise SystemExit(f"Generated segment is missing or invalid: {name}")
        decode_check = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(target), "-f", "null", "-"],
            capture_output=True, text=True,
        )
        if decode_check.returncode != 0:
            raise SystemExit(f"{name} failed audio decoding: {decode_check.stderr}")
        print(f"{name}: source range {float(start):.2f}s–{float(end):.2f}s "
              f"({target.stat().st_size} bytes; decoded successfully)")

    # Preserve the separate owner-provided G46 correction clip without re-encoding it.
    correction = ROOT / "bingo-caller-46.mp3"
    if not correction.is_file():
        raise SystemExit("Missing separate original G46 correction: bingo-caller-46.mp3")
    (OUT / "G46.mp3").write_bytes(correction.read_bytes())

files = list(OUT.glob("*.mp3"))
if len(files) != 75:
    raise SystemExit(f"Expected 75 final clips including G46, found {len(files)}.")
print(f"Successfully generated and verified {len(files)} clips in {OUT.relative_to(ROOT)}/")
