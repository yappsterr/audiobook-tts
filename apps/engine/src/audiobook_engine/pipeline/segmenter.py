from __future__ import annotations

from dataclasses import dataclass
from typing import List


@dataclass
class Segment:
    id: str
    kind: str  # narration | dialogue
    text: str


def _guess_kind(paragraph: str) -> str:
    p = paragraph.strip()
    if not p:
        return "narration"
    # very naive heuristic: paragraph starts with a quote
    if p.startswith('"') or p.startswith("'"):
        return "dialogue"
    return "narration"


def segment_text(normalized_text: str) -> List[Segment]:
    paragraphs = [p.strip() for p in normalized_text.split("\n\n") if p.strip()]
    segs: List[Segment] = []
    for i, p in enumerate(paragraphs, start=1):
        segs.append(Segment(id=f"seg_{i:04d}", kind=_guess_kind(p), text=p))
    return segs
