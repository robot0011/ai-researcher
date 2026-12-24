# AGENTS.md - Guide for Coding Agents

Research assistant for PDF papers. It finds passages with vector search (Qdrant), follows a knowledge graph to related passages (Neo4j), and answers with page citations. Everything is TypeScript on Bun.

## 1. Commands

- `bun install`, then `bun run dev`: starts Postgres, Qdrant, Neo4j, the API (`http://127.0.0.1:8001`, docs on `/openapi`) and the frontend (`http://localhost:5173`).
- `docker compose --profile app up --build`: the whole app in Docker on `http://localhost:8080`, for people who only want to use it. The API then serves the built frontend (`api/src/site.ts`). It uses the same databases and papers as `bun run dev`.
- `bun run check`: typechecks and tests of `api` and `frontend`. Run it after changing code. It needs no network or database.
- `bun run --cwd api test:db`: tests the API against its own Postgres database, Qdrant collection and Neo4j server, and empties all three. Run it after changing `api/src`. Start the databases first, see section 3.
- GitHub Actions (`.github/workflows/ci.yml`) runs `check`, the frontend build, `test:db` and a start of the Docker image on every push to `main` and every pull request.
- `bun eval/retrieve.ts && bun eval/score.ts eval/results/typescript.json`: measures retrieval. Run it after changing chunking, embeddings or search. It calls OpenRouter and needs the test databases.
- `bun eval/answers.ts [mode...]`: answers the 50 `library` questions once in the modes named (`quick`, `quick with 20 passages`, `agent`, `agent that chooses`, `agent without graph`), or in all five. `REPEATS` sets how often each question is asked. Quick is plain RAG and does not use the graph. It calls OpenRouter, which costs the user money, so ask only the modes a change affects. `MAX_COST` stops a run at $0.15 unless set. It needs the test databases.
- `eval/papers.ts` keeps what OpenRouter returned for each sample paper in `eval/results/cache`, so indexing is paid for once. Changing chunking, the embedded text, the extraction prompt or a model pays again, about $0.13 for all papers.
- Grading never uses OpenRouter. Run `bun eval/judge.ts prepare [mode...]`, start one `grader` agent for each part file it writes, then run `bun eval/judge.ts [mode...]` for the scores. Grades are kept, so an answer is graded once. `bun eval/langfuse.ts` sends the graded answers to Langfuse, without passage text.
- Evaluation uses the `library` set by default: 50 questions from random passages of the 20 papers in `sample_papers`, asked once to save the user's tokens. `EVAL_SET=cross` asks 18 questions about results that several papers report, three times each, to compare RAG with the graph. `EVAL_SET=graph` asks 11 questions of the kinds a graph should be good at, three times each: lists over all papers (`wide-`) and facts found through another paper (`chain-`). Improve the graph with these. `EVAL_SET=graph-final` has 17 more of the same kinds. It was used for the last measurement on 24 December 2026, and its answers have been read, so a new claim needs new questions. Use `EVAL_SET=dev` (59 older questions about three papers, three times) only when the user agrees. One run is rough: the same agent differed by four of 30 between runs. `EVAL_SET=final` uses the 34 questions kept for the last measurement: never read their results one by one, and never choose an idea by them.
- `bun eval/route.ts`: checks which mode Auto chooses for 45 trial questions, and where the `library` questions go. Run it after changing the prompt in `api/src/route.ts`. It calls OpenRouter (under $0.01) and needs no database. `bun eval/route.ts final` runs 28 questions kept for the last measurement: never tune the prompt by them.
- `bun eval/search-plan.ts`: checks which questions the agent that chooses would open the graph for. Run it after changing the prompt in `api/src/search-plan.ts`. It calls OpenRouter (under $0.01) and needs no database.
- `bun eval/literature.ts`: asks the literature agent ten questions with the real arXiv, and hides instructions in made-up abstracts. Run it after changing `api/src/literature.ts`. It calls OpenRouter (about $0.01) and needs no database.
- `bun eval/follow-up.ts`: checks that a follow-up such as "and the newest version?" is completed from the chat, and that other messages stay as they are. Run it after changing `api/src/follow-up.ts`. It calls OpenRouter (under $0.01) and needs no database.
- `bun eval/web.ts`: explains five topics with the real web and checks that questions about the library are left alone. Run it after changing `api/src/web.ts`. It calls OpenRouter (about $0.03, because a search costs $0.007) and needs no database.
- `bun eval/injection.ts [mode...]`: hides instructions in test papers and checks that the real model ignores them. Run it after changing a prompt or an agent tool. It calls OpenRouter and needs the test databases.
- `bun run --cwd api db:generate`: writes a migration after changing `api/src/schema.ts`. The API applies migrations when it starts.

## 2. Rules

