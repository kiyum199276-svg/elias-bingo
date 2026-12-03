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

# The original 74 source ranges were preserved from the player's original
# caller recording map. G46 is a separate owner-supplied correction clip.
segments = [[0.31,2.33],[5.21,7.37],[10.03,12.01],[14.05,16.41],[18.85,21.01],[23.65,25.81],[28.13,30.33],[32.77,35.33],[38.63,41.03],[43.51,46.25],[48.81,52.19],[54.01,57.55],[60.13,63.51],[65.61,68.93],[71.71,74.91],[77.37,81.05],[83.61,87.23],[89.17,93.01],[94.95,98.61],[100.71,103.23],[105.35,108.71],[111.29,114.97],[117.87,121.45],[123.99,127.99],[130.71,134.73],[137.95,141.77],[144.03,147.83],[151.15,154.89],[158.79,162.35],[165.73,168.37],[171.41,174.85],[178.09,181.65],[185.21,188.77],[191.85,195.53],[198.57,202.17],[204.95,208.57],[210.99,214.69],[217.61,221.53],[224.81,228.63],[231.75,234.21],[237.13,240.53],[243.09,246.93],[249.79,253.57],[256.83,260.65],[263.35,267.07],[270.85,271.81],[273.67,275.53],[277.95,287.55],[290.13,294.23],[296.69,299.51],[301.67,305.03],[307.61,311.03],[313.51,317.29],[319.91,324.03],[327.51,331.49],[333.95,338.47],[341.81,345.77],[349.35,353.47],[357.27,361.13],[364.17,366.97],[369.93,374.03],[377.17,380.79],[383.97,387.65],[391.17,394.93],[398.33,402.27],[405.77,409.73],[413.43,417.47],[420.75,424.63],[428.41,432.39],[435.63,438.15],[441.17,444.25],[447.73,451.11],[454.31,457.69],[460.95,464.51]]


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
