"""Real engine tests: model load, REST generation, formats, history, WebSocket streaming."""
from __future__ import annotations

import io
import json
import struct

import numpy as np
import soundfile as sf


DEFAULT_AUDIO = {
    "speed": 1.0,
    "pitch": 1.0,
    "temperature": 0.3,
    "lsd_steps": 1,
    "sentence_pause_ms": 250,
    "max_text_tokens": 50,
    "sample_rate": 24000,
    "output_format": "wav",
    "channels": 1,
    "quality": "standard",
    "stream_buffer_ms": 300,
}


def _cleanup_history(client) -> None:
    response = client.delete("/api/history")
    assert response.status_code == 200, response.text


def _reset_audio(client) -> None:
    response = client.patch("/api/settings", json={"audio": DEFAULT_AUDIO})
    assert response.status_code == 200, response.text


def test_engine_load_reports_real_runtime(client, loaded_engine, selected_voice):
    status = client.get("/api/engine/status")
    assert status.status_code == 200
    engine = status.json()
    assert engine["state"] == "loaded"
    assert engine["loaded"] is True
    assert engine["loading"] is False
    assert engine["error"] is None
    assert engine["load_seconds"] and engine["load_seconds"] > 0
    assert engine["threads"]["configured"] >= 1
    assert engine["threads"]["active"] == engine["threads"]["configured"]
    assert engine["threads"]["reload_required"] is False
    assert engine["runtime"]["backend"] == "native-cpp"
    assert engine["runtime"]["library"] == "libpockettts.so"
    assert "CPUExecutionProvider" in engine["runtime"]["providers"]
    assert engine["backends"]["active"] == "native"
    assert engine["parameters"]["temperature"] == 0.3
    assert engine["parameters"]["lsd_steps"] == 1
    assert engine["active_generation"] is None
    # The loaded engine reports real model runtime memory.
    assert engine["model_memory"] is not None


