"""Thin HTTP routes for the AI Footprint Assistant."""

import json
import logging
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from schemas.ai import AIStatusResponse, ChatRequest, ChatResponse, RecapRequest, RecapResponse
from services import assistant as assistant_service
from services.llm import LLMError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/ai", tags=["ai"])


def _format_sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("/status", response_model=AIStatusResponse)
def get_status() -> AIStatusResponse:
    return assistant_service.get_status()


@router.post("/chat", response_model=ChatResponse)
async def chat(
    payload: ChatRequest, db: AsyncSession = Depends(get_db)
) -> ChatResponse:
    try:
        return await assistant_service.run_chat(db, payload)
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/chat/stream")
async def chat_stream(
    request: Request,
    payload: ChatRequest,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    async def event_generator():
        try:
            async for item in assistant_service.stream_chat(db, payload):
                if await request.is_disconnected():
                    logger.info("AI chat stream client disconnected")
                    return
                yield _format_sse(item["event"], item["data"])
        except LLMError as exc:
            yield _format_sse("error", {"detail": str(exc)})
        except Exception:
            logger.exception("Unhandled error during AI chat stream")
            yield _format_sse("error", {"detail": "Internal server error"})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/recap", response_model=RecapResponse)
async def recap(
    payload: RecapRequest, db: AsyncSession = Depends(get_db)
) -> RecapResponse:
    try:
        return await assistant_service.generate_recap(db, payload)
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
