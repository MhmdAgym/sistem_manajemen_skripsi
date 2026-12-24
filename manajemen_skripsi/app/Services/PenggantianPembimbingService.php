<?php

namespace App\Services;

use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\PenugasanPembimbingLog;
use App\Models\PermohonanPenggantianPembimbing;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Models\User;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * Service domain untuk alur resmi OPEN-17 Penggantian Pembimbing Skripsi.
 *
 * Menjamin seluruh perubahan status permohonan, verifikasi SK pengganti,
 * penonaktifan kedua penugasan lama (DIGANTI), penerbitan dua penugasan baru (AKTIF)
 * yang merujuk SK pengganti yang sama, dan pencatatan log audit append-only
 * berjalan secara atomik tanpa mengubah riwayat lama maupun perilaku B-CHAT.
 */
class PenggantianPembimbingService
{
    public const RELATIONS_DETAIL = [
        'mahasiswa.user',
        'skripsi',
        'adminPeninjau',
        'diprosesByAdmin',
        'skDokumenLama.dosen1Usulan',
        'skDokumenLama.dosen2Usulan',
        'skDokumenPengganti.dosen1Usulan',
        'skDokumenPengganti.dosen2Usulan',
        'penugasanLama1.dosen',
        'penugasanLama1.skDokumen',
        'penugasanLama2.dosen',
        'penugasanLama2.skDokumen',
        'penugasanBaru1.dosen',
        'penugasanBaru1.skDokumen',
        'penugasanBaru2.dosen',
        'penugasanBaru2.skDokumen',
    ];

    /**
     * Langkah 1: Mahasiswa mengajukan permohonan penggantian pembimbing skripsi.
     */
    public function ajukanPermohonan(User $user, array $validated): PermohonanPenggantianPembimbing
    {
        $mahasiswa = Mahasiswa::where('user_id', $user->id)->first();
        if (!$mahasiswa) {
            throw new \DomainException('Profil mahasiswa tidak ditemukan untuk akun ini.', 404);
        }

        $skripsi = Skripsi::where('id_mahasiswa', $mahasiswa->id_mahasiswa)->first();
        if (!$skripsi) {
            throw new \DomainException('Data skripsi Anda belum tersedia di sistem.', 422);
        }

        if ($skripsi->status_judul !== 'disetujui') {
            throw new \DomainException('Judul skripsi Anda belum disetujui sehingga permohonan penggantian belum dapat diajukan.', 422);
        }

        return DB::transaction(function () use ($skripsi, $mahasiswa, $validated) {
            $lockedSkripsi = Skripsi::where('id_skripsi', $skripsi->id_skripsi)
                ->lockForUpdate()
                ->firstOrFail();

            $activePair = $this->lockActiveSkripsiAssignments((int) $lockedSkripsi->id_skripsi);

            $hasActiveRequest = PermohonanPenggantianPembimbing::where('skripsi_id', $lockedSkripsi->id_skripsi)
                ->whereIn('status', PermohonanPenggantianPembimbing::ACTIVE_STATUSES)
                ->lockForUpdate()
                ->exists();

            if ($hasActiveRequest) {
                throw new \DomainException(
                    'Masih terdapat permohonan penggantian pembimbing yang sedang berjalan untuk skripsi ini.',
                    409
                );
            }

            $activeSkId = $activePair[1]->sk_dokumen_id ?? $activePair[2]->sk_dokumen_id;

            return PermohonanPenggantianPembimbing::create([
                'skripsi_id'          => $lockedSkripsi->id_skripsi,
                'mahasiswa_id'        => $mahasiswa->id_mahasiswa,
                'status'              => PermohonanPenggantianPembimbing::STATUS_MENUNGGU_PERSETUJUAN,
                'alasan_mahasiswa'    => trim((string) $validated['alasan_mahasiswa']),
                'sk_dokumen_lama_id'  => $activeSkId,
                'penugasan_lama_1_id' => $activePair[1]->id,
                'penugasan_lama_2_id' => $activePair[2]->id,
            ]);
        });
    }

