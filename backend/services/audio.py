"""FFmpeg helpers, waveform peaks and audio file probing."""
from __future__ import annotations

import json
import logging
import math
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

from ..core.constants import ENGINE_SAMPLE_RATE
from ..core.platform_info import ffmpeg_path, ffprobe_path

log = logging.getLogger("pockettts.audio")


class AudioProcessingError(RuntimeError):
    """User-presentable audio processing failure."""


def _require_tool(name: str, path: str | None) -> str:
    if not path:
        raise AudioProcessingError(
            f"{name} is required for this operation but was not found. Install FFmpeg and restart the server."
        )
    return path


def run_ffmpeg(args: list[str], *, timeout: float = 300.0) -> None:
    ffmpeg = _require_tool("FFmpeg", ffmpeg_path())
    cmd = [ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", *args]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired as exc:
        raise AudioProcessingError("Audio processing timed out") from exc
    except OSError as exc:
        raise AudioProcessingError("Could not start FFmpeg") from exc
    if proc.returncode != 0:
        # Keep details in the server log only; callers get a sanitized message.
        log.warning("ffmpeg failed (%s): %s", proc.returncode, proc.stderr.decode("utf-8", "replace")[-1200:])
        raise AudioProcessingError("Audio processing failed")


def probe_audio(path: Path, *, timeout: float = 30.0) -> dict[str, Any]:
    """Return basic information about the first audio stream using ffprobe."""
    ffprobe = _require_tool("ffprobe", ffprobe_path())
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-select_streams",
        "a:0",
        str(path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=timeout, check=False)
    except (subprocess.TimeoutExpired, OSError) as exc:
        raise AudioProcessingError("Could not read the audio file") from exc
    if proc.returncode != 0:
        raise AudioProcessingError("The file is not a readable audio recording")
    try:
        data = json.loads(proc.stdout.decode("utf-8", "replace"))
    except ValueError as exc:
        raise AudioProcessingError("Could not read the audio file") from exc
    streams = data.get("streams") or []
    if not streams:
        raise AudioProcessingError("The file does not contain an audio stream")
    stream = streams[0]
    fmt = data.get("format") or {}
    try:
        duration = float(fmt.get("duration") or stream.get("duration") or 0.0)
    except (TypeError, ValueError):
        duration = 0.0
    try:
        sample_rate = int(stream.get("sample_rate") or 0)
    except (TypeError, ValueError):
        sample_rate = 0
    channels = int(stream.get("channels") or 0)
    return {
        "duration": max(0.0, duration),
        "sample_rate": sample_rate,
        "channels": channels,
        "codec": str(stream.get("codec_name") or ""),
        "format": str(fmt.get("format_name") or ""),
        "bit_rate": int(fmt.get("bit_rate") or 0) if str(fmt.get("bit_rate") or "").isdigit() else None,
    }


def convert_voice_to_reference(source: Path, destination: Path) -> None:
    """Convert any supported recording to 24 kHz mono 16-bit PCM WAV."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    tmp = destination.with_suffix(".wav.tmp")
    run_ffmpeg(
        [
            "-i",
            str(source),
            "-vn",
            "-map",
            "0:a:0",
            "-map_metadata",
            "-1",
            "-ac",
            "1",
            "-ar",
            str(ENGINE_SAMPLE_RATE),
            "-c:a",
            "pcm_s16le",
            "-f",
            "wav",
            str(tmp),
        ],
        timeout=180.0,
    )
    tmp.replace(destination)


def output_encoding_args(output_format: str, quality: str) -> list[str]:
    """FFmpeg codec arguments for the selected output format and quality."""
    if output_format == "wav":
        codec = {"standard": "pcm_s16le", "high": "pcm_s24le", "maximum": "pcm_f32le"}[quality]
        return ["-c:a", codec, "-f", "wav"]
    if output_format == "flac":
        if quality == "standard":
            return ["-c:a", "flac", "-sample_fmt", "s16", "-compression_level", "5", "-f", "flac"]
        return ["-c:a", "flac", "-sample_fmt", "s32", "-compression_level", "8", "-f", "flac"]
    if output_format == "mp3":
        bitrate = {"standard": "128k", "high": "192k", "maximum": "320k"}[quality]
        return ["-c:a", "libmp3lame", "-b:a", bitrate, "-f", "mp3"]
    if output_format == "ogg":
        q = {"standard": "4", "high": "6", "maximum": "9"}[quality]
        return ["-c:a", "libvorbis", "-q:a", q, "-f", "ogg"]
    raise AudioProcessingError("Unsupported output format")


def encode_output(
    raw_f32_path: Path,
    destination: Path,
    *,
    output_format: str,
    sample_rate: int,
    channels: int,
    quality: str,
    source_rate: int = ENGINE_SAMPLE_RATE,
    source_channels: int = 1,
) -> None:
    """Encode raw float32 little-endian PCM into the requested output file."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    tmp = destination.with_name(destination.stem + ".tmp" + destination.suffix)
    # WAV 16/24/32-bit float at native rate/channels is handled by libsndfile
    # directly (faster, no extra resampling pass).
    if output_format == "wav" and sample_rate == source_rate and channels == source_channels:
        try:
            raw = np.memmap(raw_f32_path, dtype="<f4", mode="r")
            subtype = {"standard": "PCM_16", "high": "PCM_24", "maximum": "FLOAT"}[quality]
            sf.write(str(tmp), np.asarray(raw), source_rate, subtype=subtype, format="WAV")
            del raw
            tmp.replace(destination)
            return
        except Exception as exc:  # fall back to FFmpeg
            log.warning("libsndfile WAV write failed (%s); using FFmpeg", exc)
            tmp.unlink(missing_ok=True)

    input_args = [
        "-f",
        "f32le",
        "-ar",
        str(source_rate),
        "-ac",
        str(source_channels),
        "-i",
        str(raw_f32_path),
        "-map_metadata",
        "-1",
        "-ar",
        str(sample_rate),
        "-ac",
        str(channels),
    ]
    run_ffmpeg([*input_args, *output_encoding_args(output_format, quality), str(tmp)], timeout=600.0)
    tmp.replace(destination)


def encode_output_from_wav(
    source_wav: Path,
    destination: Path,
    *,
    output_format: str,
    sample_rate: int,
    channels: int,
    quality: str,
) -> None:
    """Transcode an existing WAV file (used for partial/cancelled streams)."""
    if source_wav.resolve() == destination.resolve():
        return
    tmp = destination.with_name(destination.stem + ".tmp" + destination.suffix)
    args = [
        "-i",
        str(source_wav),
        "-map_metadata",
        "-1",
        "-ar",
        str(sample_rate),
        "-ac",
        str(channels),
        *output_encoding_args(output_format, quality),
        str(tmp),
    ]
    run_ffmpeg(args, timeout=600.0)
    tmp.replace(destination)


def write_wav_pcm16(path: Path, samples: np.ndarray, sample_rate: int = ENGINE_SAMPLE_RATE) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), np.asarray(samples, dtype=np.float32), sample_rate, subtype="PCM_16", format="WAV")


