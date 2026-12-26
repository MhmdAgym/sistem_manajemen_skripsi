<?php

namespace App\Http\Controllers\Admin;

use App\Http\Controllers\Controller;
use App\Http\Requests\Admin\VerifySkDokumenAdminRequest;
use App\Models\PenugasanPembimbing;
use App\Models\PenugasanPembimbingLog;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Models\User;
use App\Services\AcademicNotificationDispatcher;
use App\Services\BchatProvisioningOutboxService;
use App\Services\BchatProvisioningWorkerService;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;

class SkSkripsiDokumenAdminController extends Controller
{
    /**
     * [ADMIN] Menampilkan daftar antrean dan riwayat seluruh dokumen SK mahasiswa.
     * Mendukung filter status_dokumen dan pencarian nama/NIM/nomor SK.
     */
    public function index(Request $request): JsonResponse
    {
        Gate::authorize('viewAny', SkSkripsiDokumen::class);

        $query = SkSkripsiDokumen::with([
            'mahasiswa.user',
            'skripsi.penugasanPembimbingAktif.dosen',
            'skripsi.penugasanPembimbing.dosen',
            'dosen1Usulan',
            'dosen2Usulan',
            'admin',
            'penugasanPembimbing.dosen',
            'penugasanPembimbing.bchatRoom',
        ]);

        // Filter berdasarkan status dokumen
        if ($request->filled('status')) {
            $status = $request->query('status');
            if (in_array($status, ['MENUNGGU_PEMERIKSAAN', 'PERLU_PERBAIKAN', 'DITOLAK', 'TERVERIFIKASI', 'DIBATALKAN'], true)) {
                $query->where('status_dokumen', $status);
            }
        }

        // Pencarian berdasarkan nama mahasiswa, NIM, atau nomor SK
        if ($request->filled('search')) {
            $search = '%' . trim((string) $request->query('search')) . '%';
            $query->where(function ($q) use ($search) {
                $q->where('nomor_sk', 'like', $search)
                  ->orWhereHas('mahasiswa', function ($m) use ($search) {
                      $m->where('nama_mahasiswa', 'like', $search)
                        ->orWhere('NIM', 'like', $search);
                  });
            });
        }

        $dokumen = $query->orderByRaw("CASE WHEN status_dokumen = 'MENUNGGU_PEMERIKSAAN' THEN 0 WHEN status_dokumen = 'PERLU_PERBAIKAN' THEN 1 ELSE 2 END")
            ->orderBy('created_at', 'desc')
            ->get();

        return response()->json([
            'status' => 'success',
            'data'   => $dokumen,
        ]);
    }

    /**
     * [ADMIN] Menampilkan detail lengkap satu dokumen SK untuk pemeriksaan administratif.
     */
    public function show(Request $request, int|string $id): JsonResponse
    {
        $dokumen = SkSkripsiDokumen::with([
            'mahasiswa.user',
            'skripsi.penugasanPembimbingAktif.dosen',
            'skripsi.penugasanPembimbing.dosen',
            'dosen1Usulan',
            'dosen2Usulan',
            'admin',
            'indukDokumen',
            'dokumenRevisi',
            'penugasanPembimbing.dosen',
            'penugasanPembimbing.bchatRoom',
        ])->findOrFail($id);

        Gate::authorize('view', $dokumen);

        return response()->json([
            'status' => 'success',
            'data'   => $dokumen,
        ]);
    }

