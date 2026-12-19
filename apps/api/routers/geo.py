"""Spatial lookup routes backed by PostGIS ST_Contains."""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from schemas.place import GeoLookupResponse
from services import geo as geo_service

router = APIRouter(prefix="/geo", tags=["geo"])


@router.get("/lookup", response_model=GeoLookupResponse)
async def lookup_location(
    lng: float = Query(..., ge=-180, le=180),
    lat: float = Query(..., ge=-90, le=90),
    db: AsyncSession = Depends(get_db),
) -> GeoLookupResponse:
    return await geo_service.lookup_location(db, longitude=lng, latitude=lat)
