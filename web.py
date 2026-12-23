#!/usr/bin/env python3
"""Pocket TTS Manager — single-command web entry point.

Usage:
    python web.py                 # http://127.0.0.1:8000
    python web.py --port 8010
    POCKETTTS_PORT=8010 python web.py
    python web.py --host 0.0.0.0 --port 8000

If the project's ``.venv`` exists, this launcher automatically re-executes
itself with the virtual environment's Python so all dependencies stay inside
the project.
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def _venv_python() -> Path:
    if os.name == "nt":
        return ROOT / ".venv" / "Scripts" / "python.exe"
    return ROOT / ".venv" / "bin" / "python"


def _ensure_venv() -> None:
    """Re-exec under .venv when available and not already running inside it."""
    venv_py = _venv_python()
    if not venv_py.is_file():
        return
    if os.environ.get("POCKETTTS_NO_REEXEC", "").strip().lower() in ("1", "true", "yes"):
        return
    try:
        if Path(sys.executable).resolve() == venv_py.resolve():
            return
    except OSError:
        pass
    os.execv(str(venv_py), [str(venv_py), str(Path(__file__).resolve()), *sys.argv[1:]])


def _default_port() -> int:
    raw = os.environ.get("POCKETTTS_PORT") or os.environ.get("PORT") or "8000"
    try:
        value = int(raw)
    except ValueError:
        return 8000
    return value if 1 <= value <= 65535 else 8000


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python web.py",
        description="Start the Pocket TTS Manager backend, API and production frontend on one port.",
    )
    parser.add_argument(
        "--host",
        default=os.environ.get("POCKETTTS_HOST") or "127.0.0.1",
        help="Bind address (default: 127.0.0.1, env: POCKETTTS_HOST)",
    )
    parser.add_argument(
        "--port",
        "-p",
        type=int,
        default=_default_port(),
        help="Port to listen on (default: 8000, env: POCKETTTS_PORT or PORT)",
    )
    parser.add_argument(
        "--log-level",
        default=os.environ.get("POCKETTTS_LOG_LEVEL") or "info",
        choices=["critical", "error", "warning", "info", "debug", "trace"],
        help="Uvicorn log level (default: info)",
    )
    args = parser.parse_args(argv)
    if not (1 <= args.port <= 65535):
        parser.error("--port must be between 1 and 65535")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    try:
        import uvicorn  # noqa: F401
    except ImportError:
        print(
            "Pocket TTS Manager dependencies are not installed.\n"
            f"Expected the project virtual environment at: {_venv_python()}\n\n"
            "Install them with:\n"
            "  python3 -m venv .venv\n"
            "  .venv/bin/python -m pip install -r requirements.txt\n\n"
            "On Linux aarch64/musl (Alpine), install the system onnxruntime package as documented in README.md.",
            file=sys.stderr,
        )
        return 1

    try:
        import uvicorn
        from backend.app.main import create_app
    except ImportError as exc:
        print(f"Could not import the application dependencies: {exc}", file=sys.stderr)
        return 1

    app = create_app()
    url = f"http://{args.host}:{args.port}"
    print("Pocket TTS Manager")
    print(f"  App:      {url}")
    print(f"  API docs: {url}/docs")
    print(f"  Project:  {ROOT}")
    print("Press Ctrl+C to stop.")
    sys.stdout.flush()

    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level=args.log_level,
        access_log=False,
        ws_ping_interval=20,
        ws_ping_timeout=30,
        timeout_graceful_shutdown=8,
    )
    return 0


if __name__ == "__main__":
    _ensure_venv()
    raise SystemExit(main())
