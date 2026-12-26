<?php

namespace App\Services;

use App\Constants\AcademicConstant;
use App\Models\Dosen;
use App\Models\PengujiSempro;
use App\Models\PenugasanKaprodi;
use App\Models\PenugasanPembimbing;
use App\Models\Sempro;
use App\Models\SemproBeritaAcara;
use App\Models\SemproLog;
use App\Models\SemproNotulen;
use App\Models\SemproPenilaian;
use App\Models\User;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

class SemproPelaksanaanService
{
    public function __construct(
        private readonly ?AcademicNotificationDispatcher $notificationDispatcher = null
    ) {
    }

    private function resolveNotificationDispatcher(): AcademicNotificationDispatcher
    {
        return $this->notificationDispatcher ?? app(AcademicNotificationDispatcher::class);
    }

    /**
     * Daftar penilai wajib untuk satu Sempro: Penguji 1, Penguji 2, dan seluruh Pembimbing Proposal AKTIF.
     *
     * @return Collection<int, array{dosen_id: int, peran_penilai: string, peran_label: string, nama_dosen: string, NIDN: string}>
     */
    public function resolveMandatoryAssessors(Sempro $sempro): Collection
    {
        $items = collect();

        $examiners = PengujiSempro::with('dosen')
            ->where('id_sempro', $sempro->id_sempro)
            ->orderBy('peran', 'asc')
            ->get();

        foreach ($examiners as $ex) {
            if (!$ex->dosen) {
                continue;
            }
            $peranKey = $ex->peran === 'penguji 1'
                ? SemproPenilaian::PERAN_PENGUJI_1
                : SemproPenilaian::PERAN_PENGUJI_2;

            $items->push([
                'dosen_id'      => (int) $ex->id_dosen,
                'peran_penilai' => $peranKey,
                'peran_label'   => $ex->peran === 'penguji 1' ? 'Penguji 1 (Ketua Sidang)' : 'Penguji 2',
                'nama_dosen'    => (string) $ex->dosen->nama_dosen,
                'NIDN'          => (string) ($ex->dosen->NIDN ?? '-'),
            ]);
        }

        $advisors = PenugasanPembimbing::with('dosen')
            ->where('skripsi_id', $sempro->id_skripsi)
            ->where('tahap', 'proposal')
            ->where('status_penugasan', 'AKTIF')
            ->orderBy('pembimbing_ke', 'asc')
            ->get();

        foreach ($advisors as $adv) {
            if (!$adv->dosen) {
                continue;
            }
            $peranKey = ((int) $adv->pembimbing_ke) === 2
                ? SemproPenilaian::PERAN_PEMBIMBING_2
                : SemproPenilaian::PERAN_PEMBIMBING_1;

            $items->push([
                'dosen_id'      => (int) $adv->dosen_id,
                'peran_penilai' => $peranKey,
                'peran_label'   => "Pembimbing {$adv->pembimbing_ke} Proposal",
                'nama_dosen'    => (string) $adv->dosen->nama_dosen,
                'NIDN'          => (string) ($adv->dosen->NIDN ?? '-'),
            ]);
        }

        return $items->unique('dosen_id')->values();
    }

    public function resolveActiveKaprodi(?string $prodi): ?PenugasanKaprodi
    {
        if ($prodi === null || trim($prodi) === '') {
            return null;
        }

        return PenugasanKaprodi::with('dosen')
            ->where('prodi', trim($prodi))
            ->where('is_aktif', true)
            ->orderByDesc('id')
            ->first();
    }

    /**
     * [DOSEN] Mengambil detail pelaksanaan Sempro (Penilaian dengan Blind Grading, Notulen, Berita Acara).
     *
     * @return array<string, mixed>
     */
    public function getPelaksanaanForDosen(User $user, int|string $semproId): array
    {
        $dosen = $this->resolveDosenOrFail($user);
        $sempro = $this->loadSemproPelaksanaan($semproId);

        if (!in_array($sempro->status_pendaftaran, [Sempro::STATUS_TERJADWAL, Sempro::STATUS_SELESAI], true)) {
            throw new \DomainException(
                "Pelaksanaan Sempro hanya tersedia ketika berstatus TERJADWAL atau SELESAI (status saat ini: {$sempro->status_pendaftaran}).",
                409
            );
        }

        $mandatory = $this->resolveMandatoryAssessors($sempro);
        $myAssignment = $mandatory->firstWhere('dosen_id', (int) $dosen->id_dosen);
        if (!$myAssignment) {
            throw new \DomainException(
                'Anda tidak terdaftar sebagai Dosen Penguji atau Pembimbing Proposal aktif pada Seminar Proposal ini.',
                403
            );
        }

        return $this->buildPelaksanaanPayload($sempro, $mandatory, $myAssignment, false);
    }

