"""Speech generation orchestration (REST generation, cancellation, benchmarks)."""
from __future__ import annotations

import logging
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Callable

import numpy as np

from ..core.constants import (
    ENGINE_SAMPLE_RATE,
    TTS_MAX_TEXT_CHARS,
    TTS_MAX_TEXT_WORDS,
)
from ..core.paths import OUTPUTS_DIR, OUTPUTS_TMP_DIR, PEAKS_DIR
from ..core.settings import AudioSettings, SETTINGS
from ..inference.base import EngineBusyError, InferenceCancelled, InferenceError, StreamHandle
from ..inference.manager import ENGINE, GenerationLease
from .audio import (
    PeakAccumulator,
    encode_output,
    raw_to_wav_copy,
)
from .history import HISTORY, _valid_record_id
from .system import BENCHMARKS

log = logging.getLogger("pockettts.tts")

BENCHMARK_TEXT = "The quick brown fox jumps over the lazy dog."


class TTSError(ValueError):
    """Invalid generation request."""


def clean_text(text: str) -> str:
    if not isinstance(text, str):
        raise TTSError("Text must be a string")
    if "\x00" in text:
        raise TTSError("Text contains unsupported control characters")
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned:
        raise TTSError("Enter some text to synthesize")
    if len(cleaned) > TTS_MAX_TEXT_CHARS:
        raise TTSError(
            f"Text is too long ({len(cleaned):,} characters). The limit is {TTS_MAX_TEXT_CHARS:,} characters per request; split it into parts."
        )
    words = len(cleaned.split())
    if words > TTS_MAX_TEXT_WORDS:
        raise TTSError(
            f"Text is too long ({words:,} words). The limit is {TTS_MAX_TEXT_WORDS:,} words per request."
        )
    return cleaned


