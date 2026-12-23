from typing import Optional
from fastapi import APIRouter, Depends
from sqlmodel import Session, select
from app.db.kuzu_client import get_kuzu_client
from app.db.qdrant_client import delete_paper_vectors
from app.db.postgres import get_session
from app.models.sql_models import Paper, IngestionJob
from app.models.schemas import SubgraphResponse

router = APIRouter(prefix="/api/graph", tags=["graph"])


@router.get("", response_model=SubgraphResponse)
def get_graph(
    paper_uid: Optional[str] = None,
    library_uid: Optional[str] = None,
    limit: int = 150,
    session: Session = Depends(get_session),
):
    kuzu = get_kuzu_client()
    if paper_uid:
        data = kuzu.get_subgraph(paper_uid=paper_uid, limit=limit)
        return SubgraphResponse(nodes=data.get("nodes", []), edges=data.get("edges", []))

    if library_uid:
        papers = session.exec(select(Paper).where(Paper.library_uid == library_uid)).all()
        paper_uids = [p.paper_uid for p in papers]
        if not paper_uids:
            return SubgraphResponse(nodes=[], edges=[])
        from app.services.graph_rag import graph_rag_engine
        data = graph_rag_engine._retrieve_subgraph(paper_uids, limit=limit)
        return SubgraphResponse(nodes=data.get("nodes", []), edges=data.get("edges", []))

    data = kuzu.get_subgraph(paper_uid=None, limit=limit)
    return SubgraphResponse(nodes=data.get("nodes", []), edges=data.get("edges", []))


@router.delete("/paper/{paper_uid}")
def delete_paper_from_graph(paper_uid: str, session: Session = Depends(get_session)):
    get_kuzu_client().delete_paper(paper_uid)
    delete_paper_vectors(paper_uid)

    paper = session.exec(select(Paper).where(Paper.paper_uid == paper_uid)).first()
    if paper:
        jobs = session.exec(select(IngestionJob).where(IngestionJob.paper_uid == paper_uid)).all()
        for job in jobs:
            session.delete(job)
        session.delete(paper)
        session.commit()

    return {"deleted": True, "paper_uid": paper_uid}


@router.post("/prune-orphans")
def prune_orphan_graph_nodes(session: Session = Depends(get_session)):
    papers = session.exec(select(Paper)).all()
    valid_uids = {p.paper_uid for p in papers}
    removed = get_kuzu_client().prune_orphan_papers(valid_uids)
    for uid in removed:
        delete_paper_vectors(uid)
    return {"removed_count": len(removed), "removed_uids": removed}
