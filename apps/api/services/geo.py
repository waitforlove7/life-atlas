from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from models.country import Country
from models.province import Province
from schemas.place import GeoLookupResponse


async def lookup_location(
    db: AsyncSession, longitude: float, latitude: float
) -> GeoLookupResponse:
    point = func.ST_SetSRID(func.ST_MakePoint(longitude, latitude), 4326)

    province_row = (
        await db.execute(
            select(
                Country.name.label("country_name"),
                Country.iso_code.label("country_iso"),
                Province.name.label("province_name"),
                Province.code.label("province_code"),
            )
            .join(Province.country)
            .where(Province.geom.is_not(None), func.ST_Covers(Province.geom, point))
            .order_by(Country.iso_code.asc(), Province.code.asc())
            .limit(1)
        )
    ).first()
    if province_row is not None:
        return GeoLookupResponse(
            country_name=province_row.country_name,
            country_iso=province_row.country_iso,
            province_name=province_row.province_name,
            province_code=province_row.province_code,
        )

    country_row = (
        await db.execute(
            select(Country.name, Country.iso_code)
            .where(Country.geom.is_not(None), func.ST_Covers(Country.geom, point))
            .order_by(Country.iso_code.asc())
            .limit(1)
        )
    ).first()
    if country_row is not None:
        return GeoLookupResponse(
            country_name=country_row.name,
            country_iso=country_row.iso_code,
        )

    raise HTTPException(status_code=404, detail="No country boundary contains these coordinates")
