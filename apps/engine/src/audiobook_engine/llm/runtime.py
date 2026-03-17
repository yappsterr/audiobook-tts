from __future__ import annotations

import json
import os
import re
import subprocess
from dataclasses import dataclass
from typing import Any, Dict, Optional

from audiobook_engine.storage.paths import DATA_DIR, ensure_dirs
from audiobook_engine.utils.time import now_iso


RUNTIME_PATH = DATA_DIR / "llm_runtime.json"
_VALID_DEVICES = ("auto", "cpu", "gpu")
_NUM_CTX_MIN = 512
_NUM_CTX_MAX = 32768
_CONCURRENCY_MIN = 1
_CONCURRENCY_MAX = 16


@dataclass(frozen=True)
class LLMRuntime:
    device_preference: str = "auto"
    model_override: Optional[str] = None
    ollama_num_ctx: Optional[int] = None
    max_concurrency: Optional[int] = None
    updated_at: str = ""


def normalize_device_preference(value: Optional[str]) -> str:
    val = (value or "").strip().lower()
    if val in _VALID_DEVICES:
        return val
    return "auto"

def normalize_model_override(value: Optional[str]) -> Optional[str]:
    val = (value or "").strip()
    return val or None


def normalize_num_ctx(value: Optional[int]) -> Optional[int]:
    if value is None:
        return None
    try:
        val = int(value)
    except (TypeError, ValueError):
        return None
    if val <= 0:
        return None
    return max(_NUM_CTX_MIN, min(_NUM_CTX_MAX, val))


def normalize_max_concurrency(value: Optional[int]) -> Optional[int]:
    if value is None:
        return None
    try:
        val = int(value)
    except (TypeError, ValueError):
        return None
    if val <= 0:
        return None
    return max(_CONCURRENCY_MIN, min(_CONCURRENCY_MAX, val))


def read_llm_runtime() -> LLMRuntime:
    ensure_dirs()
    if RUNTIME_PATH.exists():
        try:
            data = json.loads(RUNTIME_PATH.read_text(encoding="utf-8"))
            device = normalize_device_preference(data.get("device_preference"))
            model_override = normalize_model_override(data.get("model_override"))
            ollama_num_ctx = normalize_num_ctx(data.get("ollama_num_ctx"))
            max_concurrency = normalize_max_concurrency(data.get("max_concurrency"))
            updated_at = str(data.get("updated_at") or "")
            if not updated_at:
                updated_at = now_iso()
            return LLMRuntime(
                device_preference=device,
                model_override=model_override,
                ollama_num_ctx=ollama_num_ctx,
                max_concurrency=max_concurrency,
                updated_at=updated_at,
            )
        except Exception:
            pass
    return LLMRuntime(device_preference="auto", updated_at=now_iso())


def write_llm_runtime(device_preference: str) -> LLMRuntime:
    device = normalize_device_preference(device_preference)
    current = read_llm_runtime()
    runtime = LLMRuntime(
        device_preference=device,
        model_override=current.model_override,
        ollama_num_ctx=current.ollama_num_ctx,
        max_concurrency=current.max_concurrency,
        updated_at=now_iso(),
    )
    _write_runtime(runtime)
    return runtime


def write_llm_model_override(model_override: Optional[str]) -> LLMRuntime:
    current = read_llm_runtime()
    runtime = LLMRuntime(
        device_preference=current.device_preference,
        model_override=normalize_model_override(model_override),
        ollama_num_ctx=current.ollama_num_ctx,
        max_concurrency=current.max_concurrency,
        updated_at=now_iso(),
    )
    _write_runtime(runtime)
    return runtime


def write_llm_tuning(ollama_num_ctx: Optional[int], max_concurrency: Optional[int]) -> LLMRuntime:
    current = read_llm_runtime()
    runtime = LLMRuntime(
        device_preference=current.device_preference,
        model_override=current.model_override,
        ollama_num_ctx=normalize_num_ctx(ollama_num_ctx),
        max_concurrency=normalize_max_concurrency(max_concurrency),
        updated_at=now_iso(),
    )
    _write_runtime(runtime)
    return runtime


def _write_runtime(runtime: LLMRuntime) -> None:
    ensure_dirs()
    tmp = RUNTIME_PATH.with_suffix(".tmp")
    payload: Dict[str, Any] = {
        "device_preference": runtime.device_preference,
        "updated_at": runtime.updated_at,
    }
    if runtime.model_override:
        payload["model_override"] = runtime.model_override
    if runtime.ollama_num_ctx is not None:
        payload["ollama_num_ctx"] = runtime.ollama_num_ctx
    if runtime.max_concurrency is not None:
        payload["max_concurrency"] = runtime.max_concurrency
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    tmp.replace(RUNTIME_PATH)


