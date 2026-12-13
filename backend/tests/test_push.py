import base64
from datetime import datetime
import os
from types import SimpleNamespace

import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.time import KYIV_TZ
from app.database import Base, get_db
from app.main import app
from app.models import Group, PushDevice
from app.schemas.push import BrowserSubscription
from app.services import push


def encode(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def subscription():
    key = ec.generate_private_key(ec.SECP256R1()).public_key()
    return {
        "endpoint": "https://fcm.googleapis.com/fcm/send/test-device",
        "keys": {
            "auth": encode(os.urandom(16)),
            "p256dh": encode(key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)),
        },
    }


def test_push_restricts_provider():
    for endpoint in ("http://fcm.googleapis.com/a", "https://example.org/a", "https://localhost/a"):
        with pytest.raises(ValidationError):
            BrowserSubscription.model_validate({**subscription(), "endpoint": endpoint})


def test_schedule_alert_skips_new_dates_and_deduplicates_parallel_lessons():
    device = PushDevice(history={}, preferences={"minutes": 10, "changes": True, "deadlines": ["2026-12-08"]})
    now = datetime(2026, 12, 8, 10, 32, tzinfo=KYIV_TZ)
    date = "2026-12-08"
    rows = {date: [(2, "10:40-12:00", 1), (2, "10:40-12:00", 2)]}
    history, body = push.evaluate(device, now, [date], rows)
    assert body.count("Пара") == 1 and "завдання" in body and "Оновлено" not in body
    device.history = history
    assert not push.evaluate(device, now, [date, "2026-12-09"], rows)[1]
    assert "08.12" in push.evaluate(device, now, [date], {})[1]


