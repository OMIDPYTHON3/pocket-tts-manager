"""Shared pytest fixtures for the Pocket TTS Manager backend tests.

The tests exercise the real FastAPI application (including the native TTS
engine for generation tests). Every mutable runtime data directory is backed
up before the test session and restored afterwards, so running the suite never
changes the user's real settings, voices, history or benchmark list.
"""
from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path

import pytest

# The test suite starts with an unloaded engine and loads it explicitly.
os.environ.setdefault("POCKETTTS_AUTO_LOAD", "0")

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKUP_DIRS = ("config", "history", "voices", "outputs")


@pytest.fixture(scope="session")
def state_backup():
    """Snapshot runtime data folders and restore them after the session."""
    backup_root = Path(tempfile.mkdtemp(prefix="pockettts-test-backup-"))
    for name in BACKUP_DIRS:
        source = PROJECT_ROOT / name
        if source.exists():
            shutil.copytree(source, backup_root / name)
    try:
        yield backup_root
    finally:
        for name in BACKUP_DIRS:
            target = PROJECT_ROOT / name
            saved = backup_root / name
            if target.exists():
                shutil.rmtree(target)
            if saved.exists():
                shutil.copytree(saved, target)
        shutil.rmtree(backup_root, ignore_errors=True)


@pytest.fixture(scope="session")
def client(state_backup):
    """In-process TestClient with a real lifespan (monitor started, no auto-load)."""
    from fastapi.testclient import TestClient

    from backend.app.main import create_app

    app = create_app()
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture(scope="session")
def selected_voice(client):
    """Return the id of the bundled Alba voice profile."""
    payload = client.get("/api/voices").json()
    bundled = next((item for item in payload["items"] if item.get("bundled")), None)
    assert bundled is not None, "Bundled voice should be installed"
    return bundled["id"]


@pytest.fixture(scope="session")
def loaded_engine(client):
    """Load the real model once for all generation tests and unload it afterwards."""
    client.post("/api/engine/unload")
    response = client.post("/api/engine/load")
    assert response.status_code == 200, response.text
    status = response.json()
    assert status["state"] == "loaded", status
    assert status["loaded"] is True
    yield status
    cleanup = client.post("/api/engine/unload")
    assert cleanup.status_code == 200, cleanup.text
