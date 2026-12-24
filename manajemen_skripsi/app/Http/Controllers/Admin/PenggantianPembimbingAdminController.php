<?php

namespace App\Http\Controllers\Admin;

use App\Http\Controllers\Controller;
use App\Http\Requests\Admin\ProcessPermohonanPenggantianRequest;
use App\Http\Requests\Admin\ReviewPermohonanPenggantianRequest;
use App\Models\PenugasanPembimbing;
use App\Models\PermohonanPenggantianPembimbing;
use App\Services\PenggantianPembimbingService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\HttpFoundation\StreamedResponse;

class PenggantianPembimbingAdminController extends Controller
{
    public function __construct(
        private readonly PenggantianPembimbingService $service
    ) {
    }

    /**
     * [ADMIN] Menampilkan daftar permohonan penggantian pembimbing beserta filter status dan pencarian.
     */
    public function index(Request $request): JsonResponse
    {
        Gate::authorize('viewAny', PermohonanPenggantianPembimbing::class);

        $query = PermohonanPenggantianPembimbing::with(PenggantianPembimbingService::RELATIONS_DETAIL);

        if ($request->filled('status')) {
            $status = (string) $request->query('status');
            $allowedStatuses = [
                PermohonanPenggantianPembimbing::STATUS_MENUNGGU_PERSETUJUAN,
                PermohonanPenggantianPembimbing::STATUS_DISETUJUI_UNGGAH_SK,
                PermohonanPenggantianPembimbing::STATUS_MENUNGGU_VALIDASI_SK,
                PermohonanPenggantianPembimbing::STATUS_SELESAI,
                PermohonanPenggantianPembimbing::STATUS_DITOLAK,
                PermohonanPenggantianPembimbing::STATUS_DIBATALKAN,
            ];
            if (in_array($status, $allowedStatuses, true)) {
                $query->where('status', $status);
            }
        }

        if ($request->filled('search')) {
            $search = '%' . trim((string) $request->query('search')) . '%';
            $query->where(function ($q) use ($search) {
                $q->whereHas('mahasiswa', function ($m) use ($search) {
                    $m->where('nama_mahasiswa', 'like', $search)
                        ->orWhere('NIM', 'like', $search);
                })->orWhereHas('skripsi', function ($s) use ($search) {
                    $s->where('judul', 'like', $search);
                });
            });
        }

        $items = $query->orderByDesc('id')->get();

        return response()->json([
            'status' => 'success',
            'data'   => $items,
        ]);
    }

    /**
     * [ADMIN] Menampilkan detail satu permohonan beserta riwayat penugasan pembimbing skripsi terkait.
     */
    public function show(Request $request, int|string $id): JsonResponse
    {
        $permohonan = PermohonanPenggantianPembimbing::with(PenggantianPembimbingService::RELATIONS_DETAIL)
            ->findOrFail($id);

        Gate::authorize('view', $permohonan);

        $riwayatPenugasan = PenugasanPembimbing::with(['dosen', 'skDokumen', 'digantikanOleh.dosen', 'logs.user'])
            ->where('skripsi_id', $permohonan->skripsi_id)
            ->where('tahap', 'skripsi')
            ->orderByDesc('id')
            ->get();

        return response()->json([
            'status' => 'success',
            'data'   => [
                'permohonan'        => $permohonan,
                'riwayat_penugasan' => $riwayatPenugasan,
            ],
        ]);
    }

    /**
     * [ADMIN] Meninjau permohonan: menyetujui & membuka akses unggah SK pengganti, atau menolak.
     */
    public function tinjau(ReviewPermohonanPenggantianRequest $request, int|string $id): JsonResponse
    {
        $permohonan = PermohonanPenggantianPembimbing::findOrFail($id);
        if ($request->user()->role !== 'admin') {
            abort(403, 'Hanya Administrator yang berwenang meninjau permohonan penggantian pembimbing.');
        }

        try {
            $validated = $request->validated();
            $updated = $this->service->tinjauPermohonan(
                $request->user(),
                $permohonan->id,
                $validated['keputusan'],
                $validated['catatan_admin'] ?? null
            );

            $message = $validated['keputusan'] === 'SETUJUI'
                ? 'Permohonan disetujui. Akses unggah SK pengganti telah dibuka untuk mahasiswa.'
                : 'Permohonan penggantian pembimbing ditolak.';

            return response()->json([
                'status'  => 'success',
                'message' => $message,
                'data'    => $updated->fresh(PenggantianPembimbingService::RELATIONS_DETAIL),
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [ADMIN] Memvalidasi SK pengganti dan memproses penggantian pembimbing secara atomik.
     */
    public function proses(ProcessPermohonanPenggantianRequest $request, int|string $id): JsonResponse
    {
        $permohonan = PermohonanPenggantianPembimbing::findOrFail($id);
        if ($request->user()->role !== 'admin') {
            abort(403, 'Hanya Administrator yang berwenang memproses penggantian pembimbing.');
        }

        try {
            $validated = $request->validated();
            $updated = $this->service->prosesPenggantian($request->user(), $permohonan->id, $validated);

            $aksi = (string) ($validated['aksi'] ?? 'PROSES');
            $message = match ($aksi) {
                'PERLU_PERBAIKAN_SK' => 'SK pengganti ditandai perlu perbaikan. Mahasiswa dapat mengunggah ulang SK pengganti.',
                'TOLAK_PERMOHONAN'   => 'SK pengganti dan permohonan penggantian pembimbing ditolak.',
                default              => 'Penggantian Pembimbing 1 dan Pembimbing 2 berhasil diproses secara atomik berdasarkan SK pengganti.',
            };

            return response()->json([
                'status'  => 'success',
                'message' => $message,
                'data'    => $updated->fresh(PenggantianPembimbingService::RELATIONS_DETAIL),
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [ADMIN] Mengunduh berkas PDF SK pengganti milik permohonan terkait.
     */
    public function downloadSk(Request $request, int|string $id): StreamedResponse
    {
        $permohonan = PermohonanPenggantianPembimbing::with('skDokumenPengganti')->findOrFail($id);
        Gate::authorize('view', $permohonan);

        $dokumen = $permohonan->skDokumenPengganti;
        if (!$dokumen || !Storage::disk('local')->exists($dokumen->file_path)) {
            abort(404, 'Berkas fisik SK pengganti tidak ditemukan di storage privat.');
        }

        $safeNomorSk = preg_replace('/[^A-Za-z0-9_\-]/', '_', $dokumen->nomor_sk);
        return Storage::disk('local')->download($dokumen->file_path, "SK_Pengganti_{$safeNomorSk}.pdf");
    }

    private function domainErrorResponse(\DomainException $e): JsonResponse
    {
        $code = in_array($e->getCode(), [403, 404, 409, 422], true) ? $e->getCode() : 422;

        return response()->json([
            'status'  => 'error',
            'message' => $e->getMessage(),
        ], $code);
    }
}

