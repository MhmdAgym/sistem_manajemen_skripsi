# RANCANGAN FINAL FITUR PELAKSANAAN SEMINAR PROPOSAL (SEMPRO)
## Lembar Penilaian Ujian, Hasil Notulen Ujian, dan Berita Acara Ujian

**Status Dokumen:** `DESIGN LOCKED — SIAP UNTUK TAHAP IMPLEMENTASI`  
**Tanggal Penetapan:** 26 Desember 2026  
**Ruang Lingkup:** Sistem Manajemen Skripsi UNUHA (`manajemen_skripsi` & `frontend_manajemen_skripsi`)

---

## 1. Tujuan & Latar Belakang

Melengkapi modul Seminar Proposal (Sempro) setelah tahap pendaftaran, verifikasi 9 berkas, dan penjadwalan (`TERJADWAL`) dengan alur **Pelaksanaan Seminar Proposal** secara terintegrasi:
1. Input **Lembar Penilaian Ujian** sesuai format resmi UNUHA oleh Penguji 1, Penguji 2, dan Dosen Pembimbing Proposal aktif dengan mekanisme *blind grading*.
2. Input **Hasil Notulen Ujian** sesuai format resmi UNUHA oleh Penguji 1 (Ketua Sidang) atau Pembimbing aktif / Notulis.
3. Penyusunan & finalisasi **Berita Acara Ujian** oleh Penguji 1 (Ketua Tim Penguji).
4. Pengesahan hasil akhir (`SELESAI` → `lulus` / `tidak lulus`) tetap oleh **Administrator** setelah seluruh prasyarat pelaksanaan terpenuhi, sambil menjaga integritas arsip otomatis B-CHAT Proposal, audit log, dan notifikasi akademik.
5. Pratinjau cetak (`window.print()`) dan ekspor `.docx` otomatis menggunakan template resmi kampus **khusus untuk Admin** di `/dashboardadmin/berita_acara` dan `/dashboardadmin/manajemen_sempro`.

---

## 2. Keputusan Bisnis & Aturan Akademik Terkunci

| No. | Aspek | Keputusan Final |
|---|---|---|
| 1 | **Penilai Wajib** | **Penguji 1**, **Penguji 2** (dari `penguji_sempro`), dan **seluruh Dosen Pembimbing Proposal aktif** (`penugasan_pembimbing` dengan `tahap = 'proposal'` dan `status_penugasan = 'AKTIF'`). |
| 2 | **Rubrik & Rumus Nilai** | Mengikuti template resmi UNUHA: rentang skor butir `0–100`; komponen **A (Karya Tulis)** & **B (Presentasi)** diisi Penguji dan Pembimbing; komponen **C (Proses Pembimbingan)** khusus Pembimbing. Perhitungan $\text{SAPj}$, $\text{SAPb}$, $\text{NA}$, dan skala konversi Huruf/Angka Mutu dihitung di backend. |
| 3 | **Ambang Kelulusan (`Passing Grade`)** | Usulan hasil otomatis: **`LULUS`** jika $\text{NA} \ge 55$ (Huruf Mutu minimal **`C`**, Angka Mutu $\ge 2{,}00$); **`TIDAK LULUS`** jika $\text{NA} < 55$ (`D` atau `E`). |
| 4 | **Blind Grading** | Selama belum **seluruh penilai wajib** melakukan submit nilai, penilai hanya dapat melihat nilai miliknya sendiri dan indikator status (`Sudah Submit` / `Belum Submit`) tanpa melihat angka maupun catatan penilai lain (diterapkan di API backend). |
| 5 | **Pengisi Notulen Ujian** | **Penguji 1 (Ketua Sidang)** atau **Dosen Pembimbing Proposal aktif / Notulis** selama Berita Acara belum difinalisasi. Struktur memuat `Hasil Notulen Penguji 1`, `Hasil Notulen Penguji 2`, serta catatan tambahan pembimbing & tenggat revisi (opsional). |
| 6 | **Berita Acara & Pengesahan Akhir** | **Penguji 1** menyusun dan memfinalisasi Berita Acara setelah seluruh penilaian masuk dan Notulen Penguji 1 & 2 terisi. Selanjutnya **Admin wajib meninjau & mengesahkan hasil akhir** (`PATCH /api/admin/sempro/{id}/hasil`) menjadi `SELESAI` (`lulus`/`tidak lulus`). Admin dilarang mengesahkan hasil apabila penilaian, notulen, atau finalisasi Berita Acara oleh Penguji 1 belum lengkap. |
| 7 | **Hak Akses Cetak & Template DOCX** | Fitur **Pratinjau Cetak / Simpan PDF (`window.print()`)** dan **Unduh `.docx` terisi otomatis dari template resmi UNUHA** tersedia **khusus Admin**. Kolom TTD dibiarkan kosong untuk tanda tangan basah. Dosen dan Mahasiswa **tidak** memiliki akses cetak maupun unduh DOCX. |
| 8 | **Akses Hasil Mahasiswa** | Setelah Admin mengesahkan hasil (`SELESAI`), Mahasiswa pada `/dashboardmahasiswa/sempro` melihat secara *read-only*: **Status Kelulusan**, **Nilai Akhir (`NA`)**, **Huruf Mutu**, **Angka Mutu**, dan **Hasil Notulen Penguji 1 & 2** sebagai panduan revisi. |

