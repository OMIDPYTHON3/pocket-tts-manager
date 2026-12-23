"""Speech generation API and incremental WebSocket streaming."""
from __future__ import annotations

import asyncio
import json
import logging
import secrets
import threading
from typing import Any, Literal

import numpy as np
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field

from ...core.constants import GENERATION_MODES, TTS_MAX_TEXT_CHARS
from ...core.settings import SETTINGS
from ...inference.base import EngineBusyError, InferenceError, ModelNotLoadedError
from ...inference.manager import ENGINE
from ...services.history import HISTORY, _valid_record_id
from ...services.tts import TTS, TTSError, clean_text

log = logging.getLogger("pockettts.api.tts")

router = APIRouter(prefix="/api/tts", tags=["tts"])

GenerationMode = Literal["stream", "auto_play", "generate_only"]


class GenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(description="Text to synthesize")
    voice_id: str | None = Field(default=None, description="Voice profile id (defaults to selected voice)")
    mode: GenerationMode = Field(default="generate_only", description="Generation mode")
    request_id: str | None = Field(
        default=None,
        description="Optional client-supplied id (6-64 chars, letters/digits/_/-) for cancellation",
    )


def _new_record_id() -> str:
    return "g_" + secrets.token_hex(8)


def _validate_request_id(request_id: str | None) -> str:
    candidate = request_id or _new_record_id()
    if not _valid_record_id(candidate) or len(candidate) < 6:
        raise TTSError("Invalid request id")
    if HISTORY.get(candidate) is not None:
        raise TTSError("A request with this id already exists")
    return candidate


@router.post("/generate")
def generate_speech(body: GenerateRequest) -> dict[str, Any]:
    """Generate speech with the real engine and return the saved file metadata.

    Speech/rendering parameters come from the persisted audio settings
    (`PATCH /api/settings`). In `auto_play` mode the response is identical; the
    client starts playback automatically. `stream` mode is handled by the
    WebSocket endpoint and is treated as `generate_only` here.
    """
    return TTS.generate(
        text=body.text,
        voice_id=body.voice_id,
        mode=body.mode,
        request_id=body.request_id,
    )


@router.post("/cancel/{request_id}")
def cancel_generation(request_id: str) -> dict[str, Any]:
    """Request cancellation of an in-flight REST or WebSocket generation."""
    cancelled = TTS.cancel(request_id)
    if not cancelled:
        return {"cancelled": False, "request_id": request_id}
    return {"cancelled": True, "request_id": request_id}


