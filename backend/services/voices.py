"""Voice reference library: upload, conversion, preview metadata, import/export."""
from __future__ import annotations

import json
import logging
import re
import secrets
import shutil
import threading
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import soundfile as sf

from ..core.constants import (
    BUNDLED_VOICE_ID,
    ENGINE_SAMPLE_RATE,
    VOICE_ALLOWED_EXTENSIONS,
    VOICE_EXPORT_VERSION,
    VOICE_IMPORT_EXTENSIONS,
    VOICE_MAX_DURATION_SEC,
    VOICE_MAX_UPLOAD_BYTES,
    VOICE_MIN_DURATION_SEC,
    VOICE_NAME_MAX_LEN,
)
from ..core.paths import (
    MODEL_DIR,
    TMP_DIR,
    VOICES_CACHE_DIR,
    VOICES_DIR,
    VOICES_TMP_DIR,
)
from ..core.settings import SETTINGS
from .audio import (
    AudioProcessingError,
    compute_peaks_from_file,
    convert_voice_to_reference,
    probe_audio,
)

log = logging.getLogger("pockettts.voices")

VOICE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,48}$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
MAX_IMPORT_ENTRIES = 12
MAX_IMPORT_UNCOMPRESSED = 60 * 1024 * 1024


class VoiceError(RuntimeError):
    """User-presentable voice management error."""


class VoiceNotFound(VoiceError):
    pass


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def sanitize_name(raw: str | None, fallback: str = "Untitled voice") -> str:
    if not raw:
        return fallback
    cleaned = _CONTROL_RE.sub(" ", str(raw))
    cleaned = cleaned.replace("/", " ").replace("\\", " ").strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    cleaned = cleaned[:VOICE_NAME_MAX_LEN].strip()
    return cleaned or fallback


def _new_voice_id() -> str:
    return "v_" + secrets.token_hex(5)


def _reference_signature(path: Path) -> dict[str, Any]:
    info = sf.info(str(path))
    return {
        "sample_rate": int(info.samplerate),
        "channels": int(info.channels),
        "frames": int(info.frames),
        "duration_seconds": round(float(info.frames) / float(info.samplerate), 3) if info.samplerate else 0.0,
        "subtype": str(info.subtype),
        "format": str(info.format),
    }


