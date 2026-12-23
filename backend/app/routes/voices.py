"""Voice library API: upload, profiles, preview, selection, import/export."""
from __future__ import annotations

import logging
import mimetypes
import secrets
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict
from starlette.background import BackgroundTask

from ...core.constants import (
    VOICE_ALLOWED_EXTENSIONS,
    VOICE_CONVERT_MAX_UPLOAD_BYTES,
    VOICE_IMPORT_EXTENSIONS,
    VOICE_MAX_UPLOAD_BYTES,
)
from ...core.paths import VOICES_TMP_DIR
from ...core.settings import SETTINGS
from ...services.voices import VOICES, VoiceError, VoiceNotFound

log = logging.getLogger("pockettts.api.voices")

router = APIRouter(prefix="/api/voices", tags=["voices"])


class VoiceRenameRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str


def _list_payload(extra: dict[str, Any] | None = None) -> dict[str, Any]:
    items = VOICES.list_voices()
    payload: dict[str, Any] = {
        "items": items,
        "count": len(items),
        "selected_voice_id": SETTINGS.get().generation.voice_id,
    }
    if extra:
        payload.update(extra)
    return payload


def _audio_media_type(path: Path) -> str:
    ext = path.suffix.lower()
    mapping = {
        ".wav": "audio/wav",
        ".mp3": "audio/mpeg",
        ".m4a": "audio/mp4",
        ".flac": "audio/flac",
        ".ogg": "audio/ogg",
        ".opus": "audio/ogg",
    }
    return mapping.get(ext) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"


async def _store_upload(file: UploadFile, directory: Path, suffix: str, max_bytes: int) -> Path:
    """Stream an UploadFile into the project temp dir with a hard size limit."""
    directory.mkdir(parents=True, exist_ok=True)
    destination = directory / f"upload-{secrets.token_hex(8)}{suffix}"
    total = 0
    try:
        with destination.open("wb") as sink:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File is too large. The maximum size is {max_bytes // (1024 * 1024)} MB.",
                    )
                sink.write(chunk)
        if total == 0:
            raise HTTPException(status_code=400, detail="The uploaded file is empty")
    except HTTPException:
        destination.unlink(missing_ok=True)
        raise
    except Exception:
        destination.unlink(missing_ok=True)
        raise
    finally:
        await file.close()
    return destination


@router.get("")
def list_voices() -> dict[str, Any]:
    """List every voice profile and the currently selected voice id."""
    VOICES.ensure_valid_selection()
    return _list_payload()


@router.post("")
async def upload_voice(
    file: UploadFile = File(...),
    name: str | None = Form(default=None),
) -> dict[str, Any]:
    """Upload a recording (WAV/MP3/M4A/FLAC, 0.5–30 s) and create a profile.

    The original upload is preserved and a canonical 24 kHz mono 16-bit WAV is
    generated for inference conditioning.
    """
    filename = Path(file.filename or "").name
    if not filename:
        raise HTTPException(status_code=400, detail="No file was provided")
    suffix = Path(filename).suffix.lower()
    if suffix not in VOICE_ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio type. Upload a WAV, MP3, M4A or FLAC recording.",
        )
    temp = await _store_upload(file, VOICES_TMP_DIR, suffix, VOICE_MAX_UPLOAD_BYTES)
    try:
        voice = VOICES.create_from_upload(temp, filename, display_name=name)
    finally:
        temp.unlink(missing_ok=True)
    VOICES.ensure_valid_selection()
    return _list_payload({"voice": voice})


@router.post("/import")
async def import_voice(file: UploadFile = File(...)) -> dict[str, Any]:
    """Import a voice profile archive previously exported by this application."""
    filename = Path(file.filename or "").name
    suffix = Path(filename).suffix.lower()
    if suffix not in VOICE_IMPORT_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Select a .zip voice profile archive")
    temp = await _store_upload(file, VOICES_TMP_DIR, suffix, VOICE_CONVERT_MAX_UPLOAD_BYTES)
    try:
        voice = VOICES.import_zip(temp)
    finally:
        temp.unlink(missing_ok=True)
    VOICES.ensure_valid_selection()
    return _list_payload({"voice": voice})


@router.post("/cache/clear")
def clear_voice_cache() -> dict[str, Any]:
    """Remove cached voice conditioning tensors (rebuilt on next use)."""
    result = VOICES.clear_caches()
    return {**result, "message": "Reference conditioning cache cleared"}


@router.get("/{voice_id}")
def get_voice(voice_id: str) -> dict[str, Any]:
    """Return one voice profile including waveform peaks."""
    voice = VOICES.get(voice_id)
    return {
        "voice": voice,
        "selected": SETTINGS.get().generation.voice_id == voice_id,
    }


@router.post("/{voice_id}/select")
def select_voice(voice_id: str) -> dict[str, Any]:
    """Persist this voice as the selected/default voice."""
    voice = VOICES.select(voice_id)
    return _list_payload({"voice": voice})


@router.patch("/{voice_id}")
def rename_voice(voice_id: str, body: VoiceRenameRequest) -> dict[str, Any]:
    """Rename a voice profile."""
    voice = VOICES.rename(voice_id, body.name)
    return {"voice": voice}


@router.delete("/{voice_id}")
def delete_voice(voice_id: str) -> dict[str, Any]:
    """Delete a voice profile, its preserved original, and its cache."""
    VOICES.delete(voice_id)
    return _list_payload({"deleted": voice_id})


@router.get("/{voice_id}/audio")
def voice_audio(
    voice_id: str,
    original: bool = Query(default=False),
    download: bool = Query(default=False),
) -> FileResponse:
    """Stream the canonical reference WAV (or the preserved original upload)."""
    ref, orig = VOICES.audio_paths(voice_id)
    path = ref
    if original and orig is not None:
        path = orig
    voice = VOICES.get(voice_id)
    media_type = _audio_media_type(path)
    headers = {"Cache-Control": "no-store"}
    if download:
        suffix = path.suffix or ".wav"
        safe = "".join(ch for ch in voice["name"] if ch.isalnum() or ch in " ._-").strip() or "voice"
        return FileResponse(
            path,
            media_type=media_type,
            filename=f"{safe}{suffix}",
            headers=headers,
        )
    return FileResponse(path, media_type=media_type, headers=headers)


@router.get("/{voice_id}/export")
def export_voice(voice_id: str) -> FileResponse:
    """Download a portable voice profile ZIP (reference + original + metadata)."""
    try:
        zip_path, download_name, media_type = VOICES.build_export_zip(voice_id)
    except VoiceNotFound:
        raise
    except VoiceError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return FileResponse(
        zip_path,
        media_type=media_type,
        filename=download_name,
        background=BackgroundTask(lambda: zip_path.unlink(missing_ok=True)),
        headers={"Cache-Control": "no-store"},
    )
