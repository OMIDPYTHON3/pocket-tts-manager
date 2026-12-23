"""Lifecycle & memory regression tests for the native C++ inference engine.

These tests pin the reported bug: repeated load/unload and reload cycles must
never accumulate multiple PocketTTS model instances or progressively grow the
process's retained memory. They assert the process-wide native instance counter
(`ptt_live_instances`) stays at exactly one while loaded / zero while unloaded,
and that RSS returns to a stable baseline after every unload.

Deliberately tested through the real FastAPI + native stack (same path the
frontend uses), because the leak reproduced at the manager/app boundary when a
loaded engine was dropped without an explicit unload().
"""
from __future__ import annotations

import gc
import random
import threading
import time

import psutil
import pytest

_RSS_SLACK_MB = 80.0


def _rss_mb() -> float:
    return psutil.Process().memory_info().rss / 1e6


def native_live_instances() -> int:
    """Process-wide number of live native PocketTTS instances (0 or 1 expected)."""
    from backend.inference.native_backend import native_live_instances as _count

    return _count()


def _load(client) -> dict:
    response = client.post("/api/engine/load")
    assert response.status_code == 200, response.text
    return response.json()


def _unload(client) -> dict:
    response = client.post("/api/engine/unload")
    assert response.status_code == 200, response.text
    return response.json()


def _reload(client) -> dict:
    response = client.post("/api/engine/reload")
    assert response.status_code == 200, response.text
    return response.json()


def _assert_unloaded(status: dict) -> None:
    assert status["state"] == "unloaded"
    assert status["loaded"] is False
    assert status["live_instances"] == 0


def _assert_loaded(status: dict) -> None:
    assert status["state"] == "loaded"
    assert status["loaded"] is True
    assert status["live_instances"] == 1, "exactly one model instance may be alive"
    assert status["runtime"]["instances"] == 1


def _settle() -> None:
    gc.collect()
    time.sleep(0.4)


