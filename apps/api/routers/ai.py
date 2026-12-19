"""Thin HTTP routes for the AI Footprint Assistant."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from schemas.ai import AIStatusResponse, ChatRequest, ChatResponse, RecapRequest, RecapResponse
from services import assistant as assistant_service
from services.llm import LLMError

router = APIRouter(prefix="/ai", tags=["ai"])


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


@router.post("/recap", response_model=RecapResponse)
async def recap(
    payload: RecapRequest, db: AsyncSession = Depends(get_db)
) -> RecapResponse:
    try:
        return await assistant_service.generate_recap(db, payload)
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
