# Pocket TTS Manager

A privacy-friendly, fully offline Text-to-Speech studio built around the **Pocket TTS English FP32** ONNX model. It combines a native C++ inference runtime (PocketTTS.cpp + ONNX Runtime) with a Python service layer and a planned mobile-first React interface for voice cloning, incremental WebSocket streaming and real-time playback.

Everything runs on your own machine: no cloud TTS, no API keys, no telemetry. Only the one-time model download requires network access.

> **Project status (early build):** the core Python backend (settings, paths, platform detection, model manager, voice library, audio pipeline, history, system monitor, generation orchestration), the patched native C++ engine and the model install script are implemented. The FastAPI route layer, React frontend and `setup.sh` / `start.sh` scripts are still under active development and are not yet included in this repository snapshot. See [Roadmap](#roadmap).

---

## Key features (design)

- **Voice library** – upload WAV / MP3 / M4A / FLAC recordings (0.5–30 s), automatically converted to 24 kHz mono 16-bit reference WAVs while the original upload is preserved untouched. Rename, preview, select, export/import profiles.
- **TTS Studio** – text editor, voice + mode selection, live progress, waveform player with seek, playback speed and volume, download and history.
- **Three generation modes** – `stream` (true incremental inference + simultaneous browser playback), `auto_play` (generate complete file, then play), `generate_only` (save only).
- **Real streaming** – the native engine generates PCM chunks as ONNX inference advances (first chunk after ~1 latent frame); it does not slice an already-finished WAV.
- **Audio controls** – speed & pitch (post-processed with Sonic), temperature, LSD steps, sentence pause, max tokens per segment (native parameters), output sample rate / format / channels / quality (FFmpeg post-processing).
- **Model manager** – resumable download with progress, SHA-256 + ZIP CRC verification, safe extraction, load/unload, file-level verification.
- **Performance page** – thread control, real CPU/RAM/process RSS measurements, TTFA, real-time factor, stored benchmark comparisons, thermal readings when the OS exposes them.
- **Cross-platform** – target platforms are Linux x86_64, Linux ARM64 and Windows x86_64; macOS arm64 is used for development.

## Requirements

| Dependency | Version / notes |
| --- | --- |
| Python | 3.11 – 3.14 (tested on 3.14) |
| FFmpeg + ffprobe | 6.x or newer, with `libmp3lame`, `flac`, `libvorbis` |
| ONNX Runtime | 1.30.0 (C++ headers + library for the native engine, or Python wheel) |
| C++ toolchain | CMake ≥ 3.18, a C++17 compiler (GCC/Clang/MSVC) |
| Node.js + npm | Only needed once the frontend is present |
| Disk | ~2 GB free (model archive 208 MB, extracted model ~660 MB, Python venv, build files) |

The native engine was tested on Alpine Linux aarch64 (musl) with ONNX Runtime 1.30.0, GCC and CMake.

## Installation (from source)

The commands below install the components that currently exist in the repository. Once `scripts/setup.sh` is added, it will wrap these steps.

### 1. Clone the repository

```bash
git clone https://github.com/OMIDPYTHON3/pocket-tts-manager.git
cd pocket-tts-manager
```

### 2. System packages

**Debian / Ubuntu**

```bash
sudo apt update
sudo apt install -y python3 python3-venv python3-pip ffmpeg build-essential cmake git curl unzip
# C++ ONNX Runtime (headers + lib). Install the official prebuilt release matching
# your architecture/version if your distro does not package it:
#   https://github.com/microsoft/onnxruntime/releases
sudo apt install -y libonnxruntime-dev || true
```

**Fedora**

```bash
sudo dnf install -y python3 python3-pip ffmpeg gcc-c++ cmake git curl unzip onnxruntime-devel
```

**Alpine Linux (musl)**

```bash
sudo apk add python3 py3-pip py3-virtualenv ffmpeg build-base cmake git curl unzip \
             onnxruntime onnxruntime-dev py3-onnxruntime
```

**Windows (x86_64)**

Install Python 3.11+, Git, CMake, Visual Studio Build Tools (C++ workload) and FFmpeg, then use the "x64 Native Tools Command Prompt". ONNX Runtime C++ is available from the official releases (`onnxruntime-win-x64-1.30.0.zip`); pass its folder with `-DONNXRUNTIME_ROOT=...` to CMake.

### 3. Python virtual environment

```bash
# Linux / macOS
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements-core.txt -r requirements-inference.txt
```

```powershell
# Windows PowerShell
py -3 -m venv .venv
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r requirements-core.txt -r requirements-inference.txt
```

> **Alpine Linux note:** `pip install onnxruntime` fails because no musl wheel is published. Use the system package (`apk add py3-onnxruntime`) and make it importable from the virtualenv:
>
> ```bash
> SITE="$(.venv/bin/python -c 'import site; print(site.getsitepackages()[0])')"
> cp -r /usr/lib/python3.*/site-packages/onnxruntime "$SITE/"
> cp -r /usr/lib/python3.*/site-packages/onnxruntime-*.dist-info "$SITE/" 2>/dev/null || true
> # make sure the shared library symlink is resolvable
> ln -sf /usr/lib/libonnxruntime.so.1.30.0 "$SITE/onnxruntime/capi/libonnxruntime.so.1" 2>/dev/null || true
> ```
>
> Verify with `.venv/bin/python -c "import onnxruntime; print(onnxruntime.__version__)"`.

### 4. Build the native inference engine

The C++ runtime vendors SentencePiece (static), Sonic and dr_libs, so the build only needs ONNX Runtime and a C++17 compiler.

```bash
cmake -S backend/native -B backend/native/build -DCMAKE_BUILD_TYPE=Release
cmake --build backend/native/build -j"$(nproc)"
```

This produces `backend/app/native_lib/libpockettts.so` (`.dylib` on macOS, `.dll` on Windows). The build copies it there automatically. If ONNX Runtime is not in a default location:

```bash
cmake -S backend/native -B backend/native/build \
  -DCMAKE_BUILD_TYPE=Release \
  -DONNXRUNTIME_ROOT=/path/to/onnxruntime
```

Set `POCKETTTS_NATIVE_LIB=/absolute/path/to/libpockettts.so` to override the library location at runtime.

### 5. Download and verify the model

```bash
.venv/bin/python scripts/download_model.py
```

This downloads `PocketTTS-english-FP32.zip` (207,764,771 bytes) from the PocketTTS-Android-Engine v0.5.5 release, verifies its SHA-256 (`f2027032434a8616855c12f505fec8864bcbaccd42de43bdf69bff340fb411c4`) and ZIP CRCs, and extracts it to `models/pockettts-english-fp32/`. The download is resumable: interrupting it keeps a `.part` file that the next run continues from.

Install from a manually downloaded archive:

```bash
.venv/bin/python scripts/download_model.py --zip /path/to/PocketTTS-english-FP32.zip
```

Other options:

```bash
.venv/bin/python scripts/download_model.py --status   # JSON status / progress
.venv/bin/python scripts/download_model.py --verify   # full SHA-256 check of installed files
```

### 6. Run

> The FastAPI application entry point and startup scripts are not part of this snapshot yet. Once added, the server will listen on `http://127.0.0.1:8765` by default (set `POCKETTTS_HOST` / `POCKETTTS_PORT` to override), and usage will be:

```bash
./scripts/start.sh        # Linux
scripts\start.ps1         # Windows
```

### Manual inference smoke test (current snapshot)

With the venv activated, the model installed and the native library built, the Python service layer can be exercised directly:

```bash
.venv/bin/python - <<'PY'
from pathlib import Path
from backend.inference.native_backend import NativeEngine
from backend.inference.base import EngineConfig
from backend.core.paths import MODEL_DIR, VOICES_DIR

engine = NativeEngine()
result = engine.load(EngineConfig(
    models_dir=MODEL_DIR / "models",
    voices_dir=VOICES_DIR,
    tokenizer_path=MODEL_DIR / "models" / "tokenizer.model",
    precision="fp32", temperature=0.3, lsd_steps=1,
    threads=2, sentence_pause_ms=250, max_text_tokens=50,
))
print("loaded in", result.load_seconds, "s")
stream = engine.start_stream("Hello from Pocket TTS.", str(MODEL_DIR / "voices" / "alba.wav"))
chunks = []
while (chunk := stream.read()) is not None:
    chunks.append(chunk)
stream.close()
print("generated", sum(len(c) for c in chunks), "samples")
engine.unload()
PY
```

## Model details

| Property | Value |
| --- | --- |
| Model | Pocket TTS English FP32 (`english-fp32`, en-US) |
| Release | [The-unknown-Shadowman/PocketTTS-Android-Engine v0.5.5](https://github.com/The-unknown-Shadowman/PocketTTS-Android-Engine/releases/tag/v0.5.5) |
| Archive | `PocketTTS-english-FP32.zip` — 207,764,771 bytes |
| SHA-256 | `f2027032434a8616855c12f505fec8864bcbaccd42de43bdf69bff340fb411c4` |
| Install path | `models/pockettts-english-fp32/` |
| Sample rate | 24 kHz mono (native engine output) |
| Components | `flow_lm_main.onnx`, `flow_lm_flow.onnx`, `mimi_encoder.onnx`, `mimi_decoder.onnx`, `text_conditioner.onnx`, `tokenizer.model`, `voices/alba.wav` |

If you prefer to download manually, place the ZIP at `models/.downloads/PocketTTS-english-FP32.zip` and run the install command with `--zip`.

## Project layout

```text
pocket-tts-manager/
├── backend/
│   ├── core/
│   │   ├── constants.py        # Model hashes/sizes, limits, defaults, enums
│   │   ├── paths.py            # Every project data path
│   │   ├── platform_info.py    # OS/arch detection, venv Python, FFmpeg, ORT, native lib
│   │   └── settings.py         # Pydantic settings model, ranges, parameter metadata, store
│   ├── inference/
│   │   ├── base.py             # Engine interface, config, errors
│   │   ├── native_backend.py   # ctypes binding for libpockettts
│   │   └── manager.py          # Load/unload state machine, generation lease, metrics
│   ├── services/
│   │   ├── audio.py            # FFmpeg encode/convert, waveform peaks, probing
│   │   ├── model_manager.py    # Download/verify/extract/status
│   │   ├── voices.py           # Voice profiles, conversion, import/export
│   │   ├── history.py          # Persistent generation history
│   │   ├── system.py           # CPU/RAM/thermal/disk monitor + benchmark store
│   │   └── tts.py              # Generation orchestration (REST + benchmark)
│   ├── native/
│   │   ├── pocket_tts.cpp      # Vendored PocketTTS.cpp runtime + C API + Sonic FX
│   │   ├── CMakeLists.txt
│   │   └── third_party/        # sentencepiece, sonic, dr_libs
│   └── app/native_lib/         # Built native library output (git-ignored)
├── scripts/
│   └── download_model.py       # Resumable, verified model installer
├── requirements-core.txt
├── requirements-inference.txt
├── requirements.txt
└── docs/                       # Model/voice/third-party attribution (being populated)
```

Runtime data folders are created automatically inside the project directory: `models/`, `voices/`, `outputs/`, `history/`, `logs/`, `config/`.

## How it works

1. **Inference** – `libpockettts.so` wraps PocketTTS.cpp, which loads the five ONNX graphs into ONNX Runtime CPU sessions. A generation lease allows only one active generation at a time.
2. **True incremental streaming** – `ptt_stream_start_ex` launches a C++ worker that runs the autoregressive Flow-LM and Mimi decoder and queues PCM chunks as they are produced (the first chunk is a single latent frame, 80 ms at 24 kHz; later chunks contain several frames). Python reads each chunk as soon as it is ready and forwards it over a WebSocket.
3. **Voice conditioning** – each profile's reference WAV has a unique filename, so the engine's embedding and KV snapshot caches (`.cache/<id>.emb` / `.kv`) never collide between voices.
4. **Post-processing** – speech speed and pitch are applied with the Sonic library inside the native stream. For saved files FFmpeg (or libsndfile for native WAV) handles resampling, channels, format and quality. Streaming always delivers 24 kHz mono PCM.
5. **Settings** – every control records whether it is a native engine parameter or a post-processing step, so the UI can be honest about what each setting changes.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `No matching distribution found for onnxruntime` on Alpine | Install the system package and copy it into the venv (see the Alpine note above). |
| Native library not found | Re-run the CMake build; confirm `backend/app/native_lib/libpockettts.so` exists or set `POCKETTTS_NATIVE_LIB`. |
| `undefined symbol` / ONNX Runtime errors while loading the native library | Ensure the C++ ONNX Runtime version matches 1.30.x and was configured with `--exclude-libs,ALL` (already set in `CMakeLists.txt`). |
| Model download rejected | The archive failed SHA-256 or CRC verification. Delete `models/.downloads/` and retry. |
| FFmpeg errors on export | Check that your FFmpeg build includes `libmp3lame`, `flac` and `libvorbis` (`ffmpeg -encoders`). |

## Roadmap

- [ ] FastAPI REST + WebSocket API and application entry point
- [ ] React + TypeScript + Vite + Tailwind frontend (8 pages, mobile-first dark UI)
- [ ] Cross-platform `setup.sh` / `start.sh` / `stop.sh` / `status.sh` and PowerShell equivalents
- [ ] Python ONNX Runtime backend (fallback for platforms without the native build)
- [ ] Automated test suite and end-to-end verification report

## Technology

FastAPI · Uvicorn · Pydantic · ONNX Runtime · NumPy · SoundFile · FFmpeg · C++17 / CMake · (React, TypeScript, Vite, Tailwind CSS, shadcn/ui, Lucide — frontend in progress)

## Licenses and attribution

- **PocketTTS.cpp** runtime: MIT (see `backend/native/LICENSE.PocketTTS.cpp`).
- **SentencePiece**: Apache-2.0 (vendored in `backend/native/third_party/sentencepiece`).
- **Sonic**: Apache-2.0 (vendored in `backend/native/third_party/sonic`).
- **dr_libs** (`dr_wav`, `dr_mp3`, `dr_flac`): public domain / MIT-0 (vendored).
- **Pocket TTS model weights**: governed by their own model license; review the model card and license shipped with the PocketTTS release before use.
