from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Dict, Iterable, Optional, Tuple

def _find_repo_root(start: Path) -> Path:
    start = start.resolve()
    for p in [start] + list(start.parents):
        try:
            if (p / "apps" / "engine").is_dir():
                return p
        except Exception:
            continue
    return start

def _load_keep(path: Path) -> Tuple[Optional[str], set[str]]:
    if not path.exists():
        return None, set()
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, list):
        return None, {str(x).strip() for x in data if str(x).strip()}
    if isinstance(data, dict):
        keep = data.get("keep") or data.get("chapters") or []
        book_id = data.get("book_id") or data.get("bookId")
        if isinstance(book_id, str):
            book_id = book_id.strip() or None
        return book_id, {str(x).strip() for x in keep if str(x).strip()}
    return None, set()

def _scrub_prefix(d: Dict[str, Any], prefix: str) -> Dict[str, Any]:
    out = dict(d)
    for key in list(out.keys()):
        if str(key).startswith(prefix):
            out.pop(key, None)
    return out

def _coerce_set(values: Iterable[str]) -> set[str]:
    return {str(v).strip() for v in values if str(v).strip()}

def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate VS Code excludes for chapter folders, keeping only selected UUIDs visible.",
    )
    parser.add_argument("--book-id", dest="book_id", default=None, help="Book UUID (defaults from keep file).")
    parser.add_argument(
        "--keep",
        nargs="*",
        default=None,
        help="Chapter UUIDs to keep visible (overrides keep file).",
    )
    parser.add_argument(
        "--keep-file",
        default=".vscode/keep_chapters.json",
        help="Path to JSON keep list (default: .vscode/keep_chapters.json).",
    )
    parser.add_argument(
        "--settings",
        default=".vscode/settings.json",
        help="VS Code settings.json path (default: .vscode/settings.json).",
    )
    args = parser.parse_args()

    repo_root = _find_repo_root(Path(__file__).resolve())

    keep_file = repo_root / args.keep_file
    file_book_id, file_keep = _load_keep(keep_file)

    book_id = args.book_id or file_book_id
    if not book_id:
        raise SystemExit("Missing --book-id (or add book_id to the keep file).")

    keep = _coerce_set(args.keep or file_keep)
    if not keep:
        raise SystemExit("Keep list is empty. Provide --keep or a keep file.")

    chapters_dir = repo_root / "data" / "library" / "books" / book_id / "chapters"
    if not chapters_dir.is_dir():
        raise SystemExit(f"Chapters dir not found: {chapters_dir}")

    prefix = f"data/library/books/{book_id}/chapters/"

    exclude: Dict[str, bool] = {}
    for entry in chapters_dir.iterdir():
        if not entry.is_dir():
            continue
        if entry.name in keep:
            continue
        rel = entry.relative_to(repo_root).as_posix()
        exclude[rel] = True

    settings_path = repo_root / args.settings
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    existing: Dict[str, Any] = {}
    if settings_path.exists():
        try:
            existing = json.loads(settings_path.read_text(encoding="utf-8"))
        except Exception:
            existing = {}

    files_exclude = _scrub_prefix(existing.get("files.exclude") or {}, prefix)
    search_exclude = _scrub_prefix(existing.get("search.exclude") or {}, prefix)
    files_exclude.update(exclude)
    search_exclude.update(exclude)

    settings = dict(existing)
    settings["files.exclude"] = files_exclude
    settings["search.exclude"] = search_exclude
    settings_path.write_text(json.dumps(settings, indent=2), encoding="utf-8")

    print(f"Wrote {settings_path} with {len(exclude)} hidden folders, keeping {len(keep)} visible.")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