---

## 3. Alur Kerja End-to-End (`State Machine`)

```
[Sempro: TERJADWAL]
   │
   ├──► (1) Penguji 1, Penguji 2, & Pembimbing Proposal Aktif
   │        mengisi Lembar Penilaian (Blind Grading aktif hingga 100% submit)
   │
   ├──► (2) Penguji 1 atau Pembimbing Proposal Aktif mengisi Hasil Notulen
   │        (Hasil Notulen Penguji 1 & Hasil Notulen Penguji 2)
   │
   ▼
[Syarat Terpenuhi: Semua Penilai Submit Nilai + Notulen Penguji 1 & 2 Terisi]
   │
   └──► (3) Penguji 1 (Ketua Tim Penguji) memfinalisasi Berita Acara Ujian
            - Status Berita Acara -> DIFINALISASI_PENGUJI
            - Nilai & Notulen dikunci dari ubahan dosen
            - Muncul di /dashboardadmin/berita_acara + Notifikasi ke Admin
            │
            ▼
[Admin Meninjau Rekap Penilaian, Notulen, & Berita Acara]
            │
            └──► (4) Admin mengesahkan Hasil Akhir (PATCH /api/admin/sempro/{id}/hasil)
                     - Status Sempro -> SELESAI ('lulus' / 'tidak lulus')
                     - Status Berita Acara -> DISAHKAN_ADMIN
                     - Jika 'lulus': arsip otomatis room B-CHAT Proposal ('SEMPRO_LULUS')
                       dan active_lock_key dikunci permanen
                     - Jika 'tidak lulus': active_lock_key dilepas agar mahasiswa bisa daftar ulang
                     - Audit ke sempro_logs + Notifikasi ke Mahasiswa, Pembimbing, & Penguji
                     - Dokumen resmi siap Pratinjau Cetak / Unduh DOCX oleh Admin
```

---

## 4. Spesifikasi Rubrik, Rumus, Konversi Nilai, & *Blind Grading*

### 4.1 Komponen Penilaian (Rentang Skor Tiap Butir: `0–100`)

#### A. Karya Tulis *(Diisi oleh Penguji & Pembimbing)*
1. Kualitas topik ($A_1$)
2. Kedalaman materi ($A_2$)
3. Metodologi ($A_3$)
4. Teknik penulisan ($A_4$)
5. Bahasa ($A_5$)
6. Kualitas referensi ($A_6$)

$$\text{Rerata A} = \frac{A_1 + A_2 + A_3 + A_4 + A_5 + A_6}{6}$$

#### B. Presentasi *(Diisi oleh Penguji & Pembimbing)*
1. Penguasaan materi ($B_1$)
2. Penyajian ($B_2$)
3. Kemampuan mempertahankan ($B_3$)
4. Sikap ($B_4$)

$$\text{Rerata B} = \frac{B_1 + B_2 + B_3 + B_4}{4}$$

#### C. Proses *(Khusus Pembimbing; pada form Penguji kolom ini dinonaktifkan / dihitamkan sesuai template UNUHA)*
1. Proses pembimbingan ($C$)

### 4.2 Rumus Skor & Nilai Akhir Gabungan (`NA`)

