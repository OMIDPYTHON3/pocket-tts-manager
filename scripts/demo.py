#!/usr/bin/env python3
"""Generate a WAV file with the Pocket TTS native inference engine.

Usage:
    .venv/bin/python scripts/demo.py
    .venv/bin/python scripts/demo.py --text "Hello from Pocket TTS" --output outputs/hello.wav
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

from backend.core.constants import ENGINE_SAMPLE_RATE, MODEL_FILES  # noqa: E402
from backend.core.paths import MODEL_DIR, VOICES_DIR  # noqa: E402
from backend.inference.base import EngineConfig  # noqa: E402
from backend.inference.native_backend import NativeEngine  # noqa: E402

DEFAULT_TEXT = "Hello! Pocket TTS Manager is running locally on your machine."


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate speech with Pocket TTS")
    parser.add_argument("--text", default=DEFAULT_TEXT, help="Text to synthesize")
    parser.add_argument("--output", type=Path, default=ROOT / "outputs" / "demo.wav")
    parser.add_argument("--voice", default=str(MODEL_DIR / "voices" / "alba.wav"))
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args()

    missing = [rel for rel in MODEL_FILES if not (MODEL_DIR / rel).is_file()]
    if missing:
        print(
            "Model files are missing. Run: .venv/bin/python scripts/download_model.py",
            file=sys.stderr,
        )
        return 1
    voice = Path(args.voice)
    if not voice.is_file():
        print(f"Voice reference not found: {voice}", file=sys.stderr)
        return 1

    engine = NativeEngine()
    load_started = time.perf_counter()
    result = engine.load(
        EngineConfig(
            models_dir=MODEL_DIR / "models",
            voices_dir=VOICES_DIR,
            tokenizer_path=MODEL_DIR / "models" / "tokenizer.model",
            precision="fp32",
            temperature=0.3,
            lsd_steps=1,
            threads=max(1, args.threads),
            sentence_pause_ms=250,
            max_text_tokens=50,
        )
    )
    print(f"Model loaded in {result.load_seconds:.2f}s (RSS +{(result.rss_after_bytes - result.rss_before_bytes) / 1e6:.0f} MB)")

    started = time.perf_counter()
    stream = engine.start_stream(args.text, str(voice))
    chunks: list[np.ndarray] = []
    first_chunk_at: float | None = None
    try:
        while True:
            chunk = stream.read()
            if chunk is None:
                break
            if first_chunk_at is None:
                first_chunk_at = time.perf_counter() - started
            chunks.append(chunk)
    finally:
        stream.close()
        engine.unload()

    if not chunks:
        print("No audio was generated.", file=sys.stderr)
        return 1
    audio = np.concatenate(chunks).astype(np.float32, copy=False)
    output = args.output if args.output.is_absolute() else ROOT / args.output
    output.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(output), audio, ENGINE_SAMPLE_RATE, subtype="PCM_16")
    elapsed = time.perf_counter() - started
    duration = len(audio) / ENGINE_SAMPLE_RATE
    print(f"First audio chunk after {first_chunk_at:.2f}s, total {elapsed:.2f}s")
    print(f"Audio: {duration:.2f}s, {len(chunks)} chunks, realtime factor {duration / max(elapsed, 1e-6):.2f}x")
    print(f"Saved {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
