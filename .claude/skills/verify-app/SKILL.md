---
name: verify-app
description: Run the AI Researcher app on throwaway data and confirm a change works in the real UI or API. Use when a change affects behaviour that types and tests cannot show, or when asked to try the app.
---

`bun run dev` uses the user's own papers, so run the API against the test databases. Database tests and evaluation empty them, so do not run those at the same time.

1. If `curl -s -m 2 http://127.0.0.1:5173/api/libraries` answers, the user is running the app. Do not stop it. Use it for read-only requests, or ask before going further.
2. Start these as separate background commands from the repo root in Git Bash:

   ```bash
   wsl docker compose --profile test up db vectors graph-test
   API_PORT=8002 API_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/ai_researcher_test API_QDRANT_COLLECTION=passages_test API_NEO4J_URL=bolt://127.0.0.1:7688 API_UPLOAD_DIR="<scratchpad>/uploads" bun api/src/index.ts
   cd frontend && VITE_CACHE_DIR=node_modules/.vite-trial API_TARGET=http://127.0.0.1:8002 bun run dev --port 5174
   ```

   Wait for the databases to be healthy before starting the API. The database `ai_researcher_test` exists after `bun run --cwd api test:db` has run once.
3. Keep `VITE_CACHE_DIR`: without it, the user's running frontend breaks. Open `http://localhost:5174` in the browser pane. Papers for testing are in `sample_papers/`.
4. Exercise the changed behaviour and one failure case. Uploads and chat call OpenRouter and cost a little, so use one paper.
5. Stop only the processes you started. Report what you did and what you saw, including anything not tested.
