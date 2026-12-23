from typing import Any
from app.db.kuzu_client import get_kuzu_client
from app.services.llm import llm_service
from app.agent.state import ResearchState


class ResearchReasonerNode:
    def __init__(self):
        pass

    def __call__(self, state: ResearchState) -> dict:
        topic = state.get("topic", "")
        indexed_uids = state.get("indexed_paper_uids", [])
        logs = list(state.get("logs", []))

        logs.append(f"[Reasoner] Executing multi-layer graph traversal for {len(indexed_uids)} papers")

        kuzu = get_kuzu_client()
        nodes = []
        edges = []
        seen_nodes = set()

        for puid in indexed_uids:
            q = (
                "MATCH (p:PaperNode {uid: $puid}) "
                "OPTIONAL MATCH (p)-[:PROPOSES_CONCEPT]->(c:ConceptNode) "
                "OPTIONAL MATCH (p)-[:EXTRACTED_FINDING]->(f:FindingNode) "
                "OPTIONAL MATCH (p)-[:EVALUATES_ON]->(d:DatasetNode) "
                "RETURN p, c, f, d LIMIT 30;"
            )
            try:
                res = kuzu.execute(q, {"puid": puid})
                while res.has_next():
                    row = res.get_next()
                    p_node, c_node, f_node, d_node = row[0], row[1], row[2], row[3]

                    if p_node and p_node.get("uid") not in seen_nodes:
                        seen_nodes.add(p_node["uid"])
                        nodes.append({"id": p_node["uid"], "label": "Paper", "properties": p_node})

                    if c_node and c_node.get("name") and c_node["name"] not in seen_nodes:
                        seen_nodes.add(c_node["name"])
                        nodes.append({"id": c_node["name"], "label": "Concept", "properties": c_node})
                        edges.append({"source": p_node["uid"], "target": c_node["name"], "type": "PROPOSES"})

                    if f_node and f_node.get("uid") and f_node["uid"] not in seen_nodes:
                        seen_nodes.add(f_node["uid"])
                        nodes.append({"id": f_node["uid"], "label": "Finding", "properties": f_node})
                        edges.append({"source": p_node["uid"], "target": f_node["uid"], "type": "FINDS"})

                    if d_node and d_node.get("name") and d_node["name"] not in seen_nodes:
                        seen_nodes.add(d_node["name"])
                        nodes.append({"id": d_node["name"], "label": "Dataset", "properties": d_node})
                        edges.append({"source": p_node["uid"], "target": d_node["name"], "type": "EVALUATES_ON"})
            except Exception:
                pass

            enrichment = [
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:REPORTS_METRIC]->(m:MetricNode) "
                    "RETURN f, m LIMIT 30;",
                    "Metric",
                ),
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:EVIDENCED_BY]->(e:ChunkNode) "
                    "RETURN f, e LIMIT 30;",
                    "Evidence",
                ),
                (
                    "MATCH (p:PaperNode {uid: $puid})-[:EXTRACTED_FINDING]->(f:FindingNode)-[:TESTED_ON]->(d:DatasetNode) "
                    "RETURN f, d LIMIT 30;",
                    "TESTED_ON",
                ),
            ]
            seen_edges = {(e["source"], e["target"], e["type"]) for e in edges}
            for query, kind in enrichment:
                try:
                    res = kuzu.execute(query, {"puid": puid})
                    while res.has_next():
                        f_node, target = res.get_next()
                        if not (f_node and f_node.get("uid") and target):
                            continue
                        fuid = f_node["uid"]
                        if fuid not in seen_nodes:
                            seen_nodes.add(fuid)
                            nodes.append({"id": fuid, "label": "Finding", "properties": f_node})
                        if kind == "Metric" and target.get("name"):
                            mid = f"metric:{target['name']}"
                            if mid not in seen_nodes:
                                seen_nodes.add(mid)
                                nodes.append({"id": mid, "label": "Metric", "properties": target})
                            ekey = (fuid, mid, "REPORTS_METRIC")
                            if ekey not in seen_edges:
                                seen_edges.add(ekey)
                                edges.append({"source": fuid, "target": mid, "type": "REPORTS_METRIC"})
                        elif kind == "Evidence" and target.get("uid"):
                            eid = f"chunk:{target['uid']}"
                            if eid not in seen_nodes:
                                seen_nodes.add(eid)
                                nodes.append({"id": eid, "label": "Evidence", "properties": target})
                            ekey = (fuid, eid, "EVIDENCED_BY")
                            if ekey not in seen_edges:
                                seen_edges.add(ekey)
                                edges.append({"source": fuid, "target": eid, "type": "EVIDENCED_BY"})
                        elif kind == "TESTED_ON" and target.get("name"):
                            dname = target["name"]
                            if dname not in seen_nodes:
                                seen_nodes.add(dname)
                                nodes.append({"id": dname, "label": "Dataset", "properties": target})
                            ekey = (fuid, dname, "TESTED_ON")
                            if ekey not in seen_edges:
                                seen_edges.add(ekey)
                                edges.append({"source": fuid, "target": dname, "type": "TESTED_ON"})
                except Exception:
                    pass

        graph_evidence = {"nodes": nodes, "edges": edges}
        logs.append(f"[Reasoner] Extracted {len(nodes)} graph entities and {len(edges)} relations")

        papers_meta = state.get("discovered_papers", [])
        papers_summary = "\n\n".join([
            f"Paper: {p.get('title')} ({p.get('published')})\nAuthors: {', '.join(p.get('authors', []))}\nAbstract: {p.get('summary')}"
            for p in papers_meta
        ])

        synthesis_prompt = (
            f"You are a Principal AI Scientist. Analyze these literature sources and Knowledge Graph facts on topic: '{topic}'.\n\n"
            f"Papers Summary:\n{papers_summary}\n\n"
            f"Knowledge Graph Entities Count: {len(nodes)}\n\n"
            "Produce an in-depth scientific synthesis covering:\n"
            "1. State-of-the-art methodology overview\n"
            "2. Comparative benchmark findings & trade-offs\n"
            "3. Critical research gaps and unresolved limitations in existing work\n"
            "4. A novel, concrete technical hypothesis or proposed framework to address these gaps."
        )

        system_instruction = (
            "You are an academic researcher writing rigorous, peer-reviewed literature synthesis. "
            "Be precise, reference the methodologies by name, and argue logically based on evidence."
        )

        logs.append("[Reasoner] Synthesizing literature review & research gaps using DeepSeek-R1 reasoning engine")
        synthesis = llm_service.generate_text(synthesis_prompt, system_instruction, use_reasoning=True)

        return {
            "graph_evidence": graph_evidence,
            "synthesis_analysis": synthesis,
            "status": "reasoning_completed",
            "logs": logs,
        }


research_reasoner_node = ResearchReasonerNode()
