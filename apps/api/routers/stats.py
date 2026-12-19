"""Thin HTTP routes for atlas statistics."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from schemas.place import (
    CountryStatResponse,
    ProvinceStatResponse,
    StatusBreakdownItem,
    SummaryResponse,
    TimelinePointResponse,
)
from services import stats as stats_service

router = APIRouter(prefix="/stats", tags=["stats"])


@router.get("/countries", response_model=list[CountryStatResponse])
async def get_countries(
    visited_only: bool = False,
    db: AsyncSession = Depends(get_db),
) -> list[CountryStatResponse]:
    return await stats_service.get_countries(db, visited_only=visited_only)


@router.get("/provinces", response_model=list[ProvinceStatResponse])
async def get_provinces(
    visited_only: bool = False,
    country: str | None = None,
    db: AsyncSession = Depends(get_db),
) -> list[ProvinceStatResponse]:
    return await stats_service.get_provinces(db, visited_only=visited_only, country=country)


@router.get("/summary", response_model=SummaryResponse)
async def get_summary(db: AsyncSession = Depends(get_db)) -> SummaryResponse:
    return await stats_service.get_summary(db)


@router.get("/status-breakdown", response_model=list[StatusBreakdownItem])
async def get_status_breakdown(db: AsyncSession = Depends(get_db)) -> list[StatusBreakdownItem]:
    return await stats_service.get_status_breakdown(db)


@router.get("/timeline", response_model=list[TimelinePointResponse])
async def get_timeline(
    include_wishlist: bool = False,
    db: AsyncSession = Depends(get_db),
) -> list[TimelinePointResponse]:
    return await stats_service.get_timeline(db, include_wishlist=include_wishlist)
