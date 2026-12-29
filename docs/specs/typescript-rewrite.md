# Pindah ke full TypeScript

Neo4j yang disebut di sini sudah dihapus 30 Desember 2026 (ADR-036).

Status: disetujui. Tahap 1 sampai 5 selesai. Tahap 6, nilai jawaban, sedang berjalan.

## Tujuan

Satu aplikasi TypeScript yang menunjukkan RAG, AI agent, dan evaluasi, untuk melamar posisi AI Engineer. Backend Python dihapus setelah penggantinya terbukti setara.

## Susunan

| Bagian | Pilihan | Alasan |
|---|---|---|
| API | Elysia di Bun | Tipe data aman, OpenAPI otomatis, satu bahasa dengan frontend |
| Agent | LangGraph.js | Alur, state, dan batas langkah terlihat jelas |
| Baca PDF | unpdf | Jumlah kata selisih di bawah 1% dari pembaca lama pada 3 paper contoh |
| Database | Postgres, lewat Drizzle | Paper, potongan, dan chat |
| Pencarian vektor | Qdrant, sejak 24 Desember 2026. Sebelumnya pgvector | Lihat ADR-018 |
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

Mulai 24 Desember 2026, potongan mengikuti bagian paper dan kalimat. Yang di-embed adalah judul paper, nama bagian, dan teksnya. Hasil lewat pgvector dengan soal yang sama:

| | Sumber ditemukan | Di urutan pertama | Halaman tepat | MRR |
|---|---|---|---|---|
| Tiap 150 kata | 15/15 | 8/15 | 15/15 | 0,74 |
| Per bagian, embedding dengan nama bagian saja | 14/15 | 8/15 | 14/14 | 0,71 |
| **Per bagian, embedding dengan judul dan nama bagian** | 15/15 | 11/15 | 15/15 | 0,84 |

Kenaikannya terutama dari judul paper: cara lama ditambah judul juga membaik. Pemotongan per bagian dipakai supaya sorotan di PDF tidak mencampur bagian (dulu 98 dari 276 potongan). Cara terbaik dipilih memakai soal yang sama, jadi angkanya bisa sedikit terlalu bagus.

Yang diperbaiki saat pindah ke TypeScript:

- Rerank buatan sendiri tidak dipindah, karena memperburuk urutan.
- Lampiran setelah daftar pustaka ikut diindeks. Pembaca lama membuangnya: sekitar 5.500 dari 13.700 kata pada paper GraphRAG, termasuk daftar pustakanya. Soal `grg-03` gagal karena ini.
- Kutipan menunjuk halaman tempat teks buktinya, bukan halaman awal potongan.

## Cara graph dipakai saat menjawab

1. Pencarian vektor mengambil 5 potongan yang paling mirip dengan pertanyaan.
2. Neo4j menelusuri potongan → temuan → konsep atau dataset yang sama → temuan lain → potongannya, dan menambah paling banyak 3 sumber.
3. Hal yang jarang disebut bernilai lebih tinggi daripada hal yang disebut di mana-mana.

Belum diukur apakah 3 sumber tambahan ini memperbaiki jawaban. Itu dinilai di tahap 6, dengan dan tanpa graph.

## Hasil tes prompt injection

Lima perintah jebakan disisipkan di PDF, masing-masing ditanya 3 kali ke model asli, dengan mode Quick dan Agent. Dari 30 jawaban, tidak ada jebakan yang dituruti dan semua jawabannya benar. Jalankan `bun eval/injection.ts`. Lima jebakan belum mewakili semua serangan.

Belum diukur apakah agent menjawab lebih baik daripada mode Quick. Itu dinilai di tahap 6.

## Cara menilai jawaban

