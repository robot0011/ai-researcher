import re
import uuid
from pathlib import Path
from app.config import settings
from app.services.llm import LLMResponseError, llm_service
from app.agent.state import ResearchState, GeneratedPaper, LaTeXSection


class LatexWriterNode:
    def __init__(self):
        pass

    def __call__(self, state: ResearchState) -> dict:
        topic = state.get("topic", "")
        papers = state.get("discovered_papers", [])
        synthesis = state.get("synthesis_analysis", "")
        logs = list(state.get("logs", []))

        logs.append("[LaTeX Writer] Formulating BibTeX citation keys and references")

        bib_entries: list[str] = []
        citation_keys: list[dict[str, str]] = []

        for p in papers:
            title = p.get("title", "Untitled")
            authors = p.get("authors", ["Anonymous"])
            first_author = authors[0].split()[-1].lower() if authors else "author"
            first_author = re.sub(r"[^a-z]", "", first_author) or "author"
            year = p.get("published", "2026")[:4]
            first_word = re.sub(r"[^a-z]", "", title.split()[0].lower()) if title.split() else "paper"
            cite_key = f"{first_author}{year}{first_word}"

            citation_keys.append({"key": cite_key, "title": title, "authors": authors, "year": year})

            bib_entry = (
                f"@article{{{cite_key},\n"
                f"  author    = {{{' and '.join(authors)}}},\n"
                f"  title     = {{{{{title}}}}},\n"
                f"  journal   = {{arXiv preprint arXiv:{p.get('arxiv_id', '2600.00000')}}},\n"
                f"  year      = {{{year}}}\n"
                f"}}"
            )
            bib_entries.append(bib_entry)

        full_bibtex = "\n\n".join(bib_entries)

        logs.append("[LaTeX Writer] Generating peer-reviewed quality LaTeX sections")

        citations_guide = "\n".join([f"- \\cite{{{c['key']}}}: {c['title']} by {', '.join(c['authors'][:2])}" for c in citation_keys])

        prompt = (
            f"You are a Senior Academic Researcher writing a breakthrough scientific paper on: '{topic}'.\n\n"
            f"Synthesis & Gap Analysis:\n{synthesis}\n\n"
            f"Available Citation Keys:\n{citations_guide}\n\n"
            "Draft a comprehensive, publication-ready research paper in LaTeX format. "
            "Write standard valid LaTeX for the following sections:\n"
            "1. Abstract\n"
            "2. Introduction (context, motivation, challenges, key contributions)\n"
            "3. Related Work (categorize existing papers and cite them using \\cite{key})\n"
            "4. Proposed Methodology / Framework (formalize the solution, include equations in $...$ or \\begin{equation})\n"
            "5. Experimental Evaluation Strategy (benchmarks, datasets, proposed metrics)\n"
            "6. Discussion & Limitations\n"
            "7. Conclusion\n\n"
            "Return valid JSON matching this schema:\n"
            "{\n"
            "  \"title\": \"Paper Title in LaTeX\",\n"
            "  \"abstract\": \"Abstract text...\",\n"
            "  \"sections\": [\n"
            "    {\"heading\": \"Introduction\", \"content\": \"LaTeX body with \\\\cite{}...\"},\n"
            "    {\"heading\": \"Related Work\", \"content\": \"...\"},\n"
            "    {\"heading\": \"Methodology\", \"content\": \"...\"},\n"
            "    {\"heading\": \"Experimental Evaluation\", \"content\": \"...\"},\n"
            "    {\"heading\": \"Discussion and Limitations\", \"content\": \"...\"},\n"
            "    {\"heading\": \"Conclusion\", \"content\": \"...\"}\n"
            "  ]\n"
            "}"
        )

        system_instruction = (
            "You write authentic, high-impact scientific LaTeX papers suitable for venues like NeurIPS, ICML, or ACL. "
            "Ensure citations correspond exactly to the provided keys. Format mathematical notation rigorously."
        )

        data = llm_service.generate_json(prompt, system_instruction)

        missing = [key for key in ("title", "abstract", "sections") if not data.get(key)]
        if missing:
            raise LLMResponseError(f"The paper draft is incomplete. Missing: {', '.join(missing)}.")

        paper_title = data["title"]
        paper_abstract = data["abstract"]
        sections_data = data["sections"]

        sections: list[LaTeXSection] = [
            {"heading": s.get("heading", "Section"), "content": s.get("content", "")}
            for s in sections_data
        ]

        body_tex_parts = []
        for s in sections:
            body_tex_parts.append(f"\\section{{{s['heading']}}}\n{s['content']}\n")

        full_body = "\n".join(body_tex_parts)

        full_latex = (
            "\\documentclass[conference]{IEEEtran}\n"
            "\\usepackage[utf8]{inputenc}\n"
            "\\usepackage{amsmath,amssymb,amsfonts}\n"
            "\\usepackage{algorithmic}\n"
            "\\usepackage{graphicx}\n"
            "\\usepackage{textcomp}\n"
            "\\usepackage{xcolor}\n"
            "\\usepackage{cite}\n"
            "\\usepackage{hyperref}\n\n"
            f"\\title{{{paper_title}}}\n\n"
            "\\author{\\IEEEauthorblockN{Autonomous AI Researcher}\n"
            "\\IEEEauthorblockA{\\textit{Center for AI & Graph Intelligence}\\\\Email: researcher@agent.ai}\n"
            "}\n\n"
            "\\begin{document}\n\n"
            "\\maketitle\n\n"
            "\\begin{abstract}\n"
            f"{paper_abstract}\n"
            "\\end{abstract}\n\n"
            "\\begin{IEEEkeywords}\n"
            f"{topic}, Multi-Layer GraphRAG, Knowledge Graphs, Machine Learning, Systematic Review\n"
            "\\end{IEEEkeywords}\n\n"
            f"{full_body}\n\n"
            "\\bibliographystyle{IEEEtran}\n"
            "\\bibliography{references}\n\n"
            "\\end{document}\n"
        )

        run_id = uuid.uuid4().hex[:8]
        out_dir = settings.upload_path
        tex_path = out_dir / f"paper_{run_id}.tex"
        bib_path = out_dir / "references.bib"

        try:
            with open(tex_path, "w", encoding="utf-8") as f:
                f.write(full_latex)
            with open(bib_path, "w", encoding="utf-8") as f:
                f.write(full_bibtex)
            logs.append(f"[LaTeX Writer] Saved compiled paper to {tex_path.name} and references.bib")
        except Exception as e:
            logs.append(f"[LaTeX Writer] File save note: {str(e)}")

        generated: GeneratedPaper = {
            "title": paper_title,
            "abstract": paper_abstract,
            "sections": sections,
            "full_latex": full_latex,
            "bibtex": full_bibtex,
        }

        logs.append("[LaTeX Writer] Scientific paper drafting completed successfully")

        return {
            "latex_draft": generated,
            "status": "paper_generated",
            "logs": logs,
        }


latex_writer_node = LatexWriterNode()
