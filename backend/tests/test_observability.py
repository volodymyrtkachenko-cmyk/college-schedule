"""request_id / correlation_id, JSON-логи, обробник «БД зайнята» та /api/health/ready."""
import json
import logging
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import BackgroundTasks, FastAPI
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core import observability
from app.core.observability import (
    JsonFormatter,
    RequestContextFilter,
    RequestContextMiddleware,
    get_request_id,
    install_db_error_handler,
    is_db_busy_error,
    job_context,
    request_id_var,
    sanitize_incoming_id,
)
from app.database import Base, get_db
from app.main import app
from app.models import ScheduleDraft, Setting
from app.models.entities import ClassroomCredential
from app.services import health_checks


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _record(msg="hello", **extra):
    record = logging.LogRecord("app.test", logging.INFO, __file__, 1, msg, (), None)
    for key, value in extra.items():
        setattr(record, key, value)
    RequestContextFilter().filter(record)
    return record


# --- request_id middleware ----------------------------------------------------------

def _mini_app():
    mini = FastAPI()
    mini.add_middleware(RequestContextMiddleware)
    seen = {}

    @mini.get("/echo")
    async def echo(background: BackgroundTasks):
        seen["handler"] = get_request_id()

        def later():
            seen["background"] = get_request_id()

        background.add_task(later)
        return {"rid": get_request_id()}

    return mini, seen


def test_request_id_is_generated_and_returned():
    mini, seen = _mini_app()
    with TestClient(mini) as client:
        response = client.get("/echo")
    rid = response.headers["x-request-id"]
    assert len(rid) == 32
    assert response.json()["rid"] == rid
    # BackgroundTasks виконуються після відповіді, але в тому ж контексті запиту.
    assert seen["background"] == rid


def test_incoming_heroku_request_id_is_reused():
    mini, _ = _mini_app()
    with TestClient(mini) as client:
        response = client.get("/echo", headers={"X-Request-ID": "8f14e45f-ceea-467a-9575-b1e0a1b2c3d4"})
    assert response.headers["x-request-id"] == "8f14e45f-ceea-467a-9575-b1e0a1b2c3d4"
    assert response.json()["rid"] == "8f14e45f-ceea-467a-9575-b1e0a1b2c3d4"


@pytest.mark.parametrize("value", ["short", "x" * 65, "abc def ghi", "a\nbcdefg", "<script>alert</script>"])
def test_unsafe_incoming_ids_are_replaced(value):
    assert sanitize_incoming_id(value) is None


def test_each_request_gets_its_own_id():
    mini, _ = _mini_app()
    with TestClient(mini) as client:
        ids = {client.get("/echo").headers["x-request-id"] for _ in range(5)}
    assert len(ids) == 5


def test_http_request_log_line_has_no_query_string(caplog):
    mini, _ = _mini_app()
    with caplog.at_level(logging.INFO, logger="app.http"):
        with TestClient(mini) as client:
            client.get("/echo?classroom_session=secret-session-value")
    lines = [r for r in caplog.records if r.name == "app.http"]
    assert lines and lines[-1].path == "/echo" and lines[-1].status == 200
    assert "secret-session-value" not in caplog.text
    assert lines[-1].request_id


# --- JSON-формат ---------------------------------------------------------------------

def test_json_formatter_includes_request_id_job_and_extra():
    token = request_id_var.set("req-123456")
    try:
        with job_context("classroom_sync", correlation_id="job-classroom_sync-abcd1234"):
            line = JsonFormatter().format(_record("synced %d", group_id=5))
    finally:
        request_id_var.reset(token)
    payload = json.loads(line)
    assert payload["msg"] == "synced %d" or payload["msg"].startswith("synced")
    assert payload["request_id"] == "job-classroom_sync-abcd1234"
    assert payload["job"] == "classroom_sync"
    assert payload["group_id"] == 5
    assert payload["level"] == "INFO" and payload["ts"].endswith("+00:00")


def test_json_formatter_redacts_secret_like_extra_fields():
    payload = json.loads(JsonFormatter().format(_record(refresh_token="1//abc", teacher_pin="1234", group_id=1)))
    assert payload["refresh_token"] == "[redacted]"
    assert payload["teacher_pin"] == "[redacted]"
    assert payload["group_id"] == 1


