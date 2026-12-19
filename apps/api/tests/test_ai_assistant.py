from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException

from core.config import Settings, settings
from models.place import Place, PlaceStatus
from schemas.ai import ChatRequest, RecapRequest
from schemas.place import GeoLookupResponse, NearbyPlaceSummary, PlaceSummary
from services import assistant as assistant_service
from services import geo as geo_service
from services import llm as llm_service
from services import places as place_service
from services import stats as stats_service
from services.llm import LLMError, LLMMessage, LLMToolCall


class _NoWriteDB:
    def add(self, *args, **kwargs):
        raise AssertionError("db.add must never be called by assistant tools")

    async def commit(self):
        raise AssertionError("db.commit must never be called by assistant tools")

    async def delete(self, *args, **kwargs):
        raise AssertionError("db.delete must never be called by assistant tools")


def test_tool_definitions_are_typed_and_safe():
    expected = {
        "search_places",
        "find_nearby_places",
        "get_atlas_summary",
        "get_visit_timeline",
        "get_status_breakdown",
        "propose_create_place",
        "propose_add_visit",
    }
    assert assistant_service.TOOL_NAMES == expected
    assert len(assistant_service.TOOL_DEFINITIONS) == 7
    for tool in assistant_service.TOOL_DEFINITIONS:
        assert tool["type"] == "function"
        fn = tool["function"]
        assert "sql" not in fn["name"].lower()
        assert fn["parameters"]["type"] == "object"
        assert fn["parameters"]["additionalProperties"] is False


def test_llm_config_detection_and_default_base_url():
    empty = Settings(_env_file=None, llm_base_url=None, llm_api_key=None)
    assert empty.llm_configured is False
    assert empty.resolved_llm_base_url is None
    assert empty.llm_provider is None

    openai = Settings(_env_file=None, llm_base_url=None, llm_api_key="sk-secret")
    assert openai.llm_configured is True
    assert openai.resolved_llm_base_url == "https://api.openai.com/v1"
    assert openai.llm_provider == "openai"

    ollama_localhost = Settings(_env_file=None, llm_base_url="http://localhost:11434/v1", llm_api_key=None)
    assert ollama_localhost.llm_configured is True
    assert ollama_localhost.llm_provider == "ollama"

    ollama_ip = Settings(_env_file=None, llm_base_url="http://127.0.0.1:11434/v1", llm_api_key=None)
    assert ollama_ip.llm_configured is True
    assert ollama_ip.llm_provider == "ollama"

    remote_no_key = Settings(_env_file=None, llm_base_url="https://llm.example.com/v1", llm_api_key=None)
    assert remote_no_key.llm_configured is False

    custom = Settings(_env_file=None, llm_base_url="https://llm.example.com/v1", llm_api_key="tok")
    assert custom.llm_configured is True
    assert custom.llm_provider == "openai-compatible"


async def test_llm_client_parses_tool_calls_and_never_leaks_key():
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("Authorization")
        captured["body"] = json.loads(request.content.decode())
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": None,
                            "tool_calls": [
                                {
                                    "id": "tc_1",
                                    "type": "function",
                                    "function": {
                                        "name": "get_atlas_summary",
                                        "arguments": "{}",
                                    },
                                }
                            ],
                        }
                    }
                ]
            },
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as ac:
        msg = await llm_service.chat_completions(
            [{"role": "user", "content": "summary"}],
            tools=assistant_service.TOOL_DEFINITIONS,
            base_url="https://api.openai.com/v1/",
            api_key="sk-super-secret",
            model="gpt-4o-mini",
            http_client=ac,
        )

    assert captured["url"] == "https://api.openai.com/v1/chat/completions"
    assert captured["auth"] == "Bearer sk-super-secret"
    assert captured["body"]["model"] == "gpt-4o-mini"
    assert len(msg.tool_calls) == 1
    assert msg.tool_calls[0].name == "get_atlas_summary"
    assert msg.tool_calls[0].arguments == {}

    secret = "sk-do-not-leak-12345"

    def fail_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text=f"Invalid key {secret}")

    async with httpx.AsyncClient(transport=httpx.MockTransport(fail_handler)) as ac:
        with pytest.raises(LLMError) as exc:
            await llm_service.chat_completions(
                [{"role": "user", "content": "hi"}],
                base_url="https://api.openai.com/v1",
                api_key=secret,
                http_client=ac,
            )
    assert secret not in str(exc.value)
    assert "401" in str(exc.value)

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout_handler)) as ac:
        with pytest.raises(LLMError, match="timed out"):
            await llm_service.chat_completions(
                [{"role": "user", "content": "hi"}],
                base_url="https://api.openai.com/v1",
                api_key=secret,
                http_client=ac,
            )


