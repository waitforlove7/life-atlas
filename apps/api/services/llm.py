"""OpenAI-compatible async HTTP client for chat completions."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any

import httpx

from core.config import settings

logger = logging.getLogger(__name__)


class LLMError(RuntimeError):
    """Raised when the upstream LLM request fails or returns an invalid payload."""


@dataclass(slots=True)
class LLMToolCall:
    id: str
    name: str
    arguments: dict[str, Any] = field(default_factory=dict)
    raw_arguments: str = "{}"
    parse_error: str | None = None


@dataclass(slots=True)
class LLMMessage:
    content: str = ""
    tool_calls: list[LLMToolCall] = field(default_factory=list)


def _redact_secret(text: str, secret: str | None) -> str:
    if not secret:
        return text
    return text.replace(secret, "[REDACTED]")


def _parse_tool_call(raw: dict[str, Any], index: int) -> LLMToolCall:
    call_id = str(raw.get("id") or f"call_{index}")
    fn = raw.get("function") or {}
    name = str(fn.get("name") or "")
    raw_args = fn.get("arguments")

    if isinstance(raw_args, dict):
        return LLMToolCall(
            id=call_id,
            name=name,
            arguments=raw_args,
            raw_arguments=json.dumps(raw_args, ensure_ascii=False),
        )
    if raw_args is None or raw_args == "":
        return LLMToolCall(id=call_id, name=name, arguments={}, raw_arguments="{}")
    if not isinstance(raw_args, str):
        return LLMToolCall(
            id=call_id,
            name=name,
            arguments={},
            raw_arguments=str(raw_args),
            parse_error="Tool arguments must be a JSON object",
        )
    try:
        parsed = json.loads(raw_args)
    except json.JSONDecodeError as exc:
        return LLMToolCall(
            id=call_id,
            name=name,
            arguments={},
            raw_arguments=raw_args,
            parse_error=f"Invalid JSON tool arguments: {exc.msg}",
        )
    if not isinstance(parsed, dict):
        return LLMToolCall(
            id=call_id,
            name=name,
            arguments={},
            raw_arguments=raw_args,
            parse_error="Tool arguments JSON must decode to an object",
        )
    return LLMToolCall(id=call_id, name=name, arguments=parsed, raw_arguments=raw_args)


async def chat_completions(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    *,
    base_url: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    timeout_seconds: float | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> LLMMessage:
    resolved_base_url = (base_url or settings.resolved_llm_base_url or "").strip()
    if not resolved_base_url:
        raise LLMError("LLM endpoint is not configured")

    resolved_key = (settings.llm_api_key if api_key is None else api_key) or ""
    resolved_key = resolved_key.strip() or None
    resolved_model = (model or settings.llm_model).strip()
    resolved_timeout = settings.llm_timeout_seconds if timeout_seconds is None else timeout_seconds

    endpoint = f"{resolved_base_url.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if resolved_key:
        headers["Authorization"] = f"Bearer {resolved_key}"

    payload: dict[str, Any] = {
        "model": resolved_model,
        "messages": messages,
        "temperature": 0.2,
    }
    if tools:
        payload["tools"] = tools
        payload["tool_choice"] = "auto"

    try:
        if http_client is not None:
            response = await http_client.post(
                endpoint, headers=headers, json=payload, timeout=resolved_timeout
            )
        else:
            async with httpx.AsyncClient(timeout=resolved_timeout) as client:
                response = await client.post(endpoint, headers=headers, json=payload)
        response.raise_for_status()
    except httpx.TimeoutException as exc:
        logger.warning("LLM request timed out", extra={"path": "/chat/completions"})
        raise LLMError("The AI provider timed out. Please try again.") from exc
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        logger.warning(
            "LLM provider returned error status",
            extra={"path": "/chat/completions", "status_code": status},
        )
        safe_hint = ""
        if status in (401, 403):
            safe_hint = " Check the configured LLM credentials."
        raise LLMError(f"The AI provider returned HTTP {status}.{safe_hint}") from exc
    except httpx.RequestError as exc:
        safe_detail = _redact_secret(str(exc), resolved_key)
        logger.warning(
            "LLM request failed before receiving a response: %s",
            safe_detail,
            extra={"path": "/chat/completions"},
        )
        raise LLMError("Could not reach the configured AI provider.") from exc

    try:
        data = response.json()
        choices = data.get("choices")
        if not isinstance(choices, list) or not choices:
            raise KeyError("choices")
        message = choices[0]["message"]
        if not isinstance(message, dict):
            raise TypeError("message")
    except (ValueError, KeyError, TypeError, IndexError) as exc:
        logger.warning("LLM provider returned malformed payload", extra={"path": "/chat/completions"})
        raise LLMError("The AI provider returned an invalid response payload.") from exc

    content = message.get("content")
    text_content = content if isinstance(content, str) else ""
    raw_tool_calls = message.get("tool_calls") or []
    tool_calls = (
        [_parse_tool_call(item, idx) for idx, item in enumerate(raw_tool_calls) if isinstance(item, dict)]
        if isinstance(raw_tool_calls, list)
        else []
    )
    return LLMMessage(content=text_content, tool_calls=tool_calls)