    /**
     * [DOSEN] Menyimpan atau memperbarui Lembar Penilaian oleh Penguji 1, Penguji 2, atau Pembimbing aktif.
     *
     * @param  array<string, mixed>  $validated
     * @return array<string, mixed>
     */
    public function simpanPenilaianDosen(User $user, int|string $semproId, array $validated): array
    {
        $dosen = $this->resolveDosenOrFail($user);

        return DB::transaction(function () use ($user, $dosen, $semproId, $validated) {
            $lockedSempro = Sempro::where('id_sempro', $semproId)->lockForUpdate()->firstOrFail();

            if ($lockedSempro->status_pendaftaran !== Sempro::STATUS_TERJADWAL || $lockedSempro->selesai_at !== null) {
                throw new \DomainException(
                    "Penilaian hanya dapat disimpan ketika Sempro berstatus TERJADWAL (status saat ini: {$lockedSempro->status_pendaftaran}).",
                    409
                );
            }

            $existingBa = SemproBeritaAcara::where('sempro_id', $lockedSempro->id_sempro)
                ->lockForUpdate()
                ->first();

            if ($existingBa && in_array($existingBa->status_berita_acara, [
                SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI,
                SemproBeritaAcara::STATUS_DISAHKAN_ADMIN,
            ], true)) {
                throw new \DomainException(
                    'Berita Acara Ujian sudah difinalisasi oleh Penguji 1 sehingga penilaian telah dikunci.',
                    409
                );
            }

            $mandatory = $this->resolveMandatoryAssessors($lockedSempro);
            $myAssignment = $mandatory->firstWhere('dosen_id', (int) $dosen->id_dosen);
            if (!$myAssignment) {
                throw new \DomainException(
                    'Anda bukan Dosen Penguji atau Pembimbing Proposal aktif pada Seminar Proposal ini.',
                    403
                );
            }

            $peranPenilai = $myAssignment['peran_penilai'];
            $isPenguji = SemproPenilaian::isPeranPenguji($peranPenilai);

            if (!$isPenguji && (!isset($validated['c1_proses_pembimbingan']) || $validated['c1_proses_pembimbingan'] === null || $validated['c1_proses_pembimbingan'] === '')) {
                throw new \DomainException(
                    'Komponen C (Proses Pembimbingan) wajib diisi oleh Dosen Pembimbing Proposal.',
                    422
                );
            }

            $beforeSubmittedCount = SemproPenilaian::where('sempro_id', $lockedSempro->id_sempro)
                ->whereNotNull('submitted_at')
                ->count();

            $computed = SemproPenilaian::computeScores($peranPenilai, $validated);

            SemproPenilaian::updateOrCreate(
                [
                    'sempro_id' => $lockedSempro->id_sempro,
                    'dosen_id'  => (int) $dosen->id_dosen,
                ],
                [
                    'peran_penilai'               => $peranPenilai,
                    'a1_kualitas_topik'           => round((float) $validated['a1_kualitas_topik'], 2),
                    'a2_kedalaman_materi'         => round((float) $validated['a2_kedalaman_materi'], 2),
                    'a3_metodologi'               => round((float) $validated['a3_metodologi'], 2),
                    'a4_teknik_penulisan'         => round((float) $validated['a4_teknik_penulisan'], 2),
                    'a5_bahasa'                   => round((float) $validated['a5_bahasa'], 2),
                    'a6_kualitas_referensi'       => round((float) $validated['a6_kualitas_referensi'], 2),
                    'rerata_a'                    => $computed['rerata_a'],
                    'b1_penguasaan_materi'        => round((float) $validated['b1_penguasaan_materi'], 2),
                    'b2_penyajian'                => round((float) $validated['b2_penyajian'], 2),
                    'b3_kemampuan_mempertahankan' => round((float) $validated['b3_kemampuan_mempertahankan'], 2),
                    'b4_sikap'                    => round((float) $validated['b4_sikap'], 2),
                    'rerata_b'                    => $computed['rerata_b'],
                    'c1_proses_pembimbingan'      => $computed['c1'],
                    'skor_akhir'                  => $computed['skor_akhir'],
                    'catatan_penilai'             => $this->normalizeOptionalText($validated['catatan_penilai'] ?? null),
                    'submitted_at'                => now(),
                ]
            );

            $afterSubmittedCount = SemproPenilaian::where('sempro_id', $lockedSempro->id_sempro)
                ->whereIn('dosen_id', $mandatory->pluck('dosen_id')->all())
                ->whereNotNull('submitted_at')
                ->count();

            $log = $this->recordLog(
                $lockedSempro,
                $user,
                'SIMPAN_PENILAIAN',
                $lockedSempro->status_pendaftaran,
                $lockedSempro->status_pendaftaran,
                "Penilaian {$myAssignment['peran_label']} disimpan.",
                [
                    'peran_penilai'   => $peranPenilai,
                    'submitted_count' => $afterSubmittedCount,
                    'total_required'  => $mandatory->count(),
                ]
            );

            if ($beforeSubmittedCount < $mandatory->count() && $afterSubmittedCount === $mandatory->count()) {
                $this->resolveNotificationDispatcher()->dispatchEvtSemproPenilaianLengkap($lockedSempro, $log);
            }

            $fresh = $this->loadSemproPelaksanaan($lockedSempro->id_sempro);
            return $this->buildPelaksanaanPayload($fresh, $mandatory, $myAssignment, false);
        });
    }

