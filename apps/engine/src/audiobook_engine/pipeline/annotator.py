from __future__ import annotations

from dataclasses import asdict
from typing import Any, Dict, List

from .segmenter import Segment


def annotate_segments(segments: List[Segment]) -> List[Dict[str, Any]]:
    """Very small MVP annotator.

    Later this can infer speaker IDs, emotions, etc.
    """
    out: List[Dict[str, Any]] = []
    for s in segments:
        d = asdict(s)
        d["speaker"] = None
        d["notes"] = []
        out.append(d)
    return out
