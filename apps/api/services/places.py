import logging
import math
from datetime import date
from uuid import UUID

from fastapi import HTTPException
from geoalchemy2 import Geography
from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import Point
from sqlalchemy import cast, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from core.storage import delete_cover_url
from models.country import Country
from models.place import Place, PlaceStatus
from models.province import Province
from models.visit import Visit
from schemas.place import (
    AlbumResponse,
    NearbyPlaceSummary,
    PlaceCreate,
    PlaceResponse,
    PlaceSummary,
    PlaceUpdate,
    VisitResponse,
)

logger = logging.getLogger(__name__)

MAP_LIGHTING_STATUSES = (
    PlaceStatus.visited,
    PlaceStatus.lived,
    PlaceStatus.worked,
    PlaceStatus.studied,
)


def status_lights_map(status: str | PlaceStatus) -> bool:
    """Return whether a status represents an actual life experience."""
    value = status.value if isinstance(status, PlaceStatus) else status
    return value in {item.value for item in MAP_LIGHTING_STATUSES}


def _with_detail_relations():
    return (
        selectinload(Place.province).selectinload(Province.country),
        selectinload(Place.albums),
        selectinload(Place.visits),
    )


def _build_place_response(place: Place) -> PlaceResponse:
    point = to_shape(place.location)
    return PlaceResponse(
        id=place.id,
        name=place.name,
        longitude=point.x,
        latitude=point.y,
        status=place.status,
        visits=[VisitResponse.model_validate(v) for v in place.visits],
        description=place.description,
        cover_image=place.cover_image,
        country=place.province.country.name,
        country_iso=place.province.country.iso_code,
        province=place.province.name,
        province_code=place.province.code,
        created_at=place.created_at,
        albums=[AlbumResponse.model_validate(album) for album in place.albums],
    )


async def ensure_country(db: AsyncSession, name: str, iso_code: str) -> Country:
    country = (
        await db.execute(select(Country).where(Country.iso_code == iso_code))
    ).scalar_one_or_none()
    if country is not None:
        return country
    try:
        async with db.begin_nested():
            country = Country(name=name, iso_code=iso_code)
            db.add(country)
            await db.flush()
        return country
    except IntegrityError:
        existing = (
            await db.execute(select(Country).where(Country.iso_code == iso_code))
        ).scalar_one_or_none()
        if existing is not None:
            return existing
        by_name = (
            await db.execute(select(Country).where(Country.name == name))
        ).scalar_one_or_none()
        if by_name is not None:
            raise HTTPException(
                status_code=409,
                detail=f"Country name '{name}' is already registered under ISO code '{by_name.iso_code}'",
            ) from None
        raise


async def ensure_province(
    db: AsyncSession, name: str, code: str, country: Country
) -> Province:
    province = (
        await db.execute(
            select(Province).where(Province.code == code, Province.country_id == country.id)
        )
    ).scalar_one_or_none()
    if province is not None:
        return province
    try:
        async with db.begin_nested():
            province = Province(name=name, code=code, country_id=country.id)
            db.add(province)
            await db.flush()
        return province
    except IntegrityError:
        existing = (
            await db.execute(
                select(Province).where(Province.code == code, Province.country_id == country.id)
            )
        ).scalar_one_or_none()
        if existing is not None:
            return existing
        raise