    /**
     * [DOSEN] Menyimpan atau memperbarui Hasil Notulen Ujian oleh Penguji 1 atau Pembimbing Proposal aktif.
     *
     * @param  array<string, mixed>  $validated
     * @return array<string, mixed>
     */
    public function simpanNotulenDosen(User $user, int|string $semproId, array $validated): array
    {
        $dosen = $this->resolveDosenOrFail($user);

        return DB::transaction(function () use ($user, $dosen, $semproId, $validated) {
            $lockedSempro = Sempro::where('id_sempro', $semproId)->lockForUpdate()->firstOrFail();

            if ($lockedSempro->status_pendaftaran !== Sempro::STATUS_TERJADWAL || $lockedSempro->selesai_at !== null) {
                throw new \DomainException(
                    "Notulen Ujian hanya dapat diisi saat Sempro berstatus TERJADWAL (status saat ini: {$lockedSempro->status_pendaftaran}).",
                    409
                );
            }

            $existingBa = SemproBeritaAcara::where('sempro_id', $lockedSempro->id_sempro)
                ->lockForUpdate()
                ->first();

            if ($existingBa && in_array($existingBa->status_berita_acara, [
                SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI,
                SemproBeritaAcara::STATUS_DISAHKAN_ADMIN,
            ], true)) {
                throw new \DomainException(
                    'Berita Acara Ujian sudah difinalisasi oleh Penguji 1 sehingga notulen telah dikunci.',
                    409
                );
            }

            $mandatory = $this->resolveMandatoryAssessors($lockedSempro);
            $myAssignment = $mandatory->firstWhere('dosen_id', (int) $dosen->id_dosen);
            if (!$myAssignment) {
                throw new \DomainException(
                    'Anda tidak memiliki akses pada Seminar Proposal ini.',
                    403
                );
            }

            $canFillNotulen = in_array($myAssignment['peran_penilai'], [
                SemproPenilaian::PERAN_PENGUJI_1,
                SemproPenilaian::PERAN_PEMBIMBING_1,
                SemproPenilaian::PERAN_PEMBIMBING_2,
            ], true);

            if (!$canFillNotulen) {
                throw new \DomainException(
                    'Hasil Notulen Ujian hanya dapat diisi oleh Penguji 1 (Ketua Sidang) atau Dosen Pembimbing Proposal aktif.',
                    403
                );
            }

            $existingNotulen = SemproNotulen::where('sempro_id', $lockedSempro->id_sempro)
                ->lockForUpdate()
                ->first();

            if ($existingNotulen) {
                $existingNotulen->update([
                    'notulen_penguji_1'  => trim((string) $validated['notulen_penguji_1']),
                    'notulen_penguji_2'  => trim((string) $validated['notulen_penguji_2']),
                    'catatan_pembimbing' => $this->normalizeOptionalText($validated['catatan_pembimbing'] ?? null),
                    'tenggat_revisi'     => $validated['tenggat_revisi'] ?? null,
                    'updated_by_user_id' => $user->id,
                ]);
            } else {
                SemproNotulen::create([
                    'sempro_id'          => $lockedSempro->id_sempro,
                    'notulen_penguji_1'  => trim((string) $validated['notulen_penguji_1']),
                    'notulen_penguji_2'  => trim((string) $validated['notulen_penguji_2']),
                    'catatan_pembimbing' => $this->normalizeOptionalText($validated['catatan_pembimbing'] ?? null),
                    'tenggat_revisi'     => $validated['tenggat_revisi'] ?? null,
                    'diisi_oleh_user_id' => $user->id,
                    'peran_pengisi'      => $myAssignment['peran_penilai'],
                    'updated_by_user_id' => $user->id,
                ]);
            }

            $this->recordLog(
                $lockedSempro,
                $user,
                'SIMPAN_NOTULEN',
                $lockedSempro->status_pendaftaran,
                $lockedSempro->status_pendaftaran,
                "Hasil Notulen Ujian disimpan oleh {$myAssignment['peran_label']}.",
                ['peran_pengisi' => $myAssignment['peran_penilai']]
            );

            $fresh = $this->loadSemproPelaksanaan($lockedSempro->id_sempro);
            return $this->buildPelaksanaanPayload($fresh, $mandatory, $myAssignment, false);
        });
    }

