from __future__ import annotations

from typing import List, Literal, Optional

from pydantic import BaseModel, Field


EmotionLabel = Literal[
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
]

Pace = Literal["slow", "normal", "fast"]
Pitch = Literal["low", "normal", "high"]
Energy = Literal["low", "normal", "high"]
Volume = Literal["soft", "normal", "loud"]


class Emotion(BaseModel):
    label: EmotionLabel
    intensity: float = Field(ge=0.0, le=1.0)
    confidence: float = Field(ge=0.0, le=1.0)
    notes: List[str] = Field(default_factory=list)


class Delivery(BaseModel):
    pace: Pace = "normal"
    pitch: Pitch = "normal"
    energy: Energy = "normal"
    volume: Volume = "normal"
    style: Optional[str] = None  # e.g. "whisper", "shout", "sarcastic", etc.


class SegmentPlan(BaseModel):
    id: str
    kind: Literal["narration", "dialogue"]
    speaker: str
    speaker_confidence: float = Field(ge=0.0, le=1.0)
    emotion: Emotion
    delivery: Delivery
    voice_hint: Optional[str] = None  # e.g. "male_elder_01" (placeholder mapping)
    notes: List[str] = Field(default_factory=list)


class ChapterPerformancePlan(BaseModel):
    version: str = "performance_plan.v1"
    characters_found: List[str] = Field(default_factory=list)
    new_characters: List[str] = Field(default_factory=list)
    segments: List[SegmentPlan]
