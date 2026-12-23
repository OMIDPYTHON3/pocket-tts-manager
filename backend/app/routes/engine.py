"""Inference engine lifecycle and benchmark API."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query

from ...inference.manager import ENGINE
from ...services.system import BENCHMARKS
from ...services.tts import TTS

router = APIRouter(prefix="/api/engine", tags=["engine"])


@router.get("/status")
def engine_status() -> dict[str, Any]:
    """Live engine state, runtime parameters, active job and recent metrics."""
    return ENGINE.status()


@router.post("/load")
def engine_load() -> dict[str, Any]:
    """Load the ONNX model into the native (or Python) inference engine."""
    return ENGINE.load()


@router.post("/unload")
def engine_unload() -> dict[str, Any]:
    """Unload the model and release its memory."""
    return ENGINE.unload()


@router.post("/reload")
def engine_reload() -> dict[str, Any]:
    """Reload the model, applying the configured thread count and parameters."""
    return ENGINE.reload()


@router.get("/benchmarks")
def list_benchmarks() -> dict[str, Any]:
    """List stored real benchmark runs (newest first)."""
    items = BENCHMARKS.list()
    return {"items": items, "count": len(items)}


@router.post("/benchmark")
def run_benchmark(voice_id: str | None = Query(default=None)) -> dict[str, Any]:
    """Run a real speech-generation benchmark with the currently loaded model."""
    item = TTS.run_benchmark(voice_id=voice_id)
    return {"benchmark": item, "items": BENCHMARKS.list()}


@router.delete("/benchmarks")
def clear_benchmarks() -> dict[str, Any]:
    """Delete all stored benchmark runs."""
    count = len(BENCHMARKS.list())
    BENCHMARKS.clear()
    return {"removed": count}
