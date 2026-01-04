from __future__ import annotations

import json
import logging
import os
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .client import chat_parse
from .config import get_llm_config
from .schemas import ChapterPerformancePlan, Delivery, Emotion, SegmentPlan

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """You are an audiobook performance planner.

You MUST output JSON only (no markdown, no code fences, no commentary).

You will be given:
- TARGET segments (id, kind, text) that you MUST return plans for.
- CONTEXT segments around them (inside chapter)
- Optional SURROUNDING chapter context (previous/next chapters)

Hard rules (non-negotiable):
- Do NOT invent IDs.
- Do NOT omit IDs.
- segments[].id MUST be exactly one of the target ids.
- Every target id must appear exactly once.
- notes MUST be an array (use [] if empty), never a string.
- kind MUST be one of: narration | dialogue | thought

Kind rules:
- Usually match the target segment kind.
- If the target kind is narration but the text is clearly an inner monologue
  (e.g. wrapped in parentheses), you may set kind="thought".
- Do NOT mark dialogue as thought unless it truly is internal monologue.

Speaker rules:
- narration: speaker usually "narrator"
- dialogue: infer speaker if possible; otherwise "unknown" with low confidence
- thought: use the thinking character if inferable; otherwise "unknown" with low confidence
- If you mention a character not in known_characters, add it to new_characters.

Return JSON only.
"""


def _env_int(name: str, default: int) -> int:
    try:
        return int((os.getenv(name) or str(default)).strip())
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


def _make_chunks(
    segs: List[Dict[str, Any]],
    *,
    max_chars: int,
    max_segs: int,
    ctx_before: int,
    ctx_after: int,
) -> List[Dict[str, Any]]:
    chunks: List[Dict[str, Any]] = []
    n = len(segs)
    i = 0
    while i < n:
        start = i
        target: List[Dict[str, Any]] = []
        total_chars = 0

        while i < n and len(target) < max_segs:
            cost = len(segs[i]["text"]) + 80
            if target and (total_chars + cost) > max_chars:
                break
            target.append(segs[i])
            total_chars += cost
            i += 1

        end = i - 1
        before = segs[max(0, start - ctx_before) : start]
        after = segs[end + 1 : min(n, end + 1 + ctx_after)]

        chunks.append(
            {
                "target": target,
                "before": before,
                "after": after,
                "start": start,
                "end": end,
                "target_chars": total_chars,
            }
        )
    return chunks


def _validate(plan: ChapterPerformancePlan, target_ids: List[str]) -> Tuple[bool, List[str], List[str]]:
    got_ids = [s.id for s in plan.segments]
    need = set(target_ids)
    got = set(got_ids)

    missing = [i for i in target_ids if i not in got]
    extra = [i for i in got_ids if i not in need]
    ok = (not missing) and (not extra) and (len(got_ids) == len(target_ids))
    return ok, missing, extra


def _fallback(seg: Dict[str, Any], reason: str) -> SegmentPlan:
    kind = seg["kind"]
    if kind == "narration":
        speaker = "narrator"
        spk_conf = 0.95
    elif kind == "thought":
        speaker = "unknown"
        spk_conf = 0.35
    else:
        speaker = "unknown"
        spk_conf = 0.25

    return SegmentPlan(
        id=seg["id"],
        kind=kind,  # type: ignore[arg-type]
        speaker=speaker,
        speaker_confidence=spk_conf,
        emotion=Emotion(label="neutral", intensity=0.2, confidence=0.2, notes=[reason]),
        delivery=Delivery(pace="normal", pitch="normal", energy="normal", volume="normal", style=None),
        voice_hint=None,
        notes=[f"FALLBACK: {reason}"],
    )


def _estimate_max_tokens(target_count: int) -> int:
    """
    Rough estimate: each SegmentPlan is fairly verbose JSON.
    You can override via env/config, but this helps prevent truncation.
    """
    base = 600
    per_seg = 240
    est = base + (per_seg * max(1, target_count))
    return min(max(est, 1200), 8192)


class _DeltaBuffer:
    def __init__(self, flush_chars: int = 400, flush_every_s: float = 0.5):
        self.buf = ""
        self.flush_chars = flush_chars
        self.flush_every_s = flush_every_s
        self.last = time.monotonic()

    def add(self, s: str) -> Optional[str]:
        if not s:
            return None
        self.buf += s
        now = time.monotonic()
        if len(self.buf) >= self.flush_chars or (now - self.last) >= self.flush_every_s:
            out = self.buf
            self.buf = ""
            self.last = now
            return out
        return None

    def flush(self) -> Optional[str]:
        if not self.buf:
            return None
        out = self.buf
        self.buf = ""
        self.last = time.monotonic()
        return out


