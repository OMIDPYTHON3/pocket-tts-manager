"""Inference engine abstraction.

The FastAPI layer never talks to ONNX Runtime or the native library directly;
it only uses the ``TTSEngine`` / ``StreamHandle`` interfaces defined here.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol


class InferenceError(RuntimeError):
    """A user-presentable inference failure (no internal paths)."""


class InferenceCancelled(Exception):
    """Raised by ``StreamHandle.read`` after cancellation."""


class EngineBusyError(RuntimeError):
    """Raised when a generation is requested while the engine is busy."""


class ModelNotLoadedError(RuntimeError):
    """Raised when a generation is requested while no model is loaded."""


@dataclass
class EngineConfig:
    models_dir: Path
    voices_dir: Path
    tokenizer_path: Path
    precision: str = "fp32"
    temperature: float = 0.3
    lsd_steps: int = 1
    threads: int = 2
    sentence_pause_ms: int = 250
    max_text_tokens: int = 50


@dataclass
class LoadResult:
    load_seconds: float
    rss_before_bytes: int
    rss_after_bytes: int
    details: dict[str, Any] = field(default_factory=dict)


class StreamHandle(Protocol):
    """Incrementally produced mono float32 PCM at 24 kHz."""

    def read(self) -> Any | None:
        """Return the next ``numpy.ndarray`` (float32, mono) or ``None`` at end."""
        ...

    def cancel(self) -> None:
        ...

    def close(self) -> None:
        ...


class TTSEngine(ABC):
    """Common interface implemented by every inference backend."""

    name: str = "base"

    @classmethod
    @abstractmethod
    def is_available(cls) -> bool:
        ...

    @abstractmethod
    def load(self, config: EngineConfig) -> LoadResult:
        ...

    @abstractmethod
    def unload(self) -> None:
        ...

    @abstractmethod
    def update_params(
        self,
        *,
        temperature: float,
        lsd_steps: int,
        sentence_pause_ms: int,
        max_text_tokens: int,
    ) -> None:
        ...

    @abstractmethod
    def start_stream(
        self,
        text: str,
        voice_path: str,
        *,
        speed: float = 1.0,
        pitch: float = 1.0,
    ) -> StreamHandle:
        ...

    @abstractmethod
    def runtime_info(self) -> dict[str, Any]:
        ...
