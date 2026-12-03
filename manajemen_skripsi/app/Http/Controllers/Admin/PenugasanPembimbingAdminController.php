<?php

namespace App\Http\Controllers\Admin;

use App\Http\Controllers\Controller;
use App\Http\Requests\Admin\ReplacePenugasanPembimbingAdminRequest;
use App\Http\Requests\Admin\StorePenugasanPembimbingAdminRequest;
use App\Http\Requests\Admin\UpdatePenugasanPembimbingAdminRequest;
use App\Models\DosenPembimbing;
use App\Models\PenugasanPembimbing;
use App\Models\PenugasanPembimbingLog;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Services\BchatProvisioningOutboxService;
use App\Services\BchatRoomLifecycleService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;

class PenugasanPembimbingAdminController extends Controller
{
    /**
     * [ADMIN] Menampilkan daftar seluruh penugasan pembimbing (proposal dan skripsi).
     * Mendukung filter tahap, status_penugasan, dosen_id, dan skripsi_id.
     */
    public function index(Request $request): JsonResponse
    {
        Gate::authorize('viewAny', PenugasanPembimbing::class);

        $query = PenugasanPembimbing::with([
            'skripsi.mahasiswa.user',
            'dosen.user',
            'skDokumen',
            'pengajuanDospem',
            'logs',
        ]);

        if ($request->filled('tahap')) {
            $tahap = $request->query('tahap');
            if (in_array($tahap, ['proposal', 'skripsi'], true)) {
                $query->where('tahap', $tahap);
            }
        }

        if ($request->filled('status')) {
            $status = $request->query('status');
            if (in_array($status, ['AKTIF', 'DIGANTI', 'DIBATALKAN'], true)) {
                $query->where('status_penugasan', $status);
            }
        }

        if ($request->filled('dosen_id')) {
            $query->where('dosen_id', $request->query('dosen_id'));
        }

        if ($request->filled('skripsi_id')) {
            $query->where('skripsi_id', $request->query('skripsi_id'));
        }

        $penugasan = $query->orderBy('created_at', 'desc')->get();

        return response()->json([
            'status' => 'success',
            'data'   => $penugasan,
        ]);
    }

    /**
     * [ADMIN] Menampilkan detail lengkap satu penugasan pembimbing dan riwayat auditnya.
     */
    public function show(Request $request, int|string $id): JsonResponse
    {
        $penugasan = PenugasanPembimbing::with([
            'skripsi.mahasiswa.user',
            'dosen.user',
            'skDokumen',
            'pengajuanDospem',
            'digantikanOleh.dosen',
            'menggantikan.dosen',
            'logs.user',
        ])->findOrFail($id);

        Gate::authorize('view', $penugasan);

        return response()->json([
            'status' => 'success',
            'data'   => $penugasan,
        ]);
    }

