"""Model download, integrity verification, extraction and status reporting."""
from __future__ import annotations

import hashlib
import json
import logging
import os
import secrets
import shutil
import threading
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from ..core.constants import (
    MODEL_ARCHIVE_NAME,
    MODEL_ARCHIVE_SHA256,
    MODEL_ARCHIVE_SIZE,
    MODEL_CORE_ONNX,
    MODEL_FILES,
    MODEL_ID,
    MODEL_LANGUAGE,
    MODEL_NAME,
    MODEL_PRECISION,
    MODEL_URL,
)
from ..core.paths import DOWNLOADS_DIR, MODEL_DIR, MODEL_DIR_NAME, MODELS_DIR

log = logging.getLogger("pockettts.model")

MARKER_FILE = MODELS_DIR / ".install-state.json"
MAX_ARCHIVE_ENTRIES = 200
MAX_EXTRACTED_BYTES = 3 * 1024 * 1024 * 1024  # 3 GiB safety limit


class ModelError(RuntimeError):
    """User-presentable model management error."""


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            block = handle.read(chunk_size)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def _dir_size(path: Path) -> int:
    total = 0
    try:
        for entry in path.rglob("*"):
            if entry.is_file():
                try:
                    total += entry.stat().st_size
                except OSError:
                    pass
    except OSError:
        pass
    return total


class ModelManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._state: dict[str, Any] = {
            "phase": "idle",  # idle | downloading | verifying | extracting | installing | error | cancelled
            "downloaded_bytes": 0,
            "total_bytes": MODEL_ARCHIVE_SIZE,
            "percent": 0.0,
            "speed_bps": 0.0,
            "eta_seconds": None,
            "error": None,
            "message": None,
            "started_at": None,
        }
        self._thread: threading.Thread | None = None
        self._cancel = threading.Event()
        self._last_verify: dict[str, Any] | None = None
        self.on_installed: Callable[[], None] | None = None
        self._last_install: dict[str, Any] | None = None

    # ------------------------------------------------------------------
    # Marker / state helpers
    # ------------------------------------------------------------------
    def _read_marker(self) -> dict[str, Any] | None:
        try:
            data = json.loads(MARKER_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except (OSError, ValueError):
            pass
        return None

    def _write_marker(self, extra: dict[str, Any] | None = None) -> None:
        payload: dict[str, Any] = {
            "model_id": MODEL_ID,
            "archive_sha256": MODEL_ARCHIVE_SHA256,
            "installed_at": _iso_now(),
            "files": {k: v["sha256"] for k, v in MODEL_FILES.items()},
        }
        if extra:
            payload.update(extra)
        tmp = MARKER_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        tmp.replace(MARKER_FILE)

    def _read_manifest(self) -> dict[str, Any] | None:
        try:
            raw = json.loads((MODEL_DIR / "manifest.json").read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return raw
        except (OSError, ValueError):
            pass
        return None

    # ------------------------------------------------------------------
    # Status
    # ------------------------------------------------------------------
    def check_files(self) -> dict[str, Any]:
        """Quick (size-based) integrity scan."""
        missing: list[str] = []
        mismatched: list[str] = []
        files: list[dict[str, Any]] = []
        for rel, info in MODEL_FILES.items():
            path = MODEL_DIR / rel
            expected_size = int(info["size"])  # type: ignore[arg-type]
            actual_size: int | None = None
            try:
                if path.is_file():
                    actual_size = path.stat().st_size
            except OSError:
                actual_size = None
            if actual_size is None:
                missing.append(rel)
            elif actual_size != expected_size:
                mismatched.append(rel)
            files.append(
                {
                    "path": rel,
                    "size_bytes": actual_size,
                    "expected_size_bytes": expected_size,
                    "ok": actual_size == expected_size,
                }
            )
        installed = not missing and not mismatched
        if installed:
            marker = self._read_marker()
            integrity = (
                "ok"
                if marker and marker.get("archive_sha256") == MODEL_ARCHIVE_SHA256
                else "size_ok"
            )
            if self._last_verify and not self._last_verify.get("ok", False):
                integrity = "corrupted"
        elif missing and len(missing) == len(MODEL_FILES):
            integrity = "missing"
        else:
            integrity = "corrupted"
        return {
            "installed": installed,
            "integrity": integrity,
            "missing_files": missing,
            "mismatched_files": mismatched,
            "files": files,
        }

    def is_installed(self) -> bool:
        return bool(self.check_files()["installed"])

    def archive_path(self) -> Path:
        return DOWNLOADS_DIR / MODEL_ARCHIVE_NAME

    def status(self) -> dict[str, Any]:
        with self._lock:
            job = dict(self._state)
        files_info = self.check_files()
        manifest = self._read_manifest() if files_info["installed"] else None
        marker = self._read_marker()
        archive = self.archive_path()
        partial = DOWNLOADS_DIR / (MODEL_ARCHIVE_NAME + ".part")
        try:
            free_bytes = shutil.disk_usage(MODELS_DIR).free
        except OSError:
            free_bytes = None
        voices: list[dict[str, str]] = []
        if manifest and isinstance(manifest.get("voices"), list):
            for voice in manifest["voices"]:
                if isinstance(voice, dict):
                    voices.append(
                        {
                            "id": str(voice.get("id", "")),
                            "name": str(voice.get("name", "")),
                            "file": str(voice.get("file", "")),
                        }
                    )
        downloading = job["phase"] in ("downloading", "verifying", "extracting", "installing")
        return {
            "id": MODEL_ID,
            "name": MODEL_NAME,
            "language": MODEL_LANGUAGE,
            "precision": MODEL_PRECISION,
            "architecture": "Pocket TTS (Flow-LM + Mimi codec)",
            "installed": files_info["installed"],
            "integrity": files_info["integrity"],
            "missing_files": files_info["missing_files"],
            "mismatched_files": files_info["mismatched_files"],
            "files": files_info["files"],
            "size_bytes": _dir_size(MODEL_DIR) if files_info["installed"] else None,
            "archive": {
                "name": MODEL_ARCHIVE_NAME,
                "url": MODEL_URL,
                "size_bytes": MODEL_ARCHIVE_SIZE,
                "sha256": MODEL_ARCHIVE_SHA256,
                "cached": archive.is_file(),
                "partial_bytes": partial.stat().st_size if partial.is_file() else 0,
            },
            "disk_free_bytes": free_bytes,
            "model_dir": f"models/{MODEL_DIR_NAME}",
            "required_components": [Path(p).name for p in MODEL_CORE_ONNX] + ["tokenizer.model"],
            "manifest": manifest,
            "voices": voices,
            "installed_at": (marker or {}).get("installed_at"),
            "verified_at": (marker or {}).get("verified_at"),
            "download": {
                "active": bool(self._thread and self._thread.is_alive()),
                "phase": job["phase"],
                "downloaded_bytes": job["downloaded_bytes"],
                "total_bytes": job["total_bytes"],
                "percent": round(float(job["percent"]), 2),
                "speed_bps": round(float(job["speed_bps"]), 1),
                "eta_seconds": job["eta_seconds"],
                "error": job["error"],
                "message": job["message"],
                "started_at": job["started_at"],
            },
            "last_verify": self._last_verify,
            "last_install": self._last_install,
        }

    # ------------------------------------------------------------------
    # Full verification
    # ------------------------------------------------------------------
    def verify_full(self) -> dict[str, Any]:
        start = time.perf_counter()
        missing: list[str] = []
        mismatched: list[str] = []
        hashes: dict[str, str] = {}
        checked = 0
        for rel, info in MODEL_FILES.items():
            path = MODEL_DIR / rel
            if not path.is_file():
                missing.append(rel)
                continue
            digest = _sha256_file(path)
            checked += 1
            hashes[rel] = digest
            if digest != info["sha256"]:
                mismatched.append(rel)
        ok = not missing and not mismatched
        result = {
            "ok": ok,
            "missing_files": missing,
            "mismatched_files": mismatched,
            "checked_files": checked,
            "elapsed_seconds": round(time.perf_counter() - start, 2),
            "verified_at": _iso_now(),
        }
        self._last_verify = result
        if ok:
            self._write_marker({"verified_at": result["verified_at"], "files": hashes})
        return result

    # ------------------------------------------------------------------
    # Download + install
    # ------------------------------------------------------------------
    def _set_state(self, **values: Any) -> None:
        with self._lock:
            self._state.update(values)

    def _snapshot_state(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def start_download(self) -> dict[str, Any]:
        with self._lock:
            if self._thread and self._thread.is_alive():
                raise ModelError("A model download is already in progress")
            if self.is_installed():
                raise ModelError("The model is already installed")
            self._cancel.clear()
            self._state.update(
                {
                    "phase": "downloading",
                    "downloaded_bytes": 0,
                    "total_bytes": MODEL_ARCHIVE_SIZE,
                    "percent": 0.0,
                    "speed_bps": 0.0,
                    "eta_seconds": None,
                    "error": None,
                    "message": "Starting download",
                    "started_at": _iso_now(),
                }
            )
            self._thread = threading.Thread(
                target=self._run_install_safe, name="model-download", daemon=True
            )
            self._thread.start()
        return self.status()

    def cancel_download(self) -> dict[str, Any]:
        with self._lock:
            active = bool(self._thread and self._thread.is_alive())
            if active:
                self._cancel.set()
        return {"cancelling": active, **self.status()}

    def install_sync(self, zip_override: Path | None = None) -> dict[str, Any]:
        """Blocking install used by scripts/setup."""
        result = self._run_install(zip_override)
        return result

    def _run_install_safe(self) -> None:
        try:
            self._run_install(None)
        except _DownloadCancelled:
            self._set_state(
                phase="cancelled",
                error=None,
                message="Download cancelled; partial file kept for resume",
                speed_bps=0.0,
                eta_seconds=None,
            )
            log.info("Model download cancelled by user")
        except ModelError as exc:
            self._set_state(phase="error", error=str(exc), message=None, speed_bps=0.0, eta_seconds=None)
            log.error("Model install failed: %s", exc)
        except Exception:  # pragma: no cover - defensive
            log.exception("Unexpected model install failure")
            self._set_state(
                phase="error",
                error="Unexpected error while installing the model. See the server log for details.",
                message=None,
            )

    def _run_install(self, zip_override: Path | None) -> dict[str, Any]:
        start = time.perf_counter()
        self._set_state(
            phase="downloading" if zip_override is None else "verifying",
            error=None,
            message="Preparing model archive",
            started_at=self._snapshot_state().get("started_at") or _iso_now(),
        )
        if self.is_installed():
            with self._lock:
                self._last_install = {"installed": True, "skipped": True, "seconds": 0.0}
                self._state.update(phase="idle", message=None, percent=100.0)
            return self.status()

        archive = zip_override if zip_override is not None else self.archive_path()
        if zip_override is None:
            self._download_archive(archive)
        else:
            if not archive.is_file():
                raise ModelError("The selected model archive does not exist")
            size = archive.stat().st_size
            self._set_state(
                phase="verifying",
                downloaded_bytes=size,
                total_bytes=size,
                percent=100.0,
                speed_bps=0.0,
                eta_seconds=0,
                message="Verifying archive checksum",
            )

        self._set_state(phase="verifying", message="Verifying archive integrity (SHA-256)", speed_bps=0.0, eta_seconds=None)
        size = archive.stat().st_size
        digest = _sha256_file(archive)
        if digest != MODEL_ARCHIVE_SHA256:
            if zip_override is None:
                try:
                    archive.unlink()
                except OSError:
                    pass
            raise ModelError(
                "The model archive failed its SHA-256 integrity check and was rejected. "
                "Delete the cached archive and try again."
            )

        # Structural validation before touching the models directory.
        self._validate_zip(archive)

        self._set_state(phase="extracting", message="Extracting model files")
        token = secrets.token_hex(4)
        extract_dir = MODELS_DIR / f".extract-{token}"
        old_dir = MODELS_DIR / f".previous-{token}"
        try:
            extract_dir.mkdir(parents=True, exist_ok=False)
            self._extract_zip(archive, extract_dir)
            extracted_ok, extracted_hashes = self._verify_extracted(extract_dir)
            self._set_state(phase="installing", message="Verifying extracted files")
            if not extracted_ok:
                raise ModelError("Extracted model files failed verification")
            if MODEL_DIR.exists():
                # Only the application's own model directory is replaced, and
                # the previous copy is moved aside (not deleted first) so a
                # failure cannot destroy a working install.
                MODEL_DIR.replace(old_dir)
            try:
                extract_dir.replace(MODEL_DIR)
            except OSError:
                if old_dir.exists() and not MODEL_DIR.exists():
                    old_dir.replace(MODEL_DIR)
                raise
            if old_dir.exists():
                shutil.rmtree(old_dir, ignore_errors=True)
            self._write_marker({"verified_at": _iso_now(), "files": extracted_hashes})
        finally:
            if extract_dir.exists():
                shutil.rmtree(extract_dir, ignore_errors=True)

        elapsed = round(time.perf_counter() - start, 2)
        self._last_verify = {
            "ok": True,
            "missing_files": [],
            "mismatched_files": [],
            "checked_files": len(MODEL_FILES),
            "elapsed_seconds": None,
            "verified_at": _iso_now(),
        }
        with self._lock:
            self._last_install = {
                "installed": True,
                "skipped": False,
                "seconds": elapsed,
                "archive_sha256": digest,
                "completed_at": _iso_now(),
            }
            self._state.update(
                phase="idle",
                percent=100.0,
                speed_bps=0.0,
                eta_seconds=0,
                error=None,
                message=None,
            )
        log.info("Model installed and verified in %.1fs", elapsed)
        if self.on_installed is not None:
            try:
                self.on_installed()
            except Exception:
                log.exception("on_installed callback failed")
        return self.status()

    # -- network --------------------------------------------------------
    def _download_archive(self, archive: Path) -> None:
        DOWNLOADS_DIR.mkdir(parents=True, exist_ok=True)
        part = archive.with_name(archive.name + ".part")

        # Reuse a complete cached archive when present.
        if archive.is_file() and archive.stat().st_size == MODEL_ARCHIVE_SIZE:
            if _sha256_file(archive) == MODEL_ARCHIVE_SHA256:
                self._set_state(
                    phase="verifying",
                    downloaded_bytes=MODEL_ARCHIVE_SIZE,
                    total_bytes=MODEL_ARCHIVE_SIZE,
                    percent=100.0,
                    message="Using cached archive",
                )
                return
            archive.unlink(missing_ok=True)
        elif archive.is_file():
            archive.unlink(missing_ok=True)

        existing = part.stat().st_size if part.is_file() else 0
        if existing > MODEL_ARCHIVE_SIZE:
            part.unlink(missing_ok=True)
            existing = 0
        if existing == MODEL_ARCHIVE_SIZE:
            # Complete download from a previous run: verify by hash.
            if _sha256_file(part) == MODEL_ARCHIVE_SHA256:
                part.replace(archive)
                self._set_state(
                    phase="verifying",
                    downloaded_bytes=MODEL_ARCHIVE_SIZE,
                    percent=100.0,
                    message="Using cached download",
                )
                return
            part.unlink(missing_ok=True)
            existing = 0

        headers = {"User-Agent": "PocketTTS-Manager/1.0", "Accept": "application/octet-stream"}
        if existing > 0:
            headers["Range"] = f"bytes={existing}-"
        request = urllib.request.Request(MODEL_URL, headers=headers)
        try:
            response = urllib.request.urlopen(request, timeout=60)
        except urllib.error.HTTPError as exc:
            if exc.code == 416 and existing > 0:
                # Range not satisfiable: restart cleanly.
                part.unlink(missing_ok=True)
                return self._download_archive(archive)
            raise ModelError(f"Download failed (HTTP {exc.code}). Check the network connection and try again.") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise ModelError("Download failed: could not reach the model host. Check the network connection and try again.") from exc

        with response:
            status = getattr(response, "status", 200)
            content_length = int(response.headers.get("Content-Length") or 0)
            if status == 206 and existing > 0:
                mode = "ab"
                total = existing + content_length if content_length else MODEL_ARCHIVE_SIZE
            else:
                mode = "wb"
                existing = 0
                total = content_length or MODEL_ARCHIVE_SIZE
                self._set_state(downloaded_bytes=0)
            total = max(total, 1)
            self._set_state(total_bytes=total, downloaded_bytes=existing, phase="downloading", message="Downloading model archive")
            downloaded = existing
            window_start = time.perf_counter()
            window_bytes = 0
            last_update = 0.0
            try:
                with part.open(mode) as handle:
                    while True:
                        if self._cancel.is_set():
                            raise _DownloadCancelled()
                        try:
                            block = response.read(256 * 1024)
                        except (TimeoutError, OSError) as exc:
                            raise ModelError(
                                "Download interrupted. The partial file was kept; press Download again to resume."
                            ) from exc
                        if not block:
                            break
                        handle.write(block)
                        downloaded += len(block)
                        window_bytes += len(block)
                        now = time.perf_counter()
                        if now - last_update >= 0.2 or downloaded >= total:
                            elapsed = max(now - window_start, 1e-6)
                            speed = window_bytes / elapsed
                            remaining = max(total - downloaded, 0)
                            eta = int(remaining / speed) if speed > 0 else None
                            self._set_state(
                                downloaded_bytes=downloaded,
                                total_bytes=total,
                                percent=min(100.0, downloaded * 100.0 / total),
                                speed_bps=speed,
                                eta_seconds=eta,
                            )
                            last_update = now
                            if now - window_start >= 1.0:
                                window_start = now
                                window_bytes = 0
            except _DownloadCancelled:
                self._set_state(
                    phase="cancelled",
                    message="Download cancelled; partial file kept for resume",
                    speed_bps=0.0,
                    eta_seconds=None,
                )
                raise
        if downloaded < MODEL_ARCHIVE_SIZE:
            raise ModelError(
                "The download ended before the full archive was received. The partial file was kept; press Download again to resume."
            )
        part.replace(archive)
        self._set_state(percent=100.0, downloaded_bytes=downloaded, speed_bps=0.0, eta_seconds=0, phase="verifying")

    # -- zip handling ---------------------------------------------------
    def _validate_zip(self, archive: Path) -> None:
        try:
            with zipfile.ZipFile(archive) as zf:
                infos = zf.infolist()
                if len(infos) > MAX_ARCHIVE_ENTRIES:
                    raise ModelError("The model archive contains an unexpected number of entries")
                total_size = 0
                names: set[str] = set()
                for info in infos:
                    name = info.filename
                    if name.startswith("/") or name.startswith("\\") or ":" in name:
                        raise ModelError("The model archive contains an unsafe path")
                    parts = Path(name).parts
                    if any(part == ".." for part in parts):
                        raise ModelError("The model archive contains an unsafe path")
                    if info.is_dir():
                        continue
                    total_size += info.file_size
                    if total_size > MAX_EXTRACTED_BYTES:
                        raise ModelError("The model archive expands beyond the allowed size")
                    names.add(name)
                for rel in MODEL_FILES:
                    if rel not in names:
                        raise ModelError(f"The model archive is missing a required file ({rel})")
                self._set_state(message="Checking archive CRC")
                bad = zf.testzip()
                if bad is not None:
                    raise ModelError("The model archive is corrupted (CRC check failed)")
        except zipfile.BadZipFile as exc:
            raise ModelError("The downloaded file is not a valid ZIP archive") from exc
        except OSError as exc:
            raise ModelError("Could not read the model archive") from exc

    def _extract_zip(self, archive: Path, target: Path) -> None:
        with zipfile.ZipFile(archive) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                rel = Path(info.filename)
                destination = target.joinpath(*rel.parts)
                # Defence in depth: resolved destination must stay in target.
                if target.resolve() not in destination.resolve().parents:
                    raise ModelError("The model archive contains an unsafe path")
                destination.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as source, destination.open("wb") as sink:
                    shutil.copyfileobj(source, sink, length=1024 * 1024)

    def _verify_extracted(self, directory: Path) -> tuple[bool, dict[str, str]]:
        hashes: dict[str, str] = {}
        for rel, info in MODEL_FILES.items():
            path = directory / rel
            if not path.is_file() or path.stat().st_size != int(info["size"]):  # type: ignore[arg-type]
                return False, hashes
            # Hashing every file catches corrupted extractions before install.
            hashes[rel] = _sha256_file(path)
            if hashes[rel] != info["sha256"]:
                return False, hashes
        return True, hashes


class _DownloadCancelled(Exception):
    pass


MODEL = ModelManager()
