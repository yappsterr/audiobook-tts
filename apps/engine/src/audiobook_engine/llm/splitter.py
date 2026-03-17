from __future__ import annotations

import json
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .client import chat_parse
from .schemas import SegmentKind, SegmentSplitChunk, SegmentSplitDecision, SegmentSplitPart

logger = logging.getLogger(__name__)

class _SplitStopRequested(RuntimeError):
    """Internal: raised to abort an in-flight split when the user hits Stop."""

class _SplitPauseRequested(RuntimeError):
    """Internal: raised to pause an in-flight split when the user hits Pause."""
SPLIT_SYSTEM_PROMPT = """You are a segmentation assistant.

You MUST output JSON only (no markdown, no code fences, no commentary).

Task:
- For each input segment, decide if it should be split into multiple sub-parts
  because it mixes multiple speakers/voices (e.g., inner thought + narration),
  or distinct utterances.

Hard rules:
- Do NOT invent or rewrite text.
- If split=false, parts MUST be [].
- If split=true, parts MUST cover the full original text contiguously, with no gaps or overlaps.
- Each part MUST include start/end offsets into the original text AND the exact substring.
- Do NOT split unless clearly justified.

Hints:
- Use kind_hint (narration/dialogue/thought) only when obvious; otherwise null.
- Use speaker_hint only when strongly implied; otherwise null.

Return JSON only.
"""

def _env_int(name: str, default: int) -> int:
    try:
        return int((os.getenv(name) or str(default)).strip())
    except Exception:
        return default

def _env_float(name: str, default: float) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        return float(raw)
    except Exception:
        return default

def _append_trace(path: Optional[Path], obj: Dict[str, Any]) -> None:
    if not path:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")
    except Exception:
        return

def _append_traces(paths: List[Path], obj: Dict[str, Any]) -> None:
    for path in paths:
        _append_trace(path, obj)

def _alpha_suffix(idx: int) -> str:
    if idx < 26:
        return chr(ord("a") + idx)
    return str(idx + 1)

@dataclass
class _Chunk:
    target: List[Dict[str, Any]]
    target_chars: int

def _make_chunks(segs: List[Dict[str, Any]], *, max_chars: int, max_segs: int) -> List[_Chunk]:
    chunks: List[_Chunk] = []
    n = len(segs)
    i = 0
    while i < n:
        target: List[Dict[str, Any]] = []
        total_chars = 0
        while i < n and len(target) < max_segs:
            cost = len(segs[i]["text"]) + 60
            if target and (total_chars + cost) > max_chars:
                break
            target.append(segs[i])
            total_chars += cost
            i += 1
        chunks.append(_Chunk(target=target, target_chars=total_chars))
    return chunks

def _read_control(path: Optional[Path]) -> Dict[str, Any]:
    if not path:
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}

def _should_stop(path: Optional[Path]) -> bool:
    state = _read_control(path)
    return bool(state.get("stop"))

def _should_pause(path: Optional[Path]) -> bool:
    state = _read_control(path)
    return bool(state.get("paused"))

def _validate_parts(text: str, parts: List[SegmentSplitPart]) -> Tuple[bool, str]:
    if len(parts) < 2:
        return False, "need at least 2 parts"
    parts_sorted = sorted(parts, key=lambda p: p.start)
    if parts_sorted[0].start != 0:
        return False, "first part must start at 0"
    if parts_sorted[-1].end != len(text):
        return False, "last part must end at len(text)"
    prev_end = 0
    for p in parts_sorted:
        if p.start < 0 or p.end > len(text) or p.start >= p.end:
            return False, "invalid start/end"
        if p.start != prev_end:
            return False, "parts must be contiguous"
        if text[p.start : p.end] != p.text:
            return False, "part text does not match substring"
        prev_end = p.end
    return True, ""

def _normalize_decisions(
    seg_text_by_id: Dict[str, str],
    decisions: List[SegmentSplitDecision],
    *,
    min_conf: float,
) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for d in decisions:
        sid = d.id
        if not d.split:
            continue
        text = seg_text_by_id.get(sid)
        if not isinstance(text, str) or not text:
            continue
        parts = list(d.parts or [])
        ok, err = _validate_parts(text, parts)
        if not ok:
            logger.debug("split.reject id=%s reason=%s", sid, err)
            continue
        min_part_conf = min((p.confidence or 0.0) for p in parts)
        if min_part_conf < min_conf:
            logger.debug("split.reject id=%s reason=min_conf %.2f", sid, min_part_conf)
            continue

        parts_sorted = sorted(parts, key=lambda p: p.start)
        parts_out: List[Dict[str, Any]] = []
        for idx, p in enumerate(parts_sorted):
            sub_id = f"{sid}#{_alpha_suffix(idx)}"
            parts_out.append(
                {
                    "id": sub_id,
                    "start": p.start,
                    "end": p.end,
                    "text": p.text,
                    "kind_hint": p.kind_hint,
                    "speaker_hint": p.speaker_hint,
                    "confidence": p.confidence,
                }
            )

        out.append({"id": sid, "parts": parts_out})
    return out

