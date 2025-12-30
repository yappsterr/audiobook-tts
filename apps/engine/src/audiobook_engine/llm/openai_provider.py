from __future__ import annotations

import json

from audiobook_engine.analysis.prompts import (
    performance_plan_system_prompt,
    speaker_attribution_system_prompt,
)
from audiobook_engine.models.analysis import (
    AnalysisInputV1,
    PerformancePlanV1,
    SpeakerAttributionV1,
)
from audiobook_engine.llm.provider import LLMConfig


class OpenAILLMProvider:
    def __init__(self, cfg: LLMConfig):
        try:
            from openai import OpenAI  # type: ignore
        except Exception as e:
            raise RuntimeError(
                "OpenAI provider selected but the 'openai' Python package is not installed. "
                "Install it in apps/engine (e.g. pip install openai)."
            ) from e

        if not cfg.openai_api_key:
            raise RuntimeError("OPENAI_API_KEY is required when AUDIOBOOK_LLM_PROVIDER=openai")

        kwargs = {"api_key": cfg.openai_api_key}
        if cfg.openai_base_url:
            kwargs["base_url"] = cfg.openai_base_url

        self.client = OpenAI(**kwargs)  # type: ignore
        self.model = cfg.openai_model
        self.temperature = cfg.temperature

    def infer_speaker_attribution(self, analysis_input: AnalysisInputV1) -> SpeakerAttributionV1:
        # Uses OpenAI Structured Outputs with Pydantic parsing (responses.parse).
        # See OpenAI docs for structured outputs via Pydantic. :contentReference[oaicite:6]{index=6}
        system = speaker_attribution_system_prompt()
        payload = analysis_input.model_dump()

        resp = self.client.responses.parse(
            model=self.model,
            input=[
                {"role": "system", "content": system},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False, indent=2)},
            ],
            text_format=SpeakerAttributionV1,
            temperature=self.temperature,
        )
        out = resp.output_parsed
        if out is None:
            raise RuntimeError("OpenAI returned no parsed output (possible refusal or schema mismatch).")
        return out

    def infer_performance_plan(self, analysis_input: AnalysisInputV1, speakers: SpeakerAttributionV1) -> PerformancePlanV1:
        system = performance_plan_system_prompt()

        payload = {
            "analysis_input": analysis_input.model_dump(),
            "speaker_attribution": speakers.model_dump(),
        }

        resp = self.client.responses.parse(
            model=self.model,
            input=[
                {"role": "system", "content": system},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False, indent=2)},
            ],
            text_format=PerformancePlanV1,
            temperature=self.temperature,
        )
        out = resp.output_parsed
        if out is None:
            raise RuntimeError("OpenAI returned no parsed output (possible refusal or schema mismatch).")
        return out