- **Skor Akhir Penguji ($\text{SAPj}$)** per dosen penguji:
  $$\text{SAPj} = \frac{6 \times \text{Rerata A} + 4 \times \text{Rerata B}}{10}$$

- **Skor Akhir Pembimbing ($\text{SAPb}$)** per dosen pembimbing proposal aktif:
  $$\text{SAPb} = \frac{5 \times \text{Rerata A} + 3 \times \text{Rerata B} + 2 \times C}{10}$$

- **Nilai Akhir Gabungan ($\text{NA}$):**
  $$\text{NA} = \frac{4 \times \text{Rerata SAPj} + 6 \times \text{Rerata SAPb}}{10}$$
  - $\text{Rerata SAPj} = \frac{\text{SAPj}_{\text{Penguji 1}} + \text{SAPj}_{\text{Penguji 2}}}{2}$
  - $\text{Rerata SAPb} =$ rata-rata $\text{SAPb}$ dari seluruh dosen pembimbing proposal berstatus `AKTIF` pada skripsi tersebut (jika 1 pembimbing, nilainya sama dengan $\text{SAPb}$ pembimbing tersebut).
  - Seluruh pembulatan konsisten 2 desimal (`round(..., 2)`), dan **perhitungan dilakukan ulang di server** (input hasil hitungan dari client diabaikan).

### 4.3 Tabel Konversi Nilai Resmi UNUHA

| Interval Nilai Akhir ($\text{NA}$) | Huruf Mutu | Angka Mutu | Usulan Kelulusan |
|---|---|---|---|
| $85 \le \text{NA} \le 100$ | `A` | `4.00` | `lulus` |
| $80 \le \text{NA} < 85$ | `A-` | `3.75` | `lulus` |
| $75 \le \text{NA} < 80$ | `B+` | `3.50` | `lulus` |
| $70 \le \text{NA} < 75$ | `B` | `3.00` | `lulus` |
| $65 \le \text{NA} < 70$ | `B-` | `2.75` | `lulus` |
| $60 \le \text{NA} < 65$ | `C+` | `2.50` | `lulus` |
| $55 \le \text{NA} < 60$ | `C` | `2.00` | `lulus` |
| $40 \le \text{NA} < 55$ | `D` | `1.00` | `tidak lulus` |
| $0 \le \text{NA} < 40$ | `E` | `0.00` | `tidak lulus` |

### 4.4 Aturan *Blind Grading*
- Kondisi **terbuka** hanya jika `submitted_required_count === total_required_count` (seluruh Penguji 1, Penguji 2, dan Pembimbing Proposal aktif telah memiliki `submitted_at !== null`) **atau** pengguna adalah `admin`.
- Sebelum seluruh penilai wajib submit:
  - Penilai $X$ hanya menerima objek komponen & skor milik $X$ sendiri pada JSON API.
  - Untuk penilai lain $Y \neq X$, API mengembalikan metadata peran/nama dan flag `sudah_submit: boolean` saja, dengan seluruh komponen skor, `rerata_a`, `rerata_b`, `skor_akhir`, serta `catatan` bernilai `null`.
  - Agregat `nilai_akhir`, `nilai_huruf`, `angka_mutu` juga tetap `null` sebelum 100% penilai wajib submit.

---

## 5. Rancangan Database & Migrasi Baru

Tabel lama `nilai_sempro` dan `penguji_sempro` tetap dipertahankan agar kompatibel dengan fitur dan pengujian lama. Ditambahkan 3 tabel baru melalui 1 file migrasi baru:

