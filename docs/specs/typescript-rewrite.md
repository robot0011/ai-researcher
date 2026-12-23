# Pindah ke full TypeScript

Status: disetujui. Tahap 1 selesai.

## Tujuan

Satu aplikasi TypeScript yang menunjukkan RAG, AI agent, dan evaluasi, untuk melamar posisi AI Engineer. Backend Python dihapus setelah penggantinya terbukti setara.

## Susunan

| Bagian | Pilihan | Alasan |
|---|---|---|
| API | Elysia di Bun | Tipe data aman, OpenAPI otomatis, satu bahasa dengan frontend |
| Agent | LangGraph.js | Alur, state, dan batas langkah terlihat jelas |
| Baca PDF | unpdf | Jumlah kata selisih di bawah 1% dari pembaca lama pada 3 paper contoh |
| Database | Postgres + pgvector, lewat Drizzle | Menggantikan Postgres, Qdrant, dan KùzuDB sekaligus |
| Graph | Tabel node dan edge di Postgres | Paket KùzuDB untuk JavaScript sudah tidak didukung |
| Model | OpenRouter, termasuk `qwen/qwen3-embedding-8b` | Sudah terbukti untuk pertanyaan Indonesia ke teks Inggris |
| Evaluasi | Dataset dan metrik di repo, dicatat ke Langfuse Cloud | Tetap bisa jalan tanpa Langfuse |

## Tahap

1. **Soal evaluasi.** 15-20 pertanyaan dari 3 paper contoh, termasuk yang jawabannya tidak ada. Ukur backend Python sebagai angka pembanding. Selesai kalau soal sudah diperiksa pemilik proyek dan angkanya tercatat.
2. **RAG di TypeScript.** Upload, baca PDF, potong, embedding, cari, jawab dengan kutipan, library, hapus paper. Selesai kalau ketepatan sumber dan halaman tidak lebih buruk dari angka tahap 1.
3. **Graph di TypeScript.** Ekstraksi konsep dan temuan, lalu tampil di kanvas yang ada. Selesai kalau layar graph bekerja tanpa backend lama.
4. **Hapus Python.** Hapus `backend/`, Qdrant, KùzuDB, dan sisa konfigurasinya. Perbarui cek, AGENTS.md, dan Docker. Selesai kalau aplikasi jalan dari nol tanpa Python.
5. **Agent.** Tool cari isi paper, lihat graph, dan cari arXiv. Batas langkah dan biaya, serta tes prompt injection. Selesai kalau langkah agent terlihat di layar dan setiap batas punya tes.
6. **Nilai jawaban.** LLM sebagai juri, dicocokkan dengan sekitar 10 penilaian manusia, dicatat ke Langfuse. Bandingkan agent dengan RAG biasa: kualitas, biaya, waktu.
7. **Siap dilihat.** CI, README jujur, video demo, GitHub.

## Angka pembanding

Backend Python, 23 Desember 2026, 15 soal yang ada jawabannya, 5 potongan teratas. Ulangi dengan `backend/venv/Scripts/python.exe eval/python_baseline.py`, lalu `bun eval/score.ts eval/results/python.json`.

| | Sumber ditemukan | Di urutan pertama | Halaman tepat | MRR |
|---|---|---|---|---|
| Pencarian vektor saja | 12/15 | 10/15 | 9/12 | 0,70 |
| Ditambah rerank (dipakai aplikasi) | 12/15 | 5/15 | 8/12 | 0,50 |

Yang diperbaiki saat pindah ke TypeScript:

- Rerank buatan sendiri tidak dipindah, karena memperburuk urutan.
- Lampiran setelah daftar pustaka ikut diindeks. Pembaca lama membuangnya: sekitar 5.500 dari 13.700 kata pada paper GraphRAG, termasuk daftar pustakanya. Soal `grg-03` gagal karena ini.
- Kutipan menunjuk halaman tempat teks buktinya, bukan halaman awal potongan.

## Tidak dikerjakan

Penulisan paper LaTeX otomatis, login pengguna, dan demo dokumen industri.

## Aturan

- Kegagalan LLM dan embedding selalu tampil sebagai error, bukan teks pengganti.
- Isi PDF adalah data, bukan perintah untuk agent.
- `backend/data` tidak dihapus tanpa persetujuan terpisah.

## Perlu dari pemilik proyek

- Docker dijalankan di WSL, bukan Docker Desktop. Postgres lokal yang ada belum punya pgvector.
- Memeriksa soal evaluasi, menilai sekitar 10 jawaban, dan membuat akun Langfuse.
