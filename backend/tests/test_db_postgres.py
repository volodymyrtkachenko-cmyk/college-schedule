"""Перевірки на справжньому PostgreSQL (TEST_POSTGRES_URL, база з назвою *_test).

Кожен тест створює окрему тимчасову базу, накочує на неї всі міграції й видаляє її
наприкінці. Продакшн-базу ці тести не чіпають: без TEST_POSTGRES_URL вони пропускаються.
"""
import asyncio
import gzip
import json
import os
import subprocess
import sys
import uuid

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.observability import is_db_busy_error
from app.database import Base
from app.services.versions import SCHEDULE_WRITE_LOCK_KEY, lock_versions
from scripts import schedule_export

AUDIT_REVISION = "20261220_db_audit_hardening"
PREVIOUS_REVISION = "20261213_dated_edits"


def _base_url():
    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("TEST_POSTGRES_URL is required for real PostgreSQL verification")
    assert make_url(url).database.endswith("_test"), "Never run these tests on production/neondb"
    return url


@pytest.fixture
def fresh_db():
    """Фабрика тимчасових баз: повертає URL нової порожньої бази."""
    base = _base_url()
    admin = create_engine(base, isolation_level="AUTOCOMMIT", poolclass=NullPool)
    created = []

    def make(migrate_to: str | None = "head"):
        name = f"{make_url(base).database}_{uuid.uuid4().hex[:10]}"
        try:
            with admin.connect() as conn:
                conn.exec_driver_sql(f'CREATE DATABASE "{name}"')
        except Exception as exc:  # немає права CREATEDB
            pytest.skip(f"cannot create scratch database: {type(exc).__name__}")
        created.append(name)
        url = make_url(base).set(database=name).render_as_string(hide_password=False)
        if migrate_to:
            schedule_export.migrate(url, migrate_to)
        return url

    yield make
    with admin.connect() as conn:
        for name in created:
            conn.exec_driver_sql(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    admin.dispose()


def _sync(url):
    return create_engine(url, poolclass=NullPool)


def _alembic(url, *args):
    subprocess.run([sys.executable, "-m", "alembic", *args], cwd=schedule_export.BACKEND_DIR,
                   env={**os.environ, "DATABASE_URL": url}, check=True, capture_output=True, timeout=300)


# --- міграції ---------------------------------------------------------------------------

def test_migrated_schema_matches_models(fresh_db):
    """Після `alembic upgrade head` схема збігається з моделями (раніше — 43 розбіжності)."""
    engine = _sync(fresh_db())
    with engine.connect() as conn:
        diff = compare_metadata(MigrationContext.configure(conn), Base.metadata)
    engine.dispose()
    assert diff == []


def _indexes(conn, table):
    return {i["name"] for i in inspect(conn).get_indexes(table)}


def test_audit_migration_dedups_roster_and_roundtrips(fresh_db):
    url = fresh_db(PREVIOUS_REVISION)
    engine = _sync(url)
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO groups (id, name, is_active, updated_at) VALUES (1, 'КІ', true, now())"))
        conn.execute(text("""
            INSERT INTO group_students (id, group_id, classroom_user_id, full_name, email) VALUES
              (1, 1, 'u1', 'Старий запис', 'old@kre.dp.ua'),
              (2, 1, 'u1', 'Новий запис', 'new@kre.dp.ua'),
              (3, 1, 'u2', 'Інший студент', NULL)
        """))

    schedule_export.migrate(url, AUDIT_REVISION)
    with engine.connect() as conn:
        rows = conn.execute(text("SELECT id, classroom_user_id, full_name FROM group_students ORDER BY id")).all()
        assert [tuple(r) for r in rows] == [(2, "u1", "Новий запис"), (3, "u2", "Інший студент")]
        assert "ix_dated_edits_cell" in _indexes(conn, "dated_edits")
        assert "ix_events_group_date" not in _indexes(conn, "schedule_events")
        assert "ix_classroom_group_bindings_group_id" not in _indexes(conn, "classroom_group_bindings")
    with pytest.raises(IntegrityError):
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO group_students (group_id, classroom_user_id, full_name) VALUES (1, 'u2', 'Дубль')"))

    _alembic(url, "downgrade", PREVIOUS_REVISION)
    with engine.connect() as conn:
        assert "ix_dated_edits_cell" not in _indexes(conn, "dated_edits")
        assert "ix_events_group_date" in _indexes(conn, "schedule_events")
        assert "ix_classroom_group_bindings_group_id" in _indexes(conn, "classroom_group_bindings")
        assert not any(c["name"] == "uq_group_student_uid" for c in inspect(conn).get_unique_constraints("group_students"))
    schedule_export.migrate(url, "head")
    with engine.connect() as conn:
        diff = compare_metadata(MigrationContext.configure(conn), Base.metadata)
    engine.dispose()
    assert diff == []


def test_dated_edits_cell_lookup_uses_index(fresh_db):
    engine = _sync(fresh_db())
    with engine.begin() as conn:
        conn.execute(text("""
            INSERT INTO dated_edits (operation, action, actor, created, group_id, date, number, snapshot, reversible)
            SELECT md5(g::text), 'edit', 'admin', now(), g % 25 + 1, DATE '2026-09-01' + g % 110, g % 4 + 1,
                   '{"before": null, "after": null}', true
            FROM generate_series(1, 20000) g
        """))
        conn.execute(text("ANALYZE dated_edits"))
    with engine.connect() as conn:
        plan = "\n".join(conn.execute(text("""
            EXPLAIN SELECT group_id, date, number, max(id) FROM dated_edits
            WHERE (group_id, date, number) IN ((3, DATE '2026-10-05', 2), (7, DATE '2026-11-11', 3))
            GROUP BY 1, 2, 3
        """)).scalars())
    engine.dispose()
    assert "ix_dated_edits_cell" in plan
    assert "Seq Scan" not in plan


# --- блокування -----------------------------------------------------------------------------

@pytest.mark.anyio
async def test_lock_versions_gives_up_instead_of_waiting_forever(fresh_db, monkeypatch):
    url = fresh_db()
    monkeypatch.setenv("DB_LOCK_TIMEOUT_SECONDS", "0.3")
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with engine.connect() as holder:
            await holder.begin()
            await holder.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": SCHEDULE_WRITE_LOCK_KEY})
            async with AsyncSession(engine) as waiting:
                started = asyncio.get_running_loop().time()
                with pytest.raises(DBAPIError) as exc:
                    await lock_versions(waiting)
                elapsed = asyncio.get_running_loop().time() - started
                assert is_db_busy_error(exc.value)
                assert elapsed < 5
                await waiting.rollback()
            await holder.rollback()
        async with AsyncSession(engine) as again:
            await lock_versions(again)  # після звільнення блокування береться одразу
            await again.commit()
    finally:
        await engine.dispose()


@pytest.fixture
def anyio_backend():
    return "asyncio"


# --- експорт / відновлення ------------------------------------------------------------------

def _seed(url):
    engine = _sync(url)
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO teachers (id, name) VALUES (1, 'Криволап В.В.'), (2, 'Шеремет Н.М.')"))
        conn.execute(text("INSERT INTO subjects (id, name) VALUES (1, 'Дискретна математика'), (2, 'Фізика')"))
        conn.execute(text("INSERT INTO groups (id, name, is_active, updated_at, curator_id) VALUES "
                          "(1, 'КІ-24-1', true, now(), 1), (2, 'РТ-23', true, now(), NULL)"))
        conn.execute(text("""
            INSERT INTO schedule (group_id, teacher_id, subject_id, day_of_week, lesson_number, week_type, is_active, is_replacement)
            SELECT 1 + g % 2, 1 + g % 2, 1 + g % 2, 1 + g % 5, 1 + g % 4, 'both', true, false FROM generate_series(0, 39) g
        """))
        conn.execute(text("INSERT INTO schedule_override (group_id, date, lesson_number, teacher_id, subject_id, room, cancelled) "
                          "VALUES (1, DATE '2026-12-21', 2, 2, 2, '201', false), (2, DATE '2026-12-22', 1, NULL, NULL, NULL, true)"))
        conn.execute(text("INSERT INTO settings (key, value, updated_at) VALUES "
                          "('teacher_pin', '4321', now()), ('import_last_check_status', '{\"status\": \"ok\"}', now())"))
    engine.dispose()


def _checksums(url):
    return schedule_export.checksums_from_db(url, include_secrets=False)


def test_export_then_restore_drill_on_empty_database(fresh_db, tmp_path):
    source = fresh_db()
    _seed(source)
    payload = schedule_export.export(source)
    path = schedule_export.write_export(payload, tmp_path, keep=5)
    assert oct(path.stat().st_mode & 0o777) == "0o600"

    raw = gzip.open(path).read().decode()
    assert "4321" not in raw, "PIN must not be exported without --include-secrets"
    assert "password_hash" not in raw and "refresh_token" not in raw

    report = schedule_export.verify(path, fresh_db(None))
    assert report == {"ok": True, "tables": len(payload["tables"]), "rows": report["rows"], "mismatched": []}
    assert report["rows"] >= 40 + 2 + 2 + 2 + 2


def test_verify_refuses_non_empty_database(fresh_db, tmp_path):
    source = fresh_db()
    _seed(source)
    path = schedule_export.write_export(schedule_export.export(source), tmp_path)
    with pytest.raises(SystemExit, match="ПОРОЖНЬОЮ"):
        schedule_export.verify(path, source)


def test_tampered_export_is_rejected(fresh_db, tmp_path):
    source = fresh_db()
    _seed(source)
    payload = schedule_export.export(source)
    payload["tables"]["schedule_override"]["rows"][0][-1] = 99  # змінили дані, не оновивши хеш
    path = tmp_path / "bad.json.gz"
    with gzip.open(path, "wb") as fh:
        fh.write(json.dumps(payload).encode())
    with pytest.raises(SystemExit, match="пошкоджено"):
        schedule_export.load(path)


def test_restore_repairs_damage_and_keeps_secrets(fresh_db, tmp_path):
    url = fresh_db()
    _seed(url)
    good = _checksums(url)
    path = schedule_export.write_export(schedule_export.export(url), tmp_path)

    engine = _sync(url)
    with engine.begin() as conn:  # «аварія»: частину розкладу стерто, заміну зіпсовано
        conn.execute(text("DELETE FROM schedule WHERE group_id = 2"))
        conn.execute(text("UPDATE schedule_override SET room = 'зіпсовано'"))
    assert _checksums(url) != good

    restored = schedule_export.restore(url, schedule_export.load(path))
    assert restored["schedule"] == 40
    assert _checksums(url) == good
    with engine.connect() as conn:
        # Секретні налаштування не входили в експорт і не мали зникнути після відновлення.
        assert conn.execute(text("SELECT value FROM settings WHERE key = 'teacher_pin'")).scalar() == "4321"
        # Послідовності зсунуто: нові записи не конфліктують із відновленими id.
        conn.execute(text("INSERT INTO schedule (group_id, teacher_id, subject_id, day_of_week, lesson_number, week_type, is_active, is_replacement) "
                          "VALUES (1, 1, 1, 1, 1, 'both', true, false)"))
    engine.dispose()


def test_failed_restore_leaves_database_untouched(fresh_db, tmp_path):
    url = fresh_db()
    _seed(url)
    before = _checksums(url)
    payload = schedule_export.export(url)
    # Остання за порядком таблиця з битим посиланням: restore впаде вже після DELETE.
    override = payload["tables"]["schedule_override"]
    gid = override["columns"].index("group_id")
    override["rows"][0][gid] = 999
    with pytest.raises(IntegrityError):
        schedule_export.restore(url, payload)
    assert _checksums(url) == before


def test_restore_refuses_other_schema_revision(fresh_db, tmp_path):
    url = fresh_db()
    payload = schedule_export.export(url)
    payload["alembic_revision"] = ["0001_initial"]
    with pytest.raises(SystemExit, match="відрізняється"):
        schedule_export.restore(url, payload)


def test_export_keeps_only_newest_files(tmp_path):
    for stamp in ("20261201T000000Z", "20261202T000000Z", "20261203T000000Z"):
        (tmp_path / f"schedule-export-{stamp}.json.gz").write_bytes(b"x")
    removed = schedule_export.prune(tmp_path, keep=2)
    assert [p.name for p in removed] == ["schedule-export-20261201T000000Z.json.gz"]
    assert len(list(tmp_path.iterdir())) == 2