### 5.1 Tabel `sempro_penilaian`
- `id` (PK)
- `sempro_id` (FK -> `sempro.id_sempro`, `cascadeOnDelete`)
- `dosen_id` (FK -> `dosen.id_dosen`, `cascadeOnDelete`)
- `peran_penilai` (`enum`: `'penguji_1'`, `'penguji_2'`, `'pembimbing_1'`, `'pembimbing_2'`)
- `a1_kualitas_topik` (`decimal(5,2)`)
- `a2_kedalaman_materi` (`decimal(5,2)`)
- `a3_metodologi` (`decimal(5,2)`)
- `a4_teknik_penulisan` (`decimal(5,2)`)
- `a5_bahasa` (`decimal(5,2)`)
- `a6_kualitas_referensi` (`decimal(5,2)`)
- `rerata_a` (`decimal(5,2)`)
- `b1_penguasaan_materi` (`decimal(5,2)`)
- `b2_penyajian` (`decimal(5,2)`)
- `b3_kemampuan_mempertahankan` (`decimal(5,2)`)
- `b4_sikap` (`decimal(5,2)`)
- `rerata_b` (`decimal(5,2)`)
- `c1_proses_pembimbingan` (`decimal(5,2)`, `nullable` — wajib diisi bila `peran_penilai` pembimbing, harus `null` bila penguji)
- `skor_akhir` (`decimal(5,2)`) — menyimpan `SAPj` atau `SAPb`
- `catatan_penilai` (`text`, `nullable`)
- `submitted_at` (`timestamp`, `nullable`)
- `locked_at` (`timestamp`, `nullable`)
- `timestamps()`
- **Constraint:** `unique(['sempro_id', 'dosen_id'], 'uq_sempro_penilaian_dosen')`

### 5.2 Tabel `sempro_notulen`
- `id` (PK)
- `sempro_id` (FK -> `sempro.id_sempro`, `cascadeOnDelete`, `unique`)
- `notulen_penguji_1` (`text`)
- `notulen_penguji_2` (`text`)
- `catatan_pembimbing` (`text`, `nullable`)
- `tenggat_revisi` (`date`, `nullable`)
- `diisi_oleh_user_id` (FK -> `users.id`, `nullOnDelete`)
- `peran_pengisi` (`string(40)`) — mis. `'penguji_1'`, `'pembimbing_1'`, `'pembimbing_2'`
- `updated_by_user_id` (FK -> `users.id`, `nullOnDelete`)
- `locked_at` (`timestamp`, `nullable`)
- `timestamps()`

### 5.3 Tabel `sempro_berita_acara`
- `id` (PK)
- `sempro_id` (FK -> `sempro.id_sempro`, `cascadeOnDelete`, `unique`)
- `nomor_berita_acara` (`string(80)`, `nullable`)
- `tanggal_pelaksanaan` (`date`)
- `waktu_mulai` (`string(20)`, `nullable`)
- `waktu_selesai` (`string(20)`, `nullable`)
- `lokasi_sidang` (`string(255)`) — default mis. `'Kampus C Universitas Nurul Huda Tanah Merah'` atau nama ruangan jadwal
- `nilai_akhir` (`decimal(5,2)`)
- `nilai_huruf` (`string(4)`)
- `angka_mutu` (`decimal(4,2)`)
- `rekomendasi_hasil` (`enum`: `'lulus'`, `'tidak lulus'`)
- `keputusan_akhir` (`enum`: `'lulus'`, `'tidak lulus'`, `nullable`) — terisi saat disahkan Admin
- `status_berita_acara` (`enum`: `'DRAFT'`, `'DIFINALISASI_PENGUJI'`, `'DISAHKAN_ADMIN'`, default `'DRAFT'`)
- `ketua_penguji_dosen_id` (FK -> `dosen.id_dosen`, `nullOnDelete`)
- `penguji_2_dosen_id` (FK -> `dosen.id_dosen`, `nullOnDelete`)
- `kaprodi_nama` (`string(150)`, `nullable`)
- `kaprodi_nidn` (`string(40)`, `nullable`)
- `catatan_berita_acara` (`text`, `nullable`)
- `difinalisasi_penguji_by_user_id` (FK -> `users.id`, `nullOnDelete`)
- `difinalisasi_penguji_at` (`timestamp`, `nullable`)
- `disahkan_admin_by_user_id` (FK -> `users.id`, `nullOnDelete`)
- `disahkan_admin_at` (`timestamp`, `nullable`)
- `timestamps()`

---

## 6. Kontrak Endpoint API & Otorisasi

### 6.1 Endpoint Dosen (Penguji & Pembimbing Proposal Aktif)
Seluruh endpoint menggunakan middleware `auth:sanctum` dan verifikasi kepemilikan berbasis penugasan dosen pada `sempro_id` terkait (bukan parameter input mentah; gagal `403` untuk dosen luar/mahasiswa):

