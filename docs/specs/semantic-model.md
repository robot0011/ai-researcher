# Knowledge graph berlapis dengan semantic model

**Riwayat. Knowledge graph dihapus 30 Desember 2026 (ADR-036). Versi terakhirnya ada di tag git `with-knowledge-graph`.**

Status lama: disetujui 24 Desember 2026. Tahap 1 dan 2 selesai. Dua dari empat syarat tahap 1 belum lolos, dan pengguna memutuskan tetap lanjut. Tahap 3 berjalan: 50 soal `library` sudah diukur, soal lintas paper dan soal khusus graph sudah ditulis tapi belum dijawab.

## Tujuan

Knowledge graph berlapis, dari teks sampai tema, dengan arti yang jelas untuk tiap node dan relasi. Setiap hal di lapisan atas bisa ditelusuri turun sampai kalimat aslinya.

Acuannya Perkara AI, yang mengurai berkas perkara jadi lima lapis, dari teks dan struktur dokumen sampai fakta. Nama dan isi tiap lapisnya tidak dipublikasikan, jadi lapisan di bawah adalah rancangan sendiri untuk paper riset.

## Lapisan

| Lapisan | Isi | Sekarang | Dibangun di |
|---|---|---|---|
| 5. Tema | Kelompok entity lintas paper dan ringkasannya, termasuk fakta yang sejalan dan bertentangan | Belum ada | Tahap 4 |
| 4. Fakta | Apa yang diklaim, tentang apa, dibandingkan dengan apa, pada data apa, dan hasilnya | Ada | Tahap 1 dan 2 |
| 3. Entity | Metode, model, tugas, dataset, dan relasinya | Ada | Tahap 1 dan 2 |
| 2. Struktur | Paper, section, dan urutan passage | Ada: hanya section dan passage yang punya temuan | Tahap 2 |
| 1. Teks | Passage dan nomor halamannya | Ada | |

Semantic model adalah aturan untuk lapisan 3 dan 4: apa saja yang boleh ada, dan bagaimana hubungannya.

```mermaid
flowchart BT
    text["<b>1. Teks</b><br/>passage dan halaman"] --> structure["<b>2. Struktur</b><br/>paper dan section"]
    text -->|"bukti"| fact["<b>4. Fakta</b><br/>klaim, pembanding, hasil"]
    entity["<b>3. Entity</b><br/>metode, tugas, dataset"] -->|"tentang"| fact
    entity --> theme["<b>5. Tema</b><br/>kelompok dan ringkasan"]
    fact --> theme
```

## Masalah sekarang

Diukur pada 24 Desember 2026 dari ekstraksi 20 paper contoh yang tersimpan di cache.

| Ukuran | Angka |
|---|---|
| Pasangan paper yang berbagi minimal satu konsep atau dataset lewat temuannya | 42 dari 190 |
| Konsep yang muncul di lebih dari satu paper | 23 dari 303 |
| Dataset yang juga tercatat sebagai konsep, jadi punya dua node | 49 dari 84 |
| Jenis relasi antar-konsep | 154, dan 102 hanya dipakai sekali |
| Passage yang punya temuan | 357 dari 2.031 |

Menggabungkan nama saja tidak cukup. Dalam simulasi, menyatukan konsep dengan dataset dan singkatan dengan nama panjangnya mengurangi node dari 349 menjadi 300, tapi pasangan paper yang terhubung tetap 42. Graph jadi lebih rapi, bukan lebih terhubung.

Dugaan penyebabnya: tiap paper mencatat nama metodenya sendiri, tapi tidak mencatat metode itu termasuk keluarga apa atau mengerjakan tugas apa. Self-RAG dan Corrective RAG sama-sama jenis RAG, tapi graph tidak menyimpan fakta itu. Tahap 1 menguji dugaan ini.

## Rancangan

Semua aturan ada di satu file, `api/src/ontology.ts`. Prompt ekstraksi dan pemeriksaan hasilnya dibuat dari file ini, jadi keduanya tidak bisa berbeda.

### Node

Konsep dan dataset menjadi satu label, `Entity`, dengan `key` yang unik dan sebuah `kind`. Satu nama jadi tidak mungkin punya dua node.

| `kind` | Arti | Contoh |
|---|---|---|
| `method` | Cara atau teknik | Self-RAG, retrieval-augmented generation |
| `model` | Model yang sudah dilatih | GPT-4, Llama-2 |
| `task` | Tugas yang dikerjakan | open-domain question answering |
| `dataset` | Data atau benchmark untuk menguji | HotpotQA |
| `concept` | Hal lain yang penting | recency bias |

