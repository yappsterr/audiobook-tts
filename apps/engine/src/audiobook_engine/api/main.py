from __future__ import annotations

import json
from typing import Any, Dict
import os  # NEW

from fastapi import Body, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

from audiobook_engine.imports.manual_index import list_manual_indexes, read_manual_index
from audiobook_engine.models.library import (
    CreateBookRequest,
    CreateChapterRequest,
    ManualIndexImportResponse,
    UpdateRawRequest,
)
from audiobook_engine.storage.library_store import (
    create_book,
    create_chapter,
    export_chapter_zip,
    get_book,
    get_chapter,
    import_from_manual_index,
    list_books,
    list_chapter_artifacts,
    list_chapters,
    read_artifact_json,
    read_artifact_text,
    run_chapter_pipeline,
    update_chapter_raw,
    # NEW:
    run_chapter_llm_analysis,
)
from audiobook_engine.storage.paths import ensure_dirs

# NEW:
from audiobook_engine.llm.config import get_llm_config


app = FastAPI(title="audiobook-engine", version="0.1.0")

# Dev-friendly CORS (Vite)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5174",
        "http://localhost:5174",
        "http://127.0.0.1:5175",
        "http://localhost:5175",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def _startup() -> None:
    ensure_dirs()


@app.get("/healthz")
def healthz() -> Dict[str, Any]:
    return {"ok": True}


# NEW: LLM config (no secrets)
@app.get("/llm/config")
def llm_config() -> Dict[str, Any]:
    cfg = get_llm_config()
    return {
        "provider": cfg.provider,
        "base_url": cfg.base_url,
        "model": cfg.model,
        "temperature": cfg.temperature,
        "max_tokens": cfg.max_tokens,
        "seed": cfg.seed,
    }


# -----------------------
# Library
# -----------------------

@app.get("/library/books")
def api_list_books():
    return [b.model_dump() for b in list_books()]


@app.post("/library/books")
def api_create_book(req: CreateBookRequest):
    b = create_book(req.title, metadata=req.metadata, source=req.source)
    return b.model_dump()


@app.get("/library/books/{book_id}")
def api_get_book(book_id: str):
    try:
        return get_book(book_id).model_dump()
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Book not found")


@app.get("/library/books/{book_id}/chapters")
def api_list_chapters(book_id: str):
    try:
        _ = get_book(book_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Book not found")
    return [c.model_dump() for c in list_chapters(book_id)]


@app.post("/library/books/{book_id}/chapters")
def api_create_chapter(book_id: str, req: CreateChapterRequest):
    try:
        ch = create_chapter(
            book_id,
            title=req.title,
            volume_number=req.volume_number,
            order=req.order,
            chapter_number=req.chapter_number,
            part=req.part,
            unlock_on=req.unlock_on,
            raw_text=req.raw_text,
        )
        return ch.model_dump()
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Book not found")


@app.get("/library/books/{book_id}/chapters/{chapter_id}")
def api_get_chapter(book_id: str, chapter_id: str):
    try:
        return get_chapter(book_id, chapter_id).model_dump()
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")


@app.put("/library/books/{book_id}/chapters/{chapter_id}/raw")
def api_update_raw(book_id: str, chapter_id: str, req: UpdateRawRequest):
    try:
        ch = update_chapter_raw(book_id, chapter_id, req.raw_text)
        return ch.model_dump()
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")


@app.post("/library/books/{book_id}/chapters/{chapter_id}/pipeline")
def api_run_pipeline(book_id: str, chapter_id: str):
    try:
        pipeline = run_chapter_pipeline(book_id, chapter_id)
        return pipeline
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


# NEW: LLM analysis
@app.post("/library/books/{book_id}/chapters/{chapter_id}/analyze")
def api_analyze_chapter(book_id: str, chapter_id: str):
    try:
        meta = run_chapter_llm_analysis(book_id, chapter_id)
        return meta
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/library/books/{book_id}/chapters/{chapter_id}/artifacts")
def api_list_artifacts(book_id: str, chapter_id: str):
    try:
        return {"artifacts": list_chapter_artifacts(book_id, chapter_id)}
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")


@app.get("/library/books/{book_id}/chapters/{chapter_id}/artifact/{name}")
def api_get_artifact(book_id: str, chapter_id: str, name: str):
    # basic path traversal guard
    if "/" in name or "\\" in name or ".." in name:
        raise HTTPException(status_code=400, detail="Invalid artifact name")
    try:
        if name.endswith(".json"):
            return JSONResponse(read_artifact_json(book_id, chapter_id, name))
        else:
            return Response(content=read_artifact_text(book_id, chapter_id, name), media_type="text/plain; charset=utf-8")
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Artifact not found")


@app.get("/library/books/{book_id}/chapters/{chapter_id}/export")
def api_export_chapter(book_id: str, chapter_id: str):
    try:
        data = export_chapter_zip(book_id, chapter_id)
        return Response(
            content=data,
            media_type="application/zip",
            headers={
                "Content-Disposition": f'attachment; filename="chapter-{chapter_id}.zip"'
            },
        )
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")


# -----------------------
# Manual index importing (MVP)
# -----------------------

@app.get("/imports/manual-indexes")
def api_list_manual_indexes():
    return list_manual_indexes()


@app.post("/imports/manual-indexes/{index_id}/import", response_model=ManualIndexImportResponse)
def api_import_manual_index_file(index_id: str):
    try:
        index = read_manual_index(index_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Index file not found")
    book, created = import_from_manual_index(index)
    return ManualIndexImportResponse(book_id=book.id, created_chapters=created)


@app.post("/imports/manual-index", response_model=ManualIndexImportResponse)
def api_import_manual_index_body(index: Dict[str, Any] = Body(...)):
    # Accept arbitrary JSON (validated lightly by import code)
    try:
        book, created = import_from_manual_index(index)
        return ManualIndexImportResponse(book_id=book.id, created_chapters=created)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


# -----------------------
# Re:Library URL importer (disabled)
# -----------------------

@app.post("/library/import/re-library")
def api_relibrary_disabled():
    raise HTTPException(
        status_code=501,
        detail="Re:Library URL importing is under construction / disabled for now. Use manual index JSON import instead.",
    )
