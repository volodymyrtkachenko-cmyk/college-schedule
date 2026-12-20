import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from sqlalchemy import select

from app.analytics import record_presence
from app.core.security import get_current_user, bearer_scheme
from app.database import get_db
from app.config import settings
from app.database import engine, async_session_factory
from app.routers import schedule_versions, lesson_notes, terms as terms_router
from app.routers import (
    admin_import, aliases, auth, curriculums, directory, drafts, educational_process, generator,
    health, push, schedule, schedule_periods, statistics, settings as settings_router, teacher_constraints, users,
    schedule_dated, schedule_template,
)
from app.routers.classroom import router as classroom_router
from app.routers.events import router as events_router
from app.routers.schedule_now import router as schedule_now_router

from app.services.classroom.worker import classroom_auto_sync_loop
from app.services.push import push_loop
from app.services.importer.worker import schedule_auto_import_loop

def _configure_app_logging() -> None:
    """Ensure app.* INFO logs emit under Uvicorn on the web dyno without breaking pytest caplog."""
    import logging

    app_logger = logging.getLogger("app")
    if app_logger.level == logging.NOTSET or app_logger.level > logging.INFO:
        app_logger.setLevel(logging.INFO)
    root_logger = logging.getLogger()
    if not app_logger.handlers and not root_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(levelname)s: %(name)s: %(message)s"))
        app_logger.addHandler(handler)


@asynccontextmanager
async def lifespan(_: FastAPI):
    import os
    import secrets
    import logging
    from sqlalchemy import text

    _configure_app_logging()

    from app.core.crypto import check_crypto_config
    check_crypto_config()

    logger = logging.getLogger("app")
    run_cron = os.environ.get("RUN_CRON", "true").strip().lower() not in ("false", "0", "no")
    push_task = asyncio.create_task(push_loop()) if run_cron else None
    classroom_sync_task = asyncio.create_task(classroom_auto_sync_loop()) if run_cron else None
    auto_import_task = asyncio.create_task(schedule_auto_import_loop()) if run_cron else None

    # Schema evolution is managed exclusively via Alembic migrations (`alembic upgrade head`).
    # Optional table bootstrap is supported only for ephemeral in-memory test databases when RUN_SCHEMA_BOOTSTRAP=true.
    run_bootstrap = settings.run_schema_bootstrap or os.environ.get("RUN_SCHEMA_BOOTSTRAP", "").strip().lower() in ("true", "1", "yes")
    async with engine.begin() as conn:
        if run_bootstrap:
            try:
                from app.database import Base
                await conn.run_sync(Base.metadata.create_all, checkfirst=True)
            except Exception:
                logger.warning("Schema bootstrap error during startup", exc_info=True)

        # Operational data updates (always run)
        try:
            if conn.dialect.name == "postgresql":
                # Archive stale pending import drafts older than 12 hours
                await conn.execute(text(
                    "UPDATE schedule_drafts SET status = 'archived' "
                    "WHERE draft_type = 'import' AND status = 'pending' AND created_at < NOW() - INTERVAL '12 hours'"
                ))
            await conn.execute(text(
                "UPDATE schedule_drafts SET status = 'TIMEOUT' "
                "WHERE status = 'GENERATING'"
            ))
            # Sync postgres sequences in a single round-trip to avoid duplicate key violations after migrations/restores
            if conn.dialect.name == "postgresql":
                await conn.execute(text("""
                    DO $$
                    DECLARE
                        tbl text;
                        seq_name text;
                        max_id bigint;
                    BEGIN
                        FOREACH tbl IN ARRAY ARRAY[
                            'schedule_publications',
                            'schedule_publication_snapshots',
                            'imported_schedule_changes',
                            'schedule_drafts',
                            'schedule_slots',
                            'schedule_override',
                            'schedule',
                            'curriculums',
                            'groups',
                            'teachers',
                            'subjects'
                        ] LOOP
                            seq_name := pg_get_serial_sequence(tbl, 'id');
                            IF seq_name IS NOT NULL THEN
                                EXECUTE format('SELECT COALESCE(MAX(id), 1) FROM %I', tbl) INTO max_id;
                                PERFORM setval(seq_name, max_id);
                            END IF;
                        END LOOP;
                    END $$;
                """))
        except Exception:
            logger.warning("Data housekeeping error during startup", exc_info=True)

    try:
        from app.database import async_session_factory
        from app.models import User, Schedule
        from app.core.security import hash_password
        from sqlalchemy import select, func
        async with async_session_factory() as db:
            admin_user = await db.scalar(select(User).where(User.username == "admin"))
            if not admin_user:
                admin_pw = settings.admin_password or os.environ.get("ADMIN_PASSWORD")
                if not admin_pw:
                    if settings.is_production:
                        logger.error(
                            "ADMIN_PASSWORD is not set in production. Skipping default admin creation for security."
                        )
                        admin_pw = None
                    else:
                        admin_pw = secrets.token_urlsafe(16)
                        logger.warning(
                            "No ADMIN_PASSWORD provided. Generated temporary admin password for 'admin': %s",
                            admin_pw,
                        )

                if admin_pw:
                    db.add(User(
                        username="admin",
                        name="Адміністратор",
                        password_hash=hash_password(admin_pw),
                        role="admin",
                        is_active=True,
                    ))
                    await db.commit()
                    logger.info("Default admin user created successfully.")

            schedule_count = await db.scalar(select(func.count()).select_from(Schedule))
            if not schedule_count:
                from scripts.apply_schedule_json import run, DEFAULT_FILE
                if DEFAULT_FILE.exists():
                    await run(DEFAULT_FILE, version_id=None, apply=True)
    except Exception as seed_exc:
        logger.warning("Initial auto-seed skipped: %s", seed_exc, exc_info=True)

    try:
        yield
    finally:
        if push_task:
            push_task.cancel()
        if classroom_sync_task:
            classroom_sync_task.cancel()
        if auto_import_task:
            auto_import_task.cancel()
        await engine.dispose()


