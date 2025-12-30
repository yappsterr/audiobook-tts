from __future__ import annotations

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class Book(BaseModel):
    id: str
    title: str
    created_at: str
    updated_at: str
    metadata: Dict[str, Any] = Field(default_factory=dict)
    source: Dict[str, Any] = Field(default_factory=dict)


class Chapter(BaseModel):
    id: str
    book_id: str
    title: str

    # grouping + sorting
    volume_number: Optional[int] = None
    order: Optional[int] = None

    # canonical identifiers (optional)
    chapter_number: Optional[int] = None
    part: Optional[int] = None

    # availability info (optional)
    unlock_on: Optional[str] = None

    created_at: str
    updated_at: str

    has_raw: bool = False
    pipeline: Dict[str, Any] = Field(default_factory=dict)


class CreateBookRequest(BaseModel):
    title: str
    metadata: Dict[str, Any] = Field(default_factory=dict)
    source: Dict[str, Any] = Field(default_factory=dict)


class CreateChapterRequest(BaseModel):
    title: str
    volume_number: Optional[int] = None
    order: Optional[int] = None
    chapter_number: Optional[int] = None
    part: Optional[int] = None
    unlock_on: Optional[str] = None
    raw_text: Optional[str] = None


class UpdateRawRequest(BaseModel):
    raw_text: str


class ManualIndexImportResponse(BaseModel):
    book_id: str
    created_chapters: int
