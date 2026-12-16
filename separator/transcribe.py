"""Transcribe sung lyrics from an isolated vocal track with Whisper (GPU).

Usage: python transcribe.py <vocals audio> <phrases.json>
phrases.json = [{"start": s, "end": e}, ...] (sung phrases found by the app from the vocal energy)
Each phrase is transcribed on its own, so its start time is exactly when the singing starts.
Prints JSON progress lines, then a final line: {"chunks": [{"start": s, "end": e, "text": "..."}]}
"""
import json
import subprocess
import sys

import numpy as np
import torch
from imageio_ffmpeg import get_ffmpeg_exe
from transformers import pipeline

MODEL = "openai/whisper-large-v3-turbo"
SR = 16000


def say(**kw):
    print(json.dumps(kw), flush=True)


def detect_language(asr, clips):
    """Majority vote of Whisper's language guess over the longest sung phrases."""
    try:
        from collections import Counter
        longest = sorted(clips, key=len, reverse=True)[:6]
        if not longest:
            return None
        feats = asr.feature_extractor(longest, sampling_rate=SR, return_tensors="pt").input_features
        feats = feats.to(asr.model.device, asr.model.dtype)
        ids = asr.model.detect_language(feats)
        langs = [asr.tokenizer.decode([int(i)]).strip("<|>") for i in ids.flatten()]
        return Counter(langs).most_common(1)[0][0] or None
    except Exception as e:  # never fail transcription over this
        print(f"language detection skipped: {e}", file=sys.stderr)
        return None


def main():
    path, phrases_path = sys.argv[1], sys.argv[2]
    with open(phrases_path, encoding="utf-8") as f:
        phrases = json.load(f)

    cuda = torch.cuda.is_available()
    say(stage="loading", device="cuda" if cuda else "cpu")
    asr = pipeline(
        "automatic-speech-recognition",
        model=MODEL,
        dtype=torch.float16 if cuda else torch.float32,
        device="cuda:0" if cuda else "cpu",
    )
    pcm = subprocess.run(
        [get_ffmpeg_exe(), "-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"],
        capture_output=True, check=True,
    ).stdout
    audio = np.frombuffer(pcm, dtype=np.float32)

    clips = [audio[int(p["start"] * SR): int(p["end"] * SR)].copy() for p in phrases]
    lang = detect_language(asr, clips)
    say(stage="transcribing", language=lang)
    gen = {"task": "transcribe", "max_new_tokens": 96}  # an ~11 s phrase never needs more; stops runaway loops
    if lang:
        gen["language"] = lang  # lock the song's language so wordless ad-libs don't flip to another one
    texts = asr(
        [{"raw": c, "sampling_rate": SR} for c in clips],
        batch_size=8,
        generate_kwargs=gen,
    ) if clips else []

    chunks = [
        {"start": p["start"], "end": p["end"], "text": t["text"].strip()}
        for p, t in zip(phrases, texts)
        if t["text"].strip()
    ]
    say(chunks=chunks)


if __name__ == "__main__":
    main()
