"""Thin HTTP routes for place album image management."""

from uuid import UUID

from fastapi import APIRouter, Depends, File, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from schemas.place import AlbumResponse, AlbumUpdate
from services import albums as album_service

router = APIRouter(prefix="/places/{place_id}/albums", tags=["albums"])


@router.post("", response_model=AlbumResponse, status_code=201)
async def upload_album_image(
    place_id: UUID,
    image: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
) -> AlbumResponse:
    return await album_service.upload_album_image(db, place_id, image)


@router.delete("/{album_id}", status_code=204)
async def delete_album_image(
    place_id: UUID, album_id: UUID, db: AsyncSession = Depends(get_db)
) -> None:
    await album_service.delete_album_image(db, place_id, album_id)


@router.patch("/{album_id}", response_model=AlbumResponse)
async def update_album_image(
    place_id: UUID,
    album_id: UUID,
    payload: AlbumUpdate,
    db: AsyncSession = Depends(get_db),
) -> AlbumResponse:
    return await album_service.update_album_image(db, place_id, album_id, payload)
