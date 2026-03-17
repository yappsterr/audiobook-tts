from __future__ import annotations

import json
import os
import time
import threading
import subprocess
from typing import Any, Callable, Dict, List, Optional, Type, TypeVar

import httpx
from pydantic import BaseModel

from .config import LLMConfig, get_llm_config

T = TypeVar("T", bound=BaseModel)
_client = None
_client_cfg: Optional[LLMConfig] = None
_OLLAMA_START_LOCK = threading.Lock()
_OLLAMA_START_AT: Optional[float] = None
_LLM_SEMAPHORE: Optional[threading.Semaphore] = None
_LLM_SEMAPHORE_VALUE: Optional[int] = None


def _ollama_healthcheck(base: str) -> bool:
    url = f"{base}/api/version"
    timeout = httpx.Timeout(connect=1.5, read=2.0, write=2.0, pool=2.0)
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.get(url)
            return resp.status_code == 200
    except Exception:
        return False


def ensure_ollama_running(timeout_s: float = 8.0) -> bool:
    global _OLLAMA_START_AT
    cfg = get_llm_config()
    if not _is_ollama(cfg):
        return True

    base = _strip_v1(cfg.base_url or "http://localhost:11434")
    host = ""
    try:
        host = httpx.URL(base).host or ""
    except Exception:
        host = ""

    if host not in ("localhost", "127.0.0.1", "::1"):
        return _ollama_healthcheck(base)

    if str(os.getenv("AUDIOBOOK_OLLAMA_AUTOSTART") or "1").strip().lower() in ("0", "false", "no"):
        return _ollama_healthcheck(base)

    if _ollama_healthcheck(base):
        return True

    with _OLLAMA_START_LOCK:
        if _ollama_healthcheck(base):
            return True
        now = time.monotonic()
        if _OLLAMA_START_AT and (now - _OLLAMA_START_AT) < 5:
            return False
        _OLLAMA_START_AT = now
        try:
            kwargs: Dict[str, Any] = {
                "stdout": subprocess.DEVNULL,
                "stderr": subprocess.DEVNULL,
                "stdin": subprocess.DEVNULL,
            }
            if os.name == "nt":
                kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
            else:
                kwargs["start_new_session"] = True
            subprocess.Popen(["ollama", "serve"], **kwargs)
        except Exception:
            return False

    t0 = time.monotonic()
    while (time.monotonic() - t0) < timeout_s:
        if _ollama_healthcheck(base):
            return True
        time.sleep(0.4)
    return False


class LLMTransportError(RuntimeError):
    """Raised when the configured LLM endpoint is not reachable (connection refused, etc)."""


def _require_openai():
    try:
        from openai import OpenAI  # type: ignore
        return OpenAI
    except Exception as e:
        raise RuntimeError(
            "Missing dependency: openai. Install it in apps/engine/.venv with: pip install openai"
        ) from e


def _is_ollama(cfg: LLMConfig) -> bool:
    p = (cfg.provider or "").strip().lower()
    if p in {"ollama", "local", "local_ollama"}:
        return True
    return bool(cfg.base_url and "11434" in cfg.base_url)


def _strip_v1(base_url: str) -> str:
    u = (base_url or "").strip().rstrip("/")
    if u.endswith("/v1"):
        u = u[: -len("/v1")]
    return u.rstrip("/")


def _env_int(name: str, default: int) -> int:
    try:
        return int((os.getenv(name) or str(default)).strip())
    except Exception:
        return default


def _env_str(name: str, default: str) -> str:
    v = os.getenv(name)
    return default if v is None else str(v)


def _env_float(name: str, default: float) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        return float(raw)
    except (TypeError, ValueError):
        return default


def _llm_max_concurrency(cfg: LLMConfig) -> int:
    try:
        val = int(cfg.max_concurrency)
    except Exception:
        val = 1 if _is_ollama(cfg) else 4
    return max(1, val)


def _get_llm_semaphore(cfg: LLMConfig) -> threading.Semaphore:
    global _LLM_SEMAPHORE, _LLM_SEMAPHORE_VALUE
    want = _llm_max_concurrency(cfg)
    if _LLM_SEMAPHORE is None or _LLM_SEMAPHORE_VALUE != want:
        _LLM_SEMAPHORE = threading.Semaphore(want)
        _LLM_SEMAPHORE_VALUE = want
    return _LLM_SEMAPHORE


def get_client() -> tuple[Any, LLMConfig]:
    """
    Returns (OpenAI client, config).
    Only used for non-Ollama providers.
    """
    global _client, _client_cfg
    cfg = get_llm_config()

    if _client is None or _client_cfg is None or cfg != _client_cfg:
        OpenAI = _require_openai()
        _client_cfg = cfg
        _client = OpenAI(base_url=cfg.base_url, api_key=cfg.api_key)

    return _client, cfg