    /**
     * [DOSEN PENGUJI 1] Menyusun dan memfinalisasi Berita Acara Ujian Proposal.
     * Prasyarat: seluruh penilai wajib sudah submit nilai AND Notulen Penguji 1 & 2 sudah terisi.
     *
     * @param  array<string, mixed>  $validated
     * @return array<string, mixed>
     */
    public function finalisasiBeritaAcaraPenguji1(User $user, int|string $semproId, array $validated): array
    {
        $dosen = $this->resolveDosenOrFail($user);

        return DB::transaction(function () use ($user, $dosen, $semproId, $validated) {
            $lockedSempro = Sempro::with(['skripsi.mahasiswa', 'pengujiSempro.dosen'])
                ->where('id_sempro', $semproId)
                ->lockForUpdate()
                ->firstOrFail();

            if ($lockedSempro->status_pendaftaran !== Sempro::STATUS_TERJADWAL || $lockedSempro->selesai_at !== null) {
                throw new \DomainException(
                    "Berita Acara hanya dapat difinalisasi saat Sempro berstatus TERJADWAL (status saat ini: {$lockedSempro->status_pendaftaran}).",
                    409
                );
            }

            $mandatory = $this->resolveMandatoryAssessors($lockedSempro);
            $myAssignment = $mandatory->firstWhere('dosen_id', (int) $dosen->id_dosen);
            if (!$myAssignment || $myAssignment['peran_penilai'] !== SemproPenilaian::PERAN_PENGUJI_1) {
                throw new \DomainException(
                    'Hanya Penguji 1 (Ketua Tim Penguji) yang berwenang memfinalisasi Berita Acara Ujian.',
                    403
                );
            }

            $existingBa = SemproBeritaAcara::where('sempro_id', $lockedSempro->id_sempro)
                ->lockForUpdate()
                ->first();

            if ($existingBa && in_array($existingBa->status_berita_acara, [
                SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI,
                SemproBeritaAcara::STATUS_DISAHKAN_ADMIN,
            ], true)) {
                throw new \DomainException(
                    'Berita Acara Ujian Seminar Proposal ini sudah difinalisasi sebelumnya.',
                    409
                );
            }

            $penilaianRows = SemproPenilaian::where('sempro_id', $lockedSempro->id_sempro)
                ->whereNotNull('submitted_at')
                ->lockForUpdate()
                ->get()
                ->keyBy('dosen_id');

            $missingAssessors = $mandatory
                ->filter(fn (array $a) => !$penilaianRows->has($a['dosen_id']))
                ->pluck('peran_label')
                ->values()
                ->all();

            if (!empty($missingAssessors)) {
                throw new \DomainException(
                    'Berita Acara belum dapat difinalisasi karena masih ada penilai yang belum mengirim Lembar Penilaian: ' . implode(', ', $missingAssessors) . '.',
                    422
                );
            }

            $notulen = SemproNotulen::where('sempro_id', $lockedSempro->id_sempro)
                ->lockForUpdate()
                ->first();

            if (
                !$notulen
                || trim((string) $notulen->notulen_penguji_1) === ''
                || trim((string) $notulen->notulen_penguji_2) === ''
            ) {
                throw new \DomainException(
                    'Hasil Notulen Penguji 1 dan Penguji 2 wajib diisi lengkap sebelum memfinalisasi Berita Acara Ujian.',
                    422
                );
            }

            $aggregate = $this->computeAggregateValues($mandatory, $penilaianRows);
            if ($aggregate === null) {
                throw new \DomainException(
                    'Komposisi penilai Penguji (SAPj) dan Pembimbing (SAPb) belum lengkap untuk menghitung Nilai Akhir.',
                    422
                );
            }

            $prodi = $lockedSempro->skripsi?->mahasiswa?->prodi;
            $kaprodi = $this->resolveActiveKaprodi($prodi);
            $penguji2Assignment = $mandatory->firstWhere('peran_penilai', SemproPenilaian::PERAN_PENGUJI_2);

            $tanggalPelaksanaan = !empty($validated['tanggal_pelaksanaan'])
                ? (string) $validated['tanggal_pelaksanaan']
                : ($lockedSempro->tanggal_sempro ?: now()->toDateString());
            $lokasiSidang = trim((string) ($validated['lokasi_sidang'] ?? ''))
                ?: ($lockedSempro->ruangan ?: 'Kampus Universitas Nurul Huda');
            $waktuMulai = $this->normalizeOptionalText($validated['waktu_mulai'] ?? null) ?? $lockedSempro->waktu_sempro;
            $waktuSelesai = $this->normalizeOptionalText($validated['waktu_selesai'] ?? null);
            $catatanBa = $this->normalizeOptionalText($validated['catatan_berita_acara'] ?? null);
            $nomorBa = $this->normalizeOptionalText($validated['nomor_berita_acara'] ?? null)
                ?? sprintf('BA-SEMPRO/%s/%04d', date('Y', strtotime($tanggalPelaksanaan)), (int) $lockedSempro->id_sempro);

            $now = now();

            SemproBeritaAcara::updateOrCreate(
                ['sempro_id' => $lockedSempro->id_sempro],
                [
                    'nomor_berita_acara'               => $nomorBa,
                    'tanggal_pelaksanaan'              => $tanggalPelaksanaan,
                    'waktu_mulai'                      => $waktuMulai,
                    'waktu_selesai'                    => $waktuSelesai,
                    'lokasi_sidang'                    => $lokasiSidang,
                    'nilai_akhir'                      => $aggregate['nilai_akhir'],
                    'nilai_huruf'                      => $aggregate['nilai_huruf'],
                    'angka_mutu'                       => $aggregate['angka_mutu'],
                    'rekomendasi_hasil'                => $aggregate['rekomendasi_hasil'],
                    'status_berita_acara'              => SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI,
                    'ketua_penguji_dosen_id'           => (int) $dosen->id_dosen,
                    'penguji_2_dosen_id'               => $penguji2Assignment['dosen_id'] ?? null,
                    'kaprodi_nama'                     => $kaprodi?->dosen?->nama_dosen,
                    'kaprodi_nidn'                     => $kaprodi?->dosen?->NIDN,
                    'catatan_berita_acara'             => $catatanBa,
                    'difinalisasi_penguji_by_user_id'  => $user->id,
                    'difinalisasi_penguji_at'          => $now,
                ]
            );

            SemproPenilaian::where('sempro_id', $lockedSempro->id_sempro)
                ->update(['locked_at' => $now]);

            $notulen->update(['locked_at' => $now]);

            $log = $this->recordLog(
                $lockedSempro,
                $user,
                'FINALISASI_BERITA_ACARA',
                $lockedSempro->status_pendaftaran,
                $lockedSempro->status_pendaftaran,
                $catatanBa ?? 'Berita Acara Ujian difinalisasi oleh Ketua Tim Penguji dan siap disahkan Administrator.',
                [
                    'nomor_berita_acara' => $nomorBa,
                    'nilai_akhir'        => $aggregate['nilai_akhir'],
                    'nilai_huruf'        => $aggregate['nilai_huruf'],
                    'angka_mutu'         => $aggregate['angka_mutu'],
                    'rekomendasi_hasil'  => $aggregate['rekomendasi_hasil'],
                ]
            );

            $this->resolveNotificationDispatcher()->dispatchEvtSemproBeritaAcaraFinal($lockedSempro, $log);

            $fresh = $this->loadSemproPelaksanaan($lockedSempro->id_sempro);
            return $this->buildPelaksanaanPayload($fresh, $mandatory, $myAssignment, false);
        });
    }

