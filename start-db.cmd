@echo off
echo Starting PostgreSQL and Qdrant in Docker...
docker compose up -d postgres qdrant
echo.
echo Databases are up:
echo - PostgreSQL: localhost:5432
echo - Qdrant:     http://localhost:6333/dashboard
echo.
pause
