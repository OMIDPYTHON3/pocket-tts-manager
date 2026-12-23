"""Settings API: persisted audio, generation, performance and app behaviour."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, ValidationError

from ...core.constants import (
    GENERATION_MODES,
    HISTORY_LIMIT_MAX,
    HISTORY_LIMIT_MIN,
    OUTPUT_FORMATS,
    QUALITY_LEVELS,
    SAMPLE_RATES,
)
from ...core.settings import (
    PARAMETER_INFO,
    SECTIONS,
    SETTINGS,
    Settings,
    SettingsUpdate,
)
from ...inference.manager import ENGINE
from ...services.voices import VOICES, VoiceError, VoiceNotFound

router = APIRouter(prefix="/api/settings", tags=["settings"])


class ResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    section: str = "all"


def _serialize(requires_reload: list[str] | None = None, runtime_synced: bool | None = None) -> dict[str, Any]:
    current = SETTINGS.get()
    payload: dict[str, Any] = {
        "settings": current.model_dump(),
        "selected_voice_id": current.generation.voice_id,
        "defaults": Settings().model_dump(),
        "parameter_info": PARAMETER_INFO,
        "options": {
            "sample_rates": list(SAMPLE_RATES),
            "output_formats": list(OUTPUT_FORMATS),
            "quality_levels": list(QUALITY_LEVELS),
            "generation_modes": list(GENERATION_MODES),
            "channels": [1, 2],
            "history_limit_min": HISTORY_LIMIT_MIN,
            "history_limit_max": HISTORY_LIMIT_MAX,
        },
        "sections": list(SECTIONS),
        "requires_reload": list(requires_reload or []),
    }
    if runtime_synced is not None:
        payload["runtime_synced"] = runtime_synced
    return payload


def _sync_loaded_engine() -> bool:
    audio = SETTINGS.get().audio
    if not ENGINE.status().get("loaded"):
        return False
    return ENGINE.update_params(
        temperature=audio.temperature,
        lsd_steps=audio.lsd_steps,
        sentence_pause_ms=audio.sentence_pause_ms,
        max_text_tokens=audio.max_text_tokens,
    )


@router.get("")
def get_settings() -> dict[str, Any]:
    """Return the full settings document plus control metadata."""
    VOICES.ensure_valid_selection()
    return _serialize()


@router.patch("")
def update_settings(patch: SettingsUpdate) -> dict[str, Any]:
    """Apply a partial settings update and sync runtime inference parameters."""
    requested_voice = None
    if patch.generation is not None:
        requested_voice = patch.generation.voice_id
    if requested_voice is not None:
        try:
            VOICES.get(requested_voice)
        except VoiceNotFound as exc:
            raise HTTPException(status_code=404, detail="Voice profile not found") from exc
        except VoiceError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        new_settings, requires_reload = SETTINGS.update(patch)
    except ValidationError as exc:
        first = exc.errors()[0] if exc.errors() else {}
        raise HTTPException(
            status_code=422,
            detail=f"{'.'.join(str(p) for p in first.get('loc', []))}: {first.get('msg', 'Invalid setting')}",
        ) from exc
    synced = _sync_loaded_engine()
    return _serialize(requires_reload=requires_reload, runtime_synced=synced)


@router.post("/reset")
def reset_settings(body: ResetRequest | None = None) -> dict[str, Any]:
    """Reset one section (or all settings) back to defaults."""
    section = (body.section if body else "all") or "all"
    if section != "all" and section not in SECTIONS:
        raise HTTPException(status_code=400, detail=f"Unknown settings section: {section}")
    before_threads = SETTINGS.get().performance.threads
    try:
        new_settings = SETTINGS.reset(section)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if section in ("all", "generation"):
        VOICES.ensure_valid_selection()
    requires_reload: list[str] = []
    if new_settings.performance.threads != before_threads:
        requires_reload.append("performance.threads")
    synced = _sync_loaded_engine()
    return _serialize(requires_reload=requires_reload, runtime_synced=synced)
