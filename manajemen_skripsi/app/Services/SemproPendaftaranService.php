<?php

namespace App\Services;

use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\PengujiSempro;
use App\Models\Sempro;
use App\Models\SemproDokumen;
use App\Models\SemproLog;
use App\Models\Skripsi;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

class SemproPendaftaranService
{
    public const RELATIONS_DETAIL = [
        'skripsi.mahasiswa',
        'dokumenTerkini',
        'dokumen',
        'pengujiSempro.dosen',
        'nilaiSempro.pengujiSempro.dosen',
        'logs',
        'adminVerifikator',
    ];

    public function __construct(
        private readonly BchatRoomLifecycleService $bchatLifecycleService
    ) {
    }

    /**
     * Memeriksa kelayakan akademik dan status pendaftaran Sempro milik mahasiswa login.
     * Penting: Tidak memeriksa jumlah log bimbingan sesuai kebijakan akademik UNUHA.
     *
     * @return array<string, mixed>
     */
    public function getStatusMahasiswa(User $user): array
    {
        $mahasiswa = $this->resolveMahasiswaOrFail($user);
        $kandidatSkripsi = Skripsi::where('id_mahasiswa', $mahasiswa->id_mahasiswa)->get();

        if ($kandidatSkripsi->isEmpty()) {
            return [
                'skripsi'               => null,
                'layak_mendaftar'       => false,
                'alasan_ketidaklayakan' => 'Data skripsi Anda belum tersedia di sistem.',
                'checklist_kelayakan'   => [
                    'judul_disetujui'          => false,
                    'pembimbing_proposal_aktif'=> false,
                    'tidak_sedang_terdaftar'   => true,
                ],
                'pembimbing_proposal'    => [],
                'sempro_aktif'           => null,
                'riwayat_sempro'         => [],
                'slot_dokumen_definisi'  => SemproDokumen::slotDefinitionsList(),
            ];
        }

        if ($kandidatSkripsi->count() > 1) {
            return [
                'skripsi'               => null,
                'layak_mendaftar'       => false,
                'alasan_ketidaklayakan' => 'Ditemukan lebih dari satu data skripsi aktif untuk akun Anda. Hubungi Administrator.',
                'checklist_kelayakan'   => [
                    'judul_disetujui'          => false,
                    'pembimbing_proposal_aktif'=> false,
                    'tidak_sedang_terdaftar'   => false,
                ],
                'pembimbing_proposal'    => [],
                'sempro_aktif'           => null,
                'riwayat_sempro'         => [],
                'slot_dokumen_definisi'  => SemproDokumen::slotDefinitionsList(),
            ];
        }

        /** @var Skripsi $skripsi */
        $skripsi = $kandidatSkripsi->first();

        $pembimbingProposal = $this->resolveActiveProposalAdvisors($skripsi->id_skripsi);
        $judulDisetujui = $skripsi->status_judul === 'disetujui';
        $hasPembimbingAktif = $pembimbingProposal->isNotEmpty();

        $riwayatSempro = Sempro::with(self::RELATIONS_DETAIL)
            ->where('id_skripsi', $skripsi->id_skripsi)
            ->orderByDesc('id_sempro')
            ->get();

        $semproAktif = $riwayatSempro->first(fn (Sempro $s) => $this->isBlockingSempro($s));

        $alasan = null;
        if (!$judulDisetujui) {
            $alasan = 'Judul skripsi Anda belum berstatus disetujui.';
        } elseif (!$hasPembimbingAktif) {
            $alasan = 'Anda belum memiliki Dosen Pembimbing Proposal dengan status AKTIF.';
        } elseif ($semproAktif !== null) {
            $alasan = $semproAktif->status_sempro === 'lulus'
                ? 'Seminar Proposal Anda sudah dinyatakan lulus.'
                : 'Anda masih memiliki pendaftaran Seminar Proposal aktif yang sedang diproses.';
        }

        $layak = $judulDisetujui && $hasPembimbingAktif && $semproAktif === null;

        return [
            'skripsi'               => $skripsi,
            'layak_mendaftar'       => $layak,
            'alasan_ketidaklayakan' => $alasan,
            'checklist_kelayakan'   => [
                'judul_disetujui'           => $judulDisetujui,
                'pembimbing_proposal_aktif' => $hasPembimbingAktif,
                'tidak_sedang_terdaftar'    => $semproAktif === null,
            ],
            'pembimbing_proposal'   => $pembimbingProposal,
            'sempro_aktif'          => $semproAktif,
            'riwayat_sempro'        => $riwayatSempro,
            'slot_dokumen_definisi' => SemproDokumen::slotDefinitionsList(),
        ];
    }

