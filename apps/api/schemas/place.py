import re
from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from models.place import PlaceStatus

COVER_URL_PATTERN = re.compile(r"^/storage/covers/[a-f0-9]{32}\.(jpg|jpeg|png|webp|gif)$")


def _validate_cover_url(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    if not stripped:
        return None
    if not COVER_URL_PATTERN.match(stripped):
        raise ValueError("cover_image must be an uploaded /storage/covers/ image URL")
    return stripped


class PlaceCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=300)
    longitude: float = Field(..., ge=-180, le=180)
    latitude: float = Field(..., ge=-90, le=90)
    status: PlaceStatus = PlaceStatus.visited
    visits: list[date] = Field(default_factory=list, max_length=100)
    description: str | None = Field(default=None, max_length=5000)
    cover_image: str | None = Field(default=None, max_length=500)
    country_name: str = Field(..., min_length=1, max_length=100)
    country_iso: str = Field(..., min_length=3, max_length=3, pattern=r"^[A-Z]{3}$")
    province_name: str = Field(..., min_length=1, max_length=200)
    province_code: str = Field(..., min_length=1, max_length=32)

    @field_validator("name", "country_name", "province_name", "province_code")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned

    @field_validator("cover_image")
    @classmethod
    def validate_cover_image(cls, value: str | None) -> str | None:
        return _validate_cover_url(value)

    @field_validator("visits")
    @classmethod
    def validate_visits(cls, value: list[date]) -> list[date]:
        return list(dict.fromkeys(value))


class PlaceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=300)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    status: PlaceStatus | None = None
    description: str | None = Field(default=None, max_length=5000)
    cover_image: str | None = Field(default=None, max_length=500)
    country_name: str | None = Field(default=None, min_length=1, max_length=100)
    country_iso: str | None = Field(default=None, min_length=3, max_length=3, pattern=r"^[A-Z]{3}$")
    province_name: str | None = Field(default=None, min_length=1, max_length=200)
    province_code: str | None = Field(default=None, min_length=1, max_length=32)

    @field_validator(
        "name",
        "longitude",
        "latitude",
        "status",
        "country_name",
        "country_iso",
        "province_name",
        "province_code",
        mode="before",
    )
    @classmethod
    def reject_explicit_null(cls, value: object) -> object:
        if value is None:
            raise ValueError("Field cannot be null")
        return value

    @field_validator("name", "country_name", "province_name", "province_code")
    @classmethod
    def strip_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned

    @field_validator("cover_image")
    @classmethod
    def validate_cover_image(cls, value: str | None) -> str | None:
        return _validate_cover_url(value)


class VisitCreate(BaseModel):
    visit_date: date


class AlbumResponse(BaseModel):
    id: UUID
    image_url: str
    caption: str | None
    taken_at: date | None

    model_config = {"from_attributes": True}


class AlbumUpdate(BaseModel):
    caption: str | None = Field(default=None, max_length=500)
    taken_at: date | None = None


class VisitResponse(BaseModel):
    id: UUID
    visit_date: date

    model_config = {"from_attributes": True}


class PlaceResponse(BaseModel):
    id: UUID
    name: str
    longitude: float
    latitude: float
    status: PlaceStatus
    visits: list[VisitResponse] = []
    description: str | None
    cover_image: str | None
    country: str
    country_iso: str
    province: str
    province_code: str
    created_at: datetime
    albums: list[AlbumResponse] = []

    model_config = {"from_attributes": True}


class PlaceSummary(BaseModel):
    id: UUID
    name: str
    longitude: float
    latitude: float
    status: PlaceStatus
    country: str
    country_iso: str
    province: str
    province_code: str
    cover_image: str | None = None

    model_config = {"from_attributes": True}


class NearbyPlaceSummary(PlaceSummary):
    distance_km: float


class GeoLookupResponse(BaseModel):
    country_name: str
    country_iso: str
    province_name: str | None = None
    province_code: str | None = None


class CountryStatResponse(BaseModel):
    iso_code: str
    name: str
    visited: bool


class ProvinceStatResponse(BaseModel):
    id: str
    code: str
    name: str
    country_iso: str
    country: str
    visited: bool


class SummaryResponse(BaseModel):
    countries_visited: int
    provinces_visited: int
    places_total: int
    visits_total: int
    wishlist_count: int


class StatusBreakdownItem(BaseModel):
    status: PlaceStatus
    count: int
    percentage: float


class TimelinePointResponse(BaseModel):
    month: str
    count: int
    cumulative: int
