"""Talk to Plutus (v68): the recordings played at the start of a live conversation and while the guide searches the documents.

One file per language, in the guide's own voice (Charon, male, Indian-English accent; there is no voice picker):
    audio/live/intro-<Voice>-<lang>.m4a      the welcome, played the instant "Talk to Plutus" is tapped (the mic, the token and
                                              the connection open behind it)
    audio/live/filler-<Voice>-<lang>-<n>.m4a  "let me check the report", played while search_report runs (n = 1..3)
The words are in audio/live/intro.json. Until a file exists the guide says the welcome itself (a few seconds slower) and
searches in silence, so nothing breaks without them.

Made with Gemini text-to-speech (the same voice names as the Live guide) -> 24 kHz PCM -> ffmpeg AAC .m4a:
    GEMINI_API_KEY=... python scripts/live_clips.py                 # everything missing
    python scripts/live_clips.py --kind intro                       # only some
    python scripts/live_clips.py --force                            # remake (after changing intro.json)
Files that exist are skipped and the run stops cleanly when the day's free quota is gone, so run it again the next day
(Actions -> live-clips -> Run workflow) until it says nothing is left. The key is a GitHub secret, never a file.
TTS models: TTS_MODELS (comma-separated), default gemini-3.1-flash-tts-preview,gemini-2.5-flash-preview-tts.
Optional since v70: the Worker makes the same clips itself on first use (GET /live-clip), so this is only a backup.
"""
from __future__ import annotations

import argparse
import base64
import re
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

import requests

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "audio" / "live"
VOICES = ["Charon"]                   # the one voice of Talk to Plutus (js/voice.js LIVE_STYLE, worker LIVE_STYLE)
LANGS = ["en", "hi"]
MAX_FILLERS = 3                     # js/talk.js FILLERS
RATE = 24000
RPM = 3                             # free tier: about 3 requests a minute per model
STYLE = {"en": "Say this warmly and clearly, at a natural unhurried pace, in a man's voice with an Indian English accent, as a well-educated Indian speaker would:",
         "hi": "Say this in Hindi, warmly and clearly, at a natural unhurried pace:"}


def jobs(intro: dict, voices, kinds) -> list[tuple[str, str, str, str]]:
    """(file name, voice, language, text) for everything wanted."""
    out = []
    for v in voices:
        for lang in LANGS:
            if "intro" in kinds:
                out.append((f"intro-{v}-{lang}.m4a", v, lang, " ".join(intro[lang])))
                for page in ("screen", "stress"):                       # v71: the Screener and Stress test welcomes
                    if intro.get(f"{page}_{lang}"):
                        out.append((f"intro_{page}-{v}-{lang}.m4a", v, lang, " ".join(intro[f"{page}_{lang}"])))
            if "filler" in kinds:
                for n, text in enumerate((intro.get(f"filler_{lang}") or [])[:MAX_FILLERS], 1):
                    out.append((f"filler-{v}-{lang}-{n}.m4a", v, lang, text))
    return out


class Quota(Exception):
    pass


def tts(key: str, model: str, voice: str, lang: str, text: str) -> bytes:
    # v129: the newer TTS models speak every word they get, so the style instruction goes in systemInstruction and only
    # the words to say are in the text (the 2.5 preview models still take it as a leading direction)
    gen = {"responseModalities": ["AUDIO"], "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}}}
    if re.search(r"2\.5-.*tts", model):
        body = {"contents": [{"parts": [{"text": f"{STYLE[lang]} {text}"}]}], "generationConfig": gen}
    else:
        style = re.sub(r"^Say this\s*", "Speak ", STYLE[lang]).rstrip(":") + "."
        body = {"systemInstruction": {"parts": [{"text": style}]}, "contents": [{"role": "user", "parts": [{"text": text}]}], "generationConfig": gen}
    r = requests.post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        headers={"x-goog-api-key": key, "Content-Type": "application/json"},
        json=body,
        timeout=90)
    if r.status_code == 400 and "systemInstruction" in body:   # a model that takes no system instruction: the plain words
        body = {k: v for k, v in body.items() if k != "systemInstruction"}
        r = requests.post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                          headers={"x-goog-api-key": key, "Content-Type": "application/json"}, json=body, timeout=90)
    if r.status_code == 429:
        raise Quota(r.text[:200])
    r.raise_for_status()
    for part in r.json()["candidates"][0]["content"]["parts"]:
        d = part.get("inlineData") or {}
        if d.get("data"):
            return base64.b64decode(d["data"])
    raise RuntimeError("no audio in the answer")


def trim(pcm: bytes, quiet: int = 300) -> bytes:
    """Silence off both ends (keeping 0.15 s before and 0.1 s after the words), so the welcome starts at once."""
    import array
    a = array.array("h"); a.frombytes(pcm[: len(pcm) // 2 * 2])
    frame = RATE // 100
    loud = [i for i in range(0, len(a) - frame, frame) if max(abs(x) for x in a[i:i + frame]) > quiet]
    if not loud:
        return pcm
    s, e = max(0, loud[0] - int(RATE * 0.15)), min(len(a), loud[-1] + frame + int(RATE * 0.1))
    return a[s:e].tobytes()


def to_m4a(pcm: bytes, dest: pathlib.Path) -> None:
    with tempfile.NamedTemporaryFile(suffix=".pcm") as f:
        f.write(pcm); f.flush()
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(RATE), "-ac", "1", "-i", f.name,
                        "-af", "afade=t=in:d=0.01", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", str(dest)], check=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", action="append", choices=VOICES)
    ap.add_argument("--kind", choices=["intro", "filler"])
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    keys = [k for k in (os.environ.get(n, "").strip() for n in ("GEMINI_API_KEY", "GEMINI_API_KEY_2", "GEMINI_API_KEY_3")) if k]
    if not keys:
        print("set GEMINI_API_KEY (a GitHub secret in the workflow)"); return 1
    models = [m.strip() for m in os.environ.get("TTS_MODELS", "gemini-3.1-flash-tts-preview,gemini-2.5-flash-preview-tts").split(",") if m.strip()]
    intro = json.loads((OUT / "intro.json").read_text(encoding="utf-8"))
    todo = [j for j in jobs(intro, a.voice or VOICES, [a.kind] if a.kind else ["intro", "filler"]) if a.force or not (OUT / j[0]).exists()]
    if not todo:
        print("nothing left to make"); return 0
    slots = [(k, m) for m in models for k in keys]
    dead: set = set()
    ready: dict = {}
    made = 0
    for name, voice, lang, text in todo:
        pcm = None
        while pcm is None:
            live = [s for s in slots if s not in dead]
            if not live:
                print(f"made {made}; the day's text-to-speech quota is used up - run again tomorrow ({len(todo) - made} left)"); return 0
            now = time.time()
            free = [s for s in live if ready.get(s, 0) <= now]
            if not free:
                time.sleep(max(0.5, min(ready[s] for s in live) - now)); continue
            s = free[0]; ready[s] = now + 60 / RPM + 1
            try:
                pcm = tts(s[0], s[1], voice, lang, text)
            except Quota:
                dead.add(s)
            except Exception as e:  # noqa: BLE001
                print(f"{name}: {s[1]}: {str(e)[:200]}"); dead.add(s)
        to_m4a(trim(pcm), OUT / name)
        made += 1
        print(f"made {name}")
    print(f"done: {made} made"); return 0


if __name__ == "__main__":
    sys.exit(main())