    /**
     * Langkah 2 & 3: Admin meninjau dan menyetujui (membuka akses unggah SK) atau menolak permohonan.
     */
    public function tinjauPermohonan(
        User $admin,
        int|string $permohonanId,
        string $keputusan,
        ?string $catatanAdmin
    ): PermohonanPenggantianPembimbing {
        return DB::transaction(function () use ($admin, $permohonanId, $keputusan, $catatanAdmin) {
            $locked = PermohonanPenggantianPembimbing::where('id', $permohonanId)
                ->lockForUpdate()
                ->firstOrFail();

            if ($locked->status !== PermohonanPenggantianPembimbing::STATUS_MENUNGGU_PERSETUJUAN) {
                throw new \DomainException(
                    "Permohonan sudah ditinjau sebelumnya (status saat ini: {$locked->status}).",
                    409
                );
            }

            $now = now();
            $cleanCatatan = $catatanAdmin !== null && trim($catatanAdmin) !== ''
                ? trim($catatanAdmin)
                : null;

            if ($keputusan === 'SETUJUI') {
                $locked->update([
                    'status'              => PermohonanPenggantianPembimbing::STATUS_DISETUJUI_UNGGAH_SK,
                    'admin_peninjau_id'   => $admin->id,
                    'ditinjau_at'         => $now,
                    'disetujui_unggah_at' => $now,
                    'catatan_admin'       => $cleanCatatan,
                ]);
            } elseif ($keputusan === 'TOLAK') {
                $locked->update([
                    'status'            => PermohonanPenggantianPembimbing::STATUS_DITOLAK,
                    'admin_peninjau_id' => $admin->id,
                    'ditinjau_at'       => $now,
                    'catatan_admin'     => $cleanCatatan,
                ]);
            } else {
                throw new \DomainException('Keputusan peninjauan tidak dikenali.', 422);
            }

            return $locked;
        });
    }

    /**
     * Langkah 4: Mahasiswa mengunggah SK pengganti khusus setelah mendapat persetujuan Admin.
     * Tidak mengubah SK lama menjadi versi terbaru atau memutus dasar hukum penugasan aktif.
     */
    public function unggahSkPengganti(
        User $user,
        int|string $permohonanId,
        array $validated,
        UploadedFile $file
    ): PermohonanPenggantianPembimbing {
        $mahasiswa = Mahasiswa::where('user_id', $user->id)->first();
        if (!$mahasiswa) {
            throw new \DomainException('Profil mahasiswa tidak ditemukan untuk akun ini.', 404);
        }

        // Pre-check di luar transaksi untuk memberi penolakan jelas sebelum menulis file ke disk
        $preCheck = PermohonanPenggantianPembimbing::findOrFail($permohonanId);
        if ((int) $preCheck->mahasiswa_id !== (int) $mahasiswa->id_mahasiswa) {
            throw new \DomainException('Anda tidak memiliki izin mengunggah SK untuk permohonan ini.', 403);
        }
        if ($preCheck->status !== PermohonanPenggantianPembimbing::STATUS_DISETUJUI_UNGGAH_SK) {
            throw new \DomainException(
                'Unggah SK pengganti belum diizinkan karena permohonan belum disetujui Administrator atau sudah diproses.',
                403
            );
        }

        $sha256 = hash_file('sha256', $file->getRealPath());
        $fileSizeBytes = $file->getSize();
        $fileUuid = (string) Str::uuid();
        $filename = 'sk_pengganti_' . $preCheck->skripsi_id . '_' . $fileUuid . '.pdf';
        $storagePath = $file->storeAs('sk_skripsi', $filename, 'local');

        if (!$storagePath) {
            throw new \RuntimeException('Gagal menyimpan berkas fisik SK pengganti ke penyimpanan sistem.');
        }

        try {
            return DB::transaction(function () use ($permohonanId, $mahasiswa, $validated, $storagePath, $sha256, $fileSizeBytes) {
                $lockedPermohonan = PermohonanPenggantianPembimbing::where('id', $permohonanId)
                    ->lockForUpdate()
                    ->firstOrFail();

                if ((int) $lockedPermohonan->mahasiswa_id !== (int) $mahasiswa->id_mahasiswa) {
                    throw new \DomainException('Anda tidak memiliki izin mengunggah SK untuk permohonan ini.', 403);
                }

                if ($lockedPermohonan->status !== PermohonanPenggantianPembimbing::STATUS_DISETUJUI_UNGGAH_SK) {
                    throw new \DomainException(
                        "Unggah SK pengganti ditolak karena status permohonan saat ini: {$lockedPermohonan->status}.",
                        403
                    );
                }

                $lockedSkripsi = Skripsi::where('id_skripsi', $lockedPermohonan->skripsi_id)
                    ->lockForUpdate()
                    ->firstOrFail();

                $dosen1Id = (int) ($validated['dosen_1_usulan_id'] ?? 0);
                $dosen2Id = (int) ($validated['dosen_2_usulan_id'] ?? 0);
                $this->assertCompleteDosenPair($dosen1Id, $dosen2Id);

                $existingLatest = SkSkripsiDokumen::where('skripsi_id', $lockedSkripsi->id_skripsi)
                    ->where('is_terkini', true)
                    ->lockForUpdate()
                    ->first();

                $maxVersi = (int) (SkSkripsiDokumen::where('skripsi_id', $lockedSkripsi->id_skripsi)->max('versi_ke') ?? 0);

                // Turunkan flag is_terkini saja tanpa mengubah metadata/status/versi SK lama.
                // Penugasan aktif saat ini tetap menunjuk ke sk_dokumen_lama_id hingga Admin memproses penggantian.
                SkSkripsiDokumen::where('skripsi_id', $lockedSkripsi->id_skripsi)
                    ->where('is_terkini', true)
                    ->update(['is_terkini' => false]);

                $dokumenPengganti = SkSkripsiDokumen::create([
                    'skripsi_id'        => $lockedSkripsi->id_skripsi,
                    'mahasiswa_id'      => $mahasiswa->id_mahasiswa,
                    'versi_ke'          => $maxVersi + 1,
                    'is_terkini'        => true,
                    'induk_dokumen_id'  => $existingLatest?->id,
                    'nomor_sk'          => trim((string) $validated['nomor_sk']),
                    'tanggal_sk'        => $validated['tanggal_sk'],
                    'file_path'         => $storagePath,
                    'file_hash_sha256'  => $sha256,
                    'file_size_bytes'   => $fileSizeBytes,
                    'status_dokumen'    => 'MENUNGGU_PEMERIKSAAN',
                    'admin_id'          => null,
                    'diperiksa_at'      => null,
                    'catatan_admin'     => null,
                    'dosen_1_usulan_id' => $dosen1Id,
                    'dosen_2_usulan_id' => $dosen2Id,
                ]);

                $lockedPermohonan->update([
                    'sk_dokumen_pengganti_id' => $dokumenPengganti->id,
                    'sk_diunggah_at'          => now(),
                    'status'                  => PermohonanPenggantianPembimbing::STATUS_MENUNGGU_VALIDASI_SK,
                ]);

                return $lockedPermohonan;
            });
        } catch (\Throwable $e) {
            Storage::disk('local')->delete($storagePath);
            throw $e;
        }
    }

