from __future__ import annotations

import json
import logging
import os
import re
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .client import chat_parse
from .config import get_llm_config
from .schemas import ChapterPerformancePlan, Delivery, Emotion, RollingSummary, SegmentPlan

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """You are an audiobook performance planner.

You MUST output JSON only (no markdown, no code fences, no commentary).

You will be given:
- TARGET segments (id, kind, text) that you MUST return plans for.
- CONTEXT segments around them (inside chapter)
- Optional SURROUNDING chapter context (previous/next chapters)
- Optional rolling summary (story so far + plot points + characters)

Hard rules (non-negotiable):
- Do NOT invent IDs.
- Do NOT omit IDs.
- segments[].id MUST be exactly one of the target ids.
- Every target id must appear exactly once.
- notes MUST be an array (use [] if empty), never a string.
- kind MUST be one of: narration | dialogue | thought
- Every segment object MUST include ALL required fields, even if you are unsure.
- You MAY use context_after and later target segments to infer earlier speakers.

Kind rules:
- Usually match the target segment kind.
- If the target kind is narration but the text is clearly an inner monologue
  (e.g. wrapped in parentheses), you may set kind="thought".
- Do NOT mark dialogue as thought unless it truly is internal monologue.
- Third-person exposition about a character (e.g. "Kagami saw...", "He remembered...")
  is narration, not thought, unless explicitly formatted as inner monologue.
- When a segment mixes an inner thought + narration in one sentence, prefer thought
  ONLY if it reads like direct inner speech. Otherwise keep narration.

Speaker rules:
- narration: speaker usually "narrator"
- dialogue: infer speaker if possible; otherwise "unknown" with low confidence
- thought: use the thinking character if inferable; otherwise "unknown" with low confidence
- If you mention a character not in known_characters, add it to new_characters.
- Maintain a "current POV" while reading each chunk. If a thought has no explicit
  speaker, default to the current POV instead of "unknown".

Identity + voice rules:
- Use character_bible.personas to map speakers to a persona_id and entity_id.
- speaker_persona_id and speaker_entity_id are REQUIRED for every segment (use null if unknown).
- If the speaker matches a persona alias, choose that persona and its entity_id.
- If speaker is narrator and character_bible.narrator_voice_id is set, use it as voice_hint.
- If a persona has voice_id, use it as voice_hint (unless narrator override applies).
- If unknown, set voice_hint to null.
- If a target segment includes speaker_hint, treat it as a strong clue (but not a guarantee).
- Narrator should be emotionally restrained by default (emotion intensity <= 0.35,
  neutral or mild tone). Only raise narrator intensity when the text is explicitly dramatic.

Required segment shape (all fields required, use defaults when unsure):
{"id":"seg_0001","kind":"narration","speaker":"narrator","speaker_entity_id":null,"speaker_persona_id":null,"speaker_confidence":0.95,"emotion":{"label":"neutral","intensity":0.2,"confidence":0.2,"notes":[]},"delivery":{"pace":"normal","pitch":"normal","energy":"normal","volume":"normal","style":null},"voice_hint":null,"notes":[]}

Return JSON only.
"""

SUMMARY_SYSTEM_PROMPT = """You are a concise story summarizer.

You MUST output JSON only (no markdown, no code fences, no commentary).

You will be given:
- previous rolling summary (may be empty)
- current chapter text (may be truncated)
- known characters (optional)

Return JSON with:
{
  "summary": "...",
  "plot_points": ["...", "..."],
  "characters": ["...", "..."]
}

Rules:
- summary must be short and factual (no opinions, no speculation).
- plot_points should be 5-12 short bullets.
- characters should list key names only (max 15).
- merge with previous summary; keep only the most important details.
"""

class _UserStopRequested(RuntimeError):
    """Internal: raised to abort an in-flight LLM stream when the user hits Stop."""

class _UserPauseRequested(RuntimeError):
    """Internal: raised to pause an in-flight LLM stream when the user hits Pause."""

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

