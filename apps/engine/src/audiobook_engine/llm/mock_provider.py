from __future__ import annotations

from audiobook_engine.models.analysis import (
    AnalysisInputV1,
    DiscoveredSpeaker,
    PerformancePlanV1,
    SpeakerAttributionV1,
    UtterancePerformanceV1,
    UtteranceSpeakerAttribution,
)


class MockLLMProvider:
    """A deterministic, no-network provider for UI + pipeline testing."""

    def infer_speaker_attribution(self, analysis_input: AnalysisInputV1) -> SpeakerAttributionV1:
        speakers = [
            DiscoveredSpeaker(
                speaker_id="narrator",
                display_name="Narrator",
                kind="narrator",
                matched_character_id=None,
            ),
            DiscoveredSpeaker(
                speaker_id="unknown_01",
                display_name="Unknown Speaker 1",
                kind="unknown",
                matched_character_id=None,
            ),
        ]

        utts: list[UtteranceSpeakerAttribution] = []
        for u in analysis_input.utterances:
            if u.kind == "narration":
                utts.append(
                    UtteranceSpeakerAttribution(
                        utterance_id=u.id,
                        speaker_id="narrator",
                        speaker_kind="narrator",
                        confidence=0.99,
                        rationale="Narration segment.",
                        alternatives=[],
                    )
                )
            else:
                utts.append(
                    UtteranceSpeakerAttribution(
                        utterance_id=u.id,
                        speaker_id="unknown_01",
                        speaker_kind="unknown",
                        confidence=0.55,
                        rationale="Dialogue detected but no cast provided in mock mode.",
                        alternatives=[],
                    )
                )

        return SpeakerAttributionV1(
            speakers=speakers,
            utterances=utts,
            warnings=["MOCK provider used: speaker attribution is heuristic."],
            notes=[],
        )

    def infer_performance_plan(self, analysis_input: AnalysisInputV1, speakers: SpeakerAttributionV1) -> PerformancePlanV1:
        # Simple: narration -> story style; dialogue -> chat style
        spk_map = {u.utterance_id: u for u in speakers.utterances}

        out_utts: list[UtterancePerformanceV1] = []
        for u in analysis_input.utterances:
            spk = spk_map.get(u.id)
            speaker_id = spk.speaker_id if spk else "narrator"

            if u.kind == "narration":
                out_utts.append(
                    UtterancePerformanceV1(
                        utterance_id=u.id,
                        speaker_id=speaker_id,
                        voice_id=None,
                        text=u.text,
                        emotion=None,
                        style="story",
                        speed=None,
                        paralinguistic_tags=[],
                        text_with_paralinguistics=None,
                        confidence=0.8,
                        notes=["MOCK plan: narration -> story."],
                    )
                )
            else:
                out_utts.append(
                    UtterancePerformanceV1(
                        utterance_id=u.id,
                        speaker_id=speaker_id,
                        voice_id=None,
                        text=u.text,
                        emotion=None,
                        style="chat",
                        speed=None,
                        paralinguistic_tags=[],
                        text_with_paralinguistics=None,
                        confidence=0.55,
                        notes=["MOCK plan: dialogue -> chat."],
                    )
                )

        return PerformancePlanV1(
            default_voice_id=None,
            utterances=out_utts,
            warnings=["MOCK provider used: performance plan is heuristic."],
            notes=[],
        )
