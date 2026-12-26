# RANCANGAN FINAL FITUR PENGAJUAN DOSEN PEMBIMBING SKRIPSI
## Pengajuan SK Pembimbing 1 & 2, Unduh Template Resmi Kampus, Verifikasi Admin, & Aktivasi Otomatis B-CHAT Skripsi

**Status Dokumen:** `DESIGN LOCKED — SIAP UNTUK TAHAP IMPLEMENTASI`
**Tanggal Penetapan:** 26 Desember 2026
**Ruang Lingkup:** Sistem Manajemen Skripsi UNUHA (`manajemen_skripsi` & `frontend_manajemen_skripsi`)

---

## 1. Tujuan & Latar Belakang

Menghubungkan tahap pasca-kelulusan Seminar Proposal menuju tahap **Bimbingan Chat Online Skripsi (`tahap = 'skripsi'`)** melalui fitur **Pengajuan Dosen Pembimbing Skripsi** secara terstruktur, tervalidasi di server, dan siap berkembang:
1. Memastikan hanya mahasiswa yang memenuhi syarat akademik (**judul disetujui** dan **lulus Seminar Proposal**) yang dapat mengajukan Dosen Pembimbing Skripsi.
2. Menyediakan unduhan **2 template dokumen `.docx` resmi kampus secara polos** agar mahasiswa dapat memproses permohonan Kaprodi, penomoran SK di staf kemahasiswaan, dan pengesahan SK Dekan secara offline.
3. Mewajibkan pengunggahan hasil scan SK bertanda tangan Dekan/Kaprodi (PDF maksimal **1 MB**) beserta pemilihan **tepat 2 Dosen Pembimbing Skripsi** (Pembimbing 1 dan Pembimbing 2, boleh sama ataupun berbeda dari Pembimbing Proposal).
4. Menyediakan alur verifikasi ketat oleh Administrator: mengembalikan berkas untuk revisi (`PERLU_PERBAIKAN`) bila terjadi ketidaksesuaian dengan fisik SK, atau mengesahkan SK (`TERVERIFIKASI`) sekaligus menetapkan Pembimbing 1 & 2 secara atomik.
5. Mengeksekusi provisioning room B-CHAT E2EE Skripsi secara otomatis sesudah transaksi penetapan berhasil agar **2 ruang konsultasi E2EE Skripsi** (Mahasiswa ↔ Pembimbing 1 dan Mahasiswa ↔ Pembimbing 2) langsung aktif tanpa intervensi CLI manual.
6. Menjaga modularitas agar di masa mendatang mekanisme offline SK dapat bertransisi ke mode *full-online* tanpa mengubah skema `penugasan_pembimbing`, alur B-CHAT Skripsi, maupun fitur Penggantian Pembimbing (`OPEN-17`).

---

## 2. Keputusan Bisnis & Aturan Akademik Terkunci