    /**
     * [ADMIN] Menerbitkan penugasan Dosen Pembimbing Skripsi berdasarkan SK resmi yang telah diverifikasi sah.
     *
     * Invarian Integritas:
     * - SK rujukan wajib berstatus 'TERVERIFIKASI'.
     * - Dosen yang ditugaskan wajib sesuai dengan urutan slot pembimbing pada lembar SK yang disahkan (dosen_1_usulan_id untuk Pembimbing 1, dosen_2_usulan_id untuk Pembimbing 2).
     * - Maksimal tepat 1 dosen aktif per slot kombinasi tahap dan nomor pembimbing (MySQL active_slot).
     * - Dosen yang sama tidak boleh merangkap sebagai Pembimbing 1 sekaligus Pembimbing 2 pada skripsi yang sama.
     * - Operasi atomik: row locking pada dokumen SK dan skripsi induk, serta pencatatan audit log mutasi.
     */
    public function store(StorePenugasanPembimbingAdminRequest $request): JsonResponse
    {
        Gate::authorize('create', PenugasanPembimbing::class);

        $validated = $request->validated();
        $user = $request->user();

        try {
            $penugasanBaru = DB::transaction(function () use ($validated, $user) {
                $tahap = (string) ($validated['tahap'] ?? 'skripsi');
                $pembimbingKe = (int) $validated['pembimbing_ke'];
                $dosenId = (int) $validated['dosen_id'];

                if ($tahap === 'proposal') {
                    if ($pembimbingKe !== 1) {
                        throw new \DomainException('Nomor urut pembimbing tahap proposal wajib bernilai 1.', 422);
                    }
                    if (!empty($validated['sk_dokumen_id'])) {
                        throw new \DomainException('Penugasan tahap proposal tidak boleh menyertakan dokumen SK skripsi.', 422);
                    }

                    $lockedSkripsi = Skripsi::where('id_skripsi', $validated['skripsi_id'])
                        ->lockForUpdate()
                        ->firstOrFail();

                    $skDokumenId = null;
                    $pengajuanDospemId = null;
                    $catatanLog = "Penetapan Pembimbing Proposal resmi.";
                } else {
                    $lockedDokumen = SkSkripsiDokumen::where('id', $validated['sk_dokumen_id'])
                        ->lockForUpdate()
                        ->firstOrFail();

                    $lockedSkripsi = Skripsi::where('id_skripsi', $lockedDokumen->skripsi_id)
                        ->lockForUpdate()
                        ->firstOrFail();

                    $this->assertSkDocumentMatchesAssignment($lockedDokumen, $pembimbingKe, $dosenId);

                    $skDokumenId = $lockedDokumen->id;
                    $pengajuanDospemId = null;
                    $catatanLog = "Penetapan Pembimbing {$pembimbingKe} resmi berdasarkan SK nomor: {$lockedDokumen->nomor_sk}";
                }

                $this->assertSlotAndDosenAvailable((int) $lockedSkripsi->id_skripsi, $tahap, $pembimbingKe, $dosenId);

                $penugasan = PenugasanPembimbing::create([
                    'skripsi_id'          => $lockedSkripsi->id_skripsi,
                    'tahap'               => $tahap,
                    'pembimbing_ke'       => $pembimbingKe,
                    'dosen_id'            => $dosenId,
                    'sk_dokumen_id'       => $skDokumenId,
                    'pengajuan_dospem_id' => $pengajuanDospemId,
                    'status_penugasan'    => 'AKTIF',
                    'tanggal_mulai'       => $validated['tanggal_mulai'],
                    'tanggal_selesai'     => $validated['tanggal_selesai'] ?? null,
                    'digantikan_oleh_id'  => null,
                ]);

                $this->linkReplacedAssignment((int) $lockedSkripsi->id_skripsi, $tahap, $pembimbingKe, $penugasan);

                if ($tahap === 'proposal') {
                    $this->syncLegacyProposalDosenPembimbing((int) $lockedSkripsi->id_skripsi, $dosenId);
                }

                PenugasanPembimbingLog::create([
                    'penugasan_pembimbing_id' => $penugasan->id,
                    'user_id'                 => $user->id,
                    'aktor_nama'              => $user->name,
                    'aktor_role'              => 'admin',
                    'tindakan'                => 'PENETAPAN_AWAL',
                    'status_sebelum'          => null,
                    'status_sesudah'          => 'AKTIF',
                    'snapshot_dosen_lama_id'  => null,
                    'snapshot_dosen_baru_id'  => $dosenId,
                    'catatan'                 => $catatanLog,
                    'created_at'              => now(),
                ]);

                app(BchatProvisioningOutboxService::class)
                    ->recordRoomProvisioningEvent($penugasan);

                return $penugasan;
            });
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }

        return response()->json([
            'status'  => 'success',
            'message' => 'Penugasan Dosen Pembimbing berhasil diterbitkan dan dicatat.',
            'data'    => $penugasanBaru->load(['skripsi.mahasiswa.user', 'dosen.user', 'skDokumen', 'bchatRoomProvisioningOutbox', 'logs']),
        ], 201);
    }