def _validate_raw_segments(raw_obj: Any, target_ids: List[str]) -> Tuple[bool, str]:
    if not isinstance(raw_obj, dict):
        return False, "raw output is not an object"
    segs = raw_obj.get("segments")
    if not isinstance(segs, list):
        return False, "raw output missing segments array"

    required_keys = {
        "id",
        "kind",
        "speaker",
        "speaker_entity_id",
        "speaker_persona_id",
        "speaker_confidence",
        "emotion",
        "delivery",
        "voice_hint",
        "notes",
    }
    emotion_keys = {"label", "intensity", "confidence", "notes"}
    delivery_keys = {"pace", "pitch", "energy", "volume", "style"}

    target_set = set(target_ids)
    for seg in segs:
        if not isinstance(seg, dict):
            return False, "segment is not an object"
        sid = seg.get("id")
        if sid not in target_set:
            continue
        missing = required_keys - set(seg.keys())
        if missing:
            return False, f"segment {sid} missing keys: {sorted(missing)}"
        emo = seg.get("emotion")
        if not isinstance(emo, dict):
            return False, f"segment {sid} missing emotion object"
        emo_missing = emotion_keys - set(emo.keys())
        if emo_missing:
            return False, f"segment {sid} missing emotion keys: {sorted(emo_missing)}"
        delivery = seg.get("delivery")
        if not isinstance(delivery, dict):
            return False, f"segment {sid} missing delivery object"
        del_missing = delivery_keys - set(delivery.keys())
        if del_missing:
            return False, f"segment {sid} missing delivery keys: {sorted(del_missing)}"

    return True, ""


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
        speaker_entity_id=None,
        speaker_persona_id=None,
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
    character_bible: Optional[Dict[str, Any]] = None,
    surrounding_chapters: Optional[List[Dict[str, Any]]] = None,
    rolling_summary: Optional[Dict[str, Any]] = None,
    trace_path: Optional[Path] = None,
    raw_output_path: Optional[Path] = None,
    control_path: Optional[Path] = None,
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
    character_bible = character_bible or {}
    rolling_summary = rolling_summary or None

    def _norm_name(s: str) -> str:
        return re.sub(r"[^a-z0-9]+", " ", (s or "").strip().lower()).strip()

    def _extract_known_chars(bible: Dict[str, Any]) -> List[str]:
        personas = bible.get("personas") or bible.get("characters") or []
        entities = bible.get("entities") or []
        out: List[str] = []

        def add_name(val: Any) -> None:
            if isinstance(val, str):
                s = val.strip()
                if s:
                    out.append(s)

        if isinstance(personas, list):
            for persona in personas:
                if not isinstance(persona, dict):
                    continue
                add_name(persona.get("name"))
                add_name(persona.get("display_name"))
                add_name(persona.get("id"))
                aliases = persona.get("aliases") or []
                if isinstance(aliases, list):
                    for alias in aliases:
                        add_name(alias)

        if isinstance(entities, list):
            for ent in entities:
                if not isinstance(ent, dict):
                    continue
                add_name(ent.get("name"))
                add_name(ent.get("display_name"))
                add_name(ent.get("id"))
                aliases = ent.get("aliases") or []
                if isinstance(aliases, list):
                    for alias in aliases:
                        add_name(alias)

        return out

    if not known_characters:
        known_characters = _extract_known_chars(character_bible)

    def _persona_maps(
        bible: Dict[str, Any],
    ) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, str], Dict[str, str], Dict[str, Dict[str, Any]], Dict[str, List[str]]]:
        personas = bible.get("personas") or bible.get("characters") or []
        entities = bible.get("entities") or []
        persona_by_id: Dict[str, Dict[str, Any]] = {}
        persona_name_to_id: Dict[str, str] = {}
        entity_name_to_id: Dict[str, str] = {}
        entity_by_id: Dict[str, Dict[str, Any]] = {}
        entity_personas: Dict[str, List[str]] = {}

        if isinstance(entities, list):
            for ent in entities:
                if not isinstance(ent, dict):
                    continue
                ent_id = (ent.get("id") or "").strip()
                if not ent_id:
                    continue
                entity_by_id[ent_id] = ent
                names = []
                for key in ("name", "display_name", "id"):
                    val = ent.get(key)
                    if isinstance(val, str) and val.strip():
                        names.append(val.strip())
                aliases = ent.get("aliases") or []
                if isinstance(aliases, list):
                    names.extend([a for a in aliases if isinstance(a, str) and a.strip()])
                for nm in names:
                    entity_name_to_id[_norm_name(nm)] = ent_id

        if isinstance(personas, list):
            for persona in personas:
                if not isinstance(persona, dict):
                    continue
                persona_id = (persona.get("id") or "").strip()
                if not persona_id:
                    continue
                persona_by_id[persona_id] = persona
                ent_id = (persona.get("entity_id") or "").strip()
                if ent_id:
                    entity_personas.setdefault(ent_id, []).append(persona_id)
                names = []
                for key in ("name", "display_name", "id"):
                    val = persona.get(key)
                    if isinstance(val, str) and val.strip():
                        names.append(val.strip())
                aliases = persona.get("aliases") or []
                if isinstance(aliases, list):
                    names.extend([a for a in aliases if isinstance(a, str) and a.strip()])
                for nm in names:
                    persona_name_to_id[_norm_name(nm)] = persona_id

        return persona_by_id, persona_name_to_id, entity_name_to_id, entity_by_id, entity_personas

    persona_by_id, persona_name_to_id, entity_name_to_id, entity_by_id, entity_personas = _persona_maps(character_bible)
    narrator_voice_id = (character_bible.get("narrator_voice_id") or "").strip()

    def _persona_voice(persona_id: Optional[str]) -> Optional[str]:
        if not persona_id:
            return None
        persona = persona_by_id.get(persona_id)
        if not isinstance(persona, dict):
            return None
        voice = (persona.get("voice_id") or persona.get("voice") or persona.get("voice_hint") or "").strip()
        return voice or None

    def _apply_persona_defaults(s: SegmentPlan) -> None:
        if not s.speaker_persona_id:
            pid = persona_name_to_id.get(_norm_name(s.speaker))
            if pid:
                s.speaker_persona_id = pid
        if not s.speaker_entity_id:
            if s.speaker_persona_id:
                ent_id = (persona_by_id.get(s.speaker_persona_id) or {}).get("entity_id")
                if isinstance(ent_id, str) and ent_id.strip():
                    s.speaker_entity_id = ent_id.strip()
            if not s.speaker_entity_id:
                ent_id = entity_name_to_id.get(_norm_name(s.speaker))
                if ent_id:
                    s.speaker_entity_id = ent_id
        if not s.speaker_persona_id and s.speaker_entity_id:
            ent = entity_by_id.get(s.speaker_entity_id)
            primary = None
            if isinstance(ent, dict):
                primary = (ent.get("primary_persona_id") or ent.get("primary_persona") or "").strip()
            if primary and primary in persona_by_id:
                s.speaker_persona_id = primary
            else:
                candidates = entity_personas.get(s.speaker_entity_id, [])
                if candidates:
                    def _rank(pid: str) -> int:
                        persona = persona_by_id.get(pid) or {}
                        rank = persona.get("rank")
                        if isinstance(rank, int):
                            return rank
                        if isinstance(rank, float) and rank.is_integer():
                            return int(rank)
                        return 9999
                    candidates_sorted = sorted(candidates, key=_rank)
                    s.speaker_persona_id = candidates_sorted[0]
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
                "speaker_hint": (s.get("speaker_hint") or None),
                "split_parent_id": (s.get("split_parent_id") or None),
            }
        )

    if not segs:
        return ChapterPerformancePlan(segments=[])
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
            "rolling_summary_present": bool(rolling_summary),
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
    stop_reason = ""
    pause_logged = False
    stop_logged = False
    control_check_at = 0.0
    try:
        control_check_every_s = float(os.getenv("AUDIOBOOK_LLM_CONTROL_POLL_S") or "0.25")
    except Exception:
        control_check_every_s = 0.25

    def read_control() -> Dict[str, Any]:
        if not control_path:
            return {}
        try:
            return json.loads(control_path.read_text(encoding="utf-8"))
        except Exception:
            return {}

    def handle_control(block_on_pause: bool = True) -> bool:
        nonlocal pause_logged, stop_logged, stop_reason
        state = read_control()
        if state.get("stop"):
            stop_reason = stop_reason or "Stopped by user"
            if not stop_logged:
                stop_logged = True
                _append_trace(
                    trace_path,
                    {"event": "analyze_stopped", "run_id": run_id, "reason": stop_reason, "ts": time.time()},
                )
            return False

        if state.get("paused"):
            if not pause_logged:
                pause_logged = True
                _append_trace(trace_path, {"event": "analyze_paused", "run_id": run_id, "ts": time.time()})
            if not block_on_pause:
                raise _UserPauseRequested("Paused by user")
            while state.get("paused"):
                time.sleep(0.5)
                state = read_control()
                if state.get("stop"):
                    stop_reason = stop_reason or "Stopped by user"
                    if not stop_logged:
                        stop_logged = True
                        _append_trace(
                            trace_path,
                            {"event": "analyze_stopped", "run_id": run_id, "reason": stop_reason, "ts": time.time()},
                        )
                    return False

        if pause_logged:
            pause_logged = False
            _append_trace(trace_path, {"event": "analyze_resumed", "run_id": run_id, "ts": time.time()})

        return True

    global_context = {
        "book_title": book_title,
        "chapter_title": chapter_title,
        "known_characters": known_characters,
        "character_bible": character_bible,
        "entities": character_bible.get("entities") or [],
        "personas": character_bible.get("personas") or character_bible.get("characters") or [],
        "voice_profiles": character_bible.get("voice_profiles") or [],
        "emotion_labels": emotion_labels,
        "surrounding_chapters": surrounding_chapters,
        "rolling_summary": rolling_summary,
        "rules": {
            "narration_speaker_default": "narrator",
            "dialogue_unknown_speaker": "unknown",
            "thought_unknown_speaker": "unknown",
            "notes_must_be_array": True,
            "kind_values": ["narration", "dialogue", "thought"],
            "thought_allowed_for_narration": True,
            "speaker_entity_id_required": True,
            "speaker_persona_id_required": True,
        },
    }
    raw_cap = _env_int("AUDIOBOOK_LLM_CAPTURE_RAW_MAX_CHARS", 0)

    for ci, ch in enumerate(chunks, start=1):
        if not handle_control():
            break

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
                        "- Every segment MUST include speaker_entity_id, speaker_persona_id, speaker_confidence, emotion, delivery, voice_hint, notes.\n"
                        "- If target_segments include speaker_hint, treat it as a strong clue.\n"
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

        attempt = 0
        while attempt <= retries:
            if not handle_control():
                break

            extra = ""
            if attempt >= 1 and last_err:
                extra = f"Previous output invalid: {last_err}. Fix it. Output only target ids."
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
            buf = _DeltaBuffer(flush_chars=_env_int("AUDIOBOOK_LLM_TRACE_FLUSH_CHARS", 500), flush_every_s=0.5)
            raw_parts: List[str] = []
            raw_len = 0

            def on_llm_event(ev: Dict[str, Any]) -> None:
                nonlocal raw_len, control_check_at
                et = ev.get("type")

                if et == "poll":
                    if control_path:
                        now = time.monotonic()
                        if now >= control_check_at:
                            control_check_at = now + control_check_every_s
                            if not handle_control(block_on_pause=False):
                                raise _UserStopRequested(stop_reason or "Stopped by user")
                    return

                if et == "delta":
                    if control_path:
                        now = time.monotonic()
                        if now >= control_check_at:
                            control_check_at = now + control_check_every_s
                            if not handle_control(block_on_pause=False):
                                raise _UserStopRequested(stop_reason or "Stopped by user")

                    delta_full = str(ev.get("delta") or "")
                    if not delta_full:
                        return
                    if raw_cap <= 0:
                        raw_parts.append(delta_full)
                    else:
                        if raw_len < raw_cap:
                            take = delta_full[: max(0, raw_cap - raw_len)]
                            if take:
                                raw_parts.append(take)
                                raw_len += len(take)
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

                raw_text = "".join(raw_parts).strip()
                raw_ok = True
                raw_err = ""
                if not raw_text:
                    raw_ok = False
                    raw_err = "raw output empty"
                else:
                    try:
                        raw_obj = json.loads(raw_text)
                        raw_ok, raw_err = _validate_raw_segments(raw_obj, target_ids)
                    except Exception as e:
                        raw_ok = False
                        raw_err = f"raw_json_invalid: {e}"
                _append_trace(
                    raw_output_path,
                    {
                        "event": "chunk_output",
                        "run_id": run_id,
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "attempt": attempt,
                        "status": "ok" if (ok and raw_ok) else "invalid",
                        "missing": missing,
                        "extra": extra_ids,
                        "raw_error": raw_err if not raw_ok else None,
                        "target_ids": target_ids,
                        "raw": raw_text,
                        "took_s": round(time.monotonic() - t_chunk0, 3),
                        "ts": time.time(),
                    },
                )

                if not ok or not raw_ok:
                    last_err = raw_err or f"missing={missing} extra={extra_ids} got={len(plan_try.segments)} expected={len(target_ids)}"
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
                    attempt += 1
                    continue
                kind_by_id = {t["id"]: t["kind"] for t in target}
                for s in plan_try.segments:
                    target_kind = (kind_by_id.get(s.id) or "").strip().lower()

                    if target_kind == "dialogue":
                        s.kind = "dialogue"  # type: ignore[assignment]
                    elif target_kind == "narration":
                        if s.kind not in ("narration", "thought"):
                            s.kind = "narration"  # type: ignore[assignment]
                    elif target_kind == "thought":
                        s.kind = "thought"  # type: ignore[assignment]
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

                    _apply_persona_defaults(s)

                    if not (s.voice_hint or "").strip():
                        spk = (s.speaker or "").strip().lower()
                        if spk == "narrator" and narrator_voice_id:
                            s.voice_hint = narrator_voice_id
                        else:
                            hint = _persona_voice(s.speaker_persona_id)
                            if hint:
                                s.voice_hint = hint

                plan_ok = plan_try
                break

            except _UserPauseRequested:
                if not handle_control():
                    last_err = stop_reason or "Stopped by user"
                    raw_text = "".join(raw_parts).strip()

                    _append_trace(
                        raw_output_path,
                        {
                            "event": "chunk_output",
                            "run_id": run_id,
                            "chunk": f"{ci}/{len(chunks)}",
                            "chunk_index": ci - 1,
                            "attempt": attempt,
                            "status": "stopped",
                            "reason": last_err[:2000],
                            "target_ids": target_ids,
                            "raw": raw_text,
                            "took_s": round(time.monotonic() - t_chunk0, 3),
                            "ts": time.time(),
                        },
                    )
                    _append_trace(
                        trace_path,
                        {
                            "event": "chunk_stopped",
                            "run_id": run_id,
                            "chunk": f"{ci}/{len(chunks)}",
                            "chunk_index": ci - 1,
                            "attempt": attempt,
                            "reason": last_err[:2000],
                            "ts": time.time(),
                        },
                    )
                    break
                continue
            except _UserStopRequested as e:
                last_err = str(e)
                stop_reason = stop_reason or last_err
                raw_text = "".join(raw_parts).strip()

                _append_trace(
                    raw_output_path,
                    {
                        "event": "chunk_output",
                        "run_id": run_id,
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "attempt": attempt,
                        "status": "stopped",
                        "reason": last_err[:2000],
                        "target_ids": target_ids,
                        "raw": raw_text,
                        "took_s": round(time.monotonic() - t_chunk0, 3),
                        "ts": time.time(),
                    },
                )
                _append_trace(
                    trace_path,
                    {
                        "event": "chunk_stopped",
                        "run_id": run_id,
                        "chunk": f"{ci}/{len(chunks)}",
                        "chunk_index": ci - 1,
                        "attempt": attempt,
                        "reason": last_err[:2000],
                        "ts": time.time(),
                    },
                )
                break
            except Exception as e:
                last_err = str(e)
                raw_text = "".join(raw_parts).strip()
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
                attempt += 1
                continue

        if stop_reason:
            for s in target:
                if s["id"] not in out:
                    out[s["id"]] = _fallback(s, stop_reason)
            break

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
    ordered: List[SegmentPlan] = []
    for s in segs:
        sid = s["id"]
        if sid in out:
            ordered.append(out[sid])
        elif stop_reason:
            ordered.append(_fallback(s, stop_reason))
        else:
            ordered.append(_fallback(s, "Missing from merged output"))

    for s in ordered:
        _apply_persona_defaults(s)
        if (s.voice_hint or "").strip():
            continue
        spk = (s.speaker or "").strip().lower()
        if spk == "narrator" and narrator_voice_id:
            s.voice_hint = narrator_voice_id
            continue
        hint = _persona_voice(s.speaker_persona_id)
        if hint:
            s.voice_hint = hint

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