    /**
     * [ADMIN] Memverifikasi, meminta perbaikan, atau menolak dokumen SK mahasiswa.
     * Jika status TERVERIFIKASI: atomik menetapkan Dospem 1 & Dospem 2 + log + outbox SKRIPSI_ROOM_PROVISION,
     * lalu langsung mengeksekusi provisioning B-CHAT Skripsi pasca-commit.
     */
    public function verify(VerifySkDokumenAdminRequest $request, int|string $id): JsonResponse
    {
        $user = $request->user();
        $validated = $request->validated();
        $targetStatus = $validated['status_dokumen'];

        try {
            $result = DB::transaction(function () use ($id, $validated, $user, $targetStatus) {
                $lockedDokumen = SkSkripsiDokumen::where('id', $id)
                    ->lockForUpdate()
                    ->firstOrFail();

                Gate::authorize('verify', $lockedDokumen);

                $lockedSkripsi = Skripsi::where('id_skripsi', $lockedDokumen->skripsi_id)
                    ->lockForUpdate()
                    ->firstOrFail();

                if ($targetStatus !== 'TERVERIFIKASI') {
                    $lockedDokumen->update([
                        'status_dokumen' => $targetStatus,
                        'catatan_admin'  => $validated['catatan_admin'] ?? null,
                        'admin_id'       => $user->id,
                        'diperiksa_at'   => now(),
                    ]);

                    return [
                        'dokumen'    => $lockedDokumen,
                        'assigned'   => [],
                        'outbox_ids' => [],
                    ];
                }

                // Verifikasi & Penetapan 1-Klik hanya sah untuk SK terkini dengan Dospem 1 & 2 lengkap & berbeda
                if (!$lockedDokumen->is_terkini) {
                    throw new \DomainException('Hanya dokumen SK versi terkini yang dapat disahkan.', 422);
                }

                $dosen1Id = (int) ($lockedDokumen->dosen_1_usulan_id ?? 0);
                $dosen2Id = (int) ($lockedDokumen->dosen_2_usulan_id ?? 0);

                if ($dosen1Id <= 0 || $dosen2Id <= 0 || $dosen1Id === $dosen2Id) {
                    throw new \DomainException('Dokumen SK wajib mencantumkan tepat 2 Dosen Pembimbing yang valid dan berbeda. Kembalikan berkas sebagai PERLU_PERBAIKAN jika data pembimbing belum lengkap.', 422);
                }

                $existingActiveSkripsi = PenugasanPembimbing::where('skripsi_id', $lockedSkripsi->id_skripsi)
                    ->where('tahap', 'skripsi')
                    ->where('status_penugasan', 'AKTIF')
                    ->lockForUpdate()
                    ->exists();

                if ($existingActiveSkripsi) {
                    throw new \DomainException('Skripsi ini sudah memiliki penugasan Dosen Pembimbing Skripsi berstatus aktif.', 409);
                }

                $lockedDokumen->update([
                    'status_dokumen' => 'TERVERIFIKASI',
                    'catatan_admin'  => $validated['catatan_admin'] ?? null,
                    'admin_id'       => $user->id,
                    'diperiksa_at'   => now(),
                ]);

                $tanggalMulai = !empty($validated['tanggal_mulai'])
                    ? (string) $validated['tanggal_mulai']
                    : ($lockedDokumen->tanggal_sk
                        ? $lockedDokumen->tanggal_sk->toDateString()
                        : Carbon::now('UTC')->toDateString());

                $assigned = [];
                $outboxIds = [];
                $outboxService = app(BchatProvisioningOutboxService::class);

                foreach ([1 => $dosen1Id, 2 => $dosen2Id] as $pembimbingKe => $dosenId) {
                    $penugasan = $this->createVerifiedSkripsiAssignment(
                        $lockedSkripsi,
                        $lockedDokumen,
                        $pembimbingKe,
                        $dosenId,
                        $tanggalMulai,
                        $user
                    );

                    $outbox = $outboxService->recordRoomProvisioningEvent($penugasan);
                    $assigned[$pembimbingKe] = $penugasan;
                    $outboxIds[] = (int) $outbox->id;
                }

                return [
                    'dokumen'    => $lockedDokumen,
                    'assigned'   => $assigned,
                    'outbox_ids' => $outboxIds,
                ];
            });
        } catch (\DomainException $e) {
            $code = in_array($e->getCode(), [404, 409, 422], true) ? $e->getCode() : 422;
            return response()->json([
                'status'  => 'error',
                'message' => $e->getMessage(),
            ], $code);
        }

        /** @var SkSkripsiDokumen $dokumenHasil */
        $dokumenHasil = $result['dokumen'];
        $dispatcher = app(AcademicNotificationDispatcher::class);

        if ($targetStatus === 'TERVERIFIKASI') {
            if (!empty($result['outbox_ids'])) {
                app(BchatProvisioningWorkerService::class)->processOutboxIdsSafely($result['outbox_ids']);
            }

            if (isset($result['assigned'][1], $result['assigned'][2])) {
                $dispatcher->dispatchEvtDospemSkripsiDitetapkan(
                    $dokumenHasil,
                    $result['assigned'][1],
                    $result['assigned'][2]
                );
            }

            $pesan = 'Dokumen SK berhasil disahkan, Dosen Pembimbing Skripsi 1 & 2 ditetapkan aktif, dan ruang bimbingan B-CHAT Skripsi siap digunakan.';
        } else {
            $dispatcher->dispatchEvtSkDokumenDikembalikan($dokumenHasil);
            $pesan = $targetStatus === 'PERLU_PERBAIKAN'
                ? 'Dokumen SK ditandai memerlukan perbaikan oleh mahasiswa.'
                : 'Dokumen SK resmi ditolak.';
        }

        return response()->json([
            'status'  => 'success',
            'message' => $pesan,
            'data'    => $dokumenHasil->fresh([
                'mahasiswa.user',
                'skripsi.penugasanPembimbingAktif.dosen',
                'admin',
                'dosen1Usulan',
                'dosen2Usulan',
                'penugasanPembimbing.dosen',
                'penugasanPembimbing.bchatRoom',
            ]),
        ]);
    }