| No. | Aspek | Keputusan Final |
|---|---|---|
| 1 | **Template Resmi Kampus** | Tersedia **2 template `.docx`** untuk diunduh **polos apa adanya** oleh mahasiswa yang layak: **(a) Surat Permohonan Usulan Pembimbing Skripsi ke Dekan** dan **(b) Surat Keputusan (SK) Dekan Penunjukan Dosen Pembimbing Skripsi**. Tidak ada *autofill* data pada file unduhan. |
| 2 | **Syarat Kelayakan Mahasiswa** | Mahasiswa wajib memenuhi seluruh syarat berikut pada saat cek kelayakan maupun saat `POST /api/mahasiswa/sk-dokumen`:<br>1. Memiliki tepat 1 data `skripsi` dengan `status_judul === 'disetujui'`.<br>2. Memiliki riwayat `sempro` yang berstatus `status_pendaftaran === 'SELESAI'` dan `status_sempro === 'lulus'`.<br>3. Belum memiliki `PenugasanPembimbing` aktif untuk `tahap === 'skripsi'`.<br>4. Belum memiliki `SkSkripsiDokumen` berstatus `TERVERIFIKASI` maupun `MENUNGGU_PEMERIKSAAN`. |
| 3 | **Aturan Pembimbing 1 & 2** | Seluruh mahasiswa wajib memiliki **tepat 2 dosen pembimbing skripsi** (**Pembimbing 1 wajib** dan **Pembimbing 2 wajib**). Keduanya harus dosen berbeda (`dosen_2_usulan_id !== dosen_1_usulan_id`), dan masing-masing **boleh sama maupun berbeda** dengan Pembimbing Proposal (`tahap = 'proposal'`). |
| 4 | **Validasi Upload Scan SK** | Berkas fisik wajib berformat **PDF (`.pdf`)** dengan ukuran maksimal **1 MB** (`1.000.000` byte desimal, konsisten dengan konstanta `1_000_000` byte pada berkas persyaratan Sempro). Field wajib: `file_sk`, `nomor_sk` (maks. 100 karakter), `tanggal_sk` (`date`), `dosen_1_usulan_id`, dan `dosen_2_usulan_id`. |
| 5 | **Verifikasi Ketat Admin** | Jika nama Dosen Pembimbing 1/2, Nomor SK, atau Tanggal SK pada form tidak sesuai dengan scan SK fisik bertanda tangan, Admin **wajib mengembalikan ke mahasiswa (`PERLU_PERBAIKAN`)** disertai catatan perbaikan wajib (bukan mengubah pilihan dosen secara sepihak). Untuk status `DITOLAK`, catatan Admin juga wajib diisi. |
| 6 | **Versioning Revisi SK** | Revisi pada dokumen berstatus `PERLU_PERBAIKAN` wajib mengunggah scan PDF baru sebagai record versi baru (`versi_ke + 1`, `induk_dokumen_id` mengarah ke versi sebelumnya, versi lama diset `is_terkini = false`) tanpa menghapus berkas dan jejak versi terdahulu. |
| 7 | **Penetapan 1-Klik & Aktivasi Otomatis B-CHAT Skripsi** | Saat Admin mengesahkan SK (`TERVERIFIKASI`), transaksi database secara atomik: mengubah status SK menjadi `TERVERIFIKASI`, menerbitkan 2 record `PenugasanPembimbing` (`tahap = 'skripsi'`, `pembimbing_ke = 1` dan `2`, `status_penugasan = 'AKTIF'`, `sk_dokumen_id`), mencatat 2 log `PenugasanPembimbingLog` (`PENETAPAN_AWAL`), dan mencatat 2 outbox event `SKRIPSI_ROOM_PROVISION`. Pasca-commit (`DB::afterCommit`), backend langsung memanggil `BchatProvisioningWorkerService` agar kedua room E2EE Skripsi aktif seketika. |
| 8 | **Kesiapan Transisi Full-Online** | Proses unduh template & unggah SK terisolasi pada layanan SK (`SkSkripsiDokumen` + template service), sedangkan Bimbingan Skripsi E2EE dan Penggantian Pembimbing tetap mengacu ke `penugasan_pembimbing`. Saat nantinya SK diterbitkan otomatis secara online oleh Kaprodi/Dekan, hanya sumber pembuatan record `sk_skripsi_dokumen` yang diganti. |

---

## 3. Alur Kerja End-to-End (`State Machine`)

```
[Mahasiswa: Judul Disetujui & Sempro SELESAI + LULUS]
   │
   ├──► (1) Buka /dashboardmahasiswa/pengajuan_dospem -> Tab "Pembimbing Skripsi"
   │        - Sistem cek GET /api/mahasiswa/sk-dokumen/status-kelayakan
   │        - Mahasiswa unduh 2 template .docx polos (Surat Permohonan & Draft SK)
   │        - Proses offline: permohonan Kaprodi -> penomoran SK staff -> TTD Dekan/Kaprodi
   │
   ├──► (2) Mahasiswa unggah scan PDF SK bertanda tangan (<= 1 MB), Nomor SK, Tanggal SK,
   │        serta pilih Dospem 1 & Dospem 2 (POST /api/mahasiswa/sk-dokumen)
   │        - Status SK -> MENUNGGU_PEMERIKSAAN
   │        - Notifikasi akademik terkirim ke Admin
   │
   ▼
[Admin Meninjau Antrean di /dashboardadmin/penetapan_dospem -> Tab "SK & Dospem Skripsi"]
   │
   ├──► (3a) Jika TIDAK COCOK / dokumen bermasalah:
   │         Admin pilih "Minta Perbaikan (PERLU_PERBAIKAN)" atau "Tolak (DITOLAK)"
   │         (catatan_admin wajib diisi) -> Notifikasi ke Mahasiswa
   │         └──► Mahasiswa unggah revisi via POST /api/mahasiswa/sk-dokumen/{id}/revisi
   │              (membuat versi_ke + 1, status kembali MENUNGGU_PEMERIKSAAN)
   │
   └──► (3b) Jika COCOK & SAH:
             Admin konfirmasi "Verifikasi & Tetapkan Pembimbing 1 & 2"
             (PATCH /api/admin/sk-dokumen/{id}/verifikasi dengan status_dokumen = 'TERVERIFIKASI')
             - Transaksi Atomik:
               1. Lock baris SK & Skripsi (mencegah double-assign)
               2. Pastikan Dospem 1 & 2 terisi dan berbeda, belum ada slot skripsi AKTIF
               3. Update SK -> TERVERIFIKASI
               4. Insert 2 row penugasan_pembimbing (tahap='skripsi', ke=1 & ke=2, AKTIF)
               5. Insert 2 row penugasan_pembimbing_logs (PENETAPAN_AWAL)
               6. Insert 2 row bchat_provisioning_outbox (SKRIPSI_ROOM_PROVISION)
             - Pasca-Commit (afterCommit):
               7. Jalankan BchatProvisioningWorkerService untuk event SKRIPSI_ROOM_PROVISION
               8. Kirim notifikasi akademik ke Mahasiswa, Dospem 1, dan Dospem 2
             │
             ▼
[Mahasiswa & Dospem 1 & 2: Ruang B-CHAT Skripsi E2EE Aktif & Siap Konsultasi]
```