    /**
     * Memvalidasi bahwa pengesahan hasil akhir oleh Admin memenuhi seluruh prasyarat pelaksanaan,
     * lalu menyinkronkan record SemproBeritaAcara menjadi DISAHKAN_ADMIN di dalam transaksi yang sama.
     */
    public function assertSiapDisahkanAdminAndSync(Sempro $lockedSempro, User $admin, string $keputusanAkhir): void
    {
        $mandatory = $this->resolveMandatoryAssessors($lockedSempro);
        $penilaianRows = SemproPenilaian::where('sempro_id', $lockedSempro->id_sempro)
            ->whereNotNull('submitted_at')
            ->lockForUpdate()
            ->get()
            ->keyBy('dosen_id');

        $missingAssessors = $mandatory
            ->filter(fn (array $a) => !$penilaianRows->has($a['dosen_id']))
            ->pluck('peran_label')
            ->values()
            ->all();

        if (!empty($missingAssessors)) {
            throw new \DomainException(
                'Hasil akhir Sempro belum dapat disahkan karena seluruh penilai wajib belum mengisi Lembar Penilaian: ' . implode(', ', $missingAssessors) . '.',
                409
            );
        }

        $notulen = SemproNotulen::where('sempro_id', $lockedSempro->id_sempro)
            ->lockForUpdate()
            ->first();

        if (
            !$notulen
            || trim((string) $notulen->notulen_penguji_1) === ''
            || trim((string) $notulen->notulen_penguji_2) === ''
        ) {
            throw new \DomainException(
                'Hasil akhir Sempro belum dapat disahkan karena Hasil Notulen Ujian belum dilengkapi.',
                409
            );
        }

        $ba = SemproBeritaAcara::where('sempro_id', $lockedSempro->id_sempro)
            ->lockForUpdate()
            ->first();

        if (
            !$ba
            || !in_array($ba->status_berita_acara, [
                SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI,
                SemproBeritaAcara::STATUS_DISAHKAN_ADMIN,
            ], true)
        ) {
            throw new \DomainException(
                'Hasil akhir Sempro belum dapat disahkan karena Berita Acara Ujian belum difinalisasi oleh Penguji 1 (Ketua Tim Penguji).',
                409
            );
        }

        $ba->update([
            'keputusan_akhir'            => $keputusanAkhir,
            'status_berita_acara'        => SemproBeritaAcara::STATUS_DISAHKAN_ADMIN,
            'disahkan_admin_by_user_id'  => $admin->id,
            'disahkan_admin_at'          => $ba->disahkan_admin_at ?? now(),
        ]);
    }

    /**
     * [ADMIN] Daftar monitoring pelaksanaan & arsip Berita Acara Ujian Sempro.
     *
     * @param  array<string, mixed>  $filters
     * @return array<string, mixed>
     */
    public function listBeritaAcaraAdmin(array $filters): array
    {
        $baseQuery = Sempro::with([
            'skripsi.mahasiswa',
            'pengujiSempro.dosen',
            'penilaian.dosen',
            'notulen',
            'beritaAcara.ketuaPenguji',
            'beritaAcara.penguji2',
        ])->whereIn('status_pendaftaran', [Sempro::STATUS_TERJADWAL, Sempro::STATUS_SELESAI]);

        if (!empty($filters['fakultas'])) {
            $fakultas = AcademicConstant::normalizeFakultas((string) $filters['fakultas']);
            if ($fakultas !== null) {
                $baseQuery->whereHas('skripsi.mahasiswa', fn ($m) => $m->where('fakultas', $fakultas));
            }
        }

        if (!empty($filters['prodi'])) {
            $prodi = trim((string) $filters['prodi']);
            if ($prodi !== '') {
                $baseQuery->whereHas('skripsi.mahasiswa', fn ($m) => $m->where('prodi', $prodi));
            }
        }

        if (!empty($filters['search'])) {
            $search = '%' . trim((string) $filters['search']) . '%';
            $baseQuery->whereHas('skripsi', function ($s) use ($search) {
                $s->where('judul', 'like', $search)
                    ->orWhereHas('mahasiswa', function ($m) use ($search) {
                        $m->where('nama_mahasiswa', 'like', $search)
                            ->orWhere('NIM', 'like', $search)
                            ->orWhere('prodi', 'like', $search);
                    });
            });
        }

        $allItems = $baseQuery->orderByDesc('id_sempro')->get();

        $formatted = $allItems->map(function (Sempro $sempro) {
            $mandatory = $this->resolveMandatoryAssessors($sempro);
            $submittedIds = $sempro->penilaian->whereNotNull('submitted_at')->pluck('dosen_id')->all();
            $submittedCount = $mandatory->whereIn('dosen_id', $submittedIds)->count();
            $notulenFilled = $sempro->notulen !== null
                && trim((string) $sempro->notulen->notulen_penguji_1) !== ''
                && trim((string) $sempro->notulen->notulen_penguji_2) !== '';

            $statusBa = $sempro->beritaAcara?->status_berita_acara ?? 'BELUM_DISUSUN';

            return [
                'id_sempro'             => $sempro->id_sempro,
                'id_skripsi'            => $sempro->id_skripsi,
                'status_pendaftaran'    => $sempro->status_pendaftaran,
                'status_sempro'         => $sempro->status_sempro,
                'tanggal_sempro'        => $sempro->tanggal_sempro,
                'waktu_sempro'          => $sempro->waktu_sempro,
                'ruangan'               => $sempro->ruangan,
                'mahasiswa'             => $sempro->skripsi?->mahasiswa ? [
                    'id_mahasiswa'   => $sempro->skripsi->mahasiswa->id_mahasiswa,
                    'NIM'            => $sempro->skripsi->mahasiswa->NIM,
                    'nama_mahasiswa' => $sempro->skripsi->mahasiswa->nama_mahasiswa,
                    'prodi'          => $sempro->skripsi->mahasiswa->prodi,
                    'fakultas'       => $sempro->skripsi->mahasiswa->fakultas,
                ] : null,
                'judul_skripsi'         => $sempro->skripsi?->judul,
                'penguji'               => $sempro->pengujiSempro->sortBy('peran')->values()->map(fn ($p) => [
                    'id_dosen'   => $p->id_dosen,
                    'peran'      => $p->peran,
                    'nama_dosen' => $p->dosen?->nama_dosen,
                    'NIDN'       => $p->dosen?->NIDN,
                ])->all(),
                'penilai_submitted'     => $submittedCount,
                'penilai_total'         => $mandatory->count(),
                'notulen_terisi'        => $notulenFilled,
                'status_berita_acara'   => $statusBa,
                'berita_acara'          => $sempro->beritaAcara,
            ];
        });

        $ringkasan = [
            'total'                  => $formatted->count(),
            'menunggu_pelaksanaan'   => $formatted->where('status_berita_acara', 'BELUM_DISUSUN')->count(),
            'siap_disahkan'          => $formatted->where('status_berita_acara', SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI)->count(),
            'sudah_disahkan'         => $formatted->where('status_berita_acara', SemproBeritaAcara::STATUS_DISAHKAN_ADMIN)->count(),
        ];

        $statusFilter = !empty($filters['status_berita_acara']) ? (string) $filters['status_berita_acara'] : null;
        if ($statusFilter !== null && $statusFilter !== 'ALL') {
            $formatted = $formatted->where('status_berita_acara', $statusFilter)->values();
        }

        return [
            'items'                  => $formatted->values()->all(),
            'ringkasan'              => $ringkasan,
            'fakultas_prodi_options' => AcademicConstant::FAKULTAS_PRODI,
        ];
    }

