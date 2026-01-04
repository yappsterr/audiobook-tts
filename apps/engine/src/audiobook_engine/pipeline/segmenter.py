from __future__ import annotations

from dataclasses import dataclass
from typing import List, Literal


SegmentKind = Literal["narration", "dialogue", "thought"]


@dataclass
class Segment:
    id: str
    kind: SegmentKind  # narration | dialogue | thought
    text: str


def _is_wrapped(s: str, open_ch: str, close_ch: str) -> bool:
    s = s.strip()
    return len(s) >= 2 and s.startswith(open_ch) and s.endswith(close_ch)


def _looks_like_thought(paragraph: str) -> bool:
    """
    Conservative heuristic for inner monologue:
    - Whole paragraph wrapped in (...) or （...）
    """
    p = paragraph.strip()
    if len(p) < 12:
        return False

    if _is_wrapped(p, "(", ")") or _is_wrapped(p, "（", "）"):
        inner = p[1:-1].strip()
        # Avoid classifying tiny parentheticals like "(continued)"
        if len(inner) < 10:
            return False
        return True

    return False


def _guess_kind(paragraph: str) -> SegmentKind:
    p = paragraph.strip()
    if not p:
        return "narration"

    # Thought before dialogue (thought markers are usually very explicit)
    if _looks_like_thought(p):
        return "thought"

    if p.startswith('"') or p.startswith("'") or p.startswith("「"):
        return "dialogue"

    return "narration"


def segment_text(normalized_text: str) -> List[Segment]:
    paragraphs = [p.strip() for p in normalized_text.split("\n\n") if p.strip()]
    segs: List[Segment] = []
    for i, p in enumerate(paragraphs, start=1):
        segs.append(Segment(id=f"seg_{i:04d}", kind=_guess_kind(p), text=p))
    return segs
