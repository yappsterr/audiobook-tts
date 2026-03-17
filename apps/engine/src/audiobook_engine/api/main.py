from __future__ import annotations

import asyncio
from dataclasses import asdict
from typing import Any, Dict, Optional
import os
from pathlib import Path
import time

from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse

from audiobook_engine.imports.manual_index import list_manual_indexes, read_manual_index
from audiobook_engine.jobs.manager import list_jobs, read_job
from audiobook_engine.jobs.runner import enqueue_job, list_active_jobs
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
    read_llm_control,
    read_character_bible,
    read_voice_registry,
    reset_chapter_data,
    reset_chapter_analysis,
    run_chapter_pipeline,
    update_llm_control,
    write_character_bible,
    write_voice_registry,
    update_chapter_raw,
    run_chapter_llm_analysis,
    ingest_relibrary_html,
)
from audiobook_engine.storage.paths import ensure_dirs, BOOKS_DIR

from audiobook_engine.llm.config import get_llm_config
from audiobook_engine.llm.runtime import (
    normalize_device_preference,
    normalize_max_concurrency,
    normalize_num_ctx,
    ollama_list_models,
    ollama_ps,
    ollama_pull_model,
    ollama_stop_model,
    llm_utilization,
    read_llm_runtime,
    write_llm_tuning,
    write_llm_model_override,
    write_llm_runtime,
)
from audiobook_engine.utils.time import now_iso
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
        "ollama_device": cfg.ollama_device,
        "max_concurrency": cfg.max_concurrency,
    }

@app.get("/llm/runtime")
def llm_runtime() -> Dict[str, Any]:
    runtime = read_llm_runtime()
    return {
        "device_preference": runtime.device_preference,
        "model_override": runtime.model_override,
        "ollama_num_ctx": runtime.ollama_num_ctx,
        "max_concurrency": runtime.max_concurrency,
        "updated_at": runtime.updated_at,
    }

@app.put("/llm/runtime")
def llm_runtime_update(body: Dict[str, Any] = Body(...)) -> Dict[str, Any]:
    raw = str(body.get("device_preference") or "").strip().lower()
    if raw not in ("auto", "cpu", "gpu"):
        raise HTTPException(status_code=400, detail="device_preference must be auto|cpu|gpu")
    device = normalize_device_preference(raw)
    runtime = write_llm_runtime(device)
    return {
        "device_preference": runtime.device_preference,
        "model_override": runtime.model_override,
        "ollama_num_ctx": runtime.ollama_num_ctx,
        "max_concurrency": runtime.max_concurrency,
        "updated_at": runtime.updated_at,
    }

@app.put("/llm/runtime/model")
def llm_runtime_model(body: Dict[str, Any] = Body(...)) -> Dict[str, Any]:
    raw = body.get("model")
    model = str(raw).strip() if raw is not None else ""
    runtime = write_llm_model_override(model)
    return {
        "model_override": runtime.model_override,
        "device_preference": runtime.device_preference,
        "ollama_num_ctx": runtime.ollama_num_ctx,
        "max_concurrency": runtime.max_concurrency,
        "updated_at": runtime.updated_at,
    }

@app.put("/llm/runtime/tuning")
def llm_runtime_tuning(body: Dict[str, Any] = Body(...)) -> Dict[str, Any]:
    current = read_llm_runtime()

    def _parse_optional_int(key: str) -> Optional[int]:
        if key not in body:
            return None
        raw = body.get(key)
        if raw is None or raw == "":
            return None
        try:
            return int(raw)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail=f"{key} must be an integer or null")

    next_num_ctx = current.ollama_num_ctx
    next_max_concurrency = current.max_concurrency

    if "ollama_num_ctx" in body:
        next_num_ctx = normalize_num_ctx(_parse_optional_int("ollama_num_ctx"))
    if "max_concurrency" in body:
        next_max_concurrency = normalize_max_concurrency(_parse_optional_int("max_concurrency"))

    runtime = write_llm_tuning(next_num_ctx, next_max_concurrency)
    return {
        "device_preference": runtime.device_preference,
        "model_override": runtime.model_override,
        "ollama_num_ctx": runtime.ollama_num_ctx,
        "max_concurrency": runtime.max_concurrency,
        "updated_at": runtime.updated_at,
    }