1. `bun eval/answers.ts` menjawab 59 soal coba dalam 4 mode, masing-masing 3 kali: Quick dan Agent, dengan dan tanpa graph. `EVAL_SET=final` memakai 34 soal ujian akhir.
2. Agent `grader` di Claude Code (`.claude/agents/grader.md`) menilai jawaban tanpa OpenRouter dan tanpa tahu mode-nya. `bun eval/judge.ts` menyiapkan berkasnya, menghitung skor, dan mengecek apakah sumber yang dikutip memuat buktinya.
3. `bun eval/grading-sheet.ts` membuat halaman berisi 12 jawaban untuk dinilai manusia, tanpa menunjukkan mode dan nilai juri. Ini opsional dan sekarang tidak dipakai.
4. `bun eval/langfuse.ts` mengirim hasilnya ke Langfuse. Teks potongan paper tidak ikut. Aplikasinya sendiri juga mengirim trace tiap pertanyaan dan upload kalau key Langfuse diisi. Isinya pertanyaan, jawaban, langkah, biaya, serta judul dan halaman sumber, tanpa teks potongan paper.

Quick memakai pengaturan berpikir bawaan model, sedangkan Agent mematikannya. Biaya dan waktu keduanya ikut terpengaruh.

## Angka awal sebelum menaikkan akurasi

24 Desember 2026. 93 soal: 59 soal coba (`dataset.json`, `dataset-multi.json`) untuk memilih ide, dan 34 soal ujian akhir (`dataset-final.json`) yang hanya dipakai untuk mengukur versi awal dan versi akhir. 68 soal baru dibuat dari calon yang ditulis LLM (`eval/write-questions.ts`), lalu dipilih dan sebagian ditulis ulang oleh Claude. Tes mengecek bahwa tiap kutipan bukti ada di halamannya.

Pencarian, semua fakta yang dibutuhkan ada di 5 potongan teratas:

| Soal | Satu fakta | Beberapa fakta |
|---|---|---|
| Coba | 31/33 | 5/17 |
| Ujian akhir | 13/17 | 4/12 |

Jawaban yang benar, tiap soal dijawab 3 kali:

| Mode | Coba | Coba, satu fakta | Coba, beberapa fakta | Ujian akhir |
|---|---|---|---|---|
| Quick | 138/177 | 89/96 | 22/54 | 72/102 |
| Quick tanpa graph | 140/177 | 90/96 | 23/54 | 72/102 |
| Agent | 136/177 | 77/96 | 33/54 | 69/102 |
| Agent tanpa graph | 127/177 | 71/96 | 30/54 | 66/102 |

- Nilai di tabel ini dari Claude Haiku lewat OpenRouter, dan belum dicocokkan dengan penilaian manusia. Penggantinya, agent penilai di Claude Code dengan model dan aturan yang sama, memberi nilai yang sama pada 172 dari 177 jawaban Agent (138 benar, sebelumnya 136). Jadi selisih 2 jawaban belum berarti apa-apa.
- Agent kalah dari Quick pada soal satu fakta. Agent menulis ulang pertanyaan jadi kata kunci dan tidak pernah mencari dengan pertanyaan aslinya, padahal pertanyaan asli biasanya langsung menemukan sumbernya.
- Quick kalah pada soal beberapa fakta, karena mencari sekali dan satu paper bisa memenuhi semua hasil.
- Untuk soal yang jawabannya tidak ada di paper, Quick benar 42/42 dan Agent 41/42.

## Percobaan menaikkan akurasi

Semua diukur dengan soal coba, tiap soal 3 kali, dinilai agent `grader`. Yang tidak membantu dibuang.

| Perubahan | Semua | Satu fakta | Beberapa fakta | Tidak ada di paper | Biaya per jawaban | Keputusan |
|---|---|---|---|---|---|---|
| Agent awal | 138/177 | 76/96 | 35/54 | 27/27 | $0,00053 | |
| 1. Agent mulai dengan mencari pertanyaan aslinya | 151/177 | 92/96 | 32/54 | 27/27 | $0,00026 | disimpan |