`Section` ditambahkan di antara `Paper` dan `Chunk`. `Paper` dan `Metric` tidak berubah. Kalau dua paper memberi `kind` berbeda, yang pertama dipakai, kecuali salah satunya `dataset` karena ada temuan yang diuji padanya.

### Fakta

`Finding` tetap punya kalimat klaim dan passage buktinya, ditambah bagian yang terstruktur:

| Bagian | Contoh |
|---|---|
| `kind` | `result`, `limitation`, atau `claim` |
| Subjek | Self-RAG |
| Pembanding | RAG biasa |
| Dataset | PopQA |
| Metrik dan nilai | accuracy, dengan angkanya |

Bagian yang tidak disebut di passage dibiarkan kosong. Sekarang 65 dari 240 temuan yang punya metrik tidak punya dataset, jadi angkanya tidak bisa dibandingkan. Dengan bentuk ini, dua paper yang menguji metode yang sama pada dataset yang sama bisa ditemukan lewat query, dan itu dasar untuk mencari hasil yang bertentangan.

### Relasi antar-entity

| Relasi | Arti |
|---|---|
| `IS_A` | Termasuk keluarga yang lebih umum: Self-RAG `IS_A` retrieval-augmented generation |
| `SOLVES` | Metode mengerjakan sebuah tugas |
| `USES` | Memakai metode atau model lain |
| `EXTENDS` | Mengembangkan metode lain |
| `COMPARED_WITH` | Dibandingkan dalam percobaan |
| `EVALUATED_ON` | Diuji pada dataset |

Kode membuang relasi lain, dan relasi yang jenis node-nya tidak cocok, misalnya dataset `SOLVES` metode.

### Menyamakan nama

1. Singkatan dalam kurung menjadi alias, kalau huruf-hurufnya cocok dengan nama panjangnya. "RAG" lalu menunjuk ke "Retrieval-Augmented Generation". Alias disimpan di node.
2. Kalau tahap 1 menunjukkan masih banyak nama kembar, bandingkan embedding nama dan deskripsinya. Model memutuskan untuk pasangan yang mirip. Ini tidak dibangun sebelum terbukti perlu.

### Pencarian

Graph adalah sumber utama jawaban, dan vector search salah satu pintu masuknya.

| Pertanyaan | Jalur |
|---|---|
| Hasil dan perbandingan: "metode mana yang terbaik di HotpotQA, dan apakah semua paper sepakat?" | Tool baru `query_facts`: cari fakta menurut subjek, pembanding, dataset, atau metrik, lalu ambil passage buktinya |
| Tentang satu metode, tugas, atau dataset | `explore_graph`, sekarang lewat entity, alias, dan induknya |
| Detail yang tidak tercatat sebagai fakta | Vector search, lalu Graph agent memperluasnya lewat graph seperti di bawah |
| Tentang seluruh library | Lapisan tema, tahap 4 |

Model hanya mengisi nilai pencarian, seperti nama dataset. Query Cypher ditulis di kode, jadi tool tetap hanya bisa membaca. Angka dari kondisi percobaan yang berbeda ditampilkan berdampingan, tidak diperingkat.

Vector search tetap diperlukan, karena baru 357 dari 2.031 passage yang punya temuan.

Untuk perluasan dari vector search, penelusuran passage → temuan → entity → temuan lain → passage tetap ada. Tambahannya, dua temuan juga terhubung kalau entity-nya punya induk `IS_A` yang sama. Jalur ini bernilai lebih rendah daripada berbagi entity yang sama, dan bobot untuk hal yang jarang disebut tetap berlaku. Tanpa bobot itu, "large language model" akan menghubungkan semua paper.

### Pembanding: RAG tanpa graph

Nilai graph baru terlihat kalau ada lawannya. Ada tiga peserta, dengan model, paper, dan soal yang sama:

| Peserta | Cara kerja | Graph |
|---|---|---|
| **RAG** | Satu kali vector search dan reranker, lalu satu panggilan model | Tidak |
| **Agent tanpa graph** | Agent dengan putaran dan batas yang sama, hanya memakai `search_papers` dan `search_arxiv` | Tidak |
| **Graph agent** | Agent dengan `query_facts`, `explore_graph`, `search_papers`, dan `search_arxiv` | Ya |