@app.post("/llm/runtime/reload")
def llm_runtime_reload(body: Optional[Dict[str, Any]] = Body(default=None)) -> Dict[str, Any]:
    cfg = get_llm_config()
    if cfg.provider != "ollama":
        return {"ok": False, "error": "reload only supported for ollama", "provider": cfg.provider}
    payload = body or {}
    model = str(payload.get("model") or cfg.model or "").strip()
    if not model:
        raise HTTPException(status_code=400, detail="model is required")
    result = ollama_stop_model(model)
    return {
        "ok": bool(result.get("ok")),
        "model": model,
        "error": result.get("error"),
        "note": result.get("note"),
    }

@app.get("/llm/status")
def llm_status() -> Dict[str, Any]:
    cfg = get_llm_config()
    runtime = read_llm_runtime()
    usage: Dict[str, Any]
    if cfg.provider == "ollama":
        usage = ollama_ps()
    else:
        usage = {"models": [], "checked_at": now_iso(), "note": "usage is only available for ollama"}
    return {
        "provider": cfg.provider,
        "model": cfg.model,
        "device_preference": runtime.device_preference,
        "model_override": runtime.model_override,
        "runtime_updated_at": runtime.updated_at,
        "ollama_num_ctx": cfg.ollama_num_ctx,
        "max_concurrency": cfg.max_concurrency,
        "runtime_ollama_num_ctx": runtime.ollama_num_ctx,
        "runtime_max_concurrency": runtime.max_concurrency,
        "usage": usage,
    }

@app.get("/llm/utilization")
def llm_utilization_status() -> Dict[str, Any]:
    return llm_utilization()

@app.get("/llm/models")
def llm_models() -> Dict[str, Any]:
    cfg = get_llm_config()
    if cfg.provider != "ollama":
        return {"models": [], "checked_at": now_iso(), "note": "model list is only available for ollama"}
    return ollama_list_models()

@app.post("/llm/models/pull")
def llm_models_pull(body: Dict[str, Any] = Body(...)) -> Dict[str, Any]:
    cfg = get_llm_config()
    if cfg.provider != "ollama":
        return {"ok": False, "error": "model pull only supported for ollama", "model": ""}
    model = str(body.get("model") or "").strip()
    if not model:
        raise HTTPException(status_code=400, detail="model is required")
    return ollama_pull_model(model)

def _job_payload(book_id: str, chapter_id: str) -> Dict[str, Any]:
    return {"book_id": book_id, "chapter_id": chapter_id}

def _job_response(job: Any) -> Dict[str, Any]:
    return {"job_id": job.id, "status": job.status, "type": job.type}

@app.get("/jobs")
def api_list_jobs(limit: int = 50):
    jobs = list_jobs(limit=limit)
    by_id = {j.id: j for j in jobs}
    for j in list_active_jobs():
        if j.id not in by_id:
            jobs.append(j)
            by_id[j.id] = j
    return [asdict(j) for j in jobs]

@app.get("/jobs/active")
def api_list_active_jobs():
    return [asdict(j) for j in list_active_jobs()]

@app.get("/jobs/{job_id}")
def api_get_job(job_id: str):
    try:
        return asdict(read_job(job_id))
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Job not found")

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

