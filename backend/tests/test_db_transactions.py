"""Транзакційні межі: синк Classroom по акаунтах і список чернеток без N+1."""
from datetime import datetime, timezone
from unittest.mock import patch

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.security import create_access_token, hash_password
from app.database import Base, get_db
from app.main import app
from app.models import Curriculum, Group, ScheduleDraft, ScheduleSlot, Setting, Subject, Teacher, User
from app.models.entities import ClassroomCredential
from app.services.classroom import worker as classroom_worker
from app.services.classroom.state import _SYNC_LOCK_GROUPS, _sync_backoff_state


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def sessions(monkeypatch):
    monkeypatch.setenv("CLASSROOM_FERNET_KEY", "unit-test-classroom-fernet-key-stable")
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield factory
    _SYNC_LOCK_GROUPS.clear()
    _sync_backoff_state.clear()
    await engine.dispose()


async def _seed_two_accounts(factory):
    async with factory() as db:
        db.add(Group(id=1, name="КІ-24-1"))
        common = dict(group_id=1, refresh_token="1//rt", is_active=True, student_name="Студент",
                      email="s@kre.dp.ua", photo_url="https://example.invalid/p.png")
        db.add(ClassroomCredential(id=1, google_user_id="first", last_synced_at=None, **common))
        db.add(ClassroomCredential(id=2, google_user_id="second",
                                   last_synced_at=datetime(2026, 12, 1, tzinfo=timezone.utc), **common))
        await db.commit()


def _patched_google():
    def handler(request: httpx.Request):
        return httpx.Response(200, json={"courses": [{"id": "c1", "name": "Курс"}]})

    real = httpx.AsyncClient

    def client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real(*args, **kwargs)

    async def refresh(_rt):
        return "ya29.fresh", None, 200

    return (
        patch("app.services.classroom.worker.httpx.AsyncClient", side_effect=client),
        patch("app.services.classroom.tokens._refresh_google_token_detailed", side_effect=refresh),
    )


async def _run_sync(factory, fake_perform):
    p_client, p_refresh = _patched_google()
    with p_client, p_refresh, patch("app.services.classroom.sync.perform_course_sync", side_effect=fake_perform):
        async with factory() as db:
            await classroom_worker.trigger_background_sync_if_needed(db, 1, force=True)


@pytest.mark.anyio
async def test_failed_account_does_not_roll_back_previous_account(sessions):
    await _seed_two_accounts(sessions)
    calls = []

    async def fake_perform(db, group, courses, token, **kwargs):
        calls.append(len(calls) + 1)
        # Кожен акаунт пише «ДЗ»; другий падає посеред запису.
        db.add(Setting(key=f"written_by_account_{len(calls)}", value="x"))
        await db.flush()
        if len(calls) == 2:
            raise RuntimeError("Google returned malformed coursework")
        return {"synced_course_ids": ["c1"], "deduplicable_course_ids": []}

    await _run_sync(sessions, fake_perform)

    assert calls == [1, 2]
    async with sessions() as db:
        keys = set((await db.scalars(select(Setting.key))).all())
        first = await db.get(ClassroomCredential, 1)
        second = await db.get(ClassroomCredential, 2)
    # Успіх першого акаунта зафіксовано, напівзаписані дані другого — відкочено.
    assert "written_by_account_1" in keys
    assert "written_by_account_2" not in keys
    assert first.last_synced_at is not None and first.fail_count == 0 and first.last_error is None
    assert second.fail_count == 1
    assert second.last_error.startswith("sync_error: RuntimeError")
    assert second.next_attempt_at is not None