    /**
     * [ADMIN] Memperbarui status penugasan pembimbing (DIGANTI / DIBATALKAN) beserta sinkronisasi room B-CHAT.
     */
    public function update(UpdatePenugasanPembimbingAdminRequest $request, int|string $id): JsonResponse
    {
        $validated = $request->validated();
        $user = $request->user();

        try {
            $penugasanUpdated = DB::transaction(function () use ($id, $validated, $user) {
                $lockedPenugasan = PenugasanPembimbing::where('id', $id)
                    ->lockForUpdate()
                    ->firstOrFail();

                Gate::authorize('update', $lockedPenugasan);

                $statusSebelum = $lockedPenugasan->status_penugasan;
                $statusSesudah = $validated['status_penugasan'];

                if ($statusSebelum === $statusSesudah) {
                    return $lockedPenugasan;
                }

                if ($statusSesudah === 'AKTIF') {
                    $slotTerisi = PenugasanPembimbing::where('skripsi_id', $lockedPenugasan->skripsi_id)
                        ->where('tahap', $lockedPenugasan->tahap)
                        ->where('pembimbing_ke', $lockedPenugasan->pembimbing_ke)
                        ->where('status_penugasan', 'AKTIF')
                        ->where('id', '!=', $lockedPenugasan->id)
                        ->lockForUpdate()
                        ->exists();

                    if ($slotTerisi) {
                        throw new \DomainException(
                            "Slot Pembimbing {$lockedPenugasan->pembimbing_ke} ({$lockedPenugasan->tahap}) sudah terisi aktif oleh penugasan lain. Buat penugasan baru melalui mekanisme pergantian resmi.",
                            409
                        );
                    }

                    $existingRoom = $lockedPenugasan->bchatRoom()->lockForUpdate()->first();
                    $hasInactiveFailedOutbox = $lockedPenugasan->bchatProvisioningOutboxes()
                        ->where('status', 'FAILED')
                        ->where('last_error_code', 'ASSIGNMENT_INACTIVE')
                        ->lockForUpdate()
                        ->exists();

                    if (
                        in_array($statusSebelum, ['DIGANTI', 'DIBATALKAN'], true) ||
                        $lockedPenugasan->digantikan_oleh_id !== null ||
                        $hasInactiveFailedOutbox ||
                        ($existingRoom && in_array($existingRoom->status, ['ARCHIVED_READONLY', 'TERMINATED', 'SUSPENDED'], true))
                    ) {
                        throw new \DomainException(
                            'Penugasan yang sudah DIGANTI, DIBATALKAN, atau ruangnya telah diarsipkan tidak dapat diaktifkan kembali. Buat penugasan baru.',
                            409
                        );
                    }
                }

                $tanggalSelesai = $validated['tanggal_selesai'] ?? null;
                if (!$tanggalSelesai && in_array($statusSesudah, ['DIGANTI', 'DIBATALKAN'], true)) {
                    $tanggalSelesai = now()->toDateString();
                }

                $lockedPenugasan->update([
                    'status_penugasan' => $statusSesudah,
                    'tanggal_selesai'  => $tanggalSelesai,
                ]);

                $tindakan = match ($statusSesudah) {
                    'DIBATALKAN' => 'PEMBATALAN_PENUGASAN',
                    'DIGANTI'    => 'PERGANTIAN_PEMBIMBING',
                    'AKTIF'      => 'PENGAKTIFAN_KEMBALI',
                };

                PenugasanPembimbingLog::create([
                    'penugasan_pembimbing_id' => $lockedPenugasan->id,
                    'user_id'                 => $user->id,
                    'aktor_nama'              => $user->name,
                    'aktor_role'              => 'admin',
                    'tindakan'                => $tindakan,
                    'status_sebelum'          => $statusSebelum,
                    'status_sesudah'          => $statusSesudah,
                    'snapshot_dosen_lama_id'  => $lockedPenugasan->dosen_id,
                    'snapshot_dosen_baru_id'  => $lockedPenugasan->dosen_id,
                    'catatan'                 => $validated['alasan'] ?? "Status penugasan diubah menjadi {$statusSesudah} oleh Administrator.",
                    'created_at'              => now(),
                ]);

                if (in_array($statusSesudah, ['DIGANTI', 'DIBATALKAN'], true)) {
                    if ($lockedPenugasan->tahap === 'proposal') {
                        $this->clearLegacyProposalDosenPembimbingIfInactive($lockedPenugasan);
                    }

                    app(BchatRoomLifecycleService::class)
                        ->archiveRoomForInactiveAssignment($lockedPenugasan, $statusSesudah);
                }

                return $lockedPenugasan;
            });
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }

        return response()->json([
            'status'  => 'success',
            'message' => "Status penugasan pembimbing berhasil diperbarui menjadi {$penugasanUpdated->status_penugasan}.",
            'data'    => $penugasanUpdated->fresh(['skripsi.mahasiswa.user', 'dosen.user', 'skDokumen', 'bchatRoom', 'logs']),
        ]);
    }

