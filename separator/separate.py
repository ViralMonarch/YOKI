"""Local vocal separation with Demucs (htdemucs) on the GPU.

Usage: python separate.py <input audio> <output dir>
Writes <out>/vocals.mp3 and <out>/no_vocals.mp3.
Prints JSON progress lines to stdout: {"stage": ..., "progress": 0..1}
"""
import json
import subprocess
import sys

import numpy as np
import torch
from imageio_ffmpeg import get_ffmpeg_exe
from demucs.apply import apply_model
from demucs.pretrained import get_model

FFMPEG = get_ffmpeg_exe()
SR = 44100


def say(stage, progress=None, **extra):
    print(json.dumps({"stage": stage, "progress": progress, **extra}), flush=True)


def decode(path):
    # Any format ffmpeg understands -> float32 stereo 44.1k
    out = subprocess.run(
        [FFMPEG, "-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"],
        capture_output=True, check=True,
    ).stdout
    return np.frombuffer(out, dtype=np.float32).reshape(-1, 2).T.copy()


def encode(wav, path):
    pcm = np.ascontiguousarray(wav.T.astype(np.float32)).tobytes()
    subprocess.run(
        [FFMPEG, "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-",
         "-c:a", "libmp3lame", "-b:a", "256k", path],
        input=pcm, check=True,
    )


def main():
    src, outdir = sys.argv[1], sys.argv[2]
    device = "cuda" if torch.cuda.is_available() else "cpu"
    say("loading", 0.02, device=device)
    model = get_model("htdemucs")
    model.eval()

    say("decoding", 0.05)
    wav = torch.from_numpy(decode(src))
    if wav.shape[1] < SR:
        raise SystemExit("Audio is too short or could not be decoded")

    # Same normalisation the Demucs CLI uses
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    wav = (wav - mean) / std

    say("separating", 0.1)
    with torch.no_grad():
        sources = apply_model(model, wav[None], device=device, split=True, overlap=0.25,
                              shifts=1, progress=True)[0]
    sources = sources * std + mean

    vi = model.sources.index("vocals")
    vocals = sources[vi].cpu().numpy()
    no_vocals = (sources.sum(0) - sources[vi]).cpu().numpy()

    say("encoding", 0.92)
    encode(no_vocals, f"{outdir}/no_vocals.mp3")
    encode(vocals, f"{outdir}/vocals.mp3")
    say("done", 1.0)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as e:
        print((e.stderr or b"").decode(errors="ignore")[-400:] or "ffmpeg failed", file=sys.stderr)
        sys.exit(2)
