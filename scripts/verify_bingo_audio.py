#!/usr/bin/env python3
"""Verify player clips against Admin's exact timing map and the owner-supplied G46 clip."""
import json, re, subprocess
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
ADMIN=ROOT/"ELIAS_BINGO_AUTO_PATTERN_NEW_GAME_FIXED.html"
CLIPS=ROOT/"audio"/"segments"
html=ADMIN.read_text(encoding="utf-8")
rm=re.search(r"const MY_VOICE_SEGMENTS=(\[[\s\S]*?\]);",html)
if not rm: raise SystemExit("Admin source timing map missing.")
ranges=json.loads(rm.group(1))
correction_path=ROOT/"bingo-caller-46.mp3"
if not correction_path.is_file(): raise SystemExit("Owner-supplied G46 correction missing.")
correction=correction_path.read_bytes()
if len(ranges)!=75: raise SystemExit(f"Admin range count {len(ranges)} != 75.")
def duration(path):
    out=subprocess.run(["ffprobe","-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",str(path)],capture_output=True,text=True,check=True)
    return float(out.stdout.strip())
bad=[]
for n in range(1,76):
    letter="BINGO"[(n-1)//15]
    path=CLIPS/f"{letter}{n}.mp3"
    if not path.is_file(): bad.append(f"{letter}{n}: missing"); continue
    if n==46:
        if path.read_bytes()!=correction: bad.append("G46: differs from owner-supplied correction")
        else: print("G46: PASS (exact owner-supplied correction)")
        continue
    expected=float(ranges[n-1][1])-float(ranges[n-1][0])
    actual=duration(path)
    if abs(actual-expected)>0.35: bad.append(f"{letter}{n}: duration {actual:.2f}s expected {expected:.2f}s")
    else: print(f"{letter}{n}: PASS (duration {actual:.2f}s; Admin range {expected:.2f}s)")
files=list(CLIPS.glob("*.mp3"))
if len(files)!=75: bad.append(f"found {len(files)} MP3 files, expected exactly 75")
if bad:
    print("\nAUDIO_MAPPING_FAILED:\n"+"\n".join(bad)); raise SystemExit(2)
print("ADMIN_MAPPING_VERIFIED: all 75 clips match Admin timing; G46 matches the supplied correction.")
