from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.config import settings
from app.db.postgres import init_db
from app.db.kuzu_client import get_kuzu_client, close_kuzu_client
from app.db.qdrant_client import init_qdrant, close_qdrant_client
from app.api.papers import router as papers_router
from app.api.libraries import router as libraries_router
from app.api.graph import router as graph_router
from app.api.chat import router as chat_router
from app.api.research import router as research_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    init_qdrant()
    get_kuzu_client().init_schema()
    yield
    close_kuzu_client()
    close_qdrant_client()


app = FastAPI(
    title="AI Researcher - Multi-Layer GraphRAG API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(papers_router)
app.include_router(libraries_router)
app.include_router(graph_router)
app.include_router(chat_router)
app.include_router(research_router)


@app.get("/health")
def health_check():
    return {
        "status": "ok",
        "app_env": settings.APP_ENV,
        "database": settings.DATABASE_URL.split("://")[0],
    }