def test_json_formatter_includes_exception_type():
    try:
        raise ValueError("boom")
    except ValueError:
        import sys
        record = logging.LogRecord("app", logging.ERROR, __file__, 1, "failed", (), sys.exc_info())
    payload = json.loads(JsonFormatter().format(record))
    assert payload["exc_type"] == "ValueError"
    assert "boom" in payload["exc"]


def test_job_context_restores_previous_request_id():
    token = request_id_var.set("outer-request-1")
    try:
        with job_context("auto_import") as cid:
            assert get_request_id() == cid and cid.startswith("job-auto_import-")
        assert get_request_id() == "outer-request-1"
    finally:
        request_id_var.reset(token)


def test_configure_logging_json_mode(monkeypatch):
    root = logging.getLogger()
    before = list(root.handlers)
    try:
        assert observability.configure_logging("json") == "json"
        ours = [h for h in root.handlers if getattr(h, "_college_schedule_handler", False)]
        assert len(ours) == 1 and isinstance(ours[0].formatter, JsonFormatter)
        # Повторний виклик не додає другий обробник.
        observability.configure_logging("json")
        assert len([h for h in root.handlers if getattr(h, "_college_schedule_handler", False)]) == 1
        assert logging.getLogger("uvicorn.access").disabled is True
    finally:
        for h in list(root.handlers):
            if h not in before:
                root.removeHandler(h)
        logging.getLogger("uvicorn.access").disabled = False


def test_resolve_log_format(monkeypatch):
    monkeypatch.delenv("LOG_FORMAT", raising=False)
    monkeypatch.delenv("DYNO", raising=False)
    monkeypatch.setenv("ENVIRONMENT", "development")
    assert observability.resolve_log_format() == "text"
    monkeypatch.setenv("DYNO", "web.1")
    assert observability.resolve_log_format() == "json"
    monkeypatch.setenv("LOG_FORMAT", "text")
    assert observability.resolve_log_format() == "text"


# --- «БД зайнята» → 503 ---------------------------------------------------------------

class _FakePgError(Exception):
    def __init__(self, sqlstate):
        super().__init__("lock timeout")
        self.sqlstate = sqlstate


def _app_raising(sqlstate):
    mini = FastAPI()
    mini.add_middleware(RequestContextMiddleware)
    install_db_error_handler(mini)

    @mini.post("/write")
    async def write():
        raise OperationalError("SELECT pg_advisory_xact_lock(1)", {}, _FakePgError(sqlstate))

    return mini


def test_lock_timeout_maps_to_503_with_retry_after():
    with TestClient(_app_raising("55P03")) as client:
        response = client.post("/write")
    assert response.status_code == 503
    assert response.headers["retry-after"] == "5"
    assert response.json()["request_id"] == response.headers["x-request-id"]


def test_other_db_errors_stay_500_without_details():
    with TestClient(_app_raising("23505")) as client:
        response = client.post("/write")
    assert response.status_code == 500
    assert response.json()["detail"] == "Внутрішня помилка сервера"
    assert "lock timeout" not in response.text


def test_is_db_busy_error_codes():
    assert is_db_busy_error(OperationalError("x", {}, _FakePgError("55P03")))
    assert is_db_busy_error(OperationalError("x", {}, _FakePgError("57014")))
    assert not is_db_busy_error(OperationalError("x", {}, _FakePgError("08006")))


def test_main_app_sets_request_id_header():
    with TestClient(app) as client:
        response = client.get("/api/health")
    assert response.status_code == 200
    assert response.headers.get("x-request-id")


# --- /api/health/ready ------------------------------------------------------------------

@pytest.fixture
async def ready_client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async def override_get_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    health_checks.reset_cache()
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client, sessions
    finally:
        app.dependency_overrides.pop(get_db, None)
        health_checks.reset_cache()
        await engine.dispose()


@pytest.mark.anyio
async def test_ready_ok_on_fresh_database(ready_client):
    client, _ = ready_client
    response = await client.get("/api/health/ready")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["checks"]["database"]["status"] == "ok"
    assert body["checks"]["classroom"]["status"] == "not_configured"
    assert body["checks"]["migrations"]["status"] == "unknown"
    assert "no-store" in response.headers["cache-control"]


