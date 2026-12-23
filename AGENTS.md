# AGENTS.md - Guide for Coding Agents

Research assistant for PDF papers. It finds passages with vector search (Postgres + pgvector), follows a knowledge graph to related passages (Neo4j), and answers with page citations. Everything is TypeScript on Bun.

## 1. Commands

- `bun install`, then `bun run dev`: starts Postgres, Neo4j, the API (`http://127.0.0.1:8001`, docs on `/openapi`) and the frontend (`http://localhost:5173`).
- `bun run check`: typechecks and tests of `api` and `frontend`. Run it after changing code. It needs no network or database.
- `bun run --cwd api test:db`: tests the API against its own Postgres database and its own Neo4j server, and empties both. Run it after changing `api/src`. Start the databases first, see section 3.
- `bun eval/retrieve.ts && bun eval/score.ts eval/results/typescript.json`: measures retrieval. Run it after changing chunking, embeddings or search. It calls OpenRouter and needs the test databases.
- `bun eval/answers.ts && bun eval/judge.ts`: answers every question three times in four modes, then grades them with another model. Takes about two minutes and $0.20, and replaces the recorded answers. It calls OpenRouter and needs the test databases. `bun eval/langfuse.ts` sends the graded answers to Langfuse, without passage text.
- `bun eval/injection.ts`: hides instructions in test papers and checks that the real model ignores them. Run it after changing a prompt or an agent tool. It calls OpenRouter and needs the test databases.
- `bun run --cwd api db:generate`: writes a migration after changing `api/src/schema.ts`. The API applies migrations when it starts.

## 2. Rules

- **Failures must be visible.** LLM and embedding failures raise `LLMError` or `EmbeddingError`. Never replace a failure with canned or default text.
- Text from PDFs and output from the model are untrusted. Prompts treat passages as data, and `parseExtraction` drops anything malformed.
- Agent tools only read. The request sets the library, never the model. Every limit in `api/src/agent.ts` has a test.
- With Langfuse keys in `.env`, the API sends a trace of every question and upload (`api/src/tracing.ts`). Passage text and extracted findings must never be sent: tests in `api/test-db/` check this. Trace names are used by dashboards, so do not rename them.
- When API behaviour changes, write the test first and see it fail. Tests in `api/test/` must not use the network or a database. Tests in `api/test-db/` use real databases and a fake OpenRouter.
- Keep code self-explanatory, with few comments. In React, give every `<button>` an explicit `type` and avoid bare array indices as keys.
- API responses are typed twice by hand: in `api/src/app.ts` and `frontend/src/types.ts`. Change both.

## 3. Things the code does not make obvious

- Docker runs inside WSL, not Docker Desktop. WSL stops when nothing is attached to it, and the databases stop with it. For database tests and evaluation, keep this running in the foreground: `wsl docker compose --profile test up db graph graph-test`.
- Use `127.0.0.1`, not `localhost`, between services. On Windows, Node resolves `localhost` to IPv6 and the connection is refused.
- Postgres is on port 5433 because a native Postgres uses 5432 on the main development machine.
- A passage has the same id in Postgres and Neo4j (`chunkUid` in `api/src/papers.ts`). Delete from Neo4j first, so a failed delete can be repeated.
- A chunk never crosses a page, so its page number is always right. Bibliography chunks are skipped.
- After changing `EMBEDDING_MODEL`, every paper has to be uploaded again.
- `backend/` is not code. `backend/data` holds the user's papers from the old Python version. Do not delete or change it.
- `.tools/`, `.archify/` and `docs/archify/` are generated or vendored. The diagrams there show the old Python version.
- The plan and its status are in `docs/specs/typescript-rewrite.md`. Decisions and their reasons are in `DECISIONS.md`.
