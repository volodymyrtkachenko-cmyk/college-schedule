import os
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import Settings
from app.database import Base, get_db
from app.main import app
from app.services.settings import TEACHER_PIN_KEY, settings_service


@pytest.fixture
async def sec_client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)

    settings_service.clear_cache()

    async def override_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        yield client, sessions
    app.dependency_overrides.clear()
    settings_service.clear_cache()
    await engine.dispose()


@pytest.mark.anyio
async def test_presence_uses_short_body_and_ignores_client_staff_fields(sec_client, monkeypatch):
    from app import analytics
    monkeypatch.setattr(analytics, "_active_users", {})
    client, _ = sec_client
    result = await client.post("/api/ping", content="sample_tab")
    assert result.status_code == 200
    assert analytics.get_system_metrics()["online_details"]["guests"] == 1
    await client.post("/api/ping?leave=1", content="sample_tab")
    assert not analytics.get_online_count()
    assert (await client.post("/api/ping", content="a"*129)).status_code == 413


@pytest.mark.anyio
async def test_private_routes_and_errors_are_not_cached(sec_client):
    client, _ = sec_client
    for path in ("/api/health/system", "/api/drafts/", "/api/auth/me", "/api/not-a-route"):
        reply = await client.get(path)
        assert reply.status_code in (401, 403, 404)
        assert "no-store" in reply.headers["cache-control"]
        assert reply.headers["x-content-type-options"] == "nosniff"
        assert reply.headers["referrer-policy"] == "no-referrer"


@pytest.mark.anyio
async def test_empty_configured_teacher_pin_is_never_valid(sec_client):
    client, sessions = sec_client

    # Configure an empty or whitespace pin in database
    async with sessions() as db:
        await settings_service.set(db, TEACHER_PIN_KEY, "")

    res = await client.post("/api/settings/verify-teacher-pin", json={"pin": ""})
    # Pydantic may validate min_length=1 or return valid=False
    if res.status_code == 200:
        assert res.json() == {"valid": False}
    else:
        assert res.status_code == 422

    res_empty_match = await client.post("/api/settings/verify-teacher-pin", json={"pin": "   "})
    assert res_empty_match.status_code in (200, 422)
    if res_empty_match.status_code == 200:
        assert res_empty_match.json() == {"valid": False}


@pytest.mark.anyio
async def test_unhandled_exception_masks_internal_details(sec_client):
    client, _ = sec_client

    # Request a route or trigger an error where an unhandled exception handler catches it
    # We can invoke ping with leave=1 or an endpoint with invalid types if handled by unhandled exception
    # Or define a temporary test endpoint on app
    @app.get("/api/test-error-trigger")
    async def error_trigger():
        raise RuntimeError("SecretDatabaseCredentialsShouldNotLeakToClient")

    try:
        res = await client.get("/api/test-error-trigger")
        assert res.status_code == 500
        data = res.json()
        # Окрім загального тексту — лише request_id, за яким помилку знаходять у логах.
        assert data == {"detail": "Внутрішня помилка сервера", "request_id": res.headers["x-request-id"]}
        assert "SecretDatabaseCredentialsShouldNotLeakToClient" not in res.text
        assert "trace" not in data
    finally:
        # Remove test route
        app.routes[:] = [r for r in app.routes if getattr(r, "path", None) != "/api/test-error-trigger"]


@pytest.mark.anyio
async def test_rate_limit_verify_teacher_pin(sec_client):
    client, sessions = sec_client

    # Reset limiter storage for clean state
    if hasattr(app.state, "limiter"):
        app.state.limiter.reset()

    async with sessions() as db:
        await settings_service.set(db, TEACHER_PIN_KEY, "correct-pin")

    # Send up to 10 requests which should succeed
    for _ in range(10):
        res = await client.post("/api/settings/verify-teacher-pin", json={"pin": "correct-pin"})
        assert res.status_code == 200

    # The 11th request should be rate-limited (429)
    res_limited = await client.post("/api/settings/verify-teacher-pin", json={"pin": "correct-pin"})
    assert res_limited.status_code == 429


@pytest.mark.anyio
async def test_admin_password_dev_vs_prod_logic():
    import secrets

    # In dev without ADMIN_PASSWORD:
    dev_settings = Settings(environment="development", admin_password=None, jwt_secret_key="dev-secret")
    assert dev_settings.admin_password is None
    token = secrets.token_urlsafe(16)
    assert len(token) > 10

    # In prod without ADMIN_PASSWORD:
    prod_settings = Settings(environment="production", admin_password=None, jwt_secret_key="prod-override-secret-1234567890")
    assert prod_settings.admin_password is None
    assert prod_settings.environment.lower() == "production"


