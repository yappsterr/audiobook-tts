from __future__ import annotations

import io
import json
import os
import uuid
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from audiobook_engine.imports.relibrary_html import parse_relibrary_entry_html
from audiobook_engine.llm.analyze import analyze_chapter_segments
from audiobook_engine.llm.config import get_llm_config
from audiobook_engine.models.library import Book, Chapter
from audiobook_engine.pipeline.runner import run_pipeline
from audiobook_engine.storage.paths import BOOKS_DIR, ensure_dirs
from audiobook_engine.utils.time import now_iso


def _safe_read_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False), encoding="utf-8")


def _env_int(name: str, default: int) -> int:
    try:
        return int((os.getenv(name) or str(default)).strip())
    except Exception:
        return default


def _book_dir(book_id: str) -> Path:
    return BOOKS_DIR / book_id


def _book_json(book_id: str) -> Path:
    return _book_dir(book_id) / "book.json"


def _chapters_dir(book_id: str) -> Path:
    return _book_dir(book_id) / "chapters"


def _chapter_dir(book_id: str, chapter_id: str) -> Path:
    return _chapters_dir(book_id) / chapter_id


def _chapter_json(book_id: str, chapter_id: str) -> Path:
    return _chapter_dir(book_id, chapter_id) / "chapter.json"


def ensure_book_dirs(book_id: str) -> None:
    _chapters_dir(book_id).mkdir(parents=True, exist_ok=True)


