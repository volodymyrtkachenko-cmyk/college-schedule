from datetime import date

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.security import create_access_token, hash_password
from app.database import Base, get_db
from app.main import app
from app.models import Setting, User
from app.services.settings import (
    SEMESTER_END_KEY,
    SEMESTER_START_KEY,
    settings_service,
)


@pytest.fixture
async def settings_client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with sessions() as session:
        users = [
            User(username="settings-admin", name="Admin", password_hash=hash_password("pass"), role="admin"),
            User(username="settings-editor", name="Editor", password_hash=hash_password("pass"), role="editor"),
            User(username="settings-viewer", name="Viewer", password_hash=hash_password("pass"), role="viewer"),
        ]
        session.add_all(users)
        await session.commit()
        tokens = {user.role: create_access_token(user) for user in users}

    settings_service.clear_cache()

    async def override_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client, tokens, sessions
    app.dependency_overrides.clear()
    settings_service.clear_cache()
    await engine.dispose()


@pytest.mark.anyio
async def test_public_get_returns_fallback_when_setting_is_missing(settings_client):
    client, _, _ = settings_client
    response = await client.get("/api/settings/semester-start")
    assert response.status_code == 200
    assert response.json() == {"value": "2025-09-01"}


@pytest.mark.anyio
async def test_admin_put_and_cache_invalidation(settings_client):
    client, tokens, sessions = settings_client
    admin = {"Authorization": f"Bearer {tokens['admin']}"}

    first = await client.get("/api/settings/semester-start")
    assert first.json()["value"] == "2025-09-01"
    updated = await client.put(
        "/api/settings/semester-start",
        json={"value": "2025-09-08"},
        headers=admin,
    )
    assert updated.status_code == 200
    assert updated.json() == {"value": "2025-09-08"}

    async with sessions() as db:
        stored = await db.get(Setting, SEMESTER_START_KEY)
        assert stored.value == "2025-09-08"
    assert (await client.get("/api/settings/semester-start")).json()["value"] == "2025-09-08"


@pytest.mark.anyio
async def test_semester_dates_are_unconfigured_until_admin_sets_both(settings_client):
    client, _, _ = settings_client
    response = await client.get("/api/settings/semester-dates")

    assert response.status_code == 200
    assert response.json() == {
        "semester_start": None,
        "semester_end": None,
        "configured": False,
    }


@pytest.mark.anyio
async def test_admin_can_set_arbitrary_semester_dates(settings_client):
    client, tokens, sessions = settings_client
    response = await client.put(
        "/api/settings/semester-dates",
        json={"semester_start": "2026-09-01", "semester_end": "2027-01-15"},
        headers={"Authorization": f"Bearer {tokens['admin']}"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "semester_start": "2026-09-01",
        "semester_end": "2027-01-15",
        "configured": True,
    }
    async with sessions() as db:
        assert (await db.get(Setting, SEMESTER_START_KEY)).value == "2026-09-01"
        assert (await db.get(Setting, SEMESTER_END_KEY)).value == "2027-01-15"


@pytest.mark.anyio
async def test_semester_end_cannot_precede_start(settings_client):
    client, tokens, sessions = settings_client
    response = await client.put(
        "/api/settings/semester-dates",
        json={"semester_start": "2027-01-16", "semester_end": "2027-01-15"},
        headers={"Authorization": f"Bearer {tokens['admin']}"},
    )

    assert response.status_code == 422
    async with sessions() as db:
        assert await db.get(Setting, SEMESTER_START_KEY) is None
        assert await db.get(Setting, SEMESTER_END_KEY) is None


@pytest.mark.anyio
async def test_viewer_and_editor_cannot_update(settings_client):
    client, tokens, _ = settings_client
    payload = {"value": "2025-09-08"}
    for role in ("viewer", "editor"):
        response = await client.put(
            "/api/settings/semester-start",
            json=payload,
            headers={"Authorization": f"Bearer {tokens[role]}"},
        )
        assert response.status_code == 403


@pytest.mark.anyio
async def test_only_admin_can_update_semester_dates(settings_client):
    client, tokens, _ = settings_client
    payload = {"semester_start": "2026-09-01", "semester_end": "2027-01-15"}
    for role in ("viewer", "editor"):
        response = await client.put(
            "/api/settings/semester-dates",
            json=payload,
            headers={"Authorization": f"Bearer {tokens[role]}"},
        )
        assert response.status_code == 403


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("value", "detail"),
    [
        ("not-a-date", None),
    ],
)
async def test_invalid_semester_start_is_rejected(settings_client, value, detail):
    client, tokens, _ = settings_client
    response = await client.put(
        "/api/settings/semester-start",
        json={"value": value},
        headers={"Authorization": f"Bearer {tokens['admin']}"},
    )
    assert response.status_code == 422
    if detail:
        assert response.json()["detail"] == detail