    /**
     * Pengajuan pendaftaran Sempro baru disertai 9 berkas wajib di private storage.
     *
     * @param  array<string, mixed>  $validated
     * @param  array<string, UploadedFile>  $filesBySlot
     */
    public function ajukanPendaftaran(User $user, array $validated, array $filesBySlot): Sempro
    {
        $mahasiswa = $this->resolveMahasiswaOrFail($user);
        $skripsiPrecheck = $this->resolveSingleSkripsiOrFail($mahasiswa);
        $this->assertAcademicEligibility($skripsiPrecheck);
        $this->assertNoBlockingSempro($skripsiPrecheck->id_skripsi);

        $storedPayloads = $this->storeUploadedSlots($skripsiPrecheck->id_skripsi, $filesBySlot, $validated);
        $storedPaths = array_column($storedPayloads, 'file_path');

        try {
            return DB::transaction(function () use ($user, $mahasiswa, $skripsiPrecheck, $validated, $storedPayloads) {
                $lockedSkripsi = Skripsi::where('id_skripsi', $skripsiPrecheck->id_skripsi)
                    ->lockForUpdate()
                    ->firstOrFail();

                $this->assertAcademicEligibility($lockedSkripsi);
                $this->assertNoBlockingSempro($lockedSkripsi->id_skripsi);

                try {
                    $sempro = Sempro::create([
                        'id_skripsi'         => $lockedSkripsi->id_skripsi,
                        'tanggal_sempro'     => null,
                        'waktu_sempro'       => null,
                        'ruangan'            => null,
                        'status_sempro'      => 'tidak lulus',
                        'status_pendaftaran' => Sempro::STATUS_MENUNGGU_VERIFIKASI,
                        'catatan_mahasiswa'  => $this->normalizeOptionalText($validated['catatan_mahasiswa'] ?? null),
                        'catatan_admin'      => null,
                        'diajukan_at'        => now(),
                        'active_lock_key'    => Sempro::activeLockKeyForSkripsi($lockedSkripsi->id_skripsi),
                    ]);
                } catch (QueryException $qe) {
                    if ($this->isUniqueConstraintViolation($qe)) {
                        throw new \DomainException(
                            'Pendaftaran Seminar Proposal aktif untuk skripsi ini sudah terdaftar.',
                            409
                        );
                    }
                    throw $qe;
                }

                foreach ($storedPayloads as $slotKode => $docData) {
                    SemproDokumen::create([
                        'sempro_id'        => $sempro->id_sempro,
                        'skripsi_id'       => $lockedSkripsi->id_skripsi,
                        'mahasiswa_id'     => $mahasiswa->id_mahasiswa,
                        'slot_kode'        => $slotKode,
                        'jenis_alternatif' => $docData['jenis_alternatif'],
                        'versi_ke'         => 1,
                        'is_terkini'       => true,
                        'induk_dokumen_id' => null,
                        'file_path'        => $docData['file_path'],
                        'file_mime'        => $docData['file_mime'],
                        'file_ext'         => $docData['file_ext'],
                        'file_size_bytes'  => $docData['file_size_bytes'],
                        'file_hash_sha256' => $docData['file_hash_sha256'],
                        'status_dokumen'   => SemproDokumen::STATUS_MENUNGGU,
                    ]);
                }

                $this->recordLog(
                    $sempro,
                    $user,
                    'SUBMIT_AWAL',
                    null,
                    Sempro::STATUS_MENUNGGU_VERIFIKASI,
                    $sempro->catatan_mahasiswa,
                    ['jumlah_dokumen' => count($storedPayloads)]
                );

                return $sempro->fresh(self::RELATIONS_DETAIL);
            });
        } catch (\Throwable $e) {
            $this->cleanupFiles($storedPaths);
            throw $e;
        }
    }

