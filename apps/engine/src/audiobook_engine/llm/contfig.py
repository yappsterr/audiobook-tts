from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class LLMConfig:
    provider: str  # "ollama" | "openai"
    base_url: str
    api_key: str
    model: str
    temperature: float
    max_tokens: int
    seed: Optional[int] = None


def get_llm_config() -> LLMConfig:
    """
    Unified config for:
      - Ollama local (OpenAI-compatible): http://localhost:11434/v1
      - OpenAI remote: https://api.openai.com/v1

    Env vars:
      AUDIOBOOK_LLM_PROVIDER=ollama|openai
      AUDIOBOOK_LLM_BASE_URL=...
      AUDIOBOOK_LLM_API_KEY=...
      AUDIOBOOK_LLM_MODEL=...
      AUDIOBOOK_LLM_TEMPERATURE=0.2
      AUDIOBOOK_LLM_MAX_TOKENS=2048
      AUDIOBOOK_LLM_SEED=1234
    """
    provider = (os.getenv("AUDIOBOOK_LLM_PROVIDER") or "ollama").strip().lower()

    if provider == "openai":
        base_url = (os.getenv("AUDIOBOOK_LLM_BASE_URL") or "https://api.openai.com/v1").strip()
        api_key = (os.getenv("AUDIOBOOK_LLM_API_KEY") or os.getenv("OPENAI_API_KEY") or "").strip()
        model = (os.getenv("AUDIOBOOK_LLM_MODEL") or "gpt-4o-mini").strip()
    else:
        provider = "ollama"
        base_url = (os.getenv("AUDIOBOOK_LLM_BASE_URL") or "http://localhost:11434/v1").strip()
        api_key = (os.getenv("AUDIOBOOK_LLM_API_KEY") or "ollama").strip()  # dummy key is fine
        model = (os.getenv("AUDIOBOOK_LLM_MODEL") or "qwen2.5:14b-instruct").strip()

    temperature = float((os.getenv("AUDIOBOOK_LLM_TEMPERATURE") or "0.2").strip())
    max_tokens = int((os.getenv("AUDIOBOOK_LLM_MAX_TOKENS") or "2048").strip())

    seed_env = (os.getenv("AUDIOBOOK_LLM_SEED") or "").strip()
    seed = int(seed_env) if seed_env else None

    return LLMConfig(
        provider=provider,
        base_url=base_url,
        api_key=api_key,
        model=model,
        temperature=temperature,
        max_tokens=max_tokens,
        seed=seed,
    )
