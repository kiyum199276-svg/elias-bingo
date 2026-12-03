#!/usr/bin/env python3
"""Export player clips using the exact original audio, ranges, and G46 override used by Admin."""
import base64, json, re, subprocess, tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
ADMIN=ROOT/"ELIAS_BINGO_AUTO_PATTERN_NEW_GAME_FIXED.html"
OUT=ROOT/"audio"/"segments"
html=ADMIN.read_text(encoding="utf-8")
am=re.search(r"const MY_VOICE_DATA='data:audio/mpeg;base64,([^']+)'",html)
rm=re.search(r"const MY_VOICE_SEGMENTS=(\[[\s\S]*?\]);",html)
marker="const MY_CORRECTION_VOICES={46:'data:audio/mpeg;base64,"
cp=html.find(marker)
ce=html.find("'};let myCorrectionAudio",cp)
if not am or not rm or cp<0 or ce<0: raise SystemExit("Admin sound source/mapping not found.")
source_bytes=base64.b64decode(am.group(1),validate=True)
ranges=json.loads(rm.group(1))
correction_bytes=base64.b64decode(html[cp+len(marker):ce],validate=True)
if len(ranges)!=75 or len(source_bytes)<1_000_000 or len(correction_bytes)<1_000:
    raise SystemExit("Admin sound assets failed integrity checks.")
OUT.mkdir(parents=True,exist_ok=True)
with tempfile.TemporaryDirectory() as td:
    temp=Path(td); original=temp/"admin-original.mp3"; wav=temp/"admin-original.wav"
    original.write_bytes(source_bytes)
    subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-i",str(original),"-vn","-ac","2","-ar","44100","-c:a","pcm_s16le",str(wav)],check=True)
    duration=float(subprocess.run(["ffprobe","-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",str(wav)],check=True,capture_output=True,text=True).stdout.strip())
    # Identical to Admin playMyVoiceNumber(n): range n-1, except exact G46 correction.
    for n in range(1,76):
        letter="BINGO"[(n-1)//15]; target=OUT/f"{letter}{n}.mp3"
        if n==46:
            target.write_bytes(correction_bytes)
            print(f"{letter}{n}: Admin G46 correction copied ({target.stat().st_size} bytes)")
            continue
        start,end=map(float,ranges[n-1])
        if end>duration: raise SystemExit(f"{letter}{n} ends at {end:.2f}s, source duration {duration:.2f}s")
        subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-i",str(wav),"-af",f"atrim=start={start}:end={end},asetpts=PTS-STARTPTS","-vn","-codec:a","libmp3lame","-q:a","3","-map_metadata","-1",str(target)],check=True)
        if not target.exists() or target.stat().st_size<128: raise SystemExit(f"Invalid {target.name}")
        check=subprocess.run(["ffmpeg","-v","error","-i",str(target),"-f","null","-"],capture_output=True,text=True)
        if check.returncode: raise SystemExit(f"{target.name} decode failed: {check.stderr}")
        print(f"{target.name}: Admin source range {start:.2f}s–{end:.2f}s, decoded")
files=list(OUT.glob("*.mp3"))
if len(files)!=75: raise SystemExit(f"Expected 75 clips, found {len(files)}")
print("ADMIN_AUDIO_EXPORT_PASSED: 75 clips exported with Admin's exact source and mapping.")