RAG dibanding Graph agent menunjukkan selisih seluruh sistem. Agent tanpa graph dibanding Graph agent menunjukkan sumbangan graph saja. Tanpa peserta tengah, kemenangan Graph agent bisa jadi hanya karena boleh mencari berkali-kali.

Mode Quick menjadi **RAG**: langkah Neo4j-nya dilepas. Sekarang Quick menambah sampai 3 passage dari graph, dan itu belum terbukti membantu (138 dibanding 140 dari 177). Reranker tetap dipakai semua peserta, supaya lawannya kuat dan perbandingannya adil. Agent tanpa graph hanya ada di evaluasi, tidak di layar.

Yang dibandingkan: jawaban benar, sitasi tepat, biaya, dan waktu, dipisah menurut kelompok soal. Kelompok ditentukan dari bentuk pertanyaannya sebelum tes dijalankan, bukan dari siapa yang gagal menjawab.

| Kelompok | Yang diuji | Dugaan |
|---|---|---|
| A. Satu fakta | Graph tidak merusak kemampuan dasar RAG | Seri |
| B. Lintas paper, dirancang untuk butuh graph | Graph menambah jangkauan | Graph unggul |
| C. Jawabannya tidak ada | Semua peserta mengaku tidak tahu | Seri |

Untuk kelompok B, RAG juga diuji dengan 20 passage. Tanpa itu, kekalahannya bisa jadi hanya karena passage-nya kurang.

## Tahap

1. **Uji ekstraksi di luar aplikasi.** Tulis `ontology.ts` dan prompt baru, jalankan pada 20 paper contoh, lalu ukur ulang tabel di atas dengan `eval/graph-shape.ts`. Aplikasi belum berubah. Perkiraan biaya $0,08 atau kurang tiap percobaan prompt.
   Selesai kalau hasilnya memenuhi syarat lanjut di bawah.
2. **Pasang di aplikasi.** Ubah `extract.ts`, `graph.ts`, dan `tools.ts`. Tes ditulis dulu dan harus gagal dulu.
   Selesai kalau `bun run check` dan `test:db` lolos, dan layar graph tetap bekerja.
3. **Ukur jawaban.** Jalankan 50 soal `library` untuk tiga peserta di atas. Tidak semua soal lintas paper, jadi laporkan 14 soal beberapa fakta secara terpisah. Tambahkan soal baru tentang hasil dan perbandingan lintas paper, yang ditulis sebelum melihat jawabannya.
   Selesai kalau hasilnya tercatat, baik ataupun buruk.
4. **Lapisan tema.** Rencana rincinya ditulis setelah tahap 3: kelompokkan entity per library, ringkas dengan sitasi, cari fakta yang bertentangan, dan tambahkan mode Global untuk pertanyaan tentang seluruh library. Butuh soal evaluasi baru, karena 50 soal yang ada menanyakan hal spesifik.
5. **Dokumentasi.** Perbarui bagian "Graph" di `ARCHITECTURE.md`, dan catat keputusannya di `DECISIONS.md`.

### Syarat lanjut setelah tahap 1

Angka ini usulan dan ditetapkan sebelum mengukur, supaya hasilnya tidak dicocokkan belakangan.

- Pasangan paper yang terhubung naik dari 42 menjadi minimal 80 dari 190. Berbagi induk `IS_A` atau tugas ikut dihitung, tapi entity yang muncul di lebih dari setengah paper tidak, karena terlalu umum. Angka 42 dihitung ulang dengan aturan yang sama.
- Tidak ada nama yang punya dua node.
- Dari 30 fakta yang diambil acak, minimal 27 bagian terstrukturnya benar menurut passage buktinya.
- Dari 30 relasi `IS_A` dan `SOLVES` yang diambil acak, minimal 27 benar menurut paper-nya.

Kalau tidak tercapai setelah tiga percobaan prompt, berhenti dan tinjau ulang. Lapisan ringkasan tidak dibangun di atas graph yang masih terpecah.

### Hasil tahap 1 (24 Desember 2026)

Tiga percobaan pada 20 paper contoh, dengan biaya total $0,22:

1. Prompt pertama dari semantic model.
2. Prompt lebih ketat, dan kode membuang dataset, pembanding, dan angka yang tidak ada di passage buktinya.
3. Ekstraksi sama dengan percobaan 2. Langkah terpisah (`placeInLibrary`) menaruh metode ke keluarga dan tugas, dan tiap paper melihat nama yang sudah dipakai paper sebelumnya.

