import os
import uuid
from typing import Optional
import arxiv
from fastapi import APIRouter, BackgroundTasks, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel
from sqlmodel import Session, select
from app.config import settings
from app.db.postgres import engine
from app.models.sql_models import Paper, IngestionJob
from app.services.llm import LLMError, llm_service
from app.services.pdf_parser import PDFParser
from app.services.extractor import graph_extractor
from app.agent.nodes.reasoner import research_reasoner_node
from app.agent.nodes.latex_writer import latex_writer_node
from app.agent.state import ResearchState, DiscoveredPaper
import httpx

router = APIRouter(prefix="/api/research", tags=["research"])

_active_research_runs: dict[str, dict] = {}
pdf_parser = PDFParser()


class DiscoverRequest(BaseModel):
    topic: str
    limit: int = 15


class IngestAndDraftRequest(BaseModel):
    topic: str
    selected_papers: list[dict]
    library_uid: str = "lib_default"


class ResearchStatusResponse(BaseModel):
    run_id: str
    topic: str
    status: str
    progress: int
    logs: list[str]
    discovered_papers: list[dict]
    latex_draft: Optional[dict] = None


@router.post("/discover")
def discover_literature(req: DiscoverRequest):
    topic = req.topic.strip()
    if not topic:
        raise HTTPException(status_code=400, detail="Topic cannot be empty")

    query_prompt = (
        f"Generate 2 effective ArXiv keyword search queries for this scientific topic:\n{topic}\n\n"
        "Return valid JSON:\n"
        "{\"queries\": [\"query 1\", \"query 2\"]}"
    )
    try:
        queries = llm_service.generate_json(query_prompt).get("queries")
    except LLMError as e:
        print(f"[Discovery] Searching with the topic as written: {e}")
        queries = None
    if not queries:
        queries = [topic]

    client = arxiv.Client()
    discovered = []
    seen_ids = set()

    for q in queries[:2]:
        try:
            search = arxiv.Search(
                query=q,
                max_results=req.limit,
                sort_by=arxiv.SortCriterion.Relevance,
            )
            for r in client.results(search):
                aid = r.entry_id.split("/")[-1]
                if aid not in seen_ids:
                    seen_ids.add(aid)
                    discovered.append({
                        "arxiv_id": aid,
                        "title": r.title.replace("\n", " "),
                        "authors": [a.name for a in r.authors],
                        "summary": r.summary.replace("\n", " "),
                        "published": r.published.strftime("%Y-%m-%d") if r.published else "2026",
                        "pdf_url": r.pdf_url,
                    })
                    if len(discovered) >= req.limit:
                        break
        except Exception:
            pass

        if len(discovered) >= req.limit:
            break

    return {
        "topic": topic,
        "total_found": len(discovered),
        "queries": queries,
        "papers": discovered,
    }