async def _load_place_detail_or_404(db: AsyncSession, place_id: UUID) -> Place:
    place = (
        await db.execute(
            select(Place)
            .where(Place.id == place_id)
            .options(*_with_detail_relations())
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if place is None:
        raise HTTPException(status_code=404, detail="Place not found")
    return place


def escape_like(value: str) -> str:
    """Escape SQL LIKE/ILIKE wildcard characters using backslash."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _parse_bbox(bbox: str) -> tuple[float, float, float, float]:
    parts = bbox.split(",")
    if len(parts) != 4:
        raise HTTPException(status_code=422, detail="bbox must be min_lng,min_lat,max_lng,max_lat")
    try:
        min_lng, min_lat, max_lng, max_lat = (float(p.strip()) for p in parts)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="bbox values must be numeric") from exc
    if not all(math.isfinite(v) for v in (min_lng, min_lat, max_lng, max_lat)):
        raise HTTPException(status_code=422, detail="bbox values must be finite numbers")
    if not (-180 <= min_lng <= 180 and -180 <= max_lng <= 180 and -90 <= min_lat <= 90 and -90 <= max_lat <= 90):
        raise HTTPException(status_code=422, detail="bbox coordinates out of range")
    if min_lat > max_lat or min_lng > max_lng:
        raise HTTPException(status_code=422, detail="bbox min values must not exceed max values")
    return min_lng, min_lat, max_lng, max_lat


async def create_place(db: AsyncSession, payload: PlaceCreate) -> PlaceResponse:
    if payload.status == PlaceStatus.wishlist and payload.visits:
        raise HTTPException(status_code=422, detail="Wishlist places cannot have visit dates")
    country = await ensure_country(db, payload.country_name, payload.country_iso)
    province = await ensure_province(db, payload.province_name, payload.province_code, country)
    place = Place(
        name=payload.name,
        province_id=province.id,
        location=from_shape(Point(payload.longitude, payload.latitude), srid=4326),
        status=payload.status,
        description=payload.description,
    )
    db.add(place)
    await db.flush()
    for visit_date in payload.visits:
        db.add(Visit(place_id=place.id, visit_date=visit_date))
    await db.commit()
    created = await _load_place_detail_or_404(db, place.id)
    return _build_place_response(created)


async def list_places(
    db: AsyncSession,
    *,
    status: PlaceStatus | list[PlaceStatus] | None = None,
    country: str | None = None,
    bbox: str | None = None,
    q: str | None = None,
    ids: list[UUID] | None = None,
    limit: int = 500,
    offset: int = 0,
) -> tuple[list[PlaceSummary], int]:
    filters = []
    if isinstance(status, list):
        if status:
            filters.append(Place.status.in_(status))
    elif status is not None:
        filters.append(Place.status == status)
    if country:
        filters.append(Country.iso_code == country.strip().upper())
    if q and q.strip():
        pattern = f"%{escape_like(q.strip())}%"
        filters.append(
            Place.name.ilike(pattern, escape="\\")
            | Province.name.ilike(pattern, escape="\\")
            | Country.name.ilike(pattern, escape="\\")
        )
    if ids:
        filters.append(Place.id.in_(ids))
    if bbox:
        min_lng, min_lat, max_lng, max_lat = _parse_bbox(bbox)
        envelope = func.ST_MakeEnvelope(min_lng, min_lat, max_lng, max_lat, 4326)
        filters.append(func.ST_Intersects(Place.location, envelope))

    count_stmt = (
        select(func.count(Place.id))
        .select_from(Place)
        .join(Place.province)
        .join(Province.country)
    )
    if filters:
        count_stmt = count_stmt.where(*filters)
    total = int(await db.scalar(count_stmt) or 0)

    data_stmt = (
        select(
            Place.id,
            Place.name,
            func.ST_X(Place.location).label("longitude"),
            func.ST_Y(Place.location).label("latitude"),
            Place.status,
            Place.cover_image,
            Country.name.label("country"),
            Country.iso_code.label("country_iso"),
            Province.name.label("province"),
            Province.code.label("province_code"),
        )
        .select_from(Place)
        .join(Place.province)
        .join(Province.country)
    )
    if filters:
        data_stmt = data_stmt.where(*filters)
    rows = (
        await db.execute(data_stmt.order_by(Place.created_at.desc()).limit(limit).offset(offset))
    ).all()
    items = [
        PlaceSummary(
            id=row.id,
            name=row.name,
            longitude=float(row.longitude),
            latitude=float(row.latitude),
            status=row.status,
            country=row.country,
            country_iso=row.country_iso,
            province=row.province,
            province_code=row.province_code,
            cover_image=row.cover_image,
        )
        for row in rows
    ]
    return items, total


async def find_nearby_places(
    db: AsyncSession,
    longitude: float,
    latitude: float,
    radius_km: float = 50.0,
    limit: int = 20,
) -> list[NearbyPlaceSummary]:
    point = func.ST_SetSRID(func.ST_MakePoint(longitude, latitude), 4326)
    place_geog = cast(Place.location, Geography)
    point_geog = cast(point, Geography)
    distance_km = (func.ST_Distance(place_geog, point_geog) / 1000.0).label("distance_km")

    stmt = (
        select(
            Place.id,
            Place.name,
            func.ST_X(Place.location).label("longitude"),
            func.ST_Y(Place.location).label("latitude"),
            Place.status,
            Place.cover_image,
            Country.name.label("country"),
            Country.iso_code.label("country_iso"),
            Province.name.label("province"),
            Province.code.label("province_code"),
            distance_km,
        )
        .select_from(Place)
        .join(Place.province)
        .join(Province.country)
        .where(func.ST_DWithin(place_geog, point_geog, radius_km * 1000.0))
        .order_by(distance_km.asc(), Place.name.asc())
        .limit(limit)
    )
    rows = (await db.execute(stmt)).all()
    return [
        NearbyPlaceSummary(
            id=row.id,
            name=row.name,
            longitude=float(row.longitude),
            latitude=float(row.latitude),
            status=row.status,
            country=row.country,
            country_iso=row.country_iso,
            province=row.province,
            province_code=row.province_code,
            cover_image=row.cover_image,
            distance_km=round(float(row.distance_km), 3),
        )
        for row in rows
    ]


async def get_place(db: AsyncSession, place_id: UUID) -> PlaceResponse:
    place = await _load_place_detail_or_404(db, place_id)
    return _build_place_response(place)


async def update_place(db: AsyncSession, place_id: UUID, payload: PlaceUpdate) -> PlaceResponse:
    place = await _load_place_detail_or_404(db, place_id)
    changes = payload.model_dump(exclude_unset=True)

    longitude = changes.pop("longitude", None)
    latitude = changes.pop("latitude", None)
    country_name = changes.pop("country_name", None)
    country_iso = changes.pop("country_iso", None)
    province_name = changes.pop("province_name", None)
    province_code = changes.pop("province_code", None)

    if any(v is not None for v in (country_name, country_iso, province_name, province_code)):
        if not all(v is not None for v in (country_name, country_iso, province_name, province_code)):
            raise HTTPException(
                status_code=422,
                detail="Updating region requires country_name, country_iso, province_name, and province_code",
            )
        country = await ensure_country(db, country_name, country_iso)
        province = await ensure_province(db, province_name, province_code, country)
        place.province_id = province.id
        place.province = province

    if longitude is not None or latitude is not None:
        current_point = to_shape(place.location)
        place.location = from_shape(
            Point(
                current_point.x if longitude is None else longitude,
                current_point.y if latitude is None else latitude,
            ),
            srid=4326,
        )

    if changes.get("status") == PlaceStatus.wishlist and place.visits:
        raise HTTPException(
            status_code=422,
            detail="Remove existing visit dates before changing status to wishlist",
        )

    if "cover_image" in changes and changes["cover_image"] is not None:
        owned_urls = {album.image_url for album in place.albums}
        if changes["cover_image"] not in owned_urls:
            raise HTTPException(
                status_code=422,
                detail="cover_image must reference an uploaded album photo of this place",
            )

    for field, value in changes.items():
        setattr(place, field, value)

    await db.commit()
    updated = await _load_place_detail_or_404(db, place_id)
    return _build_place_response(updated)


async def delete_place(db: AsyncSession, place_id: UUID) -> None:
    place = (
        await db.execute(
            select(Place).where(Place.id == place_id).options(selectinload(Place.albums))
        )
    ).scalar_one_or_none()
    if place is None:
        raise HTTPException(status_code=404, detail="Place not found")

    urls_to_delete = {album.image_url for album in place.albums}

    await db.delete(place)
    await db.commit()

    for url in urls_to_delete:
        await delete_cover_url(url)


async def add_visit(db: AsyncSession, place_id: UUID, visit_date: date) -> VisitResponse:
    place = await db.get(Place, place_id)
    if place is None:
        raise HTTPException(status_code=404, detail="Place not found")
    if not status_lights_map(place.status):
        raise HTTPException(status_code=422, detail="Wishlist places cannot have visit dates")
    visit = Visit(place_id=place_id, visit_date=visit_date)
    db.add(visit)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=409,
            detail=f"Visit on {visit_date.isoformat()} already exists for this place",
        ) from None
    await db.refresh(visit)
    return VisitResponse.model_validate(visit)


async def remove_visit(db: AsyncSession, place_id: UUID, visit_id: UUID) -> None:
    visit = await db.get(Visit, visit_id)
    if visit is None or visit.place_id != place_id:
        raise HTTPException(status_code=404, detail="Visit not found")
    await db.delete(visit)
    await db.commit()
