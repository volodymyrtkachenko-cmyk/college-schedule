"""Security regression suite from the December 2026 audit.

Covers: unauthenticated / forged-token access to every protected route, token edge cases,
refresh-token reuse detection, CSRF on cookie endpoints, CORS, security headers,
Classroom PII redaction, secrets in URLs and input-bounds (DoS) validation.
"""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import jwt
import pytest
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.core.security import create_access_token, create_refresh_token, hash_password
from app.database import Base, get_db
from app.main import app
from app.models import ClassroomCredential, Group, User

ADMIN_PASSWORD = "audit-admin-password"


@pytest.fixture
async def audit_client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with sessions() as db:
        db.add_all([
            User(username="audit_admin", name="Admin", password_hash=hash_password(ADMIN_PASSWORD),
                 role="admin", is_active=True, session_version=1),
            User(username="audit_viewer", name="Viewer", password_hash=hash_password("viewer-password"),
                 role="viewer", is_active=True, session_version=1),
        ])
        await db.commit()

    async def override_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test"
    ) as client:
        yield client, sessions
    app.dependency_overrides.clear()
    await engine.dispose()


async def _user(sessions, username: str) -> User:
    from sqlalchemy import select
    async with sessions() as db:
        return await db.scalar(select(User).where(User.username == username))


def _forge(claims: dict, key: str | None = None, algorithm: str = "HS256") -> str:
    now = datetime.now(timezone.utc)
    payload = {"iat": now, "exp": now + timedelta(minutes=5), "jti": str(uuid4()), **claims}
    return jwt.encode(payload, key or settings.jwt_secret_key, algorithm=algorithm)


def _protected_routes() -> list[tuple[str, str]]:
    """Every route whose dependency tree requires a signed-in user."""
    def names(dependant, acc):
        for sub in dependant.dependencies:
            acc.add(getattr(sub.call, "__qualname__", ""))
            names(sub, acc)
        return acc

    try:  # FastAPI >= 0.16x mounts included routers lazily
        from fastapi.routing import iter_route_contexts
        flat = [(ctx.path, ctx.route) for ctx in iter_route_contexts(app.routes)]
    except ImportError:  # pragma: no cover - older FastAPI flattens on include
        flat = [(route.path, route) for route in app.routes]

    routes = set()
    for path, route in flat:
        if not isinstance(route, APIRoute):
            continue
        deps = names(route.dependant, set())
        if not any("get_current_user" in d or "require_roles" in d or "require_editor" in d for d in deps):
            continue
        for method in route.methods - {"HEAD", "OPTIONS"}:
            routes.add((method, path))
    return sorted(routes)


PROTECTED = _protected_routes()


def _concrete(path: str) -> str:
    # Any well-typed value: the request must be rejected before the handler looks it up.
    return (path.replace("{operation}", "op").replace("{date_str}", "2026-12-21")
            .replace("{note_date}", "2026-12-21").replace("{lesson_number}", "1")
            .replace("{source_version_id}", "1").replace("{version_id}", "1")
            .replace("{publication_id}", "1").replace("{period_id}", "1")
            .replace("{group_id}", "1").replace("{student_id}", "1").replace("{cred_id}", "1")
            .replace("{entity_id}", "1").replace("{lesson_id}", "1").replace("{slot_id}", "1")
            .replace("{event_id}", "1").replace("{alias_id}", "1").replace("{user_id}", "1")
            .replace("{id}", "1"))


def test_route_inventory_is_not_empty():
    # Guards the parametrised test below from silently checking nothing.
    assert len(PROTECTED) > 80


@pytest.mark.anyio
@pytest.mark.parametrize("method,path", PROTECTED)
async def test_every_protected_route_rejects_anonymous_and_forged_tokens(audit_client, method, path):
    client, sessions = audit_client
    admin = await _user(sessions, "audit_admin")
    url = _concrete(path)
    forged = [
        None,                                                    # no credentials
        "not-a-jwt",                                             # garbage
        _forge({"sub": str(admin.id), "role": "admin", "type": "access", "session_version": 1},
               key="attacker-chosen-secret-0123456789abcdef"),   # wrong signing key
        _forge({"sub": str(admin.id), "role": "admin", "type": "refresh", "session_version": 1}),  # wrong type
        _forge({"sub": str(admin.id), "role": "admin", "type": "access", "session_version": 1,
                "exp": datetime.now(timezone.utc) - timedelta(seconds=5)}),                      # expired
        _forge({"sub": str(admin.id), "role": "admin", "type": "access"}),                     # no session_version
        _forge({"sub": str(admin.id), "role": "admin", "type": "classroom_session", "uid": "x"}),  # other token family
        jwt.encode({"sub": str(admin.id), "role": "admin", "type": "access", "session_version": 1},
                   key="", algorithm="none"),                                # alg=none
    ]
    for token in forged:
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        response = await client.request(method, url, headers=headers, json={})
        assert response.status_code in (401, 403), (method, url, token and token[:12], response.status_code)