def _background_selective_ingest(run_id: str, topic: str, selected_papers: list[dict], library_uid: str = "lib_default"):
    upload_dir = settings.upload_path
    http_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AI-Researcher/1.0"}
    indexed_uids = []

    try:
        _active_research_runs[run_id]["status"] = "ingesting"
        _active_research_runs[run_id]["progress"] = 20

        if not llm_service.is_configured():
            raise LLMError(f"No API key is configured for LLM provider '{llm_service.provider}'.")

        _active_research_runs[run_id]["logs"].append(
            f"[AI Engine] Active: {settings.OPENROUTER_MODEL} & {settings.OPENROUTER_REASONING_MODEL}"
        )

        _active_research_runs[run_id]["logs"].append(
            f"[Agent] Starting ingestion of {len(selected_papers)} user-selected papers"
        )

        for paper in selected_papers:
            aid = paper["arxiv_id"]
            p_uid = f"paper_arxiv_{aid.replace('.', '_')}"
            dest_filename = f"{p_uid}.pdf"
            dest_path = upload_dir / dest_filename

            if not dest_path.exists():
                _active_research_runs[run_id]["logs"].append(f"[Ingestion] Downloading ArXiv PDF: {paper['title'][:50]}...")
                resp = httpx.get(paper["pdf_url"], headers=http_headers, follow_redirects=True, timeout=35.0)
                if resp.status_code == 200 and resp.content.startswith(b"%PDF"):
                    with open(dest_path, "wb") as f:
                        f.write(resp.content)

            if dest_path.exists():
                paper["local_path"] = str(dest_path)
                paper["paper_uid"] = p_uid

                _active_research_runs[run_id]["logs"].append(f"[Ingestion] Extracting multi-layer graph for '{paper['title'][:45]}'...")
                parsed = pdf_parser.parse_pdf(str(dest_path), p_uid)
                parsed.title = paper["title"]
                parsed.authors = paper["authors"]
                parsed.abstract = paper["summary"]

                stats = graph_extractor.process_and_index_paper(p_uid, parsed)

                with Session(engine) as db:
                    existing_paper = db.exec(select(Paper).where(Paper.paper_uid == p_uid)).first()
                    authors_str = ", ".join(paper.get("authors", [])[:5])
                    file_size = os.path.getsize(dest_path)
                    if existing_paper:
                        existing_paper.library_uid = library_uid
                        existing_paper.title = parsed.title
                        existing_paper.authors = authors_str
                        existing_paper.abstract = parsed.abstract
                        existing_paper.arxiv_id = aid
                        existing_paper.file_path = str(dest_path)
                        existing_paper.file_size = file_size
                        existing_paper.total_pages = parsed.total_pages
                        existing_paper.total_chunks = stats["total_chunks"]
                        existing_paper.total_entities = stats["total_entities"]
                        existing_paper.status = "indexed"
                        db.add(existing_paper)
                    else:
                        db.add(
                            Paper(
                                paper_uid=p_uid,
                                library_uid=library_uid,
                                title=parsed.title,
                                authors=authors_str,
                                abstract=parsed.abstract,
                                arxiv_id=aid,
                                file_path=str(dest_path),
                                file_size=file_size,
                                total_pages=parsed.total_pages,
                                total_chunks=stats["total_chunks"],
                                total_entities=stats["total_entities"],
                                status="indexed",
                            )
                        )
                    db.commit()

                if p_uid not in indexed_uids:
                    indexed_uids.append(p_uid)

        _active_research_runs[run_id]["progress"] = 60
        _active_research_runs[run_id]["status"] = "reasoning"
        _active_research_runs[run_id]["logs"].append(f"[Reasoner] Traversal across {len(indexed_uids)} curated papers in KùzuDB")

        state: ResearchState = {
            "topic": topic,
            "max_papers": len(selected_papers),
            "search_queries": [],
            "discovered_papers": selected_papers,
            "indexed_paper_uids": indexed_uids,
            "graph_evidence": {"nodes": [], "edges": []},
            "synthesis_analysis": "",
            "latex_draft": {},
            "review_score": 1.0,
            "review_comments": "",
            "status": "reasoning",
            "logs": _active_research_runs[run_id]["logs"],
        }

        reasoning_res = research_reasoner_node(state)
        state.update(reasoning_res)

        _active_research_runs[run_id]["progress"] = 80
        _active_research_runs[run_id]["status"] = "drafting"
        _active_research_runs[run_id]["logs"].append("[LaTeX Writer] Drafting IEEE publication-ready LaTeX paper and BibTeX")

        drafting_res = latex_writer_node(state)
        state.update(drafting_res)

        _active_research_runs[run_id]["status"] = "completed"
        _active_research_runs[run_id]["progress"] = 100
        _active_research_runs[run_id]["logs"] = state.get("logs", [])
        _active_research_runs[run_id]["latex_draft"] = state.get("latex_draft", {})
    except Exception as e:
        _active_research_runs[run_id]["status"] = "failed"
        _active_research_runs[run_id]["logs"].append(f"[Agent] Error: {str(e)}")


@router.post("/ingest-and-draft", response_model=ResearchStatusResponse)
def ingest_and_draft(req: IngestAndDraftRequest, background_tasks: BackgroundTasks):
    if not req.selected_papers:
        raise HTTPException(status_code=400, detail="At least one paper must be selected")

    run_id = f"run_{uuid.uuid4().hex[:10]}"
    _active_research_runs[run_id] = {
        "run_id": run_id,
        "topic": req.topic,
        "status": "queued",
        "progress": 10,
        "logs": [f"[System] Ingestion & drafting initiated for {len(req.selected_papers)} selected papers on '{req.topic}'"],
        "discovered_papers": req.selected_papers,
        "latex_draft": None,
    }

    background_tasks.add_task(_background_selective_ingest, run_id, req.topic, req.selected_papers, req.library_uid)

    return ResearchStatusResponse(
        run_id=run_id,
        topic=req.topic,
        status="queued",
        progress=10,
        logs=_active_research_runs[run_id]["logs"],
        discovered_papers=req.selected_papers,
        latex_draft=None,
    )


@router.get("/status/{run_id}", response_model=ResearchStatusResponse)
def get_research_status(run_id: str):
    if run_id not in _active_research_runs:
        raise HTTPException(status_code=404, detail="Research run not found")
    data = _active_research_runs[run_id]
    return ResearchStatusResponse(
        run_id=data["run_id"],
        topic=data["topic"],
        status=data["status"],
        progress=data["progress"],
        logs=data["logs"],
        discovered_papers=data.get("discovered_papers", []),
        latex_draft=data.get("latex_draft"),
    )


@router.get("/download/{run_id}/tex")
def download_tex(run_id: str):
    if run_id not in _active_research_runs:
        raise HTTPException(status_code=404, detail="Research run not found")
    draft = _active_research_runs[run_id].get("latex_draft") or {}
    tex = draft.get("full_latex")
    if not tex:
        raise HTTPException(status_code=400, detail="LaTeX paper not generated yet")

    return PlainTextResponse(
        content=tex,
        media_type="text/x-tex",
        headers={"Content-Disposition": f"attachment; filename=paper_{run_id}.tex"},
    )


@router.get("/download/{run_id}/bib")
def download_bib(run_id: str):
    if run_id not in _active_research_runs:
        raise HTTPException(status_code=404, detail="Research run not found")
    draft = _active_research_runs[run_id].get("latex_draft") or {}
    bib = draft.get("bibtex")
    if not bib:
        raise HTTPException(status_code=400, detail="BibTeX references not generated yet")

    return PlainTextResponse(
        content=bib,
        media_type="text/plain",
        headers={"Content-Disposition": f"attachment; filename=references_{run_id}.bib"},
    )
