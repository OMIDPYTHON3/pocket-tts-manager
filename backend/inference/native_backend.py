"""ctypes binding for the vendored C++ PocketTTS runtime (libpockettts)."""
from __future__ import annotations

import ctypes
import logging
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np
import psutil

from ..core.paths import VOICES_CACHE_DIR
from .base import (
    EngineConfig,
    InferenceCancelled,
    InferenceError,
    LoadResult,
    TTSEngine,
)

log = logging.getLogger("pockettts.engine.native")


def _decode(value: bytes | None, fallback: str) -> str:
    if not value:
        return fallback
    text = value.decode("utf-8", errors="replace").strip()
    # Strip any absolute paths that could leak from library error strings.
    lines = [line for line in text.splitlines() if line.strip()]
    if not lines:
        return fallback
    message = lines[-1]
    return message[:500]


class NativeStream:
    def __init__(self, lib: ctypes.CDLL, ctx: int) -> None:
        self._lib = lib
        self._ctx: int | None = ctx
        self._closed = False
        self._lock = threading.Lock()

    @property
    def closed(self) -> bool:
        return self._closed

    def read(self) -> np.ndarray | None:
        if self._ctx is None:
            return None
        ptr = ctypes.POINTER(ctypes.c_float)()
        count = ctypes.c_int(0)
        rc = self._lib.ptt_stream_read(self._ctx, ctypes.byref(ptr), ctypes.byref(count))
        if rc == 1:
            try:
                chunk = np.ctypeslib.as_array(ptr, shape=(count.value,)).astype(np.float32, copy=True)
            finally:
                self._lib.ptt_free_audio(ptr)
            return chunk
        if ptr:
            self._lib.ptt_free_audio(ptr)
        if rc == 0:
            return None
        if rc == -2:
            raise InferenceCancelled()
        message = self._lib.ptt_stream_error(self._ctx)
        raise InferenceError(_decode(message, "Speech generation failed in the inference engine"))

    def cancel(self) -> None:
        ctx = self._ctx
        if ctx is not None and not self._closed:
            self._lib.ptt_stream_cancel(ctx)

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            ctx = self._ctx
            self._ctx = None
        if ctx is not None:
            self._lib.ptt_stream_end(ctx)

    def __del__(self) -> None:
        # Safety net: never leak a stream context (and its background thread)
        # if the handle is dropped without an explicit close().
        try:
            self.close()
        except Exception:
            pass


class NativeEngine(TTSEngine):
    name = "native-cpp"

    def __init__(self, library_path: Path | None = None) -> None:
        self._lib_path = library_path or _find_library()
        if self._lib_path is None:
            raise InferenceError("Native inference library is not built")
        self._lib = _load_library(self._lib_path)
        self._handle: int | None = None
        self._config: EngineConfig | None = None
        self._lock = threading.Lock()

    @classmethod
    def is_available(cls) -> bool:
        try:
            return _find_library() is not None
        except Exception:
            return False

    # -- lifecycle ----------------------------------------------------------
    @property
    def loaded(self) -> bool:
        return self._handle is not None

    def load(self, config: EngineConfig) -> LoadResult:
        with self._lock:
            if self._handle is not None:
                raise InferenceError("The model is already loaded")
            rss_before = psutil.Process().memory_info().rss
            start = time.perf_counter()
            for directory in (config.models_dir, config.voices_dir):
                directory.mkdir(parents=True, exist_ok=True)
            VOICES_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            handle = self._lib.ptt_create(
                str(config.models_dir).encode("utf-8"),
                str(config.voices_dir).encode("utf-8"),
                str(config.tokenizer_path).encode("utf-8"),
                config.precision.encode("utf-8"),
                ctypes.c_float(config.temperature),
                ctypes.c_int(config.lsd_steps),
                ctypes.c_int(config.threads),
                ctypes.c_int(config.sentence_pause_ms),
                ctypes.c_int(config.max_text_tokens),
            )
            # Attach the handle immediately so any later failure (even a
            # KeyboardInterrupt) can always release it through the cleanup below.
            if handle:
                self._handle = int(handle)
            elapsed = time.perf_counter() - start
            if not handle:
                message = _decode(self._lib.ptt_last_error(), "Could not load the model")
                raise InferenceError(message)
            try:
                self._config = config
                rss_after = psutil.Process().memory_info().rss
                log.info(
                    "Native model loaded in %.2fs (RSS +%.0f MB, threads=%d)",
                    elapsed,
                    (rss_after - rss_before) / 1e6,
                    config.threads,
                )
                return LoadResult(
                    load_seconds=round(elapsed, 3),
                    rss_before_bytes=rss_before,
                    rss_after_bytes=rss_after,
                    details=self.runtime_info(),
                )
            except BaseException:
                # Never return/raise out of load() with a native instance still
                # attached when the Python-side load did not complete.
                leaked = self._handle
                self._handle = None
                self._config = None
                if leaked:
                    self._lib.ptt_destroy(ctypes.c_void_p(leaked))
                raise

    def unload(self) -> None:
        with self._lock:
            handle = self._handle
            self._handle = None
            self._config = None
            if handle:
                self._lib.ptt_destroy(ctypes.c_void_p(handle))
                log.info("Native model unloaded")

    def __del__(self) -> None:
        # Safety net: if a loaded engine is ever dropped without an explicit
        # unload() (for example the EngineManager failure path), still release
        # the native model instance so X instances can never accumulate across
        # load/reload/unload cycles. unload() is idempotent and exception-safe.
        try:
            self.unload()
        except Exception:
            pass

    def update_params(
        self,
        *,
        temperature: float,
        lsd_steps: int,
        sentence_pause_ms: int,
        max_text_tokens: int,
    ) -> None:
        if self._handle is None:
            return
        self._lib.ptt_update_params(
            ctypes.c_void_p(self._handle),
            ctypes.c_float(temperature),
            ctypes.c_int(lsd_steps),
            ctypes.c_int(sentence_pause_ms),
            ctypes.c_int(max_text_tokens),
        )

    def start_stream(
        self,
        text: str,
        voice_path: str,
        *,
        speed: float = 1.0,
        pitch: float = 1.0,
    ) -> NativeStream:
        handle = self._handle
        if handle is None:
            raise InferenceError("The model is not loaded")
        ctx = self._lib.ptt_stream_start_ex(
            ctypes.c_void_p(handle),
            text.encode("utf-8"),
            voice_path.encode("utf-8"),
            ctypes.c_float(speed),
            ctypes.c_float(pitch),
        )
        if not ctx:
            raise InferenceError("Could not start speech generation")
        return NativeStream(self._lib, int(ctx))

    def runtime_info(self) -> dict[str, Any]:
        runtime = ""
        try:
            raw = self._lib.ptt_runtime_info()
            runtime = raw.decode("utf-8", errors="replace") if raw else ""
        except Exception:
            runtime = "ONNX Runtime (C++)"
        instances = 0
        try:
            instances = int(self._lib.ptt_live_instances())
        except Exception:
            instances = 0
        return {
            "backend": self.name,
            "label": "Native C++ runtime (PocketTTS.cpp + ONNX Runtime)",
            "runtime": runtime,
            "library": self._lib_path.name if self._lib_path else "",
            "streaming": "genuine incremental PCM chunks from ONNX Runtime sessions",
            "providers": ["CPUExecutionProvider"],
            "instances": instances,
        }