_hide_docs = settings.is_production and not settings.enable_docs

app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    description="Backend API for the College Schedule project.",
    lifespan=lifespan,
    docs_url=None if _hide_docs else "/docs",
    redoc_url=None if _hide_docs else "/redoc",
    openapi_url=None if _hide_docs else "/openapi.json",
)

from app.core.rate_limit import limiter
from fastapi.responses import JSONResponse
import logging

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

@app.exception_handler(OverflowError)
async def overflow_handler(request: Request, exc: OverflowError):
    # e.g. an id far beyond BIGINT in a query string: a client error, not a server failure.
    return JSONResponse(status_code=422, content={"detail": "Некоректне значення параметра"})


try:
    from sqlalchemy.exc import DataError as _SQLDataError

    @app.exception_handler(_SQLDataError)
    async def db_data_error_handler(request: Request, exc: Exception):
        return JSONResponse(status_code=422, content={"detail": "Некоректне значення параметра"})
except ImportError:  # pragma: no cover
    pass


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logging.getLogger("app").error(
        "Unhandled %s on %s %s",
        type(exc).__name__, request.method, getattr(request.scope.get("route"), "path", "unknown"),
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "Внутрішня помилка сервера"},
    )

app.add_middleware(
    GZipMiddleware,
    minimum_size=500,
    compresslevel=5,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_origin_regex=r"https://(www\.)?rozklad-dfkr\.pp\.ua",
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    # Without this the browser hides ETag/Date from cross-origin JS: the client ETag cache
    # and the server clock offset silently did nothing on rozklad-dfkr.pp.ua.
    expose_headers=["ETag", "Date", "Last-Modified", "Retry-After"],
    max_age=86400,
)

_DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")
# The API returns JSON only: nothing may be framed, scripted or embedded from its responses.
_API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"


def apply_security_headers(request: Request, response) -> None:
    headers = response.headers
    headers["X-Content-Type-Options"] = "nosniff"
    headers["Referrer-Policy"] = "no-referrer"
    headers.setdefault("X-Frame-Options", "DENY")
    headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
    if not request.url.path.startswith(_DOCS_PATHS):
        headers.setdefault("Content-Security-Policy", _API_CSP)
    if settings.is_production:
        headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")

@app.middleware("http")
async def analytics_middleware(request: Request, call_next):
    from app.analytics import record_request_metrics
    import time
    start_time = time.time()
    try:
        response = await call_next(request)
        apply_security_headers(request, response)
        private = request.url.path.startswith(("/api/health/", "/api/drafts", "/api/auth", "/api/classroom",
                                               "/api/users", "/api/ping", "/api/push/", "/api/metrics", "/api/admin"))
        if private or response.status_code >= 400 or "authorization" in request.headers:
            response.headers["Cache-Control"] = "private, no-store"
        duration_ms = (time.time() - start_time) * 1000
        record_request_metrics(duration_ms, response.status_code >= 500)
        return response
    except Exception as e:
        duration_ms = (time.time() - start_time) * 1000
        record_request_metrics(duration_ms, True)
        raise e

from app.routers import schedule_dated

app.include_router(push.router, prefix="/api")
app.include_router(health.router, prefix="/api")
app.include_router(schedule_dated.router)
app.include_router(schedule_template.router, prefix="/api")
app.include_router(schedule.router, prefix="/api")
app.include_router(lesson_notes.router, prefix="/api")
app.include_router(schedule_now_router, prefix="/api/schedule")
app.include_router(directory.router, prefix="/api")
app.include_router(directory.admin_router, prefix="/api")
app.include_router(auth.router, prefix="/api")
app.include_router(users.router, prefix="/api")
app.include_router(settings_router.router, prefix="/api")
app.include_router(terms_router.router, prefix="/api")
app.include_router(curriculums.router, prefix="/api")
app.include_router(generator.router, prefix="/api")
app.include_router(drafts.router, prefix="/api")
app.include_router(educational_process.router, prefix="/api")
app.include_router(schedule_periods.router, prefix="/api")
app.include_router(schedule_versions.router, prefix="/api")
app.include_router(statistics.router, prefix="/api")
app.include_router(admin_import.router, prefix="/api")
app.include_router(aliases.router, prefix="/api")
app.include_router(teacher_constraints.router, prefix="/api")
app.include_router(events_router)
app.include_router(classroom_router)

@app.api_route("/api/ping", methods=["GET", "POST"])
async def ping(request: Request, leave: int = 0, credentials=Depends(bearer_scheme), db=Depends(get_db)):
    # Older installed clients still send a query parameter. Never use client-supplied staff details.
    sid = request.query_params.get("sid") or request.headers.get("X-Session-Id")
    if not sid and request.method == "POST":
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > 128:
                raise HTTPException(413, "Завеликий запит")
            body.extend(chunk)
        sid = body.decode("ascii", "ignore")
    if sid and len(sid) <= 128:
        user = await get_current_user(credentials, db) if credentials and not leave else None
        record_presence(sid, leave == 1, user)
    return {"status": "ok"}


