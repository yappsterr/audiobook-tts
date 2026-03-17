from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import tempfile
import uuid
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen

from audiobook_engine.llm.analyze import analyze_chapter_segments, update_rolling_summary
from audiobook_engine.llm.splitter import apply_segment_splits, split_chapter_segments
from audiobook_engine.llm.client import ensure_ollama_running
from audiobook_engine.models.library import Book as BookModel
from audiobook_engine.models.library import Chapter as ChapterModel
from audiobook_engine.storage.paths import LIBRARY_DIR, ensure_dirs

def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()

def _guess_repo_root_from_here() -> Path:
    """
    Best-effort: find the repo root when running in editable/dev mode.
    We walk upward until we see an `apps/engine` directory.
    """
    here = Path(__file__).resolve()
    for p in [here] + list(here.parents):
        try:
            if (p / "apps" / "engine").is_dir():
                return p
        except Exception:
            continue
    try:
        return here.parents[5]
    except Exception:
        return here.parent

def get_library_root() -> Path:
    """
    The on-disk library root.

    Override via env var if desired:
      - AUDIOBOOK_TTS_LIBRARY_DIR
      - AUDIOBOOK_ENGINE_LIBRARY_DIR
      - AUDIOBOOK_LIBRARY_DIR
    """
    for k in ("AUDIOBOOK_TTS_LIBRARY_DIR", "AUDIOBOOK_ENGINE_LIBRARY_DIR", "AUDIOBOOK_LIBRARY_DIR"):
        v = os.environ.get(k)
        if v:
            return Path(v).expanduser().resolve()

    try:
        ensure_dirs()
        return LIBRARY_DIR.resolve()
    except Exception:
        repo = _guess_repo_root_from_here()
        return (repo / "library").resolve()

def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)

def _atomic_write_json(path: Path, obj: Any) -> None:
    _atomic_write_text(path, json.dumps(obj, ensure_ascii=False, indent=2))

def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))

def _slugify(s: str) -> str:
    s = (s or "").strip().lower()
    s = re.sub(r"[^a-z0-9]+", "-", s)
    s = re.sub(r"-{2,}", "-", s)
    s = s.strip("-")
    return s or "untitled"

def _llm_control_path(cdir: Path) -> Path:
    return cdir / "llm_control.json"

def _default_llm_control() -> Dict[str, Any]:
    return {"paused": False, "stop": False, "updated_at": _now_iso()}

