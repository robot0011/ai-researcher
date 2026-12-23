from langgraph.graph import StateGraph, END
from app.agent.state import ResearchState
from app.agent.nodes.discovery import arxiv_discovery_node
from app.agent.nodes.reasoner import research_reasoner_node
from app.agent.nodes.latex_writer import latex_writer_node


def build_research_graph():
    builder = StateGraph(ResearchState)

    builder.add_node("discovery", arxiv_discovery_node)
    builder.add_node("reasoner", research_reasoner_node)
    builder.add_node("latex_writer", latex_writer_node)

    builder.set_entry_point("discovery")

    builder.add_edge("discovery", "reasoner")
    builder.add_edge("reasoner", "latex_writer")
    builder.add_edge("latex_writer", END)

    return builder.compile()


research_graph = build_research_graph()


def execute_research_workflow(topic: str, max_papers: int = 3) -> ResearchState:
    initial_state: ResearchState = {
        "topic": topic,
        "max_papers": max_papers,
        "search_queries": [],
        "discovered_papers": [],
        "indexed_paper_uids": [],
        "graph_evidence": {"nodes": [], "edges": []},
        "synthesis_analysis": "",
        "latex_draft": {},
        "review_score": 1.0,
        "review_comments": "",
        "status": "starting",
        "logs": [f"[System] Initializing Autonomous Research Agent for topic: '{topic}'"],
    }

    final_state = research_graph.invoke(initial_state)
    return final_state
