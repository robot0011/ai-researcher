import re
import pymupdf as fitz
from dataclasses import dataclass, field


@dataclass
class ParsedSection:
    uid: str
    title: str
    section_type: str
    content: str
    page_start: int
    page_end: int
    word_pages: list[int] = field(default_factory=list)


@dataclass
class ParsedChunk:
    uid: str
    section_uid: str
    section_type: str
    chunk_index: int
    text: str
    page_number: int


@dataclass
class ParsedPaper:
    title: str
    authors: list[str] = field(default_factory=list)
    abstract: str = ""
    total_pages: int = 0
    sections: list[ParsedSection] = field(default_factory=list)
    chunks: list[ParsedChunk] = field(default_factory=list)


class PDFParser:
    SECTION_PATTERNS = [
        (r"^(?:abstract)\b", "abstract"),
        (r"^(?:1\.?\s*)?(?:introduction)\b", "introduction"),
        (r"^(?:2\.?\s*)?(?:related\s+work|literature\s+review|background)\b", "related_work"),
        (r"^(?:3\.?\s*)?(?:methodology|method|model|approach|framework)\b", "methodology"),
        (r"^(?:4\.?\s*)?(?:experiments|experimental\s+setup|evaluation)\b", "experiments"),
        (r"^(?:5\.?\s*)?(?:results|findings|discussion)\b", "results"),
        (r"^(?:6\.?\s*)?(?:conclusion|future\s+work)\b", "conclusion"),
        (r"^(?:references|bibliography)\b", "references"),
    ]

    def parse_pdf(self, file_path: str, paper_uid: str) -> ParsedPaper:
        doc = fitz.open(file_path)
        total_pages = len(doc)

        meta = doc.metadata or {}
        raw_title = (meta.get("title") or "").strip()

        pages_text: list[tuple[int, str]] = []
        for pno in range(total_pages):
            page = doc[pno]
            text = page.get_text("text")
            if text.strip():
                pages_text.append((pno + 1, text))

        doc.close()

        if not pages_text:
            return ParsedPaper(title=raw_title or "Untitled Paper", total_pages=total_pages)

        first_page_lines = [line.strip() for line in pages_text[0][1].split("\n") if line.strip()]

        detected_title = raw_title
        if not detected_title and first_page_lines:
            candidate_lines = []
            for line in first_page_lines[:5]:
                if len(candidate_lines) == 0 and len(line) > 5:
                    candidate_lines.append(line)
                elif len(candidate_lines) > 0 and len(candidate_lines) < 3 and not line.lower().startswith("abstract"):
                    candidate_lines.append(line)
                else:
                    break
            detected_title = " ".join(candidate_lines) or "Untitled Paper"

        sections = self._extract_sections(pages_text, paper_uid)
        chunks = self._chunk_sections(sections, paper_uid)

        abstract = ""
        for s in sections:
            if s.section_type == "abstract":
                abstract = s.content[:2000].strip()
                break

        return ParsedPaper(
            title=detected_title,
            authors=[],
            abstract=abstract,
            total_pages=total_pages,
            sections=sections,
            chunks=chunks,
        )

    def _classify_section(self, header: str) -> tuple[bool, str]:
        normalized = header.strip().lower()
        for pat, stype in self.SECTION_PATTERNS:
            if re.search(pat, normalized):
                return True, stype
        return False, "content"

    def _extract_sections(self, pages_text: list[tuple[int, str]], paper_uid: str) -> list[ParsedSection]:
        sections: list[ParsedSection] = []
        current_title = "Preamble / Header"
        current_type = "header"
        current_lines: list[str] = []
        current_word_pages: list[int] = []
        start_page = 1
        current_page = 1

        sec_idx = 0

        for pno, ptext in pages_text:
            current_page = pno
            lines = ptext.split("\n")
            for line in lines:
                stripped = line.strip()
                if not stripped:
                    continue

                is_header, stype = self._classify_section(stripped)
                if is_header and len(stripped) < 80:
                    if current_lines:
                        sec_idx += 1
                        sec_uid = f"{paper_uid}_sec_{sec_idx}"
                        sections.append(
                            ParsedSection(
                                uid=sec_uid,
                                title=current_title,
                                section_type=current_type,
                                content="\n".join(current_lines),
                                page_start=start_page,
                                page_end=current_page,
                                word_pages=current_word_pages,
                            )
                        )
                    current_title = stripped
                    current_type = stype
                    current_lines = []
                    current_word_pages = []
                    start_page = current_page
                else:
                    current_lines.append(stripped)
                    current_word_pages.extend([pno] * len(stripped.split()))

        if current_lines:
            sec_idx += 1
            sec_uid = f"{paper_uid}_sec_{sec_idx}"
            sections.append(
                ParsedSection(
                    uid=sec_uid,
                    title=current_title,
                    section_type=current_type,
                    content="\n".join(current_lines),
                    page_start=start_page,
                    page_end=current_page,
                    word_pages=current_word_pages,
                )
            )

        return sections

    def _chunk_sections(
        self, sections: list[ParsedSection], paper_uid: str, chunk_size: int = 400, overlap: int = 50
    ) -> list[ParsedChunk]:
        chunks: list[ParsedChunk] = []
        chunk_idx = 0

        for sec in sections:
            if sec.section_type == "references":
                continue

            words = sec.content.split()
            if not words:
                continue

            step = max(1, chunk_size - overlap)
            for i in range(0, len(words), step):
                chunk_idx += 1
                chunk_words = words[i : i + chunk_size]
                text = " ".join(chunk_words)
                chunk_uid = f"{paper_uid}_chk_{chunk_idx}"

                chunks.append(
                    ParsedChunk(
                        uid=chunk_uid,
                        section_uid=sec.uid,
                        section_type=sec.section_type,
                        chunk_index=chunk_idx,
                        text=text,
                        page_number=sec.word_pages[i],
                    )
                )

        return chunks
