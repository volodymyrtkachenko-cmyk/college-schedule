"""Create a PostgreSQL public-schema archive and verify it in a disposable cluster."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import os
from pathlib import Path
import subprocess
import tempfile

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

# No credentials, service files or ambient database selection in restore commands.
DEBUG = False
ENV = {"PATH": os.environ["PATH"], "LC_ALL": "C", "PGCONNECT_TIMEOUT": "10"}


def run(*cmd, env=None, stdout_file=subprocess.DEVNULL):
    subprocess.run(cmd, env=env or ENV, check=True, timeout=1800,
                   stdout=stdout_file, stderr=None if DEBUG else subprocess.DEVNULL)


@contextmanager
def disposable():
    with tempfile.TemporaryDirectory(prefix="pg-", dir="/tmp") as root:
        data = str(Path(root) / "data")
        run("initdb", "-D", data, "-E", "UTF8", "-U", "restore", "--auth-local=trust", "--auth-host=reject")
        run("pg_ctl", "-D", data, "-l", str(Path(root) / "pg.log"),
            "-o", f"-k {root} -c listen_addresses='' -c unix_socket_permissions=0700", "-w", "start")
        try:
            yield dict(host=root, user="restore", dbname="postgres")
        finally:
            run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop")


def pg_env(connection):
    allowed = {"host", "port", "user", "dbname", "password", "sslmode", "sslrootcert",
               "sslcert", "sslkey", "connect_timeout", "channel_binding"}
    if connection.keys() - allowed or not connection.get("host") or not connection.get("dbname"):
        raise ValueError("Use a direct PostgreSQL connection with explicit host and database")
    return {**ENV, **{"PG" + ("DATABASE" if k == "dbname" else k.upper()): v for k, v in connection.items()}}


def counts(conn):
    """Кількість рядків і MD5 вмісту кожної таблиці.

    Раніше порівнювалась лише кількість рядків: відновлення з пошкодженими значеннями
    проходило перевірку. Тепер звіряється й вміст (рядки в канонічному порядку).
    """
    tables = conn.execute("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename").fetchall()
    if not tables:
        raise ValueError("Empty public schema")
    conn.execute("SET TimeZone = 'UTC'")
    return {name: tuple(conn.execute(sql.SQL(
        "SELECT count(*), md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), '')) FROM public.{} t"
    ).format(sql.Identifier(name))).fetchone()) for name, in tables}


def prune(directory, keep):
    """Лишає `keep` найновіших архівів (0 — не видаляти нічого)."""
    files = sorted(directory.glob("schedule-*.dump"))
    removed = files[:-keep] if keep > 0 else []
    for path in removed:
        path.unlink()
    return removed


def create_backup(directory, source, keep=0):
    env = pg_env(source)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    final = directory / f"schedule-{stamp}.dump"
    with tempfile.NamedTemporaryFile(dir=directory, suffix=".partial") as tmp:
        with psycopg.connect(**source, connect_timeout=10) as db:
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            snapshot = db.execute("SELECT pg_export_snapshot()").fetchone()[0]
            expected = counts(db)
            run("pg_dump", "-Fc", "--no-password", "--schema=public", "--no-owner",
                "--no-privileges", "--snapshot", snapshot, env=env, stdout_file=tmp)
        with disposable() as scratch:
            run("pg_restore", "--no-password", "--no-owner", "--no-privileges",
                "--clean", "--if-exists", "--exit-on-error", "-d", "postgres", tmp.name, env=pg_env(scratch))
            with psycopg.connect(**scratch) as db:
                if counts(db) != expected:
                    raise ValueError("Restore mismatch")
        os.link(tmp.name, final)
    removed = prune(directory, keep)
    print(f"Verified restore ({len(expected)} tables, rows and content) · {final.name}"
          + (f" · removed {len(removed)} old" if removed else ""))
    return final


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", type=Path, default=Path("/data/backups"))
    parser.add_argument("--self-test", action="store_true", help="Use only disposable clusters and mock data")
    parser.add_argument("--keep", type=int, default=14, help="How many newest archives to keep (0 = keep all)")
    args = parser.parse_args()
    # Never inherit libpq overrides (especially PGHOSTADDR) for the test cluster.
    for key in list(os.environ):
        if key.startswith("PG"):
            os.environ.pop(key)
    DEBUG = args.self_test
    try:
        if args.self_test:
            with disposable() as source, tempfile.TemporaryDirectory() as directory:
                with psycopg.connect(**source) as db:
                    db.execute("CREATE TABLE groups(id serial PRIMARY KEY, name text NOT NULL)")
                    db.execute("CREATE TABLE lessons(group_id int REFERENCES groups, title text)")
                    db.execute("INSERT INTO groups(name) VALUES ('Демо')")
                    db.execute("INSERT INTO lessons VALUES (1,'Алгебра'),(1,'Мова')")
                create_backup(Path(directory), source)
        else:
            url = os.environ.pop("DATABASE_URL").replace("postgresql+psycopg://", "postgresql://", 1)
            create_backup(args.dir, conninfo_to_dict(url), keep=args.keep)
    except Exception as exc:
        if args.self_test:
            raise
        raise SystemExit(f"Backup failed ({type(exc).__name__}). Check database access, PostgreSQL binaries and disk space.") from None
