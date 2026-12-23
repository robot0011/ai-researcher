import hashlib
import re
from typing import Any
from app.db.kuzu_client import get_kuzu_client
from app.db.qdrant_client import get_qdrant_client
from app.services.llm import LLMResponseError, llm_service
from app.services.pdf_parser import ParsedPaper, ParsedChunk
from qdrant_client.http import models as qmodels
from app.config import settings


class GraphExtractor:
    @property
    def kuzu(self):
        return get_kuzu_client()

    @property
    def qdrant(self):
        return get_qdrant_client()

    def process_and_index_paper(self, paper_uid: str, parsed: ParsedPaper) -> dict[str, int]:
        embeddings = llm_service.get_embeddings([chk.text for chk in parsed.chunks])
        self._insert_paper_macro_nodes(paper_uid, parsed)
        self._index_chunks_and_sections(paper_uid, parsed, embeddings)
        total_entities = self._extract_semantic_graph(paper_uid, parsed)
        return {
            "total_chunks": len(parsed.chunks),
            "total_entities": total_entities,
            "total_sections": len(parsed.sections),
        }

    def _insert_paper_macro_nodes(self, paper_uid: str, parsed: ParsedPaper):
        q_paper = (
            "CREATE (p:PaperNode {uid: $uid, title: $title, year: 2026, doi: ''});"
        )
        try:
            self.kuzu.execute(q_paper, {"uid": paper_uid, "title": parsed.title[:200]})
        except Exception:
            pass

        for author in parsed.authors:
            cleaned_author = author.strip()
            if not cleaned_author:
                continue
            try:
                self.kuzu.execute(
                    "MERGE (a:AuthorNode {name: $name});",
                    {"name": cleaned_author},
                )
                self.kuzu.execute(
                    "MATCH (p:PaperNode {uid: $puid}), (a:AuthorNode {name: $name}) "
                    "CREATE (p)-[:AUTHORED_BY]->(a);",
                    {"puid": paper_uid, "name": cleaned_author},
                )
            except Exception:
                pass

    def _index_chunks_and_sections(self, paper_uid: str, parsed: ParsedPaper, embeddings: list[list[float]]):
        for sec in parsed.sections:
            try:
                self.kuzu.execute(
                    "CREATE (s:SectionNode {uid: $uid, paper_uid: $puid, title: $title, section_type: $stype});",
                    {
                        "uid": sec.uid,
                        "puid": paper_uid,
                        "title": sec.title[:150],
                        "stype": sec.section_type,
                    },
                )
                self.kuzu.execute(
                    "MATCH (p:PaperNode {uid: $puid}), (s:SectionNode {uid: $suid}) "
                    "CREATE (p)-[:HAS_SECTION]->(s);",
                    {"puid": paper_uid, "suid": sec.uid},
                )
            except Exception:
                pass

        qdrant_points = []
        for chk, embedding in zip(parsed.chunks, embeddings):
            try:
                self.kuzu.execute(
                    "CREATE (c:ChunkNode {uid: $uid, paper_uid: $puid, section_uid: $suid, chunk_index: $idx, text: $text});",
                    {
                        "uid": chk.uid,
                        "puid": paper_uid,
                        "suid": chk.section_uid,
                        "idx": chk.chunk_index,
                        "text": chk.text[:300],
                    },
                )
                self.kuzu.execute(
                    "MATCH (s:SectionNode {uid: $suid}), (c:ChunkNode {uid: $cuid}) "
                    "CREATE (s)-[:CONTAINS_CHUNK]->(c);",
                    {"suid": chk.section_uid, "cuid": chk.uid},
                )
            except Exception:
                pass

            point_id = int(hashlib.sha256(chk.uid.encode("utf-8")).hexdigest()[:15], 16)
            qdrant_points.append(
                qmodels.PointStruct(
                    id=point_id,
                    vector=embedding,
                    payload={
                        "chunk_uid": chk.uid,
                        "paper_uid": paper_uid,
                        "section_uid": chk.section_uid,
                        "section_type": chk.section_type,
                        "text": chk.text,
                        "page_number": chk.page_number,
                        "embedding_model": settings.EMBEDDING_MODEL,
                    },
                )
            )

        if qdrant_points:
            self.qdrant.upsert(
                collection_name=settings.QDRANT_COLLECTION_CHUNKS,
                points=qdrant_points,
            )

    def _extract_semantic_graph(self, paper_uid: str, parsed: ParsedPaper) -> int:
        entity_count = 0
        target_sections = [
            s for s in parsed.sections
            if s.section_type in ("methodology", "introduction", "results", "abstract")
        ]
        if not target_sections:
            target_sections = parsed.sections[:3]

        chunks_by_section: dict[str, list[ParsedChunk]] = {}
        for chk in parsed.chunks:
            chunks_by_section.setdefault(chk.section_uid, []).append(chk)

        def pick_evidence(claim: str, section_uid: str) -> ParsedChunk | None:
            candidates = chunks_by_section.get(section_uid) or list(parsed.chunks)
            if not candidates:
                return None
            claim_words = {
                w for w in re.findall(r"[A-Za-z0-9]+", claim.lower()) if len(w) > 2
            }
            best: ParsedChunk | None = None
            best_score = -1
            for chk in candidates:
                chunk_words = {
                    w for w in re.findall(r"[A-Za-z0-9]+", (chk.text or "").lower()) if len(w) > 2
                }
                score = len(claim_words.intersection(chunk_words))
                if score > best_score:
                    best = chk
                    best_score = score
            return best

        system_prompt = (
            "You are a scientific research extractor. Extract concepts, findings, datasets, metrics, and relationships from the provided paper excerpt. "
            "Return valid JSON matching this schema: "
            "{"
            "  \"concepts\": [{\"name\": str, \"category\": str, \"description\": str}],"
            "  \"findings\": [{\"claim\": str, \"confidence\": float}],"
            "  \"datasets\": [{\"name\": str, \"domain\": str}],"
            "  \"metrics\": [{\"name\": str, \"value\": str}],"
            "  \"relations\": [{\"source\": str, \"target\": str, \"relation\": str}]"
            "}"
        )

        attempted = 0
        unreadable = 0
        for sec in target_sections[:4]:
            excerpt = sec.content[:3000]
            if len(excerpt.strip()) < 100:
                continue

            user_prompt = f"Section: {sec.title}\n\nContent:\n{excerpt}"
            attempted += 1
            try:
                data = llm_service.generate_json(user_prompt, system_prompt)
            except LLMResponseError as e:
                unreadable += 1
                print(f"[Extractor] Skipped section '{sec.title}': {e}")
                continue

            for concept in data.get("concepts", []):
                cname = concept.get("name", "").strip()
                if not cname:
                    continue
                entity_count += 1
                try:
                    self.kuzu.execute(
                        "MERGE (c:ConceptNode {name: $name}) ON CREATE SET c.category = $cat, c.description = $desc;",
                        {
                            "name": cname,
                            "cat": concept.get("category", "General")[:50],
                            "desc": concept.get("description", "")[:200],
                        },
                    )
                    self.kuzu.execute(
                        "MATCH (p:PaperNode {uid: $puid}), (c:ConceptNode {name: $name}) "
                        "MERGE (p)-[:PROPOSES_CONCEPT]->(c);",
                        {"puid": paper_uid, "name": cname},
                    )
                except Exception:
                    pass

            section_findings: list[tuple[str, str]] = []
            section_dataset_names: list[str] = []
            section_metric_names: list[str] = []

            for finding in data.get("findings", []):
                fclaim = finding.get("claim", "").strip()
                if not fclaim:
                    continue
                entity_count += 1
                f_digest = hashlib.sha1(fclaim.encode("utf-8")).hexdigest()[:10]
                f_uid = f"{paper_uid}_fnd_{f_digest}"
                try:
                    self.kuzu.execute(
                        "MERGE (f:FindingNode {uid: $uid}) "
                        "ON CREATE SET f.paper_uid = $puid, f.claim = $claim, f.confidence = $conf "
                        "ON MATCH SET f.claim = $claim, f.confidence = $conf;",
                        {
                            "uid": f_uid,
                            "puid": paper_uid,
                            "claim": fclaim[:300],
                            "conf": float(finding.get("confidence", 0.9)),
                        },
                    )
                    self.kuzu.execute(
                        "MATCH (p:PaperNode {uid: $puid}), (f:FindingNode {uid: $fuid}) "
                        "MERGE (p)-[:EXTRACTED_FINDING]->(f);",
                        {"puid": paper_uid, "fuid": f_uid},
                    )
                    section_findings.append((f_uid, fclaim))
                except Exception:
                    pass

            for dataset in data.get("datasets", []):
                dname = dataset.get("name", "").strip()
                if not dname:
                    continue
                entity_count += 1
                try:
                    self.kuzu.execute(
                        "MERGE (d:DatasetNode {name: $name}) ON CREATE SET d.domain = $domain ON MATCH SET d.domain = coalesce(d.domain, $domain);",
                        {"name": dname, "domain": dataset.get("domain", "")[:50]},
                    )
                    self.kuzu.execute(
                        "MATCH (p:PaperNode {uid: $puid}), (d:DatasetNode {name: $name}) "
                        "MERGE (p)-[:EVALUATES_ON]->(d);",
                        {"puid": paper_uid, "name": dname},
                    )
                    section_dataset_names.append(dname)
                except Exception:
                    pass

            for metric in data.get("metrics", []):
                mname = metric.get("name", "").strip()
                mvalue = str(metric.get("value", "")).strip()
                if not mname and not mvalue:
                    continue
                entity_count += 1
                metric_key = f"{mname or 'metric'} [{paper_uid[-6:]}]"[:100]
                try:
                    self.kuzu.execute(
                        "MERGE (m:MetricNode {name: $name}) "
                        "ON CREATE SET m.value = $value ON MATCH SET m.value = $value;",
                        {"name": metric_key, "value": mvalue[:120]},
                    )
                    section_metric_names.append(metric_key)
                except Exception:
                    pass

            for fuid, _claim in section_findings:
                for mkey in dict.fromkeys(section_metric_names):
                    try:
                        self.kuzu.execute(
                            "MATCH (f:FindingNode {uid: $fuid}), (m:MetricNode {name: $mname}) "
                            "MERGE (f)-[:REPORTS_METRIC]->(m);",
                            {"fuid": fuid, "mname": mkey},
                        )
                    except Exception:
                        pass

                for dname in dict.fromkeys(section_dataset_names):
                    try:
                        self.kuzu.execute(
                            "MATCH (f:FindingNode {uid: $fuid}), (d:DatasetNode {name: $dname}) "
                            "MERGE (f)-[:TESTED_ON]->(d);",
                            {"fuid": fuid, "dname": dname},
                        )
                    except Exception:
                        pass

                chk = pick_evidence(_claim, sec.uid)
                if chk:
                    try:
                        self.kuzu.execute(
                            "MATCH (f:FindingNode {uid: $fuid}), (c:ChunkNode {uid: $cuid}) "
                            "MERGE (f)-[:EVIDENCED_BY]->(c);",
                            {"fuid": fuid, "cuid": chk.uid},
                        )
                    except Exception:
                        pass

            for rel in data.get("relations", []):
                s_name = rel.get("source", "").strip()
                t_name = rel.get("target", "").strip()
                r_type = rel.get("relation", "RELATES_TO").strip()
                if s_name and t_name:
                    try:
                        self.kuzu.execute(
                            "MATCH (a:ConceptNode {name: $s}), (b:ConceptNode {name: $t}) "
                            "CREATE (a)-[:RELATES_TO {relation_type: $rtype}]->(b);",
                            {"s": s_name, "t": t_name, "rtype": r_type[:50]},
                        )
                    except Exception:
                        pass

        if attempted and unreadable == attempted:
            raise LLMResponseError("The language model gave no usable response for any section of this paper.")
        return entity_count


graph_extractor = GraphExtractor()
