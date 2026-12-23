@echo off
cd backend
if not exist venv (
    echo Creating Python virtual environment...
    python -m venv venv
    call venv\Scripts\activate
    echo Installing dependencies...
    pip install -r requirements.txt
) else (
    call venv\Scripts\activate
)

echo Starting FastAPI Backend on http://localhost:8000 with Hot Reload...
uvicorn app.main:app --reload --port 8000
