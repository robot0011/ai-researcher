# DECISIONS.md - Architectural Decision Records (ADR)

This document records the key architectural decisions made during the design and implementation of the AI Researcher application, outlining the context, considered alternatives, and consequences of each choice.

---

## ADR-001: KùzuDB as Primary Graph Database Instead of Neo4j

- **Status**: Accepted
- **Context**: GraphRAG requires high-performance multi-hop graph traversal across papers, concepts, findings, and chunks. Neo4j is the industry standard but requires a running Docker container or Neo4j Desktop instance, consuming 2–4 GB of RAM and introducing setup friction.
- **Decision**: Adopt **KùzuDB** as the embedded property graph database.
- **Consequences**:
  * *Pros*: In-process C++ columnar engine (like DuckDB for graphs). Zero Docker or background server setup required. Supports openCypher syntax. Instant local startup and lightning-fast join/traversal performance.
  * *Cons*: Requires file-path storage (`graph.kuzu`) in v0.11+ and careful connection lifecycle management to avoid file lock collisions during reloads.

---

## ADR-002: Qdrant with Local Disk Fallback for Vector Storage

- **Status**: Accepted
- **Context**: Dense vector similarity search is needed for text chunks and entity descriptions.
- **Decision**: Use **Qdrant** configured with dual-mode connectivity: attempts connection to `QDRANT_HOST:6333` (Docker target), and falls back seamlessly to embedded disk storage (`QDRANT_PATH=./data/qdrant`) if Docker is offline.
- **Consequences**:
  * *Pros*: Zero developer setup required to start coding; identical query code works both locally and inside Docker containers. High-performance HNSW index and rich payload filtering.

---

## ADR-003: Bun + Turborepo Monorepo Architecture

- **Status**: Accepted
- **Context**: The application contains a Python FastAPI backend and a React Vite frontend. Running multiple terminal windows manually degrades developer experience.
- **Decision**: Use **Turborepo** managed by **Bun** in the root directory.
- **Consequences**:
  * *Pros*: Single command (`bun run dev`) executes both backend and frontend concurrently with color-coded live logs. Sub-second dependency installation via Bun.
  * *Cons*: Requires `backend/dev.js` to ensure the Python virtual environment is invoked cross-platform without shell path splitting on Windows.

---

## ADR-004: Native openCypher for GraphRAG + LangGraph for Agentic Orchestration

- **Status**: Accepted
- **Context**: Need to decide whether to use LangChain/LangGraph for the entire stack or write custom retrieval logic.
- **Decision**:
  1. Use **Native Python + openCypher** for GraphRAG retrieval (`graph_rag.py`) to maintain 100% control over Cypher queries, chunk hierarchy, and avoid LangChain's rigid abstractions.
  2. Use **LangGraph** specifically for the **Autonomous Research Agent Loop** (`discovery` $\rightarrow$ `reasoner` $\rightarrow$ `latex_writer`).
- **Consequences**:
  * *Pros*: Best of both worlds: zero bloat and maximum speed for direct RAG queries, combined with resilient cyclical state management for multi-step agent research workflows.

---

## ADR-005: Official `google-genai` SDK over Deprecated `google-generativeai`

- **Status**: Accepted
- **Context**: Google officially deprecated the `google-generativeai` package in favor of the unified `google-genai` SDK.
- **Decision**: Migrate all Gemini generation and embedding calls to `from google import genai` (`google-genai>=2.0.0`).
- **Consequences**:
  * *Pros*: Eliminates `FutureWarning` notices, ensures long-term API support, and standardizes `genai.Client` interfaces.

---

## ADR-006: Hybrid Development Mode (Docker for Databases, Local for Code)

- **Status**: Accepted
- **Context**: Full Docker containerization during active coding can introduce file-watching latency on Windows (WSL2/Hyper-V).
- **Decision**: Support and recommend the **Hybrid Workflow**: run database containers (`docker compose up -d postgres qdrant`) in Docker, while running FastAPI and Vite directly on the host OS via `bun run dev`. Full containerization (`docker compose up --build`) remains available for deployment.
- **Consequences**:
  * *Pros*: Instant sub-second HMR and code reloading, direct IDE debugger attachment, and simple logging.
