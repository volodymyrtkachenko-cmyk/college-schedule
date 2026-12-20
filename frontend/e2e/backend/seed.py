"""Детерміновані демо-дані для E2E-тестів (SQLite, без реальних ПІБ).

Запуск (з каталогу backend/):
    python ../frontend/e2e/backend/seed.py /tmp/e2e.sqlite3
"""
from __future__ import annotations

import asyncio
import sys
from datetime import time
from pathlib import Path

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.models import BellSchedule, Faculty, Group, Schedule, Setting, Subject, Teacher

LONG_SUBJECT = "Основи філософських знань (філософія та релігієзнавство), соціологія"
LONG_ROOM = "Лабораторія мікропроцесорної техніки 305-а"


async def seed(db_path: Path) -> None:
    if db_path.exists():
        db_path.unlink()
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as s:
        # Початок семестру як у 2026/27: тиждень 21–27.12 — 17-й, чисельник.
        s.add(Setting(key="semester_start", value="2026-09-01"))
        ki = Faculty(id=15, name="Комп'ютерна інженерія", short_name="КІ")
        s.add(ki)
        await s.flush()

        teachers = {
            key: Teacher(name=name, room=room)
            for key, name, room in [
                ("kov", "Коваленко О.П.", "309"),
                ("shev", "Шевчук І.М.", "411"),
                ("bond", "Бондаренко Т.В.", "212"),
                ("mel", "Мельник А.С.", "419"),
                ("krav", "Кравець Н.Ф.", "303"),
                ("lys", "Лисенко Д.В.", None),
                ("dovg", "Довгоповерхнєвська-Михайленко О.О.", "408"),
            ]
        }
        s.add_all(teachers.values())

        subjects = {
            key: Subject(name=name)
            for key, name in [
                ("el", "Комп'ютерна електроніка"),
                ("ua", "Українська мова (за професійним спрямуванням)"),
                ("web", "Технології WEB-дизайну"),
                ("en", "Іноземна мова (за професійним спрямуванням)"),
                ("sch", "Комп'ютерна схемотехніка та архітектура комп'ютерів"),
                ("pe", "Фізичне виховання"),
                ("phil", LONG_SUBJECT),
                ("math", "Вища математика"),
                ("num", "Програмування мікроконтролерів"),
                ("den", "Бази даних"),
            ]
        }
        s.add_all(subjects.values())

        groups = {
            "85": Group(name="85", faculty_id=ki.id, year_of_admission=2024),
            "86": Group(name="86", faculty_id=ki.id, year_of_admission=2024),
            "92": Group(name="92", faculty_id=ki.id, year_of_admission=2026),
            "75": Group(name="75", faculty_id=ki.id, year_of_admission=2023),
        }
        s.add_all(groups.values())
        await s.flush()

        for number, start, end in [
            (1, time(9, 0), time(10, 20)),
            (2, time(10, 40), time(12, 0)),
            (3, time(12, 30), time(13, 50)),
            (4, time(14, 0), time(15, 20)),
        ]:
            s.add(BellSchedule(lesson_number=number, start_time=start, end_time=end, is_active=True))

        def lesson(group, day, number, subject, teacher, *, week="both", second=None, room=None):
            s.add(
                Schedule(
                    group_id=groups[group].id,
                    day_of_week=day,
                    lesson_number=number,
                    subject_id=subjects[subject].id,
                    teacher_id=teachers[teacher].id if teacher else None,
                    second_teacher_id=teachers[second].id if second else None,
                    week_type=week,
                    room_override=room,
                    is_active=True,
                )
            )

        # Група 85: понеділок–пʼятниця (day_of_week 1..5), max 4 пари.
        lesson("85", 1, 2, "el", "kov")
        lesson("85", 1, 3, "ua", "shev")
        lesson("85", 1, 4, "num", "kov", week="numerator")
        lesson("85", 1, 4, "den", "bond", week="denominator")
        lesson("85", 2, 1, "el", "kov")
        lesson("85", 2, 2, "pe", "lys", room="Спортивний комплекс")
        lesson("85", 2, 3, "pe", "lys", room="Спортивний комплекс")
        lesson("85", 2, 4, "web", "bond")
        lesson("85", 3, 1, "en", "mel", second="dovg")
        lesson("85", 3, 2, "sch", "krav", room=LONG_ROOM)
        lesson("85", 3, 3, "web", "bond")
        lesson("85", 4, 1, "web", "bond")
        lesson("85", 4, 2, "phil", "dovg")
        lesson("85", 4, 3, "ua", "shev")
        lesson("85", 5, 2, "el", "kov")
        lesson("85", 5, 3, "math", "krav")

        # Група 86: інший набір, щоб перемикання групи було помітним.
        lesson("86", 1, 1, "math", "krav")
        lesson("86", 2, 1, "ua", "shev")
        lesson("86", 3, 2, "phil", "dovg")
        lesson("86", 4, 1, "en", "mel")
        lesson("86", 5, 1, "web", "bond")

        lesson("92", 1, 1, "pe", "lys", room="Спортивний комплекс")
        lesson("75", 1, 1, "sch", "krav")

        await s.commit()
    await engine.dispose()


if __name__ == "__main__":
    target = Path(sys.argv[1] if len(sys.argv) > 1 else "e2e.sqlite3").resolve()
    asyncio.run(seed(target))
    print(f"seeded {target}")
