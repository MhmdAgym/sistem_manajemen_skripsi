<?php

namespace App\Http\Controllers\Admin;

use App\Constants\AcademicConstant;
use App\Http\Controllers\Controller;
use App\Http\Requests\Admin\ReviewSemproPendaftaranRequest;
use App\Http\Requests\Admin\UpdateHasilSemproRequest;
use App\Http\Requests\Admin\UpdateJadwalPengujiSemproRequest;
use App\Http\Requests\Admin\VerifySemproDokumenRequest;
use App\Models\Sempro;
use App\Models\SemproBeritaAcara;
use App\Models\SemproDokumen;
use App\Services\SemproPelaksanaanService;
use App\Services\SemproPendaftaranService;
use App\Services\SemproTemplateDocxService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;

class SemproAdminController extends Controller
{
    public function __construct(
        private readonly SemproPendaftaranService $service,
        private readonly ?SemproPelaksanaanService $pelaksanaanService = null,
        private readonly ?SemproTemplateDocxService $docxTemplateService = null
    ) {
    }

    private function resolvePelaksanaanService(): SemproPelaksanaanService
    {
        return $this->pelaksanaanService ?? app(SemproPelaksanaanService::class);
    }

    private function resolveDocxTemplateService(): SemproTemplateDocxService
    {
        return $this->docxTemplateService ?? app(SemproTemplateDocxService::class);
    }

    /**
     * [ADMIN] Menampilkan antrean pendaftaran Sempro beserta filter status dan pencarian.
     */
    public function index(Request $request): JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        $query = Sempro::with(SemproPendaftaranService::RELATIONS_DETAIL);

        if ($request->filled('status')) {
            $status = (string) $request->query('status');
            $allowedStatuses = [
                Sempro::STATUS_MENUNGGU_VERIFIKASI,
                Sempro::STATUS_REVISI_BERKAS,
                Sempro::STATUS_BERKAS_DISETUJUI,
                Sempro::STATUS_TERJADWAL,
                Sempro::STATUS_DITOLAK,
                Sempro::STATUS_SELESAI,
            ];
            if (in_array($status, $allowedStatuses, true)) {
                $query->where('status_pendaftaran', $status);
            }
        }

        if ($request->filled('fakultas')) {
            $fakultas = AcademicConstant::normalizeFakultas((string) $request->query('fakultas'));
            if ($fakultas !== null) {
                $query->whereHas('skripsi.mahasiswa', function ($m) use ($fakultas) {
                    $m->where('fakultas', $fakultas);
                });
            }
        }

        if ($request->filled('prodi')) {
            $prodi = trim((string) $request->query('prodi'));
            if ($prodi !== '') {
                $query->whereHas('skripsi.mahasiswa', function ($m) use ($prodi) {
                    $m->where('prodi', $prodi);
                });
            }
        }

        if ($request->filled('search')) {
            $search = '%' . trim((string) $request->query('search')) . '%';
            $query->where(function ($q) use ($search) {
                $q->whereHas('skripsi', function ($s) use ($search) {
                    $s->where('judul', 'like', $search)
                        ->orWhereHas('mahasiswa', function ($m) use ($search) {
                            $m->where('nama_mahasiswa', 'like', $search)
                                ->orWhere('NIM', 'like', $search)
                                ->orWhere('prodi', 'like', $search)
                                ->orWhere('fakultas', 'like', $search);
                        });
                });
            });
        }

        $items = $query->orderByDesc('id_sempro')->get();

        // Lengkapi ringkasan pembimbing aktif untuk setiap item
        $items->each(function (Sempro $sempro): void {
            $sempro->setAttribute(
                'pembimbing_proposal',
                $this->service->resolveActiveProposalAdvisors((int) $sempro->id_skripsi)
            );
        });

