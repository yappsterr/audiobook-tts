from __future__ import annotations

import io
import json
import uuid
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from audiobook_engine.models.library import Book, Chapter
from audiobook_engine.pipeline.runner import run_pipeline
from audiobook_engine.storage.paths import BOOKS_DIR, ensure_dirs
from audiobook_engine.utils.time import now_iso

# NEW:
from audiobook_engine.llm.analyze import analyze_chapter_segments
from audiobook_engine.llm.config import get_llm_config


def _safe_read_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False), encoding="utf-8")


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
        # Sort by volume, then order, then chapter number, then part, then title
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
    # Ensure book exists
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


def run_chapter_pipeline(book_id: str, chapter_id: str) -> Dict[str, Any]:
    chapter = get_chapter(book_id, chapter_id)
    cdir = _chapter_dir(book_id, chapter_id)
    raw_path = cdir / "raw.txt"
    if not raw_path.exists():
        raise ValueError("Chapter has no raw.txt yet")

    raw = raw_path.read_text(encoding="utf-8")
    result = run_pipeline(raw)

    # Persist artifacts
    (cdir / "normalized.txt").write_text(result["normalized_text"], encoding="utf-8")
    _write_json(cdir / "segments.json", result["segments"])
    _write_json(cdir / "annotations.json", result["annotations"])
    (cdir / "tts_script.txt").write_text(result["tts_script"], encoding="utf-8")
    _write_json(
        cdir / "pipeline.json",
        {
            k: v
            for k, v in result.items()
            if k not in ("normalized_text", "segments", "annotations", "tts_script")
        },
    )

    # Update chapter metadata (CHANGED: preserve other keys like pipeline["llm"])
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


# NEW:
def run_chapter_llm_analysis(book_id: str, chapter_id: str) -> Dict[str, Any]:
    """
    Produces performance_plan.json using the configured LLM provider.
    Requires segments.json (runs preprocess pipeline automatically if raw.txt exists).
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

    known_characters = []
    try:
        known_characters = list((book.metadata or {}).get("characters") or [])
    except Exception:
        known_characters = []

    plan = analyze_chapter_segments(
        segments,
        book_title=book.title,
        chapter_title=chapter.title,
        known_characters=known_characters,
    )

    # Persist artifact
    _write_json(cdir / "performance_plan.json", plan.model_dump())

    # Update chapter metadata
    cfg = get_llm_config()
    chapter.pipeline = chapter.pipeline or {}
    chapter.pipeline["llm"] = {
        "last_run_at": now_iso(),
        "provider": cfg.provider,
        "model": cfg.model,
        "artifact": "performance_plan.json",
        "segment_count": len(segments),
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
        # Always include chapter.json
        z.writestr("chapter.json", json.dumps(chapter.model_dump(), indent=2, ensure_ascii=False))
        for p in cdir.iterdir():
            if p.is_file() and p.name != "chapter.json":
                z.write(p, arcname=p.name)
    return buf.getvalue()


def import_from_manual_index(index: Dict[str, Any]) -> Tuple[Book, int]:
    """Create a book + chapter stubs from a manual index JSON."""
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
            # chapter object may be either a string or dict depending on generator
            if isinstance(ch, str):
                title = ch
                chapter_number = None
                part = None
                unlock_on = None
                order = None
            else:
                # prefer display_title without unlock note
                display = ch.get("display_title") or ch.get("title") or ""
                # strip unlock note from end
                title = display
                title = title.replace("\t", " ").strip()
                title = title.rsplit("(Unlocks on", 1)[0].rstrip()
                chapter_number = ch.get("chapter_number")
                part = ch.get("part")
                unlock_on = ch.get("unlock_on")
                order = ch.get("order")

                # If we have parsed chapter_title, rebuild a clean title consistently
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