@app.get("/library/books/{book_id}/character-bible")
def api_get_character_bible(book_id: str):
    try:
        _ = get_book(book_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Book not found")
    return read_character_bible(book_id)

@app.put("/library/books/{book_id}/character-bible")
def api_put_character_bible(book_id: str, body: Dict[str, Any] = Body(...)):
    try:
        _ = get_book(book_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Book not found")

    try:
        return write_character_bible(book_id, body)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.get("/library/voices")
def api_get_voice_registry():
    return read_voice_registry()

@app.put("/library/voices")
def api_put_voice_registry(body: Dict[str, Any] = Body(...)):
    try:
        return write_voice_registry(body)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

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
def api_run_pipeline(book_id: str, chapter_id: str, background: bool = False):
    try:
        if not background:
            pipeline = run_chapter_pipeline(book_id, chapter_id)
            return pipeline

        job = enqueue_job(
            "pipeline",
            _job_payload(book_id, chapter_id),
            lambda: run_chapter_pipeline(book_id, chapter_id),
            book_id=book_id,
            chapter_id=chapter_id,
        )
        return _job_response(job)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    except ValueError as e:
        msg = str(e)
        if "already running" in msg.lower():
            raise HTTPException(status_code=409, detail=msg)
        raise HTTPException(status_code=400, detail=msg)

@app.post("/library/books/{book_id}/chapters/{chapter_id}/analyze")
def api_analyze_chapter(book_id: str, chapter_id: str, background: bool = False):
    try:
        if not background:
            meta = run_chapter_llm_analysis(book_id, chapter_id)
            return meta

        job = enqueue_job(
            "analyze",
            _job_payload(book_id, chapter_id),
            lambda: run_chapter_llm_analysis(book_id, chapter_id),
            book_id=book_id,
            chapter_id=chapter_id,
        )
        return _job_response(job)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    except ValueError as e:
        msg = str(e)
        if "already running" in msg.lower():
            raise HTTPException(status_code=409, detail=msg)
        raise HTTPException(status_code=400, detail=msg)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/library/books/{book_id}/chapters/{chapter_id}/analyze/control")
def api_get_analyze_control(book_id: str, chapter_id: str):
    try:
        _ = get_chapter(book_id, chapter_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return read_llm_control(book_id, chapter_id)

@app.post("/library/books/{book_id}/chapters/{chapter_id}/analyze/control")
def api_set_analyze_control(book_id: str, chapter_id: str, body: Dict[str, Any] = Body(...)):
    try:
        _ = get_chapter(book_id, chapter_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")

    action = str(body.get("action") or "").strip().lower()
    if action not in ("pause", "resume", "stop"):
        raise HTTPException(status_code=400, detail="action must be pause|resume|stop")

    if action == "pause":
        return update_llm_control(book_id, chapter_id, paused=True)
    if action == "resume":
        return update_llm_control(book_id, chapter_id, paused=False)
    return update_llm_control(book_id, chapter_id, stop=True)

@app.post("/library/books/{book_id}/chapters/{chapter_id}/reset")
def api_reset_chapter(book_id: str, chapter_id: str):
    try:
        _ = get_chapter(book_id, chapter_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return reset_chapter_data(book_id, chapter_id)

@app.post("/library/books/{book_id}/chapters/{chapter_id}/analyze/reset")
def api_reset_chapter_analysis(book_id: str, chapter_id: str):
    try:
        _ = get_chapter(book_id, chapter_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return reset_chapter_analysis(book_id, chapter_id)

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
            now = time.monotonic()
            if now - last_ping >= 5.0:
                last_ping = now
                yield ": ping\n\n"

            if trace_path.exists():
                try:
                    size = trace_path.stat().st_size
                    if size < pos:
                        pos = 0
                    with trace_path.open("r", encoding="utf-8") as f:
                        f.seek(pos)
                        chunk = f.read()
                        pos = f.tell()
                    if chunk:
                        buf += chunk
                        parts = buf.split("\n")
                        buf = parts[-1]
                        for line in parts[:-1]:
                            line = line.strip()
                            if not line:
                                continue
                            yield f"data: {line}\n\n"
                except Exception:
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
