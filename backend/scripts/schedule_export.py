"""Логічний експорт розкладу й налаштувань у JSON, відновлення і перевірка відновлення (restore drill).

Навіщо поруч із db_backup.py (повний pg_dump):
- файл читається людиною й не залежить від версії PostgreSQL;
- можна відновити лише розклад і налаштування, не чіпаючи акаунти, токени Classroom,
  push-підписки та паролі (їх в експорті немає взагалі);
- кожна таблиця має SHA-256 вмісту, тож перевірка відновлення порівнює дані, а не лише кількість рядків.

Команди (з каталогу backend/, БД береться з DATABASE_URL, якщо не вказано --url):

    python -m scripts.schedule_export export --dir /data/exports --keep 14
    python -m scripts.schedule_export verify FILE --scratch-url postgresql+psycopg://.../empty_db
    python -m scripts.schedule_export restore FILE --url postgresql+psycopg://... --yes-replace-schedule

verify: накочує всі міграції на ПОРОЖНЮ базу (--scratch-url), відновлює туди файл і звіряє
контрольні суми кожної таблиці. Продакшн-базу verify не чіпає.

restore: одна транзакція. Таблиці розкладу (REPLACE_TABLES) очищаються й заповнюються з файлу;
довідники й налаштування (UPSERT_TABLES) лише оновлюються/додаються, нічого не видаляється.
Будь-яка помилка — повний відкат, база лишається як була.
"""
from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import date, datetime, time, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import JSON, create_engine, delete, inspect, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import Base, normalize_database_url  # noqa: E402
from app import models  # noqa: E402,F401  (реєструє всі моделі в metadata)

FORMAT = "college-schedule-export/1"

# Таблиці, які під час restore очищаються й заповнюються з файлу (дані розкладу).
REPLACE_TABLES = (
    "academic_terms", "term_course_schedules", "schedule_versions", "bell_schedule",
    "schedule", "schedule_override", "schedule_periods", "schedule_period_groups",
    "schedule_period_slots", "curriculums", "teacher_constraints", "schedule_drafts",
    "schedule_slots", "schedule_publications", "schedule_publication_snapshots",
    "imported_schedule_changes", "schedule_events", "lesson_occurrence_notes",
    "lesson_note_revisions", "dated_edits", "entity_aliases",
)
# Таблиці, з яких restore нічого не видаляє (на них посилаються акаунти, токени, студенти).
UPSERT_TABLES = ("faculties", "teachers", "subjects", "groups", "settings")
# Ключі налаштувань, які не експортуються без --include-secrets (PIN викладачів тощо).
SECRET_SETTING = re.compile(r"pin|secret|token|password|passwd|api_key|private", re.I)


# --- серіалізація -------------------------------------------------------------------