    /**
     * Langkah 5: Admin memvalidasi SK pengganti dan memproses penggantian kedua pembimbing secara atomik,
     * atau menolak/meminta perbaikan SK tanpa memutasi penugasan aktif.
     */
    public function prosesPenggantian(User $admin, int|string $permohonanId, array $validated): PermohonanPenggantianPembimbing
    {
        $aksi = (string) ($validated['aksi'] ?? 'PROSES');

        return DB::transaction(function () use ($admin, $permohonanId, $validated, $aksi) {
            $lockedPermohonan = PermohonanPenggantianPembimbing::where('id', $permohonanId)
                ->lockForUpdate()
                ->firstOrFail();

            if ($lockedPermohonan->status === PermohonanPenggantianPembimbing::STATUS_SELESAI) {
                throw new \DomainException('Permohonan penggantian pembimbing ini sudah selesai diproses sebelumnya.', 409);
            }

            if ($lockedPermohonan->status !== PermohonanPenggantianPembimbing::STATUS_MENUNGGU_VALIDASI_SK) {
                throw new \DomainException(
                    "Permohonan belum siap diproses (status saat ini: {$lockedPermohonan->status}).",
                    422
                );
            }

            $lockedSkripsi = Skripsi::where('id_skripsi', $lockedPermohonan->skripsi_id)
                ->lockForUpdate()
                ->firstOrFail();

            if (!$lockedPermohonan->sk_dokumen_pengganti_id) {
                throw new \DomainException('Dokumen SK pengganti belum tersedia untuk permohonan ini.', 422);
            }

            $lockedSk = SkSkripsiDokumen::where('id', $lockedPermohonan->sk_dokumen_pengganti_id)
                ->lockForUpdate()
                ->firstOrFail();

            if ((int) $lockedSk->skripsi_id !== (int) $lockedSkripsi->id_skripsi) {
                throw new \DomainException('Dokumen SK pengganti tidak merujuk pada skripsi yang sama.', 422);
            }

            $cleanCatatan = isset($validated['catatan_admin']) && trim((string) $validated['catatan_admin']) !== ''
                ? trim((string) $validated['catatan_admin'])
                : null;

            if ($aksi === 'PERLU_PERBAIKAN_SK') {
                $lockedSk->update([
                    'status_dokumen' => 'PERLU_PERBAIKAN',
                    'catatan_admin'  => $cleanCatatan,
                    'admin_id'       => $admin->id,
                    'diperiksa_at'   => now(),
                ]);

                $lockedPermohonan->update([
                    'status'        => PermohonanPenggantianPembimbing::STATUS_DISETUJUI_UNGGAH_SK,
                    'catatan_admin' => $cleanCatatan,
                ]);

                return $lockedPermohonan;
            }

            if ($aksi === 'TOLAK_PERMOHONAN') {
                $lockedSk->update([
                    'status_dokumen' => 'DITOLAK',
                    'catatan_admin'  => $cleanCatatan,
                    'admin_id'       => $admin->id,
                    'diperiksa_at'   => now(),
                ]);

                $lockedPermohonan->update([
                    'status'               => PermohonanPenggantianPembimbing::STATUS_DITOLAK,
                    'diproses_by_admin_id' => $admin->id,
                    'diproses_at'          => now(),
                    'catatan_admin'        => $cleanCatatan,
                ]);

                return $lockedPermohonan;
            }

            // Aksi PROSES: Validasi kelengkapan SK pengganti & kedua posisi pembimbing
            if (!in_array($lockedSk->status_dokumen, ['MENUNGGU_PEMERIKSAAN', 'TERVERIFIKASI'], true)) {
                throw new \DomainException(
                    "Dokumen SK pengganti tidak dapat diproses karena berstatus {$lockedSk->status_dokumen}.",
                    422
                );
            }

            if (empty($lockedSk->file_path) || !Storage::disk('local')->exists($lockedSk->file_path)) {
                throw new \DomainException('Berkas fisik PDF SK pengganti tidak ditemukan di penyimpanan sistem.', 422);
            }

            $skDosen1 = (int) ($lockedSk->dosen_1_usulan_id ?? 0);
            $skDosen2 = (int) ($lockedSk->dosen_2_usulan_id ?? 0);
            $this->assertCompleteDosenPair($skDosen1, $skDosen2);

            $validatedDosen1 = (int) ($validated['dosen_1_id'] ?? 0);
            $validatedDosen2 = (int) ($validated['dosen_2_id'] ?? 0);
            $this->assertCompleteDosenPair($validatedDosen1, $validatedDosen2);

            if ($validatedDosen1 !== $skDosen1 || $validatedDosen2 !== $skDosen2) {
                throw new \DomainException(
                    'Pembimbing 1 dan Pembimbing 2 yang divalidasi harus sesuai dengan pasangan pembimbing pada dokumen SK pengganti.',
                    422
                );
            }

            // Kunci kedua penugasan aktif tahap skripsi yang akan digantikan
            $activePair = $this->lockActiveSkripsiAssignments((int) $lockedSkripsi->id_skripsi);
            $old1 = $activePair[1];
            $old2 = $activePair[2];

            $tanggalSelesai = $validated['tanggal_selesai'] ?? now()->toDateString();
            $tanggalMulai = $validated['tanggal_mulai'] ?? now()->toDateString();
            $alasanAudit = $cleanCatatan ?? $lockedPermohonan->alasan_mahasiswa;

            // Sahkan SK pengganti sebagai TERVERIFIKASI dalam transaksi yang sama
            $lockedSk->update([
                'status_dokumen' => 'TERVERIFIKASI',
                'catatan_admin'  => $cleanCatatan,
                'admin_id'       => $admin->id,
                'diperiksa_at'   => now(),
            ]);

            $newPair = [];
            $newDosenBySlot = [1 => $validatedDosen1, 2 => $validatedDosen2];

            foreach ([1, 2] as $slot) {
                $oldAssignment = $activePair[$slot];
                $newDosenId = $newDosenBySlot[$slot];
                $statusSebelum = $oldAssignment->status_penugasan;

                // 1. Ubah penugasan lama menjadi DIGANTI terlebih dahulu untuk membebaskan unique active_slot
                $oldAssignment->update([
                    'status_penugasan' => 'DIGANTI',
                    'tanggal_selesai'  => $tanggalSelesai,
                ]);

                // 2. Buat penugasan baru berstatus AKTIF merujuk pada SK pengganti yang sama
                $newAssignment = PenugasanPembimbing::create([
                    'skripsi_id'          => $lockedSkripsi->id_skripsi,
                    'tahap'               => 'skripsi',
                    'pembimbing_ke'       => $slot,
                    'dosen_id'            => $newDosenId,
                    'sk_dokumen_id'       => $lockedSk->id,
                    'pengajuan_dospem_id' => null,
                    'status_penugasan'    => 'AKTIF',
                    'tanggal_mulai'       => $tanggalMulai,
                    'tanggal_selesai'     => null,
                    'digantikan_oleh_id'  => null,
                ]);

                // 3. Tautkan silsilah penggantian tanpa menghapus penugasan lama
                $oldAssignment->update([
                    'digantikan_oleh_id' => $newAssignment->id,
                ]);

                // 4. Catat log append-only pada penugasan lama dan penugasan baru
                PenugasanPembimbingLog::create([
                    'penugasan_pembimbing_id' => $oldAssignment->id,
                    'user_id'                 => $admin->id,
                    'aktor_nama'              => $admin->name,
                    'aktor_role'              => 'admin',
                    'tindakan'                => 'PERGANTIAN_PEMBIMBING',
                    'status_sebelum'          => $statusSebelum,
                    'status_sesudah'          => 'DIGANTI',
                    'snapshot_dosen_lama_id'  => $oldAssignment->dosen_id,
                    'snapshot_dosen_baru_id'  => $newDosenId,
                    'catatan'                 => "Penggantian Pembimbing {$slot} melalui permohonan #{$lockedPermohonan->id} (SK: {$lockedSk->nomor_sk}). {$alasanAudit}",
                    'created_at'              => now(),
                ]);

                PenugasanPembimbingLog::create([
                    'penugasan_pembimbing_id' => $newAssignment->id,
                    'user_id'                 => $admin->id,
                    'aktor_nama'              => $admin->name,
                    'aktor_role'              => 'admin',
                    'tindakan'                => 'PENETAPAN_AWAL',
                    'status_sebelum'          => null,
                    'status_sesudah'          => 'AKTIF',
                    'snapshot_dosen_lama_id'  => $oldAssignment->dosen_id,
                    'snapshot_dosen_baru_id'  => $newDosenId,
                    'catatan'                 => "Penetapan Pembimbing {$slot} baru berdasarkan SK pengganti {$lockedSk->nomor_sk} menggantikan penugasan #{$oldAssignment->id}.",
                    'created_at'              => now(),
                ]);

                $newPair[$slot] = $newAssignment;
            }

            $lockedPermohonan->update([
                'status'               => PermohonanPenggantianPembimbing::STATUS_SELESAI,
                'diproses_by_admin_id' => $admin->id,
                'diproses_at'          => now(),
                'penugasan_lama_1_id'  => $old1->id,
                'penugasan_lama_2_id'  => $old2->id,
                'penugasan_baru_1_id'  => $newPair[1]->id,
                'penugasan_baru_2_id'  => $newPair[2]->id,
                'catatan_admin'        => $cleanCatatan,
            ]);

            return $lockedPermohonan;
        });
    }

