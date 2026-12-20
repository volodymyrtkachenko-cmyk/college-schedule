"""Структуровані логи й наскрізний ідентифікатор запиту (request_id / correlation_id).

Як це працює:
- `RequestContextMiddleware` (чистий ASGI, без BaseHTTPMiddleware — щоб не ламати SSE
  `/api/events`) бере `X-Request-ID` від роутера Heroku або генерує новий, кладе його в
  contextvar, повертає в заголовку відповіді й пише один рядок `http_request` на запит.
- Фонові цикли (синк Classroom, автоімпорт, push) обгортають кожну ітерацію в
  `job_context("назва")`: усі логи цієї ітерації мають один `request_id` виду
  `job-classroom_sync-1a2b3c4d`, тож цикл можна простежити від початку до кінця.
- `BackgroundTasks` FastAPI виконуються в тій самій задачі після відповіді й успадковують
  request_id запиту, який їх запустив.
- `JsonFormatter` пише один JSON-об'єкт на рядок (Heroku Logplex / будь-який збирач логів).

Формат вмикається змінною `LOG_FORMAT=json|text`. Типово JSON у продакшні (`DYNO` або
`ENVIRONMENT=production`), текст — локально й у тестах.
"""
from __future__ import annotations

import contextvars
import json
import logging
import os
import re
import sys
import time
import traceback
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

request_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("request_id", default=None)
job_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("job", default=None)

REQUEST_ID_HEADER = "x-request-id"
CORRELATION_HEADER = "x-correlation-id"
# Приймаємо лише короткі безпечні ідентифікатори (UUID від Heroku тощо), щоб клієнт
# не міг підсунути в логи перенос рядка чи довгий мусор.
_SAFE_ID = re.compile(r"^[A-Za-z0-9._:\-]{6,64}$")

# Поля LogRecord, які не треба дублювати в JSON як «extra».
_RESERVED = set(vars(logging.LogRecord("", 0, "", 0, "", (), None))) | {"message", "asctime", "request_id", "job"}
# Ключі extra, значення яких ніколи не пишемо в лог.
_SECRET_KEYS = re.compile(r"token|secret|password|authorization|cookie|pin|session", re.I)


def new_request_id() -> str:
    return uuid.uuid4().hex


def get_request_id() -> str | None:
    return request_id_var.get()


def sanitize_incoming_id(value: str | None) -> str | None:
    if value and _SAFE_ID.match(value):
        return value
    return None


@contextmanager
def job_context(name: str, correlation_id: str | None = None) -> Iterator[str]:
    """Позначає фонову задачу: усі логи всередині отримують job і спільний request_id."""
    cid = correlation_id or f"job-{name}-{uuid.uuid4().hex[:8]}"
    rid_token = request_id_var.set(cid)
    job_token = job_var.set(name)
    try:
        yield cid
    finally:
        job_var.reset(job_token)
        request_id_var.reset(rid_token)


class RequestContextFilter(logging.Filter):
    """Додає request_id і job до кожного запису (і для текстового формату теж)."""

    def filter(self, record: logging.LogRecord) -> bool:
        if not hasattr(record, "request_id"):
            record.request_id = request_id_var.get()
        if not hasattr(record, "job"):
            record.job = job_var.get()
        return True


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        rid = getattr(record, "request_id", None) or request_id_var.get()
        if rid:
            payload["request_id"] = rid
        job = getattr(record, "job", None) or job_var.get()
        if job:
            payload["job"] = job
        for key, value in record.__dict__.items():
            if key in _RESERVED or key.startswith("_"):
                continue
            if _SECRET_KEYS.search(key):
                payload[key] = "[redacted]"
                continue
            payload[key] = value if isinstance(value, (str, int, float, bool, type(None))) else repr(value)
        if record.exc_info and record.exc_info[0] is not None:
            payload["exc_type"] = record.exc_info[0].__name__
            payload["exc"] = "".join(traceback.format_exception(*record.exc_info))[-4000:]
        return json.dumps(payload, ensure_ascii=False, default=str)


_TEXT_FORMAT = "%(levelname)s: %(name)s: [%(request_id)s] %(message)s"
_HANDLER_MARK = "_college_schedule_handler"


def resolve_log_format() -> str:
    explicit = os.environ.get("LOG_FORMAT", "").strip().lower()
    if explicit in ("json", "text"):
        return explicit
    production = bool(os.environ.get("DYNO")) or os.environ.get("ENVIRONMENT", "").lower() == "production"
    return "json" if production else "text"


