from __future__ import annotations

from pathlib import Path
from typing import Optional


def find_repo_root(start: Optional[Path] = None) -> Path:
    """Walk upwards until we find the monorepo root (contains apps/engine and apps/desktop)."""
    start = (start or Path(__file__)).resolve()
    for p in [start] + list(start.parents):
        if (p / "apps" / "engine").exists() and (p / "apps" / "desktop").exists():
            return p
    # Fallback: 6 parents up from apps/engine/src/audiobook_engine/storage/paths.py
    # (…/apps/engine/src/audiobook_engine/storage/paths.py -> …/repo_root)
    try:
        return start.parents[6]
    except Exception:
        return start.parent


REPO_ROOT: Path = find_repo_root()

DATA_DIR: Path = REPO_ROOT / "data"
LIBRARY_DIR: Path = DATA_DIR / "library"
BOOKS_DIR: Path = LIBRARY_DIR / "books"

IMPORTS_DIR: Path = REPO_ROOT / "imports"
RELIBRARY_IMPORTS_DIR: Path = IMPORTS_DIR / "relibrary"


def ensure_dirs() -> None:
    for d in [DATA_DIR, LIBRARY_DIR, BOOKS_DIR, IMPORTS_DIR, RELIBRARY_IMPORTS_DIR]:
        d.mkdir(parents=True, exist_ok=True)
