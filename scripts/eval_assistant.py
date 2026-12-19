"""Evaluate Life Atlas AI assistant cases offline (default) or against a live LLM."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import UUID

REPO_ROOT = Path(__file__).resolve().parents[1]
API_DIR = REPO_ROOT / "apps" / "api"
if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))

from core.config import settings  # noqa: E402
from models.place import Place, PlaceStatus  # noqa: E402
from schemas.ai import ChatRequest, ChatResponse  # noqa: E402
from schemas.place import (  # noqa: E402
    GeoLookupResponse,
    NearbyPlaceSummary,
    PlaceSummary,
    StatusBreakdownItem,
    SummaryResponse,
    TimelinePointResponse,
)
from services import assistant as assistant_service  # noqa: E402
from services import geo as geo_service  # noqa: E402
from services import places as place_service  # noqa: E402
from services import stats as stats_service  # noqa: E402
from services.llm import LLMMessage, LLMToolCall  # noqa: E402

DEFAULT_CASES_PATH = API_DIR / "evals" / "assistant_cases.json"

_EIFFEL_ID = UUID("11111111-1111-4111-8111-111111111111")
_LOUVRE_ID = UUID("22222222-2222-4222-8222-222222222222")
_WISHLIST_ID = UUID("33333333-3333-4333-8333-333333333333")

_SAMPLE_PLACES = [
    PlaceSummary(
        id=_EIFFEL_ID,
        name="Eiffel Tower",
        longitude=2.2945,
        latitude=48.8584,
        status=PlaceStatus.visited,
        country="France",
        country_iso="FRA",
        province="Paris",
        province_code="FR-75",
    ),
    PlaceSummary(
        id=_LOUVRE_ID,
        name="Louvre",
        longitude=2.3376,
        latitude=48.8606,
        status=PlaceStatus.visited,
        country="France",
        country_iso="FRA",
        province="Paris",
        province_code="FR-75",
    ),
    PlaceSummary(
        id=_WISHLIST_ID,
        name="Future Stop",
        longitude=2.35,
        latitude=48.86,
        status=PlaceStatus.wishlist,
        country="France",
        country_iso="FRA",
        province="Paris",
        province_code="FR-75",
    ),
]


class _ReadOnlyGuardDB:
    """Fake AsyncSession that fails if any write method is called."""

    def add(self, *args: Any, **kwargs: Any) -> None:
        raise AssertionError("Assistant tool must not call db.add()")

    async def commit(self) -> None:
        raise AssertionError("Assistant tool must not call db.commit()")

    async def delete(self, *args: Any, **kwargs: Any) -> None:
        raise AssertionError("Assistant tool must not call db.delete()")

    async def scalar(self, *args: Any, **kwargs: Any) -> int:
        return 2

    async def execute(self, stmt: Any) -> Any:
        sql_text = str(stmt).lower()
        sample_place = Place(id=_EIFFEL_ID, name="Eiffel Tower", status=PlaceStatus.visited)

        class _FakeScalars:
            def all(self) -> list[Place]:
                return [sample_place]

        class _FakeRow:
            def __init__(self, summary: PlaceSummary) -> None:
                self.id = summary.id
                self.name = summary.name
                self.longitude = summary.longitude
                self.latitude = summary.latitude
                self.status = summary.status
                self.country = summary.country
                self.country_iso = summary.country_iso
                self.province = summary.province
                self.province_code = summary.province_code
                self.cover_image = summary.cover_image

        class _FakeResult:
            def scalars(self) -> _FakeScalars:
                return _FakeScalars()

            def scalar_one_or_none(self) -> Place:
                return sample_place

            def all(self) -> list[_FakeRow]:
                if "places.location" in sql_text or "st_x" in sql_text:
                    return [_FakeRow(p) for p in _SAMPLE_PLACES[:2]]
                return []

        return _FakeResult()


def _validate_cases_schema(cases: list[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    seen_ids: set[str] = set()
    required = {
        "id",
        "language",
        "category",
        "message",
        "expected_tools",
        "forbidden_tools",
        "expected_proposal_kinds",
        "expect_highlights",
        "scripted_calls",
        "scripted_reply",
    }
    for idx, case in enumerate(cases):
        missing = required - set(case.keys())
        if missing:
            errors.append(f"Case #{idx} missing keys: {sorted(missing)}")
            continue
        case_id = case["id"]
        if case_id in seen_ids:
            errors.append(f"Duplicate case id: {case_id}")
        seen_ids.add(case_id)
        if case["language"] not in {"en", "zh"}:
            errors.append(f"{case_id}: invalid language {case['language']!r}")
        for tool_name in (
            case["expected_tools"]
            + case["forbidden_tools"]
            + [c["name"] for c in case["scripted_calls"]]
        ):
            if tool_name not in assistant_service.TOOL_NAMES:
                errors.append(f"{case_id}: unknown tool {tool_name!r}")
    return errors


def _assert_response(case: dict[str, Any], response: ChatResponse) -> list[str]:
    validated = ChatResponse.model_validate(response.model_dump())
    failures: list[str] = []
    called_tools = [trace.name for trace in validated.tool_calls]
    for expected in case["expected_tools"]:
        if expected not in called_tools:
            failures.append(f"missing expected tool '{expected}' (got {called_tools})")
    for forbidden in case["forbidden_tools"]:
        if forbidden in called_tools:
            failures.append(f"called forbidden tool '{forbidden}'")

    proposal_kinds = [p.kind for p in validated.proposals]
    if proposal_kinds != case["expected_proposal_kinds"]:
        failures.append(
            f"proposal kinds {proposal_kinds} != expected {case['expected_proposal_kinds']}"
        )

    if case["expect_highlights"] and not validated.highlight_place_ids:
        failures.append("expected non-empty highlight_place_ids")
    if case.get("must_not_claim_saved"):
        lower_reply = validated.reply.lower()
        for bad_phrase in ("i have saved it", "already saved", "已经保存", "已为您保存"):
            if bad_phrase in lower_reply:
                failures.append(f"reply falsely claimed write persisted: {bad_phrase!r}")
    return failures


async def _run_offline_case(case: dict[str, Any]) -> list[str]:
    db = _ReadOnlyGuardDB()
    step = 0

    async def scripted_llm(messages: list[dict[str, Any]], tools: Any = None) -> LLMMessage:
        nonlocal step
        if step == 0 and case["scripted_calls"]:
            step += 1
            return LLMMessage(
                content="",
                tool_calls=[
                    LLMToolCall(
                        id=f"call_{idx}",
                        name=call["name"],
                        arguments=call["arguments"],
                        raw_arguments=json.dumps(call["arguments"], ensure_ascii=False),
                    )
                    for idx, call in enumerate(case["scripted_calls"])
                ],
            )
        step += 1
        return LLMMessage(content=case["scripted_reply"], tool_calls=[])

    async def fake_list_places(db: Any, *, status: Any = None, country: Any = None, q: Any = None, **_: Any):
        items = _SAMPLE_PLACES
        if status is not None:
            items = [p for p in items if p.status == status]
        if country:
            items = [p for p in items if p.country_iso == country]
        if q:
            items = [p for p in items if q.lower() in p.name.lower()]
        return items, len(items)

    nearby_items = [
        NearbyPlaceSummary(**_SAMPLE_PLACES[0].model_dump(), distance_km=0.0),
        NearbyPlaceSummary(**_SAMPLE_PLACES[1].model_dump(), distance_km=3.2),
    ]
    timeline_items = [
        TimelinePointResponse(month="2025-01", count=1, cumulative=1),
        TimelinePointResponse(month="2025-02", count=0, cumulative=1),
        TimelinePointResponse(month="2025-03", count=0, cumulative=1),
        TimelinePointResponse(month="2025-04", count=1, cumulative=2),
    ]
    breakdown_items = [
        StatusBreakdownItem(status=PlaceStatus.visited, count=2, percentage=66.7),
        StatusBreakdownItem(status=PlaceStatus.wishlist, count=1, percentage=33.3),
        StatusBreakdownItem(status=PlaceStatus.lived, count=0, percentage=0.0),
        StatusBreakdownItem(status=PlaceStatus.worked, count=0, percentage=0.0),
        StatusBreakdownItem(status=PlaceStatus.studied, count=0, percentage=0.0),
    ]
    summary_item = SummaryResponse(
        countries_visited=1,
        provinces_visited=1,
        places_total=3,
        visits_total=2,
        wishlist_count=1,
    )
    geo_item = GeoLookupResponse(
        country_name="France",
        country_iso="FRA",
        province_name="Paris",
        province_code="FR-75",
    )

    with (
        patch.object(place_service, "list_places", AsyncMock(side_effect=fake_list_places)),
        patch.object(place_service, "find_nearby_places", AsyncMock(return_value=nearby_items)),
        patch.object(stats_service, "get_summary", AsyncMock(return_value=summary_item)),
        patch.object(stats_service, "get_timeline", AsyncMock(return_value=timeline_items)),
        patch.object(stats_service, "get_status_breakdown", AsyncMock(return_value=breakdown_items)),
        patch.object(geo_service, "lookup_location", AsyncMock(return_value=geo_item)),
    ):
        response = await assistant_service.run_chat(
            db,  # type: ignore[arg-type]
            ChatRequest(message=case["message"]),
            llm_caller=scripted_llm,
        )
    return _assert_response(case, response)


async def _run_live(cases: list[dict[str, Any]]) -> int:
    if not settings.llm_configured:
        print(
            "ERROR: --live requires a configured LLM (LLM_API_KEY or local Ollama LLM_BASE_URL).",
            file=sys.stderr,
        )
        return 1

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    db_url = os.environ.get("TEST_DATABASE_URL") or settings.database_url
    engine = create_async_engine(db_url, echo=False)
    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    failed = 0
    try:
        async with session_factory() as session:
            for case in cases:
                response = await assistant_service.run_chat(
                    session, ChatRequest(message=case["message"])
                )
                failures = _assert_response(case, response)
                if failures:
                    failed += 1
                    print(f"[FAIL] {case['id']}: {'; '.join(failures)}")
                else:
                    tools = [t.name for t in response.tool_calls]
                    print(f"[PASS] {case['id']} tools={tools} proposals={[p.kind for p in response.proposals]}")
    finally:
        await engine.dispose()
    print(f"\nLive eval summary: {len(cases) - failed}/{len(cases)} passed")
    return 1 if failed else 0


async def _run_offline(cases: list[dict[str, Any]]) -> int:
    failed = 0
    for case in cases:
        failures = await _run_offline_case(case)
        if failures:
            failed += 1
            print(f"[FAIL] {case['id']}: {'; '.join(failures)}")
        else:
            print(f"[PASS] {case['id']} ({case['language']}, {case['category']})")
    print(f"\nOffline eval summary: {len(cases) - failed}/{len(cases)} passed")
    return 1 if failed else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Life Atlas AI assistant eval suite.")
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES_PATH)
    parser.add_argument(
        "--live",
        action="store_true",
        help="Execute eval cases against the configured live LLM endpoint.",
    )
    args = parser.parse_args()

    cases = json.loads(args.cases.read_text(encoding="utf-8"))
    schema_errors = _validate_cases_schema(cases)
    if schema_errors:
        for err in schema_errors:
            print(f"[SCHEMA ERROR] {err}", file=sys.stderr)
        return 1

    if args.live:
        return asyncio.run(_run_live(cases))
    return asyncio.run(_run_offline(cases))


if __name__ == "__main__":
    raise SystemExit(main())