@pytest.mark.anyio
async def test_push_registration_delivery_and_revocation(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with sessions.begin() as db:
        db.add(Group(id=1, name="Test", year_of_admission=2026))

    async def get_test_db():
        async with sessions() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, get_test_db)
    monkeypatch.setattr(push, "async_session_factory", sessions)
    monkeypatch.setattr(push.settings, "vapid_private_key", encode(os.urandom(32)))
    monkeypatch.setattr(push.settings, "vapid_subject", "mailto:test@example.org")
    monkeypatch.setattr(push, "now_local", lambda: datetime(2026, 12, 8, 9, 1, tzinfo=KYIV_TZ))
    requests = []

    def send(self, method, url, **kwargs):
        requests.append(kwargs)
        return SimpleNamespace(status_code=201, text="", headers={})

    monkeypatch.setattr(push.ProviderSession, "request", send)
    data = {
        "token": "a" * 64, "kind": "group", "target": 1, "subscription": subscription(),
        "preferences": {"minutes": 10, "changes": True, "deadlines": ["2026-12-08"]},
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert len((await client.get("/api/push/key")).json()["publicKey"]) == 87
        response = await client.post("/api/push/subscribe", json=data)
        assert response.status_code == 200
        assert (await client.post("/api/push/subscribe", json={**data, "token": "b" * 64})).status_code == 409
        from app.services import cache_rev
        revision = cache_rev.get_schedule_cache_rev()
        await push.tick()
        await push.tick()
        assert cache_rev.get_schedule_cache_rev() == revision
        assert len(requests) == 1
        assert (await client.post("/api/push/test", json={"token": "b" * 64})).status_code == 404
        assert len(requests) == 1
        assert (await client.post("/api/push/test", json={"token": data["token"]})).status_code == 200
        assert len(requests) == 2
        assert requests[0]["allow_redirects"] is False
        assert requests[0]["headers"]["content-encoding"] == "aes128gcm"
        async with sessions() as db:
            device = await db.scalar(select(PushDevice))
            assert "test-device" not in device.subscription
        await client.post("/api/push/unsubscribe", json={"token": data["token"]})
        async with sessions() as db:
            assert not await db.scalar(select(PushDevice))
    await engine.dispose()

def test_invalid_vapid_configuration_disables_only_notifications(monkeypatch):
    monkeypatch.setattr(push.settings, "vapid_private_key", "bad-key")
    monkeypatch.setattr(push.settings, "vapid_subject", "mailto:test@example.org")
    assert push.public_key() is None


@pytest.mark.anyio
async def test_alerts_include_short_days_and_both_teachers(monkeypatch):
    today = datetime(2026, 12, 8, 9, 54, tzinfo=KYIV_TZ)
    lesson = SimpleNamespace(
        lesson_number=2, time=None, subject_name="Основи", teacher_name="A / B",
        room="209", group_id=12, teacher_id=21, second_teacher_id=22,
        is_replacement=False, event_title=None, is_cancelled=False,
    )

    async def schedule(db, monday):
        return "both", {2: [lesson, SimpleNamespace(is_cancelled=True)]}

    async def bells(db):
        return {2: ("10:40", "12:00")}

    async def short(db):
        return {today.date()}

    monkeypatch.setattr(push, "fetch_week_schedule", schedule)
    monkeypatch.setattr(push, "get_bell_times", bells)
    monkeypatch.setattr(push.settings_service, "get_shortened_dates_set", short)
    dates, by_scope = await push.read_schedule(None, today.date())
    _, filtered = await push.read_schedule(None, today.date(), {"teacher:22"})
    assert set(filtered) == {"teacher:22"}
    assert len(dates) == 5 and dates[-1] == "2026-12-14"
    assert set(by_scope) == {"group:12", "teacher:21", "teacher:22"}
    device = PushDevice(history={}, preferences={"minutes": 10, "changes": False, "deadlines": []})
    for schedule in by_scope.values():
        assert "10:00" in push.evaluate(device, today, dates, schedule)[1]


def test_quiet_hours_and_subgroup_changes_do_not_duplicate():
    day = "2026-12-08"
    now = datetime(2026, 12, 8, 12, 1, tzinfo=KYIV_TZ)
    prefs = {"minutes": 0, "changes": True, "subgroup": 2, "quiet": [1320, 420], "deadlines": []}
    device = PushDevice(history={}, preferences=prefs, scope="group:4")

    def check(number=2, teachers="А / Б", rooms="105 / 204", hour=12):
        rows = {day: [(number, "14:00-15:20", "Мова", teachers, rooms, 4, False, None, 3, rooms, "111", "222")]}
        device.history, body = push.evaluate(device, now.replace(hour=hour), [day], rows)
        return body

    assert not check()
    assert not check(teachers="В / Б", rooms="103 / 204")
    assert not check(rooms="105 / 206", hour=22)
    assert not check(rooms="105 / 206", hour=6)
    assert "№2 змінено" in check(rooms="105 / 206", hour=7)
    assert not check(rooms="105 / 206")
    moved = check(number=3)
    assert "Перенесено 08.12 · №2 → 08.12 · №3" in moved and "додано" not in moved
    device.history, body = push.evaluate(device, now, [day], {})
    assert "№3 прибрано" in body
    assert not push.evaluate(device, now, [day], {})[1]


def test_alert_preferences_validate_minutes():
    from app.schemas.push import Preferences

    prefs = dict(minutes=15, changes=True, deadlines=[])
    for invalid in ({"quiet": [0, 0]}, {"quiet": [-1, 9]}, {"quiet": [11, 1440]}, {"subgroup": 3}):
        with pytest.raises(ValidationError):
            Preferences(**prefs, **invalid)
    assert push.in_quiet_hours(60, (60, 120))
    assert not push.in_quiet_hours(120, (60, 120))


def test_evening_summary_and_room_changes_are_private_and_once_per_day():
    tomorrow = "2026-12-14"
    now = datetime(2026, 12, 13, 20, 0, tzinfo=KYIV_TZ)
    device = PushDevice(history={}, scope="group:5", preferences={
        "evening": True, "minutes": 10, "changes": True, "deadlines": [],
    })
    def run(room, hour=20):
        rows = {tomorrow: [(1, "09:00-10:20", "Мова", "А", room + " https://meet.google.com/private", 5)]}
        device.history, body = push.evaluate(device, now.replace(hour=hour), [tomorrow], rows)
        return body
    assert not run("202", 19)
    assert "09:00 Мова · 202" in run("202")
    assert "private" not in str(device.history)
    assert not run("202")
    assert "202 → 303" in run("303")
    assert not run("303", 21)