---

## 4. Rancangan Database & Aset Template

### 4.1 Skema Database (Tanpa Migrasi Tabel Baru)
Seluruh tabel dan relasi yang dibutuhkan sudah tersedia dari migrasi B-CHAT yang telah berjalan:
- `sk_skripsi_dokumen` (`2026_11_07_000001`): `skripsi_id`, `mahasiswa_id`, `versi_ke`, `is_terkini`, `induk_dokumen_id`, `nomor_sk`, `tanggal_sk`, `file_path`, `file_hash_sha256`, `file_size_bytes`, `status_dokumen`, `admin_id`, `diperiksa_at`, `catatan_admin`, `dosen_1_usulan_id`, `dosen_2_usulan_id`, virtual slot `terkini_slot`.
  - **Catatan kompatibilitas skema:** Kolom `dosen_2_usulan_id` di database tetap `nullable` agar tidak memutus data/migrasi historis, tetapi **diwajibkan (`required`)** pada lapisan validasi Request (`StoreSkDokumenMahasiswaRequest`, `UpdateSkDokumenMahasiswaRequest`) dan verifikasi Admin.
- `penugasan_pembimbing` (`2026_11_07_000002`): mendukung `tahap = 'skripsi'`, `pembimbing_ke = 1 | 2`, `sk_dokumen_id` (wajib terisi oleh *check constraint* `chk_penugasan_tahap_sk_bifurcation`), `status_penugasan = 'AKTIF'`, serta *unique active slot* (`uk_skripsi_active_slot`).
- `penugasan_pembimbing_logs`, `bchat_provisioning_outbox`, dan `notifications`: tidak memerlukan perubahan struktur tabel.

### 4.2 Penyimpanan 2 Template `.docx` Resmi UNUHA
Dua file `.docx` resmi yang telah diserahkan pada sesi ini disimpan pada direktori privat backend:
1. `manajemen_skripsi/resources/templates/sk_skripsi/template_permohonan_pembimbing_skripsi_unuha.docx`
   - *(Sumber: `media_1798285677346_71a56189.docx` — Surat Permohonan Usulan Penunjukan Pembimbing Skripsi ke Dekan)*
2. `manajemen_skripsi/resources/templates/sk_skripsi/template_sk_dekan_pembimbing_skripsi_unuha.docx`
   - *(Sumber: `media_1798285677435_90e4575c.docx` — Keputusan Dekan Penunjukan Dosen Pembimbing Skripsi)*

File diunduh polos apa adanya melalui streaming response dengan header download DOCX standar dan pengecekan keberadaan file di server.

---

## 5. Kontrak Endpoint API & Otorisasi

### 5.1 Endpoint Mahasiswa (`/api/mahasiswa/sk-dokumen*`)
Middleware wajib: `['auth:sanctum', 'role:mahasiswa']` + Policy `SkSkripsiDokumenPolicy`.

1. `GET /api/mahasiswa/sk-dokumen/status-kelayakan` *(Baru)*
   - Mengembalikan:
     - `layak_mengajukan` (`boolean`) dan `checklist`:
       - `judul_disetujui` (`boolean`)
       - `sempro_lulus` (`boolean`) + ringkasan status Sempro terakhir (`status_pendaftaran`, `status_sempro`, `tanggal_selesai`)
       - `belum_punya_sk_aktif` (`boolean`)
       - `belum_punya_penugasan_skripsi` (`boolean`)
     - `alasan_ketidaklayakan` (`string|null`)
     - `skripsi` (`id_skripsi`, `judul`, `status_judul`)
     - `pembimbing_proposal` (info Pembimbing Proposal aktif/terakhir sebagai referensi mahasiswa)
     - `pembimbing_skripsi` (array Penugasan Pembimbing `tahap = 'skripsi'` & `status_penugasan = 'AKTIF'` lengkap dengan `pembimbing_ke` 1 & 2, nama dosen, NIDN, dan `bchat_room_uuid` jika sudah diprovisikan)
     - `dokumen_terkini` (`SkSkripsiDokumen|null`)
     - `template_tersedia` (`permohonan`, `sk`)