def update_rolling_summary(
    *,
    chapter_title: str,
    chapter_text: str,
    previous_summary: Optional[Dict[str, Any]] = None,
    known_characters: Optional[List[str]] = None,
    trace_path: Optional[Path] = None,
    run_id: Optional[str] = None,
) -> RollingSummary:
    summary_run = run_id or str(uuid.uuid4())
    prev = previous_summary or {}
    known_characters = known_characters or []

    max_chars = _env_int("AUDIOBOOK_LLM_ROLLING_SUMMARY_MAX_CHARS", 18000)
    max_tokens = _env_int("AUDIOBOOK_LLM_ROLLING_SUMMARY_MAX_TOKENS", 1200)
    max_words = _env_int("AUDIOBOOK_LLM_ROLLING_SUMMARY_MAX_WORDS", 350)

    text = (chapter_text or "").strip()
    if max_chars > 0 and len(text) > max_chars:
        text = text[:max_chars]

    payload = {
        "chapter_title": chapter_title,
        "chapter_text": text,
        "previous_summary": prev,
        "known_characters": known_characters,
        "limits": {
            "max_words": max_words,
            "max_plot_points": 12,
            "max_characters": 15,
        },
    }

    _append_trace(
        trace_path,
        {
            "event": "summary_start",
            "run_id": summary_run,
            "chapter_title": chapter_title,
            "max_tokens": max_tokens,
            "text_chars": len(text),
            "ts": time.time(),
        },
    )

    messages = [
        {"role": "system", "content": SUMMARY_SYSTEM_PROMPT},
        {
            "role": "user",
            "content": (
                "Update the rolling summary using the previous summary and the current chapter.\n"
                "Keep summary under the max_words limit. Output JSON only.\n"
                "INPUT:\n"
                + json.dumps(payload, ensure_ascii=False)
            ),
        },
    ]

    summary = chat_parse(
        RollingSummary,
        messages,
        schema_name="rolling_summary",
        max_tokens=max_tokens,
        on_event=None,
    )

    _append_trace(
        trace_path,
        {
            "event": "summary_done",
            "run_id": summary_run,
            "chapter_title": chapter_title,
            "summary_chars": len(summary.summary or ""),
            "plot_points": len(summary.plot_points or []),
            "characters": len(summary.characters or []),
            "ts": time.time(),
        },
    )
    return summary
