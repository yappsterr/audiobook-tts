from __future__ import annotations

import os
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, List, Optional, Tuple

from audiobook_engine.jobs.manager import Job, create_job, read_job, update_job


_MAX_WORKERS = int(os.getenv("AUDIOBOOK_JOBS_MAX_WORKERS") or "4")
_EXECUTOR = ThreadPoolExecutor(max_workers=_MAX_WORKERS)

_ACTIVE_LOCK = threading.Lock()
_ACTIVE_KEYS: Dict[str, str] = {}
_CHAPTER_LOCKS: Dict[Tuple[str, str], threading.Lock] = {}


def _chapter_lock(book_id: str, chapter_id: str) -> threading.Lock:
    key = (book_id, chapter_id)
    with _ACTIVE_LOCK:
        lock = _CHAPTER_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _CHAPTER_LOCKS[key] = lock
    return lock


def enqueue_job(
    job_type: str,
    payload: Dict[str, Any],
    fn: Callable[[], Any],
    *,
    book_id: Optional[str] = None,
    chapter_id: Optional[str] = None,
    dedupe_key: Optional[str] = None,
) -> Job:
    job = create_job(job_type, payload)

    key = dedupe_key or (f"{job_type}:{book_id}:{chapter_id}" if book_id and chapter_id else job.id)
    with _ACTIVE_LOCK:
        if key in _ACTIVE_KEYS:
            raise ValueError(f"{job_type} already running for {book_id}/{chapter_id}")
        _ACTIVE_KEYS[key] = job.id

    def _run() -> None:
        try:
            if book_id and chapter_id:
                lock = _chapter_lock(book_id, chapter_id)
                with lock:
                    update_job(job.id, status="running")
                    fn()
            else:
                update_job(job.id, status="running")
                fn()
            update_job(job.id, status="done")
        except Exception as e:
            update_job(job.id, status="error", error=str(e))
        finally:
            with _ACTIVE_LOCK:
                if _ACTIVE_KEYS.get(key) == job.id:
                    _ACTIVE_KEYS.pop(key, None)

    _EXECUTOR.submit(_run)
    return job


def list_active_jobs() -> List[Job]:
    with _ACTIVE_LOCK:
        job_ids = list(_ACTIVE_KEYS.values())
    jobs: List[Job] = []
    for job_id in job_ids:
        try:
            jobs.append(read_job(job_id))
        except Exception:
            continue
    return jobs