def ollama_ps() -> Dict[str, Any]:
    out: Dict[str, Any] = {"models": [], "checked_at": now_iso()}
    try:
        proc = subprocess.run(
            ["ollama", "ps"],
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError:
        out["error"] = "ollama CLI not found"
        return out
    except Exception as e:
        out["error"] = str(e)
        return out

    if proc.returncode != 0:
        msg = proc.stderr.strip() or proc.stdout.strip() or f"ollama ps failed (code {proc.returncode})"
        out["error"] = msg
        return out

    text = (proc.stdout or "").strip()
    if not text:
        return out

    lines = [line for line in text.splitlines() if line.strip()]
    if len(lines) <= 1:
        return out

    header = re.split(r"\s{2,}", lines[0].strip())
    for line in lines[1:]:
        cols = re.split(r"\s{2,}", line.strip())
        if not cols:
            continue
        while len(cols) < len(header):
            cols.append("")
        row = {header[i].strip().lower(): cols[i].strip() for i in range(len(header))}
        out["models"].append(
            {
                "name": row.get("name") or "",
                "id": row.get("id") or "",
                "size": row.get("size") or "",
                "processor": row.get("processor") or "",
                "context": row.get("context") or "",
                "until": row.get("until") or "",
            },
        )
    return out


def ollama_list_models() -> Dict[str, Any]:
    out: Dict[str, Any] = {"models": [], "checked_at": now_iso()}
    try:
        proc = subprocess.run(
            ["ollama", "list"],
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError:
        out["error"] = "ollama CLI not found"
        return out
    except Exception as e:
        out["error"] = str(e)
        return out

    if proc.returncode != 0:
        msg = proc.stderr.strip() or proc.stdout.strip() or f"ollama list failed (code {proc.returncode})"
        out["error"] = msg
        return out

    text = (proc.stdout or "").strip()
    if not text:
        return out

    lines = [line for line in text.splitlines() if line.strip()]
    if len(lines) <= 1:
        return out

    header = re.split(r"\s{2,}", lines[0].strip())
    for line in lines[1:]:
        cols = re.split(r"\s{2,}", line.strip())
        if not cols:
            continue
        while len(cols) < len(header):
            cols.append("")
        row = {header[i].strip().lower(): cols[i].strip() for i in range(len(header))}
        out["models"].append(
            {
                "name": row.get("name") or "",
                "id": row.get("id") or row.get("digest") or "",
                "size": row.get("size") or "",
                "modified": row.get("modified") or row.get("updated") or "",
            },
        )
    return out


def ollama_pull_model(model: str) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ok": False, "model": model}
    if not model:
        out["error"] = "model is required"
        return out
    try:
        proc = subprocess.run(
            ["ollama", "pull", model],
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError:
        out["error"] = "ollama CLI not found"
        return out
    except Exception as e:
        out["error"] = str(e)
        return out

    output = (proc.stdout or "").strip()
    err = (proc.stderr or "").strip()
    if proc.returncode != 0:
        out["error"] = err or output or f"ollama pull failed (code {proc.returncode})"
        return out

    note = ""
    if output:
        lines = [line for line in output.splitlines() if line.strip()]
        note = lines[-1] if lines else ""
    out["ok"] = True
    if note:
        out["note"] = note
    return out


def ollama_stop_model(model: str) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ok": False, "model": model}
    if not model:
        out["error"] = "model is required"
        return out
    try:
        proc = subprocess.run(
            ["ollama", "stop", model],
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError:
        out["error"] = "ollama CLI not found"
        return out
    except Exception as e:
        out["error"] = str(e)
        return out

    msg = (proc.stderr or proc.stdout or "").strip()
    if proc.returncode != 0:
        lower = msg.lower()
        if "not running" in lower or "not loaded" in lower:
            out["ok"] = True
            out["note"] = msg or "model not running"
            return out
        out["error"] = msg or f"ollama stop failed (code {proc.returncode})"
        return out

    out["ok"] = True
    if msg:
        out["note"] = msg
    return out


def _read_cpu_percent() -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    try:
        import psutil  # type: ignore

        out["percent"] = round(float(psutil.cpu_percent(interval=0.1)), 1)
        return out
    except Exception:
        pass

    if os.name == "nt":
        try:
            proc = subprocess.run(
                ["wmic", "cpu", "get", "loadpercentage", "/value"],
                capture_output=True,
                text=True,
                check=False,
            )
            text = (proc.stdout or proc.stderr or "").strip()
            match = re.search(r"loadpercentage\s*=\s*(\d+)", text, re.IGNORECASE)
            if match:
                out["percent"] = int(match.group(1))
                return out
        except Exception as e:
            out["error"] = str(e)
            return out

    out["error"] = "cpu utilization unavailable (psutil not installed)"
    return out


def _read_nvidia_smi() -> Dict[str, Any]:
    out: Dict[str, Any] = {"gpus": []}
    try:
        proc = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=index,name,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError:
        out["error"] = "nvidia-smi not found"
        return out
    except Exception as e:
        out["error"] = str(e)
        return out

    if proc.returncode != 0:
        msg = proc.stderr.strip() or proc.stdout.strip() or f"nvidia-smi failed (code {proc.returncode})"
        out["error"] = msg
        return out

    text = (proc.stdout or "").strip()
    if not text:
        return out

    for line in text.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 7:
            continue
        try:
            idx = int(parts[0])
        except Exception:
            continue
        name = parts[1]
        util = _safe_int(parts[2])
        mem_util = _safe_int(parts[3])
        mem_used = _safe_int(parts[4])
        mem_total = _safe_int(parts[5])
        temp = _safe_int(parts[6])
        mem_pct = None
        if isinstance(mem_used, int) and isinstance(mem_total, int) and mem_total:
            mem_pct = round((mem_used / mem_total) * 100, 1)
        out["gpus"].append(
            {
                "index": idx,
                "name": name,
                "utilization": util,
                "memory_utilization": mem_util,
                "memory_used": mem_used,
                "memory_total": mem_total,
                "temperature": temp,
                "memory_percent": mem_pct,
            },
        )
    return out


def _safe_int(value: Optional[str]) -> Optional[int]:
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    try:
        return int(float(raw))
    except Exception:
        return None


def llm_utilization() -> Dict[str, Any]:
    gpu = _read_nvidia_smi()
    return {
        "checked_at": now_iso(),
        "cpu": _read_cpu_percent(),
        "gpus": gpu.get("gpus", []),
        "gpu_error": gpu.get("error"),
    }