@pytest.mark.anyio
async def test_failure_of_first_account_still_syncs_second(sessions):
    await _seed_two_accounts(sessions)
    calls = []

    async def fake_perform(db, group, courses, token, **kwargs):
        calls.append(group.id)  # доступ до атрибутів після rollback не має падати (MissingGreenlet)
        db.add(Setting(key=f"written_{len(calls)}", value="x"))
        await db.flush()
        if len(calls) == 1:
            raise ValueError("broken first account")
        return {"synced_course_ids": [], "deduplicable_course_ids": []}

    await _run_sync(sessions, fake_perform)

    assert calls == [1, 1]
    async with sessions() as db:
        keys = set((await db.scalars(select(Setting.key))).all())
        first = await db.get(ClassroomCredential, 1)
        second = await db.get(ClassroomCredential, 2)
        group = await db.get(Group, 1)
    assert keys == {"written_2"}
    assert first.fail_count == 1 and first.last_error.startswith("sync_error: ValueError")
    assert second.last_synced_at.replace(tzinfo=timezone.utc) > datetime(2026, 12, 2, tzinfo=timezone.utc)
    assert group.updated_at is not None


@pytest.mark.anyio
async def test_all_accounts_failing_leaves_no_partial_writes(sessions):
    await _seed_two_accounts(sessions)

    async def fake_perform(db, group, courses, token, **kwargs):
        db.add(Setting(key="half_written", value="x"))
        await db.flush()
        raise RuntimeError("down")

    await _run_sync(sessions, fake_perform)
    async with sessions() as db:
        assert await db.get(Setting, "half_written") is None
        creds = (await db.scalars(select(ClassroomCredential).order_by(ClassroomCredential.id))).all()
    assert [c.fail_count for c in creds] == [1, 1]


# --- список чернеток для редактора: кількість запитів не залежить від кількості чернеток ---

@pytest.fixture
async def drafts_client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async def override_get_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    statements = []

    @event.listens_for(engine.sync_engine, "before_cursor_execute")
    def _count(conn, cursor, statement, params, context, executemany):
        statements.append(statement)

    async with factory() as db:
        g1, g2 = Group(id=1, name="Г1"), Group(id=2, name="Г2")
        teacher, subject = Teacher(id=1, name="Викладач"), Subject(id=1, name="Предмет")
        editor = User(username="ed", name="Редактор", role="editor", password_hash=hash_password("x"))
        editor.allowed_groups = [g1]
        db.add_all([g1, g2, teacher, subject, editor])
        db.add_all([
            Curriculum(id=1, group_id=1, subject_id=1, teacher_id=1, pairs_per_2_weeks=2),
            Curriculum(id=2, group_id=2, subject_id=1, teacher_id=1, pairs_per_2_weeks=2),
        ])
        await db.commit()
        token = create_access_token(editor)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client, factory, statements, {"Authorization": f"Bearer {token}"}
    finally:
        app.dependency_overrides.pop(get_db, None)
        await engine.dispose()


async def _add_drafts(factory, count, curriculum_id):
    async with factory() as db:
        for i in range(count):
            draft = ScheduleDraft(name=f"d{curriculum_id}-{i}", draft_type="generated", status="DRAFT")
            db.add(draft)
            await db.flush()
            db.add_all([ScheduleSlot(draft_id=draft.id, curriculum_id=curriculum_id, day_of_week=d,
                                     lesson_number=1, week_type="numerator") for d in range(1, 4)])
        await db.commit()


@pytest.mark.anyio
async def test_editor_draft_list_query_count_is_constant(drafts_client):
    client, factory, statements, headers = drafts_client
    await _add_drafts(factory, 2, curriculum_id=1)
    statements.clear()
    first = await client.get("/api/drafts/", headers=headers)
    few = len(statements)

    await _add_drafts(factory, 8, curriculum_id=1)
    await _add_drafts(factory, 3, curriculum_id=2)
    statements.clear()
    second = await client.get("/api/drafts/", headers=headers)
    many = len(statements)

    assert first.status_code == second.status_code == 200
    assert len(first.json()) == 2
    # Бачить лише чернетки своєї групи; чужі (група 2) відфільтровано.
    assert len(second.json()) == 10
    assert all(d["name"].startswith("d1-") for d in second.json())
    assert many == few, f"query count grew with drafts: {few} -> {many}"
