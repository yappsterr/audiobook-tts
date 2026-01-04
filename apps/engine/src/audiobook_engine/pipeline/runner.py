from __future__ import annotations

from dataclasses import asdict
from typing import Any, Dict

from .annotator import annotate_segments
from .normalizer import normalize_text
from .segmenter import segment_text


def run_pipeline(raw_text: str) -> Dict[str, Any]:
    normalized = normalize_text(raw_text)
    segments = segment_text(normalized)
    annotations = annotate_segments(segments)

    # A super simple “tts script” output for now:
    # (You can later replace this with SSML, speaker tags, etc.)
    tts_lines = []
    for seg in annotations:
        kind = (seg.get("kind") or "narration").strip().lower()
        if kind == "dialogue":
            prefix = "[DIALOGUE]"
        elif kind == "thought":
            prefix = "[THOUGHT]"
        else:
            prefix = "[NARRATION]"
        tts_lines.append(f"{prefix} {seg.get('text','').strip()}")
    tts_script = "\n\n".join(tts_lines).strip() + "\n"

    return {
        "normalized_text": normalized,
        "segments": [asdict(s) for s in segments],
        "annotations": annotations,
        "tts_script": tts_script,
        "stats": {
            "segment_count": len(segments),
            "char_count": len(normalized),
        },
    }