def list_books() -> List[Book]:
    ensure_dirs()
    out: List[Book] = []
    if not BOOKS_DIR.exists():
        return out
    for p in sorted(BOOKS_DIR.glob("*/book.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            out.append(Book(**_safe_read_json(p)))
        except Exception:
            continue
    return out


def get_book(book_id: str) -> Book:
    p = _book_json(book_id)
    if not p.exists():
        raise FileNotFoundError(book_id)
    return Book(**_safe_read_json(p))


def create_book(title: str, metadata: Optional[Dict[str, Any]] = None, source: Optional[Dict[str, Any]] = None) -> Book:
    ensure_dirs()
    book_id = str(uuid.uuid4())
    now = now_iso()
    book = Book(
        id=book_id,
        title=title,
        created_at=now,
        updated_at=now,
        metadata=metadata or {},
        source=source or {},
    )
    ensure_book_dirs(book_id)
    _write_json(_book_json(book_id), book.model_dump())
    return book


def list_chapters(book_id: str) -> List[Chapter]:
    ensure_dirs()
    out: List[Chapter] = []
    chdir = _chapters_dir(book_id)
    if not chdir.exists():
        return out
    for p in sorted(chdir.glob("*/chapter.json"), key=lambda x: x.stat().st_mtime):
        try:
            out.append(Chapter(**_safe_read_json(p)))
        except Exception:
            continue

    def sort_key(c: Chapter) -> Tuple:
        return (
            c.volume_number if c.volume_number is not None else 10_000,
            c.order if c.order is not None else 10_000,
            c.chapter_number if c.chapter_number is not None else 10_000,
            c.part if c.part is not None else 0,
            c.title.lower(),
        )

    out.sort(key=sort_key)
    return out


def get_chapter(book_id: str, chapter_id: str) -> Chapter:
    p = _chapter_json(book_id, chapter_id)
    if not p.exists():
        raise FileNotFoundError(chapter_id)
    return Chapter(**_safe_read_json(p))


def create_chapter(
    book_id: str,
    title: str,
    *,
    volume_number: Optional[int] = None,
    order: Optional[int] = None,
    chapter_number: Optional[int] = None,
    part: Optional[int] = None,
    unlock_on: Optional[str] = None,
    raw_text: Optional[str] = None,
) -> Chapter:
    ensure_dirs()
    _ = get_book(book_id)
    ch_id = str(uuid.uuid4())
    now = now_iso()
    chapter = Chapter(
        id=ch_id,
        book_id=book_id,
        title=title,
        volume_number=volume_number,
        order=order,
        chapter_number=chapter_number,
        part=part,
        unlock_on=unlock_on,
        created_at=now,
        updated_at=now,
        has_raw=False,
        pipeline={},
    )
    cdir = _chapter_dir(book_id, ch_id)
    cdir.mkdir(parents=True, exist_ok=True)
    if raw_text is not None and raw_text.strip():
        (cdir / "raw.txt").write_text(raw_text, encoding="utf-8")
        chapter.has_raw = True
    _write_json(_chapter_json(book_id, ch_id), chapter.model_dump())
    return chapter


def update_chapter_raw(book_id: str, chapter_id: str, raw_text: str) -> Chapter:
    chapter = get_chapter(book_id, chapter_id)
    cdir = _chapter_dir(book_id, chapter_id)
    cdir.mkdir(parents=True, exist_ok=True)
    (cdir / "raw.txt").write_text(raw_text, encoding="utf-8")
    chapter.has_raw = True
    chapter.updated_at = now_iso()
    _write_json(_chapter_json(book_id, chapter_id), chapter.model_dump())
    return chapter


def read_artifact_text(book_id: str, chapter_id: str, name: str) -> str:
    cdir = _chapter_dir(book_id, chapter_id)
    p = cdir / name
    if not p.exists():
        raise FileNotFoundError(name)
    return p.read_text(encoding="utf-8")


def read_artifact_json(book_id: str, chapter_id: str, name: str) -> Any:
    cdir = _chapter_dir(book_id, chapter_id)
    p = cdir / name
    if not p.exists():
        raise FileNotFoundError(name)
    return json.loads(p.read_text(encoding="utf-8"))


def ingest_relibrary_html(book_id: str, chapter_id: str, html: str) -> Dict[str, Any]:
    ensure_dirs()

    chapter = get_chapter(book_id, chapter_id)
    cdir = _chapter_dir(book_id, chapter_id)
    cdir.mkdir(parents=True, exist_ok=True)

    if not html or not html.strip():
        raise ValueError("Empty HTML")

    parsed = parse_relibrary_entry_html(html)
    structured = parsed["structured"]
    raw_text = parsed["raw_text"]

    (cdir / "source.relibrary.html").write_text(html, encoding="utf-8")
    _write_json(cdir / "source.relibrary.json", structured)
    (cdir / "raw.txt").write_text(raw_text, encoding="utf-8")

    # Clear derived outputs so UI can't show stale results
    for name in [
        "normalized.txt",
        "segments.json",
        "annotations.json",
        "tts_script.txt",
        "pipeline.json",
        "performance_plan.json",
        "llm_output.json",
        "llm_output_chunks.jsonl",
        "llm_trace.jsonl",
        "llm_error.txt",
    ]:
        p = cdir / name
        if p.exists():
            try:
                p.unlink()
            except Exception:
                pass

    chapter.has_raw = True
    chapter.updated_at = now_iso()
    chapter.pipeline = {}
    _write_json(_chapter_json(book_id, chapter_id), chapter.model_dump())

    return {
        "structured": structured,
        "raw_text": raw_text,
        "artifacts": list_chapter_artifacts(book_id, chapter_id),
    }


def run_chapter_pipeline(book_id: str, chapter_id: str) -> Dict[str, Any]:
    chapter = get_chapter(book_id, chapter_id)
    cdir = _chapter_dir(book_id, chapter_id)
    raw_path = cdir / "raw.txt"
    if not raw_path.exists():
        raise ValueError("Chapter has no raw.txt yet")

    raw = raw_path.read_text(encoding="utf-8")
    result = run_pipeline(raw)

    (cdir / "normalized.txt").write_text(result["normalized_text"], encoding="utf-8")
    _write_json(cdir / "segments.json", result["segments"])
    _write_json(cdir / "annotations.json", result["annotations"])
    (cdir / "tts_script.txt").write_text(result["tts_script"], encoding="utf-8")
    _write_json(
        cdir / "pipeline.json",
        {k: v for k, v in result.items() if k not in ("normalized_text", "segments", "annotations", "tts_script")},
    )

    chapter.pipeline = chapter.pipeline or {}
    chapter.pipeline.update(
        {
            "last_run_at": now_iso(),
            "stats": result.get("stats", {}),
            "artifacts": [
                "raw.txt",
                "normalized.txt",
                "segments.json",
                "annotations.json",
                "tts_script.txt",
                "pipeline.json",
            ],
        }
    )
    chapter.updated_at = now_iso()
    _write_json(_chapter_json(book_id, chapter_id), chapter.model_dump())
    return chapter.pipeline


def _surrounding_chapter_context(book_id: str, chapter_id: str) -> List[Dict[str, Any]]:
    """
    Build a context bundle containing snippets from previous/next chapters:
    - tries to use segments.json for those chapters (runs pipeline if needed and raw exists)
    - returns a small list of dicts with chapter titles + segment snippets
    """
    before_n = _env_int("AUDIOBOOK_LLM_SURROUNDING_CHAPTERS_BEFORE", 2)
    after_n = _env_int("AUDIOBOOK_LLM_SURROUNDING_CHAPTERS_AFTER", 2)
    segs_per = _env_int("AUDIOBOOK_LLM_SURROUNDING_SEGMENTS", 8)

    chs = list_chapters(book_id)
    idx = next((i for i, c in enumerate(chs) if c.id == chapter_id), None)
    if idx is None:
        return []

    neighbors: List[Tuple[str, Chapter]] = []
    for j in range(max(0, idx - before_n), idx):
        neighbors.append(("prev", chs[j]))
    for j in range(idx + 1, min(len(chs), idx + 1 + after_n)):
        neighbors.append(("next", chs[j]))

    out: List[Dict[str, Any]] = []
    for direction, ch in neighbors:
        cdir = _chapter_dir(book_id, ch.id)
        seg_path = cdir / "segments.json"
        raw_path = cdir / "raw.txt"

        if not seg_path.exists() and raw_path.exists():
            try:
                run_chapter_pipeline(book_id, ch.id)
            except Exception:
                pass

        if not seg_path.exists():
            continue

        try:
            segs = json.loads(seg_path.read_text(encoding="utf-8"))
        except Exception:
            continue

        compact = []
        for s in segs:
            txt = (s.get("text") or "").strip()
            if not txt:
                continue
            compact.append({"id": str(s.get("id")), "kind": str(s.get("kind") or "narration"), "text": txt})

        if not compact:
            continue

        snippet = compact[-segs_per:] if direction == "prev" else compact[:segs_per]

        out.append(
            {
                "direction": direction,
                "chapter_id": ch.id,
                "chapter_title": ch.title,
                "segments": snippet,
            }
        )

    return out


def run_chapter_llm_analysis(book_id: str, chapter_id: str) -> Dict[str, Any]:
    """
    Produces performance_plan.json using the configured LLM provider.
    Includes snippets from 2 prev + 2 next chapters where possible.

    Writes:
      - llm_trace.jsonl (streamed trace + deltas)
      - llm_output_chunks.jsonl (raw JSON emitted per chunk attempt)
      - performance_plan.json (final merged validated plan)
      - llm_output.json (alias of performance_plan.json for easy discovery in UI)
    """
    book = get_book(book_id)
    chapter = get_chapter(book_id, chapter_id)
    cdir = _chapter_dir(book_id, chapter_id)

    seg_path = cdir / "segments.json"
    raw_path = cdir / "raw.txt"

    if not seg_path.exists():
        if raw_path.exists():
            run_chapter_pipeline(book_id, chapter_id)
        else:
            raise ValueError("No segments.json yet. Paste raw text and run pipeline first.")

    segments = json.loads(seg_path.read_text(encoding="utf-8"))

    known_characters: List[str] = []
    try:
        known_characters = list((book.metadata or {}).get("characters") or [])
    except Exception:
        known_characters = []

    # Lock to prevent double-run
    lock_path = cdir / "llm_running.json"
    if lock_path.exists():
        try:
            info = json.loads(lock_path.read_text(encoding="utf-8"))
            started_at = info.get("started_at")
            run_id = info.get("run_id")
            raise ValueError(f"LLM analysis already running (run_id={run_id}, started_at={started_at})")
        except ValueError:
            raise
        except Exception:
            raise ValueError("LLM analysis already running")

    run_id = str(uuid.uuid4())
    lock_path.write_text(json.dumps({"run_id": run_id, "started_at": now_iso()}, ensure_ascii=False), encoding="utf-8")

    # Clear stale outputs so UI doesn't show old results
    for name in ["performance_plan.json", "llm_output.json", "llm_output_chunks.jsonl", "llm_error.txt"]:
        p = cdir / name
        if p.exists():
            try:
                p.unlink()
            except Exception:
                pass

    trace_path = cdir / "llm_trace.jsonl"
    try:
        trace_path.write_text("", encoding="utf-8")
    except Exception:
        trace_path = None  # type: ignore[assignment]

    output_chunks_path = cdir / "llm_output_chunks.jsonl"
    try:
        output_chunks_path.write_text("", encoding="utf-8")
    except Exception:
        output_chunks_path = None  # type: ignore[assignment]

    try:
        surrounding = _surrounding_chapter_context(book_id, chapter_id)

        plan = analyze_chapter_segments(
            segments,
            book_title=book.title,
            chapter_title=chapter.title,
            known_characters=known_characters,
            surrounding_chapters=surrounding,
            trace_path=trace_path,
            raw_output_path=output_chunks_path,
            run_id=run_id,
        )

    except Exception as e:
        (cdir / "llm_error.txt").write_text(str(e), encoding="utf-8")
        if trace_path:
            try:
                with trace_path.open("a", encoding="utf-8", newline="\n") as f:
                    f.write(
                        json.dumps(
                            {
                                "event": "analyze_error",
                                "run_id": run_id,
                                "error": str(e),
                                "ts": now_iso(),
                            },
                            ensure_ascii=False,
                        )
                        + "\n"
                    )
            except Exception:
                pass
        raise

    finally:
        try:
            if lock_path.exists():
                lock_path.unlink()
        except Exception:
            pass

    # Persist artifacts
    plan_obj = plan.model_dump()
    _write_json(cdir / "performance_plan.json", plan_obj)
    _write_json(cdir / "llm_output.json", plan_obj)

    # Update chapter metadata
    cfg = get_llm_config()
    chapter.pipeline = chapter.pipeline or {}
    chapter.pipeline["llm"] = {
        "last_run_at": now_iso(),
        "run_id": run_id,
        "provider": cfg.provider,
        "model": cfg.model,
        "artifact": "performance_plan.json",
        "output": "llm_output.json",
        "chunk_outputs": "llm_output_chunks.jsonl",
        "segment_count": len(segments),
        "trace": "llm_trace.jsonl",
        "surrounding_before": _env_int("AUDIOBOOK_LLM_SURROUNDING_CHAPTERS_BEFORE", 2),
        "surrounding_after": _env_int("AUDIOBOOK_LLM_SURROUNDING_CHAPTERS_AFTER", 2),
        "surrounding_segments": _env_int("AUDIOBOOK_LLM_SURROUNDING_SEGMENTS", 8),
    }
    chapter.updated_at = now_iso()
    _write_json(_chapter_json(book_id, chapter_id), chapter.model_dump())

    return chapter.pipeline["llm"]


def list_chapter_artifacts(book_id: str, chapter_id: str) -> List[str]:
    cdir = _chapter_dir(book_id, chapter_id)
    if not cdir.exists():
        return []
    return sorted([p.name for p in cdir.iterdir() if p.is_file() and p.name != "chapter.json"])


def export_chapter_zip(book_id: str, chapter_id: str) -> bytes:
    chapter = get_chapter(book_id, chapter_id)
    cdir = _chapter_dir(book_id, chapter_id)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("chapter.json", json.dumps(chapter.model_dump(), indent=2, ensure_ascii=False))
        for p in cdir.iterdir():
            if p.is_file() and p.name != "chapter.json":
                z.write(p, arcname=p.name)
    return buf.getvalue()


def import_from_manual_index(index: Dict[str, Any]) -> Tuple[Book, int]:
    ensure_dirs()

    book_meta = index.get("book") or {}
    source = index.get("source") or {}
    provider = index.get("provider") or "manual"
    mode = index.get("mode") or "manual"

    book = create_book(
        title=book_meta.get("title") or "Untitled",
        metadata=book_meta,
        source={
            "provider": provider,
            "mode": mode,
            **source,
        },
    )

    created = 0
    for vol in index.get("volumes") or []:
        vol_num = vol.get("volume_number")
        for ch in vol.get("chapters") or []:
            if isinstance(ch, str):
                title = ch
                chapter_number = None
                part = None
                unlock_on = None
                order = None
            else:
                display = ch.get("display_title") or ch.get("title") or ""
                title = display
                title = title.replace("\t", " ").strip()
                title = title.rsplit("(Unlocks on", 1)[0].rstrip()
                chapter_number = ch.get("chapter_number")
                part = ch.get("part")
                unlock_on = ch.get("unlock_on")
                order = ch.get("order")

                if ch.get("type") == "chapter" and chapter_number is not None:
                    base_title = ch.get("chapter_title") or title
                    if part:
                        title = f"Chapter {chapter_number}: {base_title} (Part {part})"
                    else:
                        title = f"Chapter {chapter_number}: {base_title}"
                elif ch.get("type") == "prologue":
                    title = "Prologue"

            create_chapter(
                book.id,
                title=title,
                volume_number=vol_num,
                order=order,
                chapter_number=chapter_number,
                part=part,
                unlock_on=unlock_on,
            )
            created += 1

    return book, created
