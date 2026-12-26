from datetime import date
from io import BytesIO

import pytest
from fastapi import HTTPException
from PIL import Image
from pydantic import ValidationError

from core.storage import resolve_cover_path
from models.place import PlaceStatus
from schemas.place import AlbumUpdate, PlaceCreate, PlaceUpdate
from services.albums import sanitize_and_reencode_image
from services.places import _parse_bbox, escape_like, status_lights_map
from services.stats import _fill_month_gaps


def _make_jpeg_with_gps() -> bytes:
    image = Image.new("RGB", (32, 24), color=(80, 120, 200))
    exif = Image.Exif()
    exif[271] = "TestCamera"
    exif[34853] = {1: "N", 2: (1, 17, 0)}  # GPSInfo tag
    buf = BytesIO()
    image.save(buf, format="JPEG", exif=exif.tobytes())
    return buf.getvalue()


def test_actual_experience_lights_map():
    for status in ("visited", "lived", "worked", "studied"):
        assert status_lights_map(status) is True
    assert status_lights_map(PlaceStatus.wishlist) is False


def test_place_create_accepts_stable_codes_and_dedupes_visits():
    place = PlaceCreate(
        name="  Gardens by the Bay  ",
        longitude=103.8636,
        latitude=1.2816,
        country_name="Singapore",
        country_iso="SGP",
        province_name="Central Singapore",
        province_code="SG-01",
        visits=[date(2026, 7, 20), date(2026, 7, 20), date(2026, 7, 21)],
    )
    assert place.name == "Gardens by the Bay"
    assert place.country_iso == "SGP"
    assert len(place.visits) == 2


def test_place_create_rejects_invalid_country_code_and_cover_image():
    with pytest.raises(ValidationError):
        PlaceCreate(
            name="Invalid",
            longitude=0,
            latitude=0,
            country_name="Invalid",
            country_iso="sg",
            province_name="Invalid",
            province_code="INVALID-1",
        )
    # cover_image cannot be injected during PlaceCreate (must be uploaded & patched after creation).
    with pytest.raises(ValidationError):
        PlaceCreate(
            name="Injected cover",
            longitude=0,
            latitude=0,
            country_name="Singapore",
            country_iso="SGP",
            province_name="Central",
            province_code="SG-01",
            cover_image="/storage/covers/0123456789abcdef0123456789abcdef.jpg",  # type: ignore[call-arg]
        )
    for bad_url in ("javascript:alert(1)", "https://evil.example/x.jpg", "/storage/covers/../secret.png"):
        with pytest.raises(ValidationError):
            PlaceUpdate(cover_image=bad_url)


def test_place_update_rejects_explicit_null_for_non_nullable_fields():
    for payload in (
        {"name": None},
        {"longitude": None},
        {"latitude": None},
        {"status": None},
        {"country_iso": None},
    ):
        with pytest.raises(ValidationError):
            PlaceUpdate(**payload)


def test_place_update_accepts_partial_changes_and_rejects_bad_coords():
    update = PlaceUpdate(name="Updated place", longitude=120)
    assert update.name == "Updated place"
    assert update.longitude == 120
    with pytest.raises(ValidationError):
        PlaceUpdate(latitude=91)


def test_album_update_validation():
    update = AlbumUpdate(caption="Sunset view", taken_at=date(2026, 7, 21))
    assert update.caption == "Sunset view"
    assert update.taken_at == date(2026, 7, 21)
    cleared = AlbumUpdate(caption=None)
    assert cleared.caption is None


def test_sanitize_image_strips_exif_and_rejects_spoofed_payload():
    raw = _make_jpeg_with_gps()
    with Image.open(BytesIO(raw)) as before:
        assert 34853 in before.getexif()

    cleaned, suffix = sanitize_and_reencode_image(raw, max_pixels=10_000_000)
    assert suffix == ".jpg"
    with Image.open(BytesIO(cleaned)) as after:
        assert len(after.getexif()) == 0

    with pytest.raises(HTTPException) as exc:
        sanitize_and_reencode_image(b"<html>not an image</html>", max_pixels=10_000_000)
    assert exc.value.status_code == 422


def test_sanitize_image_preserves_palette_png_transparency():
    palette_img = Image.new("P", (16, 16), 0)
    palette_img.putpalette([0, 0, 0, 255, 0, 0] + [0] * (256 * 3 - 6))
    palette_img.putpixel((8, 8), 1)
    buf = BytesIO()
    palette_img.save(buf, format="PNG", transparency=0)

    cleaned, suffix = sanitize_and_reencode_image(buf.getvalue(), max_pixels=10_000_000)
    assert suffix == ".png"
    with Image.open(BytesIO(cleaned)) as after:
        assert "A" in after.getbands()
        assert after.getpixel((0, 0))[3] == 0
        assert after.getpixel((8, 8))[3] == 255


def test_sanitize_image_rejects_animated_gif_total_pixel_bomb():
    frames = [Image.new("RGB", (100, 100), color=(i * 40, 20, 20)) for i in range(5)]
    buf = BytesIO()
    frames[0].save(buf, format="GIF", save_all=True, append_images=frames[1:], duration=50, loop=0)

    # Single frame is 10,000 px (< 25,000), but 5 frames = 50,000 px (> 25,000) -> rejected.
    with pytest.raises(HTTPException) as exc:
        sanitize_and_reencode_image(buf.getvalue(), max_pixels=25_000)
    assert exc.value.status_code == 422


def test_parse_bbox_escape_like_and_fill_month_gaps():
    assert _parse_bbox("-10, 20, 30, 40") == (-10.0, 20.0, 30.0, 40.0)
    for invalid in ("1,2,3", "a,b,c,d", "200,0,10,10", "10,10,5,20", "nan,0,1,1", "0,0,inf,1"):
        with pytest.raises(HTTPException) as exc:
            _parse_bbox(invalid)
        assert exc.value.status_code == 422

    assert escape_like(r"100%_a\b") == r"100\%\_a\\b"

    filled = _fill_month_gaps([("2025-11", 2), ("2026-02", 1)])
    assert [(p.month, p.count, p.cumulative) for p in filled] == [
        ("2025-11", 2, 2),
        ("2025-12", 0, 2),
        ("2026-01", 0, 2),
        ("2026-02", 1, 3),
    ]


def test_resolve_cover_path_blocks_traversal():
    assert resolve_cover_path("/storage/covers/../etc/passwd") is None
    assert resolve_cover_path("https://example.com/a.jpg") is None
