from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch
from zoneinfo import ZoneInfo

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.core.crypto import encrypt_token
from app.core.security import create_classroom_session_token
from app.database import Base, get_db
from app.main import app
from app.models import ClassroomCredential, Group
from app.services.classroom.client_state import merge_client_states
from app.services.classroom.sync import _fetch_user_submissions


KYIV_TZ = ZoneInfo("Europe/Kyiv")


def test_merge_client_states_lww_and_pruning():
    device_a = {
        "manual_done": {
            "c1_t1": {"done": True, "ts": 1000},
            "c1_t2": {"done": True, "ts": 1000},
            "c1_t3": {"done": True, "ts": 2000},
        },
        "default_subgroup": {"value": 1, "ts": 1500},
        "show_hw_badges": {"value": True, "ts": 1000},
    }
    device_b = {
        "manual_done": {
            "c1_t1": {"done": False, "ts": 2500},  # unmarked later on device B
            "c1_t3": {"done": False, "ts": 1500},  # older than device A
        },
        "default_subgroup": {"value": "all", "ts": 3000},  # newer subgroup wins
    }
    synced_tasks = [
        {"id": "t2", "url": "https://classroom.google.com/c/c1/a/t2/details", "state": "TURNED_IN"},
    ]

    merged = merge_client_states(device_a, device_b, synced_tasks=synced_tasks)
    assert merged["manual_done"]["c1_t1"] == {"done": False, "ts": 2500}
    assert "c1_t2" not in merged["manual_done"]  # pruned because TURNED_IN
    assert merged["manual_done"]["c1_t3"] == {"done": True, "ts": 2000}
    assert merged["default_subgroup"] == {"value": "all", "ts": 3000}
    assert merged["show_hw_badges"] == {"value": True, "ts": 1000}


