"""Integration tests against a real PostgreSQL + PostGIS database.

Set TEST_DATABASE_URL (e.g. postgresql+asyncpg://atlas:atlas@localhost:5432/lifeatlas_test)
to run these tests against an isolated database. They are skipped automatically
when TEST_DATABASE_URL is not configured so unit-only runs stay fast.
"""

from __future__ import annotations

import os
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from core import config, database, storage
from main import app

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(
    not TEST_DATABASE_URL, reason="TEST_DATABASE_URL not set; skipping PostGIS integration tests"
)


def _tiny_jpeg(with_exif: bool = False) -> bytes:
    image = Image.new("RGB", (20, 20), color=(40, 120, 200))
    buf = BytesIO()
    if with_exif:
        exif = Image.Exif()
        exif[34853] = {1: "N", 2: (48, 51, 0)}
        image.save(buf, format="JPEG", exif=exif.tobytes())
    else:
        image.save(buf, format="JPEG")
    return buf.getvalue()


@pytest.fixture
async def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    assert TEST_DATABASE_URL is not None
    engine = create_async_engine(TEST_DATABASE_URL, echo=False)
    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    monkeypatch.setattr(config.settings, "storage_dir", str(tmp_path / "storage"))
    monkeypatch.setattr(config.settings, "max_image_bytes", 128 * 1024)
    app.dependency_overrides[database.get_db] = override_get_db

    # Ensure clean data between tests while preserving schema.
    async with engine.begin() as conn:
        await conn.execute(
            text("TRUNCATE TABLE albums, visits, places, provinces, countries CASCADE")
        )
        # Seed one country & province boundary covering Paris (2.2945, 48.8584).
        cid = uuid4()
        pid = uuid4()
        await conn.execute(
            text(
                """
                INSERT INTO countries (id, name, iso_code, geom, created_at, updated_at)
                VALUES (
                    :id, 'France', 'FRA',
                    ST_Multi(ST_GeomFromText('POLYGON((1 48, 4 48, 4 50, 1 50, 1 48))', 4326)),
                    NOW(), NOW()
                )
                """
            ),
            {"id": cid},
        )
        await conn.execute(
            text(
                """
                INSERT INTO provinces (id, country_id, code, name, geom, created_at, updated_at)
                VALUES (
                    :id, :cid, 'FR-75', 'Paris',
                    ST_Multi(ST_GeomFromText('POLYGON((2 48.7, 2.5 48.7, 2.5 49.0, 2 49.0, 2 48.7))', 4326)),
                    NOW(), NOW()
                )
                """
            ),
            {"id": pid, "cid": cid},
        )

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac, tmp_path / "storage" / "covers"

    app.dependency_overrides.clear()
    await engine.dispose()


async def test_health_and_geo_lookup(client):
    ac, _ = client
    assert (await ac.get("/health")).status_code == 200
    assert (await ac.get("/ready")).status_code == 200

    res = await ac.get("/geo/lookup", params={"lng": 2.2945, "lat": 48.8584})
    assert res.status_code == 200
    assert res.json() == {
        "country_name": "France",
        "country_iso": "FRA",
        "province_name": "Paris",
        "province_code": "FR-75",
    }

    miss = await ac.get("/geo/lookup", params={"lng": -150, "lat": -20})
    assert miss.status_code == 404


