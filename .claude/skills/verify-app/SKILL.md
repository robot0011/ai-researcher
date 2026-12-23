---
name: verify-app
description: Run the AI Researcher app on a throwaway copy of its data and confirm a change works in the real UI or API. Use when a change affects behaviour that types and unit tests cannot show, or when asked to try the app.
---

The default settings write to the user's real papers, so run the backend against a copy.

1. If `curl -s -m 2 http://127.0.0.1:8000/health` answers, the user's own backend is running. Do not stop it. Use it for read-only requests, or ask before going further.
2. Otherwise start an isolated backend as a background command, from the repo root in Git Bash. `<dir>` is a new folder in the scratchpad, written as `C:/...`:

   ```bash
   mkdir -p "<dir>/up" && cp -r backend/data/qdrant "<dir>/q" && cp backend/data/graph.kuzu "<dir>/g.kuzu" && cd backend && \
   DATABASE_URL="sqlite:///<dir>/t.db" QDRANT_PORT=1 QDRANT_PATH="<dir>/q" KUZU_DATABASE_PATH="<dir>/g.kuzu" UPLOAD_DIR="<dir>/up" \
   ./venv/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```

   `QDRANT_PORT=1` keeps it off a Docker Qdrant. The copied SQL database starts empty, so the paper list is empty until something is uploaded. Papers for testing are in `sample_papers/`.
3. For UI changes, start `bun run dev` in `frontend` and open `http://localhost:5173` in the browser pane. Vite proxies `/api` to port 8000.
4. Exercise the changed behaviour and one failure case. Uploads and chat call OpenRouter and cost a little, so use one paper.
5. Stop only the processes you started. Report what you did and what you saw, including anything not tested.
