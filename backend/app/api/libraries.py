import uuid
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select
from app.db.postgres import get_session
from app.db.kuzu_client import get_kuzu_client
from app.db.qdrant_client import delete_paper_vectors
from app.models.sql_models import Library, Paper, IngestionJob
from app.models.schemas import LibraryCreateRequest, LibraryResponse

router = APIRouter(prefix="/api/libraries", tags=["libraries"])


@router.get("", response_model=list[LibraryResponse])
def list_libraries(session: Session = Depends(get_session)):
    libs = session.exec(select(Library).order_by(Library.created_at.asc())).all()
    papers = session.exec(select(Paper)).all()
    counts: dict[str, int] = {}
    for p in papers:
        counts[p.library_uid] = counts.get(p.library_uid, 0) + 1

    return [
        LibraryResponse(
            id=lib.id,
            library_uid=lib.library_uid,
            name=lib.name,
            description=lib.description,
            paper_count=counts.get(lib.library_uid, 0),
            created_at=lib.created_at,
        )
        for lib in libs
    ]


@router.post("", response_model=LibraryResponse)
def create_library(req: LibraryCreateRequest, session: Session = Depends(get_session)):
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Library name cannot be empty")

    uid = f"lib_{uuid.uuid4().hex[:10]}"
    lib = Library(library_uid=uid, name=name, description=req.description.strip())
    session.add(lib)
    session.commit()
    session.refresh(lib)

    return LibraryResponse(
        id=lib.id,
        library_uid=lib.library_uid,
        name=lib.name,
        description=lib.description,
        paper_count=0,
        created_at=lib.created_at,
    )


@router.delete("/{library_uid}")
def delete_library(library_uid: str, session: Session = Depends(get_session)):
    if library_uid == "lib_default":
        raise HTTPException(status_code=400, detail="Default General Library cannot be deleted")

    lib = session.exec(select(Library).where(Library.library_uid == library_uid)).first()
    if not lib:
        raise HTTPException(status_code=404, detail="Library not found")

    papers = session.exec(select(Paper).where(Paper.library_uid == library_uid)).all()
    kuzu = get_kuzu_client()

    for paper in papers:
        kuzu.delete_paper(paper.paper_uid)
        delete_paper_vectors(paper.paper_uid)
        if paper.file_path:
            try:
                p = Path(paper.file_path)
                if p.exists() and p.is_file():
                    p.unlink()
            except Exception:
                pass
        jobs = session.exec(select(IngestionJob).where(IngestionJob.paper_uid == paper.paper_uid)).all()
        for job in jobs:
            session.delete(job)
        session.delete(paper)

    session.delete(lib)
    session.commit()
    return {"deleted": True, "library_uid": library_uid, "deleted_papers": len(papers)}