@pytest.mark.anyio
async def test_viewer_role_cannot_call_admin_routes(audit_client):
    client, sessions = audit_client
    viewer = await _user(sessions, "audit_viewer")
    headers = {"Authorization": f"Bearer {create_access_token(viewer)}"}
    for method, path in [("GET", "/api/admin/users"), ("POST", "/api/admin/users"),
                         ("PUT", "/api/settings/teacher-pin"), ("POST", "/api/generator"),
                         ("GET", "/api/health/system"), ("POST", "/api/admin/import")]:
        response = await client.request(method, path, headers=headers, json={})
        assert response.status_code == 403, (method, path, response.status_code)


@pytest.mark.anyio
async def test_revoke_all_invalidates_existing_access_tokens(audit_client):
    client, sessions = audit_client
    admin = await _user(sessions, "audit_admin")
    old = {"Authorization": f"Bearer {create_access_token(admin)}"}
    assert (await client.get("/api/auth/me", headers=old)).status_code == 200
    assert (await client.post("/api/auth/revoke-all", headers=old)).status_code == 200
    assert (await client.get("/api/auth/me", headers=old)).status_code == 401


@pytest.mark.anyio
async def test_refresh_token_reuse_revokes_every_session(audit_client, monkeypatch):
    client, sessions = audit_client
    login = await client.post("/api/auth/login", json={"username": "audit_admin", "password": ADMIN_PASSWORD})
    first_refresh = login.json()["refresh_token"]
    access = login.json()["access_token"]
    client.cookies.clear()

    rotated = await client.post("/api/auth/refresh", json={"refresh_token": first_refresh})
    assert rotated.status_code == 200
    client.cookies.clear()

    # Inside the 60 s grace window a retry of the old token is tolerated (parallel tabs, retries).
    assert (await client.post("/api/auth/refresh", json={"refresh_token": first_refresh})).status_code == 200
    client.cookies.clear()

    # Simulate the old token being replayed long after rotation.
    from app.routers import auth as auth_router
    real_now = datetime.now(timezone.utc)

    class _Later(datetime):
        @classmethod
        def now(cls, tz=None):
            return real_now + timedelta(minutes=5)

    monkeypatch.setattr(auth_router, "datetime", _Later)
    replay = await client.post("/api/auth/refresh", json={"refresh_token": first_refresh})
    assert replay.status_code == 401
    monkeypatch.undo()

    # The attacker's replay logged out everybody, including the token pair issued after rotation.
    assert (await client.get("/api/auth/me", headers={"Authorization": f"Bearer {access}"})).status_code == 401
    newest = rotated.json()["refresh_token"]
    client.cookies.clear()
    assert (await client.post("/api/auth/refresh", json={"refresh_token": newest})).status_code == 401


@pytest.mark.anyio
async def test_cookie_endpoints_refuse_cross_site_requests_in_production(audit_client, monkeypatch):
    client, sessions = audit_client
    monkeypatch.setattr(settings, "environment", "production")
    admin = await _user(sessions, "audit_admin")
    client.cookies.set(settings.auth_cookie_name, create_refresh_token(admin))
    evil = await client.post("/api/auth/refresh", headers={"Origin": "https://evil.example"})
    assert evil.status_code == 403
    no_origin = await client.post("/api/auth/refresh", headers={"Sec-Fetch-Site": "cross-site"})
    assert no_origin.status_code == 403
    same = await client.post("/api/auth/refresh", headers={"Origin": "https://rozklad-dfkr.pp.ua"})
    assert same.status_code == 200