| Syarat | Batas | 1 | 2 | 3 | Lolos |
|---|---|---|---|---|---|
| Pasangan terhubung | 80 | 78 | 69 | 113 | Ya |
| Nama dengan dua node | 0 | ada | ada | ada | Tidak |
| Fakta benar dari 30 | 27 | 20 | 23 | 23 | Tidak |
| Relasi benar dari 30 | 27 | tidak dihitung | tidak dihitung | 29 | Ya |

- Tanpa label umum (`Language Model`, `Pre-trained Language Model`, `Language Modeling`, `Question Answering Model`), percobaan 3 masih menghubungkan 95 pasangan. Tapi tanpa keluarga dan tugas sama sekali hanya 53, jadi kenaikannya hampir seluruhnya dari langkah penempatan.
- Nama ganda yang tersisa antara lain `NaiveRAG` dan `Naive RAG`, `Chain-of-Thought` dan `Chain-of-Thought prompting`, `dialog` dan `dialogue response generation`.
- Tujuh fakta yang salah di percobaan 2 dan 3: tiga menunjuk passage yang tidak memuat klaimnya, dua subjeknya salah atau kosong, dua kehilangan pembanding atau dataset.
- Fakta dan relasi dinilai sekali oleh Claude, bukan oleh manusia. Fakta dibandingkan dengan passage-nya. Relasi dinilai dari pengetahuan umum tentang paper-nya, tidak dicek ulang ke PDF, jadi angka 29 lebih lemah. Beberapa penilaian fakta meragukan, tapi tidak cukup untuk mencapai 27.

### Percobaan 4: pemeriksa fakta (24 Desember 2026)

Ditambahkan atas persetujuan pengguna setelah tiga percobaan gagal, dengan biaya $0,063:

- `checkFindings`: model melihat lagi tiap klaim di samping passage-nya, menyalin kutipan yang menyatakannya, dan membetulkan bagian terstrukturnya. Kode membuang fakta kalau kutipannya tidak ada di passage itu.
- `resolveNames` menyatukan nama yang beda kata umum di belakang, ejaan, aksen, atau singkatan yang menempel.

| Syarat | Batas | Hasil | Lolos |
|---|---|---|---|
| Pasangan terhubung | 80 | 100 (86 tanpa label umum) | Ya |
| Nama dengan dua node | 0 | beberapa | Tidak |
| Fakta benar dari 30 | 27 | 26 (sampel baru) | Tidak, kurang satu |
| Relasi benar dari 30 | 27 | 29 (sampel baru) | Ya |

- Pemeriksa membuang 44 dari 356 fakta. Berapa yang sebenarnya benar tidak diperiksa.
- Di sampel baru tidak ada fakta yang menunjuk passage yang salah (sebelumnya tiga). Empat yang salah: satu kehilangan dataset, dan tiga mencatat pembanding yang tidak dibandingkan oleh klaimnya.
- Nama ganda yang tersisa antara lain `BM25` dan `BM25 retriever`, `Dialogue Response` dan `Dialogue Response Generation`, `Llama 2-7B` dan `LLaMA2-hf-7b`.
- Pemeriksa juga menambah nama yang tidak berguna sebagai entity, seperti `our model`. Jumlah nama naik dari 334 menjadi 371, dan pasangan tanpa keluarga dan tugas turun dari 53 menjadi 49.
- Penilaian sekali oleh Claude, dengan kelemahan yang sama seperti di atas. Dengan 30 contoh, beda 26 dan 27 tidak berarti secara statistik, tapi syaratnya tetap tercatat tidak lolos.
- Untuk tahap 2: panggilan ke OpenRouter bisa timeout, jadi satu paper harus bisa diulang. Penempatan keluarga harus tetap dilakukan setelah `resolveNames`, karena paper REALM menulis nama keluarganya sama dengan nama metodenya.

### Hasil tahap 2 (24 Desember 2026)

Semantic model terpasang di aplikasi. `bun run check` dan `test:db` lolos.

