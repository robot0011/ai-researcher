# AI Researcher

Ask questions about your own research papers and get answers that point to the exact page.

- **Vector search** finds the passages closest to the question (Postgres + pgvector).
- **A knowledge graph** links findings, concepts, datasets and metrics, and leads to related passages (Neo4j).
- **Honest answers**: every claim cites a source, and the assistant says so when the papers do not contain the answer.

Built with TypeScript, Bun, Elysia, Drizzle, Neo4j and React.

## Run it

You need [Bun](https://bun.sh), Docker (on Windows, inside WSL) and an [OpenRouter](https://openrouter.ai) key.

```bash
bun install
cp .env.example .env   # then fill in OPENROUTER_API_KEY
bun run dev
```

Open http://localhost:5173. The API docs are on http://127.0.0.1:8001/openapi.

## Retrieval quality

15 questions over three papers, top 5 passages:

| | Source found | Source ranked first | Exact page |
|---|---|---|---|
| First version (Python, own re-ranker) | 12 of 15 | 5 of 15 | 8 of 12 |
| Current version | 15 of 15 | 8 of 15 | 15 of 15 |

The set is small, and the passage size was chosen with the same questions, so read this as a direction and not a precise score. Answer quality is not measured yet.

See [ARCHITECTURE.md](ARCHITECTURE.md) for how it works and [DECISIONS.md](DECISIONS.md) for why.
