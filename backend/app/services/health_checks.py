"""Перевірки готовності (/api/health/ready): БД, міграції, синк Classroom, імпорт, генерація.

Публічна відповідь містить лише стани й час, без текстів помилок, токенів чи імен.
"""
from __future__ import annotations

import asyncio
import json
import os
import time
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Setting
from app.models.entities import ClassroomCredential, ClassroomGroupBinding, ScheduleDraft

DB_TIMEOUT_SECONDS = float(os.environ.get("HEALTH_DB_TIMEOUT_SECONDS", "3"))
CACHE_SECONDS = float(os.environ.get("HEALTH_READY_CACHE_SECONDS", "10"))
GENERATION_STUCK_MINUTES = 30

_cache: tuple[float, dict[str, Any], int] | None = None


def classroom_stale_after() -> timedelta:
    # Уночі синк спить до 4 год за цикл, тож типовий поріг — 6 год.
    try:
        hours = float(os.environ.get("CLASSROOM_STALE_HOURS", "6"))
    except ValueError:
        hours = 6.0
    return timedelta(hours=hours)


def db_size_limit_bytes() -> int | None:
    raw = os.environ.get("DB_SIZE_LIMIT_MB", "").strip()
    try:
        return int(float(raw) * 1024 * 1024) if raw else None
    except ValueError:
        return None


@lru_cache(maxsize=1)
def _script_info() -> tuple[tuple[str, ...], frozenset[str]]:
    """(голови, усі відомі ревізії) Alembic із файлів міграцій, що лежать поруч із кодом."""
    try:
        from alembic.config import Config
        from alembic.script import ScriptDirectory

        ini = Path(__file__).resolve().parents[2] / "alembic.ini"
        if not ini.exists():
            return (), frozenset()
        cfg = Config(str(ini))
        cfg.set_main_option("script_location", str(ini.parent / "alembic"))
        script = ScriptDirectory.from_config(cfg)
        known = frozenset(rev.revision for rev in script.walk_revisions())
        return tuple(sorted(script.get_heads())), known
    except Exception:
        return (), frozenset()


def expected_heads() -> tuple[str, ...]:
    return _script_info()[0]


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _iso(value: datetime | None) -> str | None:
    value = _utc(value)
    return value.isoformat() if value else None


async def _check_database(db: AsyncSession) -> dict[str, Any]:
    started = time.perf_counter()
    async with asyncio.timeout(DB_TIMEOUT_SECONDS):
        await db.execute(text("SELECT 1"))
    return {"status": "ok", "latency_ms": round((time.perf_counter() - started) * 1000, 1)}


async def _check_migrations(db: AsyncSession) -> dict[str, Any]:
    heads = expected_heads()
    try:
        rows = (await db.execute(text("SELECT version_num FROM alembic_version"))).scalars().all()
    except Exception:
        await db.rollback()
        # SQLite/тести без Alembic: таблиці версій немає — це не збій.
        return {"status": "unknown", "expected": list(heads)}
    current = sorted(rows)
    if not heads:
        return {"status": "unknown", "current": current}
    if tuple(current) == heads:
        status = "ok"
    elif any(rev not in _script_info()[1] for rev in current):
        # БД новіша за код: нормально кілька секунд під час релізу (міграція вже
        # пройшла, старий процес ще працює). Сайт працює, тому лише degraded.
        status = "ahead"
    else:
        # Код новіший за БД: міграція не застосувалась або впала.
        status = "behind"
    return {"status": status, "current": current, "expected": list(heads)}


async def _check_classroom(db: AsyncSession, now: datetime) -> dict[str, Any]:
    cred_last = await db.scalar(
        select(func.max(ClassroomCredential.last_synced_at)).where(ClassroomCredential.is_active.is_(True))
    )
    binding_last = await db.scalar(
        select(func.max(ClassroomGroupBinding.last_synced_at)).where(ClassroomGroupBinding.is_active.is_(True))
    )
    active = await db.scalar(
        select(func.count()).select_from(ClassroomCredential).where(ClassroomCredential.is_active.is_(True))
    ) or 0
    failing = await db.scalar(
        select(func.count()).select_from(ClassroomCredential).where(
            ClassroomCredential.is_active.is_(True), ClassroomCredential.last_error.is_not(None)
        )
    ) or 0
    heartbeat_row = await db.get(Setting, "classroom_auto_sync_heartbeat")
    cycle: dict[str, Any] = {}
    if heartbeat_row and heartbeat_row.value:
        try:
            hb = json.loads(heartbeat_row.value)
            cycle = {
                "last_cycle_finished_at": hb.get("last_finished_at"),
                "next_run_at": hb.get("next_run_at"),
                "last_cycle_errors": len(hb.get("errors") or []),
            }
        except ValueError:
            cycle = {}

    last = max((v for v in (_utc(cred_last), _utc(binding_last)) if v), default=None)
    if last is None and not active:
        return {"status": "not_configured", **cycle}
    age = (now - last) if last else None
    stale = age is None or age > classroom_stale_after()
    return {
        "status": "stale" if stale else "ok",
        "last_success_at": _iso(last),
        "age_minutes": round(age.total_seconds() / 60, 1) if age else None,
        "active_accounts": active,
        "accounts_with_errors": failing,
        **cycle,
    }


