"""Lifecycle and concurrency control for the inference engine."""
from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psutil

from ..core.constants import MODEL_FILES, MODEL_PRECISION
from ..core.paths import MODEL_DIR, VOICES_DIR
from ..core.platform_info import choose_backend_preference, find_native_lib, onnxruntime_info
from .base import (
    EngineBusyError,
    EngineConfig,
    InferenceError,
    ModelNotLoadedError,
    StreamHandle,
    TTSEngine,
)

log = logging.getLogger("pockettts.engine")

_TERMINAL_STATES = ("loaded", "unloaded", "error")


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def model_files_fast_check(model_dir: Path = MODEL_DIR) -> tuple[bool, list[str]]:
    """Cheap installation check using expected file sizes."""
    missing: list[str] = []
    for rel, info in MODEL_FILES.items():
        path = model_dir / rel
        try:
            if not path.is_file() or path.stat().st_size != int(info["size"]):  # type: ignore[arg-type]
                missing.append(rel)
        except OSError:
            missing.append(rel)
    return (len(missing) == 0, missing)


@dataclass
class GenerationMetrics:
    status: str = "running"
    generation_seconds: float = 0.0
    audio_seconds: float = 0.0
    ttfa_seconds: float | None = None
    chunks: int = 0
    samples: int = 0
    cancelled: bool = False


@dataclass
class ActiveGeneration:
    job_id: str
    kind: str  # "rest" | "stream" | "benchmark"
    started_monotonic: float
    started_at: str
    voice_id: str | None = None
    voice_name: str | None = None
    chars: int = 0
    mode: str = "stream"
    first_chunk_at: float | None = None
    chunks: int = 0
    samples_generated: int = 0
    samples_played: int = 0
    phase: str = "starting"  # starting | generating | playing | paused | finishing

    def as_dict(self) -> dict[str, Any]:
        now = time.perf_counter()
        return {
            "job_id": self.job_id,
            "kind": self.kind,
            "mode": self.mode,
            "phase": self.phase,
            "voice_id": self.voice_id,
            "voice_name": self.voice_name,
            "chars": self.chars,
            "started_at": self.started_at,
            "elapsed_seconds": round(now - self.started_monotonic, 3),
            "ttfa_seconds": (
                round(self.first_chunk_at - self.started_monotonic, 3)
                if self.first_chunk_at is not None
                else None
            ),
            "chunks": self.chunks,
            "generated_audio_seconds": round(self.samples_generated / 24000.0, 3),
        }


class GenerationLease:
    """Exclusive permission to run one generation on the engine."""

    def __init__(self, manager: "EngineManager", engine: TTSEngine, activity: ActiveGeneration) -> None:
        self._manager = manager
        self._engine = engine
        self._activity = activity
        self._closed = False
        self.metrics = GenerationMetrics()

    @property
    def activity(self) -> ActiveGeneration:
        return self._activity

    @property
    def engine(self) -> TTSEngine:
        return self._engine

    def start_stream(
        self, text: str, voice_path: str, *, speed: float = 1.0, pitch: float = 1.0
    ) -> StreamHandle:
        return self._engine.start_stream(text, voice_path, speed=speed, pitch=pitch)

    def note_chunk(self, samples: int, *, first: bool = False) -> None:
        now = time.perf_counter()
        if first and self._activity.first_chunk_at is None:
            self._activity.first_chunk_at = now
            self.metrics.ttfa_seconds = round(now - self._activity.started_monotonic, 3)
        self._activity.chunks += 1
        self._activity.samples_generated += samples
        self.metrics.chunks += 1
        self.metrics.samples += samples
        self.metrics.audio_seconds = round(self.metrics.samples / 24000.0, 3)

    def update_phase(self, phase: str) -> None:
        self._activity.phase = phase

    def update_progress(self, *, samples_played: int | None = None, samples_generated: int | None = None) -> None:
        if samples_played is not None:
            self._activity.samples_played = max(0, int(samples_played))
        if samples_generated is not None:
            self._activity.samples_generated = max(0, int(samples_generated))

    def close(self, status: str = "completed", error: str | None = None) -> GenerationMetrics:
        if self._closed:
            return self.metrics
        self._closed = True
        self.metrics.status = status
        self.metrics.generation_seconds = round(
            time.perf_counter() - self._activity.started_monotonic, 3
        )
        self.metrics.cancelled = status == "cancelled"
        self._manager._release(self, status=status, error=error)
        return self.metrics


