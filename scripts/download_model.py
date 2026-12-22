#!/usr/bin/env python3
"""Download, verify and install the Pocket TTS English FP32 model pack.

Run with the project virtual environment:

    .venv/bin/python scripts/download_model.py            # install if needed
    .venv/bin/python scripts/download_model.py --zip FILE # install from a local ZIP
    .venv/bin/python scripts/download_model.py --verify   # full SHA-256 verification
    .venv/bin/python scripts/download_model.py --status   # print JSON status
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.core.paths import ensure_dirs  # noqa: E402
from backend.services.model_manager import MODEL, ModelError, _DownloadCancelled  # noqa: E402


def _human_bytes(value: float) -> str:
    for unit in ("B", "KiB", "MiB", "GiB"):
        if value < 1024 or unit == "GiB":
            return f"{value:.1f} {unit}" if unit != "B" else f"{int(value)} B"
        value /= 1024
    return f"{value:.1f} GiB"


def _progress_printer() -> None:
    last_line = 0.0
    while True:
        status = MODEL.status()
        job = status["download"]
        phase = job["phase"]
        now = time.monotonic()
        if now - last_line >= 0.5:
            last_line = now
            if phase == "downloading":
                line = (
                    f"\r  Downloading {job['percent']:5.1f}%  "
                    f"{_human_bytes(job['downloaded_bytes'])} / {_human_bytes(job['total_bytes'])}  "
                    f"{_human_bytes(job['speed_bps'])}/s"
                )
                sys.stdout.write(line.ljust(78))
                sys.stdout.flush()
            elif phase in ("verifying", "extracting", "installing"):
                sys.stdout.write(
                    f"\r  {job['message'] or phase}...".ljust(78)
                )
                sys.stdout.flush()
            elif phase in ("idle", "error", "cancelled"):
                sys.stdout.write("\r" + " " * 78 + "\r")
                sys.stdout.flush()
                return
        time.sleep(0.1)


def main() -> int:
    parser = argparse.ArgumentParser(description="Install the Pocket TTS English FP32 model")
    parser.add_argument("--zip", type=Path, default=None, help="Install from a local ZIP archive")
    parser.add_argument("--verify", action="store_true", help="Run full SHA-256 verification")
    parser.add_argument("--status", action="store_true", help="Print model status as JSON")
    parser.add_argument("--quiet", action="store_true", help="Only print errors")
    args = parser.parse_args()

    ensure_dirs()

    if args.status:
        print(json.dumps(MODEL.status(), indent=2))
        return 0

    if args.verify:
        result = MODEL.verify_full()
        print(json.dumps(result, indent=2))
        return 0 if result["ok"] else 2

    status = MODEL.status()
    if status["installed"]:
        if not args.quiet:
            print(
                f"Model already installed ({_human_bytes(status['size_bytes'] or 0)}, "
                f"integrity: {status['integrity']})."
            )
        return 0

    if status["download"]["active"]:
        print("Another download is already running.", file=sys.stderr)
        return 3

    print("Installing Pocket TTS English FP32 model...")
    if args.zip is None:
        print("  Source: PocketTTS-Android-Engine v0.5.5 release asset")
        print("  Resumable download with SHA-256 and ZIP CRC verification")
    else:
        print(f"  Source: local archive {args.zip.name}")

    if not args.quiet:
        import threading

        printer = threading.Thread(target=_progress_printer, daemon=True)
        printer.start()

    try:
        result = MODEL.install_sync(args.zip)
    except _DownloadCancelled:
        print("\nDownload cancelled; partial file kept for resume.", file=sys.stderr)
        return 130
    except ModelError as exc:
        print(f"\nModel installation failed: {exc}", file=sys.stderr)
        return 1

    if args.quiet:
        return 0
    print(
        f"Model installed and verified: {_human_bytes(result['size_bytes'] or 0)} in "
        f"{result['last_install']['seconds']}s"
    )
    print(f"Location: {ROOT / 'models' / 'pockettts-english-fp32'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