async def test_place_crud_validation_bbox_and_stats(client):
    ac, _ = client
    create_res = await ac.post(
        "/places",
        json={
            "name": "Eiffel Tower",
            "longitude": 2.2945,
            "latitude": 48.8584,
            "status": "visited",
            "visits": ["2025-01-10"],
            "country_name": "France",
            "country_iso": "FRA",
            "province_name": "Paris",
            "province_code": "FR-75",
        },
    )
    assert create_res.status_code == 201
    place_id = create_res.json()["id"]

    # Explicit null on non-nullable fields returns 422, not 500.
    bad_patch = await ac.patch(f"/places/{place_id}", json={"name": None})
    assert bad_patch.status_code == 422

    # Duplicate visit date returns 409; wishlist visit returns 422.
    dup_visit = await ac.post(f"/places/{place_id}/visits", json={"visit_date": "2025-01-10"})
    assert dup_visit.status_code == 409

    ok_visit = await ac.post(f"/places/{place_id}/visits", json={"visit_date": "2025-04-02"})
    assert ok_visit.status_code == 201

    wish = await ac.post(
        "/places",
        json={
            "name": "Future Stop",
            "longitude": 2.35,
            "latitude": 48.86,
            "status": "wishlist",
            "country_name": "France",
            "country_iso": "FRA",
            "province_name": "Paris",
            "province_code": "FR-75",
        },
    )
    assert wish.status_code == 201
    wish_visit = await ac.post(f"/places/{wish.json()['id']}/visits", json={"visit_date": "2025-05-01"})
    assert wish_visit.status_code == 422

    # bbox + search + pagination header.
    in_box = await ac.get("/places", params={"bbox": "2.2,48.8,2.4,48.9", "q": "Eiffel"})
    assert in_box.status_code == 200
    assert in_box.headers["X-Total-Count"] == "1"
    assert len(in_box.json()) == 1

    out_box = await ac.get("/places", params={"bbox": "10,10,12,12"})
    assert out_box.status_code == 200
    assert out_box.headers["X-Total-Count"] == "0"

    # Timeline fills gap months (2025-01 -> 2025-04).
    timeline = (await ac.get("/stats/timeline")).json()
    assert [(p["month"], p["count"], p["cumulative"]) for p in timeline] == [
        ("2025-01", 1, 1),
        ("2025-02", 0, 1),
        ("2025-03", 0, 1),
        ("2025-04", 1, 2),
    ]

    summary = (await ac.get("/stats/summary")).json()
    assert summary == {
        "countries_visited": 1,
        "provinces_visited": 1,
        "places_total": 2,
        "visits_total": 2,
        "wishlist_count": 1,
    }


async def test_album_security_cover_clearing_and_orphan_cleanup(client):
    ac, covers_dir = client
    place = (
        await ac.post(
            "/places",
            json={
                "name": "Louvre",
                "longitude": 2.3376,
                "latitude": 48.8606,
                "status": "visited",
                "country_name": "France",
                "country_iso": "FRA",
                "province_name": "Paris",
                "province_code": "FR-75",
            },
        )
    ).json()
    place_id = place["id"]

    # Reject spoofed content.
    spoof = await ac.post(
        f"/places/{place_id}/albums",
        files={"image": ("evil.png", b"not-an-image", "image/png")},
    )
    assert spoof.status_code == 422

    # Reject oversized payload (test max_image_bytes=128KB).
    oversized = await ac.post(
        f"/places/{place_id}/albums",
        files={"image": ("big.jpg", b"x" * (140 * 1024), "image/jpeg")},
    )
    assert oversized.status_code == 413

    # Upload valid JPEG with GPS EXIF -> stripped on disk.
    up1 = await ac.post(
        f"/places/{place_id}/albums",
        files={"image": ("gps.jpg", _tiny_jpeg(with_exif=True), "image/jpeg")},
    )
    assert up1.status_code == 201
    album1 = up1.json()
    saved_path1 = storage.resolve_cover_path(album1["image_url"])
    assert saved_path1 is not None and saved_path1.exists()
    with Image.open(saved_path1) as saved_img:
        assert len(saved_img.getexif()) == 0

    # Set cover_image, then delete album -> cover_image cleared + file deleted.
    patch_res = await ac.patch(f"/places/{place_id}", json={"cover_image": album1["image_url"]})
    assert patch_res.status_code == 200
    assert (await ac.delete(f"/places/{place_id}/albums/{album1['id']}")).status_code == 204
    assert not saved_path1.exists()
    assert (await ac.get(f"/places/{place_id}")).json()["cover_image"] is None

    # Upload another photo and delete the place -> disk file cleaned up too.
    up2 = await ac.post(
        f"/places/{place_id}/albums",
        files={"image": ("stay.jpg", _tiny_jpeg(), "image/jpeg")},
    )
    saved_path2 = storage.resolve_cover_path(up2.json()["image_url"])
    assert saved_path2 is not None and saved_path2.exists()
    assert (await ac.delete(f"/places/{place_id}")).status_code == 204
    assert not saved_path2.exists()
    assert list(covers_dir.glob("*")) == []