class TTSService:
    def __init__(self) -> None:
        self._cancel_lock = threading.Lock()
        self._cancels: dict[str, tuple[StreamHandle | None, threading.Event]] = {}

    # ------------------------------------------------------------------
    # Validation helpers
    # ------------------------------------------------------------------
    def resolve_voice(self, voice_id: str | None) -> dict[str, Any]:
        selected = voice_id or SETTINGS.get().generation.voice_id
        if not selected:
            raise TTSError("No voice profile is available. Add a voice in the Voice Library first.")
        meta = VOICES.get(selected)
        path = VOICES.reference_path(selected)
        return {"id": meta["id"], "name": meta["name"], "path": path}

    def _register_cancel(self, record_id: str, handle: StreamHandle | None, event: threading.Event) -> None:
        with self._cancel_lock:
            self._cancels[record_id] = (handle, event)
            existing_handle, _ = self._cancels[record_id]
            if existing_handle is None and handle is not None:
                pass

    def _set_handle(self, record_id: str, handle: StreamHandle) -> None:
        with self._cancel_lock:
            entry = self._cancels.get(record_id)
            if entry is not None:
                self._cancels[record_id] = (handle, entry[1])

    def _unregister_cancel(self, record_id: str) -> None:
        with self._cancel_lock:
            self._cancels.pop(record_id, None)

    def cancel(self, request_id: str) -> bool:
        with self._cancel_lock:
            entry = self._cancels.get(request_id)
        if entry is None:
            return False
        handle, event = entry
        event.set()
        if handle is not None:
            try:
                handle.cancel()
            except Exception:
                pass
        return True

    # ------------------------------------------------------------------
    # Core streaming consumption
    # ------------------------------------------------------------------
    def _run_core(
        self,
        lease: GenerationLease,
        *,
        record_id: str,
        text: str,
        voice_path: str,
        audio: AudioSettings,
        mode: str,
        stop_event: threading.Event,
        on_chunk: Callable[[np.ndarray, dict[str, Any]], bool] | None,
        keep_partial: bool,
        save_history: bool,
        save_output: bool,
        cancel_key: str | None = None,
    ) -> dict[str, Any]:
        OUTPUTS_TMP_DIR.mkdir(parents=True, exist_ok=True)
        raw_path = OUTPUTS_TMP_DIR / f"{record_id}.f32"
        peaks = PeakAccumulator()
        total_samples = 0
        handle: StreamHandle | None = None
        status = "completed"
        error: str | None = None

        if cancel_key is not None:
            self._register_cancel(cancel_key, None, stop_event)
        try:
            if stop_event.is_set():
                raise InferenceCancelled()
            try:
                handle = lease.start_stream(
                    text, voice_path, speed=float(audio.speed), pitch=float(audio.pitch)
                )
            except InferenceError as exc:
                status = "failed"
                error = str(exc) or "Could not start speech generation"
                raise _HandledError() from exc
            if cancel_key is not None:
                self._set_handle(cancel_key, handle)
            if stop_event.is_set():
                handle.cancel()
            with raw_path.open("wb") as sink:
                while True:
                    try:
                        chunk = handle.read()
                    except InferenceCancelled:
                        status = "cancelled"
                        break
                    except InferenceError as exc:
                        status = "failed"
                        error = str(exc) or "Speech generation failed in the inference engine"
                        break
                    if chunk is None:
                        break
                    if stop_event.is_set():
                        status = "cancelled"
                        break
                    arr = np.asarray(chunk, dtype=np.float32).reshape(-1)
                    if arr.size == 0:
                        continue
                    first = total_samples == 0
                    total_samples += int(arr.size)
                    peaks.add(arr)
                    sink.write(np.asarray(arr, dtype="<f4").tobytes())
                    lease.note_chunk(int(arr.size), first=first)
                    lease.update_progress(samples_generated=total_samples)
                    if on_chunk is not None:
                        meta = {
                            "samples": int(arr.size),
                            "duration_seconds": round(arr.size / ENGINE_SAMPLE_RATE, 3),
                            "generated_seconds": round(total_samples / ENGINE_SAMPLE_RATE, 3),
                        }
                        try:
                            accepted = on_chunk(arr, meta)
                        except Exception:
                            log.exception("Chunk consumer failed")
                            accepted = False
                        if not accepted:
                            status = "cancelled"
                            break
            if status == "completed" and total_samples == 0:
                status = "failed"
                error = "No audio was generated. Try a longer text or a different voice reference."
        except InferenceCancelled:
            status = "cancelled"
        except _HandledError:
            pass
        except Exception:
            log.exception("Unexpected generation failure")
            status = "failed"
            error = "Speech generation failed unexpectedly"
        finally:
            if handle is not None:
                if status == "cancelled" or stop_event.is_set():
                    try:
                        handle.cancel()
                    except Exception:
                        pass
                try:
                    handle.close()
                except Exception:
                    log.exception("Error closing inference stream")
            if cancel_key is not None:
                self._unregister_cancel(cancel_key)

        # -------- finalize output file --------
        duration_seconds = round(total_samples / ENGINE_SAMPLE_RATE, 3)
        saved_name: str | None = None
        out_format = audio.output_format
        out_rate = int(audio.sample_rate)
        out_channels = int(audio.channels)
        size_bytes: int | None = None
        should_save = save_output and total_samples > 0 and (
            status == "completed" or (status == "cancelled" and keep_partial and total_samples >= 2400)
        )
        if should_save:
            dest = OUTPUTS_DIR / f"{record_id}.{audio.output_format}"
            try:
                encode_output(
                    raw_path,
                    dest,
                    output_format=audio.output_format,
                    sample_rate=int(audio.sample_rate),
                    channels=int(audio.channels),
                    quality=audio.quality,
                )
                saved_name = dest.name
                size_bytes = dest.stat().st_size
            except Exception as exc:
                log.warning("Output encoding failed (%s); falling back to native WAV", exc)
                try:
                    dest = OUTPUTS_DIR / (f"{record_id}.wav" if save_history else f"{record_id}.tmp.wav")
                    raw_to_wav_copy(raw_path, dest, total_samples)
                    saved_name = dest.name
                    size_bytes = dest.stat().st_size
                    out_format = "wav"
                    out_rate = ENGINE_SAMPLE_RATE
                    out_channels = 1
                    if not save_history:
                        dest.unlink(missing_ok=True)
                        saved_name = None
                        size_bytes = None
                except Exception:
                    log.exception("Native WAV fallback failed")
                    if status == "completed":
                        status = "failed"
                        error = "The generated audio could not be saved"
        try:
            raw_path.unlink(missing_ok=True)
        except OSError:
            pass

        partial = status == "cancelled" and saved_name is not None
        if save_history:
            if saved_name:
                HISTORY.save_peaks(record_id, peaks.finalize(400))
            else:
                try:
                    (PEAKS_DIR / f"{record_id}.json").unlink(missing_ok=True)
                except OSError:
                    pass

        metrics = lease.close(status, error)
        duration_seconds = round(total_samples / ENGINE_SAMPLE_RATE, 3)
        finished_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

        record_update: dict[str, Any] = {
            "status": status,
            "finished_at": finished_at,
            "duration_seconds": duration_seconds,
            "generation_seconds": metrics.generation_seconds,
            "ttfa_seconds": metrics.ttfa_seconds,
            "realtime_factor": (
                round(duration_seconds / metrics.generation_seconds, 3)
                if metrics.generation_seconds > 0 and duration_seconds > 0
                else None
            ),
            "chunks": metrics.chunks,
            "sample_rate": out_rate,
            "channels": out_channels,
            "format": out_format,
            "size_bytes": size_bytes,
            "file": saved_name,
            "partial": partial,
            "error": error,
        }
        if not save_output:
            # Benchmarks do not produce a user-visible file.
            record_update["file"] = None
        if save_history:
            HISTORY.update(record_id, **record_update)
            try:
                HISTORY.prune(SETTINGS.get().app.history_limit)
            except Exception:
                log.exception("History pruning failed")

        return {
            "id": record_id,
            "status": status,
            "error": error,
            "duration_seconds": duration_seconds,
            "generation_seconds": metrics.generation_seconds,
            "ttfa_seconds": metrics.ttfa_seconds,
            "realtime_factor": record_update["realtime_factor"],
            "chunks": metrics.chunks,
            "sample_rate": out_rate,
            "channels": out_channels,
            "format": out_format,
            "size_bytes": size_bytes,
            "file": saved_name,
            "partial": partial,
            "has_audio": saved_name is not None,
        }

    # ------------------------------------------------------------------
    # Public REST generation
    # ------------------------------------------------------------------
    def generate(
        self,
        *,
        text: str,
        voice_id: str | None = None,
        mode: str = "generate_only",
        request_id: str | None = None,
    ) -> dict[str, Any]:
        if mode not in ("auto_play", "generate_only", "stream"):
            raise TTSError("Unsupported generation mode")
        if mode == "stream":
            # The REST endpoint always returns a complete file; "stream" is
            # handled by the WebSocket endpoint.
            mode = "generate_only"
        text = clean_text(text)
        voice = self.resolve_voice(voice_id)
        if request_id:
            if not _valid_record_id(request_id) or len(request_id) < 6:
                raise TTSError("Invalid request id")
            record_id = request_id
        else:
            record_id = "g_" + secrets.token_hex(6)
        while HISTORY.get(record_id) is not None:
            if request_id:
                raise TTSError("A request with this id already exists")
            record_id = "g_" + secrets.token_hex(6)

        audio = SETTINGS.get().audio
        keep_partial = SETTINGS.get().app.keep_partial_stream
        lease = ENGINE.acquire_generation(
            job_id=record_id,
            kind="rest",
            mode=mode,
            voice_id=voice["id"],
            voice_name=voice["name"],
            chars=len(text),
        )
        history_created = False
        try:
            HISTORY.create(
                record_id=record_id,
                mode=mode,
                text=text,
                voice_id=voice["id"],
                voice_name=voice["name"],
                settings=audio.model_dump(),
            )
            history_created = True
            stop_event = threading.Event()
            payload = self._run_core(
                lease,
                record_id=record_id,
                text=text,
                voice_path=str(voice["path"]),
                audio=audio,
                mode=mode,
                stop_event=stop_event,
                on_chunk=None,
                keep_partial=keep_partial,
                save_history=True,
                save_output=True,
                cancel_key=record_id,
            )
        except Exception:
            log.exception("Generation failed before completion")
            try:
                lease.close("failed", "Internal error")
            except Exception:
                pass
            if history_created:
                HISTORY.update(
                    record_id,
                    status="failed",
                    error="Speech generation failed unexpectedly",
                    finished_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                )
            raise
        record = HISTORY.full(record_id) or {}
        payload["url"] = f"/api/history/{record_id}/audio"
        payload["download_url"] = f"/api/history/{record_id}/audio?download=true"
        payload["record"] = record
        return payload

    # ------------------------------------------------------------------
    # Benchmark (real generation, not simulated)
    # ------------------------------------------------------------------
    def run_benchmark(self, voice_id: str | None = None) -> dict[str, Any]:
        text = BENCHMARK_TEXT
        voice = self.resolve_voice(voice_id)
        settings = SETTINGS.get()
        audio = settings.audio
        record_id = "bench_" + secrets.token_hex(5)
        lease = ENGINE.acquire_generation(
            job_id=record_id,
            kind="benchmark",
            mode="generate_only",
            voice_id=voice["id"],
            voice_name=voice["name"],
            chars=len(text),
        )
        try:
            payload = self._run_core(
                lease,
                record_id=record_id,
                text=text,
                voice_path=str(voice["path"]),
                audio=audio,
                mode="generate_only",
                stop_event=threading.Event(),
                on_chunk=None,
                keep_partial=False,
                save_history=False,
                save_output=False,
                cancel_key=None,
            )
        except Exception:
            try:
                lease.close("failed", "Benchmark failed")
            except Exception:
                pass
            raise
        if payload["status"] != "completed":
            raise TTSError(payload.get("error") or "Benchmark generation failed")
        item = {
            "id": record_id,
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "threads": settings.performance.threads,
            "backend": ENGINE.status()["backends"]["active"],
            "ttfa_seconds": payload["ttfa_seconds"],
            "generation_seconds": payload["generation_seconds"],
            "audio_seconds": payload["duration_seconds"],
            "realtime_factor": payload["realtime_factor"],
            "temperature": audio.temperature,
            "lsd_steps": audio.lsd_steps,
            "text": text,
            "voice_name": voice["name"],
        }
        BENCHMARKS.add(item)
        return item


class _HandledError(Exception):
    pass


from .voices import VOICES  # noqa: E402  (after class definition to avoid circular imports)

TTS = TTSService()