# ---------------------------------------------------------------------------
# Library loading helpers
# ---------------------------------------------------------------------------

def native_live_instances() -> int:
    """Process-wide number of live native PocketTTS instances.

    Returns 0 when the native library is unavailable so callers never have to
    special-case it. Use this after every load/unload/reload to assert that the
    lifecycle keeps at most one model instance alive.
    """
    try:
        lib = _load_library(_find_library())
        return int(lib.ptt_live_instances())
    except Exception:
        return 0


def _find_library() -> Path | None:
    from ..core.platform_info import find_native_lib

    return find_native_lib()


_cache: dict[str, ctypes.CDLL] = {}
_cache_lock = threading.Lock()


def _load_library(path: Path) -> ctypes.CDLL:
    key = str(path.resolve())
    with _cache_lock:
        if key in _cache:
            return _cache[key]
        try:
            lib = ctypes.CDLL(key)
        except OSError as exc:
            raise InferenceError(f"Could not load the native inference library: {exc}") from exc
        _configure(lib)
        _cache[key] = lib
        return lib


def _configure(lib: ctypes.CDLL) -> None:
    c_void_p = ctypes.c_void_p
    c_char_p = ctypes.c_char_p
    c_int = ctypes.c_int
    c_float = ctypes.c_float
    c_double = ctypes.c_double
    c_float_p = ctypes.POINTER(ctypes.c_float)

    lib.ptt_create.argtypes = [c_char_p, c_char_p, c_char_p, c_char_p, c_float, c_int, c_int, c_int, c_int]
    lib.ptt_create.restype = c_void_p
    lib.ptt_destroy.argtypes = [c_void_p]
    lib.ptt_destroy.restype = None
    lib.ptt_live_instances.argtypes = []
    lib.ptt_live_instances.restype = c_int
    lib.ptt_last_error.argtypes = []
    lib.ptt_last_error.restype = c_char_p
    lib.ptt_runtime_info.argtypes = []
    lib.ptt_runtime_info.restype = c_char_p
    lib.ptt_warmup.argtypes = [c_void_p]
    lib.ptt_warmup.restype = c_double
    lib.ptt_free_audio.argtypes = [c_float_p]
    lib.ptt_free_audio.restype = None
    lib.ptt_update_params.argtypes = [c_void_p, c_float, c_int, c_int, c_int]
    lib.ptt_update_params.restype = None
    lib.ptt_stream_start_ex.argtypes = [c_void_p, c_char_p, c_char_p, c_float, c_float]
    lib.ptt_stream_start_ex.restype = c_void_p
    lib.ptt_stream_start.argtypes = [c_void_p, c_char_p, c_char_p]
    lib.ptt_stream_start.restype = c_void_p
    lib.ptt_stream_read.argtypes = [c_void_p, ctypes.POINTER(c_float_p), ctypes.POINTER(c_int)]
    lib.ptt_stream_read.restype = c_int
    lib.ptt_stream_cancel.argtypes = [c_void_p]
    lib.ptt_stream_cancel.restype = None
    lib.ptt_stream_end.argtypes = [c_void_p]
    lib.ptt_stream_end.restype = None
    lib.ptt_stream_error.argtypes = [c_void_p]
    lib.ptt_stream_error.restype = c_char_p