1. `GET /api/dosen/sempro/{id}/pelaksanaan`
   - Akses: Dosen yang terdaftar sebagai `penguji 1`, `penguji 2`, atau Pembimbing Proposal `AKTIF` pada Sempro terkait (`status_pendaftaran` harus `TERJADWAL` atau `SELESAI`).
   - Response: metadata Sempro & mahasiswa, daftar penilai wajib beserta status submit (dengan filter *blind grading*), form milik dosen login, data notulen, dan status/ringkasan Berita Acara.
   - Tidak ada URL unduh DOCX maupun flag akses cetak pada payload dosen.

2. `PUT /api/dosen/sempro/{id}/penilaian`
   - Akses: hanya `penguji 1`, `penguji 2`, atau Pembimbing Proposal `AKTIF` pada Sempro terkait saat `status_pendaftaran === 'TERJADWAL'` dan `berita_acara.status_berita_acara !== 'DIFINALISASI_PENGUJI'` / `'DISAHKAN_ADMIN'`.
   - Validasi: seluruh skor `numeric|min:0|max:100`; `c1_proses_pembimbingan` wajib untuk Pembimbing dan ditolak/diabaikan untuk Penguji.
   - Efek: simpan/perbarui penilaian secara transaksional (`lockForUpdate`), hitung ulang `rerata_a`, `rerata_b`, `skor_akhir`, catat log ke `sempro_logs`. Bila penilaian ini melengkapi 100% penilai wajib, kirim notifikasi ke tim bahwa seluruh penilaian telah masuk.

3. `PUT /api/dosen/sempro/{id}/notulen`
   - Akses: hanya `penguji 1` atau Pembimbing Proposal `AKTIF` pada Sempro terkait, saat `status_pendaftaran === 'TERJADWAL'` dan Berita Acara belum difinalisasi.
   - Validasi: `notulen_penguji_1` (`required|string|max:5000`), `notulen_penguji_2` (`required|string|max:5000`), `catatan_pembimbing` (`nullable|string|max:3000`), `tenggat_revisi` (`nullable|date`).
   - Efek: upsert `sempro_notulen` dalam transaksi + catat log ke `sempro_logs`.

4. `POST /api/dosen/sempro/{id}/berita-acara/finalisasi`
   - Akses: **khusus `penguji 1` (Ketua Tim Penguji)** pada Sempro terkait saat `status_pendaftaran === 'TERJADWAL'`.
   - Validasi prasyarat atomik (fail-closed HTTP `422`/`409`):
     - Seluruh penilai wajib (`penguji 1`, `penguji 2`, dan seluruh Pembimbing Proposal aktif) harus sudah submit di `sempro_penilaian`.
     - `sempro_notulen` untuk `sempro_id` terkait harus sudah tersedia dengan `notulen_penguji_1` dan `notulen_penguji_2` tidak kosong.
     - Belum difinalisasi sebelumnya (`409` jika sudah `DIFINALISASI_PENGUJI` atau `DISAHKAN_ADMIN`).
   - Efek:
     - Hitung ulang $\text{Rerata SAPj}$, $\text{Rerata SAPb}$, $\text{NA}$, huruf mutu, angka mutu, dan `rekomendasi_hasil` di server.
     - Simpan `sempro_berita_acara` dengan `status_berita_acara = 'DIFINALISASI_PENGUJI'`.
     - Isi `locked_at = now()` pada seluruh record `sempro_penilaian` & `sempro_notulen` terkait.
     - Catat ke `sempro_logs` dan kirim notifikasi ke seluruh **Admin** agar meninjau & mengesahkan hasil akhir.

### 6.2 Endpoint Admin (`/dashboardadmin/berita_acara` & `/dashboardadmin/manajemen_sempro`)
Seluruh endpoint menggunakan `Gate::authorize('adminAction', Sempro::class)`:

1. `GET /api/admin/berita-acara`
   - Mengembalikan daftar Sempro yang berstatus `TERJADWAL` atau `SELESAI` beserta progres penilaian (`jumlah_submit / total_penilai`), status notulen, status Berita Acara (`BELUM_DISUSUN`, `DIFINALISASI_PENGUJI`, `DISAHKAN_ADMIN`), nilai akhir, filter `status_berita_acara`, `fakultas`, `prodi`, dan pencarian `search`.