@pytest.mark.anyio
async def test_client_state_endpoint_auth_and_persistence(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async with sessions() as db:
        g = Group(name="КІ-24-1", is_active=True)
        db.add(g)
        await db.flush()
        gid = g.id
        cred = ClassroomCredential(
            group_id=gid,
            google_user_id="uid_cs_1",
            email="cs1@kre.dp.ua",
            refresh_token=encrypt_token("1//rt_cs_1"),
            is_active=True,
        )
        db.add(cred)
        await db.commit()

    async def override_get_db():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    monkeypatch.setattr(settings, "classroom_legacy_auth", False)

    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. Unauthenticated request rejected when classroom_legacy_auth=False
            unauth = await client.post(
                "/api/classroom/client-state",
                json={
                    "group_id": gid,
                    "google_user_id": "uid_cs_1",
                    "client_state": {"default_subgroup": {"value": 2, "ts": 5000}},
                },
            )
            assert unauth.status_code == 401

            # 2. Signed X-Classroom-Session succeeds and persists LWW state
            sess_tok = create_classroom_session_token(
                google_user_id="uid_cs_1",
                email="cs1@kre.dp.ua",
                group_id=gid,
            )
            ok_resp = await client.post(
                "/api/classroom/client-state",
                headers={"X-Classroom-Session": sess_tok},
                json={
                    "group_id": gid,
                    "client_state": {
                        "default_subgroup": {"value": 2, "ts": 5000},
                        "manual_done": {"c1_t9": {"done": True, "ts": 5000}},
                    },
                },
            )
            assert ok_resp.status_code == 200
            body = ok_resp.json()
            assert body["ok"] is True
            assert body["client_state"]["default_subgroup"] == {"value": 2, "ts": 5000}
            assert body["client_state"]["manual_done"]["c1_t9"] == {"done": True, "ts": 5000}

        async with sessions() as verify_db:
            saved = await verify_db.scalar(
                select(ClassroomCredential).where(ClassroomCredential.google_user_id == "uid_cs_1")
            )
            assert saved is not None
            assert saved.subgroup == 2
            assert saved.client_state_json is not None
    finally:
        app.dependency_overrides.pop(get_db, None)
        await engine.dispose()


@pytest.mark.anyio
async def test_user_submissions_fast_cache_and_deleted_cred_relink():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    now_utc = datetime.now(timezone.utc)
    async with sessions() as db:
        g = Group(name="КІ-24-2", is_active=True)
        db.add(g)
        await db.flush()
        gid = g.id
        cred = ClassroomCredential(
            group_id=gid,
            google_user_id="uid_fast_1",
            email="fast1@kre.dp.ua",
            refresh_token=encrypt_token("1//rt_fast_1"),
            is_active=True,
            last_synced_at=now_utc,
            personal_cache_json='[{"id":"cw1","course_id":"c1","title":"Lab 1","url":"https://classroom.google.com/c/c1/a/cw1/details","alternate_link":"https://classroom.google.com/c/c1/a/cw1/details","state":"NEW"}]',
            personal_cache_at=now_utc,
        )
        db.add(cred)
        await db.commit()

    sess_tok = create_classroom_session_token(
        google_user_id="uid_fast_1",
        email="fast1@kre.dp.ua",
        group_id=gid,
    )

    try:
        # 1. With max_cache_age_seconds=45, returns cached tasks without calling Google APIs
        with patch("app.services.classroom.sync.httpx.AsyncClient") as mock_http:
            async with sessions() as db:
                res = await _fetch_user_submissions(
                    db,
                    group_id=gid,
                    session_token=sess_tok,
                    client_state={"manual_done": {"c1_cw1": {"done": True, "ts": 1000}}},
                    max_cache_age_seconds=45,
                )
            mock_http.assert_not_called()
            assert res["connected"] is True
            assert res["cached"] is True
            assert len(res["tasks"]) == 1
            assert res["client_state"]["manual_done"]["c1_cw1"] == {"done": True, "ts": 1000}

        # 2. If credential was deleted on another device, valid session_token gets needs_relink=True
        deleted_sess = create_classroom_session_token(
            google_user_id="uid_deleted_999",
            email="deleted@kre.dp.ua",
            group_id=gid,
        )
        async with sessions() as db:
            res_del = await _fetch_user_submissions(
                db,
                group_id=gid,
                session_token=deleted_sess,
            )
            assert res_del["connected"] is False
            assert res_del["needs_relink"] is True
            assert res_del["reason_code"] == "no_refresh_token"
    finally:
        await engine.dispose()


@pytest.mark.anyio
async def test_on_demand_user_triggered_sync_bypasses_evening_cron_gap():
    from app.services.classroom import state as classroom_state
    from app.services.classroom import worker as classroom_worker

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    # 19:15 Kyiv time -> cron min_gap is 2010s (33.5 min), but user_triggered min_gap is 90s!
    evening_kyiv = datetime(2026, 11, 4, 19, 15, tzinfo=KYIV_TZ)
    assert classroom_worker._get_classroom_min_sync_gap_seconds(evening_kyiv) == 2010.0

    classroom_state._last_request_trigger.clear()
    classroom_state._sync_backoff_state.clear()
    assert classroom_worker.should_trigger_background_sync(1) is True
    assert classroom_worker.should_trigger_background_sync(1) is False

    # Simulate 2 minutes since last sync
    two_mins_ago = datetime.now(timezone.utc) - timedelta(minutes=2)
    async with sessions() as db:
        g = Group(name="КІ-24-3", is_active=True)
        db.add(g)
        await db.flush()
        gid = g.id
        db.add(
            ClassroomCredential(
                group_id=gid,
                google_user_id="uid_evening_1",
                email="evening@kre.dp.ua",
                refresh_token=encrypt_token("1//rt_evening_1"),
                is_active=True,
                last_synced_at=two_mins_ago,
            )
        )
        await db.commit()

    def fake_handler(request: httpx.Request) -> httpx.Response:
        if "/v1/courses" in str(request.url):
            return httpx.Response(200, json={"courses": []})
        return httpx.Response(200, json={})

    real_client = httpx.AsyncClient
    def mocked_client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(fake_handler)
        return real_client(*args, **kwargs)

    try:
        with (
            patch("app.services.classroom.worker.httpx.AsyncClient", side_effect=mocked_client),
            patch("app.services.classroom.tokens._refresh_google_token_detailed", AsyncMock(return_value=("ya29.ev_tok", None, 200))),
        ):
            async with sessions() as db:
                await classroom_worker.trigger_background_sync_if_needed(
                    db, gid, force=False, user_triggered=True
                )
            async with sessions() as db:
                updated = await db.scalar(
                    select(ClassroomCredential).where(ClassroomCredential.google_user_id == "uid_evening_1")
                )
                assert updated is not None
                synced_at = updated.last_synced_at
                if synced_at.tzinfo is None:
                    synced_at = synced_at.replace(tzinfo=timezone.utc)
                assert (datetime.now(timezone.utc) - synced_at).total_seconds() < 30
    finally:
        await engine.dispose()
