"""Transaction locking helpers for schedule versions."""
import os

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

SCHEDULE_WRITE_LOCK_KEY = 424243


def lock_timeout_ms() -> int:
    """Скільки чекати на блокування запису розкладу (DB_LOCK_TIMEOUT_SECONDS, типово 20 с).

    Роутер Heroku обриває запит через 30 с. Без межі запит, що чекає на блокування,
    продовжував би тримати з'єднання з пулу (а пул лише 3+4) вже після того, як
    клієнт отримав помилку. 0 вимикає межу (стара поведінка: чекати без кінця).
    """
    try:
        seconds = float(os.environ.get("DB_LOCK_TIMEOUT_SECONDS", "20"))
    except ValueError:
        seconds = 20.0
    return max(0, int(seconds * 1000))


async def lock_versions(db: AsyncSession) -> None:
    """Acquire an advisory transaction lock on PostgreSQL for schedule-version writes.

    `SET LOCAL` діє лише до кінця поточної транзакції, тому сумісний із пулером
    транзакцій (PgBouncer/Neon pooler). Якщо блокування не вдалося взяти вчасно,
    PostgreSQL кидає LockNotAvailable (SQLSTATE 55P03), а застосунок відповідає 503.
    """
    if db.get_bind().dialect.name == "postgresql":
        timeout = lock_timeout_ms()
        await db.execute(text(f"SET LOCAL lock_timeout = {timeout}"))
        await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": SCHEDULE_WRITE_LOCK_KEY})