- **Nama antar-paper.** Paper masuk graph satu per satu, supaya nama dan keluarga dari paper sebelumnya terlihat. Kalau paper baru menunjukkan dua entity ternyata satu, keduanya digabung. Nama sistem seperti REALM tetap terpisah dari keluarga yang namanya sama.
- **`query_facts`** mencari hasil menurut metode, pembanding, dataset, atau metrik. Angka dari paper berbeda ditampilkan berdampingan dan tidak diurutkan.
- **Quick** sekarang RAG tanpa graph. Passage tambahan dari graph pindah ke `search_papers` milik agent.
- **Uji tanpa biaya.** 20 paper contoh disimpan ke Neo4j uji dengan 101 jawaban model yang tersimpan. 23 permintaan lain memakai jawaban pengganti: 4 pemeriksaan fakta, dan 19 dari penempatan keluarga. Jadi keluarga dan tugas belum teruji dengan model asli lewat jalur aplikasi.
- **Layar graph** dicek di browser dengan dua paper dan jawaban pengganti. Jawaban agent menampilkan fakta dari keduanya.
- **Belum diperiksa:** mutu jawaban (tahap 3), pilihan tool oleh model asli, dan `eval/injection.ts`.
- Graph lama tidak dipakai lagi dalam pencarian. Paper yang sudah tersimpan perlu `bun run --cwd api reindex`, yang memanggil OpenRouter.

### Perbaikan keluarga (24 Desember 2026)

Setelah tiga paper pengguna diindeks ulang, `BM25` tercatat sebagai jenis "memory mechanism". Penyebabnya: keluarga dari paper yang masuk pertama dipakai untuk semua paper berikutnya, dan metode yang tidak cocok dibiarkan tanpa keluarga. Tahap 1 tidak menangkapnya karena hanya menguji satu urutan paper.

- Model sekarang menulis dulu benda itu apa dengan kata biasa, tanpa melihat daftar library, baru memilih keluarga. Kalau tidak ada yang artinya sama, ia menulis keluarga baru.
- Langkah berpikir model dimatikan untuk penempatan. Biayanya turun dari sekitar $0,0016 menjadi $0,0003 per paper.
- `withoutVagueNames` membuang nama yang tidak berarti di luar paper-nya, seperti `16k` dan `our model`. Dataset tidak disentuh.

Diuji di 20 paper dengan tiga urutan, biaya total sekitar $0,044. Di ketiganya `BM25` masuk keluarga pencarian leksikal atau sparse, dan `DPR` dense.

| Syarat | Batas | Hasil | Lolos |
|---|---|---|---|
| Pasangan terhubung | 80 | 75 (sebelumnya 100) | Tidak |
| Relasi benar dari 30 | 27 | 30 (sampel baru) | Ya |

- Pasangan terhubung turun karena `question answering` dan `transformer language model` muncul di 11 paper, satu lebih dari batas "terlalu umum". Kalau keduanya dihitung, jumlahnya 117. Aturannya tidak diubah.
- Relasi dinilai sekali oleh Claude dari pengetahuan umum, di urutan abjad. Di urutan lain masih ada yang keliru: kalau paper Reflexion masuk pertama, chain-of-thought masuk "language agent prompting" dan Self-Refine masuk "verbal reinforcement learning". Jadi urutan paper masih berpengaruh, hanya lebih kecil.
- Nama keluarga berbeda di tiap urutan, dan `Podcast dataset` dan `Podcast transcripts` masih dua node.

### Hasil tahap 3: 50 soal `library` (24 Desember 2026)

Tiap soal dijawab sekali oleh tiap peserta, dinilai agent `grader` yang tidak tahu pesertanya. Biaya $0,074, ditambah $0,005 untuk mengindeks.

| | RAG | Agent tanpa graph | Graph agent |
|---|---|---|---|
| Benar, semua soal | 43/50 | 47/50 | 48/50 |
| Satu fakta | 29/30 | 29/30 | 29/30 |
| Beberapa fakta | 8/14 | 13/14 | 13/14 |
| Tidak ada di paper | 6/6 | 5/6 | 6/6 |
| Mengutip semua bukti | 35/44 | 38/44 | 40/44 |
| Biaya per jawaban | $0,00052 | $0,00046 | $0,00050 |
| Waktu tengah | 4,0 detik | 3,7 detik | 3,7 detik |

- **Graph belum terbukti membantu.** Selisih 48 dan 47 hanya satu soal, dan graph agent yang lama juga 48. Dari 50 soal, tool graph hanya dipanggil 5 kali (`explore_graph` 3, `query_facts` 2), padahal `search_papers` 67 kali. Yang bekerja di sini terutama passage tambahan di `search_papers`.
- **Agent mengalahkan RAG** di soal beberapa fakta, dengan atau tanpa graph. Jadi penyebabnya boleh mencari berkali-kali, bukan graph.
- Graph agent mengutip semua bukti di 40 soal, dibanding 38. Itu searah dengan dugaan, tapi terlalu kecil untuk disimpulkan dari satu kali tanya.
- Soal `library` hampir semuanya menanyakan satu atau dua paper yang disebut namanya, jadi bukan soal yang dirancang untuk butuh graph.