- **Failures must be visible.** LLM and embedding failures raise `LLMError` or `EmbeddingError`. Never replace a failure with canned or default text.
- Text from PDFs and output from the model are untrusted. Prompts treat passages as data, and `parseKnowledge` drops anything malformed or outside the semantic model.
- Agent tools only read. The request sets the library, never the model. Every limit in `api/src/agent.ts` has a test.
- With Langfuse keys in `.env`, the API sends a trace of every question and upload (`api/src/tracing.ts`). Passage text and extracted findings must never be sent: tests in `api/test-db/` check this. Trace names are used by dashboards, so do not rename them.
- When API behaviour changes, write the test first and see it fail. Tests in `api/test/` must not use the network or a database. Tests in `api/test-db/` use real databases and a fake OpenRouter.
- Keep code self-explanatory, with few comments. In React, give every `<button>` an explicit `type` and avoid bare array indices as keys.
- API responses are typed twice by hand: in `api/src/app.ts` and `frontend/src/types.ts`. Change both.

## 3. Things the code does not make obvious

- Docker runs inside WSL, not Docker Desktop. WSL stops when nothing is attached to it, and the databases stop with it. For database tests and evaluation, keep this running in the foreground: `wsl docker compose --profile test up db vectors graph graph-test`.
- Use `127.0.0.1`, not `localhost`, between services. On Windows, Node resolves `localhost` to IPv6 and the connection is refused.
- Postgres is on port 5433 because a native Postgres uses 5432 on the main development machine.
- A passage has the same id in Postgres, Qdrant and Neo4j (`chunkUid` in `api/src/papers.ts`). Delete from Neo4j and Qdrant before Postgres, so a failed delete can be repeated.
- Qdrant (`api/src/vectors.ts`) only finds passages. Their text comes from Postgres, which also keeps a copy of each vector. When the API starts, it copies vectors that Qdrant does not have, so Qdrant can be emptied without paying for embeddings again. pgvector is only the type of that column.
- A chunk never crosses a page or a section heading, so its page and section are always right. Headings are recognised by font and numbering (`api/src/sections.ts`). Bibliography chunks are skipped.
- A search takes 50 passages by vector and a reranker keeps five (`findPassages` in `api/src/search.ts`). The score shown is still the vector similarity, so it need not fall from the first source to the last.
- What is embedded is the paper title, the section and the text. What is stored and shown is only the text.
- `api/src/ontology.ts` is the semantic model of the graph: kinds, relations and which name means which entity. Papers are placed in the graph one at a time, because each must see the names of the one before it.
- The API warns at start when Neo4j holds a graph from before the semantic model. That graph is not searched until its papers are indexed again.
- After changing `EMBEDDING_MODEL`, chunking or extraction, run `bun run --cwd api reindex` with the databases running. It reads every stored paper again and calls OpenRouter.
- Compare and Gaps (`api/src/paper-tasks.ts`) are a fixed pipeline: one reader for each paper, then one call that combines the notes. The models return only notes, and code writes the table and the source numbers. The paper limits are repeated in `frontend/src/tasks.ts`, and a test compares them.
- Auto (`api/src/route.ts`, `POST /api/chat/auto`) only chooses: one model call names the mode, papers and language, code checks them, and the chosen mode runs unchanged. If the number of papers does not fit the task, it sends `needs_papers`, saves nothing, and the frontend asks the user to pick. The choice is a separate trace, `choose-mode`, so the traces of the answers keep their names.
- The literature agent (`api/src/literature.ts`, `POST /api/chat/literature`) only suggests papers and never answers. Auto, the mode Find papers and the button under an answer start it. The agent for the library cannot search arXiv. The model never downloads: `POST /api/papers/arxiv` does, after a click, from an address that code builds out of a checked id.
- Greetings and questions about the app go to `api/src/small-talk.ts`, which only Auto can choose. It has no sources, so it must never state facts. When the router sends it a question by mistake, it replies `NEEDS_SEARCH` and the question goes on as Quick.
- When an answer in Auto is `missing`, `explainInstead` in `api/src/answer.ts` explains the topic from the web (`api/src/web.ts`, `kind: "web"`). Quick and Agent chosen by hand, and the evaluation, never use the web. Only the question may be sent to it, never passage text.
- `api/src/search-plan.ts` decides if a question needs the graph and which links to open first. Only `answerWithAgent(..., { graph: 'choose' })` uses it, and the app does not: in the last measurement it was no better than an agent without the graph.
- Quick and Agent end a reply with `NOT_IN_LIBRARY` when the library has no answer. `readMissing` in `api/src/agent.ts` removes the mark and sets `missing`, which makes the arXiv button stand out.
- Every answered question is saved in Postgres (`api/src/chats.ts`), with its sources as they were shown. The model that answers does not get earlier messages. Instead, `api/src/follow-up.ts` completes a short follow-up from the last three turns before Auto, Quick, Agent and Find papers read it. The step `read_chat` shows the completed question, and the chat keeps what the user typed. Compare and Gaps chosen by hand do not use it. If a word of the completed question comes only from an answer about the papers, `mayUseWeb` is false and the question is not sent to the web. The language of a one or two word English message, such as "hi", also comes from the last three messages (`chooseRoute`).
- `backend/` is not code. `backend/data` holds the user's papers from the old Python version. Do not delete or change it.
- `.tools/`, `.archify/` and `docs/archify/` are generated or vendored. The diagrams there show the old Python version.
- The plan and its status are in `docs/specs/typescript-rewrite.md`. Decisions and their reasons are in `DECISIONS.md`.
