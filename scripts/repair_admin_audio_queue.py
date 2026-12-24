#!/usr/bin/env python3
"""Patch the Admin caller so every spoken announcement shares one guarded queue."""
from pathlib import Path
import re

path = Path("ELIAS_BINGO_AUTO_PATTERN_NEW_GAME_FIXED.html")
html = path.read_text(encoding="utf-8")

def replace_once(old, new, label):
    global html
    count = html.count(old)
    if count != 1:
        raise SystemExit(f"{label}: expected exactly one match, found {count}")
    html = html.replace(old, new, 1)

replace_once(
    "let myVoiceAudio=null, myVoiceStopAt=0;",
    """let myVoiceAudio=null, myVoiceStopAt=0;
let bingoAnnouncementQueue=Promise.resolve();
const activeBingoAudioElements=new Set();
function enqueueBingoAnnouncement(task){
 const run=bingoAnnouncementQueue.catch(()=>false).then(()=>task());
 bingoAnnouncementQueue=run.catch(error=>{console.warn('Bingo announcement queue:',error);return false;});
 return run;
}
function hasActiveBingoAudio(except){
 for(const audio of activeBingoAudioElements){if(audio!==except&&!audio.paused&&!audio.ended)return true;}
 for(const audio of document.querySelectorAll('audio')){if(audio!==except&&!audio.paused&&!audio.ended)return true;}
 return false;
}
function stopAllBingoAudio(){
 for(const audio of Array.from(activeBingoAudioElements)){try{audio.pause();audio.currentTime=0;}catch(e){}}
 if(window.speechSynthesis)speechSynthesis.cancel();
 if(typeof bingoCueContext!=='undefined'&&bingoCueContext&&bingoCueContext.state==='running')bingoCueContext.suspend().catch(()=>{});
 if(typeof eliasAnnouncementAudio!=='undefined'&&eliasAnnouncementAudio){try{eliasAnnouncementAudio.pause();eliasAnnouncementAudio.currentTime=0;}catch(e){}}
}""",
    "install shared queue and active-audio registry",
)

pattern = re.compile(r"async function playMyVoiceNumber\(n\)\{[\s\S]*?\n\}")
match = pattern.search(html)
if not match:
    raise SystemExit("Admin playMyVoiceNumber() was not found")
new_player = """async function playMyVoiceNumber(n,onPlaybackStart){
  const a=getMyVoiceAudio();let player=a,seg=MY_VOICE_SEGMENTS[n-1];
  if(MY_CORRECTION_VOICES[n]){a.pause();if(myCorrectionAudio){myCorrectionAudio.pause();myCorrectionAudio.currentTime=0;}myCorrectionAudio=new Audio(MY_CORRECTION_VOICES[n]);player=myCorrectionAudio;seg=null;}
  else if(!seg)return false;
  return new Promise(async resolve=>{
    let done=false,poll=null,guard=null,started=false;
    const cleanup=()=>{player.removeEventListener('ended',onEnded);player.removeEventListener('error',onError);player.removeEventListener('pause',onPause);player.removeEventListener('playing',onPlaying);player.removeEventListener('timeupdate',checkEnd);if(poll)clearInterval(poll);if(guard)clearTimeout(guard);activeBingoAudioElements.delete(player);};
    const finish=(ok=true)=>{if(done)return;done=true;cleanup();if(seg||!ok)player.pause();resolve(ok);};
    const checkEnd=()=>{if(seg&&player.currentTime>=seg[1]-0.03)finish(true);};
    const onEnded=()=>finish(true),onError=()=>finish(false),onPause=()=>finish(!!seg&&player.currentTime>=seg[1]-0.1);
    const onPlaying=()=>{if(hasActiveBingoAudio(player)){console.error('Bingo audio overlap blocked');finish(false);return;}activeBingoAudioElements.add(player);if(!started){started=true;if(typeof onPlaybackStart==='function')onPlaybackStart();}};
    try{
      player.pause();
      if(seg){myVoiceStopAt=seg[1];player.currentTime=seg[0];}
      player.addEventListener('ended',onEnded,{once:true});
      player.addEventListener('error',onError,{once:true});
      player.addEventListener('pause',onPause);
      player.addEventListener('playing',onPlaying);
      player.addEventListener('timeupdate',checkEnd);
      poll=setInterval(checkEnd,100);
      const expected=seg?Math.max(4000,(seg[1]-seg[0])*2500+4000):30000;
      guard=setTimeout(()=>finish(false),expected);
      await player.play();
    }catch(e){finish(false);}
  });
}"""
html = html[:match.start()] + new_player + html[match.end():]

replace_once("function previewMyVoice(){playMyVoiceNumber(1);}",
             "function previewMyVoice(){speak(spokenCall(1));}",
             "queue the preview sound")

speak_pattern = re.compile(r"async function speak\(text\)\{[\s\S]*?\n\}")
speak_match = speak_pattern.search(html)
if not speak_match:
    raise SystemExit("Admin speak() was not found")
