import unittest
from types import SimpleNamespace
from unittest.mock import patch

import app.main  # noqa: F401
from app.agent.nodes.latex_writer import latex_writer_node
from app.config import settings
from app.services.extractor import graph_extractor
from app.services.graph_rag import graph_rag_engine
from app.services.llm import EmbeddingError, LLMError, LLMResponseError, llm_service


def reply(text):
    return patch.object(llm_service, "_request_text", return_value=text)


class LLMTests(unittest.TestCase):
    def test_missing_key_raises(self):
        with patch.object(llm_service, "provider", "openrouter"), patch.object(llm_service, "openrouter_client", None):
            with self.assertRaises(LLMError):
                llm_service.generate_text("x")

    def test_unusable_replies_raise(self):
        for text in ("", "not json", "[1]"):
            with self.subTest(text=text), reply(text), self.assertRaises(LLMResponseError):
                llm_service.generate_json("x")

    def test_fenced_json_is_read(self):
        with reply('```json\n{"a": 1}\n```'):
            self.assertEqual(llm_service.generate_json("x"), {"a": 1})

    def test_incomplete_draft_raises(self):
        with reply("{}"), self.assertRaises(LLMResponseError):
            latex_writer_node({"topic": "t"})


class EmbeddingTests(unittest.TestCase):
    def test_wrong_dimension_raises(self):
        with patch.object(llm_service, "_embed_batch", return_value=[[0.1, 0.2]]):
            with self.assertRaises(EmbeddingError):
                llm_service.get_embedding("x")

    def test_long_input_is_batched_in_order(self):
        def embed(batch):
            return [[float(t)] * settings.EMBEDDING_DIMENSION for t in batch]

        with patch.object(llm_service, "_embed_batch", side_effect=embed) as call:
            vectors = llm_service.get_embeddings([str(i) for i in range(70)])
        self.assertEqual(call.call_count, 2)
        self.assertEqual([v[0] for v in vectors], [float(i) for i in range(70)])


class PipelineTests(unittest.TestCase):
    def paper(self):
        sections = [
            SimpleNamespace(uid=f"s{i}", title=f"S{i}", content="word " * 60, section_type="results") for i in range(2)
        ]
        return SimpleNamespace(sections=sections, chunks=[])

    def test_extraction_fails_when_every_section_is_unreadable(self):
        with reply("bad"), self.assertRaises(LLMResponseError):
            graph_extractor._extract_semantic_graph("p", self.paper())

    def test_extraction_tolerates_one_unreadable_section(self):
        with patch.object(llm_service, "_request_text", side_effect=["bad", '{"concepts": []}']):
            self.assertEqual(graph_extractor._extract_semantic_graph("p", self.paper()), 0)

    def test_chat_reports_failure_and_keeps_sources(self):
        source = {"paper_uid": "p", "text": "t", "score": 0.9}
        with (
            patch.object(graph_rag_engine, "_retrieve_vector_chunks", return_value=[source]),
            patch.object(graph_rag_engine, "_retrieve_subgraph", return_value={"nodes": [], "edges": []}),
            patch.object(llm_service, "_request_text", side_effect=LLMError("no credits")),
        ):
            result = graph_rag_engine.query("q", paper_uid="p")
        self.assertIn("no credits", result["answer"])
        self.assertEqual(len(result["citations"]), 1)


if __name__ == "__main__":
    unittest.main()
