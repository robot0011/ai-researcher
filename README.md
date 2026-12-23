# AI Researcher - Multi-Layer GraphRAG

An advanced AI Research Assistant and Literature Review engine powered by Multi-Layer GraphRAG, designed specifically for academic paper exploration, concept synthesis, and evidence-grounded question answering.

---

## Architecture Overview

```text
┌────────────────────────────────────────────────────────────────────────┐
│                   Frontend: Vite + React 18                            │
│     (TanStack React Query, Multi-Layer Canvas, Lucide Icons)           │
│       - Interactive Multi-Layer Graph Canvas (Zoom, Pan, Layer Filter) │
│       - Research Chat with Citation Cards & Subgraph Provenance        │
│       - Paper Repository & Upload Center                               │
└───────────────────────────────────▲────────────────────────────────────┘
                                    │ REST API
┌───────────────────────────────────▼────────────────────────────────────┐
│                    Backend: Python FastAPI                             │
│                                                                        │
│  [1. Ingestion Pipeline]                                               │
│     - Section-Aware PDF Parser (PyMuPDF / fitz)                        │
│     - Hierarchical Chunker (Paper -> Section -> Chunk)                 │
│     - Multi-Layer Entity & Relation Extractor (Concepts, Claims, etc.) │
│                                                                        │
│  [2. Multi-Layer Storage Engine]                                       │
│     - Relational DB: PostgreSQL / SQLite (Paper metadata, Jobs, Chat) │
│     - Vector DB:     Qdrant (Dense embeddings of text chunks)          │
│     - Graph DB:      KùzuDB (Property Graph with openCypher)           │
│                                                                        │
│  [3. Hybrid Retrieval & Reasoner]                                      │
│     - Vector search on text chunks                                     │
│     - 1-2 hop Subgraph expansion on concepts, findings, and datasets   │
│     - Citation-grounded LLM synthesis (Gemini 2.0 Flash / OpenAI)      │
└────────────────────────────────────────────────────────────────────────┘
```

---

## Multi-Layer Graph Schema

1. **Layer 1: Corpus & Citation Graph (Macro)**
   - Nodes: `PaperNode`, `AuthorNode`, `TopicNode`
   - Edges: `AUTHORED_BY`, `CITES`
2. **Layer 2: Discourse & Argumentation Graph (Meso)**
   - Nodes: `SectionNode`, `FindingNode`, `DatasetNode`, `MetricNode`
   - Edges: `HAS_SECTION`, `EXTRACTED_FINDING`, `EVALUATES_ON`, `REPORTS_METRIC`
3. **Layer 3: Concept & Entity Knowledge Graph (Micro)**
   - Nodes: `ConceptNode`
   - Edges: `PROPOSES_CONCEPT`, `RELATES_TO`
4. **Layer 4: Grounding & Provenance Layer**
   - Nodes: `ChunkNode`
   - Edges: `CONTAINS_CHUNK`, `EVIDENCED_BY`, `MENTIONS_CONCEPT`

---

## Getting Started

### Option 1: Run with Docker Compose (Recommended)

1. Copy `.env.example` to `.env` and fill in your LLM API Key (e.g. `GEMINI_API_KEY`):
   ```bash
   cp .env.example .env
   ```

2. Start the entire stack:
   ```bash
   docker compose up --build
   ```

3. Open your browser:
   - Frontend UI: `http://localhost:5173`
   - FastAPI Backend Docs: `http://localhost:8000/docs`
   - Qdrant Vector Dashboard: `http://localhost:6333/dashboard`

---

### Option 2: Run Locally (Development)

#### Backend:
```bash
cd backend
python -m venv venv
# On Windows:
venv\Scripts\activate
# On Linux/macOS:
source venv/bin/activate

pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

#### Frontend:
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`.
