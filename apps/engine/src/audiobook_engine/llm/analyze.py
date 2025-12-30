from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from .client import chat_parse
from .schemas import ChapterPerformancePlan


SYSTEM_PROMPT = """You are an audiobook performance planner.

You MUST return valid JSON only (no markdown, no code fences).
Annotate each segment with:
- speaker (character name or "narrator" if narration)
- emotion label + intensity (0..1)
- delivery hints (pace/pitch/energy/volume + optional style)
- confidence scores (0..1)

If unsure about speaker, set speaker to "unknown" and lower speaker_confidence.

Use concise notes.
"""


def analyze_chapter_segments(
    segments: List[Dict[str, Any]],
    *,
    book_title: str,
    chapter_title: str,
    known_characters: Optional[List[str]] = None,
) -> ChapterPerformancePlan:
    """
    Given pipeline segments [{id, kind, text}], ask the LLM to produce a performance plan.
    """
    known_characters = known_characters or []

    compact = [
        {
            "id": s.get("id"),
            "kind": s.get("kind") or "narration",
            "text": (s.get("text") or "").strip(),
        }
        for s in segments
        if (s.get("text") or "").strip()
    ]

    user_payload = {
        "book_title": book_title,
        "chapter_title": chapter_title,
        "known_characters": known_characters,
        "segments": compact,
        "rules": {
            "narration_speaker_default": "narrator",
            "speaker_confidence_range": [0.0, 1.0],
            "emotion_intensity_range": [0.0, 1.0],
        },
        "emotion_labels": [
            "neutral",
            "joy",
            "sadness",
            "anger",
            "fear",
            "disgust",
            "surprise",
            "anxious",
            "calm",
            "tense",
            "amused",
            "embarrassed",
            "determined",
            "tired",
            "excited",
            "other",
        ],
    }

    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {
            "role": "user",
            "content": (
                "Create a ChapterPerformancePlan JSON.\n\n"
                "IMPORTANT:\n"
                "- Output JSON only.\n"
                "- Every input segment must produce exactly one output segment plan (same id).\n"
                "- For narration segments, speaker should usually be 'narrator'.\n"
                "- If a character is not in known_characters, add them to new_characters.\n\n"
                f"INPUT:\n{json.dumps(user_payload, ensure_ascii=False)}"
            ),
        },
    ]

    return chat_parse(
        ChapterPerformancePlan,
        messages,
        schema_name="chapter_performance_plan_v1",
    )