new_speak = """async function speak(text,onPlaybackStart){
 let started=false;
 const markStart=()=>{if(started)return;started=true;if(typeof onPlaybackStart==='function')onPlaybackStart();};
 return enqueueBingoAnnouncement(async()=>{
  if(!s.sound){markStart();return false;}
  const match=Array.from({length:75},(_,i)=>i+1).find(n=>spokenCall(n)===text);
  if(match){const played=await playMyVoiceNumber(match,markStart);if(!played)markStart();return played;}
  if(!('speechSynthesis' in window)){msg('ይህ ብራውዘር የድምፅ ማንበብን አይደግፍም።');markStart();return false;}
  const voice=getAmharicVoice();
  if(!voice){msg('የአማርኛ ድምፅ በስልክህ/Chrome ላይ አልተገኘም። የGoogle Text-to-Speech ውስጥ Amharic ድምፅ ጫን።');markStart();return false;}
  await new Promise(resolve=>{const u=new SpeechSynthesisUtterance(text);u.lang=voice.lang;u.voice=voice;u.rate=0.88;u.pitch=1;u.onstart=markStart;u.onend=()=>resolve();u.onerror=()=>{markStart();resolve();};speechSynthesis.speak(u);});
  return true;
 });
}"""
html = html[:speak_match.start()] + new_speak + html[speak_match.end():]

replace_once(
    "function playKartelaAudioPart(src,start,end){return new Promise(resolve=>{try{const a=new Audio(src);let done=false;const finish=()=>{if(done)return;done=true;a.pause();a.ontimeupdate=null;resolve();};a.preload='auto';a.onloadedmetadata=()=>{a.currentTime=start;const p=a.play();if(p&&p.catch)p.catch(finish);};a.ontimeupdate=()=>{if(a.currentTime>=end)finish();};a.onended=finish;a.onerror=finish;}catch(e){resolve();}});}",
    "function playKartelaAudioPart(src,start,end){return new Promise(resolve=>{try{const a=new Audio(src);let done=false;const cleanup=()=>{a.ontimeupdate=null;a.onended=null;a.onerror=null;a.onpause=null;a.onplaying=null;activeBingoAudioElements.delete(a);};const finish=()=>{if(done)return;done=true;cleanup();a.pause();resolve();};a.preload='auto';a.onloadedmetadata=()=>{a.currentTime=start;const p=a.play();if(p&&p.catch)p.catch(finish);};a.onplaying=()=>{if(hasActiveBingoAudio(a)){console.error('Bingo audio overlap blocked');finish();return;}activeBingoAudioElements.add(a);};a.onpause=finish;a.ontimeupdate=()=>{if(a.currentTime>=end)finish();};a.onended=finish;a.onerror=finish;}catch(e){resolve();}});}",
    "track winner announcement audio",
)

replace_once("kartelaAnnouncementQueue=kartelaAnnouncementQueue.then(async()=>{",
             "kartelaAnnouncementQueue=enqueueBingoAnnouncement(async()=>{",
             "serialize winner audio behind number calls")
replace_once(
    "kartelaAnnouncementQueue=enqueueBingoAnnouncement(async()=>{\n   // Kartela 1",
    "kartelaAnnouncementQueue=enqueueBingoAnnouncement(async()=>{\n   if(!s.sound)return false;\n   // Kartela 1",
    "skip queued winner audio when sound is off",
)

replace_once(
    "    s.called.push(n);document.getElementById('current').textContent=letter(n)+'-'+n;renderCalledNumberBall(n);save();renderBoard();broadcastTV();\n    await speak(spokenCall(n));",
    "    s.called.push(n);save();\n    await speak(spokenCall(n),()=>{document.getElementById('current').textContent=letter(n)+'-'+n;renderCalledNumberBall(n);renderBoard();broadcastTV();});",
    "sync Admin board to actual audio start",
)
replace_once(
    "function toggleSound(){s.sound=!s.sound;if(!s.sound){if(window.speechSynthesis)speechSynthesis.cancel();if(eliasAnnouncementAudio){eliasAnnouncementAudio.pause();eliasAnnouncementAudio.currentTime=0;}}save();render();}",
    "function toggleSound(){s.sound=!s.sound;if(!s.sound)stopAllBingoAudio();save();render();}",
    "stop all caller and winner audio when sound is turned off",
)

if "if(isNumberCall)await new Promise(resolve=>setTimeout(resolve,1200))" in html:
    raise SystemExit("Unexpected player-page fixed delay found in Admin file")
if "kartelaAnnouncementQueue=enqueueBingoAnnouncement" not in html or "function enqueueBingoAnnouncement" not in html:
    raise SystemExit("Shared announcement queue was not installed")
if "await speak(spokenCall(n),()=>{" not in html:
    raise SystemExit("Playback-synchronized Admin board callback was not installed")
path.write_text(html,encoding="utf-8")
print("ADMIN_AUDIO_QUEUE_PATCH_PASSED")