2. `GET /api/admin/sempro/{id}/pelaksanaan`
   - Mengembalikan data lengkap pelaksanaan untuk pratinjau & cetak resmi Admin (detail mahasiswa, prodi, fakultas, judul, pembimbing aktif, penguji 1 & 2, seluruh `sempro_penilaian` per dosen, `sempro_notulen`, `sempro_berita_acara`, dan nama/NIDN Kaprodi aktif dari `penugasan_kaprodi`).

3. `PATCH /api/admin/sempro/{id}/hasil` *(Memperketat endpoint eksisting `SemproAdminController::hasil`)*
   - **Guard wajib baru:** gagal dengan HTTP `409` / `422` apabila:
     - Ada penilai wajib yang belum submit di `sempro_penilaian`, atau
     - `sempro_notulen` belum terisi lengkap, atau
     - `sempro_berita_acara` belum berstatus `DIFINALISASI_PENGUJI` (atau `DISAHKAN_ADMIN`).
   - Saat valid dan disahkan:
     - Update `sempro.status_sempro`, `status_pendaftaran = 'SELESAI'`, `selesai_at`, `active_lock_key` (dikunci bila `lulus`, dilepas bila `tidak lulus`).
     - Update `sempro_berita_acara`: `keputusan_akhir = status_sempro`, `status_berita_acara = 'DISAHKAN_ADMIN'`, `disahkan_admin_by_user_id`, `disahkan_admin_at`.
     - Jika `lulus`: jalankan `BchatRoomLifecycleService::archiveRoomsForAcademicMilestone(..., 'proposal', 'SEMPRO_LULUS')` secara atomik.
     - Catat `sempro_logs` dan kirim notifikasi hasil akhir ke Mahasiswa, Pembimbing aktif, dan Penguji 1 & 2.

4. `GET /api/admin/sempro/{id}/dokumen-pelaksanaan/{jenis}/docx`
   - `{jenis}` ∈ `penilaian`, `notulen`, `berita-acara`, atau `paket-lengkap`.
   - **Hanya untuk `role === 'admin'`** (`403 Forbidden` untuk Dosen dan Mahasiswa).
   - Prasyarat minimal: seluruh penilaian lengkap (untuk `penilaian`) atau Berita Acara minimal sudah `DIFINALISASI_PENGUJI` / `DISAHKAN_ADMIN`.
   - Mengembalikan file `.docx` hasil pengisian template resmi kampus (kolom TTD tetap kosong).

### 6.3 Endpoint Mahasiswa (`/api/mahasiswa/sempro`)
- Menambahkan field `hasil_pelaksanaan` pada data Sempro milik mahasiswa **hanya ketika `status_pendaftaran === 'SELESAI'`**:
  - `nilai_akhir` (`NA`), `nilai_huruf`, `angka_mutu`, `keputusan_akhir` (`lulus` / `tidak lulus`), `tanggal_pelaksanaan`, `notulen_penguji_1`, `notulen_penguji_2`, `catatan_pembimbing`, `tenggat_revisi`.
- Tidak mengekspos komponen nilai mentah individual antar dosen maupun tombol/endpoint cetak & unduh DOCX.

---

## 7. Spesifikasi Pengisian Template Resmi UNUHA & Cetak Admin

### 7.1 Penempatan & Pengolahan Template `.docx` Resmi
- Sumber file template asli yang telah diberikan di sesi ini (`media_1798257268927_be080565.docx`) disalin ke direktori backend:
  `manajemen_skripsi/resources/templates/sempro/template_pelaksanaan_sempro_unuha.docx`