def _ollama_bases(cfg: LLMConfig) -> List[str]:
    base = _strip_v1(cfg.base_url or "http://localhost:11434")
    bases = [base]
    if "localhost" in base:
        bases.append(base.replace("localhost", "127.0.0.1"))
    return list(dict.fromkeys([b.rstrip("/") for b in bases if b]))


def _raise_ollama_unreachable(tried_urls: List[str], e: Exception) -> None:
    msg = (
        "Cannot connect to Ollama.\n"
        f"Tried: {', '.join(tried_urls)}\n\n"
        "Fix checklist:\n"
        "- Make sure Ollama is running (try: `ollama list`)\n"
        "- Test in PowerShell: `irm http://127.0.0.1:11434/api/version`\n"
        "- If using Docker/WSL, `localhost` may be wrong; use `host.docker.internal`\n"
        "- Prefer base_url: http://127.0.0.1:11434/v1\n\n"
        f"Original error: {repr(e)}"
    )
    raise LLMTransportError(msg) from e


def _ollama_chat_json(
    messages: List[Dict[str, str]],
    *,
    schema: Optional[Dict[str, Any]],
    schema_name: str,
    temperature: Optional[float],
    max_tokens: Optional[int],
    seed: Optional[int],
    on_event: Optional[Callable[[Dict[str, Any]], None]],
) -> Dict[str, Any]:
    """
    Uses Ollama native /api/chat with:
      - stream=true for live deltas
      - format=<json schema> for structured outputs (falls back to format="json")

    Returns a dict parsed from the final assistant message.content.
    """
    cfg = get_llm_config()

    temp = cfg.temperature if temperature is None else temperature
    mx = cfg.max_tokens if max_tokens is None else max_tokens
    sd = cfg.seed if seed is None else seed

    num_ctx = int(cfg.ollama_num_ctx)
    keep_alive = str(cfg.ollama_keep_alive)
    num_predict = int(mx) if mx is not None else 2048

    if on_event:
        read_timeout_s = _env_float(
            "AUDIOBOOK_OLLAMA_READ_TIMEOUT_STREAM",
            _env_float("AUDIOBOOK_OLLAMA_READ_TIMEOUT", 60.0),
        )
    else:
        read_timeout_s = _env_float(
            "AUDIOBOOK_OLLAMA_READ_TIMEOUT_IDLE",
            _env_float("AUDIOBOOK_OLLAMA_READ_TIMEOUT", 60.0),
        )
    timeout = httpx.Timeout(connect=10.0, read=read_timeout_s, write=30.0, pool=30.0)

    def run_once(base: str, format_value: Any) -> Dict[str, Any]:
        url = f"{base}/api/chat"

        payload: Dict[str, Any] = {
            "model": cfg.model,
            "messages": messages,
            "stream": True,
            "options": {
                "temperature": temp,
                "num_predict": num_predict,
                "num_ctx": num_ctx,
            },
            "keep_alive": keep_alive,
            "format": format_value,
        }
        if sd is not None:
            payload["options"]["seed"] = sd
        device = (cfg.ollama_device or "auto").strip().lower()
        if device == "cpu":
            payload["options"]["num_gpu"] = 0
        elif device == "gpu":
            num_gpu_raw = os.getenv("AUDIOBOOK_OLLAMA_NUM_GPU")
            if num_gpu_raw is not None and num_gpu_raw.strip():
                payload["options"]["num_gpu"] = _env_int("AUDIOBOOK_OLLAMA_NUM_GPU", -1)
            else:
                payload["options"]["num_gpu"] = -1

        content_parts: List[str] = []
        stats: Dict[str, Any] = {}

        t0 = time.monotonic()
        with httpx.Client(timeout=timeout) as client:
            with client.stream("POST", url, json=payload) as resp:
                resp.raise_for_status()
                line_iter = resp.iter_lines()
                while True:
                    try:
                        line = next(line_iter)
                    except StopIteration:
                        break
                    except httpx.ReadTimeout:
                        if on_event:
                            on_event({"type": "poll"})
                        continue

                    if not line:
                        continue
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue

                    delta = (obj.get("message") or {}).get("content") or ""
                    if delta:
                        content_parts.append(delta)
                        if on_event:
                            on_event({"type": "delta", "delta": delta})

                    if obj.get("done"):
                        stats = {
                            "done": True,
                            "total_duration": obj.get("total_duration"),
                            "load_duration": obj.get("load_duration"),
                            "prompt_eval_duration": obj.get("prompt_eval_duration"),
                            "eval_duration": obj.get("eval_duration"),
                            "prompt_eval_count": obj.get("prompt_eval_count"),
                            "eval_count": obj.get("eval_count"),
                        }
                        break

        took = time.monotonic() - t0
        full = "".join(content_parts).strip()

        if on_event:
            on_event({"type": "stats", "took_s": round(took, 3), **stats})

        if not full:
            raise ValueError("Ollama returned empty content")

        try:
            return json.loads(full)
        except json.JSONDecodeError as e:
            raise ValueError(f"Ollama did not return valid JSON: {e}\n---\n{full[:2000]}") from e

    bases = _ollama_bases(cfg)
    tried: List[str] = [f"{b}/api/chat" for b in bases]

    last_exc: Optional[Exception] = None
    for base in bases:
        try:
            if schema is not None:
                try:
                    return run_once(base, schema)
                except httpx.HTTPStatusError as e:
                    if e.response is not None and e.response.status_code in (400, 404, 422):
                        return run_once(base, "json")
                    raise
            else:
                return run_once(base, "json")

        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.NetworkError, OSError) as e:
            last_exc = e
            continue

    if last_exc is not None:
        _raise_ollama_unreachable(tried, last_exc)
    raise LLMTransportError("Unknown Ollama transport failure")