    /**
     * Mahasiswa mengirim revisi berkas setelah Admin mengembalikan pengajuan.
     * Berkas versi lama tidak dihapus sehingga jejak revisi tetap utuh.
     *
     * @param  array<string, mixed>  $validated
     * @param  array<string, UploadedFile>  $filesBySlot
     */
    public function kirimRevisi(User $user, int|string $semproId, array $validated, array $filesBySlot): Sempro
    {
        $mahasiswa = $this->resolveMahasiswaOrFail($user);
        $preCheck = Sempro::with(['skripsi', 'dokumenTerkini'])->findOrFail($semproId);

        if ((int) $preCheck->skripsi?->id_mahasiswa !== (int) $mahasiswa->id_mahasiswa) {
            throw new \DomainException('Anda tidak berhak mengirim revisi untuk pendaftaran Sempro ini.', 403);
        }

        if ($preCheck->status_pendaftaran !== Sempro::STATUS_REVISI_BERKAS) {
            throw new \DomainException(
                "Pengiriman revisi ditolak karena status pendaftaran saat ini: {$preCheck->status_pendaftaran}.",
                409
            );
        }

        $skripsi = $this->resolveSingleSkripsiOrFail($mahasiswa);
        $this->assertAcademicEligibility($skripsi);

        if (empty($filesBySlot)) {
            throw new \DomainException('Unggah minimal satu berkas perbaikan sebelum mengirim revisi.', 422);
        }

        $this->assertRequiredRevisionSlotsUploaded($preCheck, $filesBySlot);

        $storedPayloads = $this->storeUploadedSlots($skripsi->id_skripsi, $filesBySlot, $validated, $preCheck);
        $storedPaths = array_column($storedPayloads, 'file_path');

        try {
            return DB::transaction(function () use ($user, $mahasiswa, $semproId, $validated, $storedPayloads) {
                $lockedSempro = Sempro::where('id_sempro', $semproId)
                    ->lockForUpdate()
                    ->firstOrFail();

                if ($lockedSempro->status_pendaftaran !== Sempro::STATUS_REVISI_BERKAS) {
                    throw new \DomainException(
                        "Status pendaftaran telah berubah menjadi {$lockedSempro->status_pendaftaran}.",
                        409
                    );
                }

                $statusSebelum = $lockedSempro->status_pendaftaran;
                $replacedSlots = [];

                foreach ($storedPayloads as $slotKode => $docData) {
                    $currentDoc = SemproDokumen::where('sempro_id', $lockedSempro->id_sempro)
                        ->where('slot_kode', $slotKode)
                        ->where('is_terkini', true)
                        ->lockForUpdate()
                        ->first();

                    $maxVersi = (int) (SemproDokumen::where('sempro_id', $lockedSempro->id_sempro)
                        ->where('slot_kode', $slotKode)
                        ->max('versi_ke') ?? 0);

                    if ($currentDoc) {
                        $currentDoc->update(['is_terkini' => false]);
                    }

                    SemproDokumen::create([
                        'sempro_id'        => $lockedSempro->id_sempro,
                        'skripsi_id'       => $lockedSempro->id_skripsi,
                        'mahasiswa_id'     => $mahasiswa->id_mahasiswa,
                        'slot_kode'        => $slotKode,
                        'jenis_alternatif' => $docData['jenis_alternatif'] ?? $currentDoc?->jenis_alternatif,
                        'versi_ke'         => $maxVersi + 1,
                        'is_terkini'       => true,
                        'induk_dokumen_id' => $currentDoc?->id,
                        'file_path'        => $docData['file_path'],
                        'file_mime'        => $docData['file_mime'],
                        'file_ext'         => $docData['file_ext'],
                        'file_size_bytes'  => $docData['file_size_bytes'],
                        'file_hash_sha256' => $docData['file_hash_sha256'],
                        'status_dokumen'   => SemproDokumen::STATUS_MENUNGGU,
                        'catatan_admin'    => null,
                        'admin_id'         => null,
                        'diperiksa_at'     => null,
                    ]);

                    $replacedSlots[] = $slotKode;
                }

                $catatanMahasiswa = $this->normalizeOptionalText($validated['catatan_mahasiswa'] ?? null);

                $lockedSempro->update([
                    'status_pendaftaran' => Sempro::STATUS_MENUNGGU_VERIFIKASI,
                    'catatan_mahasiswa'  => $catatanMahasiswa ?? $lockedSempro->catatan_mahasiswa,
                    'revisi_dikirim_at'  => now(),
                ]);

                $this->recordLog(
                    $lockedSempro,
                    $user,
                    'SUBMIT_REVISI',
                    $statusSebelum,
                    Sempro::STATUS_MENUNGGU_VERIFIKASI,
                    $catatanMahasiswa,
                    ['slot_diperbarui' => $replacedSlots]
                );

                return $lockedSempro->fresh(self::RELATIONS_DETAIL);
            });
        } catch (\Throwable $e) {
            // Hanya hapus file yang baru ditulis pada percobaan gagal; versi lama tetap aman.
            $this->cleanupFiles($storedPaths);
            throw $e;
        }
    }

