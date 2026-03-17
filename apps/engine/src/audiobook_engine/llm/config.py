from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Optional

from audiobook_engine.llm.runtime import normalize_device_preference, read_llm_runtime


@dataclass(frozen=True)
class LLMConfig:
    provider: str
    base_url: str
    api_key: str
    model: str
    temperature: float
    max_tokens: int
    seed: Optional[int] = None
    ollama_num_ctx: int = 4096
    ollama_keep_alive: str = "30m"
    ollama_device: str = "auto"
    max_concurrency: int = 1


def get_llm_config() -> LLMConfig:
    """
    Unified config for:
      - Ollama local:
          base_url can be http://localhost:11434 or http://localhost:11434/v1
          (client will strip /v1 automatically when using /api/chat)
      - OpenAI remote:
          base_url typically https://api.openai.com/v1

    Env vars (core):
      AUDIOBOOK_LLM_PROVIDER=ollama|openai
      AUDIOBOOK_LLM_BASE_URL=...
      AUDIOBOOK_LLM_API_KEY=...
      AUDIOBOOK_LLM_MODEL=...
      AUDIOBOOK_LLM_TEMPERATURE=0.2
      AUDIOBOOK_LLM_MAX_TOKENS=2048
      AUDIOBOOK_LLM_SEED=1234

    Env vars (Ollama-native):
      AUDIOBOOK_OLLAMA_NUM_CTX=4096 (or higher, e.g. 16384)
      AUDIOBOOK_OLLAMA_KEEP_ALIVE=30m (e.g. 5m, 30m, 2h, -1)
    """
    provider = (os.getenv("AUDIOBOOK_LLM_PROVIDER") or "ollama").strip().lower()
    runtime = read_llm_runtime()

    if provider == "openai":
        base_url = (os.getenv("AUDIOBOOK_LLM_BASE_URL") or "https://api.openai.com/v1").strip()
        api_key = (os.getenv("AUDIOBOOK_LLM_API_KEY") or os.getenv("OPENAI_API_KEY") or "").strip()
        model = (os.getenv("AUDIOBOOK_LLM_MODEL") or "gpt-4o-mini").strip()
    else:
        provider = "ollama"
        base_url = (os.getenv("AUDIOBOOK_LLM_BASE_URL") or "http://localhost:11434/v1").strip()
        api_key = (os.getenv("AUDIOBOOK_LLM_API_KEY") or "ollama").strip()
        default_model = (os.getenv("AUDIOBOOK_LLM_MODEL") or "qwen2.5:14b-instruct").strip()
        model = runtime.model_override or default_model

    temperature = float((os.getenv("AUDIOBOOK_LLM_TEMPERATURE") or "0.2").strip())
    max_tokens = int((os.getenv("AUDIOBOOK_LLM_MAX_TOKENS") or "2048").strip())

    seed_env = (os.getenv("AUDIOBOOK_LLM_SEED") or "").strip()
    seed = int(seed_env) if seed_env else None
    num_ctx_env = (os.getenv("AUDIOBOOK_OLLAMA_NUM_CTX") or "").strip()
    if num_ctx_env:
        ollama_num_ctx = int(num_ctx_env)
    elif runtime.ollama_num_ctx is not None:
        ollama_num_ctx = int(runtime.ollama_num_ctx)
    else:
        ollama_num_ctx = 4096
    ollama_keep_alive = (os.getenv("AUDIOBOOK_OLLAMA_KEEP_ALIVE") or "30m").strip()
    device_env = os.getenv("AUDIOBOOK_OLLAMA_DEVICE")
    if device_env is not None and device_env.strip():
        ollama_device = normalize_device_preference(device_env)
    else:
        ollama_device = runtime.device_preference

    max_concurrency_env = (os.getenv("AUDIOBOOK_LLM_MAX_CONCURRENCY") or "").strip()
    if max_concurrency_env:
        max_concurrency = int(max_concurrency_env)
    elif runtime.max_concurrency is not None:
        max_concurrency = int(runtime.max_concurrency)
    else:
        max_concurrency = 1 if provider == "ollama" else 4

    return LLMConfig(
        provider=provider,
        base_url=base_url,
        api_key=api_key,
        model=model,
        temperature=temperature,
        max_tokens=max_tokens,
        seed=seed,
        ollama_num_ctx=ollama_num_ctx,
        ollama_keep_alive=ollama_keep_alive,
        ollama_device=ollama_device,
        max_concurrency=max_concurrency,
    )
