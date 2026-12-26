"""OpenAI-compatible async HTTP client for chat completions."""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import httpx

from core.config import settings

logger = logging.getLogger(__name__)

_shared_http_client: httpx.AsyncClient | None = None


def _get_shared_http_client() -> httpx.AsyncClient:
    global _shared_http_client
    if _shared_http_client is None or _shared_http_client.is_closed:
        _shared_http_client = httpx.AsyncClient(
            limits=httpx.Limits(max_connections=32, max_keepalive_connections=16)
        )
    return _shared_http_client


async def close_http_client() -> None:
    global _shared_http_client
    if _shared_http_client is not None and not _shared_http_client.is_closed:
        await _shared_http_client.aclose()
    _shared_http_client = None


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
    usage: dict[str, int] | None = None


@dataclass(slots=True)
class LLMStreamEvent:
    delta: str | None = None
    message: LLMMessage | None = None


def _extract_usage(raw_usage: Any) -> dict[str, int] | None:
    if not isinstance(raw_usage, dict):
        return None
    usage: dict[str, int] = {}
    for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
        val = raw_usage.get(key)
        if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
            usage[key] = val
    return usage or None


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


def _prepare_request(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None,
    *,
    base_url: str | None,
    api_key: str | None,
    model: str | None,
    timeout_seconds: float | None,
    stream: bool,
) -> tuple[str, dict[str, str], dict[str, Any], float, str | None]:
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
    if stream:
        payload["stream"] = True
    if tools:
        payload["tools"] = tools
        payload["tool_choice"] = "auto"

    return endpoint, headers, payload, resolved_timeout, resolved_key


def _parse_completion_payload(data: Any) -> LLMMessage:
    try:
        if not isinstance(data, dict):
            raise TypeError("payload")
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
    usage = _extract_usage(data.get("usage"))
    return LLMMessage(content=text_content, tool_calls=tool_calls, usage=usage)


def _raise_http_status_error(status: int) -> None:
    logger.warning(
        "LLM provider returned error status",
        extra={"path": "/chat/completions", "status_code": status},
    )
    safe_hint = ""
    if status in (401, 403):
        safe_hint = " Check the configured LLM credentials."
    raise LLMError(f"The AI provider returned HTTP {status}.{safe_hint}")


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
    endpoint, headers, payload, resolved_timeout, resolved_key = _prepare_request(
        messages,
        tools,
        base_url=base_url,
        api_key=api_key,
        model=model,
        timeout_seconds=timeout_seconds,
        stream=False,
    )

    client = http_client or _get_shared_http_client()
    try:
        response = await client.post(
            endpoint, headers=headers, json=payload, timeout=resolved_timeout
        )
        response.raise_for_status()
    except httpx.TimeoutException as exc:
        logger.warning("LLM request timed out", extra={"path": "/chat/completions"})
        raise LLMError("The AI provider timed out. Please try again.") from exc
    except httpx.HTTPStatusError as exc:
        _raise_http_status_error(exc.response.status_code)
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
    except ValueError as exc:
        logger.warning("LLM provider returned malformed payload", extra={"path": "/chat/completions"})
        raise LLMError("The AI provider returned an invalid response payload.") from exc

    return _parse_completion_payload(data)