@pytest.mark.anyio
async def test_login_bounds_and_unknown_user_costs_a_hash(audit_client, monkeypatch):
    client, _ = audit_client
    from app.routers import auth as auth_router
    calls = []

    async def spy(password):
        calls.append(password)

    monkeypatch.setattr(auth_router, "burn_password_check", spy)
    missing = await client.post("/api/auth/login", json={"username": "nobody", "password": "whatever"})
    assert missing.status_code == 401 and calls == ["whatever"]
    huge = await client.post("/api/auth/login", json={"username": "audit_admin", "password": "x" * 5000})
    assert huge.status_code == 422


@pytest.mark.anyio
async def test_login_is_rate_limited(audit_client):
    client, _ = audit_client
    codes = [(await client.post("/api/auth/login", json={"username": "audit_admin", "password": "wrong"})).status_code
             for _ in range(7)]
    assert codes[:5] == [401] * 5
    assert 429 in codes[5:]


@pytest.mark.anyio
async def test_security_headers_on_api_responses(audit_client, monkeypatch):
    client, _ = audit_client
    response = await client.get("/api/health")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert "default-src 'none'" in response.headers["content-security-policy"]
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    assert "strict-transport-security" not in response.headers  # dev over plain http
    monkeypatch.setattr(settings, "environment", "production")
    prod = await client.get("/api/health")
    assert prod.headers["strict-transport-security"].startswith("max-age=31536000")


