"""${message}

Revision ID: ${up_revision}
Revises: ${down_revision | comma,n}
"""

# Expand/contract: CI migrates the database *before* the new release starts,
# so for a while the previous release runs against this schema. Every revision
# must keep that release working: add nullable columns or columns with
# defaults, add tables and indexes, backfill; drop or rename only in a later
# revision, once no running release reads the old shape.

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
${imports if imports else ""}
revision: str = ${repr(up_revision)}
down_revision: str | None = ${repr(down_revision)}
branch_labels: str | Sequence[str] | None = ${repr(branch_labels)}
depends_on: str | Sequence[str] | None = ${repr(depends_on)}


def upgrade() -> None:
    ${upgrades if upgrades else "pass"}


def downgrade() -> None:
    ${downgrades if downgrades else "pass"}
