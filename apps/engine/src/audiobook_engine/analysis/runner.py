#!/usr/bin/env python3
from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Optional

import requests

from library_store import LibraryStore, parse_relibrary_chapter


def fetch_html(url: str, *, timeout_s: float = 30.0) -> str:
    """
    Fetch HTML with a reasonable user-agent.
    """
    headers = {
        "User-Agent": "Mozilla/5.0 (compatible; relibrary-parser/1.0; +https://example.local)",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    }
    resp = requests.get(url, headers=headers, timeout=timeout_s)
    resp.raise_for_status()
    return resp.text


def main(argv: Optional[list[str]] = None) -> int:
    p = argparse.ArgumentParser(
        prog="runner",
        description="Fetch + parse Re:Library chapters into spoken/displayable segments.",
    )
    p.add_argument("url", nargs="*", help="Chapter URL(s) to fetch+parse.")
    p.add_argument("--html-file", type=str, default=None, help="Parse a local HTML file instead of fetching.")
    p.add_argument("--store", type=str, default="library_cache", help="Cache directory for parsed chapters.")
    p.add_argument("--refresh", action="store_true", help="Re-fetch and re-parse even if cached.")
    p.add_argument(
        "--format",
        choices=("speech", "markdown", "json"),
        default="speech",
        help="Output format for stdout.",
    )
    p.add_argument(
        "--no-image-markers",
        action="store_true",
        help="If set, images will NOT produce spoken markers (speech format only).",
    )

    args = p.parse_args(argv)

    store = LibraryStore(args.store)
    if args.html_file:
        html_path = Path(args.html_file)
        if not html_path.exists():
            print(f"ERROR: HTML file not found: {html_path}", file=sys.stderr)
            return 2
        html = html_path.read_text(encoding="utf-8", errors="replace")
        url = args.url[0] if args.url else ""
        chapter = parse_relibrary_chapter(html, url=url)
        if url:
            store.save(chapter)
        return emit(chapter, fmt=args.format, include_image_markers=not args.no_image_markers)

    if not args.url:
        print("ERROR: Provide at least one URL, or use --html-file.", file=sys.stderr)
        return 2
    first = True
    for url in args.url:
        chapter = store.get_or_create(
            url,
            fetch_html=fetch_html,
            parse_html=parse_relibrary_chapter,
            refresh=args.refresh,
        )

        if not first:
            print("\n" + ("=" * 60) + "\n")
        first = False

        rc = emit(chapter, fmt=args.format, include_image_markers=not args.no_image_markers)
        if rc != 0:
            return rc

    return 0


def emit(chapter, *, fmt: str, include_image_markers: bool) -> int:
    if fmt == "speech":
        print(chapter.speech_text(include_image_markers=include_image_markers))
        return 0

    if fmt == "markdown":
        print(chapter.display_markdown())
        return 0

    if fmt == "json":
        import json
        print(json.dumps(chapter.to_dict(), ensure_ascii=False, indent=2))
        return 0

    print(f"ERROR: Unknown format: {fmt}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
