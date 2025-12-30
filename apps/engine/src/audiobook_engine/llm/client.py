from __future__ import annotations

import json
from typing import Any, Dict, List, Optional, Type, TypeVar

from pydantic import BaseModel

from .config import LLMConfig, get_llm_config

T = TypeVar("T", bound=BaseModel)

# Lazy singletons (so import doesn't explode if env is missing)
_client = None
_client_cfg: Optional[LLMConfig] = None


def _require_openai():
    try:
        from openai import OpenAI  # type: ignore
        return OpenAI
    except Exception as e:
        raise RuntimeError(
            "Missing dependency: openai. Install it in apps/engine/.venv with: pip install openai"
        ) from e


def get_client() -> tuple[Any, LLMConfig]:
    """
    Returns (OpenAI client, config).
    Works for both:
      - Ollama local OpenAI-compatible API
      - OpenAI cloud API
    """
    global _client, _client_cfg
    cfg = get_llm_config()

    if _client is None or _client_cfg is None or cfg != _client_cfg:
        OpenAI = _require_openai()
        _client_cfg = cfg
        _client = OpenAI(base_url=cfg.base_url, api_key=cfg.api_key)

    return _client, cfg


def chat_json(
    messages: List[Dict[str, str]],
    *,
    schema: Optional[Dict[str, Any]] = None,
    schema_name: str = "response",
    temperature: Optional[float] = None,
    max_tokens: Optional[int] = None,
    seed: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Calls Chat Completions and returns parsed JSON.
    - If schema is provided, tries response_format=json_schema first.
    - Falls back to response_format=json_object if needed.
    """
    client, cfg = get_client()

    temp = cfg.temperature if temperature is None else temperature
    mx = cfg.max_tokens if max_tokens is None else max_tokens
    sd = cfg.seed if seed is None else seed

    req: Dict[str, Any] = {
        "model": cfg.model,
        "messages": messages,
        "temperature": temp,
        "max_tokens": mx,
    }
    if sd is not None:
        req["seed"] = sd

    # Prefer strict JSON schema if provided, but keep a fallback.
    tried_schema = False
    if schema is not None:
        tried_schema = True
        req["response_format"] = {
            "type": "json_schema",
            "json_schema": {
                "name": schema_name,
                "schema": schema,
                "strict": True,
            },
        }
    else:
        req["response_format"] = {"type": "json_object"}

    try:
        resp = client.chat.completions.create(**req)
    except Exception:
        # Fallback for servers/models that don't support json_schema
        if tried_schema:
            req["response_format"] = {"type": "json_object"}
            resp = client.chat.completions.create(**req)
        else:
            raise

    content = (resp.choices[0].message.content or "").strip()
    if not content:
        raise ValueError("LLM returned empty content")

    try:
        return json.loads(content)
    except json.JSONDecodeError as e:
        # Give the caller the raw text for debugging
        raise ValueError(f"LLM did not return valid JSON: {e}\n---\n{content[:2000]}") from e


def chat_parse(
    model_cls: Type[T],
    messages: List[Dict[str, str]],
    *,
    schema_name: str = "response",
    temperature: Optional[float] = None,
    max_tokens: Optional[int] = None,
    seed: Optional[int] = None,
) -> T:
    """
    JSON + Pydantic validation. Uses the model's JSON Schema for response_format when possible.
    """
    schema = model_cls.model_json_schema()
    data = chat_json(
        messages,
        schema=schema,
        schema_name=schema_name,
        temperature=temperature,
        max_tokens=max_tokens,
        seed=seed,
    )
    return model_cls.model_validate(data)
