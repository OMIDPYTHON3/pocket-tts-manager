"""Model download, verification and installation API."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ...services.model_manager import MODEL

router = APIRouter(prefix="/api/model", tags=["model"])


@router.get("/status")
def model_status() -> dict[str, Any]:
    """Model installation, integrity, download progress and cache state."""
    return MODEL.status()


@router.post("/download")
def model_download() -> dict[str, Any]:
    """Start the resumable download + checksum verification + installation."""
    return MODEL.start_download()


@router.post("/cancel")
def model_cancel() -> dict[str, Any]:
    """Cancel an active model download (partial file is kept for resume)."""
    return MODEL.cancel_download()


@router.post("/verify")
def model_verify() -> dict[str, Any]:
    """Hash every installed model file against the pinned SHA-256 table."""
    result = MODEL.verify_full()
    return {"result": result, "status": MODEL.status()}
