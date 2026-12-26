"""Idempotently import normalized Natural Earth boundaries into PostGIS.

Usage (from repository root):
    apps/api/venv/Scripts/python.exe scripts/import_boundaries.py

Existing countries, provinces, places, visits, and albums are preserved:
only geometry columns are populated/updated, and missing reference rows are inserted.
Pass --skip-if-populated for fast container startup when boundaries already exist.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import uuid
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
API_DIR = REPO_ROOT / "apps" / "api"
if API_DIR.is_dir():
    sys.path.insert(0, str(API_DIR))
elif Path("/app").is_dir():
    sys.path.insert(0, "/app")

from core.config import settings
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

DATA_DIR = REPO_ROOT / "apps" / "web" / "public" / "data"
BATCH_SIZE = 250


def _count_expected_boundaries(data_dir: Path) -> tuple[int, int]:
    countries_path = data_dir / "countries.geojson"
    admin1_dir = data_dir / "admin1"
    if not countries_path.exists():
        raise FileNotFoundError(
            f"Missing {countries_path}. Run scripts/fetch_boundaries.py first."
        )
    countries_data = json.loads(countries_path.read_text(encoding="utf-8"))
    expected_countries = len(countries_data.get("features", []))
    country_isos = {f["properties"]["iso_code"] for f in countries_data.get("features", [])}

    index_path = admin1_dir / "index.json"
    if index_path.exists():
        index_entries = json.loads(index_path.read_text(encoding="utf-8"))
        expected_provinces = sum(
            int(entry.get("province_count", 0))
            for entry in index_entries
            if entry.get("iso_code") in country_isos
        )
    else:
        expected_provinces = sum(
            len(json.loads(path.read_text(encoding="utf-8")).get("features", []))
            for path in admin1_dir.glob("*.geojson")
            if path.stem in country_isos
        )
    return expected_countries, expected_provinces


async def import_boundaries(
    data_dir: Path = DATA_DIR,
    *,
    skip_if_populated: bool = False,
    database_url: str | None = None,
) -> tuple[int, int]:
    engine = create_async_engine(database_url or settings.database_url, echo=False)

    country_count = 0
    province_count = 0
    try:
        countries_path = data_dir / "countries.geojson"
        admin1_dir = data_dir / "admin1"
        if not countries_path.exists():
            raise FileNotFoundError(
                f"Missing {countries_path}. Run scripts/fetch_boundaries.py first."
            )

        if skip_if_populated:
            expected_countries, expected_provinces = _count_expected_boundaries(data_dir)
            async with engine.connect() as conn:
                existing_countries = int(
                    await conn.scalar(text("SELECT count(*) FROM countries WHERE geom IS NOT NULL"))
                    or 0
                )
                existing_provinces = int(
                    await conn.scalar(text("SELECT count(*) FROM provinces WHERE geom IS NOT NULL"))
                    or 0
                )
            if (
                existing_countries >= expected_countries
                and existing_provinces >= expected_provinces
            ):
                print(
                    f"Boundaries already populated ({existing_countries}/{expected_countries} countries, "
                    f"{existing_provinces}/{expected_provinces} provinces); skipping import."
                )
                return existing_countries, existing_provinces

        countries_data = json.loads(countries_path.read_text(encoding="utf-8"))
        async with engine.begin() as conn:
            # Resolve any pre-existing country rows whose name collides under a different ISO.
            existing_name_rows = (await conn.execute(text("SELECT name, iso_code FROM countries"))).all()
            existing_iso_by_name = {name: iso for name, iso in existing_name_rows}

            country_params: list[dict[str, object]] = []
            for feature in countries_data["features"]:
                iso_code = feature["properties"]["iso_code"]
                raw_name = feature["properties"]["name"]
                owner_iso = existing_iso_by_name.get(raw_name)
                safe_name = (
                    raw_name
                    if owner_iso is None or owner_iso == iso_code
                    else f"{raw_name} ({iso_code})"[:100]
                )
                existing_iso_by_name.setdefault(safe_name, iso_code)
                country_params.append(
                    {
                        "id": uuid.uuid4(),
                        "name": safe_name,
                        "iso_code": iso_code,
                        "geom": json.dumps(feature["geometry"], separators=(",", ":")),
                    }
                )

            country_stmt = text(
                """
                INSERT INTO countries (id, name, iso_code, geom, created_at, updated_at)
                VALUES (
                    :id,
                    :name,
                    :iso_code,
                    ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326)), 3)),
                    NOW(),
                    NOW()
                )
                ON CONFLICT (iso_code) DO UPDATE SET
                    geom = EXCLUDED.geom,
                    updated_at = NOW()
                """
            )
            for i in range(0, len(country_params), BATCH_SIZE):
                await conn.execute(country_stmt, country_params[i : i + BATCH_SIZE])
            country_count = len(country_params)

            rows = (await conn.execute(text("SELECT id, iso_code FROM countries"))).all()
            country_id_by_iso = {iso_code: cid for cid, iso_code in rows}

            province_params: list[dict[str, object]] = []
            for path in sorted(admin1_dir.glob("*.geojson")):
                iso_code = path.stem
                country_id = country_id_by_iso.get(iso_code)
                if country_id is None:
                    continue
                fc = json.loads(path.read_text(encoding="utf-8"))
                for feature in fc["features"]:
                    province_params.append(
                        {
                            "id": uuid.uuid4(),
                            "country_id": country_id,
                            "code": feature["properties"]["code"],
                            "name": feature["properties"]["name"],
                            "geom": json.dumps(feature["geometry"], separators=(",", ":")),
                        }
                    )

            province_stmt = text(
                """
                INSERT INTO provinces (id, country_id, code, name, geom, created_at, updated_at)
                VALUES (
                    :id,
                    :country_id,
                    :code,
                    :name,
                    ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326)), 3)),
                    NOW(),
                    NOW()
                )
                ON CONFLICT (country_id, code) DO UPDATE SET
                    geom = EXCLUDED.geom,
                    updated_at = NOW()
                """
            )
            for i in range(0, len(province_params), BATCH_SIZE):
                await conn.execute(province_stmt, province_params[i : i + BATCH_SIZE])
            province_count = len(province_params)
    finally:
        await engine.dispose()

    print(f"Imported {country_count} countries and {province_count} provinces into PostGIS")
    return country_count, province_count


def main() -> None:
    parser = argparse.ArgumentParser(description="Import Natural Earth boundaries into PostGIS.")
    parser.add_argument("--data-dir", type=Path, default=DATA_DIR)
    parser.add_argument(
        "--skip-if-populated",
        action="store_true",
        help="Exit immediately if countries and provinces already contain all expected geometries.",
    )
    args = parser.parse_args()
    asyncio.run(import_boundaries(data_dir=args.data_dir, skip_if_populated=args.skip_if_populated))


if __name__ == "__main__":
    main()