2. `GET /api/mahasiswa/sk-dokumen/dosen-options` *(Baru)*
   - Mengembalikan daftar seluruh dosen aktif (`id_dosen`, `nama_dosen`, `NIDN`, `prodi`/`fakultas` bila relevan) agar mahasiswa dapat memilih Pembimbing 1 dan Pembimbing 2 sesuai yang tertulis di SK.

3. `GET /api/mahasiswa/sk-dokumen/template/{jenis}` *(Baru)*
   - `{jenis}` $\in$ `['permohonan', 'sk']` (HTTP `404` jika tidak valid).
   - Otorisasi: hanya mahasiswa terautentikasi (`Gate::authorize('viewAny', SkSkripsiDokumen::class)` + role mahasiswa; mahasiswa yang judul & Sempro-nya belum lulus tetap ditolak dengan `422` atau boleh mengunduh hanya saat layak sesuai checklist kelayakan — ditegakkan konsisten dengan UI yang membuka unduhan ketika layak).
   - Mengembalikan file `.docx` polos resmi sesuai `{jenis}`.

4. `GET /api/mahasiswa/sk-dokumen` *(Eksisting — diperketat)*
   - Mengembalikan daftar seluruh versi SK milik mahasiswa login (`versi_ke` descending), termasuk relasi `dosen1Usulan`, `dosen2Usulan`, `admin`, `indukDokumen`, dan `penugasanPembimbing.dosen`.

5. `POST /api/mahasiswa/sk-dokumen` *(Eksisting — diperketat)*
   - **Validasi Input (`StoreSkDokumenMahasiswaRequest`):**
     - `file_sk`: `required|file|mimes:pdf`, maksimal `1_000_000` byte (1 MB).
     - `nomor_sk`: `required|string|max:100`.
     - `tanggal_sk`: `required|date`.
     - `dosen_1_usulan_id`: `required|integer|exists:dosen,id_dosen`.
     - `dosen_2_usulan_id`: **`required`**`|integer|exists:dosen,id_dosen|different:dosen_1_usulan_id`.
   - **Guard Akademik Server-Side (`SkSkripsiDokumenMahasiswaController::store`):**
     - Wajib `skripsi.status_judul === 'disetujui'`.
     - **Guard Baru:** Wajib memiliki record `sempro` untuk `id_skripsi` terkait dengan `status_pendaftaran === 'SELESAI'` dan `status_sempro === 'lulus'`. Gagal `422` jika belum lulus Sempro.
     - Wajib belum memiliki `PenugasanPembimbing` aktif untuk `tahap = 'skripsi'` (`409` jika sudah ditetapkan).
     - Wajib belum memiliki `SkSkripsiDokumen` berstatus `TERVERIFIKASI` atau `MENUNGGU_PEMERIKSAAN` (`409`).
     - Wajib melakukan `lockForUpdate()` pada `skripsi` agar aman dari pengajuan ganda bersamaan.
   - **Pasca-Commit:** Kirim notifikasi akademik ke seluruh Admin aktif (`evtSkDokumenDiupload`).

6. `POST /api/mahasiswa/sk-dokumen/{id}/revisi` *(Eksisting — diperketat)*
   - Validasi input (`UpdateSkDokumenMahasiswaRequest`): `file_sk` PDF maksimal `1_000_000` byte (1 MB) (diwajibkan pada revisi), `nomor_sk`, `tanggal_sk`, `dosen_1_usulan_id` wajib, `dosen_2_usulan_id` wajib & berbeda dari Dospem 1.
   - Hanya diizinkan bila `$dokumen->is_terkini === true` dan `status_dokumen === 'PERLU_PERBAIKAN'`.
   - Membuat versi baru (`versi_ke + 1`), menonaktifkan `is_terkini` versi lama, mengembalikan status ke `MENUNGGU_PEMERIKSAAN`, dan mengirim notifikasi ke Admin.

7. `GET /api/mahasiswa/sk-dokumen/{id}/download` *(Eksisting)* & `GET /api/mahasiswa/sk-dokumen/{id}/preview` *(Baru)*
   - Dilindungi `Gate::authorize('view', $dokumen)` (mahasiswa hanya bisa akses dokumen miliknya sendiri).
   - `preview` menyajikan PDF inline (`Content-Disposition: inline`) agar dapat dilihat langsung di tab/modal browser.

### 5.2 Endpoint Admin (`/api/admin/sk-dokumen*` & `/api/admin/penugasan-pembimbing*`)
Middleware wajib: `['auth:sanctum', 'admin']` + Policy `SkSkripsiDokumenPolicy` & `PenugasanPembimbingPolicy`.

