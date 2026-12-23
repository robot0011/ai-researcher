from datetime import datetime, timezone
from typing import Optional
from sqlmodel import Field, SQLModel


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Library(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    library_uid: str = Field(unique=True, index=True)
    name: str = Field(index=True)
    description: str = Field(default="")
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class Paper(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    paper_uid: str = Field(unique=True, index=True)
    library_uid: str = Field(default="lib_default", index=True)
    title: str = Field(index=True)
    authors: str = Field(default="")
    abstract: str = Field(default="")
    year: Optional[int] = Field(default=None)
    doi: Optional[str] = Field(default=None)
    arxiv_id: Optional[str] = Field(default=None)
    file_path: str
    file_size: int = Field(default=0)
    total_pages: int = Field(default=0)
    total_chunks: int = Field(default=0)
    total_entities: int = Field(default=0)
    status: str = Field(default="pending", index=True)
    error_message: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class IngestionJob(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    paper_uid: str = Field(index=True)
    status: str = Field(default="queued", index=True)
    current_step: str = Field(default="queued")
    progress: int = Field(default=0)
    detail: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class ChatSession(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    session_uid: str = Field(unique=True, index=True)
    title: str = Field(default="Research Discussion")
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class ChatMessage(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    session_uid: str = Field(index=True)
    role: str
    content: str
    subgraph_json: Optional[str] = Field(default=None)
    citations_json: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=utcnow)
