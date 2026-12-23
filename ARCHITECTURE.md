# ARCHITECTURE.md - System Design & Data Architecture

## 1. System Overview

```text
┌────────────────────────────────────────────────────────────────────────┐
│                        Frontend: Vite + React 18                       │
│    (TanStack Query, HTML5 Canvas Graph, Studio & Chat Dual Modes)      │
└───────────────────────────────────▲────────────────────────────────────┘
                                    │ HTTP REST API (Port 8000)
┌───────────────────────────────────▼────────────────────────────────────┐
│                         Backend: Python FastAPI                        │
│                                                                        │
│  [API Routers]                                                         │
│     - /api/papers    (Upload, list, status)                            │
│     - /api/graph     (Global graph & paper subgraphs)                  │
│     - /api/chat      (Grounded research Q&A with citations)           │
│     - /api/research  (LangGraph autonomous search & LaTeX generator)   │
│                                                                        │
│  [Two-Stage Section-Aware Re-ranking & Retrieval]                      │
│     (Query Intent) ──> (Stage 1: Top 15 Vector) ──> (Stage 2: Re-rank) │
│                                                                        │
│  [Autonomous Agent Workflow - LangGraph]                               │
│     (Discovery Node) ──> (Reasoner Node) ──> (LaTeX Writer Node)      │
│            │                     │                       │             │
│            ▼                     ▼                       ▼             │
│       ArXiv Search         Multi-Hop Traversal      IEEE LaTeX & Bib   │
│                                                                        │
│  [Core Storage Engines]                                                │
│     1. Relational DB: SQLite / PostgreSQL (Metadata, Jobs, Sessions)   │
│     2. Vector DB:     Qdrant (Dense text chunk embeddings, 768-dim)    │
│     3. Graph DB:      KùzuDB (Property graph with openCypher)          │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Storage Engine Division

The architecture deliberately separates data into three specialized storage tiers:

| Tier | Engine | Data Stored | Access Pattern |
| :--- | :--- | :--- | :--- |
| **Relational Metadata** | SQLite / PostgreSQL (via SQLModel) | Paper upload records, ingestion job queues, chat sessions, user prompts | SQL queries, transactional writes |
| **Dense Vector Embeddings** | Qdrant (Local disk or Docker container) | 768-dimensional embeddings of text chunks with paper and section metadata | Top-$k$ Cosine similarity search, payload filtering |
| **Property Graph** | KùzuDB (Embedded C++ columnar engine) | Multi-layer nodes (Paper, Section, Concept, Finding, Dataset) and relations | openCypher queries, multi-hop traversals (1–2 hops) |

---

## 3. Two-Stage Section-Aware Re-ranking Engine

1. **Intent Classification**: Analyzes query keywords to infer the target section:
   - Method queries (`method`, `algorithm`, `framework`) $\rightarrow$ boosts `methodology` chunks by +35%.
   - Metric/Result queries (`accuracy`, `benchmark`, `dataset`) $\rightarrow$ boosts `experiments` & `results` by +35%.
   - Gap/Limitation queries (`limitation`, `drawback`, `future`) $\rightarrow$ boosts `conclusion` & `results` by +35%.
2. **Two-Stage Filtering**:
   - Stage 1: Broad retrieval of top 15 candidate chunks from Qdrant.
   - Stage 2: Re-scoring with section-type multipliers and lexical overlap bonuses, selecting the top 5 highest-relevance chunks for the synthesizer.

---

## 4. Multi-Layer Knowledge Graph Schema (KùzuDB)

KùzuDB stores a 4-layer property graph with standard openCypher DDL:

### Node Tables:
```cypher
CREATE NODE TABLE PaperNode(uid STRING, title STRING, year INT64, doi STRING, PRIMARY KEY (uid));
CREATE NODE TABLE AuthorNode(name STRING, PRIMARY KEY (name));
CREATE NODE TABLE SectionNode(uid STRING, paper_uid STRING, title STRING, section_type STRING, PRIMARY KEY (uid));
CREATE NODE TABLE ConceptNode(name STRING, category STRING, description STRING, PRIMARY KEY (name));
CREATE NODE TABLE FindingNode(uid STRING, paper_uid STRING, claim STRING, confidence DOUBLE, PRIMARY KEY (uid));
CREATE NODE TABLE DatasetNode(name STRING, domain STRING, PRIMARY KEY (name));
CREATE NODE TABLE MetricNode(name STRING, value STRING, PRIMARY KEY (name));
CREATE NODE TABLE ChunkNode(uid STRING, paper_uid STRING, section_uid STRING, chunk_index INT64, text STRING, PRIMARY KEY (uid));
```

### Relationship Tables (Edges):
```cypher
CREATE REL TABLE AUTHORED_BY(FROM PaperNode TO AuthorNode);
CREATE REL TABLE CITES(FROM PaperNode TO PaperNode);
CREATE REL TABLE HAS_SECTION(FROM PaperNode TO SectionNode);
CREATE REL TABLE CONTAINS_CHUNK(FROM SectionNode TO ChunkNode);
CREATE REL TABLE PROPOSES_CONCEPT(FROM PaperNode TO ConceptNode);
CREATE REL TABLE EVALUATES_ON(FROM PaperNode TO DatasetNode);
CREATE REL TABLE REPORTS_METRIC(FROM FindingNode TO MetricNode);
CREATE REL TABLE EXTRACTED_FINDING(FROM PaperNode TO FindingNode);
CREATE REL TABLE RELATES_TO(FROM ConceptNode TO ConceptNode, relation_type STRING);
CREATE REL TABLE EVIDENCED_BY(FROM FindingNode TO ChunkNode);
CREATE REL TABLE MENTIONS_CONCEPT(FROM ChunkNode TO ConceptNode);
```

---

## 5. LangGraph Autonomous Research Flow

The autonomous research pipeline uses LangGraph's `StateGraph`:

```text
[Start] ──> Discovery Node ──> Reasoner Node ──> LaTeX Writer Node ──> [END]
```

### State Contract (`ResearchState`):
- `topic`: Research topic input by user.
- `search_queries`: Generated keyword queries for ArXiv.
- `discovered_papers`: List of papers retrieved from ArXiv API.
- `indexed_paper_uids`: Papers downloaded, parsed, and populated into KùzuDB & Qdrant.
- `graph_evidence`: Subgraph of concepts, findings, and datasets traversed from KùzuDB.
- `synthesis_analysis`: State-of-the-art summary, comparative trade-offs, and research gap identification.
- `latex_draft`: Complete IEEE-format LaTeX paper structure and BibTeX entries.
- `logs`: Real-time audit trail of agent operations.

---

## 6. Frontend UI Architecture

The frontend is built using Vite, React 18, and TanStack React Query:
- **`AutonomousStudio.tsx`**: Manages autonomous research runs, live polling via `/api/research/status/{run_id}`, paper preview, syntax-highlighted LaTeX/BibTeX viewers, and download links.
- **`GraphCanvas.tsx`**: Custom HTML5 Canvas rendering engine for knowledge graphs with zoom, pan, layer filters (Paper L1, Finding L2, Concept L3, Dataset L2), and node property inspector.
- **`ResearchChat.tsx`**: Grounded chat interface displaying evidence citation badges with expandable source text excerpts.
- **`PaperList.tsx`**: Document upload manager with live status indicators and chunk/entity counts.
