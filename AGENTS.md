# AGENTS.md - Operational Guide for Coding Agents

This repository is an **Autonomous AI Researcher** application powered by **Multi-Layer GraphRAG** (KùzuDB + Qdrant) and **LangGraph Multi-Agent Workflows** for literature discovery, graph reasoning, and LaTeX paper generation.

---

## 1. Quick Start & Execution Commands

This project is structured as a **Turborepo Monorepo** managed by **Bun**.

### Primary Development Command:
```bash
bun run dev
```
Runs both the FastAPI backend (`http://127.0.0.1:8000`) and the React Vite frontend (`http://localhost:5173`) in parallel with Hot Reload in a single terminal.

### Auxiliary Commands:
- `bun run dev:db`: Starts PostgreSQL and Qdrant in Docker background (`docker compose up -d postgres qdrant`).
- `bun run start`: Boots Docker DBs and starts `turbo dev`.
- `bun run build`: Runs production builds for all packages via Turborepo.

---

## 2. Technology Stack

- **Monorepo Manager**: Bun (v1.3.8+) + Turborepo (v2.11+)
- **Backend**: Python 3.10+ (FastAPI, Uvicorn, SQLModel, Pydantic v2)
- **Graph Storage**: KùzuDB (v0.11+) - In-process property graph with openCypher
- **Vector Storage**: Qdrant - Dense embeddings with payload filtering and local disk fallback
- **Relational Storage**: SQLite (local dev default: `./data/researcher.db`) / PostgreSQL (Docker target)
- **Agent Orchestrator**: LangGraph (v0.2+)
- **PDF Parser**: PyMuPDF (`pymupdf`) for layout-aware section extraction
- **LLM SDK**: Official `google-genai` (v2.0+) / OpenRouter OpenAI SDK
- **Frontend**: Vite + React 18 + TypeScript + TanStack React Query + HTML5 Canvas

---

## 3. Critical Invariants & Architectural Rules

### Vite Proxy & Host Resolution (IPv4 vs IPv6)
- Always use explicit `http://127.0.0.1:8000` (NOT `localhost`) in `frontend/vite.config.ts` and `--host 127.0.0.1` in Uvicorn.
- On Windows, Node.js resolves `localhost` to IPv6 `::1`, which causes `ECONNREFUSED ::1:8000` when Uvicorn listens on IPv4.

### KùzuDB File Path Rule (v0.11+)
- In KùzuDB v0.11+, database paths **must be a single file path**, NOT a directory.
- Use `settings.KUZU_DATABASE_PATH = "./data/graph.kuzu"`.
- Always ensure parent directory exists (`path.parent.mkdir(parents=True, exist_ok=True)`), never create a directory at the exact database file path.

### Lazy Database Connections
- Do NOT instantiate KùzuDB or Qdrant connections at Python module import time.
- Always access clients through lazy properties (e.g. `@property def kuzu(self): return get_kuzu_client()`). This prevents file-lock collisions with Uvicorn's multi-process reloader (`WatchFiles`).

### Windows Path Handling with Spaces
- The project directory may contain spaces (e.g., `D:\vibe coding\...`).
- In `backend/dev.js` and any child process spawning, use `shell: false` or wrap paths in explicit double quotes to prevent `cmd.exe` from splitting commands on spaces.

### Zero-Docker Fallback Mode
- The backend must always be able to run 100% offline/locally without Docker Desktop:
  * Database falls back to local SQLite (`./data/researcher.db`).
  * Qdrant falls back to local disk storage (`./data/qdrant`).
  * KùzuDB runs embedded on local disk (`./data/graph.kuzu`).

### Code Style & Hygiene
- Keep Python and CSS code clean and self-documenting. Avoid unnecessary verbose comments or docstrings that trigger linter hooks.
- In React components, always specify explicit `type="button"` on `<button>` elements and use unique composite keys (avoid bare array indices).

---

### Failures Must Be Visible
- LLM and embedding failures raise `LLMError` or a subclass (`backend/app/services/llm.py`). Never replace a failure with canned or default text.

---

## 4. Checks

- `node .claude/hooks/check.mjs --all` runs the typechecks and tests of `api`, `frontend` and `backend`. Run it after changing code.
- One backend test file, from `backend`: `./venv/Scripts/python.exe -m unittest tests.test_failures`
- Add backend tests to `backend/tests/` using `unittest`. They must not call the network or open the databases.
- When backend behaviour changes, write the test first and see it fail before changing the code.

---

## 5. Things the Code Does Not Make Obvious

- The project is moving to TypeScript: `api/` replaces `backend/`. Plan and status are in `docs/specs/typescript-rewrite.md`. Add new features to `api/` only.
- `bun eval/retrieve.ts && bun eval/score.ts eval/results/typescript.json` measures retrieval. Run it after changing chunking, embeddings or search. It calls OpenRouter.
- `bun run dev:ts` starts the new stack: Postgres (port 5433) and Neo4j (ports 7687 and 7474) in Docker on WSL, `api` (port 8001) and the frontend. `bun run dev` still starts the Python backend.
- WSL stops when nothing is attached to it, and the databases stop with it. Keep `wsl docker compose --profile test up db graph graph-test` running in the foreground during database tests and evaluation.
- `bun run --cwd api test:db` tests the API against a separate database, `ai_researcher_test`, and a separate Neo4j, `graph-test`. It empties both. Run it after changing `api/src`. It needs them running, so `check.mjs` does not include it.
- After changing `api/src/schema.ts`, run `bun run --cwd api db:generate`. The API applies migrations when it starts.
- A passage has the same id in Postgres and Neo4j (`chunkUid` in `api/src/papers.ts`). Delete from Neo4j first, so a failed delete can be repeated.

- API shapes are written twice by hand: `backend/app/models/schemas.py` and `frontend/src/types.ts`. Research endpoints define theirs in `api/research.py`, mirrored in `AutonomousStudio.tsx`.
- `api/research.py` calls the reasoner and LaTeX nodes directly. No endpoint uses `agent/graph.py`.
- The arXiv studio is hidden by `SHOW_ARXIV_STUDIO` in `App.tsx`.
- Embedded KuzuDB and Qdrant files are locked by one process. Do not start a second backend on the same data.
- `backend/data` holds the user's real papers. Do not delete or reset it.
- After changing `EMBEDDING_MODEL`, stop the backend and run `python -m app.reindex_embeddings` from `backend`.
- `.tools/`, `.archify/` and `docs/archify/*.html` are generated or vendored, not app code.
- Database schemas and system design are in `ARCHITECTURE.md`.