def _encode(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return base64.b64encode(bytes(value)).decode("ascii")
    return value


def _decode(column, value: Any) -> Any:
    if value is None or isinstance(column.type, JSON):
        return value
    try:
        py = column.type.python_type
    except NotImplementedError:
        return value
    if py is datetime and isinstance(value, str):
        return datetime.fromisoformat(value)
    if py is date and isinstance(value, str):
        return date.fromisoformat(value)
    if py is time and isinstance(value, str):
        return time.fromisoformat(value)
    if py is Decimal and isinstance(value, str):
        return Decimal(value)
    return value


def _canonical(rows: list[list[Any]]) -> bytes:
    return json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")


def user_ref_columns(table) -> set[str]:
    """Колонки-посилання на users.id: користувачів в експорті немає, тож під час
    відновлення ці посилання обнуляються, якщо такого користувача в цільовій БД нема."""
    return {fk.parent.name for fk in table.foreign_keys if fk.column.table.name == "users"}


def backup_tables():
    wanted = set(REPLACE_TABLES) | set(UPSERT_TABLES)
    tables = [t for t in Base.metadata.sorted_tables if t.name in wanted]
    missing = wanted - {t.name for t in tables}
    if missing:
        raise SystemExit(f"Невідомі таблиці в конфігурації експорту: {sorted(missing)}")
    return tables


def _engine(url: str):
    url = normalize_database_url(url).replace("+aiosqlite", "")
    if not url.startswith("postgresql"):
        raise SystemExit("Потрібна PostgreSQL-база (postgresql://...).")
    return create_engine(url, future=True)


def _order_by(table):
    return list(table.primary_key.columns) or list(table.columns)


def read_table(conn, table, include_secrets: bool) -> tuple[list[str], list[list[Any]]]:
    columns = [c.name for c in table.columns]
    stmt = select(*table.columns).order_by(*_order_by(table))
    rows = [[_encode(v) for v in row] for row in conn.execute(stmt)]
    if table.name == "settings" and not include_secrets:
        key_idx = columns.index("key")
        rows = [r for r in rows if not SECRET_SETTING.search(str(r[key_idx]))]
    return columns, rows


def table_checksum(table, columns: list[str], rows: list[list[Any]]) -> str:
    skip = user_ref_columns(table)
    keep = [i for i, name in enumerate(columns) if name not in skip]
    return hashlib.sha256(_canonical([[row[i] for i in keep] for row in rows])).hexdigest()


def current_revision(conn) -> list[str]:
    try:
        return sorted(conn.execute(text("SELECT version_num FROM alembic_version")).scalars().all())
    except Exception:
        return []


# --- export -------------------------------------------------------------------------

def export(url: str, include_secrets: bool = False) -> dict:
    engine = _engine(url)
    payload: dict[str, Any] = {
        "format": FORMAT,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "include_secrets": include_secrets,
        "tables": {},
    }
    with engine.connect() as conn:
        # Один знімок для всіх таблиць: експорт узгоджений, навіть якщо сайт пише паралельно.
        conn.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"))
        conn.execute(text("SET LOCAL TimeZone = 'UTC'"))
        payload["alembic_revision"] = current_revision(conn)
        for table in backup_tables():
            columns, rows = read_table(conn, table, include_secrets)
            payload["tables"][table.name] = {
                "columns": columns,
                "rows": rows,
                "count": len(rows),
                "sha256": table_checksum(table, columns, rows),
            }
        conn.rollback()
    engine.dispose()
    return payload


def write_export(payload: dict, directory: Path, keep: int | None = None) -> Path:
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    final = directory / f"schedule-export-{stamp}.json.gz"
    fd, tmp = tempfile.mkstemp(dir=directory, suffix=".partial")
    try:
        with os.fdopen(fd, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as gz:
            gz.write(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
        os.chmod(tmp, 0o600)
        os.replace(tmp, final)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    if keep:
        prune(directory, keep)
    return final


def prune(directory: Path, keep: int) -> list[Path]:
    files = sorted(directory.glob("schedule-export-*.json.gz"))
    removed = files[:-keep] if keep > 0 else []
    for path in removed:
        path.unlink()
    return removed


def load(path: Path) -> dict:
    with gzip.open(path, "rb") as fh:
        payload = json.loads(fh.read().decode("utf-8"))
    if payload.get("format") != FORMAT:
        raise SystemExit(f"Невідомий формат файлу: {payload.get('format')!r}")
    for name, data in payload["tables"].items():
        table = Base.metadata.tables[name]
        if table_checksum(table, data["columns"], data["rows"]) != data["sha256"]:
            raise SystemExit(f"Файл пошкоджено: контрольна сума таблиці {name} не збігається.")
    return payload


# --- restore ------------------------------------------------------------------------

def restore(url: str, payload: dict, allow_revision_mismatch: bool = False) -> dict[str, int]:
    """Відновлює файл у базу однією транзакцією. Повертає кількість рядків на таблицю."""
    engine = _engine(url)
    tables = backup_tables()
    restored: dict[str, int] = {}
    with engine.begin() as conn:
        conn.execute(text("SET LOCAL lock_timeout = '10s'"))
        conn.execute(text("SET LOCAL TimeZone = 'UTC'"))
        target_rev = current_revision(conn)
        if target_rev != payload.get("alembic_revision") and not allow_revision_mismatch:
            raise SystemExit(
                f"Схема цільової БД ({target_rev}) відрізняється від схеми експорту "
                f"({payload.get('alembic_revision')}). Спершу `alembic upgrade`/`downgrade` до тієї ж ревізії "
                "або запустіть із --allow-revision-mismatch."
            )
        existing_users = set(conn.execute(text("SELECT id FROM users")).scalars().all())

        for table in reversed(tables):
            if table.name in REPLACE_TABLES:
                conn.execute(delete(table))

        for table in tables:
            data = payload["tables"].get(table.name)
            if not data:
                continue
            cols = {c.name: c for c in table.columns}
            user_refs = user_ref_columns(table)
            records = []
            for row in data["rows"]:
                rec = {}
                for name, value in zip(data["columns"], row):
                    if name not in cols:
                        continue  # колонку прибрала новіша міграція
                    if name in user_refs and value is not None and value not in existing_users:
                        value = None
                    rec[name] = _decode(cols[name], value)
                records.append(rec)
            if records:
                if table.name in UPSERT_TABLES:
                    pk = [c.name for c in table.primary_key.columns]
                    for chunk in _chunks(records, 500):
                        stmt = pg_insert(table).values(chunk)
                        update_cols = {k: stmt.excluded[k] for k in chunk[0] if k not in pk}
                        stmt = stmt.on_conflict_do_update(index_elements=pk, set_=update_cols) if update_cols \
                            else stmt.on_conflict_do_nothing(index_elements=pk)
                        conn.execute(stmt)
                else:
                    for chunk in _chunks(records, 500):
                        conn.execute(table.insert(), chunk)
            restored[table.name] = len(records)
            _reset_sequence(conn, table)
    engine.dispose()
    return restored


def _chunks(items: list, size: int):
    for i in range(0, len(items), size):
        yield items[i:i + size]


def _reset_sequence(conn, table) -> None:
    pk = list(table.primary_key.columns)
    if len(pk) != 1:
        return
    try:
        if pk[0].type.python_type is not int:
            return
    except NotImplementedError:
        return
    seq = conn.execute(text("SELECT pg_get_serial_sequence(:t, :c)"), {"t": table.name, "c": pk[0].name}).scalar()
    if seq:
        conn.execute(text(
            f'SELECT setval(:seq, COALESCE((SELECT MAX("{pk[0].name}") FROM "{table.name}"), 0) + 1, false)'
        ), {"seq": seq})


# --- verify (restore drill) ---------------------------------------------------------

def checksums_from_db(url: str, include_secrets: bool) -> dict[str, str]:
    engine = _engine(url)
    result = {}
    with engine.connect() as conn:
        conn.execute(text("SET TimeZone = 'UTC'"))
        for table in backup_tables():
            columns, rows = read_table(conn, table, include_secrets)
            result[table.name] = table_checksum(table, columns, rows)
    engine.dispose()
    return result


def migrate(url: str, revision: str = "head") -> None:
    env = {**os.environ, "DATABASE_URL": url, "RUN_CRON": "false"}
    proc = subprocess.run([sys.executable, "-m", "alembic", "upgrade", revision], cwd=BACKEND_DIR, env=env,
                          capture_output=True, text=True, timeout=900)
    if proc.returncode != 0:
        raise SystemExit("Міграції на порожній базі не пройшли:\n" + proc.stderr[-3000:])


def verify(path: Path, scratch_url: str) -> dict[str, Any]:
    """Restore drill: порожня БД → міграції → відновлення → звірка контрольних сум."""
    payload = load(path)
    engine = _engine(scratch_url)
    with engine.connect() as conn:
        tables = inspect(conn).get_table_names()
    engine.dispose()
    if any(t != "alembic_version" for t in tables):
        raise SystemExit("verify працює лише з ПОРОЖНЬОЮ базою (--scratch-url). Продакшн не використовуйте.")
    revisions = payload.get("alembic_revision") or ["head"]
    migrate(scratch_url, revisions[0] if len(revisions) == 1 else "heads")
    restored = restore(scratch_url, payload)
    actual = checksums_from_db(scratch_url, payload.get("include_secrets", False))
    mismatched = [name for name, data in payload["tables"].items() if actual.get(name) != data["sha256"]]
    return {
        "ok": not mismatched,
        "tables": len(payload["tables"]),
        "rows": sum(restored.values()),
        "mismatched": mismatched,
    }


# --- CLI ----------------------------------------------------------------------------

def _url(arg: str | None) -> str:
    url = arg or os.environ.get("DATABASE_URL")
    if not url:
        raise SystemExit("Вкажіть --url або DATABASE_URL.")
    return url


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_exp = sub.add_parser("export", help="Зберегти розклад і налаштування в JSON.gz")
    p_exp.add_argument("--url")
    p_exp.add_argument("--dir", type=Path, default=Path("exports"))
    p_exp.add_argument("--keep", type=int, default=14, help="Скільки останніх файлів лишати (0 — усі)")
    p_exp.add_argument("--include-secrets", action="store_true", help="Додати PIN та інші секретні налаштування")

    p_ver = sub.add_parser("verify", help="Перевірити відновлення на порожній базі")
    p_ver.add_argument("file", type=Path)
    p_ver.add_argument("--scratch-url", required=True)

    p_res = sub.add_parser("restore", help="Відновити розклад і налаштування з файлу")
    p_res.add_argument("file", type=Path)
    p_res.add_argument("--url")
    p_res.add_argument("--yes-replace-schedule", action="store_true",
                       help="Підтвердження: таблиці розкладу в цільовій БД буде замінено")
    p_res.add_argument("--allow-revision-mismatch", action="store_true")

    args = parser.parse_args(argv)
    if args.cmd == "export":
        payload = export(_url(args.url), include_secrets=args.include_secrets)
        path = write_export(payload, args.dir, keep=args.keep)
        total = sum(t["count"] for t in payload["tables"].values())
        print(f"Експорт: {path.name} · таблиць {len(payload['tables'])} · рядків {total}")
        return 0
    if args.cmd == "verify":
        report = verify(args.file, args.scratch_url)
        print(json.dumps(report, ensure_ascii=False))
        return 0 if report["ok"] else 1
    if args.cmd == "restore":
        if not args.yes_replace_schedule:
            raise SystemExit("Додайте --yes-replace-schedule: таблиці розкладу в цільовій БД буде замінено вмістом файлу.")
        payload = load(args.file)
        restored = restore(_url(args.url), payload, allow_revision_mismatch=args.allow_revision_mismatch)
        print(f"Відновлено рядків: {sum(restored.values())} у {len(restored)} таблицях")
        return 0
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
