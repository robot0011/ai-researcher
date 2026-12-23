# Architecture

```text
React + Vite (5173)
      |  /api
Elysia on Bun (8001)
      |-- Postgres + pgvector (5433)   libraries, papers, passages and their vectors
      |-- Neo4j (7687)                 findings, concepts, datasets, metrics
      `-- OpenRouter                   embeddings and language model
```

## Adding a paper

1. `pdf.ts` reads the pages and cuts them into passages of 150 words with 50 words of overlap. A passage never crosses a page.
2. In parallel, `embeddings.ts` turns each passage into a vector and `extract.ts` asks the model for concepts and findings. Each finding names the passage that states it.
3. The graph is saved in Neo4j, then the passages in Postgres. The paper is marked `indexed` in the same transaction as its passages, so a half-indexed paper is never searched.
4. If any step fails, the paper is marked `failed` with the reason and its graph is removed.

## Answering a question

1. pgvector finds the 5 passages closest to the question.
2. Neo4j walks passage → finding → shared concept or dataset → other finding → its passage, and adds up to 3 passages. Sharing something rare counts more than sharing something common.
3. The model answers from those numbered passages only, or says they do not contain the answer.
4. The response holds the answer, its sources with page numbers, and the part of the graph behind them.

## Graph

```text
(Paper)-[:PROPOSES]->(Concept)          (Paper)-[:EVALUATES_ON]->(Dataset)
(Paper)-[:FINDS]->(Finding)             (Finding)-[:EVIDENCED_BY]->(Chunk)
(Finding)-[:ABOUT]->(Concept)           (Finding)-[:TESTED_ON]->(Dataset)
(Finding)-[:REPORTS_METRIC]->(Metric)   (Concept)-[:RELATES_TO]->(Concept)
```

Concepts and datasets are shared between papers. Everything else belongs to one paper.
