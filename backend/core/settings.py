"""Validated, persisted application settings."""
from __future__ import annotations

import json
import logging
import secrets
import threading
from copy import deepcopy
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .constants import (
    GENERATION_MODES,
    HISTORY_LIMIT_MAX,
    HISTORY_LIMIT_MIN,
    OUTPUT_FORMATS,
    QUALITY_LEVELS,
    SAMPLE_RATES,
)
from .paths import SETTINGS_FILE

log = logging.getLogger("pockettts.settings")

GenerationMode = Literal["stream", "auto_play", "generate_only"]


class AudioSettings(BaseModel):
    """Parameters that affect speech synthesis or the saved audio file."""

    model_config = ConfigDict(extra="forbid")

    # Baked into generated audio (Sonic time-stretch / pitch-shift, same
    # approach as the reference Android engine).
    speed: float = Field(1.0, ge=0.5, le=2.0)
    pitch: float = Field(1.0, ge=0.5, le=2.0)

    # Native Pocket TTS inference parameters.
    temperature: float = Field(0.3, ge=0.0, le=1.5)
    lsd_steps: int = Field(1, ge=1, le=8)
    sentence_pause_ms: int = Field(250, ge=0, le=2000)
    max_text_tokens: int = Field(50, ge=10, le=200)

    # Output encoding (post-processing for everything except 24 kHz mono WAV).
    sample_rate: int = 24000
    output_format: Literal["wav", "flac", "mp3", "ogg"] = "wav"
    channels: Literal[1, 2] = 1
    quality: Literal["standard", "high", "maximum"] = "standard"

    # Client-side streaming pre-buffer used by the WebSocket player.
    stream_buffer_ms: int = Field(300, ge=60, le=5000)

    @field_validator("sample_rate")
    @classmethod
    def _sample_rate(cls, value: int) -> int:
        if value not in SAMPLE_RATES:
            raise ValueError(f"sample_rate must be one of {list(SAMPLE_RATES)}")
        return value

    @field_validator("speed", "pitch", "temperature")
    @classmethod
    def _round(cls, value: float) -> float:
        return round(float(value), 3)


class GenerationSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: GenerationMode = "auto_play"
    voice_id: str | None = None


class PerformanceSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    threads: int = Field(2, ge=1, le=16)


class AppBehaviorSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    auto_load_model_on_start: bool = True
    keep_partial_stream: bool = True
    history_limit: int = Field(200, ge=HISTORY_LIMIT_MIN, le=HISTORY_LIMIT_MAX)


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    audio: AudioSettings = Field(default_factory=AudioSettings)
    generation: GenerationSettings = Field(default_factory=GenerationSettings)
    performance: PerformanceSettings = Field(default_factory=PerformanceSettings)
    app: AppBehaviorSettings = Field(default_factory=AppBehaviorSettings)


class AudioSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    speed: float | None = Field(None, ge=0.5, le=2.0)
    pitch: float | None = Field(None, ge=0.5, le=2.0)
    temperature: float | None = Field(None, ge=0.0, le=1.5)
    lsd_steps: int | None = Field(None, ge=1, le=8)
    sentence_pause_ms: int | None = Field(None, ge=0, le=2000)
    max_text_tokens: int | None = Field(None, ge=10, le=200)
    sample_rate: int | None = None
    output_format: Literal["wav", "flac", "mp3", "ogg"] | None = None
    channels: Literal[1, 2] | None = None
    quality: Literal["standard", "high", "maximum"] | None = None
    stream_buffer_ms: int | None = Field(None, ge=60, le=5000)

    @field_validator("sample_rate")
    @classmethod
    def _sample_rate(cls, value: int | None) -> int | None:
        if value is not None and value not in SAMPLE_RATES:
            raise ValueError(f"sample_rate must be one of {list(SAMPLE_RATES)}")
        return value

    @field_validator("speed", "pitch", "temperature")
    @classmethod
    def _round(cls, value: float | None) -> float | None:
        return None if value is None else round(float(value), 3)


class GenerationSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: GenerationMode | None = None
    voice_id: str | None = None


class PerformanceSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    threads: int | None = Field(None, ge=1, le=16)


class AppSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    auto_load_model_on_start: bool | None = None
    keep_partial_stream: bool | None = None
    history_limit: int | None = Field(None, ge=HISTORY_LIMIT_MIN, le=HISTORY_LIMIT_MAX)


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    audio: AudioSettingsUpdate | None = None
    generation: GenerationSettingsUpdate | None = None
    performance: PerformanceSettingsUpdate | None = None
    app: AppSettingsUpdate | None = None


# Parameter metadata consumed by the Audio Settings page and the API docs.
PARAMETER_INFO: dict[str, dict[str, Any]] = {
    "speed": {
        "label": "Speech speed",
        "group": "rendering",
        "kind": "float",
        "min": 0.5,
        "max": 2.0,
        "step": 0.05,
        "unit": "x",
        "default": 1.0,
        "support": "post_process",
        "description": (
            "Time-stretches the generated speech with Sonic without changing pitch "
            "(the same method the reference Android engine uses). Baked into WAV output; "
            "independent from the player's playback speed."
        ),
    },
    "pitch": {
        "label": "Pitch",
        "group": "rendering",
        "kind": "float",
        "min": 0.5,
        "max": 2.0,
        "step": 0.05,
        "unit": "x",
        "default": 1.0,
        "support": "post_process",
        "description": (
            "Pitch shift applied by Sonic after synthesis. The model itself has no pitch "
            "input; 1.00 leaves the voice untouched."
        ),
    },
    "temperature": {
        "label": "Temperature",
        "group": "inference",
        "kind": "float",
        "min": 0.0,
        "max": 1.5,
        "step": 0.05,
        "unit": "",
        "default": 0.3,
        "support": "native",
        "description": (
            "Sampling temperature for the autoregressive latent generator. Lower values are "
            "more deterministic (0 = greedy); 0.3 is the value recommended for this model pack."
        ),
    },
    "lsd_steps": {
        "label": "LSD steps",
        "group": "inference",
        "kind": "int",
        "min": 1,
        "max": 8,
        "step": 1,
        "unit": "steps",
        "default": 1,
        "support": "native",
        "description": (
            "Number of flow-matching ODE steps per generated frame. More steps cost more time "
            "per frame and can refine audio detail; 1 is the recommended default."
        ),
    },
    "sentence_pause_ms": {
        "label": "Sentence pause",
        "group": "inference",
        "kind": "int",
        "min": 0,
        "max": 2000,
        "step": 10,
        "unit": "ms",
        "default": 250,
        "support": "native",
        "description": (
            "Silence inserted after each sentence boundary. This is separate from speech speed: "
            "it only changes pauses between sentences."
        ),
    },
    "max_text_tokens": {
        "label": "Max tokens per segment",
        "group": "inference",
        "kind": "int",
        "min": 10,
        "max": 200,
        "step": 5,
        "unit": "tokens",
        "default": 50,
        "support": "native",
        "description": (
            "Long sentences are split into segments of at most this many tokenizer tokens "
            "before generation. Smaller segments start streaming sooner; larger ones keep more "
            "prosodic context."
        ),
    },
    "stream_buffer_ms": {
        "label": "Streaming buffer",
        "group": "streaming",
        "kind": "int",
        "min": 60,
        "max": 5000,
        "step": 20,
        "unit": "ms",
        "default": 300,
        "support": "native",
        "description": (
            "Audio the browser buffers before it starts playing in Real-Time Streaming mode. "
            "Higher values reduce underruns on slow devices at the cost of a longer wait before "
            "the first sound."
        ),
    },
    "sample_rate": {
        "label": "Sample rate",
        "group": "output",
        "kind": "choice",
        "choices": list(SAMPLE_RATES),
        "default": 24000,
        "unit": "Hz",
        "support": "post_process",
        "description": (
            "The model always generates at 24 kHz. Other rates are resampled with FFmpeg when "
            "the file is saved. Streaming always plays at the native 24 kHz."
        ),
    },
    "output_format": {
        "label": "Output format",
        "group": "output",
        "kind": "choice",
        "choices": list(OUTPUT_FORMATS),
        "default": "wav",
        "unit": "",
        "support": "post_process",
        "description": (
            "Container/codec of saved files. WAV is lossless PCM; FLAC, MP3 and Ogg Vorbis are "
            "encoded with FFmpeg. Streaming audio is always PCM."
        ),
    },
    "channels": {
        "label": "Channels",
        "group": "output",
        "kind": "choice",
        "choices": [1, 2],
        "default": 1,
        "unit": "",
        "support": "post_process",
        "description": (
            "Mono is the model's native output. Stereo duplicates the mono signal into two "
            "channels when saving."
        ),
    },
    "quality": {
        "label": "Audio quality",
        "group": "output",
        "kind": "choice",
        "choices": list(QUALITY_LEVELS),
        "default": "standard",
        "unit": "",
        "support": "post_process",
        "description": (
            "WAV: 16-bit / 24-bit / 32-bit float. FLAC: 16-bit / 24-bit. MP3: 128 / 192 / 320 kbps. "
            "Ogg Vorbis: q4 / q6 / q9."
        ),
    },
}

