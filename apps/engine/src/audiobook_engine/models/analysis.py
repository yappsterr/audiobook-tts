from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field


# ----------------------------
# Step-Audio-EditX enums (v1)
# ----------------------------
# These are based on Step-Audio-EditX README / CLI usage examples.
# - emotion edit-info examples include: fear, happy, etc.
# - style edit-info examples include: whisper, act_coy, etc.
# - speed edit-info supported: faster, slower, more faster, more slower
# - paralinguistic tags are inserted in text like: "... [Uhm] ..."
#   (See project README examples.)
# ----------------------------

StepEmotion = Literal[
    "happy",
    "angry",
    "sad",
    "fear",
    "surprised",
    "confusion",
    "empathy",
    "embarrass",
    "excited",
    "depressed",
    "admiration",
    "coldness",
    "disgusted",
    "humour",
]

StepStyle = Literal[
    "serious",
    "arrogant",
    "child",
    "older",
    "girl",
    "pure",
    "sister",
    "sweet",
    "exaggerated",
    "ethereal",
    "whisper",
    "generous",
    "recite",
    "act_coy",
    "warm",
    "shy",
    "comfort",
    "authority",
    "chat",
    "radio",
    "soulful",
    "gentle",
    "story",
    "vivid",
    "program",
    "news",
    "advertising",
    "roar",
    "murmur",
    "shout",
    "deeply",
    "loudly",
]

StepSpeed = Literal[
    "faster",
    "slower",
    "more faster",
    "more slower",
]

StepParalinguisticTag = Literal[
    "Breathing",
    "Laughter",
    "Surprise-oh",
    "Confirmation-en",
    "Uhm",
    "Surprise-ah",
    "Surprise-wa",
    "Sigh",
    "Question-ei",
    "Dissatisfaction-hnn",
]


# ----------------------------
# Analysis Input (deterministic)
# ----------------------------

class AnalysisBookInfo(BaseModel):
    id: str
    title: str
    # Keep this light; you can expand later
    metadata: Dict[str, Any] = Field(default_factory=dict)


class AnalysisChapterInfo(BaseModel):
    id: str
    title: str
    volume_number: Optional[int] = None
    chapter_number: Optional[int] = None
    part: Optional[int] = None


class CastCharacter(BaseModel):
    character_id: str
    display_name: str
    aliases: List[str] = Field(default_factory=list)
    notes: str = ""


class VoiceProfile(BaseModel):
    voice_id: str
    display_name: str
    tags: List[str] = Field(default_factory=list)
    notes: str = ""


class AnalysisUtterance(BaseModel):
    id: str
    kind: Literal["narration", "dialogue"]
    text: str


class AnalysisInputV1(BaseModel):
    version: Literal["analysis_input.v1"] = "analysis_input.v1"
    book: AnalysisBookInfo
    chapter: AnalysisChapterInfo
    # Optional future context fields; keep present but empty for now
    cast: List[CastCharacter] = Field(default_factory=list)
    voice_profiles: List[VoiceProfile] = Field(default_factory=list)
    utterances: List[AnalysisUtterance]


# ----------------------------
# Speaker Attribution Output
# ----------------------------

class SpeakerAlternative(BaseModel):
    speaker_id: str
    confidence: float = Field(ge=0.0, le=1.0)


class UtteranceSpeakerAttribution(BaseModel):
    utterance_id: str
    speaker_id: str
    speaker_kind: Literal["narrator", "character", "unknown"]
    confidence: float = Field(ge=0.0, le=1.0)
    rationale: str = ""
    alternatives: List[SpeakerAlternative] = Field(default_factory=list)


class DiscoveredSpeaker(BaseModel):
    speaker_id: str
    display_name: str
    kind: Literal["narrator", "character", "unknown"]
    matched_character_id: Optional[str] = None


class SpeakerAttributionV1(BaseModel):
    version: Literal["speaker_attribution.v1"] = "speaker_attribution.v1"
    speakers: List[DiscoveredSpeaker]
    utterances: List[UtteranceSpeakerAttribution]
    warnings: List[str] = Field(default_factory=list)
    notes: List[str] = Field(default_factory=list)


# ----------------------------
# Performance Plan Output
# ----------------------------

class UtterancePerformanceV1(BaseModel):
    utterance_id: str
    speaker_id: str
    voice_id: Optional[str] = None  # selected voice profile (or None for "needs human")
    text: str

    # Step-Audio-EditX compatible labels (optional edits)
    emotion: Optional[StepEmotion] = None
    style: Optional[StepStyle] = None
    speed: Optional[StepSpeed] = None

    # Paralinguistics: if non-empty, you should also supply text_with_paralinguistics
    paralinguistic_tags: List[StepParalinguisticTag] = Field(default_factory=list)
    text_with_paralinguistics: Optional[str] = None

    confidence: float = Field(ge=0.0, le=1.0)
    notes: List[str] = Field(default_factory=list)


class PerformancePlanV1(BaseModel):
    version: Literal["performance_plan.v1"] = "performance_plan.v1"
    default_voice_id: Optional[str] = None
    utterances: List[UtterancePerformanceV1]
    warnings: List[str] = Field(default_factory=list)
    notes: List[str] = Field(default_factory=list)
