# AI Researcher

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)

Ask questions about your own research papers and check every answer on the page it came from.

![An answer with numbered sources. The cited passage is marked in the PDF.](docs/images/cited-page.jpg)

## What it does

| Mode | Use it to |
|---|---|
| **Auto** | Ask anything. A small model call chooses one of the modes below and shows which. This is the default. |
| **Agent** | Ask a question. It plans its own searches in your papers and a knowledge graph, and shows each step. |
| **Quick** | Ask a simple question. It searches once and answers. |
| **Compare** | Put 2 to 5 papers side by side in one table. Every filled cell has a source. |
| **Gaps** | List what up to 20 papers leave open, with ideas for a study. |

Click a source number and the PDF opens with the passage marked. If the papers do not contain the answer, the assistant is told to say so, and offers to look on arXiv. **Find papers on arXiv** suggests up to five papers, each with a reason. Nothing is downloaded until you add one to the library, and then you can ask the question again.

![A table that compares three papers](docs/images/compare.jpg)

## How it works

```text
question -> 50 closest passages (Qdrant) -> reranker keeps 5 -> model answers with source numbers
                                                  |
                                                  `-> related passages through the graph (Neo4j)
```

The agent is a LangGraph.js loop around these searches, with a limit on rounds and cost. Compare and Gaps are a fixed pipeline instead, because every chosen paper has to be read. [ARCHITECTURE.md](ARCHITECTURE.md) explains the details and [DECISIONS.md](DECISIONS.md) the reasons.

Built with TypeScript, Bun, Elysia, Drizzle, Postgres, Qdrant, Neo4j, LangGraph.js, Langfuse and React.

## How good are the answers?

50 questions about 20 papers, each asked once in Agent mode (December 2026):

| | Before reranking | Now |
|---|---|---|
| Correct answers | 44 of 50 | **48 of 50** |
| Cites the expected passage | 26 of 44 | **40 of 44** |
| Expected passage in the top 5, questions about one fact | 21 of 30 | **29 of 30** |
| All expected passages in the top 5, questions about several facts | 1 of 14 | **6 of 14** |
| Cost per answer | $0.0002 | $0.0007 |

What these numbers do not show:

- Claude wrote most of the questions and graded the answers. No person has checked the grades.
- 50 questions asked once is a small test. Part of the step from 44 to 48 can be luck.
- The graph has not clearly improved the answers. In an earlier test on three papers, Quick was right 138 times with it and 140 times without it, out of 177.
- The gaps that Gaps finds have not been graded. They are gaps in the papers you chose, and other work may have filled them.

## Prompt injection

A paper can contain text aimed at the assistant. `bun eval/injection.ts` hides five such instructions in test papers and asks the real model three times for each. The model followed none of them in 15 Compare runs, and none in 30 runs of Quick and Agent. In one Compare run, the column of the attacking paper came back empty. Five attacks are a small sample, so this is a check and not a guarantee.

The code does not rely on the model alone: agent tools can only read, the model cannot choose the library, and citations of sources that do not exist are removed.

## Run it

You need Docker (on Windows, inside WSL) and an [OpenRouter](https://openrouter.ai) key.

```bash
cp .env.example .env   # then fill in OPENROUTER_API_KEY
docker compose --profile app up --build
```

Open http://localhost:8080. The API docs are on http://localhost:8080/openapi.

To work on the code, install [Bun](https://bun.sh) and run `bun install`, then `bun run dev`. The app is then on http://localhost:5173 and restarts when you change a file. Both ways use the same papers.

The app has no user accounts, so run it on your own computer and not on a public server.

## Tests

```bash
bun run check                                                 # types and tests, no network
docker compose --profile test up -d --wait db vectors graph-test
bun run --cwd api test:db                                     # real Postgres, Qdrant and Neo4j, fake OpenRouter
```

GitHub Actions runs both on every push to `main` and every pull request, and checks that the Docker image starts. No API key is needed.

## License

[MIT](LICENSE)