class VoiceService:
    def __init__(self) -> None:
        self._lock = threading.RLock()

    # ------------------------------------------------------------------
    # Lookup helpers
    # ------------------------------------------------------------------
    def _dir(self, voice_id: str) -> Path:
        if not VOICE_ID_RE.match(voice_id or ""):
            raise VoiceNotFound("Voice profile not found")
        directory = VOICES_DIR / voice_id
        if not directory.is_dir():
            raise VoiceNotFound("Voice profile not found")
        return directory

    def _meta_path(self, voice_id: str) -> Path:
        return self._dir(voice_id) / "meta.json"

    def _read_meta(self, directory: Path) -> dict[str, Any] | None:
        meta_path = directory / "meta.json"
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(meta, dict):
            return None
        meta["id"] = directory.name
        return meta

    def _write_meta(self, voice_id: str, meta: dict[str, Any]) -> None:
        directory = self._dir(voice_id)
        tmp = directory / "meta.json.tmp"
        tmp.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
        tmp.replace(directory / "meta.json")

    def _validated_meta(self, meta: dict[str, Any]) -> dict[str, Any]:
        # Normalise fields for API responses and drop unexpected keys.
        reference = meta.get("reference") if isinstance(meta.get("reference"), dict) else {}
        original = meta.get("original") if isinstance(meta.get("original"), dict) else None
        peaks = meta.get("peaks") if isinstance(meta.get("peaks"), list) else []
        return {
            "id": str(meta.get("id")),
            "name": sanitize_name(meta.get("name"), "Untitled voice"),
            "created_at": meta.get("created_at"),
            "updated_at": meta.get("updated_at"),
            "bundled": bool(meta.get("bundled", False)),
            "reference": reference,
            "original": original,
            "peaks": [float(p) for p in peaks if isinstance(p, (int, float))][:512],
        }

    def get(self, voice_id: str) -> dict[str, Any]:
        directory = self._dir(voice_id)
        meta = self._read_meta(directory)
        if meta is None:
            raise VoiceNotFound("Voice profile not found")
        return self._validated_meta(meta)

    def reference_path(self, voice_id: str) -> Path:
        directory = self._dir(voice_id)
        meta = self._read_meta(directory)
        if meta is None:
            raise VoiceNotFound("Voice profile not found")
        filename = str((meta.get("reference") or {}).get("file") or f"{voice_id}.wav")
        path = (directory / filename).resolve()
        if directory.resolve() not in path.parents or not path.is_file():
            raise VoiceNotFound("Voice reference audio is missing")
        return path

    def audio_paths(self, voice_id: str) -> tuple[Path, Path | None]:
        """Return (reference wav, original recording) paths for a profile."""
        directory = self._dir(voice_id)
        meta = self._read_meta(directory)
        if meta is None:
            raise VoiceNotFound("Voice profile not found")
        ref_name = str((meta.get("reference") or {}).get("file") or f"{voice_id}.wav")
        ref = (directory / ref_name).resolve()
        if directory.resolve() not in ref.parents or not ref.is_file():
            raise VoiceNotFound("Voice reference audio is missing")
        original: Path | None = None
        orig_meta = meta.get("original")
        if isinstance(orig_meta, dict) and orig_meta.get("file"):
            candidate = (directory / str(orig_meta["file"])).resolve()
            if directory.resolve() in candidate.parents and candidate.is_file():
                original = candidate
        return ref, original

    # ------------------------------------------------------------------
    # Listing / selection
    # ------------------------------------------------------------------
    def list_voices(self) -> list[dict[str, Any]]:
        voices: list[dict[str, Any]] = []
        with self._lock:
            if not VOICES_DIR.exists():
                return voices
            for directory in VOICES_DIR.iterdir():
                if not directory.is_dir() or not VOICE_ID_RE.match(directory.name):
                    continue
                meta = self._read_meta(directory)
                if meta is None:
                    continue
                voices.append(self._validated_meta(meta))
        voices.sort(key=lambda v: (v["created_at"] or ""), reverse=True)
        return voices

    def count(self) -> int:
        return len(self.list_voices())

    def ensure_valid_selection(self) -> str | None:
        """Make sure the persisted selected voice exists; repair if needed."""
        voices = self.list_voices()
        ids = {v["id"] for v in voices}
        selected = SETTINGS.get().generation.voice_id
        if selected in ids:
            return selected
        if not voices:
            if selected is not None:
                SETTINGS.set_selected_voice(None)
            return None
        preferred = next((v["id"] for v in voices if v.get("bundled")), voices[0]["id"])
        if BUNDLED_VOICE_ID in ids:
            preferred = BUNDLED_VOICE_ID
        SETTINGS.set_selected_voice(preferred)
        return preferred

    def select(self, voice_id: str) -> dict[str, Any]:
        self.get(voice_id)  # raises if missing
        SETTINGS.set_selected_voice(voice_id)
        return self.get(voice_id)

    # ------------------------------------------------------------------
    # Creation / conversion
    # ------------------------------------------------------------------
    def _probe_and_validate_source(self, path: Path, original_filename: str) -> dict[str, Any]:
        ext = Path(original_filename).suffix.lower()
        if ext not in VOICE_ALLOWED_EXTENSIONS:
            raise VoiceError(
                "Unsupported audio type. Upload a WAV, MP3, M4A or FLAC recording."
            )
        try:
            info = probe_audio(path)
        except AudioProcessingError as exc:
            raise VoiceError("The uploaded file is not a readable audio recording") from exc
        duration = float(info["duration"])
        if duration <= 0:
            raise VoiceError("The uploaded recording is empty or has no readable duration")
        if duration < VOICE_MIN_DURATION_SEC:
            raise VoiceError("The recording is too short. Use at least 0.5 seconds of speech.")
        if duration > VOICE_MAX_DURATION_SEC:
            raise VoiceError(
                f"The recording is {duration:.1f}s long. Voice references must be 30 seconds or shorter; "
                "trim it to a clean 5–15 second sample."
            )
        info["extension"] = ext
        return info

    def create_from_upload(
        self,
        temp_path: Path,
        original_filename: str,
        display_name: str | None = None,
        *,
        bundled: bool = False,
        keep_original: bool = True,
    ) -> dict[str, Any]:
        """Validate an uploaded recording and create a voice profile.

        ``temp_path`` is consumed (moved or removed).
        """
        original_filename = Path(original_filename or "recording.wav").name
        with self._lock:
            info = self._probe_and_validate_source(temp_path, original_filename)
            ext = info["extension"]
            voice_id = _new_voice_id()
            while (VOICES_DIR / voice_id).exists():
                voice_id = _new_voice_id()
            directory = VOICES_DIR / voice_id
            directory.mkdir(parents=True, exist_ok=False)
            try:
                original_name = f"original{ext}"
                original_path = directory / original_name
                shutil.move(str(temp_path), str(original_path))
                reference_name = f"{voice_id}.wav"
                reference_path = directory / reference_name
                try:
                    convert_voice_to_reference(original_path, reference_path)
                except AudioProcessingError as exc:
                    raise VoiceError(
                        "Could not convert the recording into the engine format. Try a different file."
                    ) from exc
                sig = _reference_signature(reference_path)
                if sig["sample_rate"] != ENGINE_SAMPLE_RATE or sig["channels"] != 1 or sig["frames"] <= 0:
                    raise VoiceError("Audio conversion produced an unexpected format")
                peaks = compute_peaks_from_file(reference_path, 160)
                name = sanitize_name(display_name, fallback=self._name_from_filename(original_filename))
                now = _iso_now()
                original_meta: dict[str, Any] = {
                    "file": original_name,
                    "filename": original_filename,
                    "format": ext.lstrip("."),
                    "codec": info["codec"],
                    "sample_rate": info["sample_rate"],
                    "channels": info["channels"],
                    "duration_seconds": round(float(info["duration"]), 3),
                    "size_bytes": original_path.stat().st_size,
                }
                meta: dict[str, Any] = {
                    "id": voice_id,
                    "name": name,
                    "created_at": now,
                    "updated_at": now,
                    "bundled": bundled,
                    "reference": {
                        "file": reference_name,
                        "format": "wav",
                        "codec": "pcm_s16le",
                        "sample_rate": sig["sample_rate"],
                        "channels": sig["channels"],
                        "duration_seconds": sig["duration_seconds"],
                        "size_bytes": reference_path.stat().st_size,
                    },
                    "original": original_meta if keep_original else None,
                    "peaks": peaks,
                }
                if not keep_original:
                    # The reference WAV doubles as the original for bundled voices.
                    meta["original"] = dict(original_meta, file=reference_name)
                    if original_path.exists() and original_path != reference_path:
                        original_path.unlink(missing_ok=True)
                self._write_meta(voice_id, meta)
                log.info("Voice profile %s created (%s)", voice_id, name)
                return self._validated_meta(meta)
            except Exception:
                shutil.rmtree(directory, ignore_errors=True)
                raise
            finally:
                if temp_path.exists():
                    temp_path.unlink(missing_ok=True)

    @staticmethod
    def _name_from_filename(filename: str) -> str:
        stem = Path(filename).stem
        stem = re.sub(r"[_\-]+", " ", stem).strip()
        return sanitize_name(stem, "My voice")

    def ensure_bundled_voice(self) -> None:
        """Import the official Alba reference from the model pack if needed."""
        source = MODEL_DIR / "voices" / f"{BUNDLED_VOICE_ID}.wav"
        if not source.is_file():
            return
        with self._lock:
            # Profiles are created with generated ids (v_...), so check the
            # bundled flag rather than a fixed directory name.
            if any(voice.get("bundled") for voice in self.list_voices()):
                return
            try:
                VOICES_TMP_DIR.mkdir(parents=True, exist_ok=True)
                tmp = VOICES_TMP_DIR / f"bundled-{secrets.token_hex(4)}.wav"
                shutil.copyfile(source, tmp)
                self.create_from_upload(
                    tmp,
                    "alba.wav",
                    display_name="Alba",
                    bundled=True,
                    keep_original=False,
                )
                log.info("Bundled voice 'Alba' added to the voice library")
            except Exception as exc:
                log.warning("Could not import bundled voice: %s", exc)

    # ------------------------------------------------------------------
    # Rename / delete
    # ------------------------------------------------------------------
    def rename(self, voice_id: str, name: str) -> dict[str, Any]:
        clean = sanitize_name(name, fallback="")
        if not clean:
            raise VoiceError("Voice name cannot be empty")
        with self._lock:
            meta = self.get(voice_id)
            directory = self._dir(voice_id)
            raw = self._read_meta(directory) or {}
            raw.pop("id", None)
            raw.update({"name": clean, "updated_at": _iso_now()})
            self._write_meta(voice_id, raw)
            meta["name"] = clean
            meta["updated_at"] = raw["updated_at"]
            return meta

    def delete(self, voice_id: str) -> None:
        with self._lock:
            directory = self._dir(voice_id)
            meta = self._read_meta(directory) or {}
            if meta.get("bundled"):
                raise VoiceError("The bundled voice profile cannot be deleted.")
            shutil.rmtree(directory)
            self._remove_caches(voice_id)
            log.info("Voice profile %s deleted", voice_id)
        # Keep the persisted selection valid.
        self.ensure_valid_selection()

    def _remove_caches(self, voice_id: str) -> None:
        for ext in ("emb", "kv"):
            try:
                (VOICES_CACHE_DIR / f"{voice_id}.{ext}").unlink(missing_ok=True)
            except OSError:
                pass

    def clear_caches(self) -> dict[str, Any]:
        removed = 0
        freed = 0
        try:
            for path in VOICES_CACHE_DIR.glob("*"):
                if path.is_file():
                    try:
                        freed += path.stat().st_size
                        path.unlink()
                        removed += 1
                    except OSError:
                        pass
        except OSError:
            pass
        return {"removed_files": removed, "freed_bytes": freed}

    # ------------------------------------------------------------------
    # Export / import
    # ------------------------------------------------------------------
    def build_export_zip(self, voice_id: str) -> tuple[Path, str, str]:
        """Create an export archive in the project temp folder.

        Returns (zip path, download filename, media type).
        """
        meta = self.get(voice_id)
        ref, original = self.audio_paths(voice_id)
        TMP_DIR.mkdir(parents=True, exist_ok=True)
        tmp_zip = TMP_DIR / f"voice-export-{voice_id}-{secrets.token_hex(4)}.zip"
        export_meta = {
            "export_version": VOICE_EXPORT_VERSION,
            "name": meta["name"],
            "created_at": meta["created_at"],
            "reference": {
                k: v
                for k, v in (meta.get("reference") or {}).items()
                if k in ("format", "codec", "sample_rate", "channels", "duration_seconds", "size_bytes")
            },
            "original": (
                {
                    k: v
                    for k, v in (meta.get("original") or {}).items()
                    if k in ("filename", "format", "codec", "sample_rate", "channels", "duration_seconds", "size_bytes")
                }
                if meta.get("original")
                else None
            ),
        }
        with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("voice.json", json.dumps(export_meta, indent=2) + "\n")
            zf.write(ref, "reference.wav", compress_type=zipfile.ZIP_STORED)
            if original is not None and original.resolve() != ref.resolve():
                ext = original.suffix.lower()
                if ext in VOICE_ALLOWED_EXTENSIONS:
                    zf.write(original, f"original{ext}", compress_type=zipfile.ZIP_STORED)
        safe = re.sub(r"[^A-Za-z0-9._ -]+", "", meta["name"]).strip().replace(" ", "_") or "voice"
        return tmp_zip, f"{safe}-voice-profile.zip", "application/zip"

    def import_zip(self, temp_zip: Path) -> dict[str, Any]:
        """Import a voice profile exported by this application."""
        try:
            return self._import_zip_inner(temp_zip)
        finally:
            try:
                temp_zip.unlink(missing_ok=True)
            except OSError:
                pass

    def _import_zip_inner(self, temp_zip: Path) -> dict[str, Any]:
        try:
            zf = zipfile.ZipFile(temp_zip)
        except (zipfile.BadZipFile, OSError) as exc:
            raise VoiceError("The selected file is not a valid voice profile archive") from exc
        with zf:
            infos = zf.infolist()
            if len(infos) > MAX_IMPORT_ENTRIES:
                raise VoiceError("The voice profile archive contains too many entries")
            total = 0
            names: dict[str, zipfile.ZipInfo] = {}
            for info in infos:
                name = info.filename
                if name.startswith("/") or name.startswith("\\") or ":" in name or ".." in Path(name).parts:
                    raise VoiceError("The voice profile archive contains an unsafe path")
                if info.is_dir():
                    continue
                total += info.file_size
                if total > MAX_IMPORT_UNCOMPRESSED:
                    raise VoiceError("The voice profile archive is too large")
                names[name] = info
            if "reference.wav" not in names:
                raise VoiceError("The archive does not contain a reference.wav recording")
            voice_name: str | None = None
            if "voice.json" in names:
                try:
                    raw_meta = json.loads(zf.read(names["voice.json"]).decode("utf-8"))
                    if isinstance(raw_meta, dict):
                        voice_name = sanitize_name(raw_meta.get("name"), fallback="")
                except (ValueError, KeyError, UnicodeDecodeError):
                    voice_name = None
            VOICES_TMP_DIR.mkdir(parents=True, exist_ok=True)
            work = VOICES_TMP_DIR / f"import-{secrets.token_hex(5)}"
            work.mkdir()
            try:
                ref_tmp = work / "reference.wav"
                with zf.open(names["reference.wav"]) as src, ref_tmp.open("wb") as dst:
                    shutil.copyfileobj(src, dst, length=1024 * 1024)
                # Validate with ffprobe before touching the library.
                try:
                    info = probe_audio(ref_tmp)
                except AudioProcessingError as exc:
                    raise VoiceError("The archive's reference recording is not readable audio") from exc
                duration = float(info["duration"])
                if duration < VOICE_MIN_DURATION_SEC or duration > VOICE_MAX_DURATION_SEC:
                    raise VoiceError("The archive's reference recording must be between 0.5 and 30 seconds")

                # Convert the reference into the canonical engine format.
                canonical = work / "canonical.wav"
                try:
                    convert_voice_to_reference(ref_tmp, canonical)
                except AudioProcessingError as exc:
                    raise VoiceError("Could not convert the imported reference recording") from exc

                # Pick the preserved original when it is present and safe.
                original_ext = None
                original_member = None
                for ext in VOICE_ALLOWED_EXTENSIONS:
                    candidate = f"original{ext}"
                    if candidate in names and names[candidate].file_size <= VOICE_MAX_UPLOAD_BYTES:
                        original_member = names[candidate]
                        original_ext = ext
                        break
                with self._lock:
                    if original_member is not None and original_ext is not None:
                        orig_tmp = work / f"original{original_ext}"
                        with zf.open(original_member) as src, orig_tmp.open("wb") as dst:
                            shutil.copyfileobj(src, dst, length=1024 * 1024)
                        return self.create_from_upload(
                            orig_tmp, original_member.filename, display_name=voice_name or "Imported voice"
                        )
                    # No usable original: use the canonical WAV as the source.
                    return self.create_from_upload(
                        canonical, "reference.wav", display_name=voice_name or "Imported voice"
                    )
            finally:
                shutil.rmtree(work, ignore_errors=True)

    # ------------------------------------------------------------------
    # Maintenance
    # ------------------------------------------------------------------
    def cleanup_temp(self, older_than_seconds: float = 3600.0) -> None:
        now = time.time()
        try:
            for directory in (VOICES_TMP_DIR, TMP_DIR):
                if not directory.exists():
                    continue
                for entry in directory.iterdir():
                    try:
                        if now - entry.stat().st_mtime > older_than_seconds:
                            if entry.is_dir():
                                shutil.rmtree(entry, ignore_errors=True)
                            else:
                                entry.unlink(missing_ok=True)
                    except OSError:
                        pass
        except OSError:
            pass


VOICES = VoiceService()
