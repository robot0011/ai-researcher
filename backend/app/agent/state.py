from typing import TypedDict, Optional, Any


class DiscoveredPaper(TypedDict, total=False):
    arxiv_id: str
    title: str
    authors: list[str]
    summary: str
    published: str
    pdf_url: str
    local_path: Optional[str]
    paper_uid: Optional[str]


class LaTeXSection(TypedDict):
    heading: str
    content: str


class GeneratedPaper(TypedDict, total=False):
    title: str
    abstract: str
    sections: list[LaTeXSection]
    full_latex: str
    bibtex: str


class ResearchState(TypedDict, total=False):
    topic: str
    max_papers: int
    search_queries: list[str]
    discovered_papers: list[DiscoveredPaper]
    indexed_paper_uids: list[str]
    graph_evidence: dict[str, Any]
    synthesis_analysis: str
    latex_draft: GeneratedPaper
    review_score: float
    review_comments: str
    status: str
    logs: list[str]