    /**
     * [ADMIN] Menyimpan hasil pemeriksaan per dokumen dari 9 slot yang diunggah mahasiswa.
     *
     * @param  array<int, array<string, mixed>>  $items
     */
    public function verifikasiDokumenAdmin(User $admin, int|string $semproId, array $items): Sempro
    {
        return DB::transaction(function () use ($admin, $semproId, $items) {
            $lockedSempro = Sempro::where('id_sempro', $semproId)
                ->lockForUpdate()
                ->firstOrFail();

            if (!in_array($lockedSempro->status_pendaftaran, [Sempro::STATUS_MENUNGGU_VERIFIKASI, Sempro::STATUS_REVISI_BERKAS], true)) {
                throw new \DomainException(
                    "Pemeriksaan dokumen hanya dapat dilakukan saat berstatus MENUNGGU_VERIFIKASI atau REVISI_BERKAS (saat ini: {$lockedSempro->status_pendaftaran}).",
                    409
                );
            }

            $verifiedSlots = [];
            $hasRejectionOrRevision = false;

            foreach ($items as $item) {
                $slotKode = (string) $item['slot_kode'];
                $statusDokumen = (string) $item['status_dokumen'];
                $catatan = $this->normalizeOptionalText($item['catatan_admin'] ?? null);

                $dokumen = SemproDokumen::where('sempro_id', $lockedSempro->id_sempro)
                    ->where('slot_kode', $slotKode)
                    ->where('is_terkini', true)
                    ->lockForUpdate()
                    ->first();

                if (!$dokumen) {
                    throw new \DomainException("Berkas pada slot [{$slotKode}] belum ditemukan.", 422);
                }

                if ($statusDokumen !== SemproDokumen::STATUS_TERVERIFIKASI) {
                    $hasRejectionOrRevision = true;
                }

                $dokumen->update([
                    'status_dokumen' => $statusDokumen,
                    'catatan_admin'  => $catatan,
                    'admin_id'       => $admin->id,
                    'diperiksa_at'   => now(),
                ]);

                $verifiedSlots[] = [
                    'slot_kode' => $slotKode,
                    'status'    => $statusDokumen,
                ];
            }

            $this->recordLog(
                $lockedSempro,
                $admin,
                'VERIFIKASI_DOKUMEN',
                $lockedSempro->status_pendaftaran,
                $lockedSempro->status_pendaftaran,
                $hasRejectionOrRevision
                    ? 'Pemeriksaan dokumen selesai dengan beberapa catatan perbaikan.'
                    : 'Pemeriksaan dokumen tersimpan.',
                ['hasil' => $verifiedSlots]
            );

            return $lockedSempro->fresh(self::RELATIONS_DETAIL);
        });
    }

    /**
     * [ADMIN] Mengambil keputusan pendaftaran: minta revisi, tolak, atau setujui + jadwalkan + tetapkan penguji atomik.
     *
     * @param  array<string, mixed>  $validated
     */
    public function prosesKeputusanAdmin(User $admin, int|string $semproId, array $validated): Sempro
    {
        $aksi = (string) $validated['aksi'];
        $catatan = $this->normalizeOptionalText($validated['catatan_admin'] ?? null);

        return DB::transaction(function () use ($admin, $semproId, $validated, $aksi, $catatan) {
            $lockedSempro = Sempro::where('id_sempro', $semproId)
                ->lockForUpdate()
                ->firstOrFail();

            $statusSebelum = $lockedSempro->status_pendaftaran;

            if ($aksi === 'MINTA_REVISI') {
                if (!in_array($statusSebelum, [Sempro::STATUS_MENUNGGU_VERIFIKASI, Sempro::STATUS_REVISI_BERKAS], true)) {
                    throw new \DomainException("Tidak dapat meminta revisi pada status [{$statusSebelum}].", 409);
                }

                $lockedSempro->update([
                    'status_pendaftaran'   => Sempro::STATUS_REVISI_BERKAS,
                    'catatan_admin'        => $catatan,
                    'admin_verifikator_id' => $admin->id,
                    'diverifikasi_at'      => now(),
                ]);

                $this->recordLog(
                    $lockedSempro,
                    $admin,
                    'MINTA_REVISI',
                    $statusSebelum,
                    Sempro::STATUS_REVISI_BERKAS,
                    $catatan
                );

                return $lockedSempro->fresh(self::RELATIONS_DETAIL);
            }

            if ($aksi === 'TOLAK') {
                if (in_array($statusSebelum, [Sempro::STATUS_SELESAI, Sempro::STATUS_DITOLAK], true)) {
                    throw new \DomainException("Pendaftaran Sempro sudah berada pada status akhir [{$statusSebelum}].", 409);
                }

                $lockedSempro->update([
                    'status_pendaftaran'   => Sempro::STATUS_DITOLAK,
                    'catatan_admin'        => $catatan,
                    'admin_verifikator_id' => $admin->id,
                    'diverifikasi_at'      => now(),
                    'active_lock_key'      => null,
                ]);

                $this->recordLog(
                    $lockedSempro,
                    $admin,
                    'TOLAK_PENDAFTARAN',
                    $statusSebelum,
                    Sempro::STATUS_DITOLAK,
                    $catatan
                );

                return $lockedSempro->fresh(self::RELATIONS_DETAIL);
            }

            // SETUJUI_DAN_JADWALKAN
            if ($statusSebelum !== Sempro::STATUS_MENUNGGU_VERIFIKASI) {
                throw new \DomainException(
                    "Penjadwalan hanya diizinkan saat status MENUNGGU_VERIFIKASI (status saat ini: {$statusSebelum}).",
                    409
                );
            }

            $skripsi = Skripsi::where('id_skripsi', $lockedSempro->id_skripsi)
                ->lockForUpdate()
                ->firstOrFail();

            $this->assertAcademicEligibility($skripsi);

            // Verifikasi seluruh 9 slot berkas terkini lengkap dan statusnya TERVERIFIKASI
            $currentDocs = SemproDokumen::where('sempro_id', $lockedSempro->id_sempro)
                ->where('is_terkini', true)
                ->lockForUpdate()
                ->get()
                ->keyBy('slot_kode');

            $unverifiedLabels = [];
            foreach (SemproDokumen::SLOT_DEFINITIONS as $slotKode => $meta) {
                /** @var SemproDokumen|null $doc */
                $doc = $currentDocs->get($slotKode);
                if (!$doc || $doc->status_dokumen !== SemproDokumen::STATUS_TERVERIFIKASI) {
                    $unverifiedLabels[] = $meta['nama'];
                }
            }

            if (!empty($unverifiedLabels)) {
                throw new \DomainException(
                    'Seluruh 9 dokumen wajib harus berstatus TERVERIFIKASI sebelum menjadwalkan Sempro. Belum terverifikasi: ' . implode(', ', $unverifiedLabels) . '.',
                    422
                );
            }

            $penguji1Id = (int) $validated['penguji_1_id'];
            $penguji2Id = (int) $validated['penguji_2_id'];
            $this->assignValidatedExaminersForSempro($lockedSempro, $skripsi, $penguji1Id, $penguji2Id);

            $now = now();
            $lockedSempro->update([
                'status_pendaftaran'   => Sempro::STATUS_TERJADWAL,
                'tanggal_sempro'       => $validated['tanggal_sempro'],
                'waktu_sempro'         => trim((string) $validated['waktu_sempro']),
                'ruangan'              => trim((string) $validated['ruangan']),
                'catatan_admin'        => $catatan,
                'admin_verifikator_id' => $admin->id,
                'diverifikasi_at'      => $now,
                'dijadwalkan_at'       => $now,
            ]);

            $this->recordLog(
                $lockedSempro,
                $admin,
                'SETUJUI_DAN_JADWALKAN',
                $statusSebelum,
                Sempro::STATUS_TERJADWAL,
                $catatan,
                [
                    'tanggal_sempro' => $validated['tanggal_sempro'],
                    'waktu_sempro'   => trim((string) $validated['waktu_sempro']),
                    'ruangan'        => trim((string) $validated['ruangan']),
                    'penguji_1_id'   => $penguji1Id,
                    'penguji_2_id'   => $penguji2Id,
                ]
            );

            return $lockedSempro->fresh(self::RELATIONS_DETAIL);
        });
    }

