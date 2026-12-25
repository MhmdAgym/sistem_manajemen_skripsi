<?php

namespace App\Http\Controllers\Mahasiswa;

use App\Http\Controllers\Controller;
use App\Http\Requests\Mahasiswa\RevisiSemproPendaftaranRequest;
use App\Http\Requests\Mahasiswa\StoreSemproPendaftaranRequest;
use App\Models\Sempro;
use App\Models\SemproDokumen;
use App\Services\SemproPendaftaranService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;

class SemproPendaftaranMahasiswaController extends Controller
{
    public function __construct(
        private readonly SemproPendaftaranService $service
    ) {
    }

    /**
     * [MAHASISWA] Mengambil status kelayakan Sempro, pembimbing aktif, definisi 9 berkas,
     * pendaftaran aktif, dan riwayat pendaftaran.
     */
    public function index(Request $request): JsonResponse
    {
        Gate::authorize('viewAny', Sempro::class);

        try {
            $data = $this->service->getStatusMahasiswa($request->user());

            return response()->json([
                'status' => 'success',
                'data'   => $data,
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [MAHASISWA] Mengajukan pendaftaran Sempro baru disertai 9 berkas wajib di storage privat.
     */
    public function store(StoreSemproPendaftaranRequest $request): JsonResponse
    {
        Gate::authorize('create', Sempro::class);

        $filesBySlot = $this->extractFilesBySlot($request);

        try {
            $sempro = $this->service->ajukanPendaftaran(
                $request->user(),
                $request->validated(),
                $filesBySlot
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Pendaftaran Seminar Proposal beserta 9 dokumen wajib berhasil diajukan dan menunggu verifikasi Administrator.',
                'data'    => $sempro,
            ], 201);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [MAHASISWA] Mengirim ulang dokumen perbaikan setelah Admin mengembalikan pengajuan untuk revisi.
     */
    public function revisi(RevisiSemproPendaftaranRequest $request, int|string $id): JsonResponse
    {
        $sempro = Sempro::with('skripsi')->findOrFail($id);
        Gate::authorize('submitRevisi', $sempro);

        $filesBySlot = $this->extractFilesBySlot($request);

        try {
            $updated = $this->service->kirimRevisi(
                $request->user(),
                $sempro->id_sempro,
                $request->validated(),
                $filesBySlot
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Dokumen revisi berhasil dikirim ulang dan sedang menunggu verifikasi ulang Administrator.',
                'data'    => $updated,
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [MAHASISWA] Mengunduh atau mempratinjau dokumen Sempro milik sendiri dari storage privat.
     */
    public function downloadDokumen(
        Request $request,
        int|string $id,
        int|string $dokumenId
    ): BinaryFileResponse|StreamedResponse {
        $sempro = Sempro::with('skripsi')->findOrFail($id);
        Gate::authorize('view', $sempro);

        $dokumen = SemproDokumen::where('sempro_id', $sempro->id_sempro)
            ->findOrFail($dokumenId);

        if (!Storage::disk('local')->exists($dokumen->file_path)) {
            abort(404, 'Berkas fisik dokumen Sempro tidak ditemukan di penyimpanan privat.');
        }

        $safeSlot = preg_replace('/[^A-Za-z0-9_\-]/', '_', $dokumen->slot_kode);
        $ext = preg_replace('/[^A-Za-z0-9]/', '', $dokumen->file_ext) ?: 'pdf';
        $downloadName = "Sempro_{$safeSlot}_v{$dokumen->versi_ke}.{$ext}";

        if ($request->boolean('inline') && $ext === 'pdf') {
            return response()->file(Storage::disk('local')->path($dokumen->file_path), [
                'Content-Type'           => 'application/pdf',
                'Content-Disposition'    => 'inline; filename="' . $downloadName . '"',
                'X-Content-Type-Options' => 'nosniff',
            ]);
        }

        return Storage::disk('local')->download($dokumen->file_path, $downloadName, [
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    /**
     * [MAHASISWA] Menyediakan pratinjau aman isi dokumen DOCX milik sendiri dari storage privat.
     */
    public function previewDokumen(int|string $id, int|string $dokumenId): JsonResponse
    {
        $sempro = Sempro::with('skripsi')->findOrFail($id);
        Gate::authorize('view', $sempro);

        $dokumen = SemproDokumen::where('sempro_id', $sempro->id_sempro)
            ->findOrFail($dokumenId);

        try {
            return response()->json([
                'status' => 'success',
                'data'   => $this->service->buildDocxPreviewPayload($dokumen),
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * @return array<string, \Illuminate\Http\UploadedFile>
     */
    private function extractFilesBySlot(Request $request): array
    {
        $files = [];
        foreach (SemproDokumen::requiredSlotKeys() as $slotKode) {
            $field = SemproDokumen::slotFieldName($slotKode);
            if ($request->hasFile($field)) {
                $files[$slotKode] = $request->file($field);
            }
        }

        return $files;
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