**Soal lintas paper.** `eval/dataset-cross.json` berisi 16 soal yang jawabannya tersebar di 2 sampai 4 paper, dan 2 soal yang jawabannya tidak ada. Claude menulisnya dari teks paper, bukan dari graph, setelah melihat hasil 50 soal di atas tapi sebelum ada jawaban untuk soal ini. Jawab dengan `EVAL_SET=cross bun eval/answers.ts`. Sebelum menyimpulkan, RAG juga perlu diuji dengan 20 passage, dan pilihan itu belum ada di `eval/answers.ts`.

**Soal khusus graph.** Pengguna ingin menunjukkan di mana graph RAG unggul. Soal ini sengaja dirancang untuk kekuatan graph, dan laporan hasilnya harus menyebut itu.

| Jenis | Contoh | Latihan (`graph`) | Ujian (`graph-final`) |
|---|---|---|---|
| Menyeluruh (`wide-`) | "Sebutkan semua paper yang menguji di TriviaQA" | 5 | 8 |
| Berantai (`chain-`) | "Reflexion memakai agent lain di ALFWorld. Berapa akurasi agent itu di FEVER?" | 5 | 8 |
| Tidak ada jawabannya (`none-`) | "Paper mana yang menguji di GSM8K dan WebShop?" | 1 | 1 |

- Claude menulisnya dari teks paper, bukan dari isi graph, sebelum ada jawaban. Daftar paper di soal menyeluruh dicek dengan mencari nama dataset di semua paper.
- Graph hanya boleh diperbaiki dengan soal latihan. Soal ujian dijalankan sekali di akhir, dan hasilnya dicatat apa pun angkanya.
- Kelemahan: Claude menulis kedua kelompok soal dan juga akan memperbaiki graph-nya, jadi soal ujian tidak sepenuhnya asing. Beberapa fakta, seperti pemakai DPR dan TriviaQA, muncul di keduanya. Jumlahnya juga kecil, jadi selisih satu atau dua soal bukan bukti.

### Tool `follow_links` (24 Desember 2026)

Graph dicek dengan 10 soal latihan yang punya jawaban, tanpa OpenRouter:

| Kondisi | Jumlah |
|---|---|
| Faktanya ada dan terbaca agent | 3 |
| Garisnya ada, tapi tidak ada tool yang membacanya | 3 (`chain-01`, `chain-02`, `chain-04`) |
| Belum lengkap di graph | 4 (`wide-01`, `wide-02`, `wide-04`, `chain-05`) |

- `query_facts` dan `explore_graph` hanya membaca temuan. Garis seperti `USES` dan `EXTENDS` tersimpan tapi tidak pernah terbaca. `follow_links` membacanya, dari dua arah dan lintas paper.
- Garis tidak menyimpan halaman buktinya. Jadi tiap garis dipasangkan dengan passage di paper itu yang menyebut kedua namanya, atau nama tujuannya kalau tidak ada. Garis tanpa passage tidak ditampilkan. Kelemahannya: passage itu menyebut namanya, tapi belum tentu membuktikan hubungannya.
- Yang sudah dicek: garis untuk ketiga soal itu terbaca dan punya passage. Apakah model memakai tool ini dan jawabannya membaik **belum diukur**.
- Berikutnya: `EVALUATED_ON` hanya dibuat dari kalimat hasil, sehingga dataset yang cuma didaftar di bagian eksperimen hilang. Penguji TriviaQA baru 3 dari 6 paper.

### Dataset dan komponen tiap paper (24 Desember 2026)

Panggilan baru, `list-setup`, membaca seluruh paper dan menyebut dataset, retriever dan komponen yang dipakai eksperimennya, masing-masing dengan kutipan. Kode mencari kutipan itu di paper. Item yang kutipannya tidak ada, atau tidak memuat namanya, dibuang. Passage tempat kutipan itu disimpan di garis (`evidence`), jadi `follow_links` menunjukkan halaman yang tepat.

| Dicari di graph | Sebelum | Sesudah |
|---|---|---|
| Penguji TriviaQA | 3/6 paper | 6/6 |
| Penguji GSM8K | 2/3 paper | 3/3 |
| Pemakai BM25 | 1/3 paper | 3/3 |