def read_llm_control(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    cdir = store.chapter_dir(book_id, chapter_id)
    path = _llm_control_path(cdir)
    if not path.exists():
        return _default_llm_control()
    try:
        data = _read_json(path)
        if not isinstance(data, dict):
            return _default_llm_control()
        return {**_default_llm_control(), **data}
    except Exception:
        return _default_llm_control()

def update_llm_control(
    book_id: str,
    chapter_id: str,
    *,
    paused: Optional[bool] = None,
    stop: Optional[bool] = None,
    **kwargs: Any,
) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    cdir = store.chapter_dir(book_id, chapter_id)
    path = _llm_control_path(cdir)
    data = read_llm_control(book_id, chapter_id, **kwargs)
    if paused is not None:
        data["paused"] = bool(paused)
    if stop is not None:
        data["stop"] = bool(stop)
    data["updated_at"] = _now_iso()
    _atomic_write_json(path, data)
    return data

def reset_chapter_data(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    cdir = store.chapter_dir(book_id, chapter_id)
    removed: List[str] = []

    for child in cdir.iterdir():
        if child.name == "chapter.json":
            continue
        try:
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink()
            removed.append(child.name)
        except Exception:
            continue

    rec = store._read_chapter_record(book_id, chapter_id)
    rec.has_raw = False
    rec.pipeline = {}
    rec.updated_at = _now_iso()
    store._write_chapter_record(rec)

    return {"removed": removed, "removed_count": len(removed)}

def reset_chapter_analysis(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    cdir = store.chapter_dir(book_id, chapter_id)
    removed: List[str] = []

    analysis_files = [
        "performance_plan.json",
        "segment_splits.json",
        "llm_trace.jsonl",
        "llm_output_chunks.jsonl",
        "llm_split_trace.jsonl",
        "llm_control.json",
    ]

    for name in analysis_files:
        p = cdir / name
        if not p.exists():
            continue
        try:
            p.unlink()
            removed.append(name)
        except Exception:
            continue

    rec = store._read_chapter_record(book_id, chapter_id)
    if isinstance(rec.pipeline, dict) and rec.pipeline:
        rec.pipeline.pop("analysis_last_run_at", None)
    rec.updated_at = _now_iso()
    store._write_chapter_record(rec)

    return {"removed": removed, "removed_count": len(removed)}

def read_character_bible(book_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    bdir = store.book_dir(book_id)
    path = bdir / "character_bible.json"
    data: Any = None

    if path.exists():
        try:
            data = _read_json(path)
        except Exception:
            data = None

    if not isinstance(data, dict):
        try:
            rec = store._read_book_record(book_id)
            if isinstance(rec.metadata, dict):
                data = rec.metadata.get("character_bible")
        except Exception:
            data = None

    if not isinstance(data, dict):
        data = {}

    raw_entities = data.get("entities") or data.get("identities") or []
    raw_personas = data.get("personas") or []
    raw_chars = data.get("characters") or data.get("cast") or []
    raw_voices = data.get("voice_profiles") or data.get("voices") or []
    narrator_voice_id = data.get("narrator_voice_id") or data.get("narrator_voice") or None

    if not raw_personas and raw_chars:
        raw_personas = raw_chars

    entities = _normalize_entity_list(raw_entities)
    personas = _normalize_persona_list(raw_personas)

    legacy_voices = _normalize_voice_list(raw_voices)
    if legacy_voices:
        try:
            reg = read_voice_registry()
            if not (reg.get("voices") or []):
                write_voice_registry({"voices": legacy_voices})
        except Exception:
            pass

    ent_by_id: Dict[str, Dict[str, Any]] = {e.get("id"): e for e in entities if isinstance(e, dict)}
    for persona in personas:
        ent_id = persona.get("entity_id")
        if not ent_id:
            continue
        if ent_id not in ent_by_id:
            ent_name = _coerce_str(
                persona.get("entity_name") or persona.get("name") or persona.get("display_name") or ent_id
            )
            ent = {"id": ent_id, "name": ent_name or ent_id, "aliases": []}
            entities.append(ent)
            ent_by_id[ent_id] = ent
        if "entity_name" in persona:
            persona.pop("entity_name", None)

    version = data.get("version") or ("character_bible.v2" if (entities or personas) else "character_bible.v1")

    return {
        "version": version,
        "narrator_voice_id": narrator_voice_id,
        "entities": entities,
        "personas": personas,
        "voice_profiles": [],
        "characters": personas,
    }

def _coerce_str_list(value: Any) -> List[str]:
    if isinstance(value, list):
        out: List[str] = []
        for item in value:
            if isinstance(item, str):
                s = item.strip()
                if s:
                    out.append(s)
            else:
                try:
                    s = str(item).strip()
                except Exception:
                    s = ""
                if s:
                    out.append(s)
        return out
    if isinstance(value, str):
        return [s.strip() for s in value.split(",") if s.strip()]
    return []

def _coerce_str(value: Any) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, str):
        s = value.strip()
        return s or None
    try:
        s = str(value).strip()
    except Exception:
        return None
    return s or None

def _coerce_int(value: Any) -> Optional[int]:
    if value is None:
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        try:
            return int(s)
        except Exception:
            return None
    try:
        return int(value)
    except Exception:
        return None

def _normalize_entity_list(raw: Any) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if isinstance(item, dict):
            ent = dict(item)
        elif isinstance(item, str):
            ent = {"name": item.strip()}
        else:
            continue

        ent_id = _coerce_str(ent.get("id"))
        name = _coerce_str(ent.get("name") or ent.get("display_name") or ent_id)
        if not ent_id:
            ent_id = _slugify(name or "entity")
        ent["id"] = ent_id
        if name:
            ent["name"] = name
        if "aliases" in ent:
            ent["aliases"] = _coerce_str_list(ent.get("aliases"))
        rank = _coerce_int(ent.get("rank") or ent.get("importance"))
        if rank is not None:
            ent["rank"] = rank
        primary_persona_id = _coerce_str(ent.get("primary_persona_id") or ent.get("primary_persona") or ent.get("primary"))
        if primary_persona_id:
            ent["primary_persona_id"] = primary_persona_id
        out.append(ent)
    return out

def _normalize_persona_list(raw: Any) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if isinstance(item, dict):
            persona = dict(item)
        elif isinstance(item, str):
            persona = {"name": item.strip()}
        else:
            continue

        persona_id = _coerce_str(persona.get("id"))
        name = _coerce_str(persona.get("name") or persona.get("display_name") or persona_id)
        if not persona_id:
            persona_id = _slugify(name or "persona")
        persona["id"] = persona_id
        if name:
            persona["name"] = name

        if "aliases" in persona:
            persona["aliases"] = _coerce_str_list(persona.get("aliases"))

        voice_id = _coerce_str(persona.get("voice_id") or persona.get("voice") or persona.get("voice_hint"))
        if voice_id:
            persona["voice_id"] = voice_id
        rank = _coerce_int(persona.get("rank") or persona.get("importance"))
        if rank is not None:
            persona["rank"] = rank

        entity_id = _coerce_str(
            persona.get("entity_id")
            or persona.get("entity")
            or persona.get("identity_id")
            or persona.get("identity")
        )
        entity_name = _coerce_str(persona.get("entity_name"))
        if not entity_id and entity_name:
            entity_id = _slugify(entity_name)
        if not entity_id:
            entity_id = persona_id
        persona["entity_id"] = entity_id
        if entity_name:
            persona["entity_name"] = entity_name

        out.append(persona)
    return out

def _normalize_voice_list(raw: Any) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if isinstance(item, dict):
            voice = dict(item)
        elif isinstance(item, str):
            voice = {"id": item.strip()}
        else:
            continue

        voice_id = _coerce_str(voice.get("id") or voice.get("voice_id") or voice.get("voice"))
        if voice_id is not None:
            voice["id"] = voice_id
        out.append(voice)
    return out

def write_character_bible(book_id: str, data: Dict[str, Any], *args: Any, **kwargs: Any) -> Dict[str, Any]:
    if not isinstance(data, dict):
        raise ValueError("Character bible must be a JSON object")

    store = _get_store_from_kwargs(kwargs)
    bdir = store.book_dir(book_id)
    path = bdir / "character_bible.json"

    raw_entities = data.get("entities") or data.get("identities") or []
    raw_personas = data.get("personas") or []
    raw_chars = data.get("characters") or data.get("cast") or []
    raw_voices = data.get("voice_profiles") or data.get("voices") or []
    if not raw_personas and raw_chars:
        raw_personas = raw_chars

    entities = _normalize_entity_list(raw_entities)
    personas = _normalize_persona_list(raw_personas)

    ent_by_id: Dict[str, Dict[str, Any]] = {e.get("id"): e for e in entities if isinstance(e, dict)}
    for persona in personas:
        ent_id = persona.get("entity_id")
        if not ent_id:
            continue
        if ent_id not in ent_by_id:
            ent_name = _coerce_str(
                persona.get("entity_name") or persona.get("name") or persona.get("display_name") or ent_id
            )
            ent = {"id": ent_id, "name": ent_name or ent_id, "aliases": []}
            entities.append(ent)
            ent_by_id[ent_id] = ent
        if "entity_name" in persona:
            persona.pop("entity_name", None)

    voice_profiles = _normalize_voice_list(raw_voices)
    if voice_profiles:
        try:
            reg = read_voice_registry()
            merged = reg.get("voices") or []
            seen = {str(v.get("id") or "").strip() for v in merged if isinstance(v, dict)}
            for v in voice_profiles:
                vid = str(v.get("id") or "").strip()
                if not vid or vid in seen:
                    continue
                merged.append(v)
                seen.add(vid)
            write_voice_registry({"voices": merged, "version": reg.get("version")})
        except Exception:
            pass

    narrator_voice_id = data.get("narrator_voice_id") or data.get("narrator_voice") or None
    if isinstance(narrator_voice_id, str):
        narrator_voice_id = narrator_voice_id.strip() or None

    normalized = {
        "version": data.get("version") or "character_bible.v2",
        "narrator_voice_id": narrator_voice_id,
        "entities": entities,
        "personas": personas,
    }

    _atomic_write_json(path, normalized)
    return normalized

def _voice_registry_path() -> Path:
    return get_library_root() / "voice_registry.json"

def read_voice_registry(*args: Any, **kwargs: Any) -> Dict[str, Any]:
    path = _voice_registry_path()
    data: Any = None

    if path.exists():
        try:
            data = _read_json(path)
        except Exception:
            data = None

    if not isinstance(data, dict):
        data = {}

    raw_voices = data.get("voices") or data.get("voice_profiles") or []
    voices = _normalize_voice_list(raw_voices)
    version = data.get("version") or "voice_registry.v1"

    return {"version": version, "voices": voices}

def write_voice_registry(data: Dict[str, Any], *args: Any, **kwargs: Any) -> Dict[str, Any]:
    if not isinstance(data, dict):
        raise ValueError("Voice registry must be a JSON object")

    path = _voice_registry_path()
    raw_voices = data.get("voices") or data.get("voice_profiles") or []
    voices = _normalize_voice_list(raw_voices)
    normalized = {
        "version": data.get("version") or "voice_registry.v1",
        "voices": voices,
    }

    _atomic_write_json(path, normalized)
    return normalized

_ASSET_USER_AGENT = "audiobook-tts/0.1 (+local)"

def _asset_filename_from_url(url: str) -> str:
    parsed = urlparse(url)
    name = os.path.basename(parsed.path or "") or "asset"
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", name)
    base, ext = os.path.splitext(name)
    if not ext:
        ext = ".bin"
    base = base[:60] or "asset"
    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:10]
    return f"{base}_{digest}{ext}"

def _download_intermission_assets(parsed: "ParsedChapter", assets_dir: Path) -> None:
    assets_dir.mkdir(parents=True, exist_ok=True)
    for seg in parsed.segments:
        if not isinstance(seg, IntermissionSegment):
            continue
        src = (seg.src or "").strip()
        if not src or src.startswith("data:"):
            continue
        filename = _asset_filename_from_url(src)
        rel_path = f"assets/{filename}"
        dest = assets_dir / filename
        if dest.exists():
            seg.meta["asset_path"] = rel_path
            continue
        try:
            req = Request(src, headers={"User-Agent": _ASSET_USER_AGENT})
            with urlopen(req, timeout=20) as resp:
                dest.write_bytes(resp.read())
            seg.meta["asset_path"] = rel_path
        except Exception:
            if dest.exists():
                try:
                    dest.unlink()
                except Exception:
                    pass
            continue

@dataclass
class BookRecord:
    id: str
    title: str
    created_at: str = field(default_factory=_now_iso)
    updated_at: str = field(default_factory=_now_iso)
    metadata: Dict[str, Any] = field(default_factory=dict)
    source: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "metadata": self.metadata,
            "source": self.source,
        }

    @staticmethod
    def from_dict(d: Dict[str, Any]) -> "BookRecord":
        return BookRecord(
            id=str(d.get("id", "")),
            title=str(d.get("title", "")),
            created_at=str(d.get("created_at") or d.get("created_at_iso") or _now_iso()),
            updated_at=str(d.get("updated_at") or d.get("updated_at_iso") or _now_iso()),
            metadata=dict(d.get("metadata") or d.get("meta") or {}),
            source=dict(d.get("source") or {}),
        )

@dataclass
class ChapterRecord:
    id: str
    book_id: str
    title: str
    created_at: str = field(default_factory=_now_iso)
    updated_at: str = field(default_factory=_now_iso)
    volume_number: Optional[int] = None
    order: Optional[int] = None
    chapter_number: Optional[int] = None
    part: Optional[int] = None
    unlock_on: Optional[str] = None
    has_raw: bool = False
    pipeline: Dict[str, Any] = field(default_factory=dict)
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "id": self.id,
            "book_id": self.book_id,
            "title": self.title,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "volume_number": self.volume_number,
            "order": self.order,
            "chapter_number": self.chapter_number,
            "part": self.part,
            "unlock_on": self.unlock_on,
            "has_raw": self.has_raw,
            "pipeline": self.pipeline,
            "metadata": self.metadata,
        }
        return out

    @staticmethod
    def from_dict(d: Dict[str, Any]) -> "ChapterRecord":
        return ChapterRecord(
            id=str(d.get("id", "")),
            book_id=str(d.get("book_id", "")),
            title=str(d.get("title", "")),
            created_at=str(d.get("created_at") or d.get("created_at_iso") or _now_iso()),
            updated_at=str(d.get("updated_at") or d.get("updated_at_iso") or _now_iso()),
            volume_number=(int(d["volume_number"]) if d.get("volume_number") is not None else None),
            order=(int(d["order"]) if d.get("order") is not None else None),
            chapter_number=(int(d["chapter_number"]) if d.get("chapter_number") is not None else None),
            part=(int(d["part"]) if d.get("part") is not None else None),
            unlock_on=(str(d["unlock_on"]) if d.get("unlock_on") is not None else None),
            has_raw=bool(d.get("has_raw", False)),
            pipeline=dict(d.get("pipeline") or {}),
            metadata=dict(d.get("metadata") or d.get("meta") or {}),
        )

def _book_model_from_record(rec: BookRecord) -> BookModel:
    return BookModel(
        id=rec.id,
        title=rec.title,
        created_at=rec.created_at,
        updated_at=rec.updated_at,
        metadata=rec.metadata,
        source=rec.source,
    )

def _chapter_model_from_record(rec: ChapterRecord, *, has_raw: Optional[bool] = None) -> ChapterModel:
    hr = rec.has_raw if has_raw is None else has_raw
    return ChapterModel(
        id=rec.id,
        book_id=rec.book_id,
        title=rec.title,
        volume_number=rec.volume_number,
        order=rec.order,
        chapter_number=rec.chapter_number,
        part=rec.part,
        unlock_on=rec.unlock_on,
        created_at=rec.created_at,
        updated_at=rec.updated_at,
        has_raw=bool(hr),
        pipeline=rec.pipeline or {},
    )

