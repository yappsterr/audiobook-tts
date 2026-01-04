from __future__ import annotations

import asyncio
from typing import Any, Dict
import os  # NEW
from pathlib import Path
import time

from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse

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
    run_chapter_llm_analysis,
    ingest_relibrary_html,
)
from audiobook_engine.storage.paths import ensure_dirs, BOOKS_DIR

from audiobook_engine.llm.config import get_llm_config

# Load .env (repo root) automatically
try:
    from dotenv import load_dotenv
    from audiobook_engine.storage.paths import REPO_ROOT
    load_dotenv(REPO_ROOT / ".env")
except Exception:
    pass

app = FastAPI(title="audiobook-engine", version="0.1.0")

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
        "ollama_num_ctx": cfg.ollama_num_ctx,
        "ollama_keep_alive": cfg.ollama_keep_alive,
    }


@app.get("/library/books")
def api_list_books():
    return [b.model_dump() for b in list_books()]


@app.post("/library/books")
def api_create_book(req: CreateBookRequest):
    b = create_book(req.title, metadata=req.metadata, source=req.source)
    return b.model_dump()


@app.get("/library/books/overview")
def api_list_books_overview():
    books = list_books()
    out = []
    for b in books:
        chs = list_chapters(b.id)
        total = len(chs)
        raw = sum(1 for c in chs if c.has_raw)
        piped = sum(1 for c in chs if (c.pipeline or {}).get("last_run_at"))
        out.append({**b.model_dump(), "stats": {"chapters": total, "raw": raw, "pipeline": piped}})
    return out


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


@app.post("/library/books/{book_id}/chapters/{chapter_id}/analyze")
def api_analyze_chapter(book_id: str, chapter_id: str):
    try:
        meta = run_chapter_llm_analysis(book_id, chapter_id)
        return meta
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    except ValueError as e:
        msg = str(e)
        if "already running" in msg.lower():
            raise HTTPException(status_code=409, detail=msg)
        raise HTTPException(status_code=400, detail=msg)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/library/books/{book_id}/chapters/{chapter_id}/analyze/stream")
async def api_analyze_stream(book_id: str, chapter_id: str, request: Request):
    """
    Server-Sent Events stream of llm_trace.jsonl lines as they're appended.
    This lets the UI update live WITHOUT polling.
    """
    try:
        _ = get_chapter(book_id, chapter_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")

    trace_path = BOOKS_DIR / book_id / "chapters" / chapter_id / "llm_trace.jsonl"

    async def gen():
        pos = 0
        buf = ""
        last_ping = time.monotonic()

        while True:
            if await request.is_disconnected():
                break

            # keepalive ping every ~5s
            now = time.monotonic()
            if now - last_ping >= 5.0:
                last_ping = now
                yield ": ping\n\n"

            if trace_path.exists():
                try:
                    size = trace_path.stat().st_size
                    if size < pos:
                        pos = 0  # file truncated
                    with trace_path.open("r", encoding="utf-8") as f:
                        f.seek(pos)
                        chunk = f.read()
                        pos = f.tell()
                    if chunk:
                        buf += chunk
                        parts = buf.split("\n")
                        # last part may be incomplete
                        buf = parts[-1]
                        for line in parts[:-1]:
                            line = line.strip()
                            if not line:
                                continue
                            yield f"data: {line}\n\n"
                except Exception:
                    # don't kill the stream on transient file read errors
                    pass

            await asyncio.sleep(0.25)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/library/books/{book_id}/chapters/{chapter_id}/artifacts")
def api_list_artifacts(book_id: str, chapter_id: str):
    try:
        return {"artifacts": list_chapter_artifacts(book_id, chapter_id)}
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")


@app.get("/library/books/{book_id}/chapters/{chapter_id}/artifact/{name}")
def api_get_artifact(book_id: str, chapter_id: str, name: str):
    if "/" in name or "\\" in name or ".." in name:
        raise HTTPException(status_code=400, detail="Invalid artifact name")
    try:
        if name.endswith(".json"):
            return JSONResponse(read_artifact_json(book_id, chapter_id, name))
        else:
            return Response(
                content=read_artifact_text(book_id, chapter_id, name),
                media_type="text/plain; charset=utf-8",
            )
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Artifact not found")


@app.get("/library/books/{book_id}/chapters/{chapter_id}/export")
def api_export_chapter(book_id: str, chapter_id: str):
    try:
        data = export_chapter_zip(book_id, chapter_id)
        return Response(
            content=data,
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="chapter-{chapter_id}.zip"'},
        )
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")


@app.post("/library/books/{book_id}/chapters/{chapter_id}/ingest/relibrary-html")
def api_ingest_relibrary_html(book_id: str, chapter_id: str, body: Dict[str, Any] = Body(...)):
    html = body.get("html") if isinstance(body, dict) else None
    if not isinstance(html, str):
        raise HTTPException(status_code=400, detail="Missing 'html' in body")

    try:
        return ingest_relibrary_html(book_id, chapter_id, html)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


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
    try:
        book, created = import_from_manual_index(index)
        return ManualIndexImportResponse(book_id=book.id, created_chapters=created)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/library/import/re-library")
def api_relibrary_disabled():
    raise HTTPException(
        status_code=501,
        detail="Re:Library URL importing is under construction / disabled for now. Use manual index JSON import instead.",
    )