    /**
     * [ADMIN] Mengunduh berkas fisik scan PDF dari storage privat.
     */
    public function download(Request $request, int|string $id): StreamedResponse
    {
        $dokumen = SkSkripsiDokumen::findOrFail($id);
        Gate::authorize('view', $dokumen);

        if (!Storage::disk('local')->exists($dokumen->file_path)) {
            abort(404, 'Berkas fisik SK tidak ditemukan di storage privat.');
        }

        $safeNomorSk = preg_replace('/[^A-Za-z0-9_\-]/', '_', $dokumen->nomor_sk);
        return Storage::disk('local')->download($dokumen->file_path, "SK_Pembimbing_{$safeNomorSk}.pdf", [
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    /**
     * [ADMIN] Pratinjau berkas scan PDF secara inline dari storage privat.
     */
    public function preview(Request $request, int|string $id): BinaryFileResponse
    {
        $dokumen = SkSkripsiDokumen::findOrFail($id);
        Gate::authorize('view', $dokumen);

        if (!Storage::disk('local')->exists($dokumen->file_path)) {
            abort(404, 'Berkas fisik SK tidak ditemukan di storage privat.');
        }

        $safeNomorSk = preg_replace('/[^A-Za-z0-9_\-]/', '_', $dokumen->nomor_sk);
        return response()->file(Storage::disk('local')->path($dokumen->file_path), [
            'Content-Type'           => 'application/pdf',
            'Content-Disposition'    => 'inline; filename="SK_Pembimbing_' . $safeNomorSk . '.pdf"',
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    private function createVerifiedSkripsiAssignment(
        Skripsi $lockedSkripsi,
        SkSkripsiDokumen $lockedDokumen,
        int $pembimbingKe,
        int $dosenId,
        string $tanggalMulai,
        User $adminUser
    ): PenugasanPembimbing {
        $penugasan = PenugasanPembimbing::create([
            'skripsi_id'          => $lockedSkripsi->id_skripsi,
            'tahap'               => 'skripsi',
            'pembimbing_ke'       => $pembimbingKe,
            'dosen_id'            => $dosenId,
            'sk_dokumen_id'       => $lockedDokumen->id,
            'pengajuan_dospem_id' => null,
            'status_penugasan'    => 'AKTIF',
            'tanggal_mulai'       => $tanggalMulai,
            'tanggal_selesai'     => null,
            'digantikan_oleh_id'  => null,
        ]);

        $previousReplaced = PenugasanPembimbing::where('skripsi_id', $lockedSkripsi->id_skripsi)
            ->where('tahap', 'skripsi')
            ->where('pembimbing_ke', $pembimbingKe)
            ->where('status_penugasan', 'DIGANTI')
            ->whereNull('digantikan_oleh_id')
            ->where('id', '!=', $penugasan->id)
            ->orderByDesc('id')
            ->lockForUpdate()
            ->first();

        if ($previousReplaced) {
            $previousReplaced->update(['digantikan_oleh_id' => $penugasan->id]);
        }

        PenugasanPembimbingLog::create([
            'penugasan_pembimbing_id' => $penugasan->id,
            'user_id'                 => $adminUser->id,
            'aktor_nama'              => $adminUser->name,
            'aktor_role'              => 'admin',
            'tindakan'                => 'PENETAPAN_AWAL',
            'status_sebelum'          => null,
            'status_sesudah'          => 'AKTIF',
            'snapshot_dosen_lama_id'  => null,
            'snapshot_dosen_baru_id'  => $dosenId,
            'catatan'                 => "Penetapan Pembimbing {$pembimbingKe} Skripsi melalui pengesahan SK nomor: {$lockedDokumen->nomor_sk}",
            'created_at'              => now(),
        ]);

        return $penugasan;
    }
}

