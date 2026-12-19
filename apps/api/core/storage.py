import asyncio
import logging
from pathlib import Path

from core.config import settings

logger = logging.getLogger(__name__)


def get_storage_dir() -> Path:
    if settings.storage_dir:
        base = Path(settings.storage_dir).resolve()
    else:
        api_dir = Path(__file__).resolve().parents[1]
        local_storage = api_dir / "storage"
        if local_storage.exists():
            base = local_storage
        else:
            # In the monorepo layout storage/ sits at repo root; inside Docker it is /app/storage.
            candidate = api_dir.parents[1] / "storage" if len(api_dir.parents) >= 2 else local_storage
            base = candidate if candidate.exists() else local_storage
    base.mkdir(parents=True, exist_ok=True)
    return base


def get_covers_dir() -> Path:
    covers = get_storage_dir() / "covers"
    covers.mkdir(parents=True, exist_ok=True)
    return covers


def resolve_cover_path(image_url: str | None) -> Path | None:
    if not image_url or not image_url.startswith("/storage/covers/"):
        return None
    filename = Path(image_url).name
    if not filename or filename != image_url.removeprefix("/storage/covers/"):
        return None
    covers_root = get_covers_dir().resolve()
    target = (covers_root / filename).resolve()
    if target.parent != covers_root:
        return None
    return target


async def write_bytes_async(target: Path, data: bytes) -> None:
    await asyncio.to_thread(target.write_bytes, data)


async def delete_cover_url(image_url: str | None) -> None:
    target = resolve_cover_path(image_url)
    if target is None:
        return
    try:
        await asyncio.to_thread(target.unlink, True)
    except OSError:
        logger.warning("Failed to delete cover file %s", target.name, exc_info=True)