@router.websocket("/stream")
async def stream_speech(websocket: WebSocket) -> None:
    """Incremental streaming synthesis over WebSocket.

    Protocol
    --------
    1. Client connects and sends JSON::

         {"type": "start", "text": "...", "voice_id": "v_...", "request_id": "g_..."}

    2. Server replies with ``{"type": "started", ...}``.
    3. For every generated PCM chunk the server sends a JSON event
       ``{"type": "chunk", "samples": N, "duration_seconds": ..., "generated_seconds": ...}``
       immediately followed by a **binary** frame of little-endian float32 mono
       PCM at 24 kHz.
    4. The client may send ``{"type": "cancel"}`` at any time (or disconnect).
    5. The server finishes with ``{"type": "complete", ...}`` (including the
       history record, saved file URLs and final metrics) or ``{"type": "error", ...}``.
    """
    await websocket.accept()
    loop = asyncio.get_running_loop()
    stop_event = threading.Event()
    record_id: str | None = None
    worker: threading.Thread | None = None
    lease = None
    history_created = False
    sender: asyncio.Task[str] | None = None
    receiver: asyncio.Task[str] | None = None

    try:
        try:
            first = await websocket.receive_json()
        except (WebSocketDisconnect, RuntimeError, ValueError):
            return
        if not isinstance(first, dict) or first.get("type") != "start":
            await websocket.send_json({"type": "error", "message": "Send a start message first"})
            await websocket.close(code=1008)
            return

        try:
            text = clean_text(first.get("text", ""))
            voice = TTS.resolve_voice(first.get("voice_id"))
            record_id = _validate_request_id(first.get("request_id"))
        except TTSError as exc:
            await websocket.send_json({"type": "error", "message": str(exc)})
            await websocket.close()
            return
        except Exception as exc:
            message = str(exc) or "Could not start the voice profile"
            await websocket.send_json({"type": "error", "message": message})
            await websocket.close()
            return

        settings = SETTINGS.get()
        audio = settings.audio
        keep_partial = settings.app.keep_partial_stream

        try:
            lease = ENGINE.acquire_generation(
                job_id=record_id,
                kind="stream",
                mode="stream",
                voice_id=voice["id"],
                voice_name=voice["name"],
                chars=len(text),
            )
        except (EngineBusyError, ModelNotLoadedError, InferenceError) as exc:
            await websocket.send_json({"type": "error", "message": str(exc)})
            await websocket.close()
            return

        HISTORY.create(
            record_id=record_id,
            mode="stream",
            text=text,
            voice_id=voice["id"],
            voice_name=voice["name"],
            settings=audio.model_dump(),
        )
        history_created = True

        queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()

        def post(kind: str, payload: Any) -> None:
            try:
                loop.call_soon_threadsafe(queue.put_nowait, (kind, payload))
            except RuntimeError:
                pass

        def on_chunk(samples: np.ndarray, meta: dict[str, Any]) -> bool:
            if stop_event.is_set():
                return False
            post("chunk", (samples, meta))
            return not stop_event.is_set()

        def run_worker() -> None:
            try:
                result = TTS._run_core(
                    lease,
                    record_id=record_id,
                    text=text,
                    voice_path=str(voice["path"]),
                    audio=audio,
                    mode="stream",
                    stop_event=stop_event,
                    on_chunk=on_chunk,
                    keep_partial=keep_partial,
                    save_history=True,
                    save_output=True,
                    cancel_key=record_id,
                )
                if result.get("has_audio"):
                    result["url"] = f"/api/history/{record_id}/audio"
                    result["download_url"] = f"/api/history/{record_id}/audio?download=true"
                else:
                    result["url"] = None
                    result["download_url"] = None
                result["record"] = HISTORY.full(record_id) or {}
                post("done", result)
            except Exception:
                log.exception("Streaming worker failed unexpectedly")
                try:
                    lease.close("failed", "Internal error")
                except Exception:
                    pass
                if history_created:
                    try:
                        HISTORY.update(
                            record_id,
                            status="failed",
                            error="Speech generation failed unexpectedly",
                        )
                    except Exception:
                        pass
                post("error", {"message": "Speech generation failed unexpectedly"})

        worker = threading.Thread(target=run_worker, name=f"stream-{record_id}", daemon=True)
        worker.start()

        await websocket.send_json(
            {
                "type": "started",
                "record_id": record_id,
                "voice": {"id": voice["id"], "name": voice["name"]},
                "mode": "stream",
                "sample_rate": 24000,
                "channels": 1,
                "sample_format": "f32le",
                "audio": audio.model_dump(),
            }
        )

        async def send_events() -> str:
            while True:
                kind, payload = await queue.get()
                if kind == "chunk":
                    samples, meta = payload
                    await websocket.send_json({"type": "chunk", **meta})
                    await websocket.send_bytes(
                        np.asarray(samples, dtype="<f4").reshape(-1).tobytes()
                    )
                elif kind == "done":
                    await websocket.send_json({"type": "complete", **payload})
                    return str(payload.get("status", "completed"))
                elif kind == "error":
                    await websocket.send_json({"type": "error", **payload})
                    return "failed"

        async def receive_control() -> str:
            while True:
                message = await websocket.receive()
                if message.get("type") == "websocket.disconnect":
                    return "disconnect"
                raw = message.get("text")
                if not raw:
                    continue
                try:
                    data = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(data, dict) and data.get("type") == "cancel":
                    return "cancel"

        sender = asyncio.create_task(send_events(), name=f"ws-send-{record_id}")
        receiver = asyncio.create_task(receive_control(), name=f"ws-recv-{record_id}")

        done, _pending = await asyncio.wait(
            {sender, receiver}, return_when=asyncio.FIRST_COMPLETED
        )
        if sender in done:
            # Normal completion or send error; stop listening for control messages.
            receiver.cancel()
            try:
                await sender
            except (WebSocketDisconnect, RuntimeError):
                pass
        else:
            outcome = "disconnect"
            try:
                outcome = receiver.result()
            except Exception:
                outcome = "disconnect"
            if outcome == "cancel":
                stop_event.set()
                TTS.cancel(record_id)
                try:
                    await asyncio.wait_for(asyncio.shield(sender), timeout=20.0)
                except asyncio.TimeoutError:
                    sender.cancel()
                except (WebSocketDisconnect, RuntimeError):
                    pass
            else:
                # Client closed the connection mid-stream.
                stop_event.set()
                TTS.cancel(record_id)
                sender.cancel()
    except WebSocketDisconnect:
        if record_id:
            stop_event.set()
            TTS.cancel(record_id)
    except Exception:
        log.exception("WebSocket streaming session failed")
        try:
            await websocket.send_json({"type": "error", "message": "Streaming failed unexpectedly"})
        except Exception:
            pass
    finally:
        stop_event.set()
        if record_id:
            # If generation is still running (disconnect/cancel), make sure the
            # worker stops promptly. This is a no-op after normal completion.
            try:
                TTS.cancel(record_id)
            except Exception:
                pass
        for task in (sender, receiver):
            if task is not None and not task.done():
                task.cancel()
        pending = [task for task in (sender, receiver) if task is not None]
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        if worker is not None and worker.is_alive():
            await asyncio.to_thread(worker.join, 20.0)
        try:
            await websocket.close()
        except Exception:
            pass