    /**
     * [ADMIN] Memperbarui jadwal dan/atau penetapan Dosen Penguji 1 & 2 khusus pada pendaftaran TERJADWAL.
     * Menjaga status pendaftaran, dokumen beserta versinya, hasil akhir Sempro, dan B-CHAT tetap utuh.
     *
     * @param  array<string, mixed>  $validated
     */
    public function perbaruiJadwalDanPengujiAdmin(User $admin, int|string $semproId, array $validated): Sempro
    {
        $catatan = $this->normalizeOptionalText($validated['catatan_admin'] ?? null);

        return DB::transaction(function () use ($admin, $semproId, $validated, $catatan) {
            $lockedSempro = Sempro::where('id_sempro', $semproId)
                ->lockForUpdate()
                ->firstOrFail();

            $statusSebelum = $lockedSempro->status_pendaftaran;
            if ($statusSebelum !== Sempro::STATUS_TERJADWAL || $lockedSempro->selesai_at !== null) {
                throw new \DomainException(
                    "Koreksi jadwal dan penguji hanya diizinkan pada pendaftaran berstatus TERJADWAL (status saat ini: {$statusSebelum}).",
                    409
                );
            }

            $skripsi = Skripsi::where('id_skripsi', $lockedSempro->id_skripsi)
                ->lockForUpdate()
                ->firstOrFail();

            $this->assertAcademicEligibility($skripsi);

            $existingExaminers = PengujiSempro::where('id_sempro', $lockedSempro->id_sempro)
                ->lockForUpdate()
                ->get()
                ->keyBy('peran');

            $sebelum = [
                'tanggal_sempro' => $lockedSempro->tanggal_sempro,
                'waktu_sempro'   => $lockedSempro->waktu_sempro,
                'ruangan'        => $lockedSempro->ruangan,
                'penguji_1_id'   => $existingExaminers->get('penguji 1')?->id_dosen,
                'penguji_2_id'   => $existingExaminers->get('penguji 2')?->id_dosen,
            ];

            $penguji1Id = (int) $validated['penguji_1_id'];
            $penguji2Id = (int) $validated['penguji_2_id'];
            $this->assignValidatedExaminersForSempro($lockedSempro, $skripsi, $penguji1Id, $penguji2Id);

            $newTanggal = !empty($validated['tanggal_sempro'])
                ? (string) $validated['tanggal_sempro']
                : $lockedSempro->tanggal_sempro;
            $newWaktu = isset($validated['waktu_sempro']) && trim((string) $validated['waktu_sempro']) !== ''
                ? trim((string) $validated['waktu_sempro'])
                : $lockedSempro->waktu_sempro;
            $newRuangan = isset($validated['ruangan']) && trim((string) $validated['ruangan']) !== ''
                ? trim((string) $validated['ruangan'])
                : $lockedSempro->ruangan;

            $lockedSempro->update([
                'tanggal_sempro' => $newTanggal,
                'waktu_sempro'   => $newWaktu,
                'ruangan'        => $newRuangan,
                'catatan_admin'  => $catatan ?? $lockedSempro->catatan_admin,
            ]);

            $this->recordLog(
                $lockedSempro,
                $admin,
                'PERBARUI_JADWAL_DAN_PENGUJI',
                $statusSebelum,
                Sempro::STATUS_TERJADWAL,
                $catatan,
                [
                    'sebelum' => $sebelum,
                    'sesudah' => [
                        'tanggal_sempro' => $newTanggal,
                        'waktu_sempro'   => $newWaktu,
                        'ruangan'        => $newRuangan,
                        'penguji_1_id'   => $penguji1Id,
                        'penguji_2_id'   => $penguji2Id,
                    ],
                ]
            );

            return $lockedSempro->fresh(self::RELATIONS_DETAIL);
        });
    }

