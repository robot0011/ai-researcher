from qdrant_client.http import models as qmodels
from app.config import settings
from app.db.qdrant_client import close_qdrant_client, get_qdrant_client
from app.services.llm import llm_service


def reindex_chunks() -> tuple[int, int]:
    client = get_qdrant_client()
    collection = settings.QDRANT_COLLECTION_CHUNKS
    points = []
    offset = None
    while True:
        page, offset = client.scroll(collection, limit=256, offset=offset, with_payload=True)
        points.extend(page)
        if offset is None:
            break

    stale = [p for p in points if p.payload.get("embedding_model") != settings.EMBEDDING_MODEL]
    if stale:
        vectors = llm_service.get_embeddings([p.payload["text"] for p in stale])
        client.upsert(
            collection_name=collection,
            points=[
                qmodels.PointStruct(
                    id=p.id,
                    vector=vector,
                    payload={**p.payload, "embedding_model": settings.EMBEDDING_MODEL},
                )
                for p, vector in zip(stale, vectors)
            ],
        )
    return len(stale), len(points)


if __name__ == "__main__":
    try:
        updated, total = reindex_chunks()
        print(f"Re-embedded {updated} of {total} chunks with {settings.EMBEDDING_MODEL}")
    finally:
        close_qdrant_client()
