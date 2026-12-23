import unittest

from app.services.pdf_parser import PDFParser


def words(prefix, count):
    return "\n".join(f"{prefix}{i}" for i in range(count))


class ChunkPageTests(unittest.TestCase):
    def chunks(self, pages):
        parser = PDFParser()
        return parser._chunk_sections(parser._extract_sections(pages, "p"), "p")

    def test_chunk_cites_the_page_it_starts_on(self):
        chunks = self.chunks([(1, "Introduction\n" + words("a", 350)), (2, words("b", 350)), (4, words("c", 350))])
        self.assertEqual([c.text.split()[0] for c in chunks], ["a0", "b0", "c0"])
        self.assertEqual([c.page_number for c in chunks], [1, 2, 4])

    def test_heading_at_page_end_cites_the_page_with_its_text(self):
        chunks = self.chunks([(1, "Introduction\n" + words("a", 10) + "\nConclusion"), (2, words("b", 10))])
        self.assertEqual([(c.section_type, c.page_number) for c in chunks], [("introduction", 1), ("conclusion", 2)])


if __name__ == "__main__":
    unittest.main()
