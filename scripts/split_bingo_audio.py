#!/usr/bin/env python3
"""Split the exact original caller audio and timing map used by the Admin live caller."""
import base64
import json
import re
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ADMIN_HTML = ROOT / "ELIAS_BINGO_AUTO_PATTERN_NEW_GAME_FIXED.html"
OUT = ROOT / "audio" / "segments"
CORRECTION = ROOT / "bingo-caller-46.mp3"

if not ADMIN_HTML.is_file():
    raise SystemExit("Admin caller HTML is missing.")

admin = ADMIN_HTML.read_text(encoding="utf-8")
audio_match = re.search(r"const MY_VOICE_DATA='data:audio/mpeg;base64,([^']+)'", admin)
map_match = re.search(r"const MY_VOICE_SEGMENTS=(\[[\s\S]*?\]);", admin)
if not audio_match or not map_match:
    raise SystemExit("Could not extract the Admin's original audio and timing map.")

audio_bytes = base64.b64decode(audio_match.group(1), validate=True)
segments = json.loads(map_match.group(1))
if len(segments) != 75:
    raise SystemExit(f"Admin timing map must contain 75 entries; found {len(segments)}.")
if not CORRECTION.is_file() or CORRECTION.stat().st_size < 128:
    raise SystemExit("The separate owner-supplied G46 correction is missing.")
if len(audio_bytes) < 100_000:
    raise SystemExit("The embedded Admin original recording is unexpectedly small.")

OUT.mkdir(parents=True, exist_ok=True)
columns = "BINGO"
with tempfile.TemporaryDirectory() as temp_dir:
    temp = Path(temp_dir)
    original = temp / "admin-original.mp3"
    normalized = temp / "admin-original.wav"
    original.write_bytes(audio_bytes)
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(original),
         "-vn", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", str(normalized)],
        check=True,
    )
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", str(normalized)],
        check=True, capture_output=True, text=True,
    )
    duration = float(probe.stdout.strip())
    max_end = max(float(end) for start, end in segments)
    if duration < max_end:
        raise SystemExit(f"Admin original is {duration:.2f}s; timing map requires {max_end:.2f}s.")

    for number in range(1, 76):
        letter = columns[(number - 1) // 15]
        target = OUT / f"{letter}{number}.mp3"
        if number == 46:
            target.write_bytes(CORRECTION.read_bytes())
        else:
            start, end = segments[number - 1]
            subprocess.run(
                ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(normalized),
                 "-af", f"atrim=start={float(start)}:end={float(end)},asetpts=PTS-STARTPTS",
                 "-vn", "-codec:a", "libmp3lame", "-q:a", "3", "-map_metadata", "-1", str(target)],
                check=True,
            )
        if not target.is_file() or target.stat().st_size < 128:
            raise SystemExit(f"Generated clip is missing or too small: {target.name}")
        check = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(target), "-f", "null", "-"],
            capture_output=True, text=True,
        )
        if check.returncode:
            raise SystemExit(f"{target.name} failed audio decoding: {check.stderr}")
        if number == 46:
            print(f"{target.name}: preserved original Admin correction ({target.stat().st_size} bytes)")
        else:
            print(f"{target.name}: Admin timing {start:.2f}s–{end:.2f}s ({target.stat().st_size} bytes)")

files = list(OUT.glob("*.mp3"))
if len(files) != 75:
    raise SystemExit(f"Expected 75 clips, found {len(files)}.")
print("ADMIN_AUDIO_SPLIT_PASSED: 75 clips use the Admin's original voice and exact 75-entry timing map.")