@pytest.mark.anyio
async def test_cors_allows_only_known_origins_and_exposes_etag(audit_client):
    client, _ = audit_client
    good = await client.options("/api/schedule/week", headers={
        "Origin": "https://rozklad-dfkr.pp.ua", "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "x-classroom-session"})
    assert good.headers.get("access-control-allow-origin") == "https://rozklad-dfkr.pp.ua"
    for origin in ("https://evil.example", "https://rozklad-dfkr.pp.ua.evil.example",
                   "https://evilrozklad-dfkr.pp.ua", "null"):
        bad = await client.options("/api/schedule/week", headers={
            "Origin": origin, "Access-Control-Request-Method": "GET"})
        assert bad.headers.get("access-control-allow-origin") is None, origin
    simple = await client.get("/api/health", headers={"Origin": "https://rozklad-dfkr.pp.ua"})
    exposed = simple.headers.get("access-control-expose-headers", "").lower()
    assert "etag" in exposed and "date" in exposed


@pytest.mark.anyio
async def test_classroom_status_hides_student_identities_from_guests(audit_client):
    client, sessions = audit_client
    async with sessions() as db:
        group = Group(name="КІ-24-1/9-85", is_active=True)
        db.add(group)
        await db.flush()
        db.add(ClassroomCredential(group_id=group.id, google_user_id="g-123", email="student@kre.dp.ua",
                                   student_name="Студентка Тестова", is_active=True,
                                   last_synced_at=datetime.now(timezone.utc)))
        await db.commit()
        gid = group.id
    guest = (await client.get(f"/api/classroom/groups/{gid}/status")).json()
    assert guest["total_accounts_count"] == 1
    assert guest["accounts"] == [] and guest["worker_heartbeat"] is None
    assert "student@kre.dp.ua" not in str(guest)

    admin = await _user(sessions, "audit_admin")
    staff = (await client.get(f"/api/classroom/groups/{gid}/status",
                              headers={"Authorization": f"Bearer {create_access_token(admin)}"})).json()
    assert staff["accounts"][0]["email"] == "student@kre.dp.ua"


@pytest.mark.anyio
async def test_secrets_are_never_accepted_in_the_url(audit_client, monkeypatch):
    client, _ = audit_client
    monkeypatch.setattr(settings, "wipe_secret", "correct-wipe-secret")
    in_query = await client.post("/api/classroom/clear-all-data?wipe_secret=correct-wipe-secret")
    assert in_query.status_code == 400
    wrong = await client.post("/api/classroom/clear-all-data", headers={"X-Wipe-Secret": "nope"})
    assert wrong.status_code == 403

    from app.core.security import create_classroom_session_token
    token = create_classroom_session_token(google_user_id="g-1", group_id=1)
    # A valid session in the query string must not unlock protected meeting links.
    status = (await client.get(f"/api/classroom/groups/1/status?classroom_session={token}")).json()
    assert status["requires_auth"] is True


@pytest.mark.anyio
@pytest.mark.parametrize("path", [
    "/api/schedule?group_id=1%20OR%201=1",
    "/api/schedule?group_id=1;DROP%20TABLE%20users",
    "/api/schedule/week?target_date=2026-12-21'--",
    "/api/schedule/week?group_id=99999999999999999999999",
    "/api/schedule?day_of_week=8",
    "/api/terms/calculate?course=1&total_hours=" + "9" * 400,
    "/api/terms/calculate?course=1&pairs_per_2_weeks=100000",
    "/api/terms/calculate?course=99",
])
async def test_injection_and_oversized_parameters_are_rejected(audit_client, path):
    client, _ = audit_client
    response = await client.get(path)
    assert response.status_code == 422, (path, response.status_code)


@pytest.mark.anyio
async def test_dated_batch_size_is_bounded(audit_client):
    client, sessions = audit_client
    admin = await _user(sessions, "audit_admin")
    item = {"source_group_id": 1, "source_date": "2026-12-21", "source_lesson_number": 1,
            "target_group_id": 1, "target_date": "2026-12-22", "target_lesson_number": 1}
    response = await client.post(
        "/api/schedule/dated/batch",
        headers={"Authorization": f"Bearer {create_access_token(admin)}"},
        json={"action": "copy", "items": [item] * 201},
    )
    assert response.status_code == 422


@pytest.mark.anyio
async def test_xss_payload_in_public_json_is_returned_as_data_not_markup(audit_client):
    """The API only ever answers JSON with nosniff + CSP, so stored markup cannot execute from it."""
    client, sessions = audit_client
    async with sessions() as db:
        db.add(Group(name='<img src=x onerror=alert(1)>', is_active=True))
        await db.commit()
    response = await client.get("/api/groups")
    assert response.headers["content-type"].startswith("application/json")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert any(row["name"] == '<img src=x onerror=alert(1)>' for row in response.json())


def test_admin_access_token_is_short_lived_by_default():
    from app.config import Settings
    fresh = Settings(_env_file=None, access_token_expire_minutes=Settings.model_fields["access_token_expire_minutes"].default)
    assert fresh.access_token_expire_minutes <= 60
    assert fresh.refresh_token_expire_days >= 30  # the session itself still lasts, via rotation


@pytest.mark.anyio
async def test_guest_classroom_status_is_cached_and_invalidated(audit_client):
    client, sessions = audit_client
    from app.services import cache_rev
    async with sessions() as db:
        group = Group(name="cache-group", is_active=True)
        db.add(group)
        await db.commit()
        gid = group.id
    first = (await client.get(f"/api/classroom/groups/{gid}/status")).json()
    assert first["total_accounts_count"] == 0
    async with sessions() as db:
        db.add(ClassroomCredential(group_id=gid, google_user_id="g-new", email="new@kre.dp.ua",
                                   is_active=True, last_synced_at=datetime.now(timezone.utc)))
        await db.commit()
    # Within the TTL guests may see the cached copy...
    assert (await client.get(f"/api/classroom/groups/{gid}/status")).json()["total_accounts_count"] == 0
    # ...but any change to the group (cache_rev bump after a sync/edit) is visible at once.
    cache_rev.bump([gid])
    assert (await client.get(f"/api/classroom/groups/{gid}/status")).json()["total_accounts_count"] == 1


@pytest.mark.anyio
@pytest.mark.parametrize("path", ["/api/schedule/today?group_id=1", "/api/schedule/week?group_id=1"])
async def test_public_schedule_does_not_wait_for_classroom_sync(audit_client, monkeypatch, path):
    """Regression for the pool deadlock found by the k6 spike test.

    With FastAPI >= 0.118 a BackgroundTasks job keeps the request's DB session open until it
    finishes, so a sync that needs its own connection could starve the pool. The sync must be
    detached: the response arrives even while the job is still running.
    """
    import asyncio
    from app.services.classroom import worker

    started, release = asyncio.Event(), asyncio.Event()

    async def slow_sync(*args, **kwargs):
        started.set()
        await release.wait()

    monkeypatch.setattr(worker, "should_trigger_background_sync", lambda *_: True)
    monkeypatch.setattr(worker, "run_background_sync_task", slow_sync)
    client, _ = audit_client
    try:
        response = await asyncio.wait_for(client.get(path), timeout=10)
        assert response.status_code in (200, 304)
        await asyncio.wait_for(started.wait(), timeout=5)
    finally:
        release.set()
