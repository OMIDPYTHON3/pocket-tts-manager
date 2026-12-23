"""FastAPI application entry point for Pocket TTS Manager."""
from __future__ import annotations

import logging
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from ..core.constants import APP_NAME, VERSION
from ..core.paths import FRONTEND_DIST, ROOT, ensure_dirs
from ..core.platform_info import platform_summary
from ..core.settings import SETTINGS
from ..inference.base import (
    EngineBusyError,
    InferenceError,
    ModelNotLoadedError,
)
from ..inference.manager import ENGINE
from ..services.audio import AudioProcessingError
from ..services.model_manager import MODEL, ModelError
from ..services.system import MONITOR
from ..services.tts import TTSError
from ..services.voices import VOICES, VoiceError, VoiceNotFound
from .routes import engine as engine_routes
from .routes import history as history_routes
from .routes import model as model_routes
from .routes import settings as settings_routes
from .routes import system as system_routes
from .routes import tts as tts_routes
from .routes import voices as voices_routes

log = logging.getLogger("pockettts.app")

STATIC_DIR = Path(__file__).resolve().parent / "static"
SWAGGER_UI_DIR = STATIC_DIR / "swagger-ui"

DESCRIPTION = """
Local, offline speech synthesis studio powered by the native C++ PocketTTS
runtime (PocketTTS.cpp + ONNX Runtime).

* **Inference** — load the English FP32 model, generate WAV/FLAC/MP3/Ogg files,
  and stream PCM chunks incrementally over WebSocket.
* **Voices** — upload reference recordings, manage profiles, preview, import and
  export voice packs.
* **Model & system management** — verified model download, live CPU/RAM/thermal
  telemetry and real benchmarks.

The production React UI is served from the same origin when `frontend/dist`
exists. Interactive API documentation is available at `/docs`.
"""

