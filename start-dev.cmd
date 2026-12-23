@echo off
title AI Researcher - Dev Server (Bun + Turborepo)
cd /d "%~dp0"
echo ========================================================
echo   Starting AI Researcher (Backend + Frontend)
echo   Backend:  http://127.0.0.1:8000
echo   Frontend: http://localhost:5173
echo ========================================================
echo.
bun run dev
if errorlevel 1 (
    echo.
    echo Process exited with an error. Press any key to close.
    pause >nul
)
