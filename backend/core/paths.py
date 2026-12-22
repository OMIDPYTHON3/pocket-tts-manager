"""Filesystem layout for Pocket TTS Manager.

Every runtime artefact (models, voices, outputs, history, config, logs) lives
inside the project directory.  Paths are derived from this file so the project
can be moved or cloned anywhere on Linux, macOS or Windows.
"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

BACKEND_DIR = ROOT / "backend"
NATIVE_SRC_DIR = BACKEND_DIR / "native"
NATIVE_LIB_DIR = BACKEND_DIR / "app" / "native_lib"
FRONTEND_DIR = ROOT / "frontend"
FRONTEND_DIST = FRONTEND_DIR / "dist"

MODELS_DIR = ROOT / "models"
MODEL_DIR_NAME = "pockettts-english-fp32"
MODEL_DIR = MODELS_DIR / MODEL_DIR_NAME
DOWNLOADS_DIR = MODELS_DIR / ".downloads"

VOICES_DIR = ROOT / "voices"
VOICES_TMP_DIR = VOICES_DIR / ".tmp"
VOICES_CACHE_DIR = VOICES_DIR / ".cache"

OUTPUTS_DIR = ROOT / "outputs"
OUTPUTS_TMP_DIR = OUTPUTS_DIR / ".tmp"

HISTORY_DIR = ROOT / "history"
HISTORY_FILE = HISTORY_DIR / "history.json"
PEAKS_DIR = HISTORY_DIR / "peaks"

CONFIG_DIR = ROOT / "config"
SETTINGS_FILE = CONFIG_DIR / "settings.json"
RUNTIME_FILE = CONFIG_DIR / "runtime.json"
BENCHMARKS_FILE = CONFIG_DIR / "benchmarks.json"

LOGS_DIR = ROOT / "logs"
SCRIPTS_DIR = ROOT / "scripts"

TMP_DIR = ROOT / ".tmp"


def ensure_dirs() -> None:
    for directory in (
        MODELS_DIR,
        DOWNLOADS_DIR,
        VOICES_DIR,
        VOICES_TMP_DIR,
        VOICES_CACHE_DIR,
        OUTPUTS_DIR,
        OUTPUTS_TMP_DIR,
        HISTORY_DIR,
        PEAKS_DIR,
        CONFIG_DIR,
        LOGS_DIR,
        TMP_DIR,
    ):
        directory.mkdir(parents=True, exist_ok=True)