async def _check_import(db: AsyncSession) -> dict[str, Any]:
    row = await db.get(Setting, "import_last_check_status")
    if not row or not row.value:
        return {"status": "unknown"}
    try:
        data = json.loads(row.value)
    except ValueError:
        return {"status": "unknown"}
    last_status = data.get("status")
    return {
        "status": "error" if last_status == "error" else "ok",
        "last_status": last_status,
        "checked_at": data.get("checked_at"),
    }


async def _check_generation(db: AsyncSession, now: datetime) -> dict[str, Any]:
    drafts = (await db.execute(
        select(ScheduleDraft.id, ScheduleDraft.data, ScheduleDraft.created_at).where(ScheduleDraft.status == "GENERATING")
    )).all()
    stuck = 0
    for _id, data, created_at in drafts:
        started_raw = ((data or {}).get("generation") or {}).get("started_at") if isinstance(data, dict) else None
        started = None
        if isinstance(started_raw, str):
            try:
                started = _utc(datetime.fromisoformat(started_raw.replace("Z", "+00:00")))
            except ValueError:
                started = None
        started = started or _utc(created_at)
        if started and now - started > timedelta(minutes=GENERATION_STUCK_MINUTES):
            stuck += 1
    return {"status": "stuck" if stuck else "ok", "running": len(drafts), "stuck": stuck}


async def _check_storage(db: AsyncSession) -> dict[str, Any]:
    if db.get_bind().dialect.name != "postgresql":
        return {"status": "unknown"}
    size = await db.scalar(text("SELECT pg_database_size(current_database())"))
    result: dict[str, Any] = {"status": "ok", "size_mb": round((size or 0) / 1024 / 1024, 1)}
    limit = db_size_limit_bytes()
    if limit:
        used = (size or 0) / limit
        result["used_percent"] = round(used * 100, 1)
        result["status"] = "full" if used >= 0.95 else "warning" if used >= 0.8 else "ok"
    return result


def _pool_status() -> dict[str, Any]:
    try:
        from app.database import engine

        pool = engine.sync_engine.pool
        return {"in_use": pool.checkedout(), "size": pool.size(), "overflow": pool.overflow()}
    except Exception:
        return {}


async def readiness(db: AsyncSession, use_cache: bool = True) -> tuple[dict[str, Any], int]:
    """Повертає (тіло, HTTP-статус). 503 — лише коли БД недоступна або схема не та."""
    global _cache
    now_mono = time.monotonic()
    if use_cache and _cache and now_mono - _cache[0] < CACHE_SECONDS:
        return _cache[1], _cache[2]

    now = datetime.now(timezone.utc)
    checks: dict[str, Any] = {}
    try:
        checks["database"] = await _check_database(db)
    except Exception as exc:
        checks["database"] = {"status": "fail", "error": type(exc).__name__}
        body = {"status": "fail", "checked_at": now.isoformat(), "checks": checks}
        _cache = (now_mono, body, 503)
        return body, 503

    checks["migrations"] = await _check_migrations(db)
    for name, check in (
        ("classroom", lambda: _check_classroom(db, now)),
        ("import", lambda: _check_import(db)),
        ("generation", lambda: _check_generation(db, now)),
        ("storage", lambda: _check_storage(db)),
    ):
        try:
            checks[name] = await check()
        except Exception as exc:
            await db.rollback()
            checks[name] = {"status": "error", "error": type(exc).__name__}
    checks["pool"] = _pool_status()

    if checks["migrations"]["status"] == "behind":
        overall, code = "fail", 503
    elif checks["migrations"]["status"] == "ahead" or any(
            checks[k].get("status") in ("stale", "error", "stuck", "warning", "full")
            for k in ("classroom", "import", "generation", "storage")):
        overall, code = "degraded", 200
    else:
        overall, code = "ok", 200
    body = {"status": overall, "checked_at": now.isoformat(), "checks": checks}
    _cache = (now_mono, body, code)
    return body, code


def reset_cache() -> None:
    global _cache
    _cache = None
