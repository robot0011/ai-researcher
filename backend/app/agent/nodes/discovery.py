import os
import uuid
from pathlib import Path
import arxiv
import httpx
from app.config import settings
from app.services.llm import LLMError, llm_service
from app.agent.state import ResearchState, DiscoveredPaper
from app.services.pdf_parser import PDFParser
from app.services.extractor import graph_extractor


class ArxivDiscoveryNode:
    def __init__(self):
        self.parser = PDFParser()

    def __call__(self, state: ResearchState) -> dict:
        topic = state.get("topic", "")
        max_papers = state.get("max_papers", 3)
        logs = list(state.get("logs", []))

        logs.append(f"[Discovery] Formulating literature search queries for topic: '{topic}'")

        query_prompt = (
            f"Generate 2 effective ArXiv keyword search queries for this scientific topic:\n{topic}\n\n"
            "Return valid JSON:\n"
            "{\"queries\": [\"query 1\", \"query 2\"]}"
        )
        try:
            queries = llm_service.generate_json(query_prompt).get("queries")
        except LLMError as e:
            logs.append(f"[Discovery] Searching with the topic as written: {e}")
            queries = None
        if not queries:
            queries = [topic]

        discovered: list[DiscoveredPaper] = []
        indexed_uids: list[str] = list(state.get("indexed_paper_uids", []))
        upload_dir = settings.upload_path

        client = arxiv.Client()

        for q in queries[:2]:
            logs.append(f"[Discovery] Searching ArXiv with query: '{q}'")
            try:
                search = arxiv.Search(
                    query=q,
                    max_results=max_papers,
                    sort_by=arxiv.SortCriterion.Relevance,
                )
                results = list(client.results(search))
                for r in results:
                    paper_item: DiscoveredPaper = {
                        "arxiv_id": r.entry_id.split("/")[-1],
                        "title": r.title,
                        "authors": [a.name for a in r.authors],
                        "summary": r.summary,
                        "published": r.published.strftime("%Y-%m-%d") if r.published else "2026",
                        "pdf_url": r.pdf_url,
                    }

                    if any(d.get("arxiv_id") == paper_item["arxiv_id"] for d in discovered):
                        continue

                    discovered.append(paper_item)
                    logs.append(f"[Discovery] Found paper: '{r.title[:60]}...' ({paper_item['arxiv_id']})")

                    if len(discovered) >= max_papers:
                        break
            except Exception as e:
                logs.append(f"[Discovery] ArXiv search error: {str(e)}")

            if len(discovered) >= max_papers:
                break

        http_headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AI-Researcher/1.0"}

        for paper in discovered:
            try:
                p_uid = f"paper_arxiv_{paper['arxiv_id'].replace('.', '_')}"
                dest_filename = f"{p_uid}.pdf"
                dest_path = upload_dir / dest_filename

                if not dest_path.exists():
                    logs.append(f"[Ingestion] Downloading ArXiv PDF: {paper['pdf_url']}")
                    resp = httpx.get(paper["pdf_url"], headers=http_headers, follow_redirects=True, timeout=30.0)
                    if resp.status_code == 200 and resp.content.startswith(b"%PDF"):
                        with open(dest_path, "wb") as f:
                            f.write(resp.content)
                    else:
                        raise RuntimeError(f"HTTP {resp.status_code} or invalid PDF content from ArXiv")

                if dest_path.exists():
                    paper["local_path"] = str(dest_path)
                    paper["paper_uid"] = p_uid

                    logs.append(f"[Ingestion] Extracting sections & multi-layer graph for '{paper['title'][:50]}'")
                    parsed = self.parser.parse_pdf(str(dest_path), p_uid)
                    parsed.title = paper["title"]
                    parsed.authors = paper["authors"]
                    parsed.abstract = paper["summary"]

                    graph_extractor.process_and_index_paper(p_uid, parsed)
                    if p_uid not in indexed_uids:
                        indexed_uids.append(p_uid)
            except Exception as e:
                logs.append(f"[Ingestion] Failed to download/index {paper.get('arxiv_id')}: {str(e)}")

        logs.append(f"[Discovery] Completed. Total papers indexed: {len(indexed_uids)}")

        return {
            "search_queries": queries,
            "discovered_papers": discovered,
            "indexed_paper_uids": indexed_uids,
            "status": "literature_discovered",
            "logs": logs,
        }


arxiv_discovery_node = ArxivDiscoveryNode()
