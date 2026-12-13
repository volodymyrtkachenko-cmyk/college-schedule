from datetime import date, timedelta
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.models import (
    Curriculum,
    Group,
    Schedule,
    SchedulePeriod,
    SchedulePeriodSlot,
    ScheduleVersion,
    Subject,
    Teacher,
)
from app.routers.statistics import statistics
from app.schemas.statistics import StatisticsResponse
from app.services.settings import settings_service
from app.services.statistics import group_statistics, teacher_statistics


@pytest.fixture
async def statistics_db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with sessions() as session:
        yield session
    await engine.dispose()


@pytest.mark.anyio
async def test_group_and_teacher_statistics_apply_week_types_and_calendar_periods(statistics_db):
    group = Group(name="Statistics group")
    teacher = Teacher(name="Statistics teacher")
    regular_subject = Subject(name="Regular subject")
    practice_subject = Subject(name="Practice subject")
    statistics_db.add_all([group, teacher, regular_subject, practice_subject])
    await statistics_db.flush()
    statistics_db.add_all([
        Curriculum(
            group_id=group.id,
            subject_id=regular_subject.id,
            teacher_id=teacher.id,
            pairs_per_2_weeks=2,
            total_hours=10,
        ),
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=regular_subject.id,
            day_of_week=1,
            lesson_number=1,
            week_type="numerator",
            is_active=True,
        ),
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=regular_subject.id,
            day_of_week=2,
            lesson_number=2,
            week_type="both",
            is_active=True,
        ),
    ])
    statistics_db.add_all([
        SchedulePeriod(
            name="One-day holiday",
            period_type="holiday",
            start_date=date(2026, 9, 8),
            end_date=date(2026, 9, 8),
            groups=[group],
        ),
        SchedulePeriod(
            name="Practice",
            period_type="practice",
            start_date=date(2026, 9, 9),
            end_date=date(2026, 9, 9),
            groups=[group],
            slots=[
                SchedulePeriodSlot(
                    group_id=group.id,
                    subject_id=practice_subject.id,
                    teacher_id=teacher.id,
                    day_of_week=3,
                    lesson_number=1,
                )
            ],
        ),
    ])
    await statistics_db.commit()

    start = date(2026, 8, 31)
    through = date(2026, 9, 11)
    group_result = await group_statistics(statistics_db, group, start, through)
    teacher_result = await teacher_statistics(statistics_db, teacher, start, through)

    regular = next(item for item in group_result["entries"] if item["id"] == regular_subject.id)
    practice = next(item for item in group_result["entries"] if item["id"] == practice_subject.id)
    assert (regular["completed_hours"], regular["planned_hours"], regular["progress_percent"]) == (4, 10, 40)
    assert (practice["completed_hours"], practice["planned_hours"]) == (2, 0)
    assert group_result["total_hours"] == 6
    assert group_result["weekly_hours"] == 3
    assert group_result["daily_hours"] == teacher_result["daily_hours"] == {
        "2026-08-31": 2, "2026-09-01": 2, "2026-09-09": 2,
    }
    assert teacher_result["total_hours"] == 6
    assert teacher_result["entries"] == [{"id": group.id, "name": group.name, "completed_hours": 6}]
    assert teacher_result["groups"] == [
        {
            "id": group.id,
            "name": group.name,
            "completed_hours": 6,
            "lessons_count": 3,
            "subject_names": sorted([regular_subject.name, practice_subject.name]),
        }
    ]
    assert len(teacher_result["subjects"]) == 2
    regular_s = next(s for s in teacher_result["subjects"] if s["id"] == regular_subject.id)
    assert regular_s["completed_hours"] == 4
    assert regular_s["lessons_count"] == 2
    assert regular_s["planned_hours"] == 10
    assert regular_s["groups"] == [group.name]
    assert teacher_result["planned_hours"] == 10


@pytest.mark.anyio
async def test_teacher_total_counts_shared_stream_once_but_group_breakdown_keeps_each_group(statistics_db):
    group_one = Group(name="Stream group one")
    group_two = Group(name="Stream group two")
    teacher = Teacher(name="Stream teacher")
    subject = Subject(name="Stream subject")
    statistics_db.add_all([group_one, group_two, teacher, subject])
    await statistics_db.flush()
    statistics_db.add_all([
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            stream_id="shared-stream",
            day_of_week=1,
            lesson_number=1,
            week_type="both",
            is_active=True,
        )
        for group in (group_one, group_two)
    ])
    await statistics_db.commit()

    result = await teacher_statistics(
        statistics_db,
        teacher,
        date(2026, 8, 31),
        date(2026, 8, 31),
    )

    assert result["total_hours"] == 2
    assert result["daily_hours"] == {"2026-08-31": 2}
    assert sum(item["completed_hours"] for item in result["entries"]) == 4