async def stream_chat_completions(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    *,
    base_url: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    timeout_seconds: float | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> AsyncIterator[LLMStreamEvent]:
    endpoint, headers, payload, resolved_timeout, resolved_key = _prepare_request(
        messages,
        tools,
        base_url=base_url,
        api_key=api_key,
        model=model,
        timeout_seconds=timeout_seconds,
        stream=True,
    )

    async def _consume(client: httpx.AsyncClient) -> AsyncIterator[LLMStreamEvent]:
        content_parts: list[str] = []
        tool_accum: dict[int, dict[str, Any]] = {}
        usage: dict[str, int] | None = None

        try:
            async with client.stream(
                "POST", endpoint, headers=headers, json=payload, timeout=resolved_timeout
            ) as response:
                if response.is_error:
                    await response.aread()
                    _raise_http_status_error(response.status_code)

                content_type = response.headers.get("content-type", "").lower()
                if "application/json" in content_type:
                    raw_body = await response.aread()
                    try:
                        parsed_json = json.loads(raw_body.decode("utf-8"))
                    except (UnicodeDecodeError, ValueError) as exc:
                        raise LLMError("The AI provider returned an invalid response payload.") from exc
                    msg = _parse_completion_payload(parsed_json)
                    if msg.content and not msg.tool_calls:
                        yield LLMStreamEvent(delta=msg.content)
                    yield LLMStreamEvent(message=msg)
                    return

                async for line in response.aiter_lines():
                    stripped = line.strip()
                    if not stripped or stripped.startswith(":"):
                        continue
                    if not stripped.startswith("data:"):
                        continue
                    raw_data = stripped[5:].strip()
                    if raw_data == "[DONE]":
                        break
                    try:
                        chunk = json.loads(raw_data)
                    except ValueError as exc:
                        logger.warning(
                            "LLM provider returned malformed stream chunk",
                            extra={"path": "/chat/completions"},
                        )
                        raise LLMError("The AI provider returned an invalid stream chunk.") from exc
                    if not isinstance(chunk, dict):
                        continue
                    chunk_usage = _extract_usage(chunk.get("usage"))
                    if chunk_usage is not None:
                        usage = chunk_usage
                    choices = chunk.get("choices")
                    if not isinstance(choices, list) or not choices:
                        continue
                    first = choices[0]
                    if not isinstance(first, dict):
                        continue
                    delta = first.get("delta")
                    if not isinstance(delta, dict):
                        continue

                    delta_content = delta.get("content")
                    if isinstance(delta_content, str) and delta_content:
                        content_parts.append(delta_content)
                        yield LLMStreamEvent(delta=delta_content)

                    raw_tcs = delta.get("tool_calls")
                    if isinstance(raw_tcs, list):
                        for item in raw_tcs:
                            if not isinstance(item, dict):
                                continue
                            raw_idx = item.get("index")
                            item_id = item.get("id")
                            if isinstance(raw_idx, int) and raw_idx >= 0:
                                idx = raw_idx
                            elif (not isinstance(item_id, str) or not item_id) and tool_accum:
                                # Continuation chunk without an explicit index appends to the latest tool call.
                                idx = max(tool_accum)
                            else:
                                idx = len(tool_accum)
                            entry = tool_accum.setdefault(
                                idx, {"id": "", "name": "", "arguments": []}
                            )
                            if isinstance(item_id, str) and item_id:
                                entry["id"] = item_id
                            fn = item.get("function")
                            if isinstance(fn, dict):
                                fn_name = fn.get("name")
                                if isinstance(fn_name, str) and fn_name:
                                    entry["name"] += fn_name
                                fn_args = fn.get("arguments")
                                if isinstance(fn_args, str) and fn_args:
                                    entry["arguments"].append(fn_args)
                                elif isinstance(fn_args, dict):
                                    entry["arguments"].append(json.dumps(fn_args, ensure_ascii=False))
        except httpx.TimeoutException as exc:
            logger.warning("LLM stream timed out", extra={"path": "/chat/completions"})
            raise LLMError("The AI provider timed out. Please try again.") from exc
        except httpx.RequestError as exc:
            safe_detail = _redact_secret(str(exc), resolved_key)
            logger.warning(
                "LLM stream failed before completing: %s",
                safe_detail,
                extra={"path": "/chat/completions"},
            )
            raise LLMError("Could not reach the configured AI provider.") from exc

        tool_calls = [
            _parse_tool_call(
                {
                    "id": entry["id"] or f"call_{order_idx}",
                    "function": {
                        "name": entry["name"],
                        "arguments": "".join(entry["arguments"]),
                    },
                },
                order_idx,
            )
            for order_idx, (_, entry) in enumerate(sorted(tool_accum.items()))
        ]
        yield LLMStreamEvent(
            message=LLMMessage(
                content="".join(content_parts),
                tool_calls=tool_calls,
                usage=usage,
            )
        )

    client = http_client or _get_shared_http_client()
    async for event in _consume(client):
        yield event
