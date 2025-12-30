from __future__ import annotations

from datetime import datetime, timezone


def now_iso() -> str:
    """UTC timestamp in ISO 8601."""
    return datetime.now(timezone.utc).isoformat()