- Angka ini hanya tentang isi graph. Apakah jawaban membaik **belum diukur**.
- Biayanya $0,079 untuk 20 paper, termasuk mencoba tiga versi petunjuk di beberapa paper. Mengindeks satu paper jadi sekitar $0,003 lebih mahal.
- Petunjuknya disetel dengan soal latihan. Ketepatan semua garis baru belum dinilai satu per satu.
- Yang masih hilang: Lost in the Middle, karena paper itu tidak mengusulkan metode. Beberapa dataset juga hilang karena kutipannya tidak memuat namanya, misalnya ARC-Challenge di Self-RAG.
- `chain-05` (jumlah soal HotpotQA) sengaja dibiarkan: graph menunjukkan papernya, angkanya dicari di teks.
- Dua kunci jawaban diperjelas sebelum ada jawaban, karena graph menunjukkan pemakaian yang benar tapi sampingan: GraphRAG memakai HotpotQA untuk menghitung entitas (`wide-07`, soal ujian), dan DPR, RAG serta RAPTOR mencoba BM25 (`wide-04`). Menyebutnya sekarang tidak dihitung salah, untuk semua peserta.

### Hasil soal latihan (24 Desember 2026)

17 jawaban yang sama untuk tiap peserta, dari 11 soal `EVAL_SET=graph`, dinilai AI tanpa tahu pesertanya:

| | RAG 5 passage | Agent tanpa graph | Graph agent |
|---|---|---|---|
| Benar | 7 | 14 | 13 |
| Sebagian | 6 | 3 | 4 |
| Salah | 4 | 0 | 0 |
| Mengutip semua bukti | 1/16 | 3/16 | 6/16 |
| Biaya per jawaban | $0,0013 | $0,0021 | $0,0017 |

- Graph **belum terbukti** membuat jawaban lebih benar, padahal soal ini dipakai untuk menyetelnya.
- Empat jawaban graph agent yang tidak penuh: dua menambahkan REALM ke penguji TriviaQA (angkanya hanya ada di tabel paper lain), satu menambahkan Toolformer ke GSM8K, satu melewatkan Toolformer sebagai pemakai BM25. Yang terakhir tidak memanggil `follow_links`, padahal garisnya ada di graph.
- Biayanya $0,089, lewat dari batas $0,08, karena penghenti biaya tidak menghitung jawaban yang masih berjalan. Sekarang dihitung.
- RAG 20 passage sudah dibuat tetapi belum diukur. Soal ujian (`graph-final`) belum dijalankan.

### Agent yang memilih kapan memakai graph (24 Desember 2026)

Kode ini dihapus pada 27 Desember 2026 karena tidak lebih baik. Commit terakhir yang memuatnya: `45261f1`.

Satu panggilan kecil (`plan-search`) menyebut jenis soalnya: `text`, `list` atau `chain`. Untuk `text`, agent tidak diberi alat graph. Untuk yang lain, kode membuka hubungan yang disebut bersama pencarian pertama.

Hasil 14 jawaban yang sama dari soal latihan, dinilai AI tanpa tahu pesertanya:

| | RAG 5 passage | Agent tanpa graph | Graph agent | Agent yang memilih |
|---|---|---|---|---|
| Benar | 6 | 11 | 14 | 14 |
| Mengutip semua bukti | 1/13 | 2/13 | 4/13 | 7/13 |
| Biaya per jawaban | $0,0012 | $0,0025 | $0,0016 | $0,0016 |
| Waktu tengah | 9 d | 7 d | 6 d | 10 d |

- Pilihannya sesuai untuk 58 dari 61 soal, dengan petunjuk pertama. Petunjuk itu tidak disetel lagi.
- Semua agent mendapat satu instruksi baru: angka yang dikutip dari paper lain tidak membuat paper itu masuk daftar. Kesalahan REALM dari putaran sebelumnya tidak muncul lagi.
- Pemilih **belum terbukti** lebih benar daripada graph agent biasa. Yang naik hanya kelengkapan bukti.
- Untuk soal satu fakta, hasil lama menunjukkan 29 dari 30 dengan atau tanpa graph. Tanpa graph lebih murah $0,00006 per jawaban, dan pemilih memakai hampir semuanya ($0,00005). Jadi memilih tidak menghemat di sana.
- Satu jawaban pemilih menaruh Toolformer di daftar GSM8K sambil menulis bahwa angkanya tidak ada. Penilai menganggapnya benar. Jawaban serupa di putaran sebelumnya dinilai sebagian.
- Biayanya $0,091. Soal ujian belum dijalankan, dan tes `injection.ts` belum diulang setelah petunjuk agent berubah.

