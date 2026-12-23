from datetime import datetime
from typing import Any, Optional
from pydantic import BaseModel


class LibraryCreateRequest(BaseModel):
    name: str
    description: str = ""


class LibraryResponse(BaseModel):
    id: int
    library_uid: str
    name: str
    description: str
    paper_count: int = 0
    created_at: datetime


class PaperResponse(BaseModel):
    id: int
    paper_uid: str
    library_uid: str
    title: str
    authors: str
    abstract: str
    year: Optional[int] = None
    doi: Optional[str] = None
    arxiv_id: Optional[str] = None
    total_pages: int
    total_chunks: int
    total_entities: int
    status: str
    error_message: Optional[str] = None
    created_at: datetime


class IngestionStatusResponse(BaseModel):
    paper_uid: str
    status: str
    current_step: str
    progress: int
    detail: Optional[str] = None


class ChatMessageRequest(BaseModel):
    session_uid: str
    message: str
    paper_uid: Optional[str] = None
    library_uid: Optional[str] = None


class ChatMessageResponse(BaseModel):
    role: str
    content: str
    subgraph: Optional[dict[str, Any]] = None
    citations: Optional[list[dict[str, Any]]] = None
    created_at: datetime


class SubgraphResponse(BaseModel):
    nodes: list[dict[str, Any]]
    edges: list[dict[str, Any]]
