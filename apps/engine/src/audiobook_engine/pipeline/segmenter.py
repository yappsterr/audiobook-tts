from __future__ import annotations

from dataclasses import dataclass
from typing import List, Literal

SegmentKind = Literal["narration", "dialogue", "thought"]

@dataclass
class Segment:
    id: str
    kind: SegmentKind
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
        if len(inner) < 10:
            return False
        return True

    return False

def _guess_kind(paragraph: str) -> SegmentKind:
    p = paragraph.strip()
    if not p:
        return "narration"
    if _looks_like_thought(p):
        return "thought"

    if p.startswith('"') or p.startswith("'") or p.startswith("「"):
        return "dialogue"

    return "narration"

def _is_junk_paragraph(paragraph: str) -> bool:
    """
    Drop common site boilerplate that should not become audiobook segments.
    """
    p = paragraph.strip()
    if not p:
        return True
    low = p.lower()
    if "support us" in low:
        return True
    if "unlock early access" in low:
        return True
    if "paypal checkout" in low or "debit" in low or "credit card" in low:
        return True
    if "buy me a coffee" in low or "buymeacoffee" in low or "ko-fi" in low:
        return True
    if "project gb" in low or "project gender bender" in low:
        return True
    if "leave a comment" in low:
        return True
    if "share this" in low:
        return True
    if "index" == low or "index" in low:
        return True
    return False

def segment_text(normalized_text: str) -> List[Segment]:
    paragraphs = [p.strip() for p in normalized_text.split("\n\n") if p.strip()]
    segs: List[Segment] = []
    seg_idx = 1
    for p in paragraphs:
        if _is_junk_paragraph(p):
            continue
        segs.append(Segment(id=f"seg_{seg_idx:04d}", kind=_guess_kind(p), text=p))
        seg_idx += 1
    return segs
