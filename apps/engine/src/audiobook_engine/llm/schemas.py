from __future__ import annotations

from typing import Any, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator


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

SegmentKind = Literal["narration", "dialogue", "thought"]


def _coerce_str_list(v: Any) -> List[str]:
    """
    LLMs sometimes return:
      - "" instead of []
      - "note" instead of ["note"]
      - ["", "x"] etc
    We coerce gently so validation doesn't explode, while still preferring correct output.
    """
    if v is None:
        return []
    if isinstance(v, str):
        s = v.strip()
        return [] if not s else [s]
    if isinstance(v, list):
        out: List[str] = []
        for x in v:
            if x is None:
                continue
            sx = str(x).strip()
            if sx:
                out.append(sx)
        return out
    return []


class Emotion(BaseModel):
    label: EmotionLabel = "neutral"
    intensity: float = Field(default=0.2, ge=0.0, le=1.0)
    confidence: float = Field(default=0.2, ge=0.0, le=1.0)
    notes: List[str] = Field(default_factory=list)

    @field_validator("notes", mode="before")
    @classmethod
    def _v_notes(cls, v: Any) -> List[str]:
        return _coerce_str_list(v)


class Delivery(BaseModel):
    pace: Pace = "normal"
    pitch: Pitch = "normal"
    energy: Energy = "normal"
    volume: Volume = "normal"
    style: Optional[str] = None


def _default_emotion() -> Emotion:
    return Emotion(label="neutral", intensity=0.2, confidence=0.2, notes=[])


def _default_delivery() -> Delivery:
    return Delivery(pace="normal", pitch="normal", energy="normal", volume="normal", style=None)


class SegmentPlan(BaseModel):
    id: str
    kind: SegmentKind
    speaker: str
    speaker_entity_id: Optional[str] = None
    speaker_persona_id: Optional[str] = None
    speaker_confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    emotion: Emotion = Field(default_factory=_default_emotion)
    delivery: Delivery = Field(default_factory=_default_delivery)

    voice_hint: Optional[str] = None
    notes: List[str] = Field(default_factory=list)

    @field_validator("notes", mode="before")
    @classmethod
    def _v_notes(cls, v: Any) -> List[str]:
        return _coerce_str_list(v)

    @field_validator("speaker_confidence", mode="before")
    @classmethod
    def _v_speaker_confidence(cls, v: Any) -> float:
        if v is None or v == "":
            return 0.0
        return v


class ChapterPerformancePlan(BaseModel):
    version: str = "performance_plan.v1"
    characters_found: List[str] = Field(default_factory=list)
    new_characters: List[str] = Field(default_factory=list)
    segments: List[SegmentPlan]

class RollingSummary(BaseModel):
    version: str = "rolling_summary.v1"
    summary: str = ""
    plot_points: List[str] = Field(default_factory=list)
    characters: List[str] = Field(default_factory=list)

    @field_validator("plot_points", "characters", mode="before")
    @classmethod
    def _v_list_fields(cls, v: Any) -> List[str]:
        return _coerce_str_list(v)

class SegmentSplitPart(BaseModel):
    start: int
    end: int
    text: str
    kind_hint: Optional[SegmentKind] = None
    speaker_hint: Optional[str] = None
    confidence: float = Field(default=0.5, ge=0.0, le=1.0)

class SegmentSplitDecision(BaseModel):
    id: str
    split: bool = False
    parts: List[SegmentSplitPart] = Field(default_factory=list)

class SegmentSplitChunk(BaseModel):
    segments: List[SegmentSplitDecision]
