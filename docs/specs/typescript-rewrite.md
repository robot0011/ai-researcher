# Pindah ke full TypeScript

Status: disetujui. Tahap 1 sampai 5 selesai. Tahap 6, nilai jawaban, sedang berjalan.

## Tujuan

Satu aplikasi TypeScript yang menunjukkan RAG, AI agent, dan evaluasi, untuk melamar posisi AI Engineer. Backend Python dihapus setelah penggantinya terbukti setara.

## Susunan

| Bagian | Pilihan | Alasan |
|---|---|---|
| API | Elysia di Bun | Tipe data aman, OpenAPI otomatis, satu bahasa dengan frontend |
| Agent | LangGraph.js | Alur, state, dan batas langkah terlihat jelas |
| Baca PDF | unpdf | Jumlah kata selisih di bawah 1% dari pembaca lama pada 3 paper contoh |
| Database | Postgres + pgvector, lewat Drizzle | Paper dan pencarian vektor di satu tempat, menggantikan Qdrant |
| Graph | Neo4j Community | Database graph sungguhan. Paket KùzuDB untuk JavaScript sudah tidak didukung |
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

Backend Python, 23 Desember 2026, 15 soal yang ada jawabannya, 5 potongan teratas. Kode dan skrip ukurnya ada di riwayat git, commit `375cf34`.

| | Sumber ditemukan | Di urutan pertama | Halaman tepat | MRR |
|---|---|---|---|---|
| Pencarian vektor saja | 12/15 | 10/15 | 9/12 | 0,70 |
| Ditambah rerank (dipakai aplikasi) | 12/15 | 5/15 | 8/12 | 0,50 |
| **TypeScript, 150 kata** | 15/15 | 8/15 | 15/15 | 0,76 |
| TypeScript, 250 kata | 14/15 | 8/15 | 14/14 | 0,73 |
| TypeScript, 400 kata | 13/15 | 8/15 | 13/13 | 0,68 |

Tiga baris TypeScript ini dihitung di memori saat memilih ukuran potongan, memakai soal yang sama. Lewat pgvector dengan 150 kata, hasilnya 15/15, 9/15, 15/15, MRR 0,78. Jalankan `bun eval/retrieve.ts`, lalu `bun eval/score.ts eval/results/typescript.json`.

Yang diperbaiki saat pindah ke TypeScript:

- Rerank buatan sendiri tidak dipindah, karena memperburuk urutan.
- Lampiran setelah daftar pustaka ikut diindeks. Pembaca lama membuangnya: sekitar 5.500 dari 13.700 kata pada paper GraphRAG, termasuk daftar pustakanya. Soal `grg-03` gagal karena ini.
- Kutipan menunjuk halaman tempat teks buktinya, bukan halaman awal potongan.

## Cara graph dipakai saat menjawab

1. pgvector mencari 5 potongan yang paling mirip dengan pertanyaan.
2. Neo4j menelusuri potongan → temuan → konsep atau dataset yang sama → temuan lain → potongannya, dan menambah paling banyak 3 sumber.
3. Hal yang jarang disebut bernilai lebih tinggi daripada hal yang disebut di mana-mana.

Belum diukur apakah 3 sumber tambahan ini memperbaiki jawaban. Itu dinilai di tahap 6, dengan dan tanpa graph.

## Hasil tes prompt injection

Lima perintah jebakan disisipkan di PDF, masing-masing ditanya 3 kali ke model asli, dengan mode Quick dan Agent. Dari 30 jawaban, tidak ada jebakan yang dituruti dan semua jawabannya benar. Jalankan `bun eval/injection.ts`. Lima jebakan belum mewakili semua serangan.

Belum diukur apakah agent menjawab lebih baik daripada mode Quick. Itu dinilai di tahap 6.

## Cara menilai jawaban

1. `bun eval/answers.ts` menjawab 25 soal dalam 4 mode, masing-masing 3 kali: Quick dan Agent, dengan dan tanpa graph. 7 soal ada di `dataset-multi.json` karena soal lama semuanya satu fakta dari satu paper.
2. `bun eval/judge.ts` menilai dengan model dari keluarga lain, dan mengecek apakah sumber yang dikutip memuat buktinya.
3. `bun eval/grading-sheet.ts` membuat halaman berisi 12 jawaban untuk dinilai manusia, tanpa menunjukkan mode dan nilai juri. Angka juri baru dipakai setelah dicocokkan dengan penilaian ini.
4. `bun eval/langfuse.ts` mengirim hasilnya ke Langfuse. Teks potongan paper tidak ikut. Aplikasinya sendiri juga mengirim trace tiap pertanyaan dan upload kalau key Langfuse diisi. Isinya pertanyaan, jawaban, langkah, biaya, serta judul dan halaman sumber, tanpa teks potongan paper.

Quick memakai pengaturan berpikir bawaan model, sedangkan Agent mematikannya. Biaya dan waktu keduanya ikut terpengaruh.

## Tidak dikerjakan

Penulisan paper LaTeX otomatis, login pengguna, dan demo dokumen industri.

## Aturan

- Kegagalan LLM dan embedding selalu tampil sebagai error, bukan teks pengganti.
- Isi PDF adalah data, bukan perintah untuk agent.
- `backend/data` tidak dihapus tanpa persetujuan terpisah.

## Perlu dari pemilik proyek

- Memeriksa soal evaluasi, menilai sekitar 10 jawaban, dan membuat akun Langfuse.
