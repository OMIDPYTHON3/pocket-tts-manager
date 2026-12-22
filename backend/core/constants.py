"""Application-wide constants."""
from __future__ import annotations

APP_NAME = "Pocket TTS Manager"
VERSION = "1.0.0"
API_VERSION = "1"

# ---------------------------------------------------------------------------
# Model archive (English FP32 pack from PocketTTS-Android-Engine v0.5.5)
# ---------------------------------------------------------------------------
MODEL_ID = "english-fp32"
MODEL_NAME = "Pocket TTS English (FP32)"
MODEL_LANGUAGE = "en-US"
MODEL_PRECISION = "fp32"
MODEL_URL = (
    "https://github.com/The-unknown-Shadowman/PocketTTS-Android-Engine/"
    "releases/download/v0.5.5/PocketTTS-english-FP32.zip"
)
MODEL_ARCHIVE_NAME = "PocketTTS-english-FP32.zip"
MODEL_ARCHIVE_SHA256 = "f2027032434a8616855c12f505fec8864bcbaccd42de43bdf69bff340fb411c4"
MODEL_ARCHIVE_SIZE = 207_764_771
MODEL_DOWNLOAD_SOURCE = "PocketTTS-Android-Engine v0.5.5 release asset"

# Relative path -> expected SHA-256 of the extracted file.  Sizes are stored in
# the same table so status checks can be done without hashing 440 MB on every
# poll; full verification hashes every file.
MODEL_FILES: dict[str, dict[str, object]] = {
    "manifest.json": {
        "size": 328,
        "sha256": "2a831830d4aeecf72f59c604b865572fcd6f76deff125ae1d8fb88764e2c0c2e",
    },
    "MODEL_LICENSE.txt": {
        "size": 1810,
        "sha256": "590118cb876598e06aa772e94d1dbf8e1bd712bc0dd81eac7fabcf9759ebcbbe",
    },
    "VOICE_ATTRIBUTION.md": {
        "size": 2001,
        "sha256": "a0b0bdc0c2d5d0736b8fe15ec5ba4cb6c107e131eb00c1d0e3dbf1026456bca8",
    },
    "models/flow_lm_flow.onnx": {
        "size": 39_081_891,
        "sha256": "cd2a6e2704621088778f4b6e969736a7117a2b75e6127349281b84d8969df36f",
    },
    "models/flow_lm_main.onnx": {
        "size": 302_364_168,
        "sha256": "2181b8d2b3f0633d8cadda9637a1beba45013f9ed6bf78ee45ec3216be1eb329",
    },
    "models/mimi_decoder.onnx": {
        "size": 41_412_445,
        "sha256": "25f979e6cca20742ded65edb7b963fba705c36ce420229df7edf3dc52c397bf0",
    },
    "models/mimi_encoder.onnx": {
        "size": 39_283_560,
        "sha256": "59ff3c6f5134792808a9d0480b0b64370be01893b7aa3cc01b89802f128248e3",
    },
    "models/text_conditioner.onnx": {
        "size": 16_388_310,
        "sha256": "6d66994acc358324667e22c56358125acd3e6d219f013e110dbc7b542595c3a2",
    },
    "models/tokenizer.model": {
        "size": 59_339,
        "sha256": "d461765ae179566678c93091c5fa6f2984c31bbe990bf1aa62d92c64d91bc3f6",
    },
    "voices/alba.wav": {
        "size": 479_310,
        "sha256": "ea726819f69bcb9bb7398fc2937645002c22c6a235b93d94da63d28434012c7e",
    },
}
MODEL_CORE_ONNX = (
    "models/flow_lm_main.onnx",
    "models/flow_lm_flow.onnx",
    "models/mimi_decoder.onnx",
    "models/mimi_encoder.onnx",
    "models/text_conditioner.onnx",
)

# ---------------------------------------------------------------------------
# Voices / uploads
# ---------------------------------------------------------------------------
ENGINE_SAMPLE_RATE = 24000
VOICE_MAX_UPLOAD_BYTES = 25 * 1024 * 1024          # 25 MB per uploaded recording
VOICE_CONVERT_MAX_UPLOAD_BYTES = 60 * 1024 * 1024  # 60 MB for imported profile zips
VOICE_MIN_DURATION_SEC = 0.5
VOICE_MAX_DURATION_SEC = 30.0
VOICE_ALLOWED_EXTENSIONS = (".wav", ".mp3", ".m4a", ".flac")
VOICE_IMPORT_EXTENSIONS = (".zip",)
VOICE_EXPORT_VERSION = 1
VOICE_NAME_MAX_LEN = 60
BUNDLED_VOICE_ID = "alba"

TTS_MAX_TEXT_CHARS = 20_000
TTS_MAX_TEXT_WORDS = 4_000

# ---------------------------------------------------------------------------
# Output formats
# ---------------------------------------------------------------------------
OUTPUT_FORMATS = ("wav", "flac", "mp3", "ogg")
SAMPLE_RATES = (16000, 22050, 24000, 44100, 48000)
QUALITY_LEVELS = ("standard", "high", "maximum")
GENERATION_MODES = ("stream", "auto_play", "generate_only")

# ---------------------------------------------------------------------------
# History / streaming
# ---------------------------------------------------------------------------
HISTORY_LIMIT_MIN = 10
HISTORY_LIMIT_MAX = 1000

TEXT_PREVIEW_CHARS = 240
