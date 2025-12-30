from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict

from audiobook_engine.llm.provider import get_llm_provider
from audiobook_engine.models.analysis import (
    AnalysisBookInfo,
    AnalysisChapterInfo,
    AnalysisInputV1,
    AnalysisUtterance,
)
from audiobook_engine.storage.library_store import (
    get_book,
    get_chapter,
    read_artifact_json,
    run_chapter_pipeline,
)
from audiobook_engine.storage.paths import BOOKS_DIR, ensure_dirs


def _chapter_dir(book_id: str, chapter_id: str) -> Path:
    return BOOKS_DIR / book_id / "chapters" / chapter_id


def _write_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False), encoding="utf-8")


def build_analysis_input(book_id: str, chapter_id: str) -> AnalysisInputV1:
    book = get_book(book_id)
    chapter = get_chapter(book_id, chapter_id)

    cdir = _chapter_dir(book_id, chapter_id)
    seg_path = cdir / "segments.json"

    # Ensure pipeline artifacts exist
    if not seg_path.exists():
        run_chapter_pipeline(book_id, chapter_id)

    segments = read_artifact_json(book_id, chapter_id, "segments.json")

    utterances: list[AnalysisUtterance] = []
    for seg in segments:
        utterances.append(
            AnalysisUtterance(
                id=str(seg.get("id")),
                kind=str(seg.get("kind") or "narration"),
                text=str(seg.get("text") or "").strip(),
            )
        )

    analysis_input = AnalysisInputV1(
        book=AnalysisBookInfo(
            id=book.id,
            title=book.title,
            metadata=book.metadata or {},
        ),
        chapter=AnalysisChapterInfo(
            id=chapter.id,
            title=chapter.title,
            volume_number=chapter.volume_number,
            chapter_number=chapter.chapter_number,
            part=chapter.part,
        ),
        cast=[],
        voice_profiles=[],
        utterances=utterances,
    )

    _write_json(cdir / "analysis_input.v1.json", analysis_input.model_dump())
    return analysis_input


def analyze_chapter(book_id: str, chapter_id: str) -> Dict[str, Any]:
    """
    Runs:
      - analysis_input build (deterministic)
      - speaker attribution (LLM)
      - performance plan (LLM)
    Persists artifacts in chapter folder.
    """
    ensure_dirs()

    # Will raise FileNotFoundError if invalid
    _ = get_book(book_id)
    _ = get_chapter(book_id, chapter_id)

    analysis_input = build_analysis_input(book_id, chapter_id)
    provider = get_llm_provider()

    speakers = provider.infer_speaker_attribution(analysis_input)
    plan = provider.infer_performance_plan(analysis_input, speakers)

    cdir = _chapter_dir(book_id, chapter_id)
    _write_json(cdir / "speaker_attribution.v1.json", speakers.model_dump())
    _write_json(cdir / "performance_plan.v1.json", plan.model_dump())

    return {
        "ok": True,
        "artifacts": [
            "analysis_input.v1.json",
            "speaker_attribution.v1.json",
            "performance_plan.v1.json",
        ],
    }
