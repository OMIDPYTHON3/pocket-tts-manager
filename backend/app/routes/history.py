"""Generation history API: list, detail, audio streaming, peaks and stats."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from ...services.history import HISTORY

router = APIRouter(prefix="/api/history", tags=["history"])

_MEDIA_TYPES = {
    ".wav": "audio/wav",
    ".flac": "audio/flac",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
}


@router.get("/stats")
def history_stats() -> dict[str, Any]:
    """Aggregate real usage statistics across all history records."""
    return HISTORY.stats()


@router.get("")
def list_history(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    mode: str | None = Query(default=None),
    status: str | None = Query(default=None),
) -> dict[str, Any]:
    """List saved generations, newest first, with optional filters."""
    return HISTORY.list(limit=limit, offset=offset, mode=mode, status=status)


@router.delete("")
def clear_history() -> dict[str, Any]:
    """Delete every history record, saved audio file and waveform peak file."""
    removed = HISTORY.clear()
    return {"removed": removed}


@router.get("/{record_id}")
def get_history_record(record_id: str) -> dict[str, Any]:
    """Return a full history record including the complete input text."""
    record = HISTORY.full(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="History record not found")
    return {"record": record}


@router.delete("/{record_id}")
def delete_history_record(record_id: str) -> dict[str, Any]:
    """Delete one record and its generated audio file."""
    if not HISTORY.delete(record_id):
        raise HTTPException(status_code=404, detail="History record not found")
    return {"deleted": record_id}


@router.get("/{record_id}/audio")
def history_audio(
    record_id: str,
    download: bool = Query(default=False),
) -> FileResponse:
    """Stream (with HTTP Range support) or download the generated audio file."""
    path = HISTORY.audio_path(record_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Audio file not found for this record")
    media_type = _MEDIA_TYPES.get(path.suffix.lower(), "application/octet-stream")
    headers = {"Cache-Control": "no-store"}
    if download:
        return FileResponse(
            path,
            media_type=media_type,
            filename=f"pocket-tts-{record_id}{path.suffix}",
            headers=headers,
        )
    return FileResponse(path, media_type=media_type, headers=headers)


@router.get("/{record_id}/peaks")
def history_peaks(record_id: str) -> dict[str, Any]:
    """Return the stored waveform envelope for a history record."""
    record = HISTORY.get(record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="History record not found")
    return {"peaks": HISTORY.get_peaks(record_id) or [], "peaks_available": record.get("peaks_available", False)}