    /**
     * [ADMIN] Mengganti dosen pembimbing secara atomik:
     * - Penugasan lama menjadi DIGANTI & room lama menjadi ARCHIVED_READONLY
     * - Penugasan baru menjadi AKTIF & masuk outbox provisioning room B-CHAT baru.
     */
    public function ganti(ReplacePenugasanPembimbingAdminRequest $request, int|string $id): JsonResponse
    {
        $validated = $request->validated();
        $user = $request->user();

        try {
            $result = DB::transaction(function () use ($id, $validated, $user) {
                $lockedOld = PenugasanPembimbing::where('id', $id)
                    ->lockForUpdate()
                    ->firstOrFail();

                Gate::authorize('gantiPembimbing', $lockedOld);

                $lockedSkripsi = Skripsi::where('id_skripsi', $lockedOld->skripsi_id)
                    ->lockForUpdate()
                    ->firstOrFail();

                $newDosenId = (int) $validated['dosen_id'];
                if ($newDosenId === (int) $lockedOld->dosen_id) {
                    throw new \DomainException('Dosen pembimbing pengganti harus berbeda dari dosen sebelumnya.', 422);
                }

                $tahap = (string) $lockedOld->tahap;
                $pembimbingKe = (int) $lockedOld->pembimbing_ke;

                $skDokumenId = null;
                if ($tahap === 'skripsi') {
                    $targetSkId = $validated['sk_dokumen_id'] ?? $lockedOld->sk_dokumen_id;
                    if (empty($targetSkId)) {
                        throw new \DomainException('Dokumen SK terverifikasi wajib disertakan untuk pergantian pembimbing skripsi.', 422);
                    }

                    $lockedDokumen = SkSkripsiDokumen::where('id', $targetSkId)
                        ->lockForUpdate()
                        ->firstOrFail();

                    if ((int) $lockedDokumen->skripsi_id !== (int) $lockedSkripsi->id_skripsi) {
                        throw new \DomainException('Dokumen SK rujukan bukan milik skripsi pada penugasan ini.', 422);
                    }

                    $this->assertSkDocumentMatchesAssignment($lockedDokumen, $pembimbingKe, $newDosenId);
                    $skDokumenId = $lockedDokumen->id;
                }

                // Cek apakah dosen pengganti sudah memegang slot aktif lain pada tahap yang sama
                $dosenSudahAktifDiSlotLain = PenugasanPembimbing::where('skripsi_id', $lockedSkripsi->id_skripsi)
                    ->where('tahap', $tahap)
                    ->where('dosen_id', $newDosenId)
                    ->where('status_penugasan', 'AKTIF')
                    ->where('id', '!=', $lockedOld->id)
                    ->exists();

                if ($dosenSudahAktifDiSlotLain) {
                    throw new \DomainException('Dosen pengganti sudah ditugaskan sebagai pembimbing aktif lain pada skripsi ini.', 422);
                }

                $tanggalSelesai = $validated['tanggal_selesai'] ?? now()->toDateString();
                $tanggalMulai = $validated['tanggal_mulai'] ?? now()->toDateString();
                $alasan = $validated['alasan'] ?? 'Pergantian Dosen Pembimbing oleh Administrator.';

                // 1. Nonaktifkan penugasan lama menjadi DIGANTI (membebaskan unique active_slot)
                $statusSebelum = $lockedOld->status_penugasan;
                $lockedOld->update([
                    'status_penugasan' => 'DIGANTI',
                    'tanggal_selesai'  => $tanggalSelesai,
                ]);

                // 2. Arsipkan room B-CHAT lama ke ARCHIVED_READONLY secara atomik
                $archivedRoom = app(BchatRoomLifecycleService::class)
                    ->archiveRoomForInactiveAssignment($lockedOld, 'DIGANTI');

                // 3. Terbitkan penugasan baru yang sah pada slot yang sama
                $penugasanBaru = PenugasanPembimbing::create([
                    'skripsi_id'          => $lockedSkripsi->id_skripsi,
                    'tahap'               => $tahap,
                    'pembimbing_ke'       => $pembimbingKe,
                    'dosen_id'            => $newDosenId,
                    'sk_dokumen_id'       => $skDokumenId,
                    'pengajuan_dospem_id' => $tahap === 'proposal' ? $lockedOld->pengajuan_dospem_id : null,
                    'status_penugasan'    => 'AKTIF',
                    'tanggal_mulai'       => $tanggalMulai,
                    'tanggal_selesai'     => null,
                    'digantikan_oleh_id'  => null,
                ]);

                // 4. Tautkan silsilah penggantian pada penugasan lama
                $lockedOld->update([
                    'digantikan_oleh_id' => $penugasanBaru->id,
                ]);

                // 5. Sinkronkan tabel legacy proposal jika tahap proposal
                if ($tahap === 'proposal') {
                    $this->syncLegacyProposalDosenPembimbing((int) $lockedSkripsi->id_skripsi, $newDosenId);
                }

                // 6. Catat log audit pada penugasan lama dan penugasan baru
                PenugasanPembimbingLog::create([
                    'penugasan_pembimbing_id' => $lockedOld->id,
                    'user_id'                 => $user->id,
                    'aktor_nama'              => $user->name,
                    'aktor_role'              => 'admin',
                    'tindakan'                => 'PERGANTIAN_PEMBIMBING',
                    'status_sebelum'          => $statusSebelum,
                    'status_sesudah'          => 'DIGANTI',
                    'snapshot_dosen_lama_id'  => $lockedOld->dosen_id,
                    'snapshot_dosen_baru_id'  => $newDosenId,
                    'catatan'                 => $alasan,
                    'created_at'              => now(),
                ]);

                PenugasanPembimbingLog::create([
                    'penugasan_pembimbing_id' => $penugasanBaru->id,
                    'user_id'                 => $user->id,
                    'aktor_nama'              => $user->name,
                    'aktor_role'              => 'admin',
                    'tindakan'                => 'PENETAPAN_AWAL',
                    'status_sebelum'          => null,
                    'status_sesudah'          => 'AKTIF',
                    'snapshot_dosen_lama_id'  => $lockedOld->dosen_id,
                    'snapshot_dosen_baru_id'  => $newDosenId,
                    'catatan'                 => "Penetapan dosen pengganti menggantikan penugasan #{$lockedOld->id}. {$alasan}",
                    'created_at'              => now(),
                ]);

                // 7. Catat event outbox provisioning untuk room B-CHAT dosen pengganti
                $outbox = app(BchatProvisioningOutboxService::class)
                    ->recordRoomProvisioningEvent($penugasanBaru);

                return [
                    'old_penugasan' => $lockedOld,
                    'new_penugasan' => $penugasanBaru,
                    'archived_room' => $archivedRoom,
                    'outbox'        => $outbox,
                ];
            });
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }

        return response()->json([
            'status'  => 'success',
            'message' => 'Pergantian dosen pembimbing berhasil diproses dan antrean ruang E2EE baru telah dicatat.',
            'data'    => [
                'old_penugasan' => $result['old_penugasan']->fresh(['dosen.user', 'bchatRoom', 'logs']),
                'new_penugasan' => $result['new_penugasan']->fresh(['skripsi.mahasiswa.user', 'dosen.user', 'skDokumen', 'bchatRoomProvisioningOutbox', 'logs']),
                'archived_room' => $result['archived_room'],
                'outbox'        => $result['outbox'],
            ],
        ], 201);
    }