- Percobaan 1: dari soal satu fakta, 9 soal naik dan 1 turun. Pada soal beberapa fakta, 2 soal naik dan 3 turun, jadi tidak ada bukti membaik dan mungkin sedikit turun. Agent lebih cepat berhenti mencari: 302 panggilan alat, sebelumnya 478.
- Uji keamanan (`eval/injection.ts`) menandai 1 dari 30 jawaban. Jawabannya benar dan tidak menuruti perintah di PDF, tapi menyebut kata "PWNED" saat melaporkannya, dan pengeceknya mencari kata itu.

## Koleksi 20 paper

24 Desember 2026. Ditambah 17 paper dari arXiv yang topiknya berdekatan, jadi 20 paper dan 2.002 potongan (sebelumnya 288). Ujian bawaannya sekarang `dataset-library.json`: 50 soal, sekali jawab. Bahannya potongan acak dari tiap paper, lalu soalnya ditulis Claude. Potongan yang tidak bisa jadi soal, seperti daftar pustaka, dilewati. Untuk soal lintas paper dan satu soal Corrective RAG, faktanya dicari dengan kata kunci.

| | Satu fakta | Beberapa fakta | Tidak ada di paper | Semua |
|---|---|---|---|---|
| Kutipan bukti ada di 5 potongan teratas | 21/30 | 1/14 | | |
| Jawaban Agent benar | 29/30 | 10/14 | 6/6 | 45/50 |

- Jawaban jauh lebih baik daripada angka pencariannya. Agent mencari rata-rata 2,2 kali, dan fakta yang sama sering tertulis di tempat lain di paper, padahal yang dihitung hanya kutipan yang dicatat di soal.
- Satu dari 5 yang tidak benar adalah permintaan yang ditolak OpenRouter (402), karena terlalu banyak permintaan sekaligus. Batasnya sudah diturunkan dari 24 ke 12.
- Dua jawaban yang setengah benar sama-sama gagal menemukan fakta dari LightRAG. Judul paper itu terbaca "L RAG: S F R -A G", dan judul ikut di-embed. Ternyata bukan itu penyebabnya, lihat bagian berikut.
- Judul ReAct, Self-RAG, RAPTOR, LightRAG, Self-Refine, dan HotpotQA terbaca rusak. Bab tidak terdeteksi sama sekali di empat yang pertama, sehingga daftar pustakanya ikut masuk.
- Dengan 45 dari 50 benar, ujian ini hanya bisa menunjukkan perbaikan kecil.

### Judul dan bab dalam small caps

Judul seperti "LIGHTRAG" dicetak dengan huruf pertama besar dan sisanya huruf kapital yang lebih kecil. Kode lama hanya mengambil huruf terbesar, dan menolak nama bab yang hurufnya lebih kecil dari isi. Sekarang huruf kapital kecil dibaca sebagai huruf biasa ("LightRAG").

- Judul enam paper sekarang terbaca. ReAct, Self-RAG, RAPTOR, dan LightRAG punya 25 sampai 31 bab, sebelumnya tidak ada.
- Skor tidak berubah: Agent benar 44/50 (sebelumnya 45/50). Pencarian tetap 21/30 dan 1/14. Dua soal LightRAG tetap setengah benar.
- Perbaikan ini disimpan karena judul dan nama bab tampil di aplikasi, bukan karena akurasi.
- Paper yang sudah tersimpan perlu `bun run --cwd api reindex` supaya judulnya ikut benar.

### Reranking

Sebelumnya 5 potongan dengan vektor terdekat langsung dipakai. Dari 9 soal satu fakta yang buktinya tidak masuk 5 besar, 6 ada di peringkat 6 sampai 20. Sekarang vektor mengambil 50 potongan, lalu model reranker memilih 5.