### Hasil ujian (24 Desember 2026)

17 soal `EVAL_SET=graph-final`, dijalankan sekali pada commit `1a2aaba`, biaya $0,118.

| | RAG 5 passage | Agent tanpa graph | Graph agent | Agent yang memilih |
|---|---|---|---|---|
| Benar, nilai asli | 5 | 11 | 15 | 13 |
| Benar, setelah diperiksa | 5 | 12 | 14 | 12 |
| Mengutip semua bukti | 1/16 | 4/16 | 5/16 | 3/16 |
| Biaya per jawaban | $0,0015 | $0,0020 | $0,0018 | $0,0016 |

- Yang diperiksa enam soal yang membedakan para agent. `chain-06` dikoreksi: soalnya menanyakan ukuran data di paper GraphRAG, tetapi graph agent dan agent pemilih memberi ukuran dari paper LightRAG. Agent tanpa graph menyebut angka yang tepat.
- Setelah koreksi, graph agent menang di empat soal dan kalah di dua melawan agent tanpa graph. Itu bisa kebetulan. Salah satu kemenangannya (`chain-12`) didapat tanpa membuka alat graph.
- Syarat untuk pemilih, yaitu minimal sama benarnya dengan lawan terbaik, **tidak terpenuhi**. Karena itu ia tidak dinyalakan di app.
- Kesalahan pemilih: berhenti setelah satu hubungan (`chain-11`), dan memasukkan Self-RAG ke penguji Natural Questions (`wide-09`).
- Satu jawaban graph agent berbahasa Mandarin untuk soal berbahasa Indonesia (`chain-09`).
- Soal ini sudah dibaca, jadi tidak bisa dipakai lagi sebagai ujian.

## File yang berubah

| File | Perubahan |
|---|---|
| `api/src/ontology.ts` | Baru: jenis node, relasi, dan aturan yang boleh |
| `api/src/extract.ts` | Prompt dari ontology, alias, membuang yang di luar aturan |
| `api/src/graph.ts` | Node `Section`, label `Entity`, fakta terstruktur, relasi baru, penelusuran lewat `IS_A` |
| `api/src/tools.ts` | Tool `query_facts`, dan `explore_graph` lewat entity |
| `api/src/answer.ts` | Quick menjadi RAG tanpa graph |
| `eval/answers.ts` | Tiga peserta pembanding |
| `eval/graph-shape.ts` | Baru: mengukur bentuk graph |
| `api/test/ontology.test.ts`, `api/test-db/app.test.ts` | Tes untuk aturan di atas |
| `api/src/papers.ts` | Paper masuk graph satu per satu |
| `frontend/src/components/GraphCanvas.tsx` | Warna untuk `kind` baru |

## Risiko

- **Graph lama tidak cocok dengan skema baru.** Paper yang sudah ada harus dibaca ulang dengan `bun run --cwd api reindex`, yang memanggil OpenRouter. Sebelum itu, graph paper lama tidak ikut dipakai saat mencari. Node lama harus tetap bisa dihapus.
- **Model mengarang keluarga atau tugas.** `IS_A` sering berasal dari pengetahuan model, bukan dari passage. Karena itu relasi hanya dipakai untuk mencari passage, tidak pernah ditampilkan sebagai fakta bersitasi.
- **Graph lebih terhubung, tapi jawaban tidak membaik.** Ini mungkin terjadi. Di tes lama graph tidak membantu Quick (138 dibanding 140 dari 177). Tahap 3 ada untuk mengetahuinya.
- **50 soal sekali jawab itu kasar.** Selisih beberapa soal belum berarti apa-apa.

## Tidak termasuk

- Agent auditor yang mengecek isi klaim terhadap sumbernya. Berguna, tapi terpisah dari graph.
- Memory percakapan.
- Materialized view. Tidak ada query SQL berat yang perlu disimpan hasilnya.
- Menaikkan jumlah passage yang punya temuan. Ini menambah biaya ekstraksi, jadi diputuskan setelah tahap 3.

## Syarat mulai

Tahap 1 hanya menambah file baru, jadi bisa jalan sekarang. Tahap 2 menunggu mode Auto di-commit, karena mengubah file yang sama.
