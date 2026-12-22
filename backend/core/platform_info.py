"""Operating system / CPU architecture detection and tool discovery."""
from __future__ import annotations

import os
import platform
import shutil
import sys
from functools import lru_cache
from pathlib import Path
from typing import Any

from .paths import NATIVE_LIB_DIR, ROOT

_NATIVE_LIB_NAMES = {
    "Windows": ("pockettts.dll", "libpockettts.dll"),
    "Darwin": ("libpockettts.dylib",),
}


def os_name() -> str:
    return platform.system() or "Unknown"


def arch() -> str:
    machine = (platform.machine() or "").lower()
    mapping = {
        "amd64": "x86_64",
        "x64": "x86_64",
        "aarch64": "arm64",
        "arm64": "arm64",
        "armv8l": "arm64",
    }
    return mapping.get(machine, machine or "unknown")


def platform_tag() -> str:
    return f"{os_name().lower()}-{arch()}"


def is_windows() -> bool:
    return os.name == "nt"


def is_linux() -> bool:
    return sys.platform.startswith("linux")


def is_macos() -> bool:
    return sys.platform == "darwin"


def python_executable(prefer_venv: bool = True) -> str:
    """Return the .venv interpreter path for the current platform."""
    if prefer_venv:
        if is_windows():
            candidate = ROOT / ".venv" / "Scripts" / "python.exe"
        else:
            candidate = ROOT / ".venv" / "bin" / "python"
        if candidate.exists():
            return str(candidate)
    return sys.executable


def native_lib_candidates() -> list[Path]:
    names = _NATIVE_LIB_NAMES.get(os_name(), ("libpockettts.so", "libpockettts.dylib"))
    candidates: list[Path] = []
    override = os.environ.get("POCKETTTS_NATIVE_LIB")
    if override:
        candidates.append(Path(override))
    for name in names:
        candidates.append(NATIVE_LIB_DIR / name)
    return candidates


def find_native_lib() -> Path | None:
    for candidate in native_lib_candidates():
        if candidate.exists() and candidate.is_file():
            return candidate
    return None


@lru_cache(maxsize=1)
def onnxruntime_info() -> dict[str, Any]:
    try:
        import onnxruntime as ort  # type: ignore

        return {
            "available": True,
            "version": getattr(ort, "__version__", "unknown"),
            "providers": list(ort.get_available_providers()),
        }
    except Exception as exc:  # pragma: no cover - depends on environment
        return {"available": False, "version": None, "providers": [], "error": str(exc)}


def ffmpeg_path() -> str | None:
    return os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg")


def ffprobe_path() -> str | None:
    return os.environ.get("FFPROBE_PATH") or shutil.which("ffprobe")


def tools_info() -> dict[str, Any]:
    return {
        "ffmpeg": ffmpeg_path(),
        "ffprobe": ffprobe_path(),
        "ffmpeg_available": bool(ffmpeg_path() and ffprobe_path()),
    }


def platform_summary() -> dict[str, Any]:
    return {
        "os": os_name(),
        "os_release": platform.release(),
        "arch": arch(),
        "platform_tag": platform_tag(),
        "python_version": platform.python_version(),
        "python_executable_is_venv": sys.prefix != sys.base_prefix,
        "cpu_count": os.cpu_count() or 1,
    }


def choose_backend_preference() -> str:
    """Return the configured backend name: 'auto', 'native' or 'python'."""
    value = (os.environ.get("POCKETTTS_BACKEND") or "auto").strip().lower()
    if value in {"auto", "native", "python"}:
        return value
    return "auto"