SECTIONS = ("audio", "generation", "performance", "app")


class SettingsStore:
    def __init__(self, path: Path = SETTINGS_FILE) -> None:
        self._path = path
        self._lock = threading.RLock()
        self._settings = Settings()
        self._load()

    # -- persistence --------------------------------------------------------
    def _load(self) -> None:
        if not self._path.exists():
            self._save(self._settings)
            return
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
            self._settings = Settings.model_validate(raw)
        except (OSError, ValueError, ValidationError) as exc:
            log.warning("Could not read settings file (%s); using defaults", exc)
            try:
                backup = self._path.with_suffix(".json.invalid")
                self._path.replace(backup)
            except OSError:
                pass
            self._settings = Settings()
            self._save(self._settings)
        # Voice selection is validated against the voice library at startup by
        # the application service, not here.

    def _save(self, settings: Settings) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".json.tmp")
        tmp.write_text(settings.model_dump_json(indent=2) + "\n", encoding="utf-8")
        tmp.replace(self._path)

    # -- accessors ----------------------------------------------------------
    def get(self) -> Settings:
        with self._lock:
            return self._settings.model_copy(deep=True)

    def defaults(self) -> Settings:
        return Settings()

    def data(self) -> dict[str, Any]:
        return self.get().model_dump()

    def update(self, patch: SettingsUpdate) -> tuple[Settings, list[str]]:
        """Apply a partial update.

        Returns the new settings and the list of fields that require a model
        reload to take effect (currently only the CPU thread count).
        """
        with self._lock:
            before = self._settings
            merged = before.model_dump()
            patch_data = patch.model_dump(exclude_none=True)
            for section, values in patch_data.items():
                if isinstance(values, dict):
                    merged.setdefault(section, {}).update(values)
            try:
                after = Settings.model_validate(merged)
            except ValidationError:
                raise
            self._settings = after
            self._save(after)
            requires_reload: list[str] = []
            if after.performance.threads != before.performance.threads:
                requires_reload.append("performance.threads")
            return after.model_copy(deep=True), requires_reload

    def update_audio(self, **values: Any) -> Settings:
        with self._lock:
            merged = self._settings.model_dump()
            merged["audio"].update(values)
            self._settings = Settings.model_validate(merged)
            self._save(self._settings)
            return self._settings.model_copy(deep=True)

    def set_threads(self, threads: int) -> Settings:
        with self._lock:
            merged = self._settings.model_dump()
            merged["performance"]["threads"] = threads
            self._settings = Settings.model_validate(merged)
            self._save(self._settings)
            return self._settings.model_copy(deep=True)

    def reset(self, section: str = "all") -> Settings:
        with self._lock:
            if section == "all":
                self._settings = Settings()
            elif section in SECTIONS:
                data = self._settings.model_dump()
                data[section] = Settings().model_dump()[section]
                # Keep the selected voice when resetting audio/generation? A
                # full reset of "generation" also clears the voice selection.
                self._settings = Settings.model_validate(data)
            else:
                raise ValueError(f"Unknown settings section: {section}")
            self._save(self._settings)
            return self._settings.model_copy(deep=True)

    def set_selected_voice(self, voice_id: str | None) -> None:
        with self._lock:
            if self._settings.generation.voice_id == voice_id:
                return
            data = self._settings.model_dump()
            data["generation"]["voice_id"] = voice_id
            self._settings = Settings.model_validate(data)
            self._save(self._settings)

    def new_request_id(self) -> str:
        return "g_" + secrets.token_hex(8)


SETTINGS = SettingsStore()