- Di dalam service khusus backend (`SemproTemplateDocxService`), master `.docx` diproses menggunakan `ZipArchive` + `DOMDocument` (dengan keamanan XXE `LIBXML_NONET`):
  - Setiap placeholder pada master template diisi nilai aktual secara UTF-8 aman (`htmlspecialchars` XML-safe):
    - **Kop & Identitas Fakultas/Prodi:** disesuaikan dinamis mengikuti data mahasiswa (atau fallback ke header bawaan template bila field kosong).
    - **Halaman 1 — Lembar Penilaian Ujian:** dihasilkan lembar per penilai (Penguji 1, Penguji 2, Pembimbing Proposal aktif) agar setiap penilai memiliki lembar penilaian masing-masing sesuai kotak `Penguji/Pembimbing`, lengkap dengan butir skor A.1–A.6, B.1–B.4, C.1 (khusus Pembimbing, kolom Penguji tetap sel hitam), `Rerata A`, `Rerata B`, `SAPj`/`SAPb`, serta **ruang tanda tangan kosong**.
    - **Halaman 2 — Hasil Notulen Ujian:** terisi otomatis Nama, NIM, Program Studi, Judul Proposal, Dosen Pembimbing, `Hasil Notulen Penguji 1`, `Hasil Notulen Penguji 2`, tanggal `OKU Timur`, dan nama `Kaprodi`, dengan **ruang tanda tangan kosong**.
    - **Halaman 3 — Berita Acara Ujian:** terisi otomatis Hari, Tanggal, Bulan, Tahun (terbilang), Lokasi/Ruangan sidang, Nama, Program Studi, Judul Proposal, pencoretan/pemilihan status `LULUS` / `TIDAK LULUS`, `Nilai Akhir (NA)`, `Huruf Mutu`, nama `Penguji I` & `Penguji II`, `Tanggal lulus`, nama `Kaprodi` & `Ketua Tim Penguji`, dengan **ruang tanda tangan kosong**.
- **Catatan integritas:** file sementara hasil generate DOCX di-stream lalu dibersihkan/dibuang otomatis tanpa membocorkan path internal server.