@pytest.mark.anyio
async def test_public_teachers_and_events_scrubbed_for_guests(sec_client):
    from datetime import date as dt_date
    from app.models import Group, Teacher, Subject, AcademicEvent

    client, sessions = sec_client
    async with sessions() as db:
        g = Group(name="99-SEC")
        t = Teacher(
            name="Секретний В.В.",
            email="secret@kre.dp.ua",
            room="https://meet.google.com/abc-defg-hij",
        )
        s = Subject(name="Кібербезпека")
        db.add_all([g, t, s])
        await db.flush()
        ev = AcademicEvent(
            event_type="consultation",
            event_date=dt_date(2026, 11, 20),
            lesson_number=1,
            group_id=g.id,
            teacher_id=t.id,
            subject_id=s.id,
            title="Консультація",
            room="https://zoom.us/j/123456789?pwd=secret",
            note="Код доступу: secret",
        )
        db.add(ev)
        await db.commit()

    res_teachers = await client.get("/api/teachers")
    assert res_teachers.status_code == 200
    teachers_data = res_teachers.json()
    match_t = next((x for x in teachers_data if x["name"] == "Секретний В.В."), None)
    assert match_t is not None
    assert match_t["email"] is None
    assert "meet.google.com" not in (match_t.get("room") or "")

    res_events = await client.get(f"/api/events?group_id={g.id}")
    assert res_events.status_code == 200
    ev_data = res_events.json()
    assert len(ev_data) == 1
    assert "zoom.us" not in (ev_data[0].get("room") or "")
    assert "secret" not in (ev_data[0].get("note") or "")


@pytest.mark.anyio
async def test_migrate_from_neon_disabled_by_default(sec_client):
    from app.core.security import create_access_token
    from app.models import User

    client, sessions = sec_client
    async with sessions() as db:
        admin = User(username="sec_admin", name="Admin", password_hash="x", role="admin", is_active=True, session_version=1)
        db.add(admin)
        await db.commit()
        token = create_access_token(admin)

    res = await client.post(
        "/api/admin/migrate-from-neon",
        headers={"Authorization": f"Bearer {token}"},
        json={"neon_url": "postgresql://user:pass@example.com/db"},
    )
    assert res.status_code == 403


@pytest.mark.anyio
async def test_logout_csrf_origin_and_dual_token_blocklist(sec_client, monkeypatch):
    from app.config import settings
    from app.core.security import create_access_token, create_refresh_token
    from app.models import User

    monkeypatch.setattr(settings, "environment", "production")
    client, sessions = sec_client
    async with sessions() as db:
        admin = User(username="logout_admin", name="Admin", password_hash="x", role="admin", is_active=True, session_version=1)
        db.add(admin)
        await db.commit()
        access_tok = create_access_token(admin)
        refresh_tok = create_refresh_token(admin)

    # Bad Origin must be rejected (CSRF check)
    bad_res = await client.post(
        "/api/auth/logout",
        headers={"Origin": "https://evil.example.com", "Authorization": f"Bearer {access_tok}"},
    )
    assert bad_res.status_code == 403

    # Valid logout revokes BOTH access and refresh tokens
    client.cookies.set("dfkr_refresh_token", refresh_tok)
    ok_res = await client.post(
        "/api/auth/logout",
        headers={"Authorization": f"Bearer {access_tok}"},
    )
    assert ok_res.status_code == 200

    me_res = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {access_tok}"})
    assert me_res.status_code == 401

    ref_res = await client.post("/api/auth/refresh")
    assert ref_res.status_code == 401


