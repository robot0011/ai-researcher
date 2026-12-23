import re
import json
from typing import Any
from app.config import settings

try:
    from google import genai
    from google.genai import types as genai_types
except ImportError:
    genai = None
    genai_types = None

try:
    from openai import OpenAI
except ImportError:
    OpenAI = None


EMBEDDING_BATCH_SIZE = 64
EMBEDDING_MAX_CHARS = 8000


class LLMError(RuntimeError):
    pass


class LLMResponseError(LLMError):
    pass


class EmbeddingError(LLMError):
    pass


class LLMService:
    def __init__(self):
        self.provider = settings.DEFAULT_LLM_PROVIDER
        self.openrouter_client = None
        self.gemini_client = None
        self.openai_client = None

        if settings.OPENROUTER_API_KEY and OpenAI:
            self.openrouter_client = OpenAI(
                base_url=settings.OPENROUTER_BASE_URL,
                api_key=settings.OPENROUTER_API_KEY,
                default_headers={
                    "HTTP-Referer": "https://ai-researcher.local",
                    "X-Title": "AI Researcher Multi-Layer GraphRAG",
                },
            )

        if settings.GEMINI_API_KEY and genai:
            self.gemini_client = genai.Client(api_key=settings.GEMINI_API_KEY)

        if settings.OPENAI_API_KEY and OpenAI:
            self.openai_client = OpenAI(api_key=settings.OPENAI_API_KEY)

    def is_configured(self) -> bool:
        if self.provider == "openrouter" and settings.OPENROUTER_API_KEY:
            return True
        if self.provider == "gemini" and settings.GEMINI_API_KEY:
            return True
        if self.provider == "openai" and settings.OPENAI_API_KEY:
            return True
        return False

    def _strip_thinking_tags(self, text: str) -> str:
        cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text)
        return cleaned.strip()

    def generate_json(self, prompt: str, system_prompt: str = "") -> dict[str, Any]:
        raw_text = self.generate_text(prompt, system_prompt, json_mode=True)
        cleaned = self._strip_thinking_tags(raw_text)

        if cleaned.startswith("```json"):
            cleaned = cleaned[7:]
        elif cleaned.startswith("```"):
            cleaned = cleaned[3:]
        if cleaned.endswith("```"):
            cleaned = cleaned[:-3]
        cleaned = cleaned.strip()

        candidates = [cleaned]
        match = re.search(r"\{[\s\S]*\}", cleaned)
        if match:
            candidates.append(match.group(0))
        for candidate in candidates:
            try:
                data = json.loads(candidate)
            except json.JSONDecodeError:
                continue
            if isinstance(data, dict):
                return data
        raise LLMResponseError("The language model did not return a valid JSON object.")

    def generate_text(self, prompt: str, system_prompt: str = "", json_mode: bool = False, use_reasoning: bool = False) -> str:
        text = self._request_text(prompt, system_prompt, json_mode, use_reasoning)
        if not text.strip():
            raise LLMResponseError("The language model returned an empty response.")
        return text

    def _request_text(self, prompt: str, system_prompt: str, json_mode: bool, use_reasoning: bool) -> str:
        failure = f"No API key is configured for LLM provider '{self.provider}'."
        if self.provider == "openrouter":
            if not self.openrouter_client:
                raise LLMError("OPENROUTER_API_KEY is empty, so the language model cannot be used.")

            try:
                messages = []
                if system_prompt:
                    messages.append({"role": "system", "content": system_prompt})
                messages.append({"role": "user", "content": prompt})

                model_to_use = (
                    settings.OPENROUTER_REASONING_MODEL if use_reasoning
                    else settings.OPENROUTER_MODEL
                )

                kwargs = {
                    "model": model_to_use,
                    "messages": messages,
                }
                if json_mode and not ("r1" in model_to_use.lower() or "pro" in model_to_use.lower()):
                    kwargs["response_format"] = {"type": "json_object"}

                resp = self.openrouter_client.chat.completions.create(**kwargs)
                raw_content = resp.choices[0].message.content or ""
                return self._strip_thinking_tags(raw_content)
            except Exception as e:
                print(f"[LLM Error] OpenRouter API call failed: {str(e)}")
                raise LLMError(f"OpenRouter API call failed: {e}") from e

        if self.provider == "gemini" and self.gemini_client and genai_types:
            try:
                config_kwargs = {}
                if system_prompt:
                    config_kwargs["system_instruction"] = system_prompt
                if json_mode:
                    config_kwargs["response_mime_type"] = "application/json"

                cfg = genai_types.GenerateContentConfig(**config_kwargs) if config_kwargs else None
                resp = self.gemini_client.models.generate_content(
                    model=settings.GEMINI_MODEL,
                    contents=prompt,
                    config=cfg,
                )
                return resp.text or ""
            except Exception as e:
                failure = f"Gemini API call failed: {e}"
                print(f"[LLM Error] {failure}")

        if self.openai_client and settings.OPENAI_API_KEY:
            try:
                messages = []
                if system_prompt:
                    messages.append({"role": "system", "content": system_prompt})
                messages.append({"role": "user", "content": prompt})

                resp = self.openai_client.chat.completions.create(
                    model=settings.OPENAI_MODEL,
                    messages=messages,
                    response_format={"type": "json_object"} if json_mode else None,
                )
                return resp.choices[0].message.content or ""
            except Exception as e:
                failure = f"OpenAI API call failed: {e}"
                print(f"[LLM Error] {failure}")

        raise LLMError(failure)

    def get_embeddings(self, texts: list[str]) -> list[list[float]]:
        vectors: list[list[float]] = []
        for start in range(0, len(texts), EMBEDDING_BATCH_SIZE):
            batch = [t[:EMBEDDING_MAX_CHARS] for t in texts[start : start + EMBEDDING_BATCH_SIZE]]
            try:
                batch_vectors = self._embed_batch(batch)
            except EmbeddingError:
                raise
            except Exception as e:
                raise EmbeddingError(
                    f"Embedding request to {settings.EMBEDDING_PROVIDER} ({settings.EMBEDDING_MODEL}) failed: {e}"
                ) from e

            if len(batch_vectors) != len(batch):
                raise EmbeddingError(f"Expected {len(batch)} embeddings, received {len(batch_vectors)}")
            for vector in batch_vectors:
                if len(vector) != settings.EMBEDDING_DIMENSION:
                    raise EmbeddingError(
                        f"{settings.EMBEDDING_MODEL} returned {len(vector)} dimensions, "
                        f"but EMBEDDING_DIMENSION is {settings.EMBEDDING_DIMENSION}"
                    )
            vectors.extend(batch_vectors)
        return vectors

    def get_embedding(self, text: str) -> list[float]:
        return self.get_embeddings([text])[0]

    def _embed_batch(self, texts: list[str]) -> list[list[float]]:
        provider = settings.EMBEDDING_PROVIDER

        if provider == "gemini":
            if not self.gemini_client:
                raise EmbeddingError("GEMINI_API_KEY is empty, so embeddings cannot be created.")
            res = self.gemini_client.models.embed_content(
                model=settings.EMBEDDING_MODEL,
                contents=texts,
                config=genai_types.EmbedContentConfig(output_dimensionality=settings.EMBEDDING_DIMENSION),
            )
            return [list(e.values) for e in res.embeddings]

        clients = {"openrouter": self.openrouter_client, "openai": self.openai_client}
        if provider not in clients:
            raise EmbeddingError(f"Unknown EMBEDDING_PROVIDER: {provider}")
        client = clients[provider]
        if not client:
            raise EmbeddingError(f"{provider.upper()}_API_KEY is empty, so embeddings cannot be created.")

        res = client.embeddings.create(
            model=settings.EMBEDDING_MODEL,
            input=texts,
            dimensions=settings.EMBEDDING_DIMENSION,
            encoding_format="float",
        )
        return [d.embedding for d in sorted(res.data, key=lambda d: d.index)]


llm_service = LLMService()