    /**
     * Memvalidasi status SK terverifikasi serta kecocokan dosen terhadap ordinal slot SK.
     */
    protected function assertSkDocumentMatchesAssignment(SkSkripsiDokumen $dokumen, int $pembimbingKe, int $dosenId): void
    {
        if ($dokumen->status_dokumen !== 'TERVERIFIKASI') {
            throw new \DomainException('Penugasan pembimbing skripsi hanya dapat diterbitkan berdasarkan dokumen SK yang telah berstatus TERVERIFIKASI.', 422);
        }

        if ($pembimbingKe === 1) {
            if ($dosenId !== (int) $dokumen->dosen_1_usulan_id) {
                throw new \DomainException('Dosen yang dipilih tidak sesuai dengan Dosen Pembimbing 1 yang tercantum pada dokumen SK terverifikasi.', 422);
            }
        } elseif ($pembimbingKe === 2) {
            if (!$dokumen->dosen_2_usulan_id) {
                throw new \DomainException('Dokumen SK ini tidak menetapkan Dosen Pembimbing 2.', 422);
            }
            if ($dosenId !== (int) $dokumen->dosen_2_usulan_id) {
                throw new \DomainException('Dosen yang dipilih tidak sesuai dengan Dosen Pembimbing 2 yang tercantum pada dokumen SK terverifikasi.', 422);
            }
        } else {
            throw new \DomainException('Nomor urut pembimbing hanya diperbolehkan 1 atau 2.', 422);
        }
    }