def configure_logging(fmt: str | None = None) -> str:
    """Налаштовує кореневий логер (ідемпотентно). Повертає застосований формат.

    Під pytest не чіпаємо обробники, щоб не ламати caplog: лише додаємо фільтр.
    """
    fmt = fmt or resolve_log_format()
    root = logging.getLogger()
    context_filter = RequestContextFilter()

    app_logger = logging.getLogger("app")
    if app_logger.level == logging.NOTSET or app_logger.level > logging.INFO:
        app_logger.setLevel(logging.INFO)

    if "pytest" in sys.modules and fmt != "json":
        for handler in root.handlers:
            if not any(isinstance(f, RequestContextFilter) for f in handler.filters):
                handler.addFilter(context_filter)
        return fmt

    handler = next((h for h in root.handlers if getattr(h, _HANDLER_MARK, False)), None)
    if handler is None:
        handler = logging.StreamHandler(sys.stdout)
        setattr(handler, _HANDLER_MARK, True)
        handler.addFilter(context_filter)
        root.addHandler(handler)
    handler.setFormatter(JsonFormatter() if fmt == "json" else logging.Formatter(_TEXT_FORMAT))
    if root.level == logging.NOTSET or root.level > logging.INFO:
        root.setLevel(logging.INFO)
    # Логи "app.*" раніше мали власний обробник; тепер вони йдуть через кореневий.
    for h in list(app_logger.handlers):
        app_logger.removeHandler(h)
    app_logger.propagate = True

    # Uvicorn: помилки сервера — у той самий формат; access-лог замінює наш рядок
    # http_request (у ньому є request_id і тривалість), тож у JSON-режимі вимикаємо дубль.
    for name in ("uvicorn", "uvicorn.error"):
        lg = logging.getLogger(name)
        lg.handlers = []
        lg.propagate = True
    access = logging.getLogger("uvicorn.access")
    if fmt == "json" and os.environ.get("LOG_UVICORN_ACCESS", "").lower() not in ("1", "true", "yes"):
        access.handlers = []
        access.propagate = False
        access.disabled = True
    return fmt


_http_logger = logging.getLogger("app.http")


class RequestContextMiddleware:
    """ASGI-middleware: request_id у contextvar, заголовок відповіді й рядок http_request."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        rid = (
            sanitize_incoming_id(headers.get(REQUEST_ID_HEADER))
            or sanitize_incoming_id(headers.get(CORRELATION_HEADER))
            or new_request_id()
        )
        # Без reset: контекст живе до кінця задачі запиту, тож його бачать обробник 500
        # (ServerErrorMiddleware стоїть ззовні) і BackgroundTasks після відповіді.
        request_id_var.set(rid)
        job_var.set(None)
        scope.setdefault("state", {})["request_id"] = rid

        started = time.perf_counter()
        status_holder: dict[str, Any] = {"status": 500, "finished": None}

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                status_holder["status"] = message["status"]
                raw = list(message.get("headers", []))
                if not any(k.lower() == b"x-request-id" for k, _ in raw):
                    raw.append((b"x-request-id", rid.encode("latin-1")))
                message = {**message, "headers": raw}
            elif message["type"] == "http.response.body" and not message.get("more_body", False):
                # Час відповіді клієнту, без BackgroundTasks, що виконуються вже після неї.
                status_holder["finished"] = time.perf_counter()
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            status = status_holder["status"]
            duration_ms = round(((status_holder["finished"] or time.perf_counter()) - started) * 1000, 1)
            level = logging.ERROR if status >= 500 else logging.WARNING if status >= 400 and status != 404 and status != 304 else logging.INFO
            path = scope.get("path", "")
            # Рядок запиту (?...) не пишемо: там бувають classroom_session та інші ідентифікатори.
            if not (path.startswith("/api/health") and status < 400) and path != "/api/ping":
                _http_logger.log(
                    level,
                    "%s %s %s %.1fms",
                    scope.get("method"),
                    path,
                    status,
                    duration_ms,
                    extra={
                        "request_id": rid,
                        "event": "http_request",
                        "method": scope.get("method"),
                        "path": path,
                        "status": status,
                        "duration_ms": duration_ms,
                    },
                )


def install(app) -> None:
    """Підключає middleware (зовнішній шар) і обробник помилок БД до FastAPI-застосунку."""
    app.add_middleware(RequestContextMiddleware)
    install_db_error_handler(app)


# --- Помилки БД, які означають «зайнято», а не «зламано» -------------------------------

_BUSY_SQLSTATES = {"55P03", "57014"}  # lock_not_available, query_canceled (statement/lock timeout)


def is_db_busy_error(exc: BaseException) -> bool:
    orig = getattr(exc, "orig", None) or exc
    code = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    return code in _BUSY_SQLSTATES


def error_body(detail: str) -> dict:
    body = {"detail": detail}
    rid = request_id_var.get()
    if rid:
        body["request_id"] = rid
    return body


def install_db_error_handler(app) -> None:
    from fastapi.responses import JSONResponse
    from sqlalchemy.exc import DBAPIError

    async def _db_error_handler(request, exc: DBAPIError):
        logger = logging.getLogger("app.db")
        if is_db_busy_error(exc):
            logger.warning("Database busy on %s %s: %s", request.method, request.url.path, type(getattr(exc, "orig", exc)).__name__,
                           extra={"event": "db_busy"})
            return JSONResponse(
                status_code=503,
                content=error_body("Інша зміна розкладу ще зберігається. Спробуйте ще раз за кілька секунд."),
                headers={"Retry-After": "5", "Cache-Control": "no-store"},
            )
        logger.error("Database error %s on %s %s", type(getattr(exc, "orig", exc)).__name__, request.method,
                     getattr(request.scope.get("route"), "path", "unknown"), extra={"event": "db_error"})
        return JSONResponse(status_code=500, content=error_body("Внутрішня помилка сервера"))

    app.add_exception_handler(DBAPIError, _db_error_handler)