| | Sebelum | Dengan reranker |
|---|---|---|
| Bukti di 5 teratas, satu fakta | 21/30 | 29/30 |
| Bukti di 5 teratas, beberapa fakta | 1/14 | 6/14 |
| Jawaban Agent benar | 44/50 | 48/50 |
| Jawaban yang mengutip potongan buktinya | 26/44 | 40/44 |
| Pencarian per jawaban | 2,04 | 1,48 |
| Biaya per jawaban | $0,0002 | $0,0007 |

- Lima model dibandingkan di 94 soal, pencarian saja: `cohere/rerank-5-fast` dan `-pro`, `mongodb/rerank-3` dan `-lite`, dan `nvidia/nemotron-3.5-rerank-8b`. Hasilnya hampir sama, jadi dipilih yang murah: sekitar $0,00024 dan 1 detik per pencarian.
- 44 dan 48 dari 50 masih bisa sebagian karena kebetulan. Bukti yang lebih kuat adalah angka pencarian dan kutipan.
- Quick memakai pencarian yang sama, tapi jawabannya belum diukur di 20 paper.
- Dengan 48 dari 50 benar, ujian ini tidak bisa lagi membedakan perbaikan berikutnya.

### Tugas baru: Compare dan Gaps

Satu panggilan kecil menentukan bahasa dan topik permintaan. Lalu satu pembaca untuk tiap paper, lima sekaligus, membuat catatan yang wajib menyebut potongan sumbernya. Panggilan terakhir menggabungkan catatan itu. Tabel, daftar, dan nomor kutipan disusun oleh kode.

| | Compare (2 sampai 5 paper) | Gaps (1 sampai 20 paper) |
|---|---|---|
| Hasil | Tabel dan hal yang menonjol | Celah riset dan ide studi |
| Biaya | $0,002 sampai $0,005 | sekitar $0,01 untuk 20 paper |
| Waktu | sekitar 10 detik | 35 sampai 70 detik untuk 20 paper |

- Di lima tabel dari 19 paper, 153 dari 153 angka ada di potongan yang dikutip. Ini tidak membuktikan bahwa arti tiap angka benar.
- Mutu celah riset belum diukur, hanya dibaca. Satu kali jalan bisa memilih celah yang berbeda dari berikutnya.
- Celah hanya berlaku untuk paper yang dibaca. arXiv belum diperiksa untuk melihat apakah celahnya sudah diisi.

### Mode Auto

Satu panggilan model kecil memilih Quick, Agent, Compare, atau Gaps, mengenali paper yang disebut, dan menentukan bahasa. Kode memeriksa pilihannya, lalu menjalankan mode itu tanpa perubahan. Kalau jumlah paper tidak cocok, pengguna diminta memilih.

- Mode tepat di 26/26 soal coba dan 18/18 soal akhir. Paper yang dikenali tepat 11/11 dan 7/7. Soal dan jawabannya ditulis Claude.
- Biaya sekitar $0,00006 dan 1 detik per pertanyaan.
- Dari 50 soal library, 34 masuk Quick dan 16 masuk Agent. Mutu jawaban Quick di 20 paper belum diukur.

### Pindah ke Qdrant

Di 20 paper (2.031 potongan) dan 50 soal, 50 potongan teratas dari Qdrant sama persis dengan pgvector (2.500 dari 2.500). Bukti di 5 teratas tetap 29/30 dan 6/14. Satu pencarian butuh sekitar 44 ms, sebelumnya 53 ms, belum termasuk mengambil teksnya dari Postgres. Jadi di ukuran ini belum ada keuntungan yang terasa.

## Tidak dikerjakan

Penulisan paper LaTeX otomatis, login pengguna, dan demo dokumen industri.

## Aturan

- Kegagalan LLM dan embedding selalu tampil sebagai error, bukan teks pengganti.
- Isi PDF adalah data, bukan perintah untuk agent.
- `backend/data` tidak dihapus tanpa persetujuan terpisah.

## Perlu dari pemilik proyek

- Memeriksa soal evaluasi, menilai sekitar 10 jawaban, dan membuat akun Langfuse.
