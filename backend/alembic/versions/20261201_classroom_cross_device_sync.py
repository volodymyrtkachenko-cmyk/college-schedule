"""Add personal_cache_json, personal_cache_at, client_state_json to classroom_credentials

Revision ID: 20261201_classroom_cross_device_sync
Revises: 20261127_audit_fk_ondelete_fixes
Create Date: 2026-12-01
"""
from alembic import op
import sqlalchemy as sa

revision = "20261201_classroom_cross_device_sync"
down_revision = "20261127_audit_fk_ondelete_fixes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "classroom_credentials",
        sa.Column("personal_cache_json", sa.Text(), nullable=True),
    )
    op.add_column(
        "classroom_credentials",
        sa.Column("personal_cache_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "classroom_credentials",
        sa.Column("client_state_json", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("classroom_credentials", "client_state_json")
    op.drop_column("classroom_credentials", "personal_cache_at")
    op.drop_column("classroom_credentials", "personal_cache_json")
