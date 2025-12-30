from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional

from audiobook_engine.storage.paths import RELIBRARY_IMPORTS_DIR, ensure_dirs


def list_manual_indexes() -> List[Dict[str, Any]]:
    """List JSON index files from imports/relibrary."""
    ensure_dirs()
    out: List[Dict[str, Any]] = []
    if not RELIBRARY_IMPORTS_DIR.exists():
        return out

    for p in sorted(RELIBRARY_IMPORTS_DIR.glob("*.json")):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            out.append(
                {
                    "id": p.name,
                    "path": str(p),
                    "provider": data.get("provider"),
                    "mode": data.get("mode"),
                    "captured_at": (data.get("source") or {}).get("captured_at"),
                    "book_title": (data.get("book") or {}).get("title") or p.stem,
                }
            )
        except Exception:
            out.append({"id": p.name, "path": str(p), "provider": None, "mode": None, "captured_at": None, "book_title": p.stem})
    return out


def read_manual_index(index_id: str) -> Dict[str, Any]:
    ensure_dirs()
    p = (RELIBRARY_IMPORTS_DIR / index_id).resolve()
    if not p.exists():
        raise FileNotFoundError(index_id)
    # Guard: ensure path is inside imports dir
    if RELIBRARY_IMPORTS_DIR.resolve() not in p.parents and p != RELIBRARY_IMPORTS_DIR.resolve():
        raise ValueError("Invalid index id")
    return json.loads(p.read_text(encoding="utf-8"))