async def test_propose_create_place_never_mutates_and_handles_ocean():
    db = _NoWriteDB()
    highlights: list[str] = []
    proposals = []

    geo = GeoLookupResponse(
        country_name="France",
        country_iso="FRA",
        province_name="Paris",
        province_code="FR-75",
    )
    with patch.object(geo_service, "lookup_location", AsyncMock(return_value=geo)):
        result, trace = await assistant_service.execute_tool(
            db,  # type: ignore[arg-type]
            "propose_create_place",
            {
                "name": "Notre-Dame",
                "longitude": 2.3499,
                "latitude": 48.853,
                "status": "visited",
                "visit_date": "2025-05-12",
            },
            highlights,
            proposals,
        )
    assert result["proposed"] is True
    assert result["saved"] is False
    assert trace.result_count == 1
    assert len(proposals) == 1
    assert proposals[0].kind == "create_place"
    assert proposals[0].data.country_iso == "FRA"
    assert proposals[0].data.province_code == "FR-75"

    # Ocean coordinates (404 from PostGIS lookup) keep region fields nullable.
    with patch.object(
        geo_service, "lookup_location", AsyncMock(side_effect=HTTPException(status_code=404))
    ):
        ocean_result, _ = await assistant_service.execute_tool(
            db,  # type: ignore[arg-type]
            "propose_create_place",
            {"name": "Mid-Atlantic", "longitude": -30.0, "latitude": 30.0, "status": "wishlist"},
            highlights,
            proposals,
        )
    assert ocean_result["proposed"] is True
    assert ocean_result["data"]["country_iso"] is None
    assert ocean_result["data"]["province_code"] is None

    # Wishlist with visit_date is rejected without adding a proposal.
    bad_result, _ = await assistant_service.execute_tool(
        db,  # type: ignore[arg-type]
        "propose_create_place",
        {
            "name": "Invalid Wish",
            "longitude": 2.0,
            "latitude": 48.0,
            "status": "wishlist",
            "visit_date": "2025-05-12",
        },
        highlights,
        proposals,
    )
    assert bad_result["proposed"] is False
    assert len(proposals) == 2


async def test_propose_add_visit_matches_name_and_id_and_rejects_wishlist():
    visited_id = uuid4()
    wishlist_id = uuid4()
    visited_place = Place(id=visited_id, name="Eiffel Tower", status=PlaceStatus.visited)
    wishlist_place = Place(id=wishlist_id, name="Dream Island", status=PlaceStatus.wishlist)

    class _LookupDB(_NoWriteDB):
        def __init__(self, row: Place | None, rows: list[Place] | None = None):
            self._row = row
            self._rows = rows or []

        async def execute(self, stmt):
            row = self._row
            rows = self._rows

            class _Scalars:
                def all(self):
                    return rows

            class _Res:
                def scalar_one_or_none(self):
                    return row

                def scalars(self):
                    return _Scalars()

            return _Res()

    proposals = []
    # Match by name.
    res1, _ = await assistant_service.execute_tool(
        _LookupDB(None, [visited_place]),  # type: ignore[arg-type]
        "propose_add_visit",
        {"place_query": "Eiffel", "visit_date": "2025-06-01"},
        [],
        proposals,
    )
    assert res1["proposed"] is True
    assert res1["saved"] is False
    assert proposals[0].kind == "add_visit"
    assert proposals[0].data.place_id == str(visited_id)

    # Match by UUID.
    res2, _ = await assistant_service.execute_tool(
        _LookupDB(visited_place),  # type: ignore[arg-type]
        "propose_add_visit",
        {"place_query": str(visited_id), "visit_date": "2025-07-02"},
        [],
        proposals,
    )
    assert res2["proposed"] is True
    assert len(proposals) == 2

    # Reject wishlist place.
    res3, _ = await assistant_service.execute_tool(
        _LookupDB(None, [wishlist_place]),  # type: ignore[arg-type]
        "propose_add_visit",
        {"place_query": "Dream Island", "visit_date": "2025-07-02"},
        [],
        proposals,
    )
    assert res3["proposed"] is False
    assert "wishlist" in res3["error"].lower()
    assert len(proposals) == 2


