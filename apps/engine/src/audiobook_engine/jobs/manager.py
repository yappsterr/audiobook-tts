from __future__ import annotations

from dataclasses import dataclass, asdict
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional
import json
import uuid

from audiobook_engine.storage.paths import DATA_DIR, ensure_dirs
from audiobook_engine.utils.time import now_iso


JOBS_DIR = DATA_DIR / "jobs"


@dataclass
class Job:
    id: str
    type: str
    status: str  # queued | running | done | error
    created_at: str
    updated_at: str
    payload: Dict[str, Any]
    error: Optional[str] = None
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    duration_ms: Optional[int] = None


def _job_path(job_id: str) -> Path:
    return JOBS_DIR / f"{job_id}.json"


def create_job(job_type: str, payload: Dict[str, Any]) -> Job:
    ensure_dirs()
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    job = Job(
        id=str(uuid.uuid4()),
        type=job_type,
        status="queued",
        created_at=now_iso(),
        updated_at=now_iso(),
        payload=payload,
    )
    _job_path(job.id).write_text(json.dumps(asdict(job), indent=2), encoding="utf-8")
    return job


def update_job(job_id: str, **patch: Any) -> Job:
    job = read_job(job_id)
    d = asdict(job)
    d.update(patch)
    d["updated_at"] = now_iso()
    status = str(d.get("status") or "").strip().lower()
    if status == "running":
        if not d.get("started_at"):
            d["started_at"] = d["updated_at"]
        d["finished_at"] = None
        d["duration_ms"] = None
    elif status in ("done", "error"):
        if not d.get("started_at"):
            d["started_at"] = d.get("created_at") or d["updated_at"]
        d["finished_at"] = d["updated_at"]
        try:
            started = now_iso() if not d.get("started_at") else d["started_at"]
            start_ms = _parse_time_ms(started)
            end_ms = _parse_time_ms(d["finished_at"])
            if start_ms is not None and end_ms is not None and end_ms >= start_ms:
                d["duration_ms"] = int(end_ms - start_ms)
        except Exception:
            pass
    new = Job(**d)
    _job_path(job_id).write_text(json.dumps(asdict(new), indent=2), encoding="utf-8")
    return new


def _parse_time_ms(iso: Optional[str]) -> Optional[int]:
    if not iso:
        return None
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def read_job(job_id: str) -> Job:
    p = _job_path(job_id)
    data = json.loads(p.read_text(encoding="utf-8"))
    return Job(**data)


def list_jobs(limit: int = 50) -> List[Job]:
    ensure_dirs()
    if not JOBS_DIR.exists():
        return []
    jobs = []
    for p in sorted(JOBS_DIR.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            jobs.append(Job(**json.loads(p.read_text(encoding="utf-8"))))
        except Exception:
            continue
        if len(jobs) >= limit:
            break
    return jobs