def split_chapter_segments(
    segments: List[Dict[str, Any]],
    *,
    book_title: str,
    chapter_title: str,
    trace_path: Optional[Path] = None,
    mirror_trace_path: Optional[Path] = None,
    control_path: Optional[Path] = None,
) -> Dict[str, Any]:
    segs: List[Dict[str, Any]] = []
    for s in segments:
        txt = s.get("text")
        if not isinstance(txt, str):
            continue
        txt = txt.strip()
        if not txt:
            continue
        segs.append(
            {
                "id": str(s.get("id")),
                "kind": str(s.get("kind") or "narration"),
                "text": txt,
            }
        )

    result: Dict[str, Any] = {"version": "segment_splits.v1", "segments": []}
    if not segs:
        return result

    trace_paths = [p for p in (trace_path, mirror_trace_path) if p]

    max_chars = _env_int("AUDIOBOOK_LLM_SPLIT_MAX_CHARS", 6000)
    max_segs = _env_int("AUDIOBOOK_LLM_SPLIT_MAX_SEGS", 12)
    min_conf = _env_float("AUDIOBOOK_LLM_SPLIT_MIN_CONF", 0.65)
    split_retries = _env_int("AUDIOBOOK_LLM_SPLIT_RETRIES", 1)
    control_poll_s = _env_float("AUDIOBOOK_LLM_CONTROL_POLL_S", 0.25)
    pause_logged = False
    control_check_at = 0.0

    chunks = _make_chunks(segs, max_chars=max_chars, max_segs=max_segs)
    seg_text_by_id = {s["id"]: s["text"] for s in segs}

    t0 = time.monotonic()
    _append_traces(
        trace_paths,
        {
            "event": "split_start",
            "chunk_count": len(chunks),
            "segment_count": len(segs),
            "ts": time.time(),
        },
    )

    for ci, ch in enumerate(chunks, start=1):
        while _should_pause(control_path):
            if _should_stop(control_path):
                result["stopped"] = True
                _append_traces(
                    trace_paths,
                    {
                        "event": "split_stopped",
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "ts": time.time(),
                    },
                )
                break
            if not pause_logged:
                pause_logged = True
                _append_traces(
                    trace_paths,
                    {
                        "event": "split_paused",
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "ts": time.time(),
                    },
                )
            time.sleep(control_poll_s)

        if result.get("stopped"):
            break

        if pause_logged:
            pause_logged = False
            _append_traces(
                trace_paths,
                {
                    "event": "split_resumed",
                    "chunk": f"{ci}/{len(chunks)}",
                    "chunk_index": ci - 1,
                    "ts": time.time(),
                },
            )

        if _should_stop(control_path):
            result["stopped"] = True
            _append_traces(
                trace_paths,
                {
                    "event": "split_stopped",
                    "chunk": f"{ci}/{len(chunks)}",
                    "chunk_index": ci - 1,
                    "ts": time.time(),
                },
            )
            break

        target = ch.target
        target_ids = [t["id"] for t in target]
        payload = {
            "book_title": book_title,
            "chapter_title": chapter_title,
            "segments": target,
        }

        _append_traces(
            trace_paths,
            {
                "event": "split_chunk_start",
                "chunk": f"{ci}/{len(chunks)}",
                "chunk_index": ci - 1,
                "target_count": len(target),
                "target_chars": ch.target_chars,
                "target_ids_preview": target_ids[:3],
                "ts": time.time(),
            },
        )

        def messages() -> List[Dict[str, str]]:
            return [
                {"role": "system", "content": SPLIT_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        "Return JSON {segments:[...]}. One entry per input segment id.\n"
                        "If no split is needed, set split=false and parts=[].\n"
                        "When splitting, parts must cover the full original text contiguously.\n"
                        "Each part requires start,end,text,kind_hint,speaker_hint,confidence.\n"
                        "Output JSON only.\n\nINPUT:\n" + json.dumps(payload, ensure_ascii=False)
                    ),
                },
            ]

        def on_split_event(ev: Dict[str, Any]) -> None:
            nonlocal pause_logged, control_check_at
            now = time.monotonic()
            if now < control_check_at:
                return
            control_check_at = now + control_poll_s

            if _should_stop(control_path):
                raise _SplitStopRequested("Stopped by user")

            if _should_pause(control_path):
                if not pause_logged:
                    pause_logged = True
                    _append_traces(
                        trace_paths,
                        {
                            "event": "split_paused",
                            "chunk": f"{ci}/{len(chunks)}",
                            "chunk_index": ci - 1,
                            "ts": time.time(),
                        },
                    )
                raise _SplitPauseRequested("Paused by user")

        plan: Optional[SegmentSplitChunk] = None
        attempt = 0
        while attempt <= split_retries:
            try:
                plan = chat_parse(
                    SegmentSplitChunk,
                    messages(),
                    schema_name=f"segment_split_chunk_{ci}",
                    on_event=on_split_event,
                )
                break
            except _SplitPauseRequested:
                while _should_pause(control_path):
                    if _should_stop(control_path):
                        result["stopped"] = True
                        _append_traces(
                            trace_paths,
                            {
                                "event": "split_stopped",
                                "chunk": f"{ci}/{len(chunks)}",
                                "chunk_index": ci - 1,
                                "ts": time.time(),
                            },
                        )
                        break
                    time.sleep(control_poll_s)

                if result.get("stopped"):
                    break

                if pause_logged:
                    pause_logged = False
                    _append_traces(
                        trace_paths,
                        {
                            "event": "split_resumed",
                            "chunk": f"{ci}/{len(chunks)}",
                            "chunk_index": ci - 1,
                            "ts": time.time(),
                        },
                    )
                continue
            except _SplitStopRequested:
                result["stopped"] = True
                _append_traces(
                    trace_paths,
                    {
                        "event": "split_stopped",
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "ts": time.time(),
                    },
                )
                break
            except Exception as e:
                logger.warning("split.chunk_failed chunk=%s attempt=%s err=%s", ci, attempt, e)
                _append_traces(
                    trace_paths,
                    {
                        "event": "split_chunk_error",
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "attempt": attempt,
                        "error": str(e),
                        "ts": time.time(),
                    },
                )
                if attempt < split_retries:
                    time.sleep(0.4 * (attempt + 1))
                attempt += 1
                continue

        if result.get("stopped"):
            break

        if plan is None:
            continue
        got_ids = [d.id for d in (plan.segments or [])]
        missing = [i for i in target_ids if i not in got_ids]
        extra = [i for i in got_ids if i not in set(target_ids)]
        if missing or extra:
            _append_traces(
                trace_paths,
                {
                    "event": "split_chunk_invalid",
                    "chunk": f"{ci}/{len(chunks)}",
                    "chunk_index": ci - 1,
                    "missing": missing,
                    "extra": extra,
                    "ts": time.time(),
                },
            )
            continue

        overrides = _normalize_decisions(seg_text_by_id, plan.segments or [], min_conf=min_conf)
        if overrides:
            result["segments"].extend(overrides)

        _append_traces(
            trace_paths,
            {
                "event": "split_chunk_ok",
                "chunk": f"{ci}/{len(chunks)}",
                "chunk_index": ci - 1,
                "split_count": len(overrides),
                "ts": time.time(),
            },
        )

    _append_traces(
        trace_paths,
        {
            "event": "split_done",
            "split_count": len(result.get("segments") or []),
            "took_s": round(time.monotonic() - t0, 3),
            "ts": time.time(),
        },
    )

    return result