def count_wav_frames(path: Path) -> int:
    try:
        info = sf.info(str(path))
        return int(info.frames)
    except Exception:
        return 0


# ---------------------------------------------------------------------------
# Waveform peaks
# ---------------------------------------------------------------------------

class PeakAccumulator:
    """Streaming waveform envelope builder (bounded memory).

    Peaks are collected per ``block`` samples (10 ms by default) and reduced to
    a fixed number of points at the end.
    """

    def __init__(self, block: int = 240) -> None:
        self._block = block
        self._peaks: list[np.ndarray] = []
        self._leftover = np.zeros(0, dtype=np.float32)
        self._total = 0

    @property
    def total_samples(self) -> int:
        return self._total

    def add(self, chunk: np.ndarray) -> None:
        if chunk.size == 0:
            return
        data = np.asarray(chunk, dtype=np.float32).reshape(-1)
        self._total += int(data.size)
        if self._leftover.size:
            data = np.concatenate([self._leftover, data])
        block = self._block
        full = (data.size // block) * block
        if full:
            blocks = np.abs(data[:full]).reshape(-1, block).max(axis=1)
            self._peaks.append(blocks.astype(np.float32))
        self._leftover = data[full:].copy()

    def finalize(self, n_points: int = 400) -> list[float]:
        parts = list(self._peaks)
        if self._leftover.size:
            parts.append(np.array([float(np.abs(self._leftover).max())], dtype=np.float32))
        if not parts:
            return []
        peaks = np.concatenate(parts)
        if peaks.size > n_points:
            # Split into n_points contiguous groups and take the max of each.
            edges = np.linspace(0, peaks.size, n_points + 1, dtype=np.int64)
            reduced = np.empty(n_points, dtype=np.float32)
            for i in range(n_points):
                start, end = int(edges[i]), int(edges[i + 1])
                reduced[i] = float(peaks[start:end].max()) if end > start else 0.0
            peaks = reduced
        scale = max(1.0, float(peaks.max()))
        peaks = np.clip(peaks / scale, 0.0, 1.0)
        return [round(float(v), 3) for v in peaks]


def compute_peaks_from_file(path: Path, n_points: int = 400) -> list[float]:
    """Compute waveform peaks from an audio file without loading it all."""
    acc = PeakAccumulator()
    try:
        with sf.SoundFile(str(path)) as handle:
            while True:
                block = handle.read(65536, dtype="float32", always_2d=True)
                if block.size == 0:
                    break
                acc.add(block.mean(axis=1))
    except Exception as exc:
        log.warning("Could not compute peaks for %s: %s", path.name, exc)
        return []
    return acc.finalize(n_points)


def raw_to_wav_copy(raw_f32_path: Path, target_wav: Path, total_samples: int) -> None:
    """Write a PCM16 WAV from a raw float32 file (streamed in blocks)."""
    target_wav.parent.mkdir(parents=True, exist_ok=True)
    with sf.SoundFile(
        str(target_wav),
        mode="w",
        samplerate=ENGINE_SAMPLE_RATE,
        channels=1,
        subtype="PCM_16",
        format="WAV",
    ) as out:
        with raw_f32_path.open("rb") as handle:
            remaining = total_samples
            while remaining > 0:
                take = min(65536, remaining)
                block = np.frombuffer(handle.read(take * 4), dtype="<f4")
                if block.size == 0:
                    break
                out.write(block)
                remaining -= block.size


def clamp_duration(seconds: float) -> float:
    if not math.isfinite(seconds) or seconds < 0:
        return 0.0
    return round(seconds, 3)
