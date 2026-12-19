"""Seed anonymized sample travel data for testing, demos, and screenshots.

Refuses to run against a database that already contains places unless --force
is supplied, so personal local data is never accidentally mixed with demo rows.

Usage (from repository root):
    apps/api/venv/Scripts/python.exe scripts/seed_demo.py
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from datetime import date
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "apps" / "api"))

from sqlalchemy import func, select  # noqa: E402

from core.database import async_session, engine  # noqa: E402
from models.place import Place, PlaceStatus  # noqa: E402
from schemas.place import PlaceCreate  # noqa: E402
from services.places import create_place  # noqa: E402

DEMO_PLACES = [
    ("Eiffel Tower", 2.2945, 48.8584, PlaceStatus.visited, ["2024-05-12"], "France", "FRA", "Paris", "FR-75"),
    ("Louvre Museum", 2.3376, 48.8606, PlaceStatus.visited, ["2024-05-13"], "France", "FRA", "Paris", "FR-75"),
    ("Bergen Bryggen", 5.3245, 60.3976, PlaceStatus.visited, ["2024-08-03"], "Norway", "NOR", "Hordaland", "NO-12"),
    ("Tokyo Tower", 139.7454, 35.6586, PlaceStatus.visited, ["2023-11-10", "2025-04-02"], "Japan", "JPN", "Tokyo", "JP-13"),
    ("Kiyomizu-dera", 135.7850, 34.9949, PlaceStatus.visited, ["2023-11-14"], "Japan", "JPN", "Kyōto Prefecture", "JP-26"),
    ("Gardens by the Bay", 103.8636, 1.2816, PlaceStatus.lived, ["2025-01-15"], "Singapore", "SGP", "Central Singapore Community Development Council", "SG-01"),
    ("British Museum", -0.1269, 51.5194, PlaceStatus.studied, ["2022-09-20", "2022-10-08"], "United Kingdom", "GBR", "Camden", "GB-CMD"),
    ("Central Park", -73.9654, 40.7829, PlaceStatus.worked, ["2025-06-05"], "United States of America", "USA", "New York", "US-NY"),
    ("Reykjavik Hallgrimskirkja", -21.9266, 64.1417, PlaceStatus.wishlist, [], "Iceland", "ISL", "Reykjavík", "IS-0"),
    ("Sydney Opera House", 151.2153, -33.8568, PlaceStatus.visited, ["2024-12-22"], "Australia", "AUS", "New South Wales", "AU-NSW"),
    ("Colosseum", 12.4922, 41.8902, PlaceStatus.wishlist, [], "Italy", "ITA", "Rome", "IT-RM"),
    ("West Lake", 120.1445, 30.2427, PlaceStatus.visited, ["2024-03-19"], "People's Republic of China", "CHN", "Zhejiang", "CN-ZJ"),
]


async def seed_demo(force: bool = False) -> int:
    created = 0
    try:
        async with async_session() as db:
            existing = int(await db.scalar(select(func.count(Place.id))) or 0)
            if existing > 0 and not force:
                print(f"Refusing to seed: database already contains {existing} places (pass --force to override).")
                return 0
            for name, lng, lat, status, visits, c_name, c_iso, p_name, p_code in DEMO_PLACES:
                payload = PlaceCreate(
                    name=name,
                    longitude=lng,
                    latitude=lat,
                    status=status,
                    visits=[date.fromisoformat(d) for d in visits],
                    description=f"Sample record for {name} (demo seed).",
                    country_name=c_name,
                    country_iso=c_iso,
                    province_name=p_name,
                    province_code=p_code,
                )
                await create_place(db, payload)
                created += 1
    finally:
        await engine.dispose()
    return created


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed anonymized demo places")
    parser.add_argument("--force", action="store_true", help="Allow inserting even if places already exist")
    args = parser.parse_args()
    count = asyncio.run(seed_demo(force=args.force))
    if count:
        print(f"Seeded {count} demo places")


if __name__ == "__main__":
    main()
