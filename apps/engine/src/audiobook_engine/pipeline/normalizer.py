from __future__ import annotations

import re


def normalize_text(text: str) -> str:
    # Line endings
    t = text.replace("\r\n", "\n").replace("\r", "\n")

    # Common typography -> ascii-ish
    t = (
        t.replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2018", "'")
        .replace("\u2019", "'")
        .replace("\u2026", "...")
        .replace("\u2014", "-")  # em dash
        .replace("\u2013", "-")  # en dash
    )

    # Trim trailing spaces per line
    t = "\n".join([ln.rstrip() for ln in t.split("\n")])

    # Collapse 3+ blank lines to 2
    t = re.sub(r"\n{3,}", "\n\n", t)

    return t.strip() + "\n"
