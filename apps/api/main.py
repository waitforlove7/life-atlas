import logging
import time
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from core.config import settings
from core.database import engine
from core.logging import configure_logging, request_id_var
from core.storage import get_covers_dir
from routers import ai, albums, geo, places, stats
from services import llm as llm_service

configure_logging(settings.log_level)
logger = logging.getLogger("life_atlas.api")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Life Atlas API starting")
    yield
    await llm_service.close_http_client()
    await engine.dispose()
    logger.info("Life Atlas API stopped")


app = FastAPI(title=settings.app_title, lifespan=lifespan)


@app.middleware("http")
async def request_context_and_security_headers(request: Request, call_next):
    request_id = request.headers.get("X-Request-ID") or uuid4().hex
    token = request_id_var.set(request_id)
    started = time.perf_counter()
    try:
        try:
            response = await call_next(request)
        except Exception:
            logger.exception("Unhandled exception")
            return JSONResponse(
                status_code=500,
                content={"detail": "Internal server error", "request_id": request_id},
                headers={
                    "X-Request-ID": request_id,
                    "X-Content-Type-Options": "nosniff",
                },
            )
        duration_ms = round((time.perf_counter() - started) * 1000, 2)
        response.headers["X-Request-ID"] = request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        if request.url.path.startswith("/storage/covers/"):
            response.headers["Cache-Control"] = "public, max-age=86400"
        logger.info(
            "HTTP request completed",
            extra={
                "method": request.method,
                "path": request.url.path,
                "status_code": response.status_code,
                "duration_ms": duration_ms,
            },
        )
        return response
    finally:
        request_id_var.reset(token)


# Register CORSMiddleware after the HTTP middleware so it wraps outermost
# and attaches CORS headers even on unhandled 500 JSON responses.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Request-ID"],
    expose_headers=["X-Request-ID", "X-Total-Count"],
)


app.include_router(places.router)
app.include_router(stats.router)
app.include_router(albums.router)
app.include_router(geo.router)
app.include_router(ai.router)
app.mount("/storage/covers", StaticFiles(directory=get_covers_dir()), name="storage-covers")


@app.get("/")
def root():
    return {"message": "Life Atlas API running"}


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
async def ready():
    try:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        return {"status": "ready"}
    except Exception:
        logger.exception("Readiness check failed")
        return JSONResponse(status_code=503, content={"status": "unavailable"})
