#!/usr/bin/env python3
"""Deterministically verify player clips against Admin's exact source ranges and G46 audio."""
import base64, json, re, subprocess
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
ADMIN=ROOT/"ELIAS_BINGO_AUTO_PATTERN_NEW_GAME_FIXED.html"
CLIPS=ROOT/"audio"/"segments"
CORRECTIONS={46:ROOT/"bingo-caller-46.mp3",47:ROOT/"bingo-caller-47.mp3",48:ROOT/"bingo-caller-48.mp3"}
html=ADMIN.read_text(encoding="utf-8")
rm=re.search(r"const MY_VOICE_SEGMENTS=(\[[\s\S]*?\]);",html)
marker="const MY_CORRECTION_VOICES={46:'data:audio/mpeg;base64,"
cp=html.find(marker)
ce=html.find("',47:",cp)
if not rm or cp<0 or ce<0: raise SystemExit("Admin source ranges or G46 correction missing.")
ranges=json.loads(rm.group(1))
payload=html[cp+len(marker):ce]
correction=base64.b64decode(payload,validate=True)
if len(ranges)!=75: raise SystemExit(f"Admin range count {len(ranges)} != 75.")
def duration(path):
    out=subprocess.run(["ffprobe","-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",str(path)],capture_output=True,text=True,check=True)
    return float(out.stdout.strip())
bad=[]
for n,path in CORRECTIONS.items():
    if not path.is_file(): bad.append(f"G{n}: missing separate player correction {path.name}")
    else:
        actual=duration(path)
        if not 1.3 <= actual <= 2.5: bad.append(f"G{n}: correction duration {actual:.2f}s is outside expected 1.3-2.5s")
        else: print(f"G{n}: PASS (separate correction {actual:.2f}s)")
for n in range(1,76):
    letter="BINGO"[(n-1)//15]
    path=CLIPS/f"{letter}{n}.mp3"
    if not path.is_file(): bad.append(f"{letter}{n}: missing"); continue
    if n==46:
        if path.read_bytes()!=correction: bad.append("G46: does not exactly match Admin correction")
        else: print("G46: PASS (byte-for-byte Admin correction)")
        continue
    expected=float(ranges[n-1][1])-float(ranges[n-1][0])
    actual=duration(path)
    if abs(actual-expected)>0.35: bad.append(f"{letter}{n}: duration {actual:.2f}s expected {expected:.2f}s")
    else: print(f"{letter}{n}: PASS (duration {actual:.2f}s, Admin range {expected:.2f}s)")
files=list(CLIPS.glob("*.mp3"))
if len(files)!=75: bad.append(f"found {len(files)} MP3 files, expected exactly 75")
if bad:
    print("\nAUDIO_MAPPING_FAILED:\n"+"\n".join(bad)); raise SystemExit(2)
print("ADMIN_MAPPING_VERIFIED: all 75 player clips match Admin source ranges; separate G46-G48 player corrections exist.")