    /**
     * Memastikan slot tahap/ordinal tidak terisi aktif dan dosen tidak merangkap pada tahap yang sama.
     */
    protected function assertSlotAndDosenAvailable(int $skripsiId, string $tahap, int $pembimbingKe, int $dosenId): void
    {
        $slotTerisi = PenugasanPembimbing::where('skripsi_id', $skripsiId)
            ->where('tahap', $tahap)
            ->where('pembimbing_ke', $pembimbingKe)
            ->where('status_penugasan', 'AKTIF')
            ->exists();

        if ($slotTerisi) {
            throw new \DomainException("Skripsi ini sudah memiliki Pembimbing {$pembimbingKe} ({$tahap}) yang berstatus aktif. Lakukan penonaktifan terlebih dahulu jika ingin mengganti.", 409);
        }

        $dosenSudahAktif = PenugasanPembimbing::where('skripsi_id', $skripsiId)
            ->where('tahap', $tahap)
            ->where('dosen_id', $dosenId)
            ->where('status_penugasan', 'AKTIF')
            ->exists();

        if ($dosenSudahAktif) {
            throw new \DomainException('Dosen ini sudah ditugaskan sebagai pembimbing aktif pada skripsi ini.', 422);
        }
    }

    /**
     * Menautkan penugasan DIGANTI sebelumnya (yang belum memiliki pengganti) ke penugasan baru.
     */
    protected function linkReplacedAssignment(int $skripsiId, string $tahap, int $pembimbingKe, PenugasanPembimbing $newAssignment): void
    {
        $previousReplaced = PenugasanPembimbing::where('skripsi_id', $skripsiId)
            ->where('tahap', $tahap)
            ->where('pembimbing_ke', $pembimbingKe)
            ->where('status_penugasan', 'DIGANTI')
            ->whereNull('digantikan_oleh_id')
            ->where('id', '!=', $newAssignment->id)
            ->orderByDesc('id')
            ->lockForUpdate()
            ->first();

        if ($previousReplaced) {
            $previousReplaced->update([
                'digantikan_oleh_id' => $newAssignment->id,
            ]);
        }
    }

    /**
     * Menjaga sinkronisasi tabel legacy dosen_pembimbing saat penugasan proposal diperbarui.
     */
    protected function syncLegacyProposalDosenPembimbing(int $skripsiId, int $dosenId): void
    {
        DosenPembimbing::updateOrCreate(
            ['id_skripsi' => $skripsiId],
            ['id_dosen' => $dosenId]
        );
    }

    /**
     * Membersihkan relasi legacy dosen_pembimbing saat penugasan proposal dinonaktifkan,
     * kecuali jika masih ada penugasan proposal aktif lain pada skripsi yang sama.
     */
    protected function clearLegacyProposalDosenPembimbingIfInactive(PenugasanPembimbing $inactivePenugasan): void
    {
        $activeProposal = PenugasanPembimbing::where('skripsi_id', $inactivePenugasan->skripsi_id)
            ->where('tahap', 'proposal')
            ->where('status_penugasan', 'AKTIF')
            ->where('id', '!=', $inactivePenugasan->id)
            ->lockForUpdate()
            ->first();

        if ($activeProposal) {
            $this->syncLegacyProposalDosenPembimbing(
                (int) $inactivePenugasan->skripsi_id,
                (int) $activeProposal->dosen_id
            );
            return;
        }

        DosenPembimbing::where('id_skripsi', $inactivePenugasan->skripsi_id)
            ->where('id_dosen', $inactivePenugasan->dosen_id)
            ->delete();
    }

    /**
     * Konversi DomainException menjadi respons JSON standar API.
     */
    protected function domainErrorResponse(\DomainException $e): JsonResponse
    {
        $code = in_array($e->getCode(), [404, 409, 422], true) ? $e->getCode() : 422;

        return response()->json([
            'status'  => 'error',
            'message' => $e->getMessage(),
        ], $code);
    }
}

