from sqlalchemy import distinct, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from models.country import Country
from models.place import Place, PlaceStatus
from models.province import Province
from models.visit import Visit
from schemas.place import (
    CountryStatResponse,
    ProvinceStatResponse,
    StatusBreakdownItem,
    SummaryResponse,
    TimelinePointResponse,
)
from services.places import MAP_LIGHTING_STATUSES


def _visited_place_filter():
    return Place.status.in_(MAP_LIGHTING_STATUSES)


def _fill_month_gaps(rows: list[tuple[str, int]]) -> list[TimelinePointResponse]:
    if not rows:
        return []
    counts_by_month = {str(month): int(count) for month, count in rows}
    start_year, start_month = (int(part) for part in str(rows[0][0]).split("-"))
    end_year, end_month = (int(part) for part in str(rows[-1][0]).split("-"))

    result: list[TimelinePointResponse] = []
    running = 0
    year, month = start_year, start_month
    while (year, month) <= (end_year, end_month):
        key = f"{year:04d}-{month:02d}"
        count = counts_by_month.get(key, 0)
        running += count
        result.append(TimelinePointResponse(month=key, count=count, cumulative=running))
        month += 1
        if month > 12:
            month = 1
            year += 1
    return result


async def get_countries(
    db: AsyncSession, visited_only: bool = False
) -> list[CountryStatResponse]:
    stmt = (
        select(
            Country.iso_code,
            Country.name,
            (func.count(Place.id).filter(_visited_place_filter()) > 0).label("visited"),
        )
        .outerjoin(Country.provinces)
        .outerjoin(Province.places)
        .group_by(Country.id)
        .order_by(Country.name)
    )
    if visited_only:
        stmt = stmt.having(func.count(Place.id).filter(_visited_place_filter()) > 0)
    rows = (await db.execute(stmt)).all()
    return [
        CountryStatResponse(iso_code=iso_code, name=name, visited=bool(visited))
        for iso_code, name, visited in rows
    ]


async def get_provinces(
    db: AsyncSession,
    visited_only: bool = False,
    country: str | None = None,
) -> list[ProvinceStatResponse]:
    stmt = (
        select(
            Province.id,
            Province.code,
            Province.name,
            Country.iso_code,
            Country.name,
            (func.count(Place.id).filter(_visited_place_filter()) > 0).label("visited"),
        )
        .join(Province.country)
        .outerjoin(Province.places)
        .group_by(Province.id, Country.id)
        .order_by(Country.name, Province.name)
    )
    if country:
        stmt = stmt.where(Country.iso_code == country.strip().upper())
    if visited_only:
        stmt = stmt.having(func.count(Place.id).filter(_visited_place_filter()) > 0)
    rows = (await db.execute(stmt)).all()
    return [
        ProvinceStatResponse(
            id=str(province_id),
            code=code,
            name=name,
            country_iso=country_iso,
            country=country,
            visited=bool(visited),
        )
        for province_id, code, name, country_iso, country, visited in rows
    ]


async def get_summary(db: AsyncSession) -> SummaryResponse:
    countries_visited = await db.scalar(
        select(func.count(distinct(Country.id)))
        .join(Country.provinces)
        .join(Province.places)
        .where(_visited_place_filter())
    )
    provinces_visited = await db.scalar(
        select(func.count(distinct(Province.id)))
        .join(Province.places)
        .where(_visited_place_filter())
    )
    places_total = await db.scalar(select(func.count(Place.id)))
    wishlist_count = await db.scalar(
        select(func.count(Place.id)).where(Place.status == PlaceStatus.wishlist)
    )
    visits_total = await db.scalar(
        select(func.count(Visit.id)).join(Visit.place).where(_visited_place_filter())
    )
    return SummaryResponse(
        countries_visited=int(countries_visited or 0),
        provinces_visited=int(provinces_visited or 0),
        places_total=int(places_total or 0),
        visits_total=int(visits_total or 0),
        wishlist_count=int(wishlist_count or 0),
    )


async def get_status_breakdown(db: AsyncSession) -> list[StatusBreakdownItem]:
    rows = (
        await db.execute(
            select(Place.status, func.count(Place.id))
            .group_by(Place.status)
            .order_by(Place.status)
        )
    ).all()
    breakdown = {row[0].value: int(row[1]) for row in rows}
    total = sum(breakdown.values()) or 1
    return [
        StatusBreakdownItem(
            status=status,
            count=breakdown.get(status.value, 0),
            percentage=round(breakdown.get(status.value, 0) / total * 100, 1),
        )
        for status in PlaceStatus
    ]


async def get_timeline(
    db: AsyncSession, include_wishlist: bool = False
) -> list[TimelinePointResponse]:
    month = func.to_char(Visit.visit_date, "YYYY-MM")
    stmt = (
        select(month.label("month"), func.count(Visit.id).label("count"))
        .select_from(Visit)
        .join(Visit.place)
    )
    if not include_wishlist:
        stmt = stmt.where(_visited_place_filter())
    rows = (await db.execute(stmt.group_by(month).order_by(month))).all()
    return _fill_month_gaps([(str(row[0]), int(row[1])) for row in rows])