class LibraryStore:
    """
    Filesystem layout (new/default):
      <library_root>/
        books/
          <book_id>/
            book.json
            chapters/
              <chapter_id>/
                chapter.json
                raw.txt
                ... other artifacts ...

    Compatibility:
      - Also supports legacy layouts where books are at <library_root>/<book_id>
        and/or chapters are at <book_dir>/<chapter_id>.
      - We detect existing dirs by presence of book.json / chapter.json.
    """

    def __init__(self, root_dir: Union[str, Path, None] = None) -> None:
        try:
            ensure_dirs()
        except Exception:
            pass
        self.root_dir = Path(root_dir) if root_dir is not None else get_library_root()
        self.root_dir.mkdir(parents=True, exist_ok=True)
        (self.root_dir / "books").mkdir(parents=True, exist_ok=True)

    def _iter_book_dirs(self) -> List[Path]:
        out: List[Path] = []
        base = self.root_dir / "books"
        if base.is_dir():
            for d in base.iterdir():
                if d.is_dir() and (d / "book.json").is_file():
                    out.append(d)
        for d in self.root_dir.iterdir():
            if not d.is_dir():
                continue
            if d.name == "books":
                continue
            if (d / "book.json").is_file():
                out.append(d)
        seen = set()
        uniq: List[Path] = []
        for p in out:
            rp = str(p.resolve())
            if rp in seen:
                continue
            seen.add(rp)
            uniq.append(p)
        return uniq

    def _book_dir_candidates(self, book_id: str) -> List[Path]:
        return [
            self.root_dir / "books" / book_id,
            self.root_dir / book_id,
        ]

    def book_dir(self, book_id: str, *, create: bool = False) -> Path:
        for cand in self._book_dir_candidates(book_id):
            if cand.is_dir() and (cand / "book.json").is_file():
                return cand
        target = self.root_dir / "books" / book_id
        if create:
            target.mkdir(parents=True, exist_ok=True)
            return target
        for cand in self._book_dir_candidates(book_id):
            if cand.is_dir():
                return cand

        raise FileNotFoundError(f"Book not found: {book_id}")

    def book_json_path(self, book_id: str) -> Path:
        return self.book_dir(book_id) / "book.json"

    def _read_book_record(self, book_id: str) -> BookRecord:
        p = self.book_json_path(book_id)
        if not p.is_file():
            raise FileNotFoundError(f"Book not found: {book_id}")
        return BookRecord.from_dict(_read_json(p))

    def _write_book_record(self, rec: BookRecord) -> None:
        _atomic_write_json(self.book_json_path(rec.id), rec.to_dict())

    def _iter_chapter_dirs(self, book_id: str) -> List[Path]:
        bdir = self.book_dir(book_id)
        out: List[Path] = []
        new_base = bdir / "chapters"
        if new_base.is_dir():
            for d in new_base.iterdir():
                if d.is_dir() and (d / "chapter.json").is_file():
                    out.append(d)
        for d in bdir.iterdir():
            if not d.is_dir():
                continue
            if d.name == "chapters":
                continue
            if (d / "chapter.json").is_file():
                out.append(d)
        seen = set()
        uniq: List[Path] = []
        for p in out:
            rp = str(p.resolve())
            if rp in seen:
                continue
            seen.add(rp)
            uniq.append(p)
        return uniq

    def _chapter_dir_candidates(self, book_id: str, chapter_id: str) -> List[Path]:
        bdir = self.book_dir(book_id)
        return [
            bdir / "chapters" / chapter_id,
            bdir / chapter_id,
        ]

    def chapter_dir(self, book_id: str, chapter_id: str, *, create: bool = False) -> Path:
        for cand in self._chapter_dir_candidates(book_id, chapter_id):
            if cand.is_dir() and (cand / "chapter.json").is_file():
                return cand
        target = self.book_dir(book_id, create=create) / "chapters" / chapter_id
        if create:
            target.mkdir(parents=True, exist_ok=True)
            return target
        for cand in self._chapter_dir_candidates(book_id, chapter_id):
            if cand.is_dir():
                return cand

        raise FileNotFoundError(f"Chapter not found: {book_id}/{chapter_id}")

    def chapter_json_path(self, book_id: str, chapter_id: str) -> Path:
        return self.chapter_dir(book_id, chapter_id) / "chapter.json"

    def _read_chapter_record(self, book_id: str, chapter_id: str) -> ChapterRecord:
        p = self.chapter_json_path(book_id, chapter_id)
        if not p.is_file():
            raise FileNotFoundError(f"Chapter not found: {book_id}/{chapter_id}")
        rec = ChapterRecord.from_dict(_read_json(p))
        raw_path = self.chapter_dir(book_id, chapter_id) / "raw.txt"
        if raw_path.exists():
            rec.has_raw = True
        rec.pipeline = rec.pipeline or {}
        return rec

    def _write_chapter_record(self, rec: ChapterRecord) -> None:
        _atomic_write_json(self.chapter_json_path(rec.book_id, rec.id), rec.to_dict())

    def artifact_path(self, book_id: str, chapter_id: str, name: str) -> Path:
        """
        Allow nested artifact paths, but prevent escaping the chapter dir.
        This uses a safe relative_to() check (works on Windows too).
        """
        cdir = self.chapter_dir(book_id, chapter_id).resolve()
        p = (cdir / name).resolve()
        try:
            p.relative_to(cdir)
        except Exception:
            raise ValueError("Invalid artifact path (attempted directory traversal)")
        return p

    def list_books(self) -> List[BookModel]:
        books: List[BookModel] = []
        for bdir in self._iter_book_dirs():
            try:
                d = _read_json(bdir / "book.json")
                rec = BookRecord.from_dict(d)
                if not rec.id:
                    rec.id = bdir.name
                rec.metadata = rec.metadata or {}
                rec.source = rec.source or {}
                books.append(_book_model_from_record(rec))
            except Exception:
                continue
        books.sort(key=lambda b: (b.title.lower(), b.id))
        return books

    def get_book(self, book_id: str) -> BookModel:
        rec = self._read_book_record(book_id)
        rec.id = rec.id or book_id
        rec.metadata = rec.metadata or {}
        rec.source = rec.source or {}
        return _book_model_from_record(rec)

    def create_book(self, *, title: str, book_id: Optional[str] = None, metadata: Optional[Dict[str, Any]] = None, source: Optional[Dict[str, Any]] = None) -> BookModel:
        title = (title or "").strip()
        if not title:
            raise ValueError("title is required")

        if book_id:
            bid = _slugify(book_id)
            try:
                _ = self.book_dir(bid, create=False)
                if (self.book_json_path(bid)).exists():
                    raise FileExistsError(f"Book already exists: {bid}")
            except FileNotFoundError:
                pass
        else:
            base = _slugify(title)
            bid = base
            n = 2
            while True:
                try:
                    _ = self.book_dir(bid, create=False)
                    if (self.book_json_path(bid)).exists():
                        bid = f"{base}-{n}"
                        n += 1
                        continue
                except FileNotFoundError:
                    pass
                break

        bdir = self.book_dir(bid, create=True)
        rec = BookRecord(id=bid, title=title, metadata=metadata or {}, source=source or {})
        self._write_book_record(rec)
        (bdir / "chapters").mkdir(parents=True, exist_ok=True)
        return _book_model_from_record(rec)

    def update_book(self, book_id: str, *, title: Optional[str] = None, metadata: Optional[Dict[str, Any]] = None, source: Optional[Dict[str, Any]] = None) -> BookModel:
        rec = self._read_book_record(book_id)
        if title is not None:
            rec.title = str(title).strip()
        if metadata is not None:
            rec.metadata = dict(metadata)
        if source is not None:
            rec.source = dict(source)
        rec.updated_at = _now_iso()
        self._write_book_record(rec)
        return _book_model_from_record(rec)

    def delete_book(self, book_id: str) -> None:
        bdir = self.book_dir(book_id)
        if not (bdir / "book.json").is_file():
            raise FileNotFoundError(f"Book not found: {book_id}")

        for p in sorted(bdir.rglob("*"), reverse=True):
            try:
                if p.is_file() or p.is_symlink():
                    p.unlink()
                elif p.is_dir():
                    p.rmdir()
            except Exception:
                pass
        try:
            bdir.rmdir()
        except Exception:
            pass

    def list_chapters(self, book_id: str) -> List[ChapterModel]:
        chapters: List[ChapterModel] = []
        for cdir in self._iter_chapter_dirs(book_id):
            try:
                d = _read_json(cdir / "chapter.json")
                rec = ChapterRecord.from_dict(d)
                if not rec.id:
                    rec.id = cdir.name
                rec.book_id = rec.book_id or book_id
                rec.has_raw = rec.has_raw or (cdir / "raw.txt").is_file()
                rec.pipeline = rec.pipeline or {}
                chapters.append(_chapter_model_from_record(rec, has_raw=rec.has_raw))
            except Exception:
                continue

        def sort_key(c: ChapterModel) -> Tuple[int, str]:
            if c.order is None:
                return (10_000_000, c.id)
            return (c.order, c.id)

        chapters.sort(key=sort_key)
        return chapters

    def get_chapter(self, book_id: str, chapter_id: str) -> ChapterModel:
        rec = self._read_chapter_record(book_id, chapter_id)
        rec.id = rec.id or chapter_id
        rec.book_id = rec.book_id or book_id
        cdir = self.chapter_dir(book_id, rec.id)
        rec.has_raw = rec.has_raw or (cdir / "raw.txt").is_file()
        rec.pipeline = rec.pipeline or {}
        return _chapter_model_from_record(rec, has_raw=rec.has_raw)

    def _next_chapter_id(self, book_id: str) -> str:
        return uuid.uuid4().hex

    def create_chapter(
        self,
        book_id: str,
        *,
        title: str,
        chapter_id: Optional[str] = None,
        order: Optional[int] = None,
        meta: Optional[Dict[str, Any]] = None,
        volume_number: Optional[int] = None,
        chapter_number: Optional[int] = None,
        part: Optional[int] = None,
        unlock_on: Optional[str] = None,
        raw_text: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> ChapterModel:
        title = (title or "").strip()
        if not title:
            raise ValueError("title is required")

        cid = _slugify(chapter_id) if chapter_id else self._next_chapter_id(book_id)

        cdir = self.chapter_dir(book_id, cid, create=True)
        rec = ChapterRecord(
            id=cid,
            book_id=book_id,
            title=title,
            order=order,
            volume_number=volume_number,
            chapter_number=chapter_number,
            part=part,
            unlock_on=unlock_on,
            has_raw=bool(raw_text and str(raw_text).strip()),
            metadata=metadata or meta or {},
        )
        self._write_chapter_record(rec)

        raw_path = cdir / "raw.txt"
        if raw_text is not None:
            _atomic_write_text(raw_path, str(raw_text))
        elif not raw_path.exists():
            _atomic_write_text(raw_path, "")

        return _chapter_model_from_record(rec, has_raw=raw_path.exists() and raw_path.read_text(encoding="utf-8") != "")

    def update_chapter(
        self,
        book_id: str,
        chapter_id: str,
        *,
        title: Optional[str] = None,
        order: Optional[int] = None,
        meta: Optional[Dict[str, Any]] = None,
        volume_number: Optional[int] = None,
        chapter_number: Optional[int] = None,
        part: Optional[int] = None,
        unlock_on: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> ChapterModel:
        p = self.chapter_json_path(book_id, chapter_id)
        if not p.is_file():
            raise FileNotFoundError(f"Chapter not found: {book_id}/{chapter_id}")
        rec = ChapterRecord.from_dict(_read_json(p))
        if title is not None:
            rec.title = str(title).strip()
        if order is not None:
            rec.order = int(order)
        if volume_number is not None:
            rec.volume_number = int(volume_number)
        if chapter_number is not None:
            rec.chapter_number = int(chapter_number)
        if part is not None:
            rec.part = int(part)
        if unlock_on is not None:
            rec.unlock_on = str(unlock_on)
        if meta is not None:
            rec.metadata = dict(meta)
        if metadata is not None:
            rec.metadata = dict(metadata)
        rec.updated_at = _now_iso()
        _atomic_write_json(p, rec.to_dict())
        return _chapter_model_from_record(rec, has_raw=(self.chapter_dir(book_id, chapter_id) / "raw.txt").exists())

    def delete_chapter(self, book_id: str, chapter_id: str) -> None:
        cdir = self.chapter_dir(book_id, chapter_id)
        if not (cdir / "chapter.json").is_file():
            raise FileNotFoundError(f"Chapter not found: {book_id}/{chapter_id}")
        for p in sorted(cdir.rglob("*"), reverse=True):
            try:
                if p.is_file() or p.is_symlink():
                    p.unlink()
                elif p.is_dir():
                    p.rmdir()
            except Exception:
                pass
        try:
            cdir.rmdir()
        except Exception:
            pass

    def list_artifacts(self, book_id: str, chapter_id: str) -> List[str]:
        cdir = self.chapter_dir(book_id, chapter_id)
        if not cdir.is_dir():
            return []
        out: List[str] = []
        for p in cdir.iterdir():
            if p.is_file():
                out.append(p.name)
        out.sort()
        return out

    def read_artifact(self, book_id: str, chapter_id: str, name: str) -> Any:
        p = self.artifact_path(book_id, chapter_id, name)
        if not p.is_file():
            raise FileNotFoundError(f"Artifact not found: {book_id}/{chapter_id}/{name}")

        if p.suffix.lower() == ".json":
            return _read_json(p)

        try:
            return p.read_text(encoding="utf-8")
        except Exception:
            return p.read_bytes()

    def write_artifact(self, book_id: str, chapter_id: str, name: str, content: Any) -> None:
        p = self.artifact_path(book_id, chapter_id, name)
        p.parent.mkdir(parents=True, exist_ok=True)

        if isinstance(content, (dict, list)):
            _atomic_write_json(p, content)
            return

        if isinstance(content, (bytes, bytearray)):
            tmp = p.with_suffix(p.suffix + ".tmp")
            tmp.write_bytes(bytes(content))
            tmp.replace(p)
            return

        _atomic_write_text(p, str(content))

_STORE: Optional[LibraryStore] = None

def _get_store_from_kwargs(kwargs: Dict[str, Any]) -> LibraryStore:
    root = None
    for k in ("root_dir", "root", "library_root", "library_dir"):
        if k in kwargs:
            root = kwargs.pop(k)
            break
    return get_store(root)

def get_store(root_dir: Union[str, Path, None] = None) -> LibraryStore:
    global _STORE
    if root_dir is not None:
        return LibraryStore(root_dir)
    if _STORE is None:
        _STORE = LibraryStore()
    return _STORE

def list_books(*args: Any, **kwargs: Any) -> List[Dict[str, Any]]:
    store = _get_store_from_kwargs(kwargs)
    return [b for b in store.list_books()]

def get_book(book_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    return store.get_book(book_id)

def create_book(*args: Any, **kwargs: Any) -> Dict[str, Any]:
    """
    Compatibility wrapper.

    Supports:
      create_book("Title")
      create_book("book-id", "Title")
      create_book(title="Title", book_id="book-id")
    """
    store = _get_store_from_kwargs(kwargs)

    title = kwargs.pop("title", None)
    book_id = kwargs.pop("book_id", None) or kwargs.pop("id", None)
    metadata = kwargs.pop("metadata", None) or kwargs.pop("meta", None)
    source = kwargs.pop("source", None) or {}

    if len(args) == 1 and title is None and book_id is None:
        title = args[0]
    elif len(args) == 2 and title is None and book_id is None:
        book_id = args[0]
        title = args[1]
    elif len(args) > 0:
        if title is None and args:
            title = args[0]

    return store.create_book(
        title=str(title or "").strip(),
        book_id=(str(book_id) if book_id else None),
        metadata=metadata,
        source=source,
    )

def update_book(book_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    title = kwargs.pop("title", None)
    metadata = kwargs.pop("metadata", None) or kwargs.pop("meta", None)
    source = kwargs.pop("source", None)
    return store.update_book(book_id, title=title, metadata=metadata, source=source)

def delete_book(book_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    store.delete_book(book_id)
    return {"ok": True}

def list_chapters(book_id: str, *args: Any, **kwargs: Any) -> List[Dict[str, Any]]:
    store = _get_store_from_kwargs(kwargs)
    return store.list_chapters(book_id)

def get_chapter(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    return store.get_chapter(book_id, chapter_id)

def create_chapter(*args: Any, **kwargs: Any) -> Dict[str, Any]:
    """
    Compatibility wrapper.

    Supports:
      create_chapter(book_id, title="...")
      create_chapter(book_id, "Title")
      create_chapter(book_id, chapter_id, "Title")
    """
    store = _get_store_from_kwargs(kwargs)

    book_id = kwargs.pop("book_id", None)
    chapter_id = kwargs.pop("chapter_id", None) or kwargs.pop("id", None)
    title = kwargs.pop("title", None)
    order = kwargs.pop("order", None)
    meta = kwargs.pop("meta", None)
    metadata = kwargs.pop("metadata", None)
    volume_number = kwargs.pop("volume_number", None)
    chapter_number = kwargs.pop("chapter_number", None)
    part = kwargs.pop("part", None)
    unlock_on = kwargs.pop("unlock_on", None)
    raw_text = kwargs.pop("raw_text", None)

    if len(args) >= 1 and book_id is None:
        book_id = args[0]
    if len(args) == 2 and title is None and chapter_id is None:
        title = args[1]
    elif len(args) >= 3 and title is None and chapter_id is None:
        chapter_id = args[1]
        title = args[2]

    if not book_id:
        raise ValueError("book_id is required")

    return store.create_chapter(
        str(book_id),
        title=str(title or "").strip(),
        chapter_id=(str(chapter_id) if chapter_id else None),
        order=(int(order) if order is not None else None),
        meta=meta,
        metadata=metadata,
        volume_number=(int(volume_number) if volume_number is not None else None),
        chapter_number=(int(chapter_number) if chapter_number is not None else None),
        part=(int(part) if part is not None else None),
        unlock_on=(str(unlock_on) if unlock_on is not None else None),
        raw_text=raw_text,
    )

def update_chapter(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    title = kwargs.pop("title", None)
    order = kwargs.pop("order", None)
    meta = kwargs.pop("meta", None)
    metadata = kwargs.pop("metadata", None)
    volume_number = kwargs.pop("volume_number", None)
    chapter_number = kwargs.pop("chapter_number", None)
    part = kwargs.pop("part", None)
    unlock_on = kwargs.pop("unlock_on", None)
    return store.update_chapter(
        book_id,
        chapter_id,
        title=title,
        order=(int(order) if order is not None else None),
        meta=meta,
        metadata=metadata,
        volume_number=(int(volume_number) if volume_number is not None else None),
        chapter_number=(int(chapter_number) if chapter_number is not None else None),
        part=(int(part) if part is not None else None),
        unlock_on=(str(unlock_on) if unlock_on is not None else None),
    )

def delete_chapter(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    store.delete_chapter(book_id, chapter_id)
    return {"ok": True}

def list_artifacts(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    return {"artifacts": store.list_artifacts(book_id, chapter_id)}

def read_artifact(book_id: str, chapter_id: str, name: str, *args: Any, **kwargs: Any) -> Any:
    store = _get_store_from_kwargs(kwargs)
    return store.read_artifact(book_id, chapter_id, name)

def write_artifact(book_id: str, chapter_id: str, name: str, content: Any, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    store = _get_store_from_kwargs(kwargs)
    store.write_artifact(book_id, chapter_id, name, content)
    return {"ok": True}

def list_chapter_artifacts(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> List[str]:
    store = _get_store_from_kwargs(kwargs)
    return store.list_artifacts(book_id, chapter_id)

def read_artifact_json(book_id: str, chapter_id: str, name: str, *args: Any, **kwargs: Any) -> Any:
    store = _get_store_from_kwargs(kwargs)
    data = store.read_artifact(book_id, chapter_id, name)
    if isinstance(data, (dict, list)):
        return data
    if isinstance(data, (bytes, bytearray)):
        return json.loads(data.decode("utf-8"))
    try:
        return json.loads(str(data))
    except Exception:
        return data

def read_artifact_text(book_id: str, chapter_id: str, name: str, *args: Any, **kwargs: Any) -> str:
    store = _get_store_from_kwargs(kwargs)
    data = store.read_artifact(book_id, chapter_id, name)
    if isinstance(data, str):
        return data
    if isinstance(data, (bytes, bytearray)):
        try:
            return data.decode("utf-8")
        except Exception:
            return data.decode(errors="replace")
    return str(data)

def update_chapter_raw(book_id: str, chapter_id: str, raw_text: str, *args: Any, **kwargs: Any) -> ChapterModel:
    store = _get_store_from_kwargs(kwargs)
    cdir = store.chapter_dir(book_id, chapter_id)
    store.write_artifact(book_id, chapter_id, "raw.txt", str(raw_text or ""))
    for stale in ("segments.json", "performance_plan.json", "llm_trace.jsonl", "pipeline_output.json", "normalized.txt", "tts_script.txt"):
        try:
            p = cdir / stale
            if p.exists():
                p.unlink()
        except Exception:
            pass

    rec = store._read_chapter_record(book_id, chapter_id)
    rec.has_raw = bool(str(raw_text or "").strip())
    rec.pipeline = {}
    rec.updated_at = _now_iso()
    store._write_chapter_record(rec)
    return _chapter_model_from_record(rec, has_raw=rec.has_raw)

def run_chapter_pipeline(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    """
    Runs the lightweight text pipeline:
      - normalize raw.txt
      - segment + annotate
      - persist segments.json + artifacts
    """
    from audiobook_engine.pipeline import run_pipeline

    store = _get_store_from_kwargs(kwargs)
    cdir = store.chapter_dir(book_id, chapter_id)
    raw_path = cdir / "raw.txt"
    if not raw_path.exists():
        raise FileNotFoundError(f"raw.txt not found for {book_id}/{chapter_id}")
    raw_text = raw_path.read_text(encoding="utf-8")
    if not raw_text.strip():
        raise ValueError("raw.txt is empty")

    result = run_pipeline(raw_text)

    store.write_artifact(book_id, chapter_id, "normalized.txt", result.get("normalized_text", ""))
    store.write_artifact(book_id, chapter_id, "segments.json", result.get("annotations") or result.get("segments") or [])
    store.write_artifact(book_id, chapter_id, "pipeline_output.json", result)
    if result.get("tts_script"):
        store.write_artifact(book_id, chapter_id, "tts_script.txt", result.get("tts_script"))

    rec = store._read_chapter_record(book_id, chapter_id)
    rec.has_raw = True
    rec.pipeline = {"last_run_at": _now_iso(), "stats": result.get("stats") or {}}
    rec.updated_at = _now_iso()
    store._write_chapter_record(rec)

    return {
        "pipeline": rec.pipeline,
        "artifacts": store.list_artifacts(book_id, chapter_id),
    }

def run_chapter_llm_analysis(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    """
    Run LLM analysis:
      - reads segments.json (or runs pipeline if needed)
      - writes llm_trace.jsonl for SSE stream
      - writes llm_output_chunks.jsonl (raw chunk outputs)
      - writes performance_plan.json
    """
    store = _get_store_from_kwargs(kwargs)
    cdir = store.chapter_dir(book_id, chapter_id)
    segments: List[Dict[str, Any]] = []
    seg_path = cdir / "segments.json"
    if seg_path.exists():
        try:
            data = store.read_artifact(book_id, chapter_id, "segments.json")
            if isinstance(data, list):
                segments = data  # type: ignore[assignment]
        except Exception:
            segments = []
    if not segments:
        try:
            _ = run_chapter_pipeline(book_id, chapter_id, **kwargs)
            data = store.read_artifact(book_id, chapter_id, "segments.json")
            if isinstance(data, list):
                segments = data  # type: ignore[assignment]
        except Exception:
            segments = []

    trace_path = cdir / "llm_trace.jsonl"
    raw_output_path = cdir / "llm_output_chunks.jsonl"
    split_trace_path = cdir / "llm_split_trace.jsonl"

    trace_path.write_text("", encoding="utf-8")
    raw_output_path.write_text("", encoding="utf-8")
    split_trace_path.write_text("", encoding="utf-8")
    update_llm_control(book_id, chapter_id, paused=False, stop=False, **kwargs)

    book = store.get_book(book_id)
    chapter = store.get_chapter(book_id, chapter_id)
    character_bible = read_character_bible(book_id, **kwargs)
    try:
        voice_registry = read_voice_registry(**kwargs)
        character_bible = {
            **character_bible,
            "voice_profiles": voice_registry.get("voices") or [],
        }
    except Exception:
        character_bible = {**character_bible, "voice_profiles": []}

    rolling_summary = None
    summary_enabled = str(os.getenv("AUDIOBOOK_LLM_ROLLING_SUMMARY") or "1").strip().lower() not in (
        "0",
        "false",
        "no",
    )
    if summary_enabled:
        try:
            chapters = store.list_chapters(book_id)
            prev_id = None
            for idx, ch in enumerate(chapters):
                if ch.id == chapter_id:
                    if idx > 0:
                        prev_id = chapters[idx - 1].id
                    break
            if prev_id:
                prev_summary = store.read_artifact(book_id, prev_id, "rolling_summary.json")
                if isinstance(prev_summary, dict):
                    rolling_summary = prev_summary
        except Exception:
            rolling_summary = None

    ensure_ollama_running()

    split_doc = split_chapter_segments(
        segments,
        book_title=book.title,
        chapter_title=chapter.title,
        trace_path=split_trace_path,
        mirror_trace_path=trace_path,
        control_path=_llm_control_path(cdir),
    )
    store.write_artifact(book_id, chapter_id, "segment_splits.json", split_doc)
    segments_for_analysis = apply_segment_splits(segments, split_doc)

    plan = analyze_chapter_segments(
        segments_for_analysis,
        book_title=book.title,
        chapter_title=chapter.title,
        known_characters=[],
        character_bible=character_bible,
        surrounding_chapters=[],
        rolling_summary=rolling_summary,
        trace_path=trace_path,
        raw_output_path=raw_output_path,
        control_path=_llm_control_path(cdir),
    )

    plan_dict = plan.model_dump()
    store.write_artifact(book_id, chapter_id, "performance_plan.json", plan_dict)

    if summary_enabled:
        try:
            chapter_text = "\n".join(
                [s.get("text", "") for s in segments_for_analysis if isinstance(s.get("text"), str)]
            )
            summary = update_rolling_summary(
                chapter_title=chapter.title,
                chapter_text=chapter_text,
                previous_summary=rolling_summary,
                known_characters=[],
                trace_path=trace_path,
            )
            store.write_artifact(book_id, chapter_id, "rolling_summary.json", summary.model_dump())
        except Exception:
            pass

    rec = store._read_chapter_record(book_id, chapter_id)
    rec.pipeline = {**(rec.pipeline or {}), "analysis_last_run_at": _now_iso()}
    rec.updated_at = _now_iso()
    store._write_chapter_record(rec)

    return plan_dict

def import_from_manual_index(index: Dict[str, Any], *args: Any, **kwargs: Any):
    """
    Create or update a book/chapters from a manual index JSON (imports/relibrary/*.json).
    Returns (BookModel, created_chapters_count).
    """
    store = _get_store_from_kwargs(kwargs)

    book_info = index.get("book") or {}
    title = str(book_info.get("title") or "Untitled").strip() or "Untitled"
    metadata = dict(book_info)
    metadata.pop("title", None)

    src_info = index.get("source") or {}
    source = {
        "provider": index.get("provider"),
        "mode": index.get("mode"),
        "index_url": src_info.get("index_url"),
        "captured_at": src_info.get("captured_at"),
        "capture_method": src_info.get("capture_method"),
        "notes": src_info.get("notes"),
    }
    existing: Optional[BookModel] = None
    for b in store.list_books():
        if b.title.strip().lower() == title.lower():
            existing = b
            break

    book = existing or store.create_book(title=title, metadata=metadata, source=source)
    created = 0
    existing_chapters = {c.title.strip().lower(): c for c in store.list_chapters(book.id)}

    for vol in (index.get("volumes") or []):
        vol_num = vol.get("volume_number")
        for ch in (vol.get("chapters") or []):
            ch_title = str(ch.get("title") or ch.get("display_title") or "").strip()
            if not ch_title:
                ch_title = f"Chapter {len(existing_chapters) + created + 1}"
            key = ch_title.lower()
            if key in existing_chapters:
                continue

            order = ch.get("order")
            chapter_number = ch.get("chapter_number")
            part = ch.get("part")
            unlock_on = ch.get("unlock_on")

            store.create_chapter(
                book.id,
                title=ch_title,
                order=order,
                volume_number=vol_num,
                chapter_number=chapter_number,
                part=part,
                unlock_on=unlock_on,
                metadata={"display_title": ch.get("display_title")} if ch.get("display_title") else {},
            )
            created += 1
    book = store.update_book(book.id, title=book.title, metadata=book.metadata, source=book.source)
    return book, created

def get_artifact(book_id: str, chapter_id: str, name: str, *args: Any, **kwargs: Any) -> Any:
    return read_artifact(book_id, chapter_id, name, *args, **kwargs)

def save_artifact(book_id: str, chapter_id: str, name: str, content: Any, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    return write_artifact(book_id, chapter_id, name, content, *args, **kwargs)

def get_raw(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> str:
    """
    Convenience wrapper used by some API routes: returns raw.txt as text.
    """
    store = _get_store_from_kwargs(kwargs)
    p = store.artifact_path(book_id, chapter_id, "raw.txt")
    if not p.exists():
        return ""
    return p.read_text(encoding="utf-8")

def update_raw(book_id: str, chapter_id: str, raw_text: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
    """
    Convenience wrapper used by some API routes: writes raw.txt.
    """
    store = _get_store_from_kwargs(kwargs)
    store.write_artifact(book_id, chapter_id, "raw.txt", str(raw_text or ""))
    return {"ok": True}

class ZipExport(bytes):
    """
    A bytes object that is ALSO path-like.

    Why?
      - If an API route does Response(content=export_chapter_zip(...)) -> bytes works
      - If an API route does FileResponse(export_chapter_zip(...)) -> needs a path
    This supports BOTH by:
      - inheriting bytes
      - implementing __fspath__()
    """
    _path: str

    def __new__(cls, data: bytes, path: str):
        obj = super().__new__(cls, data)
        obj._path = path
        return obj

    def __fspath__(self) -> str:
        return self._path

    @property
    def path(self) -> str:
        return self._path

def _zip_dir_bytes(base_dir: Path, *, prefix: str = "") -> bytes:
    """
    Zip an entire directory into bytes.
    """
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(base_dir.rglob("*")):
            if p.is_dir():
                continue
            if p.name.endswith(".tmp"):
                continue
            if p.suffix.lower() == ".zip" and p.name.startswith("audiobook_"):
                continue

            rel = p.relative_to(base_dir).as_posix()
            arcname = f"{prefix}/{rel}" if prefix else rel
            zf.write(p, arcname=arcname)
    return buf.getvalue()

def export_chapter_zip(book_id: str, chapter_id: str, *args: Any, **kwargs: Any) -> ZipExport:
    """
    Create a zip export for a chapter.

    Compatible call styles:
      export_chapter_zip(book_id, chapter_id)
      export_chapter_zip(book_id, chapter_id, "C:/tmp/out.zip")
      export_chapter_zip(book_id, chapter_id, out_path="C:/tmp/out.zip")
      export_chapter_zip(book_id, chapter_id, prefix="book/chapter")
      export_chapter_zip(book_id, chapter_id, root_dir=...)
    """
    store = _get_store_from_kwargs(kwargs)

    out_path = kwargs.pop("out_path", None) or kwargs.pop("path", None)
    if out_path is None and args:
        out_path = args[0]

    prefix = kwargs.pop("prefix", None)
    if prefix is None:
        prefix = f"{book_id}/{chapter_id}"

    cdir = store.chapter_dir(book_id, chapter_id)
    data = _zip_dir_bytes(cdir, prefix=str(prefix))

    if out_path:
        p = Path(str(out_path)).expanduser().resolve()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        return ZipExport(data, str(p))

    fd, tmp = tempfile.mkstemp(prefix=f"audiobook_{book_id}_{chapter_id}_", suffix=".zip")
    try:
        os.close(fd)
    except Exception:
        pass
    Path(tmp).write_bytes(data)
    return ZipExport(data, tmp)

def export_book_zip(book_id: str, *args: Any, **kwargs: Any) -> ZipExport:
    """
    Optional: zip the whole book directory (book.json + chapters/*).
    Added proactively to avoid the next import error.
    """
    store = _get_store_from_kwargs(kwargs)

    out_path = kwargs.pop("out_path", None) or kwargs.pop("path", None)
    if out_path is None and args:
        out_path = args[0]

    prefix = kwargs.pop("prefix", None)
    if prefix is None:
        prefix = f"{book_id}"

    bdir = store.book_dir(book_id)
    data = _zip_dir_bytes(bdir, prefix=str(prefix))

    if out_path:
        p = Path(str(out_path)).expanduser().resolve()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        return ZipExport(data, str(p))

    fd, tmp = tempfile.mkstemp(prefix=f"audiobook_{book_id}_", suffix=".zip")
    try:
        os.close(fd)
    except Exception:
        pass
    Path(tmp).write_bytes(data)
    return ZipExport(data, tmp)

@dataclass
class BaseSegment:
    """
    A parsed unit of content (text/table/image/separator).
    """
    kind: str
    meta: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {"kind": self.kind, "meta": self.meta}

    def speech_text(self, *, include_image_markers: bool = True) -> str:
        return ""

    def display_markdown(self) -> str:
        return ""

@dataclass
class TextSegment(BaseSegment):
    text: str = ""

    def __post_init__(self) -> None:
        self.kind = "text"

    def to_dict(self) -> Dict[str, Any]:
        d = super().to_dict()
        d["text"] = self.text
        return d

    def speech_text(self, *, include_image_markers: bool = True) -> str:
        return self.text.strip()

    def display_markdown(self) -> str:
        return self.text.strip()

@dataclass
class TableSegment(BaseSegment):
    rows: List[List[str]] = field(default_factory=list)
    caption: Optional[str] = None

    def __post_init__(self) -> None:
        self.kind = "table"

    def to_dict(self) -> Dict[str, Any]:
        d = super().to_dict()
        d["caption"] = self.caption
        d["rows"] = self.rows
        return d

    def speech_text(self, *, include_image_markers: bool = True) -> str:
        out: List[str] = []
        if self.caption:
            out.append(f"Table: {self.caption.strip()}")
        for i, row in enumerate(self.rows, start=1):
            cells = [c.strip() for c in row if c and c.strip()]
            if not cells:
                continue
            if len(cells) == 1:
                out.append(cells[0])
            else:
                out.append(f"Row {i}: " + " ; ".join(cells))
        return "\n".join(out).strip()

    def display_markdown(self) -> str:
        if not self.rows:
            return ""
        max_cols = max(len(r) for r in self.rows)
        rows = [r + [""] * (max_cols - len(r)) for r in self.rows]
        header = rows[0]
        sep = ["---"] * max_cols
        lines: List[str] = []
        if self.caption:
            lines.append(f"**{self.caption.strip()}**\n")
        lines.append("| " + " | ".join(header) + " |")
        lines.append("| " + " | ".join(sep) + " |")
        for r in rows[1:]:
            lines.append("| " + " | ".join(r) + " |")
        return "\n".join(lines)

@dataclass
class ImageSegment(BaseSegment):
    src: str = ""
    alt: Optional[str] = None
    title: Optional[str] = None

    def __post_init__(self) -> None:
        self.kind = "image"

    def to_dict(self) -> Dict[str, Any]:
        d = super().to_dict()
        d["src"] = self.src
        d["alt"] = self.alt
        d["title"] = self.title
        return d

    def speech_text(self, *, include_image_markers: bool = True) -> str:
        if not include_image_markers:
            return ""
        label = (self.alt or self.title or "image").strip()
        return f"Image: {label}."

    def display_markdown(self) -> str:
        label = (self.alt or self.title or "image").strip()
        return f"![{label}]({self.src})"

@dataclass
class IntermissionSegment(BaseSegment):
    """
    Special "intermission" image block (e.g., chapter break art/spoiler art).
    Rendered smaller in the UI to avoid dominating the page.
    """
    src: str = ""
    alt: Optional[str] = None
    title: Optional[str] = None

    def __post_init__(self) -> None:
        self.kind = "intermission"

    def to_dict(self) -> Dict[str, Any]:
        d = super().to_dict()
        d["src"] = self.src
        d["alt"] = self.alt
        d["title"] = self.title
        return d

    def speech_text(self, *, include_image_markers: bool = True) -> str:
        return ""

    def display_markdown(self) -> str:
        label = (self.alt or self.title or "intermission").strip()
        return f"![{label}]({self.src})"

@dataclass
class SeparatorSegment(BaseSegment):
    text: str = "---"

    def __post_init__(self) -> None:
        self.kind = "separator"

    def to_dict(self) -> Dict[str, Any]:
        d = super().to_dict()
        d["text"] = self.text
        return d

    def speech_text(self, *, include_image_markers: bool = True) -> str:
        return ""

    def display_markdown(self) -> str:
        return self.text

Segment = Union[TextSegment, TableSegment, ImageSegment, IntermissionSegment, SeparatorSegment]

def segment_from_dict(d: Dict[str, Any]) -> Segment:
    kind = d.get("kind")
    meta = d.get("meta") or {}
    if kind == "text":
        return TextSegment(kind="text", meta=meta, text=d.get("text", ""))
    if kind == "table":
        return TableSegment(kind="table", meta=meta, caption=d.get("caption"), rows=d.get("rows") or [])
    if kind == "image":
        return ImageSegment(kind="image", meta=meta, src=d.get("src", ""), alt=d.get("alt"), title=d.get("title"))
    if kind == "intermission":
        return IntermissionSegment(kind="intermission", meta=meta, src=d.get("src", ""), alt=d.get("alt"), title=d.get("title"))
    if kind == "separator":
        return SeparatorSegment(kind="separator", meta=meta, text=d.get("text", "---"))
    return TextSegment(kind="text", meta={"_unknown_kind": kind, **meta}, text=str(d))

@dataclass
class ParsedChapter:
    url: str
    title: str
    segments: List[Segment]
    fetched_at_iso: str = field(default_factory=_now_iso)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "url": self.url,
            "title": self.title,
            "fetched_at_iso": self.fetched_at_iso,
            "segments": [s.to_dict() for s in self.segments],
        }

    @staticmethod
    def from_dict(d: Dict[str, Any]) -> "ParsedChapter":
        return ParsedChapter(
            url=d.get("url", ""),
            title=d.get("title", ""),
            fetched_at_iso=d.get("fetched_at_iso", ""),
            segments=[segment_from_dict(x) for x in (d.get("segments") or [])],
        )

    def speech_text(self, *, include_image_markers: bool = True) -> str:
        parts: List[str] = []
        if self.title.strip():
            parts.append(self.title.strip())
            parts.append("")
        for seg in self.segments:
            t = seg.speech_text(include_image_markers=include_image_markers).strip()
            if t:
                parts.append(t)
                parts.append("")
        return "\n".join(parts).strip()

    def display_markdown(self) -> str:
        parts: List[str] = []
        if self.title.strip():
            parts.append(f"# {self.title.strip()}")
            parts.append("")
        for seg in self.segments:
            md = seg.display_markdown().strip()
            if md:
                parts.append(md)
                parts.append("")
        return "\n".join(parts).strip()

_WS_RE = re.compile(r"[ \t\r\f\v]+")
_BLANK_LINES_RE = re.compile(r"\n{3,}")

def _clean_text(s: str) -> str:
    s = s.replace("\u00a0", " ")
    s = _WS_RE.sub(" ", s)
    s = re.sub(r"[ \t]+\n", "\n", s)
    s = re.sub(r"\n[ \t]+", "\n", s)
    s = _BLANK_LINES_RE.sub("\n\n", s)
    return s.strip()

def _inline_text(node: Any, *, base_url: str = "") -> str:
    """
    Best-effort inline serializer that keeps light formatting markers.
    """
    BeautifulSoup, NavigableString, Tag = _bs4()

    if isinstance(node, NavigableString):
        return str(node)

    if not hasattr(node, "name"):
        return ""

    tag = node
    name = (tag.name or "").lower()
    raw = (tag.get_text("", strip=True) or "").strip()
    if raw in ("☰", "▦"):
        return ""

    fmt_children = "".join(_inline_text(ch, base_url=base_url) for ch in tag.children or [])

    if name in ("br",):
        return "\n"
    if name in ("strong", "b"):
        return f"**{fmt_children}**"
    if name in ("em", "i"):
        return f"*{fmt_children}*"
    if name in ("u",):
        return f"__{fmt_children}__"
    if name in ("s", "strike", "del"):
        return f"~~{fmt_children}~~"
    if name == "a":
        return fmt_children
    if name == "span":
        return fmt_children
    return fmt_children

def _bs4() -> Any:
    try:
        from bs4 import BeautifulSoup, NavigableString, Tag  # type: ignore
    except Exception as e:  # pragma: no cover
        raise ImportError("BeautifulSoup4 is required for parsing. Install with: pip install beautifulsoup4") from e
    return BeautifulSoup, NavigableString, Tag

def _looks_like_junk_block_text(text: str) -> bool:
    t = text.strip().lower()
    if not t:
        return True

    if "leave a comment" in t:
        return True
    if "⌈ index ⌋" in t or t == "index":
        return True
    if t == "next" or "next ⇒" in t:
        return True
    if t.startswith("share this"):
        return True

    if "support us" in t:
        return True
    if "unlock early access" in t:
        return True
    if "paypal checkout" in t and "debit" in t and "credit" in t:
        return True
    if "leave a comment" in t:
        return True
    if "share this" in t:
        return True
    if "no subpages found" in t:
        return True
    if t in ("☰", "▦"):
        return True
    if t.startswith("project gb"):
        return True

    return False

def _remove_junk_nodes(entry: Any) -> None:
    BeautifulSoup, NavigableString, Tag = _bs4()

    for t in entry.select("script, style, noscript"):
        t.decompose()

    junk_selectors = [
        ".ad-slot",
        "pgs-ad",
        ".sharedaddy",
        ".sd-sharing",
        ".wpulike",
        ".nextPageLink",
        ".PageLink",
        "button.wp_ulike_btn",
        ".su-button",
        ".su-divider",
        ".code-block",
        ".donate",
        ".rl-sortbar",
        ".rl-subpages",
        ".sd-content",
        ".sd-title",
        ".sharing-hidden",
        ".sharing-anchor",
        ".su-spoiler-icon",
    ]
    for sel in junk_selectors:
        for t in entry.select(sel):
            t.decompose()
    for cb in entry.select("div.code-block"):
        txt = _clean_text(cb.get_text("\n", strip=True))
        if cb.select_one("pgs-ad"):
            cb.decompose()
            continue
        if _looks_like_junk_block_text(txt):
            cb.decompose()
            continue
        if "ko-fi" in txt.lower() or "buy me a coffee" in txt.lower() or "buymeacoffee" in txt.lower():
            cb.decompose()
            continue

def _is_spoiler_tag(tag: Any) -> bool:
    cls = " ".join(tag.get("class") or []).lower()
    if "su-spoiler" in cls:
        return True
    if (tag.name or "").lower() == "details":
        return True
    return False

def _tag_has_ancestor_with_class(tag: Any, class_substring: str) -> bool:
    class_substring = class_substring.lower()
    cur = tag
    while cur is not None:
        cls = " ".join(cur.get("class") or []).lower()
        if class_substring in cls:
            return True
        cur = getattr(cur, "parent", None)
    return False

def _should_skip_image(img_tag: Any, *, allow_intermission: bool = False) -> bool:
    for bad in ("sharedaddy", "wpulike", "ad-slot"):
        if _tag_has_ancestor_with_class(img_tag, bad):
            return True
    for bad in ("donate", "rl-subpages", "rl-sortbar", "code-block", "su-button"):
        if _tag_has_ancestor_with_class(img_tag, bad):
            return True

    src = (img_tag.get("src") or "").lower()
    alt = (img_tag.get("alt") or "").lower()

    if "kofi" in src or "ko-fi" in src or "buymeacoffee" in src or "bmc" in src:
        return True
    if "ko-fi" in alt or "kofi" in alt or "buy me a coffee" in alt or "bmc" in alt:
        return True
    if "donate" in src or "donate" in alt:
        return True
    if "relibrarycom" in src and ("kofi" in src or "bmc" in src):
        return True
    if "ph ill" in alt or re.search(r"ph[_\\s-]?ill", alt):
        if not allow_intermission:
            return True

    try:
        w = int(img_tag.get("width") or 0)
        h = int(img_tag.get("height") or 0)
        if (w and w <= 32) and (h and h <= 32):
            return True
    except Exception:
        pass

    return False

def _extract_table(tag: Any) -> TableSegment:
    BeautifulSoup, NavigableString, Tag = _bs4()

    caption = None
    cap = tag.find("caption")
    if cap:
        caption = _clean_text(cap.get_text(" ", strip=True))

    rows: List[List[str]] = []
    for tr in tag.find_all("tr"):
        row: List[str] = []
        cells = tr.find_all(["th", "td"], recursive=False)
        if not cells:
            cells = tr.find_all(["th", "td"])
        for cell in cells:
            row.append(_clean_text(cell.get_text(" ", strip=True)))
        if any(c.strip() for c in row):
            rows.append(row)

    return TableSegment(kind="table", meta={}, caption=caption, rows=rows)

def _extract_heading(tag: Any) -> Optional[TextSegment]:
    text = _clean_text(tag.get_text(" ", strip=True))
    if not text:
        return None
    if _looks_like_junk_block_text(text):
        return None
    level = (tag.name or "").lower()
    return TextSegment(kind="text", meta={"heading": level}, text=text)

def _extract_list(tag: Any) -> Optional[TextSegment]:
    items: List[str] = []
    for li in tag.find_all("li", recursive=False):
        t = _clean_text(li.get_text(" ", strip=True))
        if t:
            items.append(t)
    if not items:
        for li in tag.find_all("li"):
            t = _clean_text(li.get_text(" ", strip=True))
            if t:
                items.append(t)
    if not items:
        return None
    bullet = "-" if (tag.name or "").lower() == "ul" else "1."
    text = "\n".join(f"{bullet} {i}" for i in items)
    return TextSegment(kind="text", meta={"list": (tag.name or "").lower()}, text=text)

def _extract_quote(tag: Any) -> Optional[TextSegment]:
    text = _clean_text(tag.get_text("\n", strip=True))
    if not text:
        return None
    return TextSegment(kind="text", meta={"quote": True}, text=text)

def _is_junk_table_tag(tag: Any) -> bool:
    txt = _clean_text(tag.get_text(" ", strip=True))
    low = txt.lower()
    if not txt:
        return True
    if "paypal checkout" in low or "debit" in low or "credit card" in low:
        return True
    if "unlock early access" in low or "support us" in low:
        return True
    if "project gb" in low or "project gender bender" in low:
        return True
    if "ko-fi" in low or "buymeacoffee" in low or "bmc" in low:
        return True
    if "word count" in low and "translator" in low and "author" in low:
        return True
    if _tag_has_ancestor_with_class(tag, "donate") or _tag_has_ancestor_with_class(tag, "code-block"):
        return True
    return False

def _extract_paragraph(tag: Any, *, base_url: str) -> List[Segment]:
    BeautifulSoup, NavigableString, Tag = _bs4()

    segments: List[Segment] = []
    buf: List[str] = []

    def flush_buf() -> None:
        txt = _clean_text("".join(buf))
        buf.clear()
        if txt:
            segments.append(TextSegment(kind="text", meta={}, text=txt))

    for child in tag.children:
        if child is None:
            continue

        if isinstance(child, NavigableString):
            buf.append(str(child))
            continue

        if not hasattr(child, "name"):
            continue

        name = (child.name or "").lower()

        if name == "br":
            buf.append("\n")
            continue

        if name == "img":
            if not _should_skip_image(child, allow_intermission=True):
                flush_buf()
                src = child.get("src") or ""
                if base_url:
                    src = urljoin(base_url, src)
                segments.append(
                    IntermissionSegment(
                        kind="intermission",
                        meta={},
                        src=src,
                        alt=child.get("alt"),
                        title=child.get("title"),
                    )
                )
            continue

        inline_txt = _inline_text(child, base_url=base_url)
        if inline_txt:
            buf.append(inline_txt)

    flush_buf()

    if len(segments) == 1 and isinstance(segments[0], TextSegment):
        if _looks_like_junk_block_text(segments[0].text):
            return []
    return segments

def _walk_blocks(container: Any, *, base_url: str) -> List[Segment]:
    BeautifulSoup, NavigableString, Tag = _bs4()
    segments: List[Segment] = []

    for node in container.children:
        if node is None:
            continue

        if isinstance(node, NavigableString):
            if not str(node).strip():
                continue
            txt = _clean_text(str(node))
            if txt and not _looks_like_junk_block_text(txt):
                segments.append(TextSegment(kind="text", meta={}, text=txt))
            continue

        if not hasattr(node, "name"):
            continue

        tag = node
        name = (tag.name or "").lower()

        if name in ("script", "style", "noscript"):
            continue

        if _is_spoiler_tag(tag):
            title_el = tag.select_one(".su-spoiler-title")
            title_txt = _clean_text(title_el.get_text(" ", strip=True)) if title_el else ""
            imgs = []
            for img in tag.select("img"):
                if _should_skip_image(img, allow_intermission=True):
                    continue
                src = img.get("src") or ""
                if base_url:
                    src = urljoin(base_url, src)
                imgs.append((src, img.get("alt"), img.get("title")))
            if imgs:
                for src, alt, ititle in imgs:
                    segments.append(
                        IntermissionSegment(
                            kind="intermission",
                            meta={},
                            src=src,
                            alt=alt,
                            title=ititle or title_txt or "Intermission",
                        )
                    )
                continue
            segments.extend(_walk_blocks(tag, base_url=base_url))
            continue

        if name in ("h1", "h2", "h3", "h4", "h5", "h6"):
            h = _extract_heading(tag)
            if h:
                segments.append(h)
            continue

        if name == "p":
            segments.extend(_extract_paragraph(tag, base_url=base_url))
            continue

        if name == "table":
            if _is_junk_table_tag(tag):
                continue
            segments.append(_extract_table(tag))
            continue

        if name in ("ul", "ol"):
            lst = _extract_list(tag)
            if lst:
                segments.append(lst)
            continue

        if name == "img":
            if not _should_skip_image(tag, allow_intermission=True):
                src = tag.get("src") or ""
                if base_url:
                    src = urljoin(base_url, src)
                segments.append(
                    IntermissionSegment(
                        kind="intermission",
                        meta={},
                        src=src,
                        alt=tag.get("alt"),
                        title=tag.get("title"),
                    )
                )
            continue

        cls = " ".join(tag.get("class") or []).lower()
        if name == "blockquote" or "su-quote" in cls:
            q = _extract_quote(tag)
            if q:
                segments.append(q)
            continue

        if name == "hr":
            segments.append(SeparatorSegment(kind="separator", meta={}, text="---"))
            continue

        segments.extend(_walk_blocks(tag, base_url=base_url))

    return segments

def _merge_adjacent_text(segments: List[Segment]) -> List[Segment]:
    merged: List[Segment] = []
    for seg in segments:
        if isinstance(seg, TextSegment):
            t = _clean_text(seg.text)
            if not t:
                continue
            if merged and isinstance(merged[-1], TextSegment):
                merged[-1].text = _clean_text(merged[-1].text + "\n\n" + t)
            else:
                merged.append(TextSegment(kind="text", meta=seg.meta, text=t))
        else:
            merged.append(seg)

    compact: List[Segment] = []
    prev_sep = False
    for seg in merged:
        if isinstance(seg, SeparatorSegment):
            if prev_sep:
                continue
            prev_sep = True
            compact.append(seg)
            continue
        prev_sep = False
        compact.append(seg)

    return compact

def parse_relibrary_chapter(html: str, url: str = "") -> ParsedChapter:
    BeautifulSoup, NavigableString, Tag = _bs4()

    soup = BeautifulSoup(html, "html.parser")

    title = ""
    h1 = soup.select_one("h1.entry-title") or soup.select_one("h1")
    if h1:
        title = _clean_text(h1.get_text(" ", strip=True))

    entry = soup.select_one("div.entry-content")
    if entry is None:
        entry = soup.body or soup

    _remove_junk_nodes(entry)

    segments = _walk_blocks(entry, base_url=url)
    segments = _merge_adjacent_text(segments)

    return ParsedChapter(url=url, title=title, segments=segments)

def ingest_relibrary_html(
    book_id: str,
    chapter_id: str,
    html: str,
    *,
    base_url: str = "",
    include_image_markers: bool = True,
    download_intermission_assets: bool = True,
    **kwargs: Any,
) -> Dict[str, Any]:
    """
    Saves:
      - source.relibrary.html
      - source.relibrary.parsed.json   (rich segments w/ tables + images)
      - raw.txt                        (TTS-friendly text: tables spoken, images as markers)
      - assets/*                       (downloaded intermission images)

    Returns:
      { structured, raw_text, artifacts }
    """
    store = _get_store_from_kwargs(kwargs) if kwargs else get_store()
    cdir = store.chapter_dir(book_id, chapter_id, create=True)

    _atomic_write_text(cdir / "source.relibrary.html", html)

    parsed = parse_relibrary_chapter(html, url=base_url)
    if download_intermission_assets:
        _download_intermission_assets(parsed, cdir / "assets")
    _atomic_write_json(cdir / "source.relibrary.parsed.json", parsed.to_dict())

    raw_text = parsed.speech_text(include_image_markers=include_image_markers)
    _atomic_write_text(cdir / "raw.txt", raw_text)

    try:
        rec = store._read_chapter_record(book_id, chapter_id)
    except FileNotFoundError:
        rec = ChapterRecord(id=chapter_id, book_id=book_id, title=parsed.title or chapter_id)
    rec.title = rec.title or parsed.title or rec.id
    rec.has_raw = bool(raw_text.strip())
    rec.updated_at = _now_iso()
    store._write_chapter_record(rec)

    return {
        "structured": parsed.to_dict(),
        "raw_text": raw_text,
        "artifacts": store.list_artifacts(book_id, chapter_id),
    }
