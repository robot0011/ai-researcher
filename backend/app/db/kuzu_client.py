import gc
import time
from pathlib import Path
from typing import Any
import kuzu
from app.config import settings

_kuzu_client_instance = None


class KuzuGraphClient:
    def __init__(self, db_path: str, max_retries: int = 5, retry_delay: float = 0.8):
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self.db = None
        self.conn = None

        for attempt in range(max_retries):
            try:
                self.db = kuzu.Database(db_path)
                self.conn = kuzu.Connection(self.db)
                break
            except RuntimeError as e:
                if "lock" in str(e).lower() and attempt < max_retries - 1:
                    time.sleep(retry_delay)
                else:
                    raise

    def close(self):
        self.conn = None
        self.db = None
        gc.collect()

    def execute(self, query: str, parameters: dict[str, Any] | None = None) -> Any:
        if not self.conn:
            return None
        if parameters:
            return self.conn.execute(query, parameters)
        return self.conn.execute(query)

    def init_schema(self):
        if not self.conn:
            return

        node_schemas = [
            "CREATE NODE TABLE IF NOT EXISTS PaperNode(uid STRING, title STRING, year INT64, doi STRING, PRIMARY KEY (uid));",
            "CREATE NODE TABLE IF NOT EXISTS AuthorNode(name STRING, PRIMARY KEY (name));",
            "CREATE NODE TABLE IF NOT EXISTS SectionNode(uid STRING, paper_uid STRING, title STRING, section_type STRING, PRIMARY KEY (uid));",
            "CREATE NODE TABLE IF NOT EXISTS ConceptNode(name STRING, category STRING, description STRING, PRIMARY KEY (name));",
            "CREATE NODE TABLE IF NOT EXISTS FindingNode(uid STRING, paper_uid STRING, claim STRING, confidence DOUBLE, PRIMARY KEY (uid));",
            "CREATE NODE TABLE IF NOT EXISTS DatasetNode(name STRING, domain STRING, PRIMARY KEY (name));",
            "CREATE NODE TABLE IF NOT EXISTS MetricNode(name STRING, value STRING, PRIMARY KEY (name));",
            "CREATE NODE TABLE IF NOT EXISTS ChunkNode(uid STRING, paper_uid STRING, section_uid STRING, chunk_index INT64, text STRING, PRIMARY KEY (uid));",
        ]

        rel_schemas = [
            "CREATE REL TABLE IF NOT EXISTS AUTHORED_BY(FROM PaperNode TO AuthorNode);",
            "CREATE REL TABLE IF NOT EXISTS CITES(FROM PaperNode TO PaperNode);",
            "CREATE REL TABLE IF NOT EXISTS HAS_SECTION(FROM PaperNode TO SectionNode);",
            "CREATE REL TABLE IF NOT EXISTS CONTAINS_CHUNK(FROM SectionNode TO ChunkNode);",
            "CREATE REL TABLE IF NOT EXISTS PROPOSES_CONCEPT(FROM PaperNode TO ConceptNode);",
            "CREATE REL TABLE IF NOT EXISTS EVALUATES_ON(FROM PaperNode TO DatasetNode);",
            "CREATE REL TABLE IF NOT EXISTS TESTED_ON(FROM FindingNode TO DatasetNode);",
            "CREATE REL TABLE IF NOT EXISTS REPORTS_METRIC(FROM FindingNode TO MetricNode);",
            "CREATE REL TABLE IF NOT EXISTS EXTRACTED_FINDING(FROM PaperNode TO FindingNode);",
            "CREATE REL TABLE IF NOT EXISTS RELATES_TO(FROM ConceptNode TO ConceptNode, relation_type STRING);",
            "CREATE REL TABLE IF NOT EXISTS EVIDENCED_BY(FROM FindingNode TO ChunkNode);",
            "CREATE REL TABLE IF NOT EXISTS MENTIONS_CONCEPT(FROM ChunkNode TO ConceptNode);",
        ]

        for stmt in node_schemas + rel_schemas:
            try:
                self.conn.execute(stmt)
            except Exception:
                pass

    def get_subgraph(self, paper_uid: str | None = None, limit: int = 100) -> dict[str, list[dict]]:
        nodes: list[dict] = []
        edges: list[dict] = []
        seen_nodes: set[str] = set()
        seen_edges: set[tuple[str, str, str]] = set()

        if not self.conn:
            return {"nodes": [], "edges": []}

        def add_node(nid: str, label: str, props: dict):
            if nid and nid not in seen_nodes:
                seen_nodes.add(nid)
                nodes.append({"id": nid, "label": label, "properties": props})

        def add_edge(src: str, tgt: str, etype: str):
            key = (src, tgt, etype)
            if src and tgt and key not in seen_edges:
                seen_edges.add(key)
                edges.append({"source": src, "target": tgt, "type": etype})

        paper_query = (
            "MATCH (p:PaperNode {uid: $uid}) RETURN p;"
            if paper_uid
            else "MATCH (p:PaperNode) RETURN p LIMIT $limit;"
        )
        paper_params: dict[str, Any] = {"uid": paper_uid} if paper_uid else {"limit": max(1, limit)}

        matched_papers: list[str] = []
        try:
            res = self.conn.execute(paper_query, paper_params)
            while res.has_next():
                p_node = res.get_next()[0]
                if p_node and p_node.get("uid"):
                    puid = p_node["uid"]
                    if puid not in matched_papers:
                        matched_papers.append(puid)
                    add_node(puid, "Paper", p_node)
        except Exception:
            pass

        relation_queries = [
            (
                "MATCH (p:PaperNode {uid: $uid})-[:PROPOSES_CONCEPT]->(c:ConceptNode) RETURN c;",
                "concept",
            ),
            (
                "MATCH (p:PaperNode {uid: $uid})-[:EXTRACTED_FINDING]->(f:FindingNode) RETURN f;",
                "finding",
            ),
            (
                "MATCH (p:PaperNode {uid: $uid})-[:EVALUATES_ON]->(d:DatasetNode) RETURN d;",
                "dataset",
            ),
            (
                "MATCH (p:PaperNode {uid: $uid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:REPORTS_METRIC]->(m:MetricNode) RETURN f, m;",
                "metric",
            ),
            (
                "MATCH (p:PaperNode {uid: $uid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:EVIDENCED_BY]->(e:ChunkNode) RETURN f, e;",
                "evidence",
            ),
            (
                "MATCH (p:PaperNode {uid: $uid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:TESTED_ON]->(d:DatasetNode) RETURN f, d;",
                "tested_on",
            ),
        ]

        for puid in matched_papers:
            for query, kind in relation_queries:
                try:
                    res = self.conn.execute(query, {"uid": puid})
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
                            dname = target["name"]
                            add_node(dname, "Dataset", target)
                            add_edge(fuid, dname, "TESTED_ON")
                except Exception:
                    pass

        return {"nodes": nodes, "edges": edges}

    def delete_paper(self, paper_uid: str) -> dict[str, int]:
        if not self.conn:
            return {"deleted": 0}

        queries = [
            ("MATCH (p:PaperNode {uid: $uid})-[:HAS_SECTION]->(s:SectionNode)-[:CONTAINS_CHUNK]->(c:ChunkNode) DETACH DELETE c;", {"uid": paper_uid}),
            ("MATCH (p:PaperNode {uid: $uid})-[:HAS_SECTION]->(s:SectionNode) DETACH DELETE s;", {"uid": paper_uid}),
            ("MATCH (p:PaperNode {uid: $uid})-[:EXTRACTED_FINDING]->(f:FindingNode) DETACH DELETE f;", {"uid": paper_uid}),
            ("MATCH (c:ChunkNode {paper_uid: $uid}) DETACH DELETE c;", {"uid": paper_uid}),
            ("MATCH (s:SectionNode {paper_uid: $uid}) DETACH DELETE s;", {"uid": paper_uid}),
            ("MATCH (f:FindingNode {paper_uid: $uid}) DETACH DELETE f;", {"uid": paper_uid}),
            ("MATCH (p:PaperNode {uid: $uid}) DETACH DELETE p;", {"uid": paper_uid}),
            ("MATCH (c:ConceptNode) WHERE NOT (c)<-[:PROPOSES_CONCEPT]-(:PaperNode) DETACH DELETE c;", None),
            ("MATCH (d:DatasetNode) WHERE NOT (d)<-[:EVALUATES_ON]-(:PaperNode) DETACH DELETE d;", None),
            ("MATCH (m:MetricNode) WHERE NOT (m)<-[:REPORTS_METRIC]-(:FindingNode) DETACH DELETE m;", None),
            ("MATCH (a:AuthorNode) WHERE NOT (a)<-[:AUTHORED_BY]-(:PaperNode) DETACH DELETE a;", None),
        ]
        for q, params in queries:
            try:
                self.execute(q, params)
            except Exception:
                pass
        return {"deleted": 1}

    def prune_orphan_papers(self, valid_paper_uids: set[str]) -> list[str]:
        if not self.conn:
            return []
        removed: list[str] = []
        try:
            res = self.conn.execute("MATCH (p:PaperNode) RETURN p.uid;")
            while res.has_next():
                uid = res.get_next()[0]
                if uid and uid not in valid_paper_uids:
                    self.delete_paper(uid)
                    removed.append(uid)
        except Exception:
            pass
        return removed


def get_kuzu_client() -> KuzuGraphClient:
    global _kuzu_client_instance
    if _kuzu_client_instance is None or _kuzu_client_instance.conn is None:
        _kuzu_client_instance = KuzuGraphClient(settings.KUZU_DATABASE_PATH)
    return _kuzu_client_instance


def close_kuzu_client():
    global _kuzu_client_instance
    if _kuzu_client_instance is not None:
        _kuzu_client_instance.close()
        _kuzu_client_instance = None
