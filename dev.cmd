@echo off
title AI Researcher - Dev Server
cd /d "%~dp0"
echo ========================================================
echo   Starting AI Researcher (databases, API and frontend)
echo   API docs: http://127.0.0.1:8001/openapi
echo   Frontend: http://localhost:5173
echo ========================================================
echo.
bun run dev
if errorlevel 1 (
    echo.
    echo Process exited with an error. Press any key to close.
    pause >nul
)
