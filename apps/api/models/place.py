import enum
import uuid
from datetime import UTC, datetime

from geoalchemy2 import Geometry
from sqlalchemy import DateTime, Enum, ForeignKey, Index, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from models.base import Base


def _utcnow() -> datetime:
    return datetime.now(UTC)


class PlaceStatus(enum.StrEnum):
    visited = "visited"
    wishlist = "wishlist"
    lived = "lived"
    worked = "worked"
    studied = "studied"


class Place(Base):
    __tablename__ = "places"
    __table_args__ = (
        Index("idx_places_province", "province_id"),
        Index("idx_places_status", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    province_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("provinces.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(300), nullable=False)
    location = mapped_column(Geometry("POINT", srid=4326, spatial_index=True), nullable=False)
    status: Mapped[PlaceStatus] = mapped_column(
        Enum(PlaceStatus, name="place_status"), default=PlaceStatus.visited, nullable=False
    )
    description: Mapped[str | None] = mapped_column(Text)
    cover_image: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )

    visits = relationship(
        "Visit",
        back_populates="place",
        cascade="all, delete-orphan",
        order_by="Visit.visit_date.desc()",
    )
    province = relationship("Province", back_populates="places")
    albums = relationship("Album", back_populates="place", cascade="all, delete-orphan")
