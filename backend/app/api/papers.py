import os
import shutil
import uuid
from pathlib import Path
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, BackgroundTasks
from sqlmodel import Session, select
from app.db.postgres import get_session
from app.db.kuzu_client import get_kuzu_client
from app.db.qdrant_client import delete_paper_vectors
from app.models.sql_models import Library, Paper, IngestionJob
from app.models.schemas import PaperResponse, IngestionStatusResponse
from app.config import settings
from app.services.pdf_parser import PDFParser
from app.services.extractor import graph_extractor

router = APIRouter(prefix="/api/papers", tags=["papers"])
pdf_parser = PDFParser()


def _run_ingestion_background(paper_uid: str, file_path: str):
    from app.db.postgres import engine
    with Session(engine) as session:
        job = session.exec(select(IngestionJob).where(IngestionJob.paper_uid == paper_uid)).first()
        paper = session.exec(select(Paper).where(Paper.paper_uid == paper_uid)).first()

        if not job or not paper:
            return

        try:
            job.status = "processing"
            job.current_step = "parsing_pdf"
            job.progress = 20
            session.add(job)
            session.commit()

            parsed = pdf_parser.parse_pdf(file_path, paper_uid)
            paper.title = parsed.title or paper.title
            paper.abstract = parsed.abstract
            paper.total_pages = parsed.total_pages
            session.add(paper)
            session.commit()

            job.current_step = "extracting_and_indexing_graph"
            job.progress = 60
            session.add(job)
            session.commit()

            stats = graph_extractor.process_and_index_paper(paper_uid, parsed)

            paper.total_chunks = stats["total_chunks"]
            paper.total_entities = stats["total_entities"]
            paper.status = "indexed"

            job.status = "completed"
            job.current_step = "done"
            job.progress = 100
            session.add(paper)
            session.add(job)
            session.commit()

        except Exception as e:
            paper.status = "failed"
            paper.error_message = str(e)
            job.status = "failed"
            job.detail = str(e)
            session.add(paper)
            session.add(job)
            session.commit()


@router.post("/upload", response_model=IngestionStatusResponse)
async def upload_paper(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    library_uid: str = Form("lib_default"),
    session: Session = Depends(get_session),
):
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported.")

    lib = session.exec(select(Library).where(Library.library_uid == library_uid)).first()
    if not lib:
        raise HTTPException(status_code=404, detail="Target library not found")

    paper_uid = f"paper_{uuid.uuid4().hex[:12]}"
    upload_dir = settings.upload_path
    save_path = upload_dir / f"{paper_uid}_{file.filename}"

    with open(save_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    file_size = os.path.getsize(save_path)

    paper = Paper(
        paper_uid=paper_uid,
        library_uid=library_uid,
        title=file.filename.replace(".pdf", ""),
        file_path=str(save_path),
        file_size=file_size,
        status="processing",
    )
    job = IngestionJob(
        paper_uid=paper_uid,
        status="processing",
        current_step="uploaded",
        progress=10,
    )

    session.add(paper)
    session.add(job)
    session.commit()

    background_tasks.add_task(_run_ingestion_background, paper_uid, str(save_path))

    return IngestionStatusResponse(
        paper_uid=paper_uid,
        status="processing",
        current_step="uploaded",
        progress=10,
    )


@router.get("", response_model=list[PaperResponse])
def list_papers(library_uid: Optional[str] = None, session: Session = Depends(get_session)):
    stmt = select(Paper)
    if library_uid:
        stmt = stmt.where(Paper.library_uid == library_uid)
    papers = session.exec(stmt.order_by(Paper.created_at.desc())).all()
    return papers


@router.get("/{paper_uid}/status", response_model=IngestionStatusResponse)
def get_paper_status(paper_uid: str, session: Session = Depends(get_session)):
    job = session.exec(select(IngestionJob).where(IngestionJob.paper_uid == paper_uid)).first()
    if not job:
        raise HTTPException(status_code=404, detail="Ingestion job not found")
    return IngestionStatusResponse(
        paper_uid=job.paper_uid,
        status=job.status,
        current_step=job.current_step,
        progress=job.progress,
        detail=job.detail,
    )


@router.delete("/{paper_uid}")
def delete_paper(paper_uid: str, session: Session = Depends(get_session)):
    paper = session.exec(select(Paper).where(Paper.paper_uid == paper_uid)).first()
    if not paper:
        raise HTTPException(status_code=404, detail="Paper not found in library")

    get_kuzu_client().delete_paper(paper_uid)
    delete_paper_vectors(paper_uid)

    if paper.file_path:
        try:
            p = Path(paper.file_path)
            if p.exists() and p.is_file():
                p.unlink()
        except Exception:
            pass

    jobs = session.exec(select(IngestionJob).where(IngestionJob.paper_uid == paper_uid)).all()
    for job in jobs:
        session.delete(job)

    session.delete(paper)
    session.commit()
    return {"deleted": True, "paper_uid": paper_uid}