    /**
     * Memvalidasi pembimbing proposal aktif vs penguji 1/2 dan menetapkan PengujiSempro secara atomik.
     */
    private function assignValidatedExaminersForSempro(
        Sempro $lockedSempro,
        Skripsi $skripsi,
        int $penguji1Id,
        int $penguji2Id
    ): void {
        $activeAdvisorDosenIds = $this->resolveVerifiedActiveProposalAdvisorDosenIdsOrFail((int) $skripsi->id_skripsi);

        if ($penguji1Id === $penguji2Id) {
            throw new \DomainException('Dosen Penguji 1 dan Penguji 2 harus berbeda.', 422);
        }

        if (in_array($penguji1Id, $activeAdvisorDosenIds, true)) {
            throw new \DomainException(
                'Dosen Penguji 1 tidak boleh sama dengan Dosen Pembimbing Proposal aktif.',
                422
            );
        }

        if (in_array($penguji2Id, $activeAdvisorDosenIds, true)) {
            throw new \DomainException(
                'Dosen Penguji 2 tidak boleh sama dengan Dosen Pembimbing Proposal aktif.',
                422
            );
        }

        Dosen::findOrFail($penguji1Id);
        Dosen::findOrFail($penguji2Id);

        PengujiSempro::where('id_sempro', $lockedSempro->id_sempro)->delete();
        PengujiSempro::create([
            'id_sempro' => $lockedSempro->id_sempro,
            'id_dosen'  => $penguji1Id,
            'peran'     => 'penguji 1',
        ]);
        PengujiSempro::create([
            'id_sempro' => $lockedSempro->id_sempro,
            'id_dosen'  => $penguji2Id,
            'peran'     => 'penguji 2',
        ]);
    }

    /**
     * [ADMIN] Memperbarui hasil akhir Seminar Proposal ('lulus' / 'tidak lulus')
     * dan tetap memicu pengarsipan otomatis room B-CHAT Proposal ketika dinyatakan 'lulus'.
     *
     * @param  array<string, mixed>  $validated
     */
    public function perbaruiHasilAdmin(User $admin, int|string $semproId, array $validated): Sempro
    {
        $statusHasil = (string) $validated['status_sempro'];
        $catatan = $this->normalizeOptionalText($validated['catatan_admin'] ?? null);

        return DB::transaction(function () use ($admin, $semproId, $statusHasil, $catatan) {
            $lockedSempro = Sempro::where('id_sempro', $semproId)
                ->lockForUpdate()
                ->firstOrFail();

            $statusSebelum = $lockedSempro->status_pendaftaran;
            if (!in_array($statusSebelum, [Sempro::STATUS_TERJADWAL, Sempro::STATUS_SELESAI], true)) {
                throw new \DomainException(
                    "Hasil Sempro hanya dapat ditetapkan setelah pendaftaran dijadwalkan (status saat ini: {$statusSebelum}).",
                    409
                );
            }

            $lockedSempro->update([
                'status_sempro'      => $statusHasil,
                'status_pendaftaran' => Sempro::STATUS_SELESAI,
                'selesai_at'         => $lockedSempro->selesai_at ?? now(),
                'catatan_admin'      => $catatan ?? $lockedSempro->catatan_admin,
                // Jika lulus -> kunci permanen; jika tidak lulus -> lepaskan mutex agar mahasiswa dapat mendaftar ulang
                'active_lock_key'    => $statusHasil === 'lulus'
                    ? Sempro::activeLockKeyForSkripsi((int) $lockedSempro->id_skripsi)
                    : null,
            ]);

            if ($statusHasil === 'lulus') {
                $this->bchatLifecycleService->archiveRoomsForAcademicMilestone(
                    (int) $lockedSempro->id_skripsi,
                    'proposal',
                    'SEMPRO_LULUS'
                );
            }

            $this->recordLog(
                $lockedSempro,
                $admin,
                'PERBARUI_HASIL',
                $statusSebelum,
                Sempro::STATUS_SELESAI,
                $catatan,
                ['status_sempro' => $statusHasil]
            );

            return $lockedSempro->fresh(self::RELATIONS_DETAIL);
        });
    }