@pytest.mark.anyio
async def test_verify_and_update_teacher_pin(settings_client):
    client, tokens, sessions = settings_client
    from app.config import settings

    # 1. Verify default PIN
    res = await client.post("/api/settings/verify-teacher-pin", json={"pin": settings.teacher_pin})
    assert res.status_code == 200
    assert res.json() == {"valid": True}

    # 2. Verify invalid PIN
    res_bad = await client.post("/api/settings/verify-teacher-pin", json={"pin": "wrong-pin-xyz"})
    assert res_bad.status_code == 200
    assert res_bad.json() == {"valid": False}

    # 3. Viewer/Editor cannot get or update PIN
    for role in ("viewer", "editor"):
        assert (await client.get("/api/settings/teacher-pin", headers={"Authorization": f"Bearer {tokens[role]}"})).status_code == 403
        assert (await client.put("/api/settings/teacher-pin", json={"pin": "newpin123"}, headers={"Authorization": f"Bearer {tokens[role]}"})).status_code == 403

    # 4. Admin can get current PIN
    admin_get = await client.get("/api/settings/teacher-pin", headers={"Authorization": f"Bearer {tokens['admin']}"})
    assert admin_get.status_code == 200
    assert admin_get.json()["pin"] == settings.teacher_pin

    # 5. Admin can update PIN
    admin_put = await client.put("/api/settings/teacher-pin", json={"pin": "newsecretpin99"}, headers={"Authorization": f"Bearer {tokens['admin']}"})
    assert admin_put.status_code == 200
    assert admin_put.json()["pin"] == "newsecretpin99"

    # 6. Now verify with new PIN
    res_new = await client.post("/api/settings/verify-teacher-pin", json={"pin": "newsecretpin99"})
    assert res_new.status_code == 200
    assert res_new.json() == {"valid": True}

    # Old PIN is no longer valid
    res_old = await client.post("/api/settings/verify-teacher-pin", json={"pin": settings.teacher_pin})
    assert res_old.status_code == 200
    assert res_old.json() == {"valid": False}



@pytest.mark.anyio
async def test_pin_disabled_until_configured_and_example_never_grants_access(settings_client, monkeypatch):
    from app.config import LEGACY_EXAMPLE_PIN, Settings, settings
    from app.services.settings import TEACHER_PIN_KEY

    client, tokens, sessions = settings_client
    headers = {"Authorization": f"Bearer {tokens['admin']}"}
    path = "/api/settings/teacher-pin"
    verify = "/api/settings/verify-teacher-pin"
    monkeypatch.delenv("TEACHER_PIN", raising=False)
    config = dict(_env_file=None, environment="production", admin_password=None, jwt_secret_key="isolated-test-jwt")
    assert not Settings(**config).teacher_pin
    assert not Settings(**config, teacher_pin=LEGACY_EXAMPLE_PIN).teacher_pin
    assert Settings(**config, teacher_pin="test-override").teacher_pin == "test-override"

    monkeypatch.setattr(settings, "teacher_pin", "")
    assert (await client.get(path, headers=headers)).json() == {"pin": ""}
    for value in ("  ", LEGACY_EXAMPLE_PIN, LEGACY_EXAMPLE_PIN.upper()):
        assert (await client.put(path, headers=headers, json={"pin": value})).status_code == 422
        assert (await client.post(verify, json={"pin": value})).json() == {"valid": False}

    async with sessions() as db:
        await settings_service.set(db, TEACHER_PIN_KEY, LEGACY_EXAMPLE_PIN)
    assert (await client.post(verify, json={"pin": LEGACY_EXAMPLE_PIN})).json() == {"valid": False}
    response = await client.put(path, headers=headers, json={"pin": "  test-database  "})
    assert response.status_code == 200
    assert (await client.post(verify, json={"pin": "test-database"})).json() == {"valid": True}
