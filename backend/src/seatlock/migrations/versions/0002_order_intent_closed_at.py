"""order intent_closed_at

Revision ID: 0002
Revises: 0001
"""

# Expand/contract: CI migrates the database *before* the new release starts,
# so for a while the previous release runs against this schema. Every revision
# must keep that release working: add nullable columns or columns with
# defaults, add tables and indexes, backfill; drop or rename only in a later
# revision, once no running release reads the old shape.

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UNCONFIRMED = (
    "status IN ('failed', 'cancelled') AND intent_closed_at IS NULL"
    " AND stripe_payment_intent_id IS NOT NULL"
)


def upgrade() -> None:
    # Nullable, no backfill: existing ended orders start unconfirmed, and the
    # reconciler confirms each one with Stripe.
    op.add_column(
        "orders", sa.Column("intent_closed_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_index(
        "ix_orders_intent_unconfirmed",
        "orders",
        ["updated_at"],
        unique=False,
        postgresql_where=sa.text(_UNCONFIRMED),
    )


def downgrade() -> None:
    op.drop_index(
        "ix_orders_intent_unconfirmed",
        table_name="orders",
        postgresql_where=sa.text(_UNCONFIRMED),
    )
    op.drop_column("orders", "intent_closed_at")
