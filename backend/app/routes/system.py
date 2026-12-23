"""System resource monitoring API."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ...core.constants import VERSION
from ...services.system import MONITOR

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("")
def system_snapshot() -> dict[str, Any]:
    """Real CPU, memory, process, thermal, battery and disk measurements."""
    return MONITOR.snapshot()


@router.get("/health")
def health() -> dict[str, Any]:
    """Lightweight liveness probe."""
    return {"ok": True, "app": "Pocket TTS Manager", "version": VERSION}
