"""Add boundary geometries, missing indexes, and align legacy constraints.

Revision ID: 20261220_0005
Revises: 20260723_0004
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20261220_0005"
down_revision: str | None = "20260723_0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS postgis")

    # Add optional MultiPolygon boundaries for PostGIS ST_Contains reverse lookup.
    op.execute("ALTER TABLE countries ADD COLUMN IF NOT EXISTS geom geometry(MultiPolygon, 4326)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_countries_geom ON countries USING gist (geom)")
    op.execute("ALTER TABLE provinces ADD COLUMN IF NOT EXISTS geom geometry(MultiPolygon, 4326)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_provinces_geom ON provinces USING gist (geom)")

    # Ensure core indexes exist (legacy upgraded DBs missed idx_places_status).
    op.execute("CREATE INDEX IF NOT EXISTS idx_places_location ON places USING gist (location)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_places_province ON places (province_id)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_places_status ON places (status)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_visits_place ON visits (place_id)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_visits_date ON visits (visit_date)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_albums_place ON albums (place_id)")

    # Remove legacy unique(country_id, name) constraint so distinct Natural Earth codes can share a name.
    op.execute("ALTER TABLE provinces DROP CONSTRAINT IF EXISTS provinces_country_id_name_key")

    # Deduplicate any historical duplicate (place_id, visit_date) rows before adding the unique constraint.
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'uq_visits_place_date'
            ) THEN
                DELETE FROM visits a
                USING visits b
                WHERE a.place_id = b.place_id
                  AND a.visit_date = b.visit_date
                  AND (a.created_at > b.created_at OR (a.created_at = b.created_at AND a.id > b.id));

                ALTER TABLE visits
                    ADD CONSTRAINT uq_visits_place_date UNIQUE (place_id, visit_date);
            END IF;
        END$$;
        """
    )


def downgrade() -> None:
    op.execute("ALTER TABLE visits DROP CONSTRAINT IF EXISTS uq_visits_place_date")
    op.execute("DROP INDEX IF EXISTS idx_albums_place")
    op.execute("DROP INDEX IF EXISTS idx_visits_date")
    op.execute("DROP INDEX IF EXISTS idx_visits_place")
    op.execute("DROP INDEX IF EXISTS idx_provinces_geom")
    op.execute("ALTER TABLE provinces DROP COLUMN IF EXISTS geom")
    op.execute("DROP INDEX IF EXISTS idx_countries_geom")
    op.execute("ALTER TABLE countries DROP COLUMN IF EXISTS geom")