def test_rest_generation_wav_history_and_audio_endpoints(client, loaded_engine, selected_voice):
    _cleanup_history(client)
    _reset_audio(client)

    request_id = "pytest_rest_wav_001"
    response = client.post(
        "/api/tts/generate",
        json={
            "text": "Hello from Pocket TTS.",
            "voice_id": selected_voice,
            "mode": "generate_only",
            "request_id": request_id,
        },
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["id"] == request_id
    assert result["status"] == "completed"
    assert result["partial"] is False
    assert result["has_audio"] is True
    assert result["duration_seconds"] > 0.4
    assert result["generation_seconds"] > 0
    assert result["ttfa_seconds"] is not None and result["ttfa_seconds"] >= 0
    assert result["realtime_factor"] > 0
    assert result["chunks"] >= 1
    assert result["format"] == "wav"
    assert result["sample_rate"] == 24000
    assert result["channels"] == 1
    assert result["file"] == f"{request_id}.wav"
    assert result["url"] == f"/api/history/{request_id}/audio"
    assert result["download_url"] == f"/api/history/{request_id}/audio?download=true"

    # Download and validate the actual rendered audio.
    audio = client.get(result["url"])
    assert audio.status_code == 200
    assert audio.headers["content-type"] == "audio/wav"
    assert len(audio.content) == result["size_bytes"]
    assert audio.content[:4] == b"RIFF"
    data, sample_rate = sf.read(io.BytesIO(audio.content), dtype="float32")
    assert sample_rate == 24000
    assert data.ndim == 1  # mono
    assert abs(len(data) / sample_rate - result["duration_seconds"]) < 0.05
    assert float(np.sqrt(np.mean(data**2))) > 0.001  # not silence

    ranged = client.get(result["url"], headers={"Range": "bytes=0-1023"})
    assert ranged.status_code == 206
    assert len(ranged.content) == 1024
    assert ranged.content[:4] == b"RIFF"
    assert "content-range" in ranged.headers

    download = client.get(result["download_url"])
    assert download.status_code == 200
    assert "attachment" in download.headers["content-disposition"]

    peaks = client.get(f"/api/history/{request_id}/peaks")
    assert peaks.status_code == 200
    peak_body = peaks.json()
    assert peak_body["peaks_available"] is True
    assert len(peak_body["peaks"]) > 10
    assert all(0.0 <= value <= 1.0 for value in peak_body["peaks"])

    # History record, list, stats and metadata.
    detail = client.get(f"/api/history/{request_id}")
    assert detail.status_code == 200
    record = detail.json()["record"]
    assert record["id"] == request_id
    assert record["status"] == "completed"
    assert record["mode"] == "generate_only"
    assert record["text"] == "Hello from Pocket TTS."
    assert record["voice_id"] == selected_voice
    assert record["voice_name"] == "Alba"
    assert record["format"] == "wav"
    assert record["settings"]["speed"] == 1.0
    assert record["has_audio"] is True

    listing = client.get("/api/history?limit=20&offset=0")
    assert listing.status_code == 200
    listed = listing.json()
    assert listed["total"] == 1
    assert listed["items"][0]["id"] == request_id
    assert "text" not in listed["items"][0]  # full text only in detail responses
    assert listed["items"][0]["has_audio"] is True

    filtered = client.get("/api/history?mode=generate_only&status=completed").json()
    assert filtered["total"] == 1
    assert client.get("/api/history?status=failed").json()["total"] == 0

    stats = client.get("/api/history/stats").json()
    assert stats["records"] == 1
    assert stats["completed"] == 1
    assert stats["files"] == 1
    assert stats["total_audio_seconds"] > 0.4
    assert stats["total_size_bytes"] == len(audio.content)
    assert stats["by_mode"]["generate_only"] == 1
    assert stats["top_voice"] == "Alba"

    # Reusing a request id is rejected before running the engine.
    duplicate = client.post(
        "/api/tts/generate",
        json={"text": "Hello again.", "voice_id": selected_voice, "request_id": request_id},
    )
    assert duplicate.status_code == 400
    assert "already exists" in duplicate.json()["detail"].lower()

    # Validation errors.
    empty = client.post(
        "/api/tts/generate",
        json={"text": "   ", "voice_id": selected_voice, "mode": "generate_only"},
    )
    assert empty.status_code == 400
    too_long = client.post(
        "/api/tts/generate",
        json={"text": "word " * 4001, "voice_id": selected_voice},
    )
    assert too_long.status_code == 400
    bad_mode = client.post(
        "/api/tts/generate",
        json={"text": "Hi", "voice_id": selected_voice, "mode": "nope"},
    )
    assert bad_mode.status_code == 422
    bad_voice = client.post(
        "/api/tts/generate",
        json={"text": "Hi", "voice_id": "v_missing", "mode": "generate_only"},
    )
    assert bad_voice.status_code == 404

    # Deleting the record removes audio and peak metadata.
    deleted = client.delete(f"/api/history/{request_id}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] == request_id
    assert client.get(f"/api/history/{request_id}").status_code == 404
    assert client.get(result["url"]).status_code == 404
    assert client.get(f"/api/history/{request_id}/peaks").status_code == 404
    assert client.get("/api/history").json()["total"] == 0
    assert client.get("/api/history/stats").json()["records"] == 0


def test_rest_generation_respects_output_encoding(client, loaded_engine, selected_voice):
    _cleanup_history(client)
    try:
        patched = client.patch(
            "/api/settings",
            json={
                "audio": {
                    "output_format": "mp3",
                    "sample_rate": 16000,
                    "channels": 2,
                    "quality": "high",
                    "speed": 1.15,
                }
            },
        )
        assert patched.status_code == 200, patched.text
        response = client.post(
            "/api/tts/generate",
            json={
                "text": "Format test.",
                "voice_id": selected_voice,
                "mode": "auto_play",
                "request_id": "pytest_rest_mp3_001",
            },
        )
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["status"] == "completed"
        assert result["format"] == "mp3"
        assert result["sample_rate"] == 16000
        assert result["channels"] == 2
        assert result["file"].endswith(".mp3")
        assert result["has_audio"] is True
        record = client.get("/api/history/pytest_rest_mp3_001").json()["record"]
        assert record["mode"] == "auto_play"
        assert record["settings"]["output_format"] == "mp3"
        assert record["settings"]["speed"] == 1.15

        audio = client.get(result["url"])
        assert audio.status_code == 200
        assert audio.headers["content-type"] == "audio/mpeg"
        assert len(audio.content) == result["size_bytes"]
        decoded, sample_rate = sf.read(io.BytesIO(audio.content), dtype="float32")
        assert sample_rate == 16000
        assert decoded.ndim == 2 and decoded.shape[1] == 2
        assert float(np.max(np.abs(decoded))) > 0.001

        stats = client.get("/api/history/stats").json()
        assert stats["files"] == 1
        assert stats["by_mode"]["auto_play"] == 1
    finally:
        _cleanup_history(client)
        _reset_audio(client)


def _receive_event(ws):
    message = ws.receive()
    assert message["type"] == "websocket.send", message
    if message.get("bytes") is not None:
        return ("bytes", message["bytes"])
    return ("json", json.loads(message["text"]))


def test_websocket_streaming_delivers_incremental_pcm_and_record(client, loaded_engine, selected_voice):
    _cleanup_history(client)
    _reset_audio(client)
    request_id = "pytest_ws_stream_001"
    text = "Hello from streaming."

    with client.websocket_connect("/api/tts/stream") as ws:
        ws.send_json(
            {
                "type": "start",
                "text": text,
                "voice_id": selected_voice,
                "request_id": request_id,
            }
        )
        started_kind, started = _receive_event(ws)
        assert started_kind == "json"
        assert started["type"] == "started"
        assert started["record_id"] == request_id
        assert started["voice"] == {"id": selected_voice, "name": "Alba"}
        assert started["mode"] == "stream"
        assert started["sample_rate"] == 24000
        assert started["channels"] == 1
        assert started["sample_format"] == "f32le"

        chunk_events = 0
        chunk_binaries = 0
        total_samples = 0
        saw_signal = False
        complete = None
        while complete is None:
            kind, payload = _receive_event(ws)
            if kind == "json":
                event_type = payload.get("type")
                if event_type == "chunk":
                    assert payload["samples"] > 0
                    assert payload["duration_seconds"] > 0
                    assert payload["generated_seconds"] > 0
                    chunk_events += 1
                    # Each chunk JSON is immediately followed by its binary PCM frame.
                    bin_kind, pcm = _receive_event(ws)
                    assert bin_kind == "bytes"
                    assert len(pcm) == payload["samples"] * 4
                    samples = np.frombuffer(pcm, dtype="<f4")
                    assert np.all(np.isfinite(samples))
                    if float(np.max(np.abs(samples))) > 0.001:
                        saw_signal = True
                    total_samples += int(samples.size)
                    chunk_binaries += 1
                elif event_type == "complete":
                    complete = payload
                else:
                    raise AssertionError(f"Unexpected event: {payload}")
            else:
                raise AssertionError("Received binary frame without a preceding chunk event")

    assert saw_signal
    assert chunk_events == chunk_binaries
    assert complete["id"] == request_id
    assert complete["status"] == "completed"
    assert complete["has_audio"] is True
    assert complete["format"] == "wav"
    assert complete["chunks"] == chunk_events
    assert chunk_events >= 1
    assert abs(total_samples / 24000 - complete["duration_seconds"]) < 0.05
    assert complete["generation_seconds"] > 0
    assert complete["ttfa_seconds"] is not None
    assert complete["record"]["mode"] == "stream"
    assert complete["record"]["status"] == "completed"
    assert complete["record"]["text"] == text
    assert complete["url"] == f"/api/history/{request_id}/audio"

    saved = client.get(complete["url"])
    assert saved.status_code == 200
    assert len(saved.content) == complete["size_bytes"]
    # The saved WAV duration matches the streamed PCM sample count.
    data, rate = sf.read(io.BytesIO(saved.content), dtype="float32")
    assert rate == 24000
    assert abs(len(data) / rate - total_samples / 24000) < 0.05

    history = client.get("/api/history").json()
    assert history["total"] == 1
    assert history["items"][0]["id"] == request_id
    assert history["items"][0]["mode"] == "stream"
    assert client.get("/api/history/stats").json()["by_mode"]["stream"] == 1
    assert client.delete(f"/api/history/{request_id}").status_code == 200


def test_websocket_rejects_invalid_start_and_cancels_cleanly(client, loaded_engine, selected_voice):
    _cleanup_history(client)
    try:
        # Invalid request -> protocol error event, no history record.
        with client.websocket_connect("/api/tts/stream") as ws:
            ws.send_json({"type": "start", "text": "", "voice_id": selected_voice})
            kind, event = _receive_event(ws)
            assert kind == "json"
            assert event["type"] == "error"
            assert "text" in event["message"].lower()
        assert client.get("/api/history").json()["total"] == 0

        # Cancel after the first real PCM chunk: the server stops and reports
        # a cancelled result instead of a completed one.
        request_id = "pytest_ws_cancel_001"
        text = (
            "One sentence here. Two sentences here. Three sentences here. "
            "Four sentences here. Five sentences here."
        )
        with client.websocket_connect("/api/tts/stream") as ws:
            ws.send_json(
                {
                    "type": "start",
                    "text": text,
                    "voice_id": selected_voice,
                    "request_id": request_id,
                }
            )
            kind, started = _receive_event(ws)
            assert kind == "json" and started["type"] == "started"

            # Wait for the first chunk and its binary payload, then cancel.
            while True:
                kind, payload = _receive_event(ws)
                if kind == "json" and payload.get("type") == "chunk":
                    bin_kind, _pcm = _receive_event(ws)
                    assert bin_kind == "bytes"
                    break
                assert not (kind == "json" and payload.get("type") in ("error", "complete")), payload
            ws.send_json({"type": "cancel"})

            final = None
            while final is None:
                kind, payload = _receive_event(ws)
                if kind == "json" and payload.get("type") in ("complete", "error"):
                    final = payload
            assert final["type"] == "complete", final
            assert final["id"] == request_id
            assert final["status"] == "cancelled"
            assert final["chunks"] >= 1

        record = client.get(f"/api/history/{request_id}")
        if record.status_code == 200:
            assert record.json()["record"]["status"] == "cancelled"
        assert client.delete(f"/api/history/{request_id}").status_code in (200, 404)
        assert client.get("/api/history").json()["total"] == 0
    finally:
        _cleanup_history(client)


def test_benchmark_real_run_and_thread_reload(client, loaded_engine, selected_voice):
    client.delete("/api/engine/benchmarks")
    response = client.post("/api/engine/benchmark")
    assert response.status_code == 200, response.text
    body = response.json()
    item = body["benchmark"]
    assert item["id"].startswith("bench_")
    assert item["threads"] == 2
    assert item["backend"] == "native"
    assert item["ttfa_seconds"] is not None and item["ttfa_seconds"] >= 0
    assert item["generation_seconds"] > 0
    assert item["audio_seconds"] > 0.5
    assert item["realtime_factor"] > 0
    assert item["temperature"] == 0.3
    assert item["voice_name"] == "Alba"
    assert item["text"].startswith("The quick brown fox")
    assert len(body["items"]) == 1
    # Benchmarks never create history records or saved output files.
    assert client.get("/api/history").json()["total"] == 0

    listed = client.get("/api/engine/benchmarks")
    assert listed.status_code == 200
    assert listed.json()["count"] == 1
    assert listed.json()["items"][0]["id"] == item["id"]
    cleared = client.delete("/api/engine/benchmarks")
    assert cleared.status_code == 200
    assert cleared.json()["removed"] == 1
    assert client.get("/api/engine/benchmarks").json()["count"] == 0

    # Native inference settings sync into a loaded engine immediately.
    patched = client.patch(
        "/api/settings",
        json={
            "audio": {
                "temperature": 0.6,
                "lsd_steps": 2,
                "sentence_pause_ms": 100,
                "max_text_tokens": 40,
            }
        },
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["runtime_synced"] is True
    assert patched.json()["requires_reload"] == []
    params = client.get("/api/engine/status").json()["parameters"]
    assert params == {
        "temperature": 0.6,
        "lsd_steps": 2,
        "sentence_pause_ms": 100,
        "max_text_tokens": 40,
    }
    reset_audio = client.post("/api/settings/reset", json={"section": "audio"})
    assert reset_audio.status_code == 200
    assert reset_audio.json()["runtime_synced"] is True
    params = client.get("/api/engine/status").json()["parameters"]
    assert params == {
        "temperature": 0.3,
        "lsd_steps": 1,
        "sentence_pause_ms": 250,
        "max_text_tokens": 50,
    }

    # Thread changes require an engine reload; the reload endpoint applies them.
    threads_patch = client.patch("/api/settings", json={"performance": {"threads": 3}})
    assert threads_patch.status_code == 200, threads_patch.text
    assert threads_patch.json()["requires_reload"] == ["performance.threads"]
    before = client.get("/api/engine/status").json()
    assert before["threads"] == {"configured": 3, "active": 2, "reload_required": True}

    reloaded = client.post("/api/engine/reload")
    assert reloaded.status_code == 200, reloaded.text
    after = reloaded.json()
    assert after["state"] == "loaded"
    assert after["loaded"] is True
    assert after["threads"] == {"configured": 3, "active": 3, "reload_required": False}
    assert after["parameters"]["temperature"] == 0.3
    assert after["load_seconds"] and after["load_seconds"] > 0
    assert after["active_generation"] is None