class EngineManager:
    def __init__(self) -> None:
        self._transition_lock = threading.RLock()
        self._generation_lock = threading.Lock()
        self._engine: TTSEngine | None = None
        self._backend_name: str | None = None
        self._state: str = "unloaded"
        self._error: str | None = None
        self._load_info: dict[str, Any] | None = None
        self._loaded_at: str | None = None
        self._active_threads: int | None = None
        self._configured_threads: int | None = None
        self._active: ActiveGeneration | None = None
        self._last_metrics: dict[str, Any] | None = None
        self._recent: list[dict[str, Any]] = []
        self._rss_at_load: int | None = None
        self._rss_after_unload: int | None = None
        self._lock = threading.Lock()  # protects _active snapshot swaps

    # ------------------------------------------------------------------
    # Backend discovery
    # ------------------------------------------------------------------
    def _new_engine(self) -> TTSEngine:
        pref = choose_backend_preference()
        native_ok = find_native_lib() is not None
        candidates: list[str] = []
        if pref == "auto":
            if native_ok:
                candidates.append("native")
            candidates.append("python")
        else:
            candidates.append(pref)

        errors: list[str] = []
        for name in candidates:
            if name == "native":
                if not native_ok:
                    errors.append("native library is not built")
                    continue
                try:
                    from .native_backend import NativeEngine

                    engine = NativeEngine()
                    self._backend_name = "native"
                    return engine
                except Exception as exc:  # pragma: no cover - platform dependent
                    errors.append(f"native backend unavailable: {exc}")
                    continue
            if name == "python":
                try:
                    from .python_backend import PythonEngine

                    if not PythonEngine.is_available():
                        errors.append("Python onnxruntime backend unavailable")
                        continue
                    engine = PythonEngine()
                    self._backend_name = "python"
                    return engine
                except Exception as exc:
                    errors.append(f"python backend unavailable: {exc}")
                    continue
        raise InferenceError(
            "No compatible inference backend is available. Run setup for this platform. ("
            + "; ".join(errors)
            + ")"
        )

    def _build_config(self, settings_snapshot: dict[str, Any] | None = None) -> EngineConfig:
        from ..core.settings import SETTINGS

        settings = settings_snapshot or SETTINGS.data()
        audio = settings["audio"]
        return EngineConfig(
            models_dir=MODEL_DIR / "models",
            voices_dir=VOICES_DIR,
            tokenizer_path=MODEL_DIR / "models" / "tokenizer.model",
            precision=MODEL_PRECISION,
            temperature=float(audio["temperature"]),
            lsd_steps=int(audio["lsd_steps"]),
            threads=int(settings["performance"]["threads"]),
            sentence_pause_ms=int(audio["sentence_pause_ms"]),
            max_text_tokens=int(audio["max_text_tokens"]),
        )

    # ------------------------------------------------------------------
    # Load / unload
    # ------------------------------------------------------------------
    def _clear_load_metadata(self) -> None:
        """Drop metrics that only describe a currently loaded engine.

        Called on every unload / failed load so status(), model_memory and the
        loaded_at/threads fields can never describe a model that is no longer
        alive.
        """
        self._active_threads = None
        self._loaded_at = None
        self._load_info = None
        self._rss_at_load = None

    def load(self) -> dict[str, Any]:
        with self._transition_lock:
            if self._state == "loaded" and self._engine is not None:
                return self.status()
            if self._state == "loading":
                raise EngineBusyError("The model is already loading")
            if not self._generation_lock.acquire(blocking=False):
                raise EngineBusyError("Cannot load the model while a generation is running")
            try:
                self._state = "loading"
                self._error = None
                self._backend_name = None
                self._clear_load_metadata()
                self._load_locked()
            finally:
                self._generation_lock.release()
            return self.status()

    def _load_locked(self) -> None:
        engine: TTSEngine | None = None
        try:
            installed, missing = model_files_fast_check()
            if not installed:
                self._state = "error"
                self._engine = None
                self._backend_name = None
                self._error = (
                    "The model files are missing or incomplete. Install the model from the Model Manager."
                )
                self._clear_load_metadata()
                log.warning("Model load refused; missing files: %s", missing)
                return
            try:
                engine = self._new_engine()
            except Exception as exc:
                self._state = "error"
                self._engine = None
                self._backend_name = None
                self._error = str(exc) or "No compatible inference backend is available"
                self._clear_load_metadata()
                log.error("Backend selection failed: %s", exc)
                return
            config = self._build_config()
            self._configured_threads = config.threads
            rss_before = psutil.Process().memory_info().rss
            self._rss_at_load = rss_before
            try:
                result = engine.load(config)
            except Exception as exc:
                self._state = "error"
                self._engine = None
                self._error = str(exc) or "Could not load the model"
                self._backend_name = None
                self._clear_load_metadata()
                # Release any partially-initialized native instance the failed
                # load may have created, so a failed load can never accumulate
                # a live model instance that the next load/reload would stack
                # on top of.
                try:
                    engine.unload()
                except Exception as unload_exc:  # pragma: no cover
                    log.warning("Error while cleaning up a failed load: %s", unload_exc)
                log.error("Model load failed: %s", exc)
                return
            self._engine = engine
            self._active_threads = config.threads
            self._loaded_at = _iso_now()
            self._rss_after_unload = None
            self._load_info = {
                "load_seconds": result.load_seconds,
                "rss_before_bytes": result.rss_before_bytes,
                "rss_after_bytes": result.rss_after_bytes,
                "rss_delta_bytes": max(0, result.rss_after_bytes - result.rss_before_bytes),
                "details": result.details,
                "threads": config.threads,
                "temperature": config.temperature,
                "lsd_steps": config.lsd_steps,
                "sentence_pause_ms": config.sentence_pause_ms,
                "max_text_tokens": config.max_text_tokens,
            }
            self._state = "loaded"
            log.info("Model loaded with backend=%s threads=%s", self._backend_name, config.threads)
        except BaseException as exc:
            # An unexpected failure (e.g. settings/config building) must never
            # leave the manager stuck in "loading" with a half-created engine.
            self._state = "error"
            self._engine = None
            self._backend_name = None
            self._error = str(exc) or "Could not load the model"
            self._clear_load_metadata()
            if engine is not None:
                try:
                    engine.unload()
                except Exception as unload_exc:  # pragma: no cover
                    log.warning("Error while cleaning up a failed load: %s", unload_exc)
            log.exception("Unexpected model load failure: %s", exc)
            if not isinstance(exc, Exception):
                raise

    def unload(self) -> dict[str, Any]:
        with self._transition_lock:
            if self._state == "loading":
                raise EngineBusyError("The model is still loading")
            if self._engine is None:
                self._state = "unloaded" if self._state != "error" else self._state
                self._backend_name = None
                self._clear_load_metadata()
                return self.status()
            if not self._generation_lock.acquire(blocking=False):
                raise EngineBusyError("Cannot unload the model while a generation is running")
            try:
                self._state = "unloading"
                engine = self._engine
                self._engine = None
                try:
                    engine.unload()
                except Exception as exc:  # pragma: no cover
                    log.warning("Error while unloading engine: %s", exc)
                self._clear_load_metadata()
                self._backend_name = None
                self._state = "unloaded"
                self._error = None
                self._rss_after_unload = psutil.Process().memory_info().rss
                log.info("Model unloaded")
            finally:
                self._generation_lock.release()
            return self.status()

    def reload(self) -> dict[str, Any]:
        """Unload (if loaded) and load again with the current settings."""
        with self._transition_lock:
            if self._state == "loading":
                raise EngineBusyError("The model is already loading")
            if not self._generation_lock.acquire(blocking=False):
                raise EngineBusyError("Cannot reload the model while a generation is running")
            try:
                if self._engine is not None:
                    self._state = "unloading"
                    engine = self._engine
                    self._engine = None
                    try:
                        engine.unload()
                    except Exception as exc:  # pragma: no cover
                        log.warning("Error while unloading engine: %s", exc)
                    self._rss_after_unload = psutil.Process().memory_info().rss
                self._clear_load_metadata()
                self._backend_name = None
                self._state = "loading"
                self._error = None
                self._load_locked()
            finally:
                self._generation_lock.release()
            return self.status()

    # ------------------------------------------------------------------
    # Runtime parameters
    # ------------------------------------------------------------------
    def update_params(
        self,
        *,
        temperature: float,
        lsd_steps: int,
        sentence_pause_ms: int,
        max_text_tokens: int,
    ) -> bool:
        """Apply runtime inference parameters to a loaded engine."""
        with self._transition_lock:
            engine = self._engine
            if engine is None:
                return False
            try:
                engine.update_params(
                    temperature=temperature,
                    lsd_steps=lsd_steps,
                    sentence_pause_ms=sentence_pause_ms,
                    max_text_tokens=max_text_tokens,
                )
            except Exception as exc:
                log.warning("Could not update engine parameters: %s", exc)
                return False
            if self._load_info is not None:
                self._load_info.update(
                    {
                        "temperature": temperature,
                        "lsd_steps": lsd_steps,
                        "sentence_pause_ms": sentence_pause_ms,
                        "max_text_tokens": max_text_tokens,
                    }
                )
            return True

    # ------------------------------------------------------------------
    # Generation lease
    # ------------------------------------------------------------------
    def acquire_generation(
        self,
        *,
        job_id: str,
        kind: str,
        mode: str,
        voice_id: str | None = None,
        voice_name: str | None = None,
        chars: int = 0,
    ) -> GenerationLease:
        if not self._generation_lock.acquire(blocking=False):
            raise EngineBusyError("The engine is busy with another generation")
        try:
            with self._transition_lock:
                if self._state == "loading":
                    raise ModelNotLoadedError("The model is still loading. Please wait a moment.")
                if self._state == "unloaded" or self._engine is None:
                    if self._state == "error" and self._error:
                        raise ModelNotLoadedError("The model is not loaded: " + self._error)
                    raise ModelNotLoadedError("The model is not loaded. Load it from the Model Manager first.")
                engine = self._engine
                activity = ActiveGeneration(
                    job_id=job_id,
                    kind=kind,
                    started_monotonic=time.perf_counter(),
                    started_at=_iso_now(),
                    voice_id=voice_id,
                    voice_name=voice_name,
                    chars=chars,
                    mode=mode,
                )
                with self._lock:
                    self._active = activity
                return GenerationLease(self, engine, activity)
        except BaseException:
            self._generation_lock.release()
            raise

    def _release(self, lease: GenerationLease, *, status: str, error: str | None = None) -> None:
        activity = lease.activity
        metrics = lease.metrics
        now = time.perf_counter()
        generation_seconds = round(now - activity.started_monotonic, 3)
        record: dict[str, Any] = {
            "job_id": activity.job_id,
            "kind": activity.kind,
            "mode": activity.mode,
            "status": status,
            "error": error,
            "started_at": activity.started_at,
            "finished_at": _iso_now(),
            "generation_seconds": generation_seconds,
            "audio_seconds": round(metrics.samples / 24000.0, 3),
            "ttfa_seconds": metrics.ttfa_seconds,
            "chunks": metrics.chunks,
            "samples": metrics.samples,
            "realtime_factor": (
                round(metrics.samples / 24000.0 / generation_seconds, 3)
                if generation_seconds > 0 and metrics.samples > 0
                else None
            ),
            "voice_id": activity.voice_id,
            "voice_name": activity.voice_name,
            "threads": self._active_threads,
        }
        with self._lock:
            self._last_metrics = record
            self._recent.append(record)
            if len(self._recent) > 25:
                self._recent = self._recent[-25:]
            if self._active is activity:
                self._active = None
        self._generation_lock.release()

    # ------------------------------------------------------------------
    # Introspection
    # ------------------------------------------------------------------
    def active_snapshot(self) -> dict[str, Any] | None:
        with self._lock:
            return self._active.as_dict() if self._active is not None else None

    def is_busy(self) -> bool:
        if self._generation_lock.locked():
            return True
        return self._state in ("loading", "unloading")

    def status(self) -> dict[str, Any]:
        from ..core.settings import SETTINGS

        settings = SETTINGS.get()
        engine = self._engine
        runtime: dict[str, Any] = {}
        if engine is not None:
            try:
                runtime = engine.runtime_info()
            except Exception:
                runtime = {}
        backend = self._backend_name or ("native" if find_native_lib() else None)
        if backend == "native":
            backend_label = "Native C++ (PocketTTS.cpp + ONNX Runtime)"
        elif backend == "python":
            backend_label = "Python (onnxruntime)"
        else:
            backend_label = "Not initialised"
        live_instances = None
        if backend == "native":
            try:
                from .native_backend import native_live_instances

                live_instances = native_live_instances()
            except Exception:  # pragma: no cover
                live_instances = None
        load_info = self._load_info
        process_rss = psutil.Process().memory_info().rss
        model_memory = None
        if load_info is not None:
            # Measured RSS growth at load time; while loaded, report the
            # current measured process RSS as well.
            model_memory = {
                "load_rss_delta_bytes": load_info["rss_delta_bytes"],
                "process_rss_bytes": process_rss,
                "note": "Measured process RSS increase when the ONNX sessions were loaded",
            }
        return {
            "state": self._state,
            "loaded": self._state == "loaded" and self._engine is not None,
            "loading": self._state == "loading",
            "error": self._error,
            "backends": {
                "active": self._backend_name,
                "label": backend_label,
                "native": {
                    "available": find_native_lib() is not None,
                    "library": find_native_lib().name if find_native_lib() else None,
                },
                "python": {
                    "available": onnxruntime_info().get("available", False),
                    "onnxruntime": onnxruntime_info(),
                },
                "preference": choose_backend_preference(),
            },
            "runtime": runtime,
            "threads": {
                "configured": settings.performance.threads,
                "active": self._active_threads,
                "reload_required": (
                    self._active_threads is not None
                    and self._active_threads != settings.performance.threads
                ),
            },
            "loaded_at": self._loaded_at,
            "load_seconds": load_info["load_seconds"] if load_info else None,
            "load_info": load_info,
            "model_memory": model_memory,
            "live_instances": live_instances,
            "rss_after_unload_bytes": self._rss_after_unload,
            "parameters": {
                "temperature": settings.audio.temperature,
                "lsd_steps": settings.audio.lsd_steps,
                "sentence_pause_ms": settings.audio.sentence_pause_ms,
                "max_text_tokens": settings.audio.max_text_tokens,
            },
            "active_generation": self.active_snapshot(),
            "last_generation": self._last_metrics,
            "recent_generations": list(self._recent),
        }

    # ------------------------------------------------------------------
    # Benchmarks (real generations, stored in config/benchmarks.json)
    # ------------------------------------------------------------------
    def warmup(self) -> float | None:
        """Optional warm-up call. Must be called while holding a lease."""
        return None


ENGINE = EngineManager()
