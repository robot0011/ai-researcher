import re
from typing import Any
from app.db.kuzu_client import get_kuzu_client
from app.db.qdrant_client import get_qdrant_client
from app.services.llm import EmbeddingError, LLMError, llm_service
from app.config import settings


class MultiLayerGraphRAG:
    @property
    def kuzu(self):
        return get_kuzu_client()

    @property
    def qdrant(self):
        return get_qdrant_client()

    def _detect_query_section_intent(self, question: str) -> list[str]:
        q = question.lower()
        intents = []
        if any(w in q for w in ["method", "metode", "algorithm", "algoritma", "architecture", "arsitektur", "framework", "how"]):
            intents.append("methodology")
        if any(w in q for w in ["result", "hasil", "metric", "metrik", "score", "akurasi", "accuracy", "benchmark", "dataset", "evaluat"]):
            intents.extend(["experiments", "results"])
        if any(w in q for w in ["gap", "limit", "kelemahan", "caveat", "future", "problem", "masalah", "tantangan"]):
            intents.extend(["conclusion", "results", "introduction"])
        if any(w in q for w in ["background", "related", "sebelumnya", "prior", "literature"]):
            intents.append("related_work")
        if any(w in q for w in ["what", "apa", "overview", "ringkasan", "summary"]):
            intents.extend(["abstract", "introduction"])
        return list(set(intents))

    def _rerank_chunks(self, question: str, chunks: list[dict], top_k: int = 5) -> list[dict]:
        if not chunks:
            return []

        target_sections = self._detect_query_section_intent(question)
        question_words = set(re.findall(r"\w+", question.lower()))

        scored_chunks = []
        for c in chunks:
            base_score = float(c.get("score") or 0.5)

            sec_type = c.get("section_type", "").lower()
            if sec_type in target_sections:
                base_score *= 1.35

            chunk_text = c.get("text", "").lower()
            chunk_words = set(re.findall(r"\w+", chunk_text))
            keyword_overlap = len(question_words.intersection(chunk_words))
            overlap_bonus = min(0.15, keyword_overlap * 0.03)

            final_score = base_score + overlap_bonus
            c["rerank_score"] = final_score
            scored_chunks.append(c)

        scored_chunks.sort(key=lambda x: x.get("rerank_score", 0), reverse=True)
        return scored_chunks[:top_k]

    def query(
        self,
        question: str,
        paper_uid: str | None = None,
        allowed_paper_uids: list[str] | None = None,
        vector_top_k: int = 5,
        graph_depth: int = 2,
    ) -> dict[str, Any]:
        if allowed_paper_uids is not None and len(allowed_paper_uids) == 0 and not paper_uid:
            return {
                "answer": "This library currently has no indexed papers. Upload or add a PDF to this library first before asking questions.",
                "citations": [],
                "subgraph": {"nodes": [], "edges": []},
            }

        try:
            initial_candidates = self._retrieve_vector_chunks(
                question,
                paper_uid=paper_uid,
                allowed_paper_uids=allowed_paper_uids,
                top_k=vector_top_k * 3,
            )
        except EmbeddingError as e:
            print(f"[GraphRAG] {e}")
            return {
                "answer": f"Paper search is unavailable, so this question was not answered. {e}",
                "citations": [],
                "subgraph": {"nodes": [], "edges": []},
            }
        vector_results = self._rerank_chunks(question, initial_candidates, top_k=vector_top_k)

        retrieved_paper_uids = list({c["paper_uid"] for c in vector_results if c.get("paper_uid")})
        if paper_uid and paper_uid not in retrieved_paper_uids:
            retrieved_paper_uids.append(paper_uid)

        if not retrieved_paper_uids and allowed_paper_uids:
            retrieved_paper_uids = list(allowed_paper_uids)

        subgraph = (
            self._retrieve_subgraph(retrieved_paper_uids, limit=40)
            if retrieved_paper_uids
            else {"nodes": [], "edges": []}
        )
        try:
            synthesis = self._synthesize_answer(question, vector_results, subgraph)
        except LLMError as e:
            print(f"[GraphRAG] {e}")
            synthesis = f"The answer could not be generated, but the related sources are listed below. {e}"

        return {
            "answer": synthesis,
            "citations": vector_results,
            "subgraph": subgraph,
        }

    def _retrieve_vector_chunks(
        self,
        question: str,
        paper_uid: str | None,
        allowed_paper_uids: list[str] | None = None,
        top_k: int = 15,
    ) -> list[dict[str, Any]]:
        query_vector = llm_service.get_embedding(question)
        filter_condition = None
        if paper_uid:
            from qdrant_client.http import models as qmodels
            filter_condition = qmodels.Filter(
                must=[
                    qmodels.FieldCondition(
                        key="paper_uid",
                        match=qmodels.MatchValue(value=paper_uid),
                    )
                ]
            )
        elif allowed_paper_uids is not None:
            from qdrant_client.http import models as qmodels
            filter_condition = qmodels.Filter(
                must=[
                    qmodels.FieldCondition(
                        key="paper_uid",
                        match=qmodels.MatchAny(any=allowed_paper_uids),
                    )
                ]
            )

        try:
            if hasattr(self.qdrant, "query_points"):
                res = self.qdrant.query_points(
                    collection_name=settings.QDRANT_COLLECTION_CHUNKS,
                    query=query_vector,
                    query_filter=filter_condition,
                    limit=top_k,
                )
                hits = res.points
            else:
                hits = self.qdrant.search(
                    collection_name=settings.QDRANT_COLLECTION_CHUNKS,
                    query_vector=query_vector,
                    query_filter=filter_condition,
                    limit=top_k,
                )
            return [
                {
                    "chunk_uid": hit.payload.get("chunk_uid"),
                    "paper_uid": hit.payload.get("paper_uid"),
                    "section_uid": hit.payload.get("section_uid"),
                    "section_type": hit.payload.get("section_type", "content"),
                    "text": hit.payload.get("text"),
                    "page_number": hit.payload.get("page_number", 1),
                    "score": hit.score,
                }
                for hit in hits
            ]
        except Exception as e:
            print(f"[GraphRAG] Vector retrieval error: {e}")
            return []

    def _retrieve_subgraph(self, paper_uids: list[str], limit: int) -> dict[str, list[dict]]:
        nodes = []
        edges = []
        seen_nodes = set()
        seen_edges = set()

        if not paper_uids:
            return self.kuzu.get_subgraph(limit=limit)

        def add_node(nid: str, label: str, props: dict):
            if nid and nid not in seen_nodes:
                seen_nodes.add(nid)
                nodes.append({"id": nid, "label": label, "properties": props})

        def add_edge(src: str, tgt: str, etype: str):
            key = (src, tgt, etype)
            if src and tgt and key not in seen_edges:
                seen_edges.add(key)
                edges.append({"source": src, "target": tgt, "type": etype})

        for puid in paper_uids:
            try:
                res = self.kuzu.execute("MATCH (p:PaperNode {uid: $puid}) RETURN p;", {"puid": puid})
                while res.has_next():
                    p_node = res.get_next()[0]
                    if p_node and p_node.get("uid"):
                        add_node(p_node["uid"], "Paper", p_node)
            except Exception:
                pass

            relation_queries = [
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:PROPOSES_CONCEPT]->(c:ConceptNode) RETURN c;",
                    "concept",
                ),
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:EXTRACTED_FINDING]->(f:FindingNode) RETURN f;",
                    "finding",
                ),
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:EVALUATES_ON]->(d:DatasetNode) RETURN d;",
                    "dataset",
                ),
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:REPORTS_METRIC]->(m:MetricNode) RETURN f, m;",
                    "metric",
                ),
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:EVIDENCED_BY]->(e:ChunkNode) RETURN f, e;",
                    "evidence",
                ),
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:TESTED_ON]->(d:DatasetNode) RETURN f, d;",
                    "tested_on",
                ),
            ]
            for query, kind in relation_queries:
                try:
                    res = self.kuzu.execute(query, {"puid": puid})
                    while res.has_next():
                        row = res.get_next()
                        if kind in ("concept", "finding", "dataset"):
                            target = row[0]
                            if not target:
                                continue
                            if kind == "concept" and target.get("name"):
                                add_node(target["name"], "Concept", target)
                                add_edge(puid, target["name"], "PROPOSES")
                            elif kind == "finding" and target.get("uid"):
                                fuid = target["uid"]
                                add_node(fuid, "Finding", target)
                                add_edge(puid, fuid, "FINDS")
                            elif kind == "dataset" and target.get("name"):
                                dname = target["name"]
                                add_node(dname, "Dataset", target)
                                add_edge(puid, dname, "EVALUATES_ON")
                            continue

                        f_node, target = row[0], row[1]
                        if not (f_node and f_node.get("uid") and target):
                            continue
                        fuid = f_node["uid"]
                        add_node(fuid, "Finding", f_node)
                        add_edge(puid, fuid, "FINDS")
                        if kind == "metric" and target.get("name"):
                            mid = f"metric:{target['name']}"
                            add_node(mid, "Metric", target)
                            add_edge(fuid, mid, "REPORTS_METRIC")
                        elif kind == "evidence" and target.get("uid"):
                            eid = f"chunk:{target['uid']}"
                            add_node(eid, "Evidence", target)
                            add_edge(fuid, eid, "EVIDENCED_BY")
                        elif kind == "tested_on" and target.get("name"):
                            add_node(target["name"], "Dataset", target)
                            add_edge(fuid, target["name"], "TESTED_ON")
                except Exception:
                    pass

        return {"nodes": nodes, "edges": edges}

    def _synthesize_answer(
        self, question: str, chunks: list[dict], subgraph: dict[str, list]
    ) -> str:
        text_context = "\n\n".join(
            [f"[Source chunk {i+1} - Paper: {c.get('paper_uid')}, Section: {c.get('section_type', 'content')}, Page {c.get('page_number')}]:\n{c.get('text')}"
             for i, c in enumerate(chunks)]
        )

        graph_facts = []
        node_by_id = {n.get("id"): n for n in subgraph.get("nodes", [])}
        metrics_by_finding: dict[str, list[str]] = {}
        evidence_by_finding: dict[str, list[str]] = {}

        for edge in subgraph.get("edges", []):
            src = edge.get("source")
            tgt = edge.get("target")
            etype = edge.get("type")
            target_node = node_by_id.get(tgt)
            if not target_node:
                continue
            props = target_node.get("properties", {})
            if etype == "REPORTS_METRIC":
                metrics_by_finding.setdefault(src, []).append(
                    f"{props.get('name')} = {props.get('value')}"
                )
            elif etype == "EVIDENCED_BY":
                snippet = (props.get("text") or "").strip()
                if snippet:
                    evidence_by_finding.setdefault(src, []).append(snippet)
                else:
                    evidence_by_finding.setdefault(src, []).append(
                        f"chunk {props.get('uid')}"
                    )

        tested_on_by_finding: dict[str, list[str]] = {}
        for edge in subgraph.get("edges", []):
            if edge.get("type") == "TESTED_ON":
                tested_on_by_finding.setdefault(edge.get("source"), []).append(edge.get("target"))

        for n in subgraph.get("nodes", []):
            label = n.get("label")
            props = n.get("properties", {})
            if label == "Concept":
                graph_facts.append(f"Concept '{props.get('name')}': {props.get('description')}")
            elif label == "Finding":
                claim = props.get("claim")
                fid = n.get("id")
                extras = []
                if fid in tested_on_by_finding:
                    extras.append("Tested on: " + ", ".join(tested_on_by_finding[fid]))
                if fid in metrics_by_finding:
                    extras.append("Metrics: " + "; ".join(metrics_by_finding[fid][:4]))
                suffix = f" ({'; '.join(extras)})" if extras else ""
                graph_facts.append(f"Finding: {claim}{suffix}")
                for snippet in evidence_by_finding.get(fid, [])[:2]:
                    graph_facts.append(f"  Evidence: {snippet[:220]}")
            elif label == "Dataset":
                graph_facts.append(f"Dataset: {props.get('name')} ({props.get('domain', 'general')})")
            elif label == "Metric":
                graph_facts.append(f"Metric: {props.get('name')} = {props.get('value')}")

        graph_context = "\n".join(graph_facts[:30])

        prompt = (
            f"User Research Question:\n{question}\n\n"
            f"Knowledge Graph Context (Entities, Findings, Relations):\n{graph_context or 'None'}\n\n"
            f"Relevant Text Snippets:\n{text_context or 'No direct text matches found.'}\n\n"
            f"Synthesize an evidence-backed, comprehensive scientific answer. "
            f"Mention the supporting concepts, findings, metric values, datasets, and cite the sources where applicable. "
            f"If no relevant context was found in the uploaded documents, clearly state that the uploaded documents do not contain enough information to answer."
        )

        system_prompt = (
            "You are an expert AI Research Assistant specializing in academic literature synthesis. "
            "Formulate precise, evidence-grounded answers based on the provided Knowledge Graph facts and text excerpts. "
            "Structure your response logically with clear sections or key takeaways."
        )

        return llm_service.generate_text(prompt, system_prompt)


graph_rag_engine = MultiLayerGraphRAG()
