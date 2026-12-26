import asyncio
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import settings
from core.storage import delete_cover_url, get_covers_dir, write_bytes_async
from models.album import Album
from models.place import Place
from schemas.place import AlbumResponse, AlbumUpdate

CHUNK_SIZE = 64 * 1024
MAX_GIF_FRAMES = 60
ALLOWED_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
FORMAT_MAP = {
    "JPEG": (".jpg", "JPEG"),
    "PNG": (".png", "PNG"),
    "WEBP": (".webp", "WEBP"),
    "GIF": (".gif", "GIF"),
}

Image.MAX_IMAGE_PIXELS = settings.max_image_pixels


async def _read_upload_bounded(upload: UploadFile, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(CHUNK_SIZE)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            limit_label = (
                f"{max_bytes // (1024 * 1024)} MB"
                if max_bytes >= 1024 * 1024
                else f"{max(1, max_bytes // 1024)} KB"
            )
            raise HTTPException(
                status_code=413,
                detail=f"Image must be at most {limit_label}",
            )
        chunks.append(chunk)
    if total == 0:
        raise HTTPException(status_code=422, detail="Uploaded image is empty")
    return b"".join(chunks)


def sanitize_and_reencode_image(raw_bytes: bytes, max_pixels: int) -> tuple[bytes, str]:
    """Validate image bytes, enforce pixel/frame budgets, apply EXIF orientation, and strip metadata."""
    try:
        with Image.open(BytesIO(raw_bytes)) as probe:
            img_format = (probe.format or "").upper()
            if img_format not in FORMAT_MAP:
                raise HTTPException(
                    status_code=422, detail="Upload a valid JPG, PNG, WEBP, or GIF image"
                )
            width, height = probe.size
            if width <= 0 or height <= 0 or width * height > max_pixels:
                raise HTTPException(status_code=422, detail="Image dimensions exceed maximum allowed")
            probe.verify()

        with Image.open(BytesIO(raw_bytes)) as image:
            suffix, save_format = FORMAT_MAP[img_format]
            output = BytesIO()
            if save_format == "GIF" and getattr(image, "is_animated", False):
                if image.n_frames > MAX_GIF_FRAMES:
                    raise HTTPException(
                        status_code=422, detail=f"Animated GIF cannot exceed {MAX_GIF_FRAMES} frames"
                    )
                width, height = image.size
                if width * height * image.n_frames > max_pixels:
                    raise HTTPException(
                        status_code=422,
                        detail="Animated GIF total frame pixels exceed maximum allowed",
                    )
                frames: list[Image.Image] = []
                durations: list[int] = []
                for frame_idx in range(image.n_frames):
                    image.seek(frame_idx)
                    frames.append(image.convert("RGBA"))
                    durations.append(int(image.info.get("duration", 100)))
                frames[0].save(
                    output,
                    format="GIF",
                    save_all=True,
                    append_images=frames[1:],
                    duration=durations,
                    loop=int(image.info.get("loop", 0)),
                    disposal=2,
                )
            else:
                oriented = ImageOps.exif_transpose(image)
                if save_format == "JPEG":
                    clean = Image.new("RGB", oriented.size, (255, 255, 255))
                    if oriented.mode in ("RGBA", "LA", "P"):
                        rgba = oriented.convert("RGBA")
                        clean.paste(rgba, mask=rgba.split()[3])
                    else:
                        clean.paste(oriented.convert("RGB"))
                    clean.save(output, format="JPEG", quality=88, optimize=True)
                elif save_format == "PNG":
                    has_alpha = "A" in oriented.getbands() or (
                        oriented.mode == "P" and "transparency" in oriented.info
                    )
                    clean = oriented.convert("RGBA" if has_alpha else "RGB")
                    clean.save(output, format="PNG", optimize=True)
                elif save_format == "WEBP":
                    has_alpha = "A" in oriented.getbands() or (
                        oriented.mode == "P" and "transparency" in oriented.info
                    )
                    clean = oriented.convert("RGBA" if has_alpha else "RGB")
                    clean.save(output, format="WEBP", quality=86)
                else:
                    clean = oriented.convert("RGBA")
                    clean.save(output, format="GIF")
            return output.getvalue(), suffix
    except Image.DecompressionBombError as exc:
        raise HTTPException(status_code=422, detail="Image dimensions exceed maximum allowed") from exc
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        raise HTTPException(
            status_code=422, detail="Upload a valid JPG, PNG, WEBP, or GIF image"
        ) from exc


async def upload_album_image(
    db: AsyncSession, place_id: UUID, image: UploadFile
) -> AlbumResponse:
    place = await db.get(Place, place_id)
    if place is None:
        raise HTTPException(status_code=404, detail="Place not found")

    suffix_hint = Path(image.filename or "").suffix.lower()
    if suffix_hint and suffix_hint not in ALLOWED_SUFFIXES:
        raise HTTPException(status_code=422, detail="Upload a JPG, PNG, WEBP, or GIF image")

    raw_bytes = await _read_upload_bounded(image, settings.max_image_bytes)
    clean_bytes, canonical_suffix = await asyncio.to_thread(
        sanitize_and_reencode_image, raw_bytes, settings.max_image_pixels
    )

    filename = f"{uuid4().hex}{canonical_suffix}"
    target = get_covers_dir() / filename
    image_url = f"/storage/covers/{filename}"
    await write_bytes_async(target, clean_bytes)

    album = Album(place_id=place_id, image_url=image_url)
    db.add(album)
    try:
        await db.commit()
        await db.refresh(album)
    except Exception:
        await db.rollback()
        await delete_cover_url(image_url)
        raise
    return AlbumResponse.model_validate(album)


async def delete_album_image(db: AsyncSession, place_id: UUID, album_id: UUID) -> None:
    album = (
        await db.execute(select(Album).where(Album.id == album_id, Album.place_id == place_id))
    ).scalar_one_or_none()
    if album is None:
        raise HTTPException(status_code=404, detail="Album image not found")

    image_url = album.image_url
    place = await db.get(Place, place_id)
    if place is not None and place.cover_image == image_url:
        place.cover_image = None

    await db.delete(album)
    await db.commit()
    await delete_cover_url(image_url)


async def update_album_image(
    db: AsyncSession, place_id: UUID, album_id: UUID, payload: AlbumUpdate
) -> AlbumResponse:
    album = (
        await db.execute(select(Album).where(Album.id == album_id, Album.place_id == place_id))
    ).scalar_one_or_none()
    if album is None:
        raise HTTPException(status_code=404, detail="Album image not found")
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(album, field, value)
    await db.commit()
    await db.refresh(album)
    return AlbumResponse.model_validate(album)