def _synthesize(client, selected_voice: str, request_id: str) -> dict:
    """Run one short real generation and assert it completes with audio."""
    response = client.post(
        "/api/tts/generate",
        json={
            "text": "Hello from the lifecycle test.",
            "voice_id": selected_voice,
            "mode": "generate_only",
            "request_id": request_id,
        },
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "completed", result
    assert result["has_audio"] is True
    assert result["duration_seconds"] > 0.3
    return result


def test_load_unload_ten_cycles_no_leak(client, selected_voice):
    """10x load/unload: instance count must be 1/0 and RSS must not grow."""
    from backend.inference.manager import ENGINE

    ENGINE.unload()
    _settle()

    # Warm up one cycle so one-time process costs (library, allocators) settle
    # before we measure the "no growth" baseline.
    _load(client)
    _unload(client)
    _settle()
    baseline_rss = _rss_mb()
    baseline_instances = native_live_instances()
    assert baseline_instances == 0
    max_unloaded_rss = baseline_rss

    for i in range(1, 11):
        loaded = _load(client)
        _assert_loaded(loaded)
        assert native_live_instances() == 1, f"load {i}: one live instance"

        unloaded = _unload(client)
        _assert_unloaded(unloaded)
        _settle()
        assert native_live_instances() == 0, f"unload {i}: instance must be released"
        unloaded_rss = _rss_mb()
        max_unloaded_rss = max(max_unloaded_rss, unloaded_rss)

    # Retained memory after each unload must not grow from the stable baseline.
    assert max_unloaded_rss <= baseline_rss + _RSS_SLACK_MB, (
        f"unloaded RSS grew: baseline={baseline_rss:.1f}MB "
        f"max={max_unloaded_rss:.1f}MB"
    )
    # A further generation still works after all the churn.
    _load(client)
    _synthesize(client, selected_voice, "lifecycle_load_unload_after")
    _unload(client)
    assert native_live_instances() == 0
    client.delete("/api/history")


def test_reload_ten_cycles_speech_after_each(client, selected_voice):
    """10x reload: at most one live instance throughout, speech works each time."""
    _load(client)
    _settle()
    first = _rss_mb()

    for i in range(1, 11):
        loaded = _reload(client)
        _assert_loaded(loaded)
        assert native_live_instances() == 1, f"reload {i}: exactly one instance"
        # Speech must still work immediately after every reload.
        _synthesize(client, selected_voice, f"lifecycle_reload_{i:02d}")
        rss = _rss_mb()
        # The loaded footprint must not keep growing cycle over cycle.
        if i > 1:
            assert rss <= first + _RSS_SLACK_MB, (
                f"loaded RSS after reload {i} grew too much: {rss:.1f}MB vs {first:.1f}MB"
            )

    _unload(client)
    _settle()
    assert native_live_instances() == 0
    client.delete("/api/history")


def test_failed_load_releases_partial_instance(client, monkeypatch):
    """A load that raises after creating the native handle must not leak it."""
    from backend.inference.manager import ENGINE
    from backend.inference.native_backend import NativeEngine

    ENGINE.unload()
    _settle()
    assert native_live_instances() == 0

    # Simulate a mid-initialization failure: the native instance is created by
    # the real load(), then a Python-side error propagates. Historically the
    # manager dropped the engine without unload() and the instance leaked.
    real_load = NativeEngine.load

    def failing_load(self, config):
        real_load(self, config)  # create the real native instance
        raise RuntimeError("simulated post-create failure")

    monkeypatch.setattr(NativeEngine, "load", failing_load)
    status = _load(client)
    assert status["state"] == "error"
    assert "simulated" in (status["error"] or "")
    assert status["live_instances"] == 0, "failed load must release its partial instance"
    assert native_live_instances() == 0
    # No stale "loaded" metrics/backend may remain attached to the error state.
    assert status["loaded"] is False
    assert status["load_info"] is None
    assert status["load_seconds"] is None
    assert status["model_memory"] is None
    assert status["loaded_at"] is None
    assert status["threads"]["active"] is None
    assert status["backends"]["active"] is None

    # Restore the real implementation: the very next load must work and hold
    # exactly one instance (proves no stale handle or stuck error state).
    monkeypatch.setattr(NativeEngine, "load", real_load)
    loaded = _load(client)
    _assert_loaded(loaded)
    assert native_live_instances() == 1
    _unload(client)
    assert native_live_instances() == 0


def test_unload_clears_runtime_status_metadata(client):
    """status() must stop reporting load-time metrics once the engine is gone."""
    loaded = _load(client)
    _assert_loaded(loaded)
    assert loaded["load_info"] is not None
    assert loaded["load_seconds"] is not None
    assert loaded["model_memory"] is not None
    assert loaded["loaded_at"] is not None
    assert loaded["backends"]["active"] == "native"
    assert loaded["threads"]["active"] == loaded["threads"]["configured"]

    unloaded = _unload(client)
    _assert_unloaded(unloaded)
    assert unloaded["loaded"] is False
    assert unloaded["load_info"] is None
    assert unloaded["load_seconds"] is None
    assert unloaded["model_memory"] is None
    assert unloaded["loaded_at"] is None
    assert unloaded["threads"]["active"] is None
    assert unloaded["backends"]["active"] is None
    assert unloaded["rss_after_unload_bytes"] is not None

    # A second unload stays idempotent and keeps the metadata cleared.
    repeat = _unload(client)
    _assert_unloaded(repeat)
    assert repeat["load_info"] is None
    assert repeat["model_memory"] is None
    assert repeat["backends"]["active"] is None

    loaded_again = _load(client)
    _assert_loaded(loaded_again)
    assert loaded_again["backends"]["active"] == "native"
    _unload(client)


def test_failed_reload_clears_status_and_next_load_works(client, monkeypatch):
    """A failed reload must release the old model and reset loaded metadata."""
    from backend.inference.manager import ENGINE
    from backend.inference.native_backend import NativeEngine

    _load(client)
    _assert_loaded(client.get("/api/engine/status").json())

    real_load = NativeEngine.load

    def failing_reload(self, config):
        raise RuntimeError("simulated reload failure")

    monkeypatch.setattr(NativeEngine, "load", failing_reload)
    status = _reload(client)
    assert status["state"] == "error"
    assert "simulated reload failure" in (status["error"] or "")
    assert status["loaded"] is False
    assert status["live_instances"] == 0
    assert native_live_instances() == 0
    assert status["load_info"] is None
    assert status["load_seconds"] is None
    assert status["model_memory"] is None
    assert status["loaded_at"] is None
    assert status["threads"]["active"] is None
    assert status["backends"]["active"] is None

    monkeypatch.setattr(NativeEngine, "load", real_load)
    loaded = _load(client)
    _assert_loaded(loaded)
    assert native_live_instances() == 1
    _unload(client)
    assert native_live_instances() == 0


def test_unexpected_load_exception_never_sticks_in_loading(client, monkeypatch):
    """An unexpected exception in the load path must fail cleanly, not stick."""
    from backend.inference.manager import EngineManager, ENGINE

    _unload(client)

    def failing_config(self):
        raise RuntimeError("simulated config failure")

    monkeypatch.setattr(EngineManager, "_build_config", failing_config)
    status = _load(client)
    assert status["state"] == "error"
    assert status["loading"] is False
    assert status["loaded"] is False
    assert "simulated config failure" in (status["error"] or "")
    assert status["live_instances"] == 0
    assert native_live_instances() == 0
    assert status["load_info"] is None
    assert status["model_memory"] is None

    # The engine must not be wedged in "loading"; loading again succeeds.
    monkeypatch.undo()
    loaded = _load(client)
    _assert_loaded(loaded)
    assert ENGINE.status()["state"] == "loaded"
    _unload(client)
    assert native_live_instances() == 0


def test_dropped_loaded_engine_releases_handle_on_gc():
    """Dropping a loaded engine without unload() frees its native instance."""
    from backend.inference.manager import ENGINE
    from backend.inference.native_backend import NativeEngine
    from backend.core.paths import MODEL_DIR, VOICES_DIR
    from backend.inference.base import EngineConfig

    ENGINE.unload()
    _settle()
    assert native_live_instances() == 0

    engine = NativeEngine()
    engine.load(
        EngineConfig(
            models_dir=MODEL_DIR / "models",
            voices_dir=VOICES_DIR,
            tokenizer_path=MODEL_DIR / "models" / "tokenizer.model",
            precision="fp32",
            temperature=0.7,
            lsd_steps=1,
            threads=2,
            sentence_pause_ms=250,
            max_text_tokens=50,
        )
    )
    assert native_live_instances() == 1

    del engine  # no unload() — the __del__ safety net must free the handle
    _settle()
    assert native_live_instances() == 0, "dropped loaded engine must be released"


def test_unload_is_idempotent(client):
    from backend.inference.manager import ENGINE

    ENGINE.unload()
    first = _unload(client)
    second = _unload(client)
    assert first["state"] == "unloaded"
    assert second["state"] == "unloaded"
    _load(client)
    _unload(client)
    _unload(client)
    assert native_live_instances() == 0


def test_engine_features_do_not_pin_old_instances(client, selected_voice):
    """A completed generation must not keep an old instance alive across reload."""
    from backend.inference.manager import ENGINE

    for i in range(3):
        ENGINE.unload()
        _load(client)
        _synthesize(client, selected_voice, f"lifecycle_pin_{int(time.time())}_{i}")
        _reload(client)
        assert native_live_instances() == 1, "stale instance after generation+reload"
    _unload(client)
    assert native_live_instances() == 0
    client.delete("/api/history")


def test_concurrent_lifecycle_requests_never_multiple_instances(client):
    """Concurrent load/unload/reload requests must never produce >1 instance."""
    from backend.inference.manager import ENGINE
    from backend.inference.base import EngineBusyError

    ENGINE.unload()
    observed = {"max": 0}
    unexpected: list[str] = []
    record_lock = threading.Lock()

    def worker(seed: int) -> None:
        rng = random.Random(seed)
        try:
            for _ in range(5):
                op = rng.choice(("load", "unload", "reload"))
                if op == "load":
                    ENGINE.load()
                elif op == "unload":
                    ENGINE.unload()
                else:
                    ENGINE.reload()
                n = native_live_instances()
                with record_lock:
                    observed["max"] = max(observed["max"], n)
        except EngineBusyError:
            # Expected under concurrency (e.g. load while already loading).
            pass
        except Exception as exc:  # pragma: no cover
            with record_lock:
                unexpected.append(f"{type(exc).__name__}: {exc}")

    threads = [threading.Thread(target=worker, args=(seed,)) for seed in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert not unexpected, unexpected
    assert observed["max"] <= 1, f"observed {observed['max']} live instances under concurrency"
    ENGINE.unload()
    assert native_live_instances() == 0