@pytest.mark.anyio
async def test_statistics_endpoint_returns_typed_data_and_requires_one_target(statistics_db, monkeypatch):
    group = Group(name="Endpoint group")
    statistics_db.add(group)
    await statistics_db.commit()
    monkeypatch.setattr(
        settings_service,
        "get_semester_start",
        AsyncMock(return_value=date.today()),
    )
    monkeypatch.setattr(
        settings_service,
        "get_configured_semester_end",
        AsyncMock(return_value=None),
    )

    result = await statistics(group.id, None, statistics_db)

    assert isinstance(result, StatisticsResponse)
    assert result.mode == "student"
    assert result.entries == []
    with pytest.raises(HTTPException) as error:
        await statistics(None, None, statistics_db)
    assert error.value.status_code == 422


@pytest.mark.anyio
async def test_statistics_endpoint_caps_through_date_at_inclusive_semester_end(
    statistics_db, monkeypatch
):
    group = Group(name="Bounded endpoint group")
    statistics_db.add(group)
    await statistics_db.commit()
    semester_end = date.today() - timedelta(days=1)
    semester_start = semester_end - timedelta(days=30)
    monkeypatch.setattr(
        settings_service,
        "get_semester_start",
        AsyncMock(return_value=semester_start),
    )
    monkeypatch.setattr(
        settings_service,
        "get_configured_semester_end",
        AsyncMock(return_value=semester_end),
    )
    statistics_mock = AsyncMock(return_value={
        "mode": "student",
        "semester_start": semester_start,
        "through_date": semester_end,
        "total_hours": 0,
        "planned_hours": 0,
        "entries": [],
    })
    monkeypatch.setattr("app.routers.statistics.group_statistics", statistics_mock)

    result = await statistics(group.id, None, statistics_db)

    assert result.through_date == semester_end
    statistics_mock.assert_awaited_once_with(
        statistics_db, group, semester_start, semester_end
    )


@pytest.mark.anyio
async def test_teacher_weekly_hours_ignores_future_versions_and_respects_effective_dates(statistics_db):
    group = Group(name="Versioned group")
    teacher = Teacher(name="Versioned teacher")
    subject = Subject(name="Versioned subject")
    statistics_db.add_all([group, teacher, subject])
    await statistics_db.flush()

    current_v = ScheduleVersion(
        name="Current term",
        valid_from=date(2026, 9, 1),
        valid_until=date(2026, 12, 31),
        is_active=True,
    )
    future_v = ScheduleVersion(
        name="Next term",
        valid_from=date(2027, 1, 10),
        valid_until=date(2027, 5, 31),
        is_active=True,
    )
    statistics_db.add_all([current_v, future_v])
    await statistics_db.flush()

    statistics_db.add_all([
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=current_v.id,
            day_of_week=1,
            lesson_number=1,
            week_type="both",
            is_active=True,
        ),
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=current_v.id,
            day_of_week=2,
            lesson_number=1,
            week_type="both",
            effective_from=date(2026, 12, 1),
            is_active=True,
        ),
        # Future version has 4 pairs/week, must NOT leak into October weekly_hours
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=future_v.id,
            day_of_week=3,
            lesson_number=1,
            week_type="both",
            is_active=True,
        ),
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=future_v.id,
            day_of_week=4,
            lesson_number=1,
            week_type="both",
            is_active=True,
        ),
    ])
    await statistics_db.commit()

    result = await teacher_statistics(
        statistics_db,
        teacher,
        date(2026, 9, 7),
        date(2026, 9, 13),
    )

    assert result["total_hours"] == 2
    assert result["weekly_hours"] == 2


@pytest.mark.anyio
async def test_teacher_weekly_hours_does_not_sum_multiple_versions_when_unversioned(statistics_db):
    group = Group(name="Unversioned group")
    teacher = Teacher(name="Unversioned teacher")
    subject = Subject(name="Unversioned subject")
    statistics_db.add_all([group, teacher, subject])
    await statistics_db.flush()

    future_v = ScheduleVersion(
        name="Future version",
        valid_from=date(2027, 2, 1),
        valid_until=date(2027, 5, 31),
        is_active=True,
    )
    statistics_db.add(future_v)
    await statistics_db.flush()

    statistics_db.add_all([
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=None,
            day_of_week=1,
            lesson_number=1,
            week_type="both",
            is_active=True,
        ),
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=future_v.id,
            day_of_week=2,
            lesson_number=1,
            week_type="both",
            is_active=True,
        ),
    ])
    await statistics_db.commit()

    result = await teacher_statistics(
        statistics_db,
        teacher,
        date(2026, 9, 7),
        date(2026, 9, 13),
    )

    assert result["total_hours"] == 2
    assert result["weekly_hours"] == 2


