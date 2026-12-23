import json
import uuid
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select
from app.db.postgres import get_session
from app.models.sql_models import ChatSession, ChatMessage, Paper
from app.models.schemas import ChatMessageRequest, ChatMessageResponse
from app.services.graph_rag import graph_rag_engine

router = APIRouter(prefix="/api/chat", tags=["chat"])


@router.post("/session")
def create_session(title: str = "Research Session", session: Session = Depends(get_session)):
    uid = f"session_{uuid.uuid4().hex[:10]}"
    chat_session = ChatSession(session_uid=uid, title=title)
    session.add(chat_session)
    session.commit()
    return {"session_uid": uid, "title": title}


@router.get("/sessions")
def list_sessions(session: Session = Depends(get_session)):
    sessions = session.exec(select(ChatSession).order_by(ChatSession.created_at.desc())).all()
    return sessions


@router.get("/history/{session_uid}")
def get_history(session_uid: str, session: Session = Depends(get_session)):
    messages = session.exec(
        select(ChatMessage)
        .where(ChatMessage.session_uid == session_uid)
        .order_by(ChatMessage.created_at.asc())
    ).all()
    return messages


@router.post("/message", response_model=ChatMessageResponse)
def send_message(req: ChatMessageRequest, session: Session = Depends(get_session)):
    user_msg = ChatMessage(
        session_uid=req.session_uid,
        role="user",
        content=req.message,
    )
    session.add(user_msg)
    session.commit()

    allowed_paper_uids: list[str] | None = None
    if req.library_uid:
        lib_papers = session.exec(
            select(Paper).where(Paper.library_uid == req.library_uid, Paper.status == "indexed")
        ).all()
        allowed_paper_uids = [p.paper_uid for p in lib_papers]

    rag_result = graph_rag_engine.query(
        question=req.message,
        paper_uid=req.paper_uid,
        allowed_paper_uids=allowed_paper_uids,
    )

    answer_text = rag_result["answer"]
    subgraph = rag_result["subgraph"]
    citations = rag_result["citations"]

    assistant_msg = ChatMessage(
        session_uid=req.session_uid,
        role="assistant",
        content=answer_text,
        subgraph_json=json.dumps(subgraph),
        citations_json=json.dumps(citations),
    )
    session.add(assistant_msg)
    session.commit()

    return ChatMessageResponse(
        role="assistant",
        content=answer_text,
        subgraph=subgraph,
        citations=citations,
        created_at=datetime.now(timezone.utc),
    )
