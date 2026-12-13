"""History for manual edits to dated lessons."""
from alembic import op
import sqlalchemy as sa

revision = "20261213_dated_edits"
down_revision = "20261212_push_devices"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "dated_edits",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("operation", sa.String(32), nullable=False, index=True),
        sa.Column("action", sa.String(64), nullable=False),
        sa.Column("actor", sa.String(255), nullable=False),
        sa.Column("created", sa.DateTime(timezone=True), nullable=False),
        sa.Column("group_id", sa.Integer(), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("reversible", sa.Boolean(), nullable=False),
    )


def downgrade():
    op.drop_table("dated_edits")