### 7.2 Pratinjau & Cetak Resmi di Browser (`window.print()`) — Khusus Admin
- Pada halaman `/dashboardadmin/berita_acara` (dan dapat dibuka dari `/dashboardadmin/manajemen_sempro`), Admin memiliki dialog **Pratinjau & Cetak Dokumen Resmi UNUHA**:
  - Menggunakan aset logo [logo-unuha.webp](file:///d:/Aplikasi/laragon/www/sistem_manajamen_skripsi/frontend_manajemen_skripsi/public/images/logo-unuha.webp) dengan tata letak halaman A4 (`@page` + `@media print`) yang menyembunyikan sidebar/topbar saat mencetak.
  - Menyediakan tab cetak: **Semua Dokumen (Paket Lengkap)**, **Lembar Penilaian**, **Hasil Notulen**, dan **Berita Acara**.
  - Menyediakan dua aksi fisik khusus Admin: **Cetak / Simpan PDF (`window.print()`)** dan **Unduh DOCX (Template Kampus)**.

---

## 8. Rancangan Perubahan Frontend per Peran

1. **Komponen Bersama Sempro (`frontend_manajemen_skripsi/src/components/sempro/`):**
   - `sempro-types.ts`: tambah type untuk `SemproPenilaianItem`, `SemproNotulenItem`, `SemproBeritaAcaraItem`, `SemproPelaksanaanData`, `AdminBeritaAcaraListItem`, serta helper skala konversi & hitung pratinjau nilai di klien.
   - `DosenScheduleCardList.tsx`: tambahkan tombol aksi **"Pelaksanaan & Penilaian"** khusus pada kartu `jenis === 'SEMPRO'` (untuk Penguji maupun Pembimbing aktif), mengarahkan/membuka modal `SemproPelaksanaanModal.tsx`. *(Tanpa tombol cetak/unduh DOCX.)*
   - `SemproPelaksanaanModal.tsx` *(untuk Dosen)*:
     - **Tab 1 — Lembar Penilaian:** menampilkan status progress seluruh penilai (*blind indicator*), form rubrik A (6 butir), B (4 butir), dan C (khusus Pembimbing; disabled/hitam untuk Penguji), pratinjau hitung otomatis `Rerata A`, `Rerata B`, `SAPj`/`SAPb`, serta modal konfirmasi sebelum submit. Jika seluruh penilai sudah submit, tampilkan tab/tabel Rekap `NA`, Huruf Mutu, Angka Mutu, dan usulan hasil.
     - **Tab 2 — Hasil Notulen Ujian:** aktif untuk Penguji 1 dan Pembimbing Proposal aktif untuk mengisi `Hasil Notulen Penguji 1`, `Hasil Notulen Penguji 2`, catatan tambahan pembimbing, dan tenggat revisi.
     - **Tab 3 — Berita Acara Ujian:** Penguji 1 memeriksa ringkasan nilai akhir + notulen + waktu/lokasi, lalu menekan tombol **Finalisasi Berita Acara** (dilengkapi `ConfirmActionModal`). Dosen lain hanya melihat status Berita Acara secara *read-only*.
2. **Halaman Admin Berita Acara (`/dashboardadmin/berita_acara/page.tsx`):**
   - Mengganti placeholder saat ini dengan modul lengkap: ringkasan statistik, filter status Berita Acara / Fakultas / Prodi / pencarian, tabel daftar Sempro siap disahkan & arsip Berita Acara, dialog detail pengesahan akhir (atau terhubung dengan `manajemen_sempro`), modal pratinjau surat resmi berkop UNUHA + tombol **Cetak / Simpan PDF (`window.print()`)** dan tombol **Unduh DOCX (Template Kampus)**.
3. **Halaman Admin Manajemen Sempro (`/dashboardadmin/manajemen_sempro/page.tsx`):**
   - Bagian **Hasil Akhir Seminar Proposal** pada tab penjadwalan diperbarui agar menampilkan status kelengkapan pelaksanaan (Penilaian masuk, Notulen terisi, Finalisasi Berita Acara oleh Penguji 1) sebelum Admin menekan tombol **Sahkan Hasil Akhir Sempro** (plus tautan/aksi buka pratinjau Berita Acara).
4. **Halaman Mahasiswa Sempro (`/dashboardmahasiswa/sempro/page.tsx`):**
   - Saat `status_pendaftaran === 'SELESAI'`, menampilkan kartu **Hasil Evaluasi & Notulen Seminar Proposal** secara *read-only*: status `LULUS` / `TIDAK LULUS`, Nilai Akhir (`NA`), Huruf Mutu, Angka Mutu, `Hasil Notulen Penguji 1`, `Hasil Notulen Penguji 2`, catatan pembimbing, dan tenggat revisi — tanpa tombol cetak/unduh DOCX/PDF.

---

## 9. Rencana Pengujian & Kriteria Penerimaan (`Acceptance Criteria`)

1. **PHPUnit Feature & Integration Tests (`manajemen_skripsi/tests/Feature/`):**
   - Perhitungan akurat $\text{SAPj}$, $\text{SAPb}$, $\text{NA}$, Huruf Mutu, Angka Mutu, dan batas kelulusan `NA >= 55`.
   - Penegakan *Blind Grading*: sebelum semua penilai submit, API tidak membocorkan skor/komponen penilai lain; setelah 100% submit, rekap & `NA` terbuka.
   - Otorisasi peran & anti-IDOR (`403`): Penguji tidak bisa mengisi kolom Pembimbing (`c1`); Pembimbing tidak bisa memfinalisasi Berita Acara; Mahasiswa & dosen luar tidak bisa menilai/mengisi notulen/finalisasi; **Dosen & Mahasiswa ditolak (`403`) saat mengakses endpoint Admin Berita Acara atau Unduh DOCX**.
   - Guard pengesahan Admin (`PATCH /api/admin/sempro/{id}/hasil`): ditolak (`409`/`422`) bila penilaian/notulen/finalisasi Penguji 1 belum selesai; berhasil jika lengkap, serta menjaga pengarsipan otomatis B-CHAT Proposal saat `lulus` dan pelepasan lock saat `tidak lulus`. *(Test lama di `SemproPendaftaranFeatureTest` yang langsung memanggil `/hasil` akan dilengkapi alur pelaksanaan sesuai kontrak baru ini.)*
   - Validasi integritas output `.docx` yang dihasilkan `SemproTemplateDocxService` (dapat dibuka sebagai ZIP valid, placeholder terisi, tidak ada data bocor).
   - Penambahan test suite baru ke `.github/workflows/ci.yml`.
2. **Frontend Build & Verifikasi:**
   - `npx tsc --noEmit`, `npx eslint`, dan `npm run build` lulus tanpa error.
3. **Browser UAT Terkendali (`:3001` / `:8001` / DB UAT `:3307`):**
   - Uji alur penuh: Penguji 1, Penguji 2, dan Pembimbing aktif mengisi penilaian (*blind* lalu terbuka), pengisian Notulen, finalisasi Berita Acara oleh Penguji 1, pengesahan Admin, cek tampilan *read-only* Mahasiswa, serta verifikasi pratinjau cetak (`window.print()`) dan unduh `.docx` khusus Admin.