        return response()->json([
            'status' => 'success',
            'data'   => [
                'items'                  => $items,
                'dosen_options'          => $this->service->listDosenOptions(),
                'slot_dokumen_definisi'  => SemproDokumen::slotDefinitionsList(),
                'fakultas_prodi_options' => AcademicConstant::FAKULTAS_PRODI,
            ],
        ]);
    }

    /**
     * [ADMIN] Detail satu pendaftaran Sempro beserta status kelayakan, pembimbing, 9 dokumen, dan riwayat log.
     */
    public function show(Request $request, int|string $id): JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        $sempro = Sempro::with(SemproPendaftaranService::RELATIONS_DETAIL)->findOrFail($id);
        $pembimbingProposal = $this->service->resolveActiveProposalAdvisors((int) $sempro->id_skripsi);
        $judulDisetujui = $sempro->skripsi?->status_judul === 'disetujui';
        $hasPembimbingAktif = $pembimbingProposal->isNotEmpty();

        return response()->json([
            'status' => 'success',
            'data'   => [
                'sempro'              => $sempro,
                'pembimbing_proposal' => $pembimbingProposal,
                'kelayakan_akademik'  => [
                    'judul_disetujui'           => $judulDisetujui,
                    'pembimbing_proposal_aktif' => $hasPembimbingAktif,
                    'layak'                     => $judulDisetujui && $hasPembimbingAktif,
                ],
                'slot_dokumen_definisi' => SemproDokumen::slotDefinitionsList(),
            ],
        ]);
    }

    /**
     * [ADMIN] Menyimpan hasil pemeriksaan per dokumen (TERVERIFIKASI / PERLU_PERBAIKAN / DITOLAK).
     */
    public function verifikasiDokumen(VerifySemproDokumenRequest $request, int|string $id): JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        try {
            $updated = $this->service->verifikasiDokumenAdmin(
                $request->user(),
                $id,
                $request->validated()['items']
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Hasil pemeriksaan dokumen Sempro berhasil disimpan.',
                'data'    => $updated,
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [ADMIN] Memproses keputusan pendaftaran: minta revisi, tolak, atau setujui & jadwalkan + penguji 1/2.
     */
    public function keputusan(ReviewSemproPendaftaranRequest $request, int|string $id): JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        try {
            $validated = $request->validated();
            $updated = $this->service->prosesKeputusanAdmin($request->user(), $id, $validated);

            $message = match ($validated['aksi']) {
                'MINTA_REVISI'          => 'Pengajuan Sempro dikembalikan kepada mahasiswa untuk perbaikan dokumen.',
                'TOLAK'                 => 'Pendaftaran Seminar Proposal ditolak.',
                'SETUJUI_BERKAS'        => 'Seluruh dokumen persyaratan Sempro disetujui dan siap dijadwalkan pada halaman Penjadwalan & Penguji.',
                'SETUJUI_DAN_JADWALKAN' => 'Berkas disetujui, jadwal Sempro dan Dosen Penguji 1 & 2 berhasil ditetapkan.',
            };

            return response()->json([
                'status'  => 'success',
                'message' => $message,
                'data'    => $updated,
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [ADMIN] Memperbarui jadwal dan/atau penguji Sempro khusus saat berstatus TERJADWAL.
     */
    public function perbaruiJadwalDanPenguji(
        UpdateJadwalPengujiSemproRequest $request,
        int|string $id
    ): JsonResponse {
        Gate::authorize('adminAction', Sempro::class);

        try {
            $updated = $this->service->perbaruiJadwalDanPengujiAdmin(
                $request->user(),
                $id,
                $request->validated()
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Jadwal dan Dosen Penguji Sempro berhasil diperbarui.',
                'data'    => $updated,
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [ADMIN] Memperbarui hasil akhir Sempro (lulus / tidak lulus) serta menjaga arsip otomatis B-CHAT.
     */
    public function hasil(UpdateHasilSemproRequest $request, int|string $id): JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        try {
            $updated = $this->service->perbaruiHasilAdmin($request->user(), $id, $request->validated());

            return response()->json([
                'status'  => 'success',
                'message' => 'Hasil akhir Seminar Proposal berhasil diperbarui.',
                'data'    => $updated,
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [ADMIN] Mengunduh atau mempratinjau dokumen syarat Sempro dari storage privat.
     */
    public function downloadDokumen(
        Request $request,
        int|string $id,
        int|string $dokumenId
    ): BinaryFileResponse|StreamedResponse {
        Gate::authorize('adminAction', Sempro::class);

        $sempro = Sempro::findOrFail($id);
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
     * [ADMIN] Menyediakan pratinjau aman isi dokumen DOCX mahasiswa dari storage privat.
     */
    public function previewDokumen(int|string $id, int|string $dokumenId): JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        $sempro = Sempro::findOrFail($id);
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
     * [ADMIN] Menampilkan daftar antrean & arsip Berita Acara Ujian Seminar Proposal.
     */
    public function beritaAcaraIndex(Request $request): JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        $data = $this->resolvePelaksanaanService()->listBeritaAcaraAdmin([
            'status_berita_acara' => $request->query('status_berita_acara'),
            'fakultas'            => $request->query('fakultas'),
            'prodi'               => $request->query('prodi'),
            'search'              => $request->query('search'),
        ]);

        return response()->json([
            'status' => 'success',
            'data'   => $data,
        ]);
    }

    /**
     * [ADMIN] Mengambil detail lengkap pelaksanaan Sempro (penilaian semua penilai, notulen, berita acara) untuk pratinjau cetak & pengesahan.
     */
    public function pelaksanaanShow(int|string $id): JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        try {
            return response()->json([
                'status' => 'success',
                'data'   => $this->resolvePelaksanaanService()->getPelaksanaanForAdmin($id),
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [ADMIN] Mengunduh berkas DOCX resmi UNUHA yang terisi otomatis dari pelaksanaan Sempro (TTD tetap kosong).
     */
    public function downloadDokumenPelaksanaanDocx(int|string $id, string $jenis): BinaryFileResponse|JsonResponse
    {
        Gate::authorize('adminAction', Sempro::class);

        if (!in_array($jenis, SemproTemplateDocxService::VALID_TYPES, true)) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Jenis dokumen pelaksanaan tidak valid.',
            ], 422);
        }

        $pelaksanaanService = $this->resolvePelaksanaanService();
        $sempro = $pelaksanaanService->loadSemproPelaksanaan($id);

        if (!in_array($sempro->status_pendaftaran, [Sempro::STATUS_TERJADWAL, Sempro::STATUS_SELESAI], true)) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Dokumen pelaksanaan hanya tersedia untuk Sempro berstatus TERJADWAL atau SELESAI.',
            ], 409);
        }

        if ($jenis === 'penilaian') {
            $mandatory = $pelaksanaanService->resolveMandatoryAssessors($sempro);
            $submittedIds = $sempro->penilaian->whereNotNull('submitted_at')->pluck('dosen_id')->all();
            if ($mandatory->whereIn('dosen_id', $submittedIds)->count() < $mandatory->count()) {
                return response()->json([
                    'status'  => 'error',
                    'message' => 'Lembar Penilaian DOCX hanya dapat diunduh setelah seluruh penilai mengirim nilai.',
                ], 409);
            }
        } else {
            $ba = $sempro->beritaAcara;
            if (!$ba || !in_array($ba->status_berita_acara, [
                SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI,
                SemproBeritaAcara::STATUS_DISAHKAN_ADMIN,
            ], true)) {
                return response()->json([
                    'status'  => 'error',
                    'message' => 'Dokumen DOCX hanya dapat diunduh setelah Berita Acara difinalisasi Penguji 1.',
                ], 409);
            }
        }

        $prodi = $sempro->skripsi?->mahasiswa?->prodi;
        $kaprodiAktif = $pelaksanaanService->resolveActiveKaprodi($prodi);
        $pembimbingAktif = $this->service->resolveActiveProposalAdvisors((int) $sempro->id_skripsi);

        $tempPath = $this->resolveDocxTemplateService()->generatePopulatedDocx(
            $sempro,
            $jenis,
            $kaprodiAktif,
            $pembimbingAktif
        );

        $nimSafe = preg_replace('/[^A-Za-z0-9_\-]/', '_', (string) ($sempro->skripsi?->mahasiswa?->NIM ?: $sempro->id_sempro));
        $jenisSafe = strtoupper(str_replace('-', '_', $jenis));
        $filename = "UNUHA_SEMPRO_{$jenisSafe}_{$nimSafe}.docx";

        return response()->download($tempPath, $filename, [
            'Content-Type'           => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'X-Content-Type-Options' => 'nosniff',
        ])->deleteFileAfterSend(true);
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