def apply_segment_splits(
    segments: List[Dict[str, Any]],
    split_doc: Dict[str, Any],
) -> List[Dict[str, Any]]:
    splits = split_doc.get("segments") if isinstance(split_doc, dict) else None
    if not isinstance(splits, list) or not splits:
        return segments

    split_map: Dict[str, Dict[str, Any]] = {}
    for entry in splits:
        if not isinstance(entry, dict):
            continue
        sid = entry.get("id")
        if isinstance(sid, str) and sid:
            split_map[sid] = entry

    out: List[Dict[str, Any]] = []
    for seg in segments:
        sid = str(seg.get("id") or "")
        entry = split_map.get(sid)
        parts = entry.get("parts") if isinstance(entry, dict) else None
        if not isinstance(parts, list) or not parts:
            out.append(seg)
            continue

        for idx, part in enumerate(parts):
            if not isinstance(part, dict):
                continue
            text = part.get("text")
            if not isinstance(text, str) or not text:
                continue
            new_seg = dict(seg)
            new_seg["id"] = part.get("id") or f"{sid}#{_alpha_suffix(idx)}"
            new_seg["text"] = text
            kind_hint = part.get("kind_hint")
            if isinstance(kind_hint, str) and kind_hint.strip():
                new_seg["kind"] = kind_hint.strip()
            speaker_hint = part.get("speaker_hint")
            if isinstance(speaker_hint, str) and speaker_hint.strip():
                new_seg["speaker_hint"] = speaker_hint.strip()
            new_seg["split_parent_id"] = sid
            new_seg["split_index"] = idx
            new_seg["split_count"] = len(parts)
            out.append(new_seg)

    return out
