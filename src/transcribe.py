"""Reads clips on stdin, writes one JSON line per clip on stdout.

Clip format: byte count and a newline, then that many bytes of 16 kHz mono
16-bit audio. Nothing is written to disk and speech is never logged.
"""
import json
import os
import sys

import numpy as np
from faster_whisper import WhisperModel

def reply(**message):
    print(json.dumps(message), flush=True)


GPU = os.environ.get("WHISPER_DEVICE") == "cuda"

# If the container runs out of memory, stop this process and not the bot itself:
# this one restarts in seconds, while losing the bot drops it from the call.
try:
    with open("/proc/self/oom_score_adj", "w") as f:
        f.write("1000")
except OSError:
    pass


def load():
    model = WhisperModel(
        os.environ.get("WHISPER_MODEL") or "small.en",
        device="cuda" if GPU else "cpu",
        compute_type="auto" if GPU else "int8",  # auto: the fastest this card supports
        cpu_threads=int(os.environ.get("WHISPER_THREADS") or "4"),
        download_root=os.environ.get("MODEL_DIR") or None,
    )
    if GPU:  # some driver problems only show up on first use, so use it once now
        list(model.transcribe(np.zeros(16000, np.float32), language="en", vad_filter=False)[0])
    return model


try:
    model = load()
except Exception as error:
    if not GPU:
        raise
    reply(gpuProblem=str(error).splitlines()[0][:300] or type(error).__name__)
    sys.exit(1)


def transcribe(audio):
    segments, _ = model.transcribe(
        audio,
        language=os.environ.get("WHISPER_LANGUAGE", "en"),
        beam_size=5 if GPU else 1,  # a GPU has time to consider more wordings
        vad_filter=True,
        condition_on_previous_text=False,
    )
    # Whisper invents text for noise; these two scores catch most of it.
    segments = list(segments)
    kept = [s for s in segments if s.no_speech_prob < 0.6 and s.avg_logprob > -1.0]
    return {
        "text": " ".join(s.text.strip() for s in kept).strip(),
        "score": sum(s.avg_logprob for s in kept) / len(kept) if kept else None,
        "rejected": len(segments) - len(kept),
        # Two-word clips like "good bot" often score low, so the bot checks these for its own commands.
        "unsure": " ".join(s.text.strip() for s in segments if s not in kept).strip(),
    }


reply(ready=True, device="NVIDIA GPU" if GPU else "CPU")
while header := sys.stdin.buffer.readline():
    pcm = sys.stdin.buffer.read(int(header))
    try:
        reply(**transcribe(np.frombuffer(pcm, np.int16).astype(np.float32) / 32768))
    except Exception as error:
        reply(text="", error=type(error).__name__)
