"""API tests: app shell, offline docs, system monitor, settings, voices, history, model."""
from __future__ import annotations

import io
import math
import struct
import wave


def make_wav_bytes(seconds: float = 1.5, sample_rate: int = 24000) -> bytes:
    """Build a small real PCM WAV recording (a 440 Hz tone) in memory."""
    frames = int(seconds * sample_rate)
    samples = [
        int(12000 * math.sin(2 * math.pi * 440 * index / sample_rate))
        for index in range(frames)
    ]
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(struct.pack(f"<{frames}h", *samples))
    return buffer.getvalue()


# ---------------------------------------------------------------------------
# App shell / offline assets / health
# ---------------------------------------------------------------------------

def test_health_reports_real_state(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["app"] == "Pocket TTS Manager"
    assert body["model_installed"] is True
    assert body["frontend_built"] is True
    assert body["platform"]["python_version"]
    assert body["engine_state"] in {"unloaded", "loaded", "error"}


def test_frontend_spa_and_offline_docs(client):
    index = client.get("/")
    assert index.status_code == 200
    assert "text/html" in index.headers["content-type"]
    assert '<div id="root">' in index.text

    # Client-side routes fall back to the SPA index document.
    for route in ("/studio", "/voices", "/history", "/model", "/performance", "/settings"):
        page = client.get(route)
        assert page.status_code == 200, route
        assert '<div id="root">' in page.text

    docs = client.get("/docs")
    assert docs.status_code == 200
    assert "/static/swagger-ui/swagger-ui-bundle.js" in docs.text
    assert "/static/swagger-ui/swagger-ui.css" in docs.text
    assert "https://" not in docs.text.split("<script")[0]

    bundle = client.get("/static/swagger-ui/swagger-ui-bundle.js")
    assert bundle.status_code == 200
    assert len(bundle.content) > 100_000
    stylesheet = client.get("/static/swagger-ui/swagger-ui.css")
    assert stylesheet.status_code == 200
    assert len(stylesheet.content) > 10_000

    schema = client.get("/openapi.json")
    assert schema.status_code == 200
    paths = schema.json()["paths"]
    for path in (
        "/api/health",
        "/api/tts/generate",
        "/api/tts/cancel/{request_id}",
        "/api/voices",
        "/api/settings",
        "/api/history",
        "/api/model/status",
        "/api/engine/load",
        "/api/system",
    ):
        assert path in paths, path

    missing = client.get("/api/not-a-real-endpoint")
    assert missing.status_code == 404
    assert client.get("/assets/does-not-exist.js").status_code == 404


def test_system_snapshot_contains_live_measurements(client):
    response = client.get("/api/system")
    assert response.status_code == 200
    snapshot = response.json()
    assert snapshot["uptime_seconds"] >= 0
    assert snapshot["cpu"]["count_logical"] >= 1
    assert 0 <= snapshot["cpu"]["percent"] <= 100
    assert isinstance(snapshot["cpu"]["per_core_percent"], list)
    assert snapshot["memory"]["total_bytes"] > 0
    assert snapshot["process"]["rss_bytes"] > 0
    assert snapshot["disk"]["free_bytes"] > 0
    assert snapshot["platform"]["os"]
    assert snapshot["tools"]["ffmpeg_available"] is True
    assert snapshot["tools"]["ffprobe_available"] is True
    assert client.get("/api/system/health").json()["ok"] is True


# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------

def test_settings_metadata_defaults_and_roundtrip(client):
    original = client.get("/api/settings")
    assert original.status_code == 200
    payload = original.json()
    assert set(payload["settings"]) == {"audio", "generation", "performance", "app"}
    assert payload["parameter_info"]["speed"]["support"] == "post_process"
    assert payload["parameter_info"]["temperature"]["support"] == "native"
    assert payload["parameter_info"]["stream_buffer_ms"]["support"] == "player"
    assert "speed" in payload["parameter_info"]
    assert payload["options"]["sample_rates"]
    assert payload["options"]["output_formats"] == ["wav", "flac", "mp3", "ogg"]
    assert payload["selected_voice_id"]
    try:
        response = client.patch(
            "/api/settings",
            json={
                "audio": {"speed": 1.25, "temperature": 0.5, "output_format": "flac"},
                "performance": {"threads": 3},
                "app": {"keep_partial_stream": False, "history_limit": 120},
            },
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["settings"]["audio"]["speed"] == 1.25
        assert body["settings"]["audio"]["temperature"] == 0.5
        assert body["settings"]["audio"]["output_format"] == "flac"
        assert body["settings"]["performance"]["threads"] == 3
        assert body["settings"]["app"]["keep_partial_stream"] is False
        assert body["settings"]["app"]["history_limit"] == 120
        assert "performance.threads" in body["requires_reload"]

        persisted = client.get("/api/settings").json()["settings"]
        assert persisted["audio"]["speed"] == 1.25
        assert persisted["performance"]["threads"] == 3

        bad_range = client.patch("/api/settings", json={"audio": {"speed": 9}})
        assert bad_range.status_code == 422
        unknown_key = client.patch("/api/settings", json={"unknown": 1})
        assert unknown_key.status_code == 422
        unknown_voice = client.patch("/api/settings", json={"generation": {"voice_id": "v_missing"}})
        assert unknown_voice.status_code == 404

        reset_audio = client.post("/api/settings/reset", json={"section": "audio"})
        assert reset_audio.status_code == 200
        assert reset_audio.json()["settings"]["audio"]["speed"] == 1.0
        assert reset_audio.json()["settings"]["performance"]["threads"] == 3

        bad_section = client.post("/api/settings/reset", json={"section": "nope"})
        assert bad_section.status_code == 400
    finally:
        reset_all = client.post("/api/settings/reset", json={"section": "all"})
        assert reset_all.status_code == 200, reset_all.text
        result = reset_all.json()
        target = result["settings"]
        defaults = payload["defaults"]
        # Everything returns to its default except the generation voice id,
        # which the backend re-validates against the installed voices.
        assert target["audio"] == defaults["audio"]
        assert target["performance"] == defaults["performance"]
        assert target["app"] == defaults["app"]
        assert target["generation"]["mode"] == defaults["generation"]["mode"]
        assert target["generation"]["voice_id"]  # a valid voice is chosen
        assert target["generation"]["voice_id"] in {
            voice["id"] for voice in client.get("/api/voices").json()["items"]
        }
        assert result["selected_voice_id"]


# ---------------------------------------------------------------------------
# Voice library
# ---------------------------------------------------------------------------

def test_voice_library_upload_preview_export_import_delete(client, selected_voice):
    wav_bytes = make_wav_bytes(1.5)
    created_ids: list[str] = []
    try:
        upload = client.post(
            "/api/voices",
            files={"file": ("test_tone.wav", wav_bytes, "audio/wav")},
            data={"name": "Test Tone Voice"},
        )
        assert upload.status_code == 200, upload.text
        voice = upload.json()["voice"]
        created_ids.append(voice["id"])
        assert voice["id"].startswith("v_")
        assert voice["name"] == "Test Tone Voice"
        assert voice["bundled"] is False
        assert voice["reference"]["sample_rate"] == 24000
        assert voice["reference"]["channels"] == 1
        assert abs(voice["reference"]["duration_seconds"] - 1.5) < 0.02
        assert voice["original"]["filename"] == "test_tone.wav"
        assert len(voice["peaks"]) > 10
        # Uploading a profile must not silently change the selected voice.
        assert upload.json()["selected_voice_id"] == selected_voice

        detail = client.get(f"/api/voices/{voice['id']}")
        assert detail.status_code == 200
        assert detail.json()["voice"]["id"] == voice["id"]

        audio = client.get(f"/api/voices/{voice['id']}/audio")
        assert audio.status_code == 200
        assert audio.headers["content-type"] == "audio/wav"
        assert audio.content[:4] == b"RIFF"

        original = client.get(f"/api/voices/{voice['id']}/audio?original=true&download=true")
        assert original.status_code == 200
        assert "attachment" in original.headers["content-disposition"]
        assert original.content == wav_bytes

        rename = client.patch(f"/api/voices/{voice['id']}", json={"name": "Renamed Tone"})
        assert rename.status_code == 200
        assert rename.json()["voice"]["name"] == "Renamed Tone"

        select = client.post(f"/api/voices/{voice['id']}/select")
        assert select.status_code == 200
        assert select.json()["selected_voice_id"] == voice["id"]

        export = client.get(f"/api/voices/{voice['id']}/export")
        assert export.status_code == 200
        assert export.headers["content-type"] == "application/zip"
        assert export.content[:2] == b"PK"

        imported = client.post(
            "/api/voices/import",
            files={"file": ("tone-export.zip", export.content, "application/zip")},
        )
        assert imported.status_code == 200, imported.text
        imported_voice = imported.json()["voice"]
        created_ids.append(imported_voice["id"])
        assert imported_voice["id"] != voice["id"]
        assert imported_voice["name"] == "Renamed Tone"
        assert abs(imported_voice["reference"]["duration_seconds"] - 1.5) < 0.02

        # Invalid uploads are rejected cleanly.
        bad_ext = client.post(
            "/api/voices",
            files={"file": ("notes.txt", b"hello", "text/plain")},
        )
        assert bad_ext.status_code == 400
        empty = client.post(
            "/api/voices",
            files={"file": ("empty.wav", b"", "audio/wav")},
        )
        assert empty.status_code == 400
        too_short = client.post(
            "/api/voices",
            files={"file": ("short.wav", make_wav_bytes(0.2), "audio/wav")},
        )
        assert too_short.status_code == 400
        bad_zip = client.post(
            "/api/voices/import",
            files={"file": ("fake.zip", b"not a zip", "application/zip")},
        )
        assert bad_zip.status_code == 400

        cache = client.post("/api/voices/cache/clear")
        assert cache.status_code == 200
        assert "removed_files" in cache.json()

        missing = client.get("/api/voices/v_does_not_exist")
        assert missing.status_code == 404
    finally:
        # Restore the original selected voice and remove every test profile.
        client.post(f"/api/voices/{selected_voice}/select")
        for voice_id in created_ids:
            client.delete(f"/api/voices/{voice_id}")
    listing = client.get("/api/voices").json()
    assert listing["selected_voice_id"] == selected_voice
    assert all(not item["id"].startswith("v_") or item["id"] == selected_voice for item in listing["items"])
    bundled = next(item for item in listing["items"] if item["id"] == selected_voice)
    assert bundled["bundled"] is True
    # Bundled voices are protected from deletion.
    protected = client.delete(f"/api/voices/{selected_voice}")
    assert protected.status_code == 400


# ---------------------------------------------------------------------------
# Model manager
# ---------------------------------------------------------------------------

def test_model_status_verify_and_download_guard(client):
    status = client.get("/api/model/status")
    assert status.status_code == 200
    info = status.json()
    assert info["installed"] is True
    assert info["integrity"] == "ok"
    assert len(info["files"]) >= 8
    assert all(item["ok"] is True for item in info["files"])
    assert info["archive"]["cached"] in (True, False)
    assert info["disk_free_bytes"] > 0
    assert any(voice["name"] == "Alba" for voice in info["voices"])

    verify = client.post("/api/model/verify")
    assert verify.status_code == 200, verify.text
    result = verify.json()["result"]
    assert result["ok"] is True
    assert result["missing_files"] == []
    assert result["mismatched_files"] == []
    assert result["checked_files"] == len(info["files"])
    assert verify.json()["status"]["integrity"] == "ok"

    duplicate = client.post("/api/model/download")
    assert duplicate.status_code == 409
    assert "already installed" in duplicate.json()["detail"].lower()

    cancel_idle = client.post("/api/model/cancel")
    assert cancel_idle.status_code == 200
    assert cancel_idle.json()["cancelling"] is False


# ---------------------------------------------------------------------------
# Empty history / benchmarks / engine guards
# ---------------------------------------------------------------------------

def test_history_and_benchmarks_are_clean_before_generation(client):
    # Start from a clean slate even if previous manual runs left records behind;
    # the session fixture restores the user's original data afterwards.
    cleared = client.delete("/api/history")
    assert cleared.status_code == 200
    listing = client.get("/api/history").json()
    assert listing["total"] == 0
    assert listing["items"] == []
    stats = client.get("/api/history/stats").json()
    assert stats["records"] == 0
    assert stats["completed"] == 0
    assert stats["total_audio_seconds"] == 0

    assert client.get("/api/history/missing-record").status_code == 404
    assert client.delete("/api/history/missing-record").status_code == 404
    assert client.get("/api/history/missing-record/audio").status_code == 404
    assert client.get("/api/history/missing-record/peaks").status_code == 404

    bench_clear = client.delete("/api/engine/benchmarks")
    assert bench_clear.status_code == 200
    assert client.get("/api/engine/benchmarks").json()["count"] == 0
    assert client.get("/api/engine/benchmarks").json()["items"] == []


def test_engine_guards_when_unloaded(client, selected_voice):
    client.post("/api/engine/unload")
    status = client.get("/api/engine/status")
    assert status.status_code == 200
    state = status.json()
    assert state["state"] == "unloaded"
    assert state["loaded"] is False
    assert state["threads"]["reload_required"] is False

    generate = client.post(
        "/api/tts/generate",
        json={"text": "Hello", "voice_id": selected_voice, "mode": "generate_only"},
    )
    assert generate.status_code == 409
    assert "not loaded" in generate.json()["detail"].lower()

    benchmark = client.post("/api/engine/benchmark")
    assert benchmark.status_code == 409

    invalid_text = client.post("/api/tts/generate", json={"text": "   ", "mode": "generate_only"})
    assert invalid_text.status_code == 400
    bad_request_id = client.post(
        "/api/tts/generate",
        json={"text": "Hello", "mode": "generate_only", "request_id": "x"},
    )
    assert bad_request_id.status_code == 400
    missing_voice = client.post(
        "/api/tts/generate",
        json={"text": "Hello", "mode": "generate_only", "voice_id": "v_missing"},
    )
    assert missing_voice.status_code == 404

    cancel_unknown = client.post("/api/tts/cancel/does_not_exist")
    assert cancel_unknown.status_code == 200
    assert cancel_unknown.json()["cancelled"] is False
