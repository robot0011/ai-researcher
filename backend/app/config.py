from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_ENV: str = "development"
    APP_PORT: int = 8000
    SECRET_KEY: str = "dev-secret-key-ai-researcher-2026-graphrag"

    DATABASE_URL: str = "sqlite:///./data/researcher.db"

    QDRANT_HOST: str = "localhost"
    QDRANT_PORT: int = 6333
    QDRANT_PATH: str | None = "./data/qdrant"
    QDRANT_COLLECTION_CHUNKS: str = "paper_chunks"
    QDRANT_COLLECTION_ENTITIES: str = "paper_entities"

    KUZU_DATABASE_PATH: str = "./data/graph.kuzu"
    UPLOAD_DIR: str = "./data/uploads"

    DEFAULT_LLM_PROVIDER: str = "openrouter"

    OPENROUTER_API_KEY: str = ""
    OPENROUTER_BASE_URL: str = "https://openrouter.ai/api/v1"
    OPENROUTER_MODEL: str = "deepseek/deepseek-v4.1-flash"
    OPENROUTER_REASONING_MODEL: str = "deepseek/deepseek-v4-pro"

    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-2.0-flash"
    GEMINI_REASONING_MODEL: str = "gemini-1.5-pro"

    OPENAI_API_KEY: str = ""
    OPENAI_MODEL: str = "gpt-4o-mini"
    OPENAI_REASONING_MODEL: str = "gpt-4o"

    EMBEDDING_PROVIDER: str = "openrouter"
    EMBEDDING_MODEL: str = "qwen/qwen3-embedding-8b"
    EMBEDDING_DIMENSION: int = 768

    @property
    def upload_path(self) -> Path:
        p = Path(self.UPLOAD_DIR)
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def kuzu_path(self) -> Path:
        p = Path(self.KUZU_DATABASE_PATH)
        p.parent.mkdir(parents=True, exist_ok=True)
        return p


settings = Settings()