    /**
     * [ADMIN] Detail lengkap pelaksanaan Sempro (tanpa blind masking) untuk pengesahan, pratinjau cetak, dan DOCX.
     *
     * @return array<string, mixed>
     */
    public function getPelaksanaanForAdmin(int|string $semproId): array
    {
        $sempro = $this->loadSemproPelaksanaan($semproId);
        if (!in_array($sempro->status_pendaftaran, [Sempro::STATUS_TERJADWAL, Sempro::STATUS_SELESAI], true)) {
            throw new \DomainException(
                "Data pelaksanaan hanya tersedia pada Sempro berstatus TERJADWAL atau SELESAI (status saat ini: {$sempro->status_pendaftaran}).",
                409
            );
        }

        $mandatory = $this->resolveMandatoryAssessors($sempro);

        return $this->buildPelaksanaanPayload($sempro, $mandatory, null, true);
    }

    /**
     * Ringkasan status pelaksanaan ringan untuk kartu jadwal Dosen.
     *
     * @return array<string, mixed>
     */
    public function summarizeForScheduleCard(Sempro $sempro, int $dosenId): array
    {
        $mandatory = $this->resolveMandatoryAssessors($sempro);
        $penilaian = $sempro->relationLoaded('penilaian') ? $sempro->penilaian : $sempro->penilaian()->get();
        $submittedIds = $penilaian->whereNotNull('submitted_at')->pluck('dosen_id')->all();
        $submittedCount = $mandatory->whereIn('dosen_id', $submittedIds)->count();

        $notulen = $sempro->relationLoaded('notulen') ? $sempro->notulen : $sempro->notulen()->first();
        $notulenFilled = $notulen !== null
            && trim((string) $notulen->notulen_penguji_1) !== ''
            && trim((string) $notulen->notulen_penguji_2) !== '';

        $ba = $sempro->relationLoaded('beritaAcara') ? $sempro->beritaAcara : $sempro->beritaAcara()->first();

        return [
            'penilai_submitted'   => $submittedCount,
            'penilai_total'       => $mandatory->count(),
            'saya_sudah_menilai'  => in_array($dosenId, $submittedIds, true),
            'notulen_terisi'      => $notulenFilled,
            'status_berita_acara' => $ba?->status_berita_acara ?? 'BELUM_DISUSUN',
        ];
    }

    /**
     * Ringkasan hasil & notulen untuk tampilan read-only Mahasiswa setelah status SELESAI.
     *
     * @return array<string, mixed>|null
     */
    public function buildMahasiswaHasilPelaksanaan(Sempro $sempro): ?array
    {
        if ($sempro->status_pendaftaran !== Sempro::STATUS_SELESAI) {
            return null;
        }

        $ba = $sempro->beritaAcara;
        $notulen = $sempro->notulen;
        if (!$ba && !$notulen) {
            return null;
        }

        return [
            'nilai_akhir'         => $ba?->nilai_akhir,
            'nilai_huruf'         => $ba?->nilai_huruf,
            'angka_mutu'          => $ba?->angka_mutu,
            'keputusan_akhir'     => $ba?->keputusan_akhir ?? $sempro->status_sempro,
            'tanggal_pelaksanaan' => $ba?->tanggal_pelaksanaan?->format('Y-m-d') ?? $sempro->tanggal_sempro,
            'lokasi_sidang'       => $ba?->lokasi_sidang ?? $sempro->ruangan,
            'nomor_berita_acara'  => $ba?->nomor_berita_acara,
            'notulen_penguji_1'   => $notulen?->notulen_penguji_1,
            'notulen_penguji_2'   => $notulen?->notulen_penguji_2,
            'catatan_pembimbing'  => $notulen?->catatan_pembimbing,
            'tenggat_revisi'      => $notulen?->tenggat_revisi?->format('Y-m-d'),
        ];
    }

    public function loadSemproPelaksanaan(int|string $semproId): Sempro
    {
        return Sempro::with([
            'skripsi.mahasiswa',
            'skripsi.penugasanPembimbingAktif.dosen',
            'pengujiSempro.dosen',
            'penilaian.dosen',
            'notulen',
            'beritaAcara.ketuaPenguji',
            'beritaAcara.penguji2',
        ])->findOrFail($semproId);
    }