@pytest.mark.anyio
async def test_ready_reports_last_classroom_sync_and_staleness(ready_client):
    client, sessions = ready_client
    from app.models import Group
    recent = datetime.now(timezone.utc) - timedelta(minutes=12)
    async with sessions() as db:
        db.add(Group(id=1, name="КІ-24"))
        db.add(ClassroomCredential(group_id=1, google_user_id="u1", refresh_token="x", is_active=True,
                                   last_synced_at=recent))
        db.add(Setting(key="classroom_auto_sync_heartbeat", value=json.dumps(
            {"last_finished_at": recent.isoformat(), "errors": [{"group_id": 1}]})))
        await db.commit()
    body = (await client.get("/api/health/ready")).json()
    classroom = body["checks"]["classroom"]
    assert classroom["status"] == "ok"
    assert 11 <= classroom["age_minutes"] <= 14
    assert classroom["last_cycle_errors"] == 1
    assert body["status"] == "ok"

    async with sessions() as db:
        cred = await db.get(ClassroomCredential, 1)
        cred.last_synced_at = datetime.now(timezone.utc) - timedelta(hours=9)
        await db.commit()
    health_checks.reset_cache()
    body = (await client.get("/api/health/ready")).json()
    assert body["checks"]["classroom"]["status"] == "stale"
    assert body["status"] == "degraded"


@pytest.mark.anyio
async def test_ready_detects_stuck_generation_and_import_error(ready_client):
    client, sessions = ready_client
    started = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    async with sessions() as db:
        db.add(ScheduleDraft(name="g", status="GENERATING", data={"generation": {"started_at": started}}))
        db.add(ScheduleDraft(name="fresh", status="GENERATING",
                             data={"generation": {"started_at": datetime.now(timezone.utc).isoformat()}}))
        db.add(Setting(key="import_last_check_status", value=json.dumps(
            {"status": "error", "checked_at": "2026-12-20T05:00:00", "error_message": "секрет не віддаємо"})))
        await db.commit()
    response = await client.get("/api/health/ready")
    body = response.json()
    assert response.status_code == 200
    assert body["checks"]["generation"] == {"status": "stuck", "running": 2, "stuck": 1}
    assert body["checks"]["import"]["status"] == "error"
    assert "секрет" not in response.text
    assert body["status"] == "degraded"


@pytest.mark.anyio
async def test_ready_returns_503_when_database_unreachable(ready_client, monkeypatch):
    client, _ = ready_client

    async def broken(db):
        raise TimeoutError()

    monkeypatch.setattr(health_checks, "_check_database", broken)
    response = await client.get("/api/health/ready")
    assert response.status_code == 503
    assert response.json()["checks"]["database"] == {"status": "fail", "error": "TimeoutError"}


@pytest.mark.anyio
@pytest.mark.parametrize("stored,expected_status,expected_code", [
    ("HEAD", "ok", 200),
    ("9999_from_the_future", "ahead", 200),
    ("0001_initial", "behind", 503),
])
async def test_ready_migration_states(ready_client, stored, expected_status, expected_code):
    client, sessions = ready_client
    heads = health_checks.expected_heads()
    assert heads, "alembic heads must be discoverable next to the code"
    async with sessions() as db:
        await db.execute(text("CREATE TABLE alembic_version (version_num VARCHAR(64) PRIMARY KEY)"))
        await db.execute(text("INSERT INTO alembic_version VALUES (:v)"), {"v": heads[0] if stored == "HEAD" else stored})
        await db.commit()
    response = await client.get("/api/health/ready")
    assert response.json()["checks"]["migrations"]["status"] == expected_status
    assert response.status_code == expected_code


@pytest.mark.anyio
async def test_ready_is_cached_briefly(ready_client, monkeypatch):
    client, _ = ready_client
    calls = {"n": 0}
    original = health_checks._check_database

    async def counting(db):
        calls["n"] += 1
        return await original(db)

    monkeypatch.setattr(health_checks, "_check_database", counting)
    await client.get("/api/health/ready")
    await client.get("/api/health/ready")
    assert calls["n"] == 1
