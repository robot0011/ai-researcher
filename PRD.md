# PRD.md - Product Requirements Document

## 1. Executive Summary

**Product Name**: AI Researcher (Autonomous Multi-Layer GraphRAG & Literature Studio)  
**Objective**: Build an autonomous AI research assistant capable of systematic literature discovery, multi-hop knowledge graph reasoning, and automated drafting of peer-review-quality scientific papers in LaTeX format with BibTeX citations.

---

## 2. Problem Statement

1. **Information Fragmentation**: Scientific literature is scattered across thousands of preprints. Researchers spend dozens of hours reading PDFs and aggregating methodologies manually.
2. **Failure of Flat-Token RAG**: Traditional RAG splits documents into arbitrary token chunks. It loses hierarchical context (Document $\rightarrow$ Section $\rightarrow$ Paragraph) and cannot resolve multi-hop relationships (*"Which papers benchmarked Model X on Dataset Y and reported improvements on Metric Z?"*).
3. **Drafting Friction**: Writing related work and methodology sections requires maintaining consistent citation keys, formulating mathematical definitions, and formatting valid LaTeX/BibTeX templates.

---

## 3. Target Personas

- **Academic Researchers & PhD Students**: Looking to conduct rapid, comprehensive literature reviews and map out state-of-the-art methodology spaces.
- **AI/ML Engineers**: Investigating specific architectural trade-offs, benchmark results, and implementation caveats.
- **Science Writers**: Needing evidence-grounded synthesis with direct page-level citations to prevent AI hallucinations.

---

## 4. Key Functional Requirements

### FR-1: Hierarchical Document Ingestion
- Extract PDF text, structure, and metadata using layout-aware parsing (`pymupdf`).
- Classify sections automatically: Abstract, Introduction, Related Work, Methodology, Experiments, Results, Discussion, References.
- Preserve chunk hierarchy: `PaperNode` $\rightarrow$ `SectionNode` $\rightarrow$ `ChunkNode`.

### FR-2: Multi-Layer Knowledge Graph Construction
- Extract fine-grained semantic entities and relations using structured LLM output:
  * Concepts & Ontologies (`ConceptNode`, `PROPOSES_CONCEPT`, `RELATES_TO`).
  * Claims & Empirical Findings (`FindingNode`, `EXTRACTED_FINDING`).
  * Benchmarking Contexts (`DatasetNode`, `MetricNode`, `EVALUATES_ON`, `REPORTS_METRIC`).
- Store property graphs in **KùzuDB** with openCypher query capabilities.

### FR-3: Hybrid Vector & Graph Retrieval (GraphRAG)
- Embed text chunks into **Qdrant** vector database (768-dim embeddings).
- Execute dual retrieval:
  1. Dense vector similarity search on text chunks.
  2. 1–2 hop subgraph expansion around retrieved papers and concepts.
- Synthesize answers grounded with exact page citations and subgraph visualizations.

### FR-4: Autonomous Research Agent Loop (LangGraph)
- Accept high-level research topics or hypotheses from the user.
- Execute an autonomous cyclical workflow:
  1. **Literature Discovery**: Query ArXiv API, retrieve metadata, download PDFs automatically.
  2. **Ingestion**: Parse and populate KùzuDB and Qdrant in the background.
  3. **Reasoning & Gap Analysis**: Traverse the graph across papers to find methodology overlaps, contradictions, and open research gaps.
  4. **LaTeX Paper Drafting**: Generate a complete IEEE conference format LaTeX document (`.tex`) and matching BibTeX file (`references.bib`).

### FR-5: Interactive Research & LaTeX Studio UI
- **Dual Mode Interface**:
  * Mode A: *Autonomous LaTeX Studio* (Topic input, real-time agent execution logs, paper preview, LaTeX/BibTeX code editors, and file downloaders).
  * Mode B: *Interactive Graph & Chat* (Visual knowledge graph canvas, paper repository manager, grounded Q&A chat).
- **Interactive Multi-Layer Graph Canvas**:
  * Visual node clustering by layer (Paper: Indigo, Concept: Cyan, Finding: Emerald, Dataset: Amber).
  * Zoom, pan, layer filter toggles, and node inspection inspector.

---

## 5. Non-Functional Requirements

- **Local Zero-Docker Resilience**: The system must run locally without requiring Docker Desktop, falling back to SQLite, local Qdrant disk, and embedded KùzuDB.
- **Hot-Reload Performance**: Changes to React components or FastAPI Python code must reload within sub-seconds (`Vite HMR` + `Uvicorn WatchFiles`).
- **Citation Integrity (Anti-Hallucination)**: Any claim synthesized in the paper draft must correspond to an actual retrieved chunk or graph finding.
- **Cross-Platform Compatibility**: Must run natively on Windows 10/11, macOS, and Linux.

---

## 6. Out of Scope (Current Milestones)

- User authentication, multi-tenant RBAC, and subscription billing.
- Cloud deployment and managed Kubernetes clusters.
- Live PDF compilation via server-side pdflatex (users download `.tex` and `.bib` to compile in Overleaf or local TeX Live).
