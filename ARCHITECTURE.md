# Architecture

```text
React + Vite (5173)
      |  /api
Elysia on Bun (8001)
      |-- Postgres + pgvector (5433)   libraries, papers, passages and their vectors
      |-- Neo4j (7687)                 findings, concepts, datasets, metrics
      |-- OpenRouter                   embeddings and language model
      `-- arXiv API                    papers outside the library, agent only
```

## Adding a paper

1. `pdf.ts` reads the pages and cuts them into passages of 150 words with 50 words of overlap. A passage never crosses a page.
2. In parallel, `embeddings.ts` turns each passage into a vector and `extract.ts` asks the model for concepts and findings. Each finding names the passage that states it.
3. The graph is saved in Neo4j, then the passages in Postgres. The paper is marked `indexed` in the same transaction as its passages, so a half-indexed paper is never searched.
4. If any step fails, the paper is marked `failed` with the reason and its graph is removed.

## Answering a question: Quick

1. pgvector finds the 5 passages closest to the question.
2. Neo4j walks passage → finding → shared concept or dataset → other finding → its passage, and adds up to 3 passages. Sharing something rare counts more than sharing something common.
3. The model answers from those numbered passages only, or says they do not contain the answer.
4. The response holds the answer, its sources with page numbers, and the part of the graph behind them.

## Answering a question: Agent

`agent.ts` is a LangGraph loop. `POST /api/chat/agent` streams each step as one JSON object per line.

```text
           +-- wants tools --> tools --+-- under the limits --> agent
agent -----+                           +-- limit reached -----> answer --> end
           +-- has an answer --> end
```

| Tool | What it does |
|---|---|
| `search_papers` | Vector search, for facts and methods |
| `explore_graph` | Findings about one concept or dataset across papers, with their metrics |
| `search_arxiv` | Titles and abstracts of papers outside the library |

**Limits.** 5 rounds, 3 tool calls per round and $0.01 per question. At a limit the agent may no longer search and answers from what it has. Cost is checked between rounds, so the last call can go slightly over. Closing the page or pressing Stop ends the run.

**Failures.** The agent works around arXiv being down and shows it as a failed step. A failing model or database ends the run with an error.

**Prompt injection.** The prompt tells the model that sources are data, but the code does not rely on that:

- The request fixes the library. No tool lets the model choose another one.
- No tool writes, deletes or opens a web address.
- An arXiv query is cut to a few plain words, which limits what could leak through it.
- Source text is escaped, so it cannot close its own tag.
- Citations of sources that do not exist are removed, and answers never show images.

## Graph

```text
(Paper)-[:PROPOSES]->(Concept)          (Paper)-[:EVALUATES_ON]->(Dataset)
(Paper)-[:FINDS]->(Finding)             (Finding)-[:EVIDENCED_BY]->(Chunk)
(Finding)-[:ABOUT]->(Concept)           (Finding)-[:TESTED_ON]->(Dataset)
(Finding)-[:REPORTS_METRIC]->(Metric)   (Concept)-[:RELATES_TO]->(Concept)
```

Concepts and datasets are shared between papers. Everything else belongs to one paper.