@pytest.mark.anyio
async def test_statistics_http_etag_304_and_curriculum_cache_invalidation():
    from httpx import ASGITransport, AsyncClient
    from app.database import get_db
    from app.main import app

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)

    async with sessions() as session:
        group = Group(name="ETag Stat Group", is_active=True)
        subj = Subject(name="Математика")
        teacher = Teacher(name="ETag Teacher", is_active=True)
        session.add_all([group, subj, teacher])
        await session.commit()
        gid = group.id
        sid = subj.id
        tid = teacher.id

    async def override_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            r1 = await client.get(f"/api/statistics/?group_id={gid}")
            assert r1.status_code == 200
            etag1 = r1.headers.get("etag")
            assert etag1
            assert "stale-while-revalidate=300" in r1.headers.get("cache-control", "")
            assert r1.json()["planned_hours"] in (0, None)

            r2 = await client.get(f"/api/statistics/?group_id={gid}", headers={"If-None-Match": etag1})
            assert r2.status_code == 304

            async with sessions() as session:
                session.add(
                    Curriculum(
                        group_id=gid,
                        subject_id=sid,
                        teacher_id=tid,
                        pairs_per_2_weeks=2,
                        total_hours=60,
                    )
                )
                await session.commit()

            r3 = await client.get(f"/api/statistics/?group_id={gid}", headers={"If-None-Match": etag1})
            assert r3.status_code == 200
            assert r3.headers.get("etag") != etag1
            assert r3.json()["planned_hours"] == 60
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


def test_projection_invalidation_clears_router_caches_without_router_dependency():
    from pathlib import Path
    from app.routers.statistics import _STATS_CACHE
    from app.services.projection import invalidate_projection_cache

    projection_src = (
        Path(__file__).resolve().parents[1] / "app" / "services" / "projection.py"
    ).read_text(encoding="utf-8")
    assert "app.routers" not in projection_src

    _STATS_CACHE[(999, "group", 42, date(2026, 9, 1), date(2026, 9, 2), (0, 0))] = (1.0, {})  # type: ignore[assignment]
    invalidate_projection_cache(42)
    assert all(k[2] != 42 for k in _STATS_CACHE)


@pytest.mark.anyio
async def test_statistics_ignores_legacy_unversioned_rows_before_active_version_start(statistics_db):
    settings_service.clear_cache()
    group = Group(name="85-reg")
    teacher = Teacher(name="Stat Teacher")
    subject = Subject(name="Дискретна математика")
    statistics_db.add_all([group, teacher, subject])
    await statistics_db.flush()

    sem_version = ScheduleVersion(
        name="1 семестр",
        valid_from=date(2026, 9, 1),
        valid_until=date(2027, 1, 10),
        is_active=True,
    )
    statistics_db.add(sem_version)
    await statistics_db.flush()

    statistics_db.add_all([
        # Legacy unversioned row for Monday must NOT leak into 2026-08-31 before version valid_from=2026-09-01
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=None,
            day_of_week=1,
            lesson_number=1,
            week_type="both",
            is_active=True,
        ),
        # Active version Monday + Tuesday lessons
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=sem_version.id,
            day_of_week=1,
            lesson_number=1,
            week_type="both",
            is_active=True,
        ),
        Schedule(
            group_id=group.id,
            teacher_id=teacher.id,
            subject_id=subject.id,
            version_id=sem_version.id,
            day_of_week=2,
            lesson_number=1,
            week_type="both",
            is_active=True,
        ),
    ])
    await statistics_db.commit()

    try:
        g_stats = await group_statistics(statistics_db, group, date(2026, 8, 31), date(2026, 9, 8))
        t_stats = await teacher_statistics(statistics_db, teacher, date(2026, 8, 31), date(2026, 9, 8))

        # Period 2026-08-31..2026-09-08 has: Mon 08-31 (skipped, before valid_from), Tue 09-01, Mon 09-07, Tue 09-08 => 3 pairs = 6 hours
        assert g_stats["total_hours"] == 6
        assert t_stats["total_hours"] == 6
    finally:
        settings_service.clear_cache()
