from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Protocol

from audiobook_engine.models.analysis import AnalysisInputV1, PerformancePlanV1, SpeakerAttributionV1


@dataclass
class LLMConfig:
    provider: str = "mock"  # mock | openai
    openai_api_key: str | None = None
    openai_model: str = "gpt-4o-mini"
    openai_base_url: str | None = None
    temperature: float = 0.2


def load_llm_config() -> LLMConfig:
    provider = os.getenv("AUDIOBOOK_LLM_PROVIDER", "mock").strip().lower()
    return LLMConfig(
        provider=provider,
        openai_api_key=os.getenv("OPENAI_API_KEY"),
        openai_model=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
        openai_base_url=os.getenv("OPENAI_BASE_URL"),
        temperature=float(os.getenv("OPENAI_TEMPERATURE", "0.2")),
    )


class LLMProvider(Protocol):
    def infer_speaker_attribution(self, analysis_input: AnalysisInputV1) -> SpeakerAttributionV1: ...
    def infer_performance_plan(
        self, analysis_input: AnalysisInputV1, speakers: SpeakerAttributionV1
    ) -> PerformancePlanV1: ...


def get_llm_provider() -> LLMProvider:
    cfg = load_llm_config()

    if cfg.provider == "mock":
        from .mock_provider import MockLLMProvider
        return MockLLMProvider()

    if cfg.provider == "openai":
        from .openai_provider import OpenAILLMProvider
        return OpenAILLMProvider(cfg)

    raise RuntimeError(f"Unknown AUDIOBOOK_LLM_PROVIDER: {cfg.provider!r}")
