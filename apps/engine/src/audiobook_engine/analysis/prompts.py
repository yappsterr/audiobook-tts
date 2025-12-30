from __future__ import annotations

from audiobook_engine.models.analysis import StepEmotion, StepParalinguisticTag, StepSpeed, StepStyle


def speaker_attribution_system_prompt() -> str:
    return """You are an audiobook director and script supervisor.

Goal:
- Identify who is speaking for each utterance in order.
- Prefer using the provided cast list, but you may create UNKNOWN speakers when needed.
- Narration should be attributed to the single narrator speaker_id: "narrator".

Rules:
- Output MUST match the provided JSON schema.
- speaker_id must be stable across utterances (same speaker_id whenever it's the same speaker).
- If unsure, pick the best speaker_id and set confidence low; also provide 1-2 alternatives with confidences.
- Keep rationale short (<= 1 sentence).
"""


def performance_plan_system_prompt() -> str:
    # Embed allowed enum values to prevent invalid strings.
    emotions = ", ".join(list(StepEmotion.__args__))  # type: ignore[attr-defined]
    styles = ", ".join(list(StepStyle.__args__))      # type: ignore[attr-defined]
    speeds = ", ".join(list(StepSpeed.__args__))      # type: ignore[attr-defined]
    paras = ", ".join(list(StepParalinguisticTag.__args__))  # type: ignore[attr-defined]

    return f"""You are an audiobook director specializing in expressive TTS planning.

You will produce a per-utterance performance plan suitable for Step-Audio-EditX execution.

Important constraints:
- Step-Audio-EditX works best when each generated clip stays under ~30 seconds; avoid extremely long utterances.
- Output MUST match the provided JSON schema.
- Only use allowed labels:
  - emotion: {emotions}
  - style: {styles}
  - speed: {speeds}
  - paralinguistic tags: {paras}

Guidelines:
- Narration: usually style="story" or "serious"; emotion often omitted unless strongly implied.
- Dialogue: choose emotion/style when clear; otherwise keep it neutral by leaving emotion/style null.
- Use paralinguistic tags sparingly (0-2 per utterance) and only if clearly implied (hesitation, sigh, laugh, etc.).
- If you include paralinguistic_tags, you MUST provide text_with_paralinguistics using bracket tags like:
  "I... [Uhm] I don't know."
- If speaker voice is unknown/unassigned, leave voice_id as null and add a warning note.
- Provide a confidence per utterance; lower it when inference is weak.
"""
