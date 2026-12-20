"""DB audit (Dec 2026): roster uniqueness, edit-history index, duplicate indexes.

- group_students: дублікати (group_id, classroom_user_id) прибираються (лишається
  найновіший рядок), після чого додається обмеження uq_group_student_uid, яке
  модель уже мала, а продакшн-схема — ні. Без нього два одночасні синки однієї
  групи могли вставити того самого студента двічі.
- dated_edits: індекс (group_id, date, number, id) для «останньої правки клітинки»
  у /api/health/edits і для перевірок при відкаті.
- Прибираються два точні дублікати індексів (зайвий запис при кожному INSERT/UPDATE):
  ix_classroom_group_bindings_group_id (дублює classroom_group_bindings_group_id_key)
  і ix_events_group_date (дублює ix_schedule_events_group_date).

Downgrade повертає індекси й знімає обмеження. Видалені дублікати студентів не
відновлюються: це кеш списку з Classroom, наступний синк заповнить його знову.

Revision ID: 20261220_db_audit_hardening
Revises: 20261213_dated_edits
Create Date: 2026-12-20
"""
from alembic import op

revision = "20261220_db_audit_hardening"
down_revision = "20261213_dated_edits"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        # SQLite (тести, локальна розробка) отримує схему з моделей через create_all.
        op.execute("CREATE INDEX IF NOT EXISTS ix_dated_edits_cell ON dated_edits (group_id, date, number, id)")
        return

    # Короткий lock_timeout: якщо таблицю тримає довга транзакція, реліз упаде
    # швидко й безпечно, а не повисне, блокуючи сайт.
    op.execute("SET LOCAL lock_timeout = '10s'")

    op.execute("""
        DELETE FROM group_students older
        USING group_students newer
        WHERE older.group_id = newer.group_id
          AND older.classroom_user_id = newer.classroom_user_id
          AND older.id < newer.id
    """)
    op.execute("""
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'uq_group_student_uid'
                  AND conrelid = 'group_students'::regclass
            ) THEN
                ALTER TABLE group_students
                    ADD CONSTRAINT uq_group_student_uid UNIQUE (group_id, classroom_user_id);
            END IF;
        END $$;
    """)

    op.execute("CREATE INDEX IF NOT EXISTS ix_dated_edits_cell ON dated_edits (group_id, date, number, id)")

    op.execute("DROP INDEX IF EXISTS ix_classroom_group_bindings_group_id")
    op.execute("DROP INDEX IF EXISTS ix_events_group_date")


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        op.execute("DROP INDEX IF EXISTS ix_dated_edits_cell")
        return

    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("CREATE INDEX IF NOT EXISTS ix_events_group_date ON schedule_events (group_id, event_date)")
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_classroom_group_bindings_group_id "
        "ON classroom_group_bindings (group_id)"
    )
    op.execute("DROP INDEX IF EXISTS ix_dated_edits_cell")
    op.execute("ALTER TABLE group_students DROP CONSTRAINT IF EXISTS uq_group_student_uid")