    /**
     * @param  Collection<int, array{dosen_id: int, peran_penilai: string, peran_label: string, nama_dosen: string, NIDN: string}>  $mandatory
     * @param  array{dosen_id: int, peran_penilai: string, peran_label: string, nama_dosen: string, NIDN: string}|null  $myAssignment
     * @return array<string, mixed>
     */
    private function buildPelaksanaanPayload(
        Sempro $sempro,
        Collection $mandatory,
        ?array $myAssignment,
        bool $isAdmin
    ): array {
        $penilaianByDosen = $sempro->penilaian->keyBy('dosen_id');
        $submittedCount = $mandatory->filter(function (array $item) use ($penilaianByDosen): bool {
            /** @var SemproPenilaian|null $row */
            $row = $penilaianByDosen->get($item['dosen_id']);
            return $row !== null && $row->submitted_at !== null;
        })->count();

        $totalRequired = $mandatory->count();
        $allSubmitted = $totalRequired > 0 && $submittedCount === $totalRequired;
        $blindTerbuka = $isAdmin || $allSubmitted;

        $daftarPenilai = $mandatory->map(function (array $item) use ($penilaianByDosen, $myAssignment, $blindTerbuka): array {
            /** @var SemproPenilaian|null $row */
            $row = $penilaianByDosen->get($item['dosen_id']);
            $sudahSubmit = $row !== null && $row->submitted_at !== null;
            $isMine = $myAssignment !== null && (int) $item['dosen_id'] === (int) $myAssignment['dosen_id'];
            $revealScores = $blindTerbuka || $isMine;

            return [
                'dosen_id'      => $item['dosen_id'],
                'peran_penilai' => $item['peran_penilai'],
                'peran_label'   => $item['peran_label'],
                'nama_dosen'    => $item['nama_dosen'],
                'NIDN'          => $item['NIDN'],
                'is_saya'       => $isMine,
                'sudah_submit'  => $sudahSubmit,
                'submitted_at'  => $row?->submitted_at?->toIso8601String(),
                'penilaian'     => ($row && $revealScores) ? $this->serializePenilaian($row) : null,
            ];
        })->values()->all();

        $rekapNilai = $blindTerbuka && $allSubmitted
            ? $this->computeAggregateValues($mandatory, $penilaianByDosen)
            : null;

        $myRow = $myAssignment ? $penilaianByDosen->get($myAssignment['dosen_id']) : null;
        $ba = $sempro->beritaAcara;
        $isBaLocked = $ba !== null && in_array($ba->status_berita_acara, [
            SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI,
            SemproBeritaAcara::STATUS_DISAHKAN_ADMIN,
        ], true);

        $mhs = $sempro->skripsi?->mahasiswa;
        $kaprodi = $this->resolveActiveKaprodi($mhs?->prodi);
        $notulen = $sempro->notulen;
        $notulenComplete = $notulen !== null
            && trim((string) $notulen->notulen_penguji_1) !== ''
            && trim((string) $notulen->notulen_penguji_2) !== '';

        $peranSaya = $myAssignment['peran_penilai'] ?? null;

        return [
            'sempro' => [
                'id_sempro'          => $sempro->id_sempro,
                'id_skripsi'         => $sempro->id_skripsi,
                'status_pendaftaran' => $sempro->status_pendaftaran,
                'status_sempro'      => $sempro->status_sempro,
                'tanggal_sempro'     => $sempro->tanggal_sempro,
                'waktu_sempro'       => $sempro->waktu_sempro,
                'ruangan'            => $sempro->ruangan,
                'judul_skripsi'      => $sempro->skripsi?->judul,
                'mahasiswa'          => $mhs ? [
                    'id_mahasiswa'   => $mhs->id_mahasiswa,
                    'NIM'            => $mhs->NIM,
                    'nama_mahasiswa' => $mhs->nama_mahasiswa,
                    'prodi'          => $mhs->prodi,
                    'fakultas'       => $mhs->fakultas,
                ] : null,
                'kaprodi'            => $kaprodi?->dosen ? [
                    'nama_dosen' => $kaprodi->dosen->nama_dosen,
                    'NIDN'       => $kaprodi->dosen->NIDN,
                ] : null,
            ],
            'peran_saya'      => $myAssignment,
            'progress'        => [
                'submitted_count' => $submittedCount,
                'total_required'  => $totalRequired,
                'semua_submit'    => $allSubmitted,
                'blind_terbuka'   => $blindTerbuka,
                'notulen_terisi'  => $notulenComplete,
                'siap_finalisasi' => $allSubmitted && $notulenComplete && !$isBaLocked,
            ],
            'penilaian_saya'  => $myRow ? $this->serializePenilaian($myRow) : null,
            'daftar_penilai'  => $daftarPenilai,
            'rekap_nilai'     => $rekapNilai,
            'notulen'         => $notulen ? [
                'id'                 => $notulen->id,
                'notulen_penguji_1'  => $notulen->notulen_penguji_1,
                'notulen_penguji_2'  => $notulen->notulen_penguji_2,
                'catatan_pembimbing' => $notulen->catatan_pembimbing,
                'tenggat_revisi'     => $notulen->tenggat_revisi?->format('Y-m-d'),
                'peran_pengisi'      => $notulen->peran_pengisi,
                'locked_at'          => $notulen->locked_at?->toIso8601String(),
                'updated_at'         => $notulen->updated_at?->toIso8601String(),
            ] : null,
            'berita_acara'    => $ba ? [
                'id'                       => $ba->id,
                'nomor_berita_acara'       => $ba->nomor_berita_acara,
                'tanggal_pelaksanaan'      => $ba->tanggal_pelaksanaan?->format('Y-m-d'),
                'waktu_mulai'              => $ba->waktu_mulai,
                'waktu_selesai'            => $ba->waktu_selesai,
                'lokasi_sidang'            => $ba->lokasi_sidang,
                'nilai_akhir'              => $ba->nilai_akhir,
                'nilai_huruf'              => $ba->nilai_huruf,
                'angka_mutu'               => $ba->angka_mutu,
                'rekomendasi_hasil'        => $ba->rekomendasi_hasil,
                'keputusan_akhir'          => $ba->keputusan_akhir,
                'status_berita_acara'      => $ba->status_berita_acara,
                'ketua_penguji'            => $ba->ketuaPenguji?->nama_dosen,
                'penguji_2'                => $ba->penguji2?->nama_dosen,
                'kaprodi_nama'             => $ba->kaprodi_nama ?? $kaprodi?->dosen?->nama_dosen,
                'kaprodi_nidn'             => $ba->kaprodi_nidn ?? $kaprodi?->dosen?->NIDN,
                'catatan_berita_acara'     => $ba->catatan_berita_acara,
                'difinalisasi_penguji_at'  => $ba->difinalisasi_penguji_at?->toIso8601String(),
                'disahkan_admin_at'        => $ba->disahkan_admin_at?->toIso8601String(),
            ] : null,
            'hak_akses'       => [
                'boleh_menilai'                 => !$isAdmin && $myAssignment !== null && $sempro->status_pendaftaran === Sempro::STATUS_TERJADWAL && !$isBaLocked,
                'boleh_notulen'                 => !$isAdmin && $peranSaya !== null && in_array($peranSaya, [
                    SemproPenilaian::PERAN_PENGUJI_1,
                    SemproPenilaian::PERAN_PEMBIMBING_1,
                    SemproPenilaian::PERAN_PEMBIMBING_2,
                ], true) && $sempro->status_pendaftaran === Sempro::STATUS_TERJADWAL && !$isBaLocked,
                'boleh_finalisasi_berita_acara' => !$isAdmin && $peranSaya === SemproPenilaian::PERAN_PENGUJI_1 && $sempro->status_pendaftaran === Sempro::STATUS_TERJADWAL && !$isBaLocked,
                'boleh_sahkan_admin'            => $isAdmin && $sempro->status_pendaftaran === Sempro::STATUS_TERJADWAL && $allSubmitted && $notulenComplete && $isBaLocked,
                'boleh_cetak_dan_docx'          => $isAdmin,
            ],
        ];
    }