    /**
     * Daftar dosen aktif untuk dropdown Penetapan Penguji Sempro Admin.
     */
    public function listDosenOptions()
    {
        return Dosen::orderBy('nama_dosen', 'asc')
            ->get(['id_dosen', 'nama_dosen', 'NIDN']);
    }

    /**
     * Daftar penugasan Dosen Pembimbing Proposal aktif untuk suatu skripsi.
     */
    public function resolveActiveProposalAdvisors(int $skripsiId)
    {
        return PenugasanPembimbing::with('dosen')
            ->where('skripsi_id', $skripsiId)
            ->where('tahap', 'proposal')
            ->where('status_penugasan', 'AKTIF')
            ->orderBy('pembimbing_ke', 'asc')
            ->get();
    }

    private function resolveMahasiswaOrFail(User $user): Mahasiswa
    {
        $mahasiswa = Mahasiswa::where('user_id', $user->id)->first();
        if (!$mahasiswa) {
            throw new \DomainException('Profil mahasiswa tidak ditemukan untuk akun ini.', 404);
        }

        return $mahasiswa;
    }

    private function resolveSingleSkripsiOrFail(Mahasiswa $mahasiswa): Skripsi
    {
        $kandidat = Skripsi::where('id_mahasiswa', $mahasiswa->id_mahasiswa)->get();
        if ($kandidat->isEmpty()) {
            throw new \DomainException('Data skripsi Anda belum tersedia di sistem. Hubungi Administrator.', 422);
        }
        if ($kandidat->count() > 1) {
            throw new \DomainException('Ditemukan lebih dari satu data skripsi aktif. Hubungi Administrator.', 422);
        }

        return $kandidat->first();
    }

    private function assertAcademicEligibility(Skripsi $skripsi): void
    {
        if ($skripsi->status_judul !== 'disetujui') {
            throw new \DomainException(
                'Pendaftaran Seminar Proposal ditolak karena judul skripsi Anda belum berstatus disetujui.',
                422
            );
        }

        $hasActiveProposalAdvisor = PenugasanPembimbing::where('skripsi_id', $skripsi->id_skripsi)
            ->where('tahap', 'proposal')
            ->where('status_penugasan', 'AKTIF')
            ->exists();

        if (!$hasActiveProposalAdvisor) {
            throw new \DomainException(
                'Pendaftaran Seminar Proposal ditolak karena Anda belum memiliki Dosen Pembimbing Proposal dengan status AKTIF.',
                422
            );
        }
    }

    /**
     * Mengambil dan memverifikasi daftar id_dosen pembimbing proposal berstatus AKTIF
     * secara atomik di dalam transaksi sehingga kegagalan data pembimbing selalu fail-closed.
     *
     * @return array<int, int>
     */
    private function resolveVerifiedActiveProposalAdvisorDosenIdsOrFail(int $skripsiId): array
    {
        $activeAdvisors = PenugasanPembimbing::with('dosen')
            ->where('skripsi_id', $skripsiId)
            ->where('tahap', 'proposal')
            ->where('status_penugasan', 'AKTIF')
            ->lockForUpdate()
            ->get();

        if ($activeAdvisors->isEmpty()) {
            throw new \DomainException(
                'Data dosen pembimbing proposal aktif tidak dapat diverifikasi untuk skripsi ini.',
                422
            );
        }

        $advisorDosenIds = [];
        foreach ($activeAdvisors as $advisor) {
            $dosenId = $advisor->dosen_id;
            if (!is_numeric($dosenId) || (int) $dosenId <= 0 || !$advisor->dosen) {
                throw new \DomainException(
                    'Data dosen pembimbing proposal aktif tidak lengkap atau tidak dapat diverifikasi.',
                    422
                );
            }
            $advisorDosenIds[] = (int) $dosenId;
        }

        return array_values(array_unique($advisorDosenIds));
    }

    private function assertNoBlockingSempro(int $skripsiId): void
    {
        $existing = Sempro::where('id_skripsi', $skripsiId)
            ->get(['id_sempro', 'status_pendaftaran', 'status_sempro']);

        $blocking = $existing->first(fn (Sempro $s) => $this->isBlockingSempro($s));
        if ($blocking) {
            throw new \DomainException(
                'Skripsi Anda sudah memiliki pendaftaran Seminar Proposal aktif atau sudah dinyatakan lulus.',
                409
            );
        }
    }

    private function isBlockingSempro(Sempro $sempro): bool
    {
        if ($sempro->status_sempro === 'lulus') {
            return true;
        }

        return in_array($sempro->status_pendaftaran, Sempro::ACTIVE_PENDAFTARAN_STATUSES, true);
    }

