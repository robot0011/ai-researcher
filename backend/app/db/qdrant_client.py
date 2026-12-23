import time
from pathlib import Path
from qdrant_client import QdrantClient
from qdrant_client.http import models as qmodels
from app.config import settings

_qdrant_instance = None


def get_qdrant_client() -> QdrantClient:
    global _qdrant_instance
    if _qdrant_instance is not None:
        return _qdrant_instance

    try:
        client = QdrantClient(host=settings.QDRANT_HOST, port=settings.QDRANT_PORT, timeout=3.0)
        client.get_collections()
        _qdrant_instance = client
        return _qdrant_instance
    except Exception:
        if settings.QDRANT_PATH:
            p = Path(settings.QDRANT_PATH)
            p.mkdir(parents=True, exist_ok=True)
            for attempt in range(5):
                try:
                    _qdrant_instance = QdrantClient(path=str(p))
                    return _qdrant_instance
                except RuntimeError as e:
                    if "already accessed" in str(e).lower() and attempt < 4:
                        time.sleep(0.8)
                    else:
                        raise
        raise


def close_qdrant_client():
    global _qdrant_instance
    if _qdrant_instance is not None:
        try:
            _qdrant_instance.close()
        except Exception:
            pass
        _qdrant_instance = None


def init_qdrant():
    client = get_qdrant_client()
    existing = [c.name for c in client.get_collections().collections]

    collections_to_init = [
        settings.QDRANT_COLLECTION_CHUNKS,
        settings.QDRANT_COLLECTION_ENTITIES,
    ]

    for col in collections_to_init:
        if col not in existing:
            client.create_collection(
                collection_name=col,
                vectors_config=qmodels.VectorParams(
                    size=settings.EMBEDDING_DIMENSION,
                    distance=qmodels.Distance.COSINE,
                ),
            )


def delete_paper_vectors(paper_uid: str):
    client = get_qdrant_client()
    flt = qmodels.Filter(
        must=[
            qmodels.FieldCondition(
                key="paper_uid",
                match=qmodels.MatchValue(value=paper_uid),
            )
        ]
    )
    for col in (settings.QDRANT_COLLECTION_CHUNKS, settings.QDRANT_COLLECTION_ENTITIES):
        try:
            client.delete(
                collection_name=col,
                points_selector=qmodels.FilterSelector(filter=flt),
            )
        except Exception:
            pass