    /**
     * Mengunci dan memastikan kedua penugasan aktif tahap skripsi (Pembimbing 1 dan 2) tersedia.
     *
     * @return array{1: PenugasanPembimbing, 2: PenugasanPembimbing}
     */
    private function lockActiveSkripsiAssignments(int $skripsiId): array
    {
        $assignments = PenugasanPembimbing::where('skripsi_id', $skripsiId)
            ->where('tahap', 'skripsi')
            ->where('status_penugasan', 'AKTIF')
            ->whereIn('pembimbing_ke', [1, 2])
            ->lockForUpdate()
            ->get()
            ->keyBy('pembimbing_ke');

        if (!$assignments->has(1) || !$assignments->has(2)) {
            throw new \DomainException(
                'Skripsi wajib memiliki kedua penugasan Pembimbing 1 dan Pembimbing 2 tahap skripsi yang berstatus AKTIF.',
                422
            );
        }

        return [
            1 => $assignments->get(1),
            2 => $assignments->get(2),
        ];
    }

    /**
     * Memvalidasi bahwa kedua posisi pembimbing lengkap, terdaftar, dan berbeda.
     */
    private function assertCompleteDosenPair(int $dosen1Id, int $dosen2Id): void
    {
        if ($dosen1Id <= 0 || $dosen2Id <= 0) {
            throw new \DomainException(
                'SK pengganti wajib mencantumkan kedua Dosen Pembimbing (Pembimbing 1 dan Pembimbing 2).',
                422
            );
        }

        if ($dosen1Id === $dosen2Id) {
            throw new \DomainException(
                'Dosen Pembimbing 1 dan Dosen Pembimbing 2 harus merupakan dosen yang berbeda.',
                422
            );
        }

        $existingCount = Dosen::whereIn('id_dosen', [$dosen1Id, $dosen2Id])->count();
        if ($existingCount !== 2) {
            throw new \DomainException(
                'Salah satu atau kedua dosen pembimbing yang tercantum tidak terdaftar di sistem.',
                422
            );
        }
    }
}

