"""Generation history persisted as JSON with audio files in outputs/."""
from __future__ import annotations

import json
import logging
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..core.constants import TEXT_PREVIEW_CHARS
from ..core.paths import HISTORY_DIR, HISTORY_FILE, OUTPUTS_DIR, PEAKS_DIR

log = logging.getLogger("pockettts.history")


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _preview(text: str) -> str:
    flat = " ".join(text.split())
    if len(flat) <= TEXT_PREVIEW_CHARS:
        return flat
    return flat[: TEXT_PREVIEW_CHARS - 1].rstrip() + "…"


def _valid_record_id(record_id: str) -> bool:
    return bool(record_id) and all(c.isalnum() or c in "_-" for c in record_id) and len(record_id) <= 64


class HistoryService:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._records: list[dict[str, Any]] = []
        self._loaded = False
        self._last_save = 0.0

    # ------------------------------------------------------------------
    # Persistence
    # ------------------------------------------------------------------
    def _load(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        if not HISTORY_FILE.exists():
            self._records = []
            return
        try:
            raw = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                raw = raw.get("records", [])
            if not isinstance(raw, list):
                raise ValueError("history file has unexpected structure")
            self._records = [r for r in raw if isinstance(r, dict) and _valid_record_id(str(r.get("id", "")))]
        except (OSError, ValueError) as exc:
            log.warning("Could not read history file (%s); starting with empty history", exc)
            try:
                HISTORY_FILE.replace(HISTORY_FILE.with_suffix(".json.invalid"))
            except OSError:
                pass
            self._records = []
        changed = False
        for record in self._records:
            if record.get("status") == "running":
                record["status"] = "interrupted"
                record["error"] = "The server stopped before this generation finished"
                changed = True
        if changed:
            self._save_now()

    def _save_now(self) -> None:
        HISTORY_DIR.mkdir(parents=True, exist_ok=True)
        tmp = HISTORY_FILE.with_suffix(".json.tmp")
        payload = {"version": 1, "records": self._records}
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(HISTORY_FILE)
        self._last_save = time.monotonic()

    def _save(self) -> None:
        self._save_now()

    # ------------------------------------------------------------------
    # CRUD
    # ------------------------------------------------------------------
    def create(
        self,
        *,
        record_id: str,
        mode: str,
        text: str,
        voice_id: str | None,
        voice_name: str | None,
        settings: dict[str, Any],
    ) -> dict[str, Any]:
        record: dict[str, Any] = {
            "id": record_id,
            "created_at": _iso_now(),
            "finished_at": None,
            "mode": mode,
            "status": "running",
            "text": text,
            "text_preview": _preview(text),
            "chars": len(text),
            "voice_id": voice_id,
            "voice_name": voice_name,
            "settings": settings,
            "duration_seconds": 0.0,
            "generation_seconds": 0.0,
            "ttfa_seconds": None,
            "playback_start_seconds": None,
            "realtime_factor": None,
            "sample_rate": settings.get("sample_rate"),
            "channels": settings.get("channels"),
            "format": settings.get("output_format", "wav"),
            "size_bytes": None,
            "file": None,
            "peaks_available": False,
            "partial": False,
            "error": None,
        }
        with self._lock:
            self._load()
            self._records.insert(0, record)
            self._save()
        return dict(record)

    def update(self, record_id: str, **fields: Any) -> dict[str, Any] | None:
        with self._lock:
            self._load()
            for record in self._records:
                if record["id"] == record_id:
                    record.update(fields)
                    if record.get("status") != "running" and not record.get("finished_at"):
                        record["finished_at"] = _iso_now()
                    self._save()
                    return dict(record)
        return None

    def get(self, record_id: str) -> dict[str, Any] | None:
        if not _valid_record_id(record_id):
            return None
        with self._lock:
            self._load()
            for record in self._records:
                if record["id"] == record_id:
                    return dict(record)
        return None

    def list(
        self,
        *,
        limit: int = 50,
        offset: int = 0,
        mode: str | None = None,
        status: str | None = None,
    ) -> dict[str, Any]:
        limit = max(1, min(int(limit), 200))
        offset = max(0, int(offset))
        with self._lock:
            self._load()
            items = list(self._records)
            if mode:
                items = [r for r in items if r.get("mode") == mode]
            if status:
                items = [r for r in items if r.get("status") == status]
            total = len(items)
            page = items[offset : offset + limit]
            return {
                "items": [self._public(r) for r in page],
                "total": total,
                "limit": limit,
                "offset": offset,
            }

    def _public(self, record: dict[str, Any]) -> dict[str, Any]:
        rec = dict(record)
        # Do not expose the full text in list responses.
        rec.pop("text", None)
        rec["has_audio"] = bool(record.get("file"))
        return rec

    def full(self, record_id: str) -> dict[str, Any] | None:
        record = self.get(record_id)
        if record is None:
            return None
        record["has_audio"] = bool(record.get("file"))
        return record

    def delete(self, record_id: str) -> bool:
        if not _valid_record_id(record_id):
            return False
        with self._lock:
            self._load()
            target = None
            remaining = []
            for record in self._records:
                if record["id"] == record_id and target is None:
                    target = record
                else:
                    remaining.append(record)
            if target is None:
                return False
            self._records = remaining
            self._remove_files(target)
            self._save()
            return True

    def clear(self) -> int:
        with self._lock:
            self._load()
            count = len(self._records)
            for record in self._records:
                self._remove_files(record)
            self._records = []
            self._save()
            # Remove orphaned audio/peak files that belong to no record.
            for directory, pattern in ((OUTPUTS_DIR, "*"), (PEAKS_DIR, "*.json")):
                try:
                    for path in directory.glob(pattern):
                        if path.is_file():
                            path.unlink(missing_ok=True)
                except OSError:
                    pass
            return count

    def _remove_files(self, record: dict[str, Any]) -> None:
        try:
            file_name = record.get("file")
            if file_name:
                path = (OUTPUTS_DIR / Path(str(file_name)).name)
                if path.parent == OUTPUTS_DIR and path.is_file():
                    path.unlink(missing_ok=True)
            peak_path = PEAKS_DIR / f"{record['id']}.json"
            if peak_path.parent == PEAKS_DIR:
                peak_path.unlink(missing_ok=True)
        except OSError as exc:
            log.warning("Could not remove files for %s: %s", record.get("id"), exc)

    def prune(self, limit: int) -> int:
        removed = 0
        with self._lock:
            self._load()
            while len(self._records) > limit:
                old = self._records.pop()
                self._remove_files(old)
                removed += 1
            if removed:
                self._save()
        return removed

    # ------------------------------------------------------------------
    # Audio / peaks
    # ------------------------------------------------------------------
    def audio_path(self, record_id: str) -> Path | None:
        record = self.get(record_id)
        if not record or not record.get("file"):
            return None
        name = Path(str(record["file"])).name
        path = OUTPUTS_DIR / name
        if path.parent != OUTPUTS_DIR or not path.is_file():
            return None
        return path

    def save_peaks(self, record_id: str, peaks: list[float]) -> None:
        if not _valid_record_id(record_id):
            return
        try:
            PEAKS_DIR.mkdir(parents=True, exist_ok=True)
            path = PEAKS_DIR / f"{record_id}.json"
            path.write_text(json.dumps(peaks), encoding="utf-8")
            self.update(record_id, peaks_available=True)
        except OSError as exc:
            log.warning("Could not save peaks for %s: %s", record_id, exc)

    def get_peaks(self, record_id: str) -> list[float] | None:
        record = self.get(record_id)
        if record is None:
            return None
        path = PEAKS_DIR / f"{record_id}.json"
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return [float(v) for v in data if isinstance(v, (int, float))]
        except (OSError, ValueError):
            pass
        return []

    # ------------------------------------------------------------------
    # Aggregates
    # ------------------------------------------------------------------
    def stats(self) -> dict[str, Any]:
        with self._lock:
            self._load()
            files = 0
            total_audio = 0.0
            total_size = 0
            total_gen = 0.0
            completed = 0
            cancelled = 0
            failed = 0
            by_mode = {"stream": 0, "auto_play": 0, "generate_only": 0}
            voices: dict[str, int] = {}
            for r in self._records:
                status = r.get("status")
                if status == "completed":
                    completed += 1
                elif status == "cancelled":
                    cancelled += 1
                elif status in ("failed", "interrupted"):
                    failed += 1
                mode = r.get("mode")
                if mode in by_mode:
                    by_mode[mode] += 1
                if r.get("voice_name"):
                    voices[r["voice_name"]] = voices.get(r["voice_name"], 0) + 1
                total_audio += float(r.get("duration_seconds") or 0.0)
                total_gen += float(r.get("generation_seconds") or 0.0)
                if r.get("file") and (OUTPUTS_DIR / Path(str(r["file"])).name).is_file():
                    files += 1
                    try:
                        total_size += (OUTPUTS_DIR / Path(str(r["file"])).name).stat().st_size
                    except OSError:
                        pass
            top_voice = max(voices.items(), key=lambda kv: kv[1])[0] if voices else None
            return {
                "records": len(self._records),
                "completed": completed,
                "cancelled": cancelled,
                "failed": failed,
                "files": files,
                "total_audio_seconds": round(total_audio, 2),
                "total_size_bytes": total_size,
                "total_generation_seconds": round(total_gen, 2),
                "by_mode": by_mode,
                "top_voice": top_voice,
            }

    def recent(self, limit: int = 8) -> list[dict[str, Any]]:
        with self._lock:
            self._load()
            return [self._public(r) for r in self._records[:limit]]

    def active(self) -> list[dict[str, Any]]:
        with self._lock:
            self._load()
            return [self._public(r) for r in self._records if r.get("status") == "running"]


HISTORY = HistoryService()
