"""Add functional GIST index on (location::geography) for ST_DWithin nearby search.

Revision ID: 20261226_0006
Revises: 20261220_0005
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20261226_0006"
down_revision: str | None = "20261220_0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_places_location_geog "
        "ON places USING gist ((location::geography))"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_places_location_geog")
