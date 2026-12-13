"""Concurrent read regression against an isolated, synthetic timetable."""
import asyncio
from datetime import date, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base, get_db
from app.main import app
from app.models import Group, Schedule, Subject, Teacher
from app.services.settings import settings_service
from app.services.directory_cache import invalidate_directory_cache
from app.services.projection import invalidate_projection_cache


@pytest.mark.anyio
async def test_parallel_week_and_semester_reads(monkeypatch, tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/scenario.db")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    start = date(2026, 9, 7)
    monkeypatch.setattr("app.routers.statistics.today_local", lambda: start + timedelta(days=32))
    monkeypatch.setattr("app.routers.schedule.today_local", lambda: start)
    settings_service.clear_cache()
    invalidate_directory_cache()
    invalidate_projection_cache()
    async with sessions.begin() as session:
        for n in range(1, 9):
            session.add_all([Group(id=n,name=f"G{n}"),Teacher(id=n,name=f"T{n}"),
                             Subject(id=n,name=f"S{n}")])
            for day in range(1,6):
                session.add(Schedule(group_id=n,teacher_id=n,subject_id=n,
                                     day_of_week=day,lesson_number=1,week_type="both"))
        await settings_service.set(session, "semester_start", start.isoformat())

    async def local_session():
        async with sessions() as session:
            yield session

    monkeypatch.setitem(app.dependency_overrides, get_db, local_session)
    monkeypatch.setattr("app.services.classroom.worker.should_trigger_background_sync", lambda *_: False)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            async def check(n, stats):
                url = (f"/api/statistics/?group_id={n}" if stats else
                       f"/api/schedule/week?group_id={n}&target_date={start}")
                reply = await client.get(url)
                assert reply.status_code == 200
                payload = reply.json()
                if stats:
                    assert payload["total_hours"] == 50
                    assert payload["entries"][0]["name"] == f"S{n}"
                else:
                    assert len(payload) == 5
                    assert [d["lessons"][0]["group_id"] for d in payload] == [n] * 5
            for _ in range(6):
                await asyncio.gather(*(check(n, stats) for n in range(1,9) for stats in (True,False)))
    finally:
        await engine.dispose()
        invalidate_projection_cache()
        invalidate_directory_cache()
        settings_service.clear_cache()