    /**
     * Memastikan pada mode revisi, seluruh berkas yang berstatus PERLU_PERBAIKAN / DITOLAK
     * (atau belum ada di slot) wajib diunggah ulang.
     *
     * @param  array<string, UploadedFile>  $filesBySlot
     */
    private function assertRequiredRevisionSlotsUploaded(Sempro $sempro, array $filesBySlot): void
    {
        $currentDocs = $sempro->dokumenTerkini->keyBy('slot_kode');
        $missingRequired = [];

        foreach (SemproDokumen::SLOT_DEFINITIONS as $slotKode => $meta) {
            /** @var SemproDokumen|null $doc */
            $doc = $currentDocs->get($slotKode);
            $needsReupload = !$doc || in_array($doc->status_dokumen, [
                SemproDokumen::STATUS_PERLU_PERBAIKAN,
                SemproDokumen::STATUS_DITOLAK,
            ], true);

            if ($needsReupload && !isset($filesBySlot[$slotKode])) {
                $missingRequired[] = $meta['nama'];
            }
        }

        if (!empty($missingRequired)) {
            throw new \DomainException(
                'Berkas berikut perlu diperbaiki atau dilengkapi saat mengirim revisi: ' . implode(', ', $missingRequired) . '.',
                422
            );
        }
    }

    /**
     * Menyimpan file unggahan ke storage privat menggunakan UUID aman dan menghitung SHA-256.
     *
     * @param  array<string, UploadedFile>  $filesBySlot
     * @param  array<string, mixed>  $validated
     * @return array<string, array<string, mixed>>
     */
    private function storeUploadedSlots(
        int $skripsiId,
        array $filesBySlot,
        array $validated,
        ?Sempro $existingSempro = null
    ): array {
        $result = [];
        $createdPaths = [];

        try {
            foreach ($filesBySlot as $slotKode => $file) {
                $alternatif = null;
                if ($slotKode === SemproDokumen::SLOT_UKBI_NHEAT) {
                    $alternatif = $validated['jenis_ukbi_nheat'] ?? null;
                } elseif ($slotKode === SemproDokumen::SLOT_OPDIK_ORIENTASI_PKKMB) {
                    $alternatif = $validated['jenis_opdik_orientasi_pkkmb'] ?? null;
                }

                if (
                    $existingSempro !== null
                    && $alternatif === null
                    && in_array($slotKode, [SemproDokumen::SLOT_UKBI_NHEAT, SemproDokumen::SLOT_OPDIK_ORIENTASI_PKKMB], true)
                ) {
                    $alternatif = $existingSempro->dokumenTerkini
                        ->firstWhere('slot_kode', $slotKode)?->jenis_alternatif;
                }

                $allowedMimes = SemproDokumen::SLOT_DEFINITIONS[$slotKode]['mimes'] ?? ['pdf'];
                $ext = strtolower((string) $file->getClientOriginalExtension());
                if (!in_array($ext, $allowedMimes, true)) {
                    $ext = strtolower((string) ($file->extension() ?: $allowedMimes[0]));
                }

                $sha256 = hash_file('sha256', $file->getRealPath());
                $sizeBytes = (int) $file->getSize();
                $mime = (string) ($file->getMimeType() ?: ($ext === 'docx'
                    ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                    : 'application/pdf'));

                $filename = $slotKode . '_' . (string) Str::uuid() . '.' . $ext;
                $path = $file->storeAs("sempro_docs/{$skripsiId}", $filename, 'local');

                if (!$path) {
                    throw new \RuntimeException("Gagal menyimpan berkas [{$slotKode}] ke storage privat.");
                }

                $createdPaths[] = $path;
                $result[$slotKode] = [
                    'jenis_alternatif' => $alternatif,
                    'file_path'        => $path,
                    'file_mime'        => $mime,
                    'file_ext'         => $ext,
                    'file_size_bytes'  => $sizeBytes,
                    'file_hash_sha256' => $sha256,
                ];
            }

            return $result;
        } catch (\Throwable $e) {
            $this->cleanupFiles($createdPaths);
            throw $e;
        }
    }

    /**
     * @param  array<int, string>  $paths
     */
    private function cleanupFiles(array $paths): void
    {
        foreach ($paths as $path) {
            try {
                if ($path !== '' && Storage::disk('local')->exists($path)) {
                    Storage::disk('local')->delete($path);
                }
            } catch (\Throwable) {
                // Jangan menimpa exception transaksi utama saat cleanup best-effort
            }
        }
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
    ): void {
        SemproLog::create([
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

    private function normalizeOptionalText(?string $value): ?string
    {
        if ($value === null) {
            return null;
        }
        $trimmed = trim($value);
        return $trimmed === '' ? null : $trimmed;
    }

    private function isUniqueConstraintViolation(QueryException $e): bool
    {
        $sqlState = (string) ($e->errorInfo[0] ?? $e->getCode());
        return $sqlState === '23000' || $sqlState === '23505';
    }
}

