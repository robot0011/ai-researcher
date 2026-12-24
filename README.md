# AI Researcher

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)

Ask questions about your own research papers and check every answer on the page it came from.

![An answer with numbered sources. The cited passage is marked in the PDF.](docs/images/cited-page.jpg)

## What it does

| Mode | Use it to |
|---|---|
| **Auto** | Ask anything. A small model call chooses one of the modes below and shows which. It also replies to a greeting, without a search. This is the default. |
| **Agent** | Ask a question. It plans its own searches in your papers and a knowledge graph, and shows each step. |
| **Quick** | Ask a simple question. It searches once and answers. |
| **Compare** | Put 2 to 5 papers side by side in one table. Every filled cell has a source. |
| **Gaps** | List what up to 20 papers leave open, with ideas for a study. |
| **Find papers** | Get up to five papers from arXiv on a topic, each with a reason, and add the ones you want. |

Click a source number and the PDF opens with the passage marked. If the papers do not contain the answer, the assistant is told to say so. In Auto mode it then explains the topic briefly from the web, marked as such and with links, and offers to look on arXiv. **Find papers on arXiv** suggests up to five papers, each with a reason. Nothing is downloaded until you add one to the library, and then you can ask the question again.

![A table that compares three papers](docs/images/compare.jpg)

## How it works

```text
question -> 50 closest passages (Qdrant) -> reranker keeps 5 -> model answers with source numbers
```

In Agent mode, the graph (Neo4j) adds related passages to this and answers questions such as "which methods were tested on PopQA?" across papers.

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
- The table is from before the graph got its semantic model. With the new graph the agent was right 48 of 50 times, without any graph 47, and Quick, which is plain RAG, 43. So searching several times helped, and the graph has not been shown to help.
- The gaps that Gaps finds have not been graded. They are gaps in the papers you chose, and other work may have filled them.

### When does the graph help?

Two kinds of question were compared, and which kind a question is was fixed before any answer (December 2026).

**The answer is spread over papers**, such as "which papers test on TriviaQA?", or is only found through another paper. The same 14 answers to 11 questions:

| | Plain RAG | Agent without graph | Agent with graph | Agent that chooses |
|---|---|---|---|---|
| Correct | 6 of 14 | 11 of 14 | **14 of 14** | **14 of 14** |
| Cites all the expected evidence | 1 of 13 | 2 of 13 | 4 of 13 | **7 of 13** |
| Cost per answer | **$0.0012** | $0.0025 | $0.0016 | $0.0016 |

**The answer stands in one place**, such as a number or a setting. 30 questions, each asked once, with an earlier version of the agents:

| | Plain RAG | Agent without graph | Agent with graph |
|---|---|---|---|
| Correct | 29 of 30 | 29 of 30 | 29 of 30 |
| Cost per answer | $0.00045 | **$0.00035** | $0.00041 |

So the graph helped when the answer was spread out, and added nothing when it was not. The last column of the first table is an agent that decides this itself: a small model call names the kind of question, and code then opens the graph or leaves it out. It chose as expected for 58 of 61 questions.

- The graph and its tools were improved with these same 11 questions, so the first table leans in their favour. In the round before, the agents with and without the graph were level (13 and 14 of 17). A separate set of 17 questions is kept for one last measurement and has not been run.
- 14 answers are few, and three questions were asked twice. The run stopped at its cost limit.
- Choosing has not made answers more correct than always offering the graph. It cited more of the evidence. It is not switched on in the app, because it has not been measured on questions with an answer in one place.
- Plain RAG reads 5 passages and an agent reads more. Plain RAG with 20 passages is built but not measured.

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
