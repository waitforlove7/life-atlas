from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, field_validator

from models.place import PlaceStatus


class AIStatusResponse(BaseModel):
    configured: bool
    provider: str | None = None
    model: str | None = None
    message: str | None = None


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=8000)


class MapContext(BaseModel):
    country_iso: str | None = Field(default=None, max_length=3)
    province_code: str | None = Field(default=None, max_length=32)
    highlighted_ids: list[str] = Field(default_factory=list, max_length=200)

    @field_validator("country_iso")
    @classmethod
    def normalize_country_iso(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip().upper()
        return cleaned or None


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    history: list[ChatMessage] = Field(default_factory=list, max_length=12)
    map_context: MapContext | None = None

    @field_validator("message")
    @classmethod
    def strip_message(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("message cannot be blank")
        return cleaned


class ToolCallTrace(BaseModel):
    name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    result_count: int | None = None
    summary: str


class CreatePlaceProposalData(BaseModel):
    name: str
    longitude: float = Field(..., ge=-180, le=180)
    latitude: float = Field(..., ge=-90, le=90)
    status: PlaceStatus = PlaceStatus.visited
    visit_date: str | None = None
    description: str | None = None
    country_name: str | None = None
    country_iso: str | None = None
    province_name: str | None = None
    province_code: str | None = None


class CreatePlaceProposal(BaseModel):
    id: str
    kind: Literal["create_place"] = "create_place"
    summary: str
    data: CreatePlaceProposalData


class AddVisitProposalData(BaseModel):
    place_id: str
    place_name: str
    visit_date: str


class AddVisitProposal(BaseModel):
    id: str
    kind: Literal["add_visit"] = "add_visit"
    summary: str
    data: AddVisitProposalData


ActionProposal = Annotated[
    CreatePlaceProposal | AddVisitProposal,
    Field(discriminator="kind"),
]


class ChatResponse(BaseModel):
    reply: str
    degraded: bool = False
    highlight_place_ids: list[str] = Field(default_factory=list)
    proposals: list[ActionProposal] = Field(default_factory=list)
    tool_calls: list[ToolCallTrace] = Field(default_factory=list)


class RecapRequest(BaseModel):
    year: int | None = Field(default=None, ge=1900, le=2100)
    country_iso: str | None = Field(default=None, min_length=3, max_length=3, pattern=r"^[A-Za-z]{3}$")
    language: Literal["en", "zh"] = "en"

    @field_validator("country_iso")
    @classmethod
    def normalize_country_iso(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip().upper()


class RecapStats(BaseModel):
    places: int
    visits: int
    countries: int


class RecapResponse(BaseModel):
    title: str
    body: str
    degraded: bool = False
    highlight_place_ids: list[str] = Field(default_factory=list)
    stats: RecapStats