1. `GET /api/admin/sk-dokumen` *(Eksisting — diperkaya relasi & metadata)*
   - Mendukung filter `status`, pencarian `search` (nama mahasiswa, NIM, nomor SK), serta memuat relasi `mahasiswa.user`, `skripsi.penugasanPembimbingAktif` (untuk menampilkan Pembimbing Proposal vs Pembimbing Skripsi aktif), `dosen1Usulan`, `dosen2Usulan`, `admin`, dan `penugasanPembimbing.dosen`.

2. `GET /api/admin/sk-dokumen/{id}` *(Eksisting)*
   - Detail lengkap SK, riwayat versi (`indukDokumen`, `dokumenRevisi`), dan info `sempro` kelulusan + Pembimbing Proposal aktif sebagai pembanding bagi Admin.

3. `GET /api/admin/sk-dokumen/{id}/download` *(Eksisting)* & `GET /api/admin/sk-dokumen/{id}/preview` *(Baru)*
   - Pratinjau PDF inline dan unduh PDF privat oleh Admin.

4. `PATCH /api/admin/sk-dokumen/{id}/verifikasi` *(Diperbarui: Atomik + Auto-Penetapan + Outbox Execution)*
   - **Validasi Input (`VerifySkDokumenAdminRequest`):**
     - `status_dokumen`: `required|string|in:TERVERIFIKASI,PERLU_PERBAIKAN,DITOLAK`.
     - `catatan_admin`: **`required_if:status_dokumen,PERLU_PERBAIKAN,DITOLAK`**`|nullable|string|max:1000`. *(Menjamin mahasiswa selalu menerima alasan jelas saat SK dikembalikan untuk revisi atau ditolak).*
     - Catatan kompatibilitas opsional: `tanggal_mulai` (`nullable|date`, default `tanggal_sk` atau tanggal hari ini).
   - **Alur Jika `PERLU_PERBAIKAN` atau `DITOLAK`:**
     - Transaksi atomik (`lockForUpdate()` pada `SkSkripsiDokumen`), perbarui status, `catatan_admin`, `admin_id`, `diperiksa_at`.
     - Kirim notifikasi akademik ke Mahasiswa.
   - **Alur Jika `TERVERIFIKASI` (1-Klik Verifikasi SK + Penetapan Dospem 1 & 2):**
     - Di dalam satu transaksi database (`DB::transaction`):
       1. Lock `SkSkripsiDokumen` (`id`) dan `Skripsi` (`skripsi_id`).
       2. Validasi ketat: `$lockedDokumen->is_terkini` harus `true`; `dosen_1_usulan_id` dan `dosen_2_usulan_id` keduanya wajib terisi dan berbeda (`422` jika tidak lengkap — paksa dikembalikan sebagai revisi); belum ada slot `PenugasanPembimbing` `AKTIF` untuk `(skripsi_id, 'skripsi', 1)` maupun `(skripsi_id, 'skripsi', 2)` (`409` jika sudah terisi).
       3. Update `SkSkripsiDokumen` → `TERVERIFIKASI`, `admin_id`, `diperiksa_at`, `catatan_admin`.
       4. Buat **2 record `PenugasanPembimbing`** (`tahap = 'skripsi'`, `pembimbing_ke = 1` → `dosen_1_usulan_id`, dan `pembimbing_ke = 2` → `dosen_2_usulan_id`, `sk_dokumen_id = $lockedDokumen->id`, `status_penugasan = 'AKTIF'`, `tanggal_mulai`). Tautkan `linkReplacedAssignment` jika ada histori lama.
       5. Buat **2 record `PenugasanPembimbingLog`** (`tindakan = 'PENETAPAN_AWAL'`, `status_sesudah = 'AKTIF'`).
       6. Panggil `BchatProvisioningOutboxService::recordRoomProvisioningEvent()` untuk **masing-masing** dari kedua penugasan tersebut (menghasilkan 2 outbox event `SKRIPSI_ROOM_PROVISION`).
     - **Pasca-Commit (setelah transaksi DB sukses commit):**
       7. Jalankan pemrosesan outbox langsung via `BchatProvisioningWorkerService` (misal memanggil helper `processOutboxForEvents($outboxIds)` / `processEventById` secara idempoten dengan `try-catch` aman agar kegagalan worker sementara tidak membatalkan status `TERVERIFIKASI` dan tetap bisa di-retry oleh scheduler `bchat:process-outbox`).
       8. Kirim notifikasi akademik via `AcademicNotificationDispatcher` ke **Mahasiswa**, **Dosen Pembimbing 1**, dan **Dosen Pembimbing 2**.
   - **Kompatibilitas Endpoint Lama (`PenugasanPembimbingAdminController::store`):**
     - Tetap dipertahankan berfungsi normal untuk penugasan manual/API terpisah atau pengujian historis, serta turut memicu pasca-commit outbox worker untuk `SKRIPSI_ROOM_PROVISION` bila dipanggil langsung.