def analyze_chapter_segments(
    segments: List[Dict[str, Any]],
    *,
    book_title: str,
    chapter_title: str,
    known_characters: Optional[List[str]] = None,
    surrounding_chapters: Optional[List[Dict[str, Any]]] = None,
    trace_path: Optional[Path] = None,
    raw_output_path: Optional[Path] = None,
    run_id: Optional[str] = None,
) -> ChapterPerformancePlan:
    """
    Robust analysis + LIVE streaming trace:
    - chunking + context window control
    - per-chunk validation and retry
    - always produces a full plan (fallbacks if needed)
    - appends progress + streamed tokens to trace_path as JSONL
    - writes raw chunk outputs to raw_output_path as JSONL (so you can inspect what the model actually emitted)
    """
    t0 = time.monotonic()
    cfg = get_llm_config()

    run_id = run_id or str(uuid.uuid4())
    known_characters = known_characters or []
    surrounding_chapters = surrounding_chapters or []

    # Compact segments
    segs: List[Dict[str, Any]] = []
    for s in segments:
        txt = (s.get("text") or "").strip()
        if not txt:
            continue
        segs.append(
            {
                "id": str(s.get("id")),
                "kind": str(s.get("kind") or "narration"),
                "text": txt,
            }
        )

    if not segs:
        return ChapterPerformancePlan(segments=[])

    # Tunables
    max_chars = _env_int("AUDIOBOOK_LLM_CHUNK_MAX_CHARS", 6000)
    max_segs = _env_int("AUDIOBOOK_LLM_CHUNK_MAX_SEGS", 14)
    ctx_before = _env_int("AUDIOBOOK_LLM_CTX_BEFORE", 2)
    ctx_after = _env_int("AUDIOBOOK_LLM_CTX_AFTER", 1)
    retries = _env_int("AUDIOBOOK_LLM_CHUNK_RETRIES", 1)

    chunks = _make_chunks(segs, max_chars=max_chars, max_segs=max_segs, ctx_before=ctx_before, ctx_after=ctx_after)

    _append_trace(
        trace_path,
        {
            "event": "analyze_start",
            "run_id": run_id,
            "provider": cfg.provider,
            "base_url": cfg.base_url,
            "model": cfg.model,
            "book_title": book_title,
            "chapter_title": chapter_title,
            "segment_count": len(segs),
            "chunk_count": len(chunks),
            "max_chars": max_chars,
            "max_segs": max_segs,
            "ctx_before": ctx_before,
            "ctx_after": ctx_after,
            "retries": retries,
            "surrounding_chapter_count": len(surrounding_chapters),
            "raw_output_enabled": bool(raw_output_path),
            "ts": time.time(),
        },
    )

    logger.info(
        "llm.analyze.start chapter=%r segments=%d chunks=%d run_id=%s",
        chapter_title,
        len(segs),
        len(chunks),
        run_id,
    )

    emotion_labels = [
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

    out: Dict[str, SegmentPlan] = {}
    chars_found: set[str] = set()
    new_chars: set[str] = set()

    global_context = {
        "book_title": book_title,
        "chapter_title": chapter_title,
        "known_characters": known_characters,
        "emotion_labels": emotion_labels,
        "surrounding_chapters": surrounding_chapters,
        "rules": {
            "narration_speaker_default": "narrator",
            "dialogue_unknown_speaker": "unknown",
            "thought_unknown_speaker": "unknown",
            "notes_must_be_array": True,
            "kind_values": ["narration", "dialogue", "thought"],
            "thought_allowed_for_narration": True,
        },
    }

    # Optional safety cap for raw output capture (0 = unlimited)
    raw_cap = _env_int("AUDIOBOOK_LLM_CAPTURE_RAW_MAX_CHARS", 0)

    for ci, ch in enumerate(chunks, start=1):
        target = ch["target"]
        before = ch["before"]
        after = ch["after"]
        target_ids = [t["id"] for t in target]

        user_payload = {
            **global_context,
            "target_segments": target,
            "context_before": before,
            "context_after": after,
            "must_output_exact_target_ids": target_ids,
        }

        def messages(extra_note: str = "") -> List[Dict[str, str]]:
            note = f"\nNOTE: {extra_note}\n" if extra_note else ""
            return [
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        "Return ChapterPerformancePlan JSON for ONLY target_segments.\n"
                        f"Target IDs: {target_ids}\n"
                        "Rules:\n"
                        "- Output exactly one plan per target id.\n"
                        "- Do NOT include context segments in output.\n"
                        "- kind MUST be one of narration/dialogue/thought.\n"
                        "- notes MUST be an array (use []).\n"
                        "- Output JSON only.\n"
                        + note
                        + "\nINPUT:\n"
                        + json.dumps(user_payload, ensure_ascii=False)
                    ),
                },
            ]

        _append_trace(
            trace_path,
            {
                "event": "chunk_start",
                "run_id": run_id,
                "chunk": f"{ci}/{len(chunks)}",
                "chunk_index": ci - 1,
                "target_count": len(target),
                "target_chars": ch["target_chars"],
                "target_ids_preview": target_ids[:3],
                "ts": time.time(),
            },
        )

        plan_ok: Optional[ChapterPerformancePlan] = None
        last_err = ""

        for attempt in range(retries + 1):
            extra = ""
            if attempt >= 1 and last_err:
                extra = f"Previous output invalid: {last_err}. Fix it. Output only target ids."

            # estimate output tokens to avoid truncation
            mx_est = _estimate_max_tokens(len(target))
            mx_cfg = cfg.max_tokens or 0
            mx_use = max(mx_cfg, mx_est)

            _append_trace(
                trace_path,
                {
                    "event": "chunk_request",
                    "run_id": run_id,
                    "chunk": f"{ci}/{len(chunks)}",
                    "chunk_index": ci - 1,
                    "attempt": attempt,
                    "max_tokens": mx_use,
                    "target_ids": target_ids,
                    "before_count": len(before),
                    "after_count": len(after),
                    "ts": time.time(),
                },
            )

            # Stream deltas into trace AND capture raw output for persistence
            buf = _DeltaBuffer(flush_chars=_env_int("AUDIOBOOK_LLM_TRACE_FLUSH_CHARS", 500), flush_every_s=0.5)
            raw_parts: List[str] = []
            raw_len = 0

            def on_llm_event(ev: Dict[str, Any]) -> None:
                nonlocal raw_len
                et = ev.get("type")

                if et == "delta":
                    delta_full = str(ev.get("delta") or "")
                    if not delta_full:
                        return

                    # raw capture (optional cap)
                    if raw_cap <= 0:
                        raw_parts.append(delta_full)
                    else:
                        if raw_len < raw_cap:
                            take = delta_full[: max(0, raw_cap - raw_len)]
                            if take:
                                raw_parts.append(take)
                                raw_len += len(take)

                    # trace streaming (buffered)
                    chunk_txt = buf.add(delta_full)
                    if chunk_txt:
                        _append_trace(
                            trace_path,
                            {
                                "event": "llm_delta",
                                "run_id": run_id,
                                "chunk": f"{ci}/{len(chunks)}",
                                "chunk_index": ci - 1,
                                "attempt": attempt,
                                "delta": chunk_txt,
                                "ts": time.time(),
                            },
                        )

                elif et == "stats":
                    # flush remaining buffer first
                    rem = buf.flush()
                    if rem:
                        _append_trace(
                            trace_path,
                            {
                                "event": "llm_delta",
                                "run_id": run_id,
                                "chunk": f"{ci}/{len(chunks)}",
                                "chunk_index": ci - 1,
                                "attempt": attempt,
                                "delta": rem,
                                "ts": time.time(),
                            },
                        )

                    _append_trace(
                        trace_path,
                        {
                            "event": "llm_stats",
                            "run_id": run_id,
                            "chunk": f"{ci}/{len(chunks)}",
                            "chunk_index": ci - 1,
                            "attempt": attempt,
                            "took_s": ev.get("took_s"),
                            "prompt_eval_count": ev.get("prompt_eval_count"),
                            "eval_count": ev.get("eval_count"),
                            "load_duration": ev.get("load_duration"),
                            "eval_duration": ev.get("eval_duration"),
                            "ts": time.time(),
                        },
                    )

            t_chunk0 = time.monotonic()
            try:
                plan_try = chat_parse(
                    ChapterPerformancePlan,
                    messages(extra),
                    schema_name=f"chapter_plan_chunk_{ci}",
                    max_tokens=mx_use,
                    on_event=on_llm_event,
                )

                ok, missing, extra_ids = _validate(plan_try, target_ids)

                # Persist raw output for this attempt (OK or INVALID)
                raw_text = "".join(raw_parts).strip()
                _append_trace(
                    raw_output_path,
                    {
                        "event": "chunk_output",
                        "run_id": run_id,
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "attempt": attempt,
                        "status": "ok" if ok else "invalid",
                        "missing": missing,
                        "extra": extra_ids,
                        "target_ids": target_ids,
                        "raw": raw_text,
                        "took_s": round(time.monotonic() - t_chunk0, 3),
                        "ts": time.time(),
                    },
                )

                if not ok:
                    last_err = f"missing={missing} extra={extra_ids} got={len(plan_try.segments)} expected={len(target_ids)}"
                    _append_trace(
                        trace_path,
                        {
                            "event": "chunk_invalid",
                            "run_id": run_id,
                            "chunk": f"{ci}/{len(chunks)}",
                            "chunk_index": ci - 1,
                            "attempt": attempt,
                            "error": last_err,
                            "ts": time.time(),
                        },
                    )
                    continue

                # Kind correction (keep "thought" for narration targets)
                kind_by_id = {t["id"]: t["kind"] for t in target}
                for s in plan_try.segments:
                    target_kind = (kind_by_id.get(s.id) or "").strip().lower()

                    if target_kind == "dialogue":
                        # dialogue should stay dialogue
                        s.kind = "dialogue"  # type: ignore[assignment]
                    elif target_kind == "narration":
                        # allow thought as a subtype of narration
                        if s.kind not in ("narration", "thought"):
                            s.kind = "narration"  # type: ignore[assignment]
                    elif target_kind == "thought":
                        s.kind = "thought"  # type: ignore[assignment]

                    # If model omitted speaker_confidence or left 0, apply a mild heuristic
                    if (s.speaker_confidence or 0.0) <= 0.0001:
                        if s.kind == "narration":
                            s.speaker_confidence = 0.95
                        elif s.kind == "thought":
                            if s.speaker.strip().lower() not in ("unknown", ""):
                                s.speaker_confidence = 0.75
                            else:
                                s.speaker_confidence = 0.35
                        elif s.speaker.strip().lower() not in ("unknown", ""):
                            s.speaker_confidence = 0.6
                        else:
                            s.speaker_confidence = 0.25

                plan_ok = plan_try
                break

            except Exception as e:
                last_err = str(e)
                raw_text = "".join(raw_parts).strip()

                # Persist raw output even on error (if any)
                _append_trace(
                    raw_output_path,
                    {
                        "event": "chunk_output",
                        "run_id": run_id,
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "attempt": attempt,
                        "status": "error",
                        "error": last_err[:2000],
                        "target_ids": target_ids,
                        "raw": raw_text,
                        "took_s": round(time.monotonic() - t_chunk0, 3),
                        "ts": time.time(),
                    },
                )

                _append_trace(
                    trace_path,
                    {
                        "event": "chunk_error",
                        "run_id": run_id,
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "attempt": attempt,
                        "error": last_err[:2000],
                        "took_s": round(time.monotonic() - t_chunk0, 3),
                        "ts": time.time(),
                    },
                )

        if plan_ok is None:
            _append_trace(
                trace_path,
                {
                    "event": "chunk_fallback",
                    "run_id": run_id,
                    "chunk": f"{ci}/{len(chunks)}",
                    "chunk_index": ci - 1,
                    "reason": last_err[:600] or "unknown",
                    "ts": time.time(),
                },
            )
            for s in target:
                out[s["id"]] = _fallback(s, "LLM chunk failed")
            continue

        # Merge
        for s in plan_ok.segments:
            out[s.id] = s
            if s.speaker and s.speaker not in ("narrator", "unknown"):
                chars_found.add(s.speaker)

        for c in (plan_ok.characters_found or []):
            if c:
                chars_found.add(c)

        for c in (plan_ok.new_characters or []):
            if c:
                new_chars.add(c)

        _append_trace(
            trace_path,
            {
                "event": "chunk_ok",
                "run_id": run_id,
                "chunk": f"{ci}/{len(chunks)}",
                "chunk_index": ci - 1,
                "ts": time.time(),
            },
        )

    # Build final ordered segments
    ordered: List[SegmentPlan] = []
    for s in segs:
        sid = s["id"]
        ordered.append(out.get(sid) or _fallback(s, "Missing from merged output"))

    took = time.monotonic() - t0
    _append_trace(
        trace_path,
        {
            "event": "analyze_done",
            "run_id": run_id,
            "segment_count": len(ordered),
            "characters_found": sorted(chars_found),
            "new_characters": sorted([c for c in new_chars if c not in known_characters]),
            "took_s": round(took, 3),
            "ts": time.time(),
        },
    )

    logger.info(
        "llm.analyze.done chapter=%r segments=%d took=%.2fs run_id=%s",
        chapter_title,
        len(ordered),
        took,
        run_id,
    )

    return ChapterPerformancePlan(
        version="performance_plan.v1",
        characters_found=sorted(chars_found),
        new_characters=sorted([c for c in new_chars if c not in known_characters]),
        segments=ordered,
    )
