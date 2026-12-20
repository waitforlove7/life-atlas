"""Thin HTTP routes for place and visit management."""

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from models.place import PlaceStatus
from schemas.place import (
    NearbyPlaceSummary,
    PlaceCreate,
    PlaceResponse,
    PlaceSummary,
    PlaceUpdate,
    VisitCreate,
    VisitResponse,
)
from services import places as place_service

router = APIRouter(prefix="/places", tags=["places"])


@router.post("", response_model=PlaceResponse, status_code=201)
async def create_place(
    payload: PlaceCreate, db: AsyncSession = Depends(get_db)
) -> PlaceResponse:
    return await place_service.create_place(db, payload)


@router.get("", response_model=list[PlaceSummary])
async def list_places(
    response: Response,
    status: list[PlaceStatus] | None = Query(default=None),
    country: str | None = None,
    bbox: str | None = Query(
        default=None, description="min_lng,min_lat,max_lng,max_lat (WGS84)"
    ),
    q: str | None = Query(default=None, max_length=200),
    ids: list[UUID] | None = Query(default=None, max_length=200),
    limit: int = Query(default=500, ge=1, le=2000),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
) -> list[PlaceSummary]:
    items, total = await place_service.list_places(
        db,
        status=status,
        country=country,
        bbox=bbox,
        q=q,
        ids=ids,
        limit=limit,
        offset=offset,
    )
    response.headers["X-Total-Count"] = str(total)
    return items


@router.get("/nearby", response_model=list[NearbyPlaceSummary])
async def find_nearby_places(
    lng: float = Query(..., ge=-180, le=180),
    lat: float = Query(..., ge=-90, le=90),
    radius_km: float = Query(default=50.0, gt=0, le=20000),
    limit: int = Query(default=20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
) -> list[NearbyPlaceSummary]:
    return await place_service.find_nearby_places(
        db, longitude=lng, latitude=lat, radius_km=radius_km, limit=limit
    )


@router.get("/{place_id}", response_model=PlaceResponse)
async def get_place(
    place_id: UUID, db: AsyncSession = Depends(get_db)
) -> PlaceResponse:
    return await place_service.get_place(db, place_id)


@router.patch("/{place_id}", response_model=PlaceResponse)
async def update_place(
    place_id: UUID, payload: PlaceUpdate, db: AsyncSession = Depends(get_db)
) -> PlaceResponse:
    return await place_service.update_place(db, place_id, payload)


@router.delete("/{place_id}", status_code=204)
async def delete_place(place_id: UUID, db: AsyncSession = Depends(get_db)) -> None:
    await place_service.delete_place(db, place_id)


@router.post("/{place_id}/visits", response_model=VisitResponse, status_code=201)
async def add_visit(
    place_id: UUID, payload: VisitCreate, db: AsyncSession = Depends(get_db)
) -> VisitResponse:
    return await place_service.add_visit(db, place_id, payload.visit_date)


@router.delete("/{place_id}/visits/{visit_id}", status_code=204)
async def remove_visit(
    place_id: UUID, visit_id: UUID, db: AsyncSession = Depends(get_db)
) -> None:
    await place_service.remove_visit(db, place_id, visit_id)