---

## 6. Rancangan Notifikasi Akademik (`AcademicNotificationDispatcher`)

Menambahkan method notifikasi baru pada [AcademicNotificationDispatcher.php](file:///d:/Aplikasi/laragon/www/sistem_manajamen_skripsi/manajemen_skripsi/app/Services/AcademicNotificationDispatcher.php) sesuai pola `DB::afterCommit()` + WebPush/Database Notification yang sudah berjalan:
1. `dispatchEvtSkDokumenDiupload(SkSkripsiDokumen $dokumen, bool $isRevision)`:
   - Penerima: seluruh User `admin` aktif.
   - Isi: Informasi mahasiswa mengunggah (atau mengirim revisi ke-N) SK Pembimbing Skripsi nomor `{nomor_sk}` menunggu verifikasi.
2. `dispatchEvtSkDokumenDikembalikan(SkSkripsiDokumen $dokumen, string $status)`:
   - Penerima: User `mahasiswa` pemilik SK.
   - Isi: Pemberitahuan status `PERLU_PERBAIKAN` atau `DITOLAK` beserta `catatan_admin` agar mahasiswa segera memperbaiki dan mengunggah ulang PDF SK.
3. `dispatchEvtDospemSkripsiDitetapkan(SkSkripsiDokumen $dokumen, PenugasanPembimbing $p1, PenugasanPembimbing $p2)`:
   - Penerima: User `mahasiswa` pemilik skripsi, User `dosen` Pembimbing 1, dan User `dosen` Pembimbing 2.
   - Isi:
     - Untuk **Mahasiswa**: SK nomor `{nomor_sk}` disahkan; Pembimbing Skripsi 1 & 2 telah aktif dan ruang bimbingan chat E2EE Skripsi siap digunakan.
     - Untuk **Dosen 1 & Dosen 2**: Pemberitahuan resmi ditugaskan sebagai **Pembimbing Utama (1)** atau **Pembimbing Pendamping (2)** untuk mahasiswa terkait beserta akses ke `/dashboarddosen/pembimbing_skripsi`.

---

## 7. Rancangan Perubahan Frontend

### 7.1 Mahasiswa — Halaman Pengajuan Dospem (`/dashboardmahasiswa/pengajuan_dospem/page.tsx`)
Memperbarui halaman agar memiliki **2 Tab Navigasi** (dengan komponen modular di `src/components/pembimbing/`):
1. **Tab 1 — Pembimbing Proposal:** Fungsionalitas pengajuan Pembimbing Proposal yang sudah ada tetap utuh tanpa regresi.
2. **Tab 2 — Pembimbing Skripsi (Pasca-Sempro):**
   - **Panel Checklist Kelayakan:** Judul Disetujui, Seminar Proposal Selesai & Lulus, Status Penetapan Dospem Skripsi.
   - **Panel Unduh Template Resmi (2 Berkas `.docx` Polos):**
     - Tombol unduh **1. Surat Permohonan Usulan Pembimbing (ke Dekan)**.
     - Tombol unduh **2. Draft SK Dekan Penunjukan Pembimbing Skripsi**.
     - Panduan singkat alur offline: cetak template → ajukan penunjukan Dospem 1 & 2 ke Kaprodi + nomor SK ke staf kemahasiswaan → tanda tangan Dekan/Kaprodi → scan PDF (maks. 1 MB) lalu unggah pada form di bawah.
   - **Form Unggah SK / Revisi SK:**
     - Input `Nomor SK`, `Tanggal SK`, dropdown `Dosen Pembimbing 1` (wajib), dropdown `Dosen Pembimbing 2` (wajib, disaring/divalidasi tidak sama dengan Pembimbing 1; memberi info penanda jika merupakan Pembimbing Proposal sebelumnya agar mahasiswa mudah mengenali apakah sama atau berbeda), dan input file PDF maksimal **1 MB** (validasi ukuran dan tipe PDF di klien + server).
     - Dilengkapi dialog konfirmasi (`ConfirmActionModal` atau modal konfirmasi seragam) sebelum mengirim agar terhindar dari salah pilih dosen/file.
   - **Panel Status & Riwayat Versi SK + Kartu Dospem Skripsi Aktif:**
     - Menampilkan status dokumen terkini (`Menunggu Pemeriksaan`, `Perlu Perbaikan` dengan kotak kuning catatan Admin + form unggah revisi versi baru, `Ditolak`, atau `Terverifikasi`).
     - Tombol **Pratinjau PDF** & **Unduh PDF**.
     - Jika sudah ditetapkan: kartu **Dosen Pembimbing 1** dan **Dosen Pembimbing 2** berstatus `AKTIF` lengkap dengan tombol langsung menuju `/dashboardmahasiswa/bimbingan` / ruang chat B-CHAT Skripsi.

### 7.2 Mahasiswa — Halaman Bimbingan Saya (`/dashboardmahasiswa/bimbingan/page.tsx`)
- Menampilkan ringkasan status pembimbing aktif milik mahasiswa (Pembimbing Proposal apabila masih aktif/terarsip, serta **Pembimbing Skripsi 1** dan **Pembimbing Skripsi 2** bila sudah ditetapkan).
- Memperbarui akses tombol menuju `/dashboardmahasiswa/bimbingan/chat` agar dinamis mengenali konteks **Bimbingan Skripsi E2EE** ketika Dospem Skripsi sudah aktif (bahkan menampilkan pintasan langsung ke room Pembimbing 1 & Pembimbing 2 atau daftar room di `BchatProposalChat`).
- Menjaga bagian Penggantian Pembimbing (`PenggantianPembimbingMahasiswaSection`) tetap bekerja normal di bawahnya.

### 7.3 Admin — Halaman Penetapan & Penggantian Pembimbing (`/dashboardadmin/penetapan_dospem/page.tsx`)
Memperluas navigasi tab panel Admin menjadi **3 Tab**:
1. **Penetapan Pembimbing Proposal** *(eksisting, tidak berubah)*.
2. **Pengajuan SK & Dospem Skripsi** *(Baru — melalui komponen modular `SkDospemSkripsiAdminPanel.tsx`)*:
   - Ringkasan statistik antrean (`Menunggu Pemeriksaan`, `Perlu Perbaikan`, `Terverifikasi`, `Ditolak`).
   - Filter status dan pencarian (nama mahasiswa, NIM, Nomor SK).
   - Tabel daftar pengajuan SK dengan badge status, Nomor SK, dan nama Dospem 1 & 2 usulan mahasiswa.
   - **Modal Pemeriksaan & Verifikasi SK:**
     - Identitas mahasiswa, prodi/fakultas, judul skripsi, dan info Pembimbing Proposal sebelumnya.
     - Perbandingan visual data form yang diinput mahasiswa (`Nomor SK`, `Tanggal SK`, `Dospem 1`, `Dospem 2`) bersebelahan dengan **Pratinjau PDF SK** (embed `iframe`/objek PDF dari `/api/admin/sk-dokumen/{id}/preview` + tombol buka di tab baru / unduh).
     - Peringatan verifikasi ketat: *Pastikan Nomor SK, Tanggal SK, Pembimbing 1, Pembimbing 2, dan tanda tangan pada PDF cocok 100% sebelum mengesahkan; jika tidak cocok, wajib pilih Minta Perbaikan.*
     - 3 aksi jelas dengan dialog konfirmasi:
       1. **Sahkan SK & Tetapkan Dospem 1 & 2** (`TERVERIFIKASI`) → mengaktifkan kedua pembimbing + langsung membuka 2 room B-CHAT Skripsi.
       2. **Minta Perbaikan ke Mahasiswa** (`PERLU_PERBAIKAN`, catatan Admin wajib diisi).
       3. **Tolak SK** (`DITOLAK`, catatan Admin wajib diisi).
     - Accordion riwayat versi (`indukDokumen`) dan info penugasan pembimbing yang sudah aktif.
3. **Penggantian Pembimbing Skripsi** *(eksisting `PenggantianPembimbingAdminPanel`, tidak berubah)*.

### 7.4 Dosen — Dashboard Pembimbing Skripsi (`/dashboarddosen/pembimbing_skripsi/page.tsx`)
Memastikan daftar mahasiswa bimbingan di halaman Dosen membedakan/menampilkan tahap `proposal` dan `skripsi` (sebagai Pembimbing 1 atau Pembimbing 2) dengan tautan langsung ke ruang chat E2EE `/dashboarddosen/pembimbing_skripsi/chat`. *(Akan diperiksa saat implementasi untuk memastikan tampilan label `Pembimbing 1 Skripsi` / `Pembimbing 2 Skripsi` sudah akurat).*

---

## 8. Isolasi Keamanan & Integritas Sistem

1. **Anti-IDOR & Otorisasi Berlapis:**
   - Mahasiswa hanya dapat melihat, pratinjau, dan mengunduh dokumen SK miliknya (`SkSkripsiDokumenPolicy::view`), serta tidak bisa mengirim `status_dokumen`, `admin_id`, `skripsi_id`, atau `mahasiswa_id` dari payload.
   - Hanya `role === 'admin'` yang berwenang memverifikasi SK atau menetapkan `PenugasanPembimbing` (`403 Forbidden` bagi Mahasiswa/Dosen).
2. **Penyimpanan Privat & Anti-Path Traversal:**
   - Seluruh file PDF SK disimpan di disk `local` (`storage/app/private/sk_skripsi/`) dengan nama UUID terenkode dan hash SHA-256; path fisik storage tidak pernah diekspos ke URL publik.
   - Unduhan template menggunakan mapping whitelist kunci `'permohonan' | 'sk'` ke path konstanta server-side (zero input path dari klien).
3. **Konkurensi & Integritas Atomik:**
   - `lockForUpdate()` pada record `SkSkripsiDokumen` dan `Skripsi` memastikan dua tab/request Admin atau Mahasiswa tidak dapat membuat slot `is_terkini` ganda ataupun menerbitkan slot Pembimbing 1/2 ganda.
   - Constraint database MySQL (`chk_penugasan_tahap_sk_bifurcation`, `uk_skripsi_active_slot`, `uk_terkini_slot`) menjadi jaring pengaman final pada level engine DB.

---

## 9. Rencana Pengujian & Penyelarasan Regresi

1. **Penyelarasan Test Eksisting (`SkSkripsiDokumenAuthorizationFeatureTest.php` & Test B-CHAT terkait):**
   - Menyesuaikan fixture `setUp()` pada [SkSkripsiDokumenAuthorizationFeatureTest.php](file:///d:/Aplikasi/laragon/www/sistem_manajamen_skripsi/manajemen_skripsi/tests/Feature/SkSkripsiDokumenAuthorizationFeatureTest.php) dengan data `Sempro` (`status_pendaftaran = 'SELESAI'`, `status_sempro = 'lulus'`) karena `POST /api/mahasiswa/sk-dokumen` kini menegakkan kelayakan Sempro Lulus.
   - Memeriksa apakah ada test B-CHAT lain yang memanggil endpoint upload SK atau verifikasi SK agar tetap lulus tanpa melemahkan aturan bisnis baru.
2. **Feature & Integration Test Baru (`PengajuanDospemSkripsiFeatureTest.php`):**
   - **Kelayakan Akademik:** Mahasiswa dengan judul disetujui tetapi **belum Sempro / Sempro `tidak lulus` / Sempro masih `TERJADWAL`** ditolak (`422`) saat mengunggah SK dan berstatus `layak_mengajukan = false` pada `status-kelayakan`.
   - **Unduh Template:** Mahasiswa dapat mengunduh template `permohonan` dan `sk` (`.docx` valid, konten asli polos), sementara template key tidak valid mengembalikan `404` dan role non-mahasiswa ditolak `403`.
   - **Validasi SK & 2 Pembimbing:** Menolak file non-PDF, menolak PDF `> 1.000.000` byte, menolak apabila `dosen_2_usulan_id` kosong, dan menolak apabila `dosen_1_usulan_id === dosen_2_usulan_id`. Mengizinkan Pembimbing 1/2 sama maupun berbeda dari Pembimbing Proposal.
   - **Alur Revisi & Verifikasi Ketat Admin:** `PERLU_PERBAIKAN` / `DITOLAK` gagal `422` bila `catatan_admin` kosong; revisi menciptakan versi 2 sambil mempertahankan versi 1 sebagai arsip (`is_terkini = false`); akses cross-student / dosen luar / non-admin ditolak `403`.
   - **Penetapan Atomik & Auto-Provisioning B-CHAT Skripsi:** Verifikasi `TERVERIFIKASI` langsung membuat 2 record `PenugasanPembimbing` (`tahap = 'skripsi'`, `pembimbing_ke` 1 & 2, `status_penugasan = 'AKTIF'`), 2 log audit, 2 outbox `SKRIPSI_ROOM_PROVISION` berstatus `PROCESSED`/`DONE`, **2 room B-CHAT Skripsi terbentuk otomatis lengkap dengan anggota Mahasiswa+Dosen**, serta notifikasi masuk untuk Mahasiswa, Dosen 1, dan Dosen 2.
   - Penambahan test suite baru ke `.github/workflows/ci.yml` jika diperlukan agar ikut terjaga di GitHub Actions CI.
3. **Validasi Build & UAT Browser:**
   - Backend PHPUnit suite (termasuk regresi `SkSkripsiDokumenAuthorizationFeatureTest`, `PenggantianPembimbingFeatureTest`, dan B-CHAT lifecycle tests).
   - Frontend: `npx tsc --noEmit`, `npx eslint`, dan `npm run build` lulus tanpa error.
   - Uji E2E Browser UAT (`:3001` / `:8001` / DB UAT `:3307`) mulai dari Mahasiswa cek kelayakan & unduh 2 template `.docx` polos → unggah SK PDF $\le 1\text{ MB}$ dengan 2 dosen → Admin minta revisi → Mahasiswa revisi → Admin sahkan & tetapkan 2 Dospem → **verifikasi langsung ruang B-CHAT Skripsi mahasiswa dan kedua dosen langsung muncul dan siap dipakai chat**.