    /**
     * @param  Collection<int, array{dosen_id: int, peran_penilai: string, peran_label: string, nama_dosen: string, NIDN: string}>  $mandatory
     * @param  Collection<int, SemproPenilaian>  $penilaianByDosen
     * @return array{rerata_sapj: float, rerata_sapb: float, nilai_akhir: float, nilai_huruf: string, angka_mutu: float, rekomendasi_hasil: string}|null
     */
    private function computeAggregateValues(Collection $mandatory, Collection $penilaianByDosen): ?array
    {
        $sapjList = [];
        $sapbList = [];

        foreach ($mandatory as $item) {
            /** @var SemproPenilaian|null $row */
            $row = $penilaianByDosen->get($item['dosen_id']);
            if (!$row || $row->submitted_at === null) {
                return null;
            }
            if (SemproPenilaian::isPeranPenguji($item['peran_penilai'])) {
                $sapjList[] = (float) $row->skor_akhir;
            } else {
                $sapbList[] = (float) $row->skor_akhir;
            }
        }

        if (empty($sapjList) || empty($sapbList)) {
            return null;
        }

        $rerataSapj = round(array_sum($sapjList) / count($sapjList), 2);
        $rerataSapb = round(array_sum($sapbList) / count($sapbList), 2);
        $nilaiAkhir = round(((4 * $rerataSapj) + (6 * $rerataSapb)) / 10, 2);
        $konversi = SemproPenilaian::convertNilaiAkhir($nilaiAkhir);

        return [
            'rerata_sapj'       => $rerataSapj,
            'rerata_sapb'       => $rerataSapb,
            'nilai_akhir'       => $nilaiAkhir,
            'nilai_huruf'       => $konversi['nilai_huruf'],
            'angka_mutu'        => $konversi['angka_mutu'],
            'rekomendasi_hasil' => $konversi['rekomendasi_hasil'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serializePenilaian(SemproPenilaian $row): array
    {
        return [
            'id'                          => $row->id,
            'dosen_id'                    => $row->dosen_id,
            'peran_penilai'               => $row->peran_penilai,
            'a1_kualitas_topik'           => $row->a1_kualitas_topik,
            'a2_kedalaman_materi'         => $row->a2_kedalaman_materi,
            'a3_metodologi'               => $row->a3_metodologi,
            'a4_teknik_penulisan'         => $row->a4_teknik_penulisan,
            'a5_bahasa'                   => $row->a5_bahasa,
            'a6_kualitas_referensi'       => $row->a6_kualitas_referensi,
            'rerata_a'                    => $row->rerata_a,
            'b1_penguasaan_materi'        => $row->b1_penguasaan_materi,
            'b2_penyajian'                => $row->b2_penyajian,
            'b3_kemampuan_mempertahankan' => $row->b3_kemampuan_mempertahankan,
            'b4_sikap'                    => $row->b4_sikap,
            'rerata_b'                    => $row->rerata_b,
            'c1_proses_pembimbingan'      => $row->c1_proses_pembimbingan,
            'skor_akhir'                  => $row->skor_akhir,
            'catatan_penilai'             => $row->catatan_penilai,
            'submitted_at'                => $row->submitted_at?->toIso8601String(),
            'locked_at'                   => $row->locked_at?->toIso8601String(),
        ];
    }

    private function resolveDosenOrFail(User $user): Dosen
    {
        $dosen = $user->dosen ?? Dosen::where('user_id', $user->id)->first();
        if (!$dosen) {
            throw new \DomainException('Profil dosen tidak ditemukan untuk akun ini.', 404);
        }

        return $dosen;
    }

    private function normalizeOptionalText(mixed $value): ?string
    {
        if (!is_string($value)) {
            return null;
        }
        $trimmed = trim($value);

        return $trimmed === '' ? null : $trimmed;
    }

    /**
     * @param  array<string, mixed>|null  $metadata
     */
    private function recordLog(
        Sempro $sempro,
        User $actor,
        string $tindakan,
        ?string $statusSebelum,
        string $statusSesudah,
        ?string $catatan = null,
        ?array $metadata = null
    ): SemproLog {
        return SemproLog::create([
            'sempro_id'      => $sempro->id_sempro,
            'user_id'        => $actor->id,
            'aktor_nama'     => $actor->name,
            'aktor_role'     => $actor->role,
            'tindakan'       => $tindakan,
            'status_sebelum' => $statusSebelum,
            'status_sesudah' => $statusSesudah,
            'catatan'        => $catatan,
            'metadata'       => $metadata,
        ]);
    }
}