def _openai_chat_json(
    messages: List[Dict[str, str]],
    *,
    schema: Optional[Dict[str, Any]],
    schema_name: str,
    temperature: Optional[float],
    max_tokens: Optional[int],
    seed: Optional[int],
    on_event: Optional[Callable[[Dict[str, Any]], None]],
) -> Dict[str, Any]:
    """
    OpenAI-compatible Chat Completions, with optional streaming.
    (Used for OpenAI provider.)
    """
    client, cfg = get_client()

    temp = cfg.temperature if temperature is None else temperature
    mx = cfg.max_tokens if max_tokens is None else max_tokens
    sd = cfg.seed if seed is None else seed

    req: Dict[str, Any] = {
        "model": cfg.model,
        "messages": messages,
        "temperature": temp,
        "max_tokens": mx,
    }
    if sd is not None:
        req["seed"] = sd

    tried_schema = False
    if schema is not None:
        tried_schema = True
        req["response_format"] = {
            "type": "json_schema",
            "json_schema": {
                "name": schema_name,
                "schema": schema,
                "strict": True,
            },
        }
    else:
        req["response_format"] = {"type": "json_object"}

    if on_event is not None:
        req["stream"] = True
        content_parts: List[str] = []
        t0 = time.monotonic()

        try:
            stream = client.chat.completions.create(**req)
        except Exception:
            if tried_schema:
                req["response_format"] = {"type": "json_object"}
                stream = client.chat.completions.create(**req)
            else:
                raise

        for chunk in stream:
            try:
                delta = (chunk.choices[0].delta.content or "")
            except Exception:
                delta = ""
            if delta:
                content_parts.append(delta)
                on_event({"type": "delta", "delta": delta})

        took = time.monotonic() - t0
        on_event({"type": "stats", "took_s": round(took, 3)})
        full = "".join(content_parts).strip()

        if not full:
            raise ValueError("LLM returned empty content")

        try:
            return json.loads(full)
        except json.JSONDecodeError as e:
            raise ValueError(f"LLM did not return valid JSON: {e}\n---\n{full[:2000]}") from e

    try:
        resp = client.chat.completions.create(**req)
    except Exception:
        if tried_schema:
            req["response_format"] = {"type": "json_object"}
            resp = client.chat.completions.create(**req)
        else:
            raise

    content = (resp.choices[0].message.content or "").strip()
    if not content:
        raise ValueError("LLM returned empty content")

    try:
        return json.loads(content)
    except json.JSONDecodeError as e:
        raise ValueError(f"LLM did not return valid JSON: {e}\n---\n{content[:2000]}") from e


def chat_json(
    messages: List[Dict[str, str]],
    *,
    schema: Optional[Dict[str, Any]] = None,
    schema_name: str = "response",
    temperature: Optional[float] = None,
    max_tokens: Optional[int] = None,
    seed: Optional[int] = None,
    on_event: Optional[Callable[[Dict[str, Any]], None]] = None,
) -> Dict[str, Any]:
    cfg = get_llm_config()
    sem = _get_llm_semaphore(cfg)
    sem.acquire()
    try:
        if _is_ollama(cfg):
            return _ollama_chat_json(
                messages,
                schema=schema,
                schema_name=schema_name,
                temperature=temperature,
                max_tokens=max_tokens,
                seed=seed,
                on_event=on_event,
            )
        return _openai_chat_json(
            messages,
            schema=schema,
            schema_name=schema_name,
            temperature=temperature,
            max_tokens=max_tokens,
            seed=seed,
            on_event=on_event,
        )
    finally:
        sem.release()


def chat_parse(
    model_cls: Type[T],
    messages: List[Dict[str, str]],
    *,
    schema_name: str = "response",
    temperature: Optional[float] = None,
    max_tokens: Optional[int] = None,
    seed: Optional[int] = None,
    on_event: Optional[Callable[[Dict[str, Any]], None]] = None,
) -> T:
    schema = model_cls.model_json_schema()
    data = chat_json(
        messages,
        schema=schema,
        schema_name=schema_name,
        temperature=temperature,
        max_tokens=max_tokens,
        seed=seed,
        on_event=on_event,
    )
    return model_cls.model_validate(data)