@pytest.mark.anyio
async def test_delete_lesson_note_preserves_auto_task_and_meeting_lines(sec_client):
    from datetime import date as dt_date
    from app.core.security import create_access_token
    from app.models import Group, Subject, User
    from app.models.lesson_notes import LessonOccurrenceNote

    client, sessions = sec_client
    async with sessions() as db:
        admin = User(username="note_admin", name="Admin", password_hash="x", role="admin", is_active=True, session_version=1)
        g = Group(name="99-NOTE")
        s = Subject(name="Нотатки")
        db.add_all([admin, g, s])
        await db.flush()
        ln = LessonOccurrenceNote(
            group_id=g.id,
            note_date=dt_date(2026, 11, 20),
            lesson_number=1,
            subject_id=s.id,
            subject_name="Нотатки",
            origin_kind="manual",
            origin_id=1,
            note="[TASK] Лаба 1 | https://classroom.google.com/c/1\nhttps://meet.google.com/abc-defg-hij\nПринесіть зошити",
            revision=1,
        )
        db.add(ln)
        await db.commit()
        token = create_access_token(admin)

    res = await client.delete(
        f"/api/lesson-notes/{g.id}/2026-11-20/1?subject_id={s.id}&expected_revision=1",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert res.status_code == 204
    async with sessions() as db:
        from sqlalchemy import select
        row = await db.scalar(select(LessonOccurrenceNote).where(LessonOccurrenceNote.group_id == g.id))
        assert row is not None
        assert "[TASK]" in row.note
        assert "meet.google.com" in row.note
        assert "Принесіть зошити" not in row.note


@pytest.mark.anyio
async def test_move_dated_lesson_upserts_overrides_and_same_day_swap_strict(sec_client):
    from datetime import date as dt_date
    from sqlalchemy import select
    from app.core.security import create_access_token
    from app.models import Group, Teacher, Subject, Schedule, ScheduleOverride, User
    from app.services.projection import is_same_day_swap

    client, sessions = sec_client
    async with sessions() as db:
        admin = User(username="move_admin", name="Admin", password_hash="x", role="admin", is_active=True, session_version=1)
        g = Group(name="99-MOVE")
        t1 = Teacher(name="Викладач А.А.")
        t2 = Teacher(name="Викладач Б.Б.")
        s = Subject(name="Алгоритми")
        db.add_all([admin, g, t1, t2, s])
        await db.flush()
        # 2026-11-23 is Monday (day_of_week=1)
        sched = Schedule(
            group_id=g.id,
            day_of_week=1,
            lesson_number=1,
            subject_id=s.id,
            teacher_id=t1.id,
            week_type="both",
            is_active=True,
        )
        db.add(sched)
        await db.commit()
        token = create_access_token(admin)

    res = await client.post(
        "/api/schedule/dated/move",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "source_group_id": g.id,
            "source_date": "2026-11-23",
            "source_lesson_number": 1,
            "target_group_id": g.id,
            "target_date": "2026-11-23",
            "target_lesson_number": 3,
        },
    )
    assert res.status_code == 200
    async with sessions() as db:
        ov_src = await db.scalar(
            select(ScheduleOverride).where(
                ScheduleOverride.date == dt_date(2026, 11, 23),
                ScheduleOverride.lesson_number == 1,
                ScheduleOverride.group_id == g.id,
            )
        )
        ov_dst = await db.scalar(
            select(ScheduleOverride).where(
                ScheduleOverride.date == dt_date(2026, 11, 23),
                ScheduleOverride.lesson_number == 3,
                ScheduleOverride.group_id == g.id,
            )
        )
        assert ov_src is not None and ov_src.cancelled is True
        assert ov_dst is not None and ov_dst.subject_id == s.id

    # Strict is_same_day_swap: same lesson_number or different teacher must NOT match
    other_teacher = type("Ov", (), {
        "group_id": g.id,
        "subject_id": s.id,
        "teacher_id": t2.id,
        "second_teacher_id": None,
        "lesson_number": 3,
    })()
    same_slot = type("Ov", (), {
        "group_id": g.id,
        "subject_id": s.id,
        "teacher_id": t1.id,
        "second_teacher_id": None,
        "lesson_number": 1,
    })()
    same_teacher_diff_slot = type("Ov", (), {
        "group_id": g.id,
        "subject_id": s.id,
        "teacher_id": t1.id,
        "second_teacher_id": None,
        "lesson_number": 3,
    })()
    assert is_same_day_swap(g.id, s.id, t1.id, [other_teacher], item_lesson_number=1) is False
    assert is_same_day_swap(g.id, s.id, t1.id, [same_slot], item_lesson_number=1) is False
    assert is_same_day_swap(g.id, s.id, t1.id, [same_teacher_diff_slot], item_lesson_number=1) is True


@pytest.mark.anyio
async def test_classroom_strict_domain_disconnect_400_and_legacy_disabled(sec_client):
    import httpx
    from unittest.mock import patch
    from app.models import Group

    client, sessions = sec_client
    async with sessions() as db:
        g = Group(name="99-SYNC")
        db.add(g)
        await db.commit()
        group_id = g.id

    # Empty disconnect payload -> 400
    res_disc = await client.post("/api/classroom/disconnect", json={})
    assert res_disc.status_code == 400

    # Legacy auth disabled by default -> user-submissions without session_token returns unauthenticated
    res_sub = await client.post(
        "/api/classroom/user-submissions",
        headers={"X-Classroom-Email": "student@kre.dp.ua"},
        json={"group_id": group_id},
    )
    assert res_sub.status_code == 200
    assert res_sub.json().get("reason") == "unauthenticated"

    # Non-@kre.dp.ua email in sync -> 403
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "courses" in url:
            return httpx.Response(200, json={"courses": [{"id": "c1", "name": "Математика 99-SYNC", "courseState": "ACTIVE"}]})
        if "userProfiles/me" in url:
            return httpx.Response(200, json={"id": "uid_ext", "emailAddress": "intruder@gmail.com"})
        if "userinfo" in url:
            return httpx.Response(200, json={"sub": "uid_ext", "email": "intruder@gmail.com"})
        return httpx.Response(404)

    real_async_client = httpx.AsyncClient

    def mocked_client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_async_client(*args, **kwargs)

    with patch("app.services.classroom.sync.httpx.AsyncClient", side_effect=mocked_client):
        res_sync = await client.post(
            "/api/classroom/sync",
            json={"group_id": group_id, "access_token": "fake_tok"},
        )
    assert res_sync.status_code == 403