async def test_multi_step_tool_loop_collects_highlights_and_traces():
    p1 = uuid4()
    p2 = uuid4()
    search_items = [
        PlaceSummary(
            id=p1,
            name="Eiffel Tower",
            longitude=2.2945,
            latitude=48.8584,
            status=PlaceStatus.visited,
            country="France",
            country_iso="FRA",
            province="Paris",
            province_code="FR-75",
        )
    ]
    nearby_items = [
        NearbyPlaceSummary(**search_items[0].model_dump(), distance_km=0.0),
        NearbyPlaceSummary(
            id=p2,
            name="Louvre",
            longitude=2.3376,
            latitude=48.8606,
            status=PlaceStatus.visited,
            country="France",
            country_iso="FRA",
            province="Paris",
            province_code="FR-75",
            distance_km=3.2,
        ),
    ]

    turns = [
        LLMMessage(
            content="",
            tool_calls=[
                LLMToolCall(
                    id="c1",
                    name="search_places",
                    arguments={"country_iso": "FRA"},
                    raw_arguments='{"country_iso":"FRA"}',
                )
            ],
        ),
        LLMMessage(
            content="",
            tool_calls=[
                LLMToolCall(
                    id="c2",
                    name="find_nearby_places",
                    arguments={"longitude": 2.2945, "latitude": 48.8584, "radius_km": 10},
                    raw_arguments='{"longitude":2.2945,"latitude":48.8584,"radius_km":10}',
                )
            ],
        ),
        LLMMessage(
            content="Found Eiffel Tower and Louvre nearby (3.2 km apart).",
            tool_calls=[],
        ),
    ]
    turn_idx = 0

    async def fake_caller(messages, tools=None):
        nonlocal turn_idx
        msg = turns[turn_idx]
        turn_idx += 1
        return msg

    with (
        patch.object(place_service, "list_places", AsyncMock(return_value=(search_items, 1))),
        patch.object(place_service, "find_nearby_places", AsyncMock(return_value=nearby_items)),
    ):
        response = await assistant_service.run_chat(
            _NoWriteDB(),  # type: ignore[arg-type]
            ChatRequest(message="Find my Paris places and anything nearby"),
            llm_caller=fake_caller,
        )

    assert response.degraded is False
    assert response.highlight_place_ids == [str(p1), str(p2)]
    assert [t.name for t in response.tool_calls] == ["search_places", "find_nearby_places"]
    assert response.proposals == []
    assert "Louvre" in response.reply


async def test_tool_loop_respects_max_step_cap(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "llm_max_tool_steps", 2)
    calls = 0

    async def looping_caller(messages, tools=None):
        nonlocal calls
        calls += 1
        return LLMMessage(
            content="",
            tool_calls=[
                LLMToolCall(id=f"c{calls}", name="get_atlas_summary", arguments={}, raw_arguments="{}")
            ],
        )

    fake_summary = AsyncMock(
        return_value=type(
            "S",
            (),
            {
                "countries_visited": 1,
                "places_total": 1,
                "visits_total": 1,
                "model_dump": lambda self, mode="json": {
                    "countries_visited": 1,
                    "provinces_visited": 1,
                    "places_total": 1,
                    "visits_total": 1,
                    "wishlist_count": 0,
                },
            },
        )()
    )
    with patch.object(stats_service, "get_summary", fake_summary):
        response = await assistant_service.run_chat(
            _NoWriteDB(),  # type: ignore[arg-type]
            ChatRequest(message="Loop forever"),
            llm_caller=looping_caller,
        )

    assert calls == 2
    assert len(response.tool_calls) == 2
    assert response.degraded is True
    assert "limit" in response.reply.lower()


async def test_degraded_mode_when_unconfigured(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "llm_api_key", None)
    monkeypatch.setattr(settings, "llm_base_url", None)

    status = assistant_service.get_status()
    assert status.configured is False
    assert status.provider is None

    en = await assistant_service.run_chat(_NoWriteDB(), ChatRequest(message="Where did I go?"))  # type: ignore[arg-type]
    assert en.degraded is True
    assert "LLM_API_KEY" in en.reply

    zh = await assistant_service.run_chat(_NoWriteDB(), ChatRequest(message="我去过哪些国家？"))  # type: ignore[arg-type]
    assert zh.degraded is True
    assert "LLM_API_KEY" in zh.reply


