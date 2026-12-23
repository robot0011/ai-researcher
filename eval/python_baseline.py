"""Records what the Python backend retrieves, for comparison. Remove together with backend/."""
import json
import os
import sys
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
work = Path(tempfile.mkdtemp())
os.environ.update(
    DATABASE_URL=f"sqlite:///{(work / 't.db').as_posix()}",
    QDRANT_PORT="1",
    QDRANT_PATH=str(work / "qdrant"),
    KUZU_DATABASE_PATH=str(work / "graph.kuzu"),
)
os.chdir(root / "backend")
sys.path.insert(0, str(root / "backend"))

import pymupdf  # noqa: E402
from app.db.kuzu_client import close_kuzu_client, get_kuzu_client  # noqa: E402
from app.db.qdrant_client import close_qdrant_client, init_qdrant  # noqa: E402
from app.services.extractor import graph_extractor  # noqa: E402
from app.services.graph_rag import graph_rag_engine  # noqa: E402
from app.services.llm import llm_service  # noqa: E402
from app.services.pdf_parser import PDFParser  # noqa: E402


def squash(text):
    return "".join(c for c in text.lower() if c.isalnum() or c in "%@")


questions = json.loads((root / "eval/dataset.json").read_text(encoding="utf-8"))
papers = {p.name.split("_")[0]: p for p in (root / "sample_papers").glob("*.pdf")}
pages = {uid: [squash(p.get_text()) for p in pymupdf.open(path)] for uid, path in papers.items()}
for q in questions:
    for e in q["evidence"]:
        assert squash(e["quote"]) in pages[q["paper"]][e["page"] - 1], f"{q['id']}: quote is not on page {e['page']}"

init_qdrant()
get_kuzu_client().init_schema()
for uid, path in papers.items():
    parsed = PDFParser().parse_pdf(str(path), uid)
    graph_extractor._index_chunks_and_sections(uid, parsed, llm_service.get_embeddings([c.text for c in parsed.chunks]))


def simplify(chunks):
    return [{"paper": c["paper_uid"], "page": c["page_number"], "text": c["text"]} for c in chunks]


question_vectors = dict(zip([q["question"] for q in questions], llm_service.get_embeddings([q["question"] for q in questions])))
llm_service.get_embedding = question_vectors.__getitem__

runs = {"python vector only": {}, "python with rerank": {}}
for q in questions:
    found = graph_rag_engine._retrieve_vector_chunks(q["question"], None, list(papers), 15)
    assert found, f"{q['id']}: nothing retrieved"
    runs["python vector only"][q["id"]] = simplify(found[:5])
    runs["python with rerank"][q["id"]] = simplify(graph_rag_engine._rerank_chunks(q["question"], found, top_k=5))

close_qdrant_client()
close_kuzu_client()
(root / "eval/results/python.json").write_text(json.dumps(runs, ensure_ascii=False, indent=1), encoding="utf-8")
