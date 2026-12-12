"""Store encrypted browser subscriptions and deduplication state."""
from alembic import op
import sqlalchemy as sa

revision = "20261212_push_devices"
down_revision = "20261201_classroom_cross_device_sync"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "push_devices",
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column("endpoint_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("subscription", sa.Text(), nullable=False),
        sa.Column("scope", sa.String(32), nullable=False),
        sa.Column("preferences", sa.JSON(), nullable=False),
        sa.Column("history", sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table("push_devices")