MISSING_FRONTEND_HTML = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Pocket TTS Manager — Frontend not built</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: radial-gradient(1000px 500px at 20% 0%, #1b1535 0%, #09090d 55%, #07070a 100%);
    color: #f4f4f5; font: 15px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    padding: 24px;
  }
  main {
    width: min(640px, 100%); padding: 34px; border-radius: 20px;
    border: 1px solid rgba(255,255,255,.09); background: rgba(15,16,23,.82);
    box-shadow: 0 30px 80px rgba(0,0,0,.5); backdrop-filter: blur(16px);
  }
  .mark {
    width: 46px; height: 46px; border-radius: 13px; display: grid; place-items: center;
    background: linear-gradient(135deg, #8b5cf6, #22d3ee); color: #09090d;
    font-weight: 800; font-size: 20px; margin-bottom: 18px;
  }
  h1 { font-size: 24px; letter-spacing: -0.02em; margin: 0 0 8px; }
  p { color: #a1a1aa; margin: 0 0 18px; }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  pre {
    background: #08080c; border: 1px solid rgba(255,255,255,.08); border-radius: 12px;
    padding: 16px 18px; color: #d4d4d8; overflow-x: auto; font-size: 13px; margin: 0 0 18px;
  }
  .hint { font-size: 13px; color: #8b8f9a; margin: 0; }
  a { color: #a78bfa; text-decoration: none; }
  a:hover { text-decoration: underline; }
</style>
</head>
<body>
<main>
  <div class="mark">P</div>
  <h1>Frontend build not found</h1>
  <p>The API is running, but the production React bundle is missing from
     <code>frontend/dist</code>. Build it once; the app works offline afterwards.</p>
  <pre>cd frontend
npm install
npm run build
# then restart: python web.py</pre>
  <p class="hint">The REST API and <a href="/docs">offline API documentation</a> are still available.
     Run <code>python web.py</code> from the project root after building.</p>
</main>
</body>
</html>
"""


def _auto_load_enabled() -> bool:
    if os.environ.get("POCKETTTS_AUTO_LOAD", "1").strip().lower() in ("0", "false", "no", "off"):
        return False
    return bool(SETTINGS.get().app.auto_load_model_on_start)


def _auto_load_worker() -> None:
    try:
        if ENGINE.status().get("loaded"):
            return
        if not MODEL.is_installed():
            return
        ENGINE.load()
    except EngineBusyError:
        pass
    except Exception as exc:  # pragma: no cover - defensive startup path
        log.warning("Automatic model load did not complete: %s", exc)


def _start_auto_load() -> None:
    if not _auto_load_enabled():
        return
    if not MODEL.is_installed():
        return
    threading.Thread(target=_auto_load_worker, name="auto-load-model", daemon=True).start()


def _on_model_installed() -> None:
    """Called by the model manager after a verified installation."""
    try:
        VOICES.ensure_bundled_voice()
        VOICES.ensure_valid_selection()
    except Exception:
        log.exception("Post-install voice setup failed")
    if _auto_load_enabled():
        try:
            ENGINE.load()
        except Exception as exc:
            log.warning("Model installed but automatic load failed: %s", exc)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    ensure_dirs()
    try:
        VOICES.ensure_bundled_voice()
        VOICES.ensure_valid_selection()
    except Exception:
        log.exception("Could not prepare the bundled voice profile")
    MODEL.on_installed = _on_model_installed
    MONITOR.start()
    _start_auto_load()
    log.info("%s v%s starting (root=%s)", APP_NAME, VERSION, ROOT)
    try:
        yield
    finally:
        MODEL.on_installed = None
        MONITOR.stop()


def create_app() -> FastAPI:
    """Build and configure the FastAPI application."""
    app = FastAPI(
        title=f"{APP_NAME} API",
        description=DESCRIPTION,
        version=VERSION,
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url="/openapi.json",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            "http://127.0.0.1:8000",
            "http://localhost:8000",
        ],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # ---- exception handlers ------------------------------------------------
    @app.exception_handler(TTSError)
    async def _tts_error(_request: Request, exc: TTSError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @app.exception_handler(VoiceNotFound)
    async def _voice_not_found(_request: Request, exc: VoiceNotFound) -> JSONResponse:
        return JSONResponse(status_code=404, content={"detail": str(exc)})

    @app.exception_handler(VoiceError)
    async def _voice_error(_request: Request, exc: VoiceError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @app.exception_handler(ModelError)
    async def _model_error(_request: Request, exc: ModelError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.exception_handler(AudioProcessingError)
    async def _audio_error(_request: Request, exc: AudioProcessingError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @app.exception_handler(EngineBusyError)
    async def _engine_busy(_request: Request, exc: EngineBusyError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.exception_handler(ModelNotLoadedError)
    async def _model_not_loaded(_request: Request, exc: ModelNotLoadedError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.exception_handler(InferenceError)
    async def _inference_error(_request: Request, exc: InferenceError) -> JSONResponse:
        return JSONResponse(status_code=500, content={"detail": str(exc)})

    @app.exception_handler(ValidationError)
    async def _validation_error(_request: Request, exc: ValidationError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    # ---- API routes --------------------------------------------------------
    app.include_router(system_routes.router)
    app.include_router(settings_routes.router)
    app.include_router(engine_routes.router)
    app.include_router(model_routes.router)
    app.include_router(voices_routes.router)
    app.include_router(history_routes.router)
    app.include_router(tts_routes.router)

    @app.get("/api/health", tags=["system"])
    def api_health() -> dict[str, Any]:
        """Combined liveness/status probe used by clients and tests."""
        engine = ENGINE.status()
        return {
            "ok": True,
            "app": APP_NAME,
            "version": VERSION,
            "platform": platform_summary(),
            "engine_state": engine.get("state"),
            "model_installed": MODEL.is_installed(),
            "frontend_built": (FRONTEND_DIST / "index.html").is_file(),
        }

    # ---- Offline API documentation (bundled Swagger UI assets) -------------
    if SWAGGER_UI_DIR.is_dir():
        app.mount(
            "/static/swagger-ui",
            StaticFiles(directory=str(SWAGGER_UI_DIR)),
            name="swagger-ui",
        )

    @app.get("/docs", include_in_schema=False)
    async def api_docs() -> HTMLResponse:
        if not (SWAGGER_UI_DIR / "swagger-ui-bundle.js").is_file():
            return HTMLResponse(
                status_code=503,
                content=(
                    "<!doctype html><html><body style='font-family:system-ui;background:#09090d;color:#eee;padding:32px'>"
                    "<h1>API docs assets missing</h1><p>The OpenAPI schema is available at "
                    "<a style='color:#a78bfa' href='/openapi.json'>/openapi.json</a>. "
                    "Bundled Swagger UI files were not found in <code>backend/app/static/swagger-ui</code>.</p>"
                    "</body></html>"
                ),
            )
        return get_swagger_ui_html(
            openapi_url=app.openapi_url or "/openapi.json",
            title=f"{APP_NAME} — API Docs",
            swagger_js_url="/static/swagger-ui/swagger-ui-bundle.js",
            swagger_css_url="/static/swagger-ui/swagger-ui.css",
            swagger_favicon_url="/static/swagger-ui/favicon-32x32.png",
            swagger_ui_parameters={
                "deepLinking": True,
                "displayRequestDuration": True,
                "docExpansion": "list",
                "defaultModelsExpandDepth": 1,
                "tryItOutEnabled": True,
            },
        )

    # ---- Production React bundle (optional at import time) -----------------
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_frontend(full_path: str) -> Any:
        if full_path == "api" or full_path.startswith("api/"):
            return JSONResponse(status_code=404, content={"detail": "Not found"})
        if full_path in ("openapi.json", "docs", "redoc"):
            raise HTTPException(status_code=404, detail="Not found")
        index = FRONTEND_DIST / "index.html"
        if not index.is_file():
            return HTMLResponse(status_code=503, content=MISSING_FRONTEND_HTML)
        if full_path:
            dist_root = FRONTEND_DIST.resolve()
            candidate = (FRONTEND_DIST / full_path).resolve()
            if candidate.is_file() and (candidate == dist_root or dist_root in candidate.parents):
                return FileResponse(candidate)
        return FileResponse(
            index,
            media_type="text/html",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )

    return app


app = create_app()