async def test_generate_recap_grounded_fallback_and_llm_json(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "llm_api_key", None)
    monkeypatch.setattr(settings, "llm_base_url", None)

    p1 = uuid4()

    class _FakeRow:
        id = p1
        name = "Eiffel Tower"
        country_name = "France"
        iso_code = "FRA"

    class _RecapDB(_NoWriteDB):
        async def execute(self, stmt):
            class _Res:
                def all(self):
                    return [_FakeRow()]

            return _Res()

        async def scalar(self, stmt):
            return 2

    en = await assistant_service.generate_recap(
        _RecapDB(),  # type: ignore[arg-type]
        RecapRequest(year=2025, country_iso="fra", language="en"),
    )
    assert en.degraded is True
    assert en.stats.places == 1
    assert en.stats.visits == 2
    assert en.stats.countries == 1
    assert en.highlight_place_ids == [str(p1)]
    assert "2025" in en.title
    assert "Eiffel Tower" in en.body

    zh = await assistant_service.generate_recap(
        _RecapDB(),  # type: ignore[arg-type]
        RecapRequest(year=2025, language="zh"),
    )
    assert zh.degraded is True
    assert "2025 年" in zh.title
    assert "2 次到访" in zh.body

    async def llm_recap_caller(messages, tools=None):
        return LLMMessage(
            content='```json\n{"title": "Paris 2025", "body": "Two visits to Eiffel Tower in France."}\n```'
        )

    live = await assistant_service.generate_recap(
        _RecapDB(),  # type: ignore[arg-type]
        RecapRequest(year=2025, language="en"),
        llm_caller=llm_recap_caller,
    )
    assert live.degraded is False
    assert live.title == "Paris 2025"
    assert live.body == "Two visits to Eiffel Tower in France."


async def test_assistant_handles_nullable_optional_args_rejects_nan_and_injects_date():
    captured_messages: list[dict] = []

    async def capture_caller(messages, tools=None):
        captured_messages.extend(messages)
        return LLMMessage(content="ok", tool_calls=[])

    await assistant_service.run_chat(
        _NoWriteDB(),  # type: ignore[arg-type]
        ChatRequest(message="What did I visit yesterday?"),
        llm_caller=capture_caller,
    )
    system_texts = [m["content"] for m in captured_messages if m["role"] == "system"]
    assert any("Today's date is " in text for text in system_texts)

    # NaN coordinates and reversed dates are rejected as invalid arguments (no crash).
    nan_res, _ = await assistant_service.execute_tool(
        _NoWriteDB(),  # type: ignore[arg-type]
        "find_nearby_places",
        {"longitude": float("nan"), "latitude": 48.0},
        [],
        [],
    )
    assert "finite" in nan_res["error"].lower()

    bad_range, _ = await assistant_service.execute_tool(
        _NoWriteDB(),  # type: ignore[arg-type]
        "search_places",
        {"from_date": "2025-10-01", "to_date": "2025-01-01"},
        [],
        [],
    )
    assert "from_date" in bad_range["error"]

    # Explicit null / empty optional args fall back cleanly to defaults.
    with patch.object(place_service, "list_places", AsyncMock(return_value=([], 0))) as mock_list:
        ok_search, _ = await assistant_service.execute_tool(
            _NoWriteDB(),  # type: ignore[arg-type]
            "search_places",
            {"status": "", "limit": None},
            [],
            [],
        )
    assert ok_search["count"] == 0
    assert mock_list.await_args.kwargs["status"] is None
    assert mock_list.await_args.kwargs["limit"] == 20

    with patch.object(place_service, "find_nearby_places", AsyncMock(return_value=[])) as mock_near:
        ok_near, _ = await assistant_service.execute_tool(
            _NoWriteDB(),  # type: ignore[arg-type]
            "find_nearby_places",
            {"longitude": 2.3, "latitude": 48.8, "radius_km": None, "limit": None},
            [],
            [],
        )
    assert ok_near["count"] == 0
    assert mock_near.await_args.kwargs["radius_km"] == 100.0
    assert mock_near.await_args.kwargs["limit"] == 20

    with patch.object(
        geo_service, "lookup_location", AsyncMock(side_effect=HTTPException(status_code=404))
    ):
        proposals = []
        ok_prop, _ = await assistant_service.execute_tool(
            _NoWriteDB(),  # type: ignore[arg-type]
            "propose_create_place",
            {"name": "Null Status Spot", "longitude": 2.3, "latitude": 48.8, "status": None},
            [],
            proposals,
        )
    assert ok_prop["proposed"] is True
    assert proposals[0].data.status == PlaceStatus.visited
