"""Add ON DELETE SET NULL for user/schedule FKs from audit

Revision ID: 20261127_audit_fk_ondelete_fixes
Revises: 20261117_audit_missing_indexes
Create Date: 2026-11-27
"""
from alembic import op

revision = "20261127_audit_fk_ondelete_fixes"
down_revision = "20261117_audit_missing_indexes"
branch_labels = None
depends_on = None


def _replace_fk_pg(table: str, column: str, ref_table: str, ondelete: str | None) -> None:
    ondelete_sql = f"ON DELETE {ondelete}" if ondelete else ""
    op.execute(f"""
        DO $$
        DECLARE
            fk_name text;
        BEGIN
            SELECT con.conname INTO fk_name
            FROM pg_constraint con
            JOIN pg_class rel ON rel.oid = con.conrelid
            JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
            WHERE rel.relname = '{table}'
              AND att.attname = '{column}'
              AND con.contype = 'f'
            LIMIT 1;
            IF fk_name IS NOT NULL THEN
                EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', '{table}', fk_name);
            END IF;
            EXECUTE format(
                'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I(id) %s',
                '{table}',
                '{table}_{column}_fkey',
                '{column}',
                '{ref_table}',
                '{ondelete_sql}'
            );
        END $$;
    """)


def upgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        _replace_fk_pg("feedback", "user_id", "users", "SET NULL")
        _replace_fk_pg("schedule_publications", "actor_id", "users", "SET NULL")
        _replace_fk_pg("schedule_override", "schedule_id", "schedule", "SET NULL")


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        _replace_fk_pg("schedule_override", "schedule_id", "schedule", None)
        _replace_fk_pg("schedule_publications", "actor_id", "users", None)
        _replace_fk_pg("feedback", "user_id", "users", None)
