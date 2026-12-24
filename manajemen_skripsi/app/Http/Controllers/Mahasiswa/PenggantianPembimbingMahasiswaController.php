<?php

namespace App\Http\Controllers\Mahasiswa;

use App\Http\Controllers\Controller;
use App\Http\Requests\Mahasiswa\StorePermohonanPenggantianRequest;
use App\Http\Requests\Mahasiswa\UploadSkPenggantiRequest;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\PermohonanPenggantianPembimbing;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Services\PenggantianPembimbingService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;

class PenggantianPembimbingMahasiswaController extends Controller
{
    public function __construct(
        private readonly PenggantianPembimbingService $service
    ) {
    }

    /**
     * [MAHASISWA] Mengambil status kelayakan, pembimbing aktif, dasar SK aktif, dan riwayat permohonan penggantian.
     */
    public function index(Request $request): JsonResponse
    {
        Gate::authorize('viewAny', PermohonanPenggantianPembimbing::class);

        $mahasiswa = Mahasiswa::where('user_id', $request->user()->id)->first();
        if (!$mahasiswa) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Profil mahasiswa tidak ditemukan untuk akun ini.',
            ], 404);
        }

        $skripsi = Skripsi::where('id_mahasiswa', $mahasiswa->id_mahasiswa)->first();
        $dosenOptions = Dosen::orderBy('nama_dosen', 'asc')
            ->get(['id_dosen', 'nama_dosen', 'NIDN']);

        if (!$skripsi) {
            return response()->json([
                'status' => 'success',
                'data'   => [
                    'skripsi'               => null,
                    'layak_mengajukan'      => false,
                    'alasan_ketidaklayakan' => 'Data skripsi Anda belum tersedia di sistem.',
                    'penugasan_aktif'       => [],
                    'sk_aktif'              => null,
                    'sk_terkini'            => null,
                    'permohonan_aktif'      => null,
                    'riwayat_permohonan'    => [],
                    'riwayat_penugasan'     => [],
                    'dosen_options'         => $dosenOptions,
                ],
            ]);
        }

        $penugasanAktif = PenugasanPembimbing::with(['dosen', 'skDokumen'])
            ->where('skripsi_id', $skripsi->id_skripsi)
            ->where('tahap', 'skripsi')
            ->where('status_penugasan', 'AKTIF')
            ->orderBy('pembimbing_ke', 'asc')
            ->get();

        $hasBothActive = $penugasanAktif->where('pembimbing_ke', 1)->isNotEmpty()
            && $penugasanAktif->where('pembimbing_ke', 2)->isNotEmpty();

        $riwayatPermohonan = PermohonanPenggantianPembimbing::with(PenggantianPembimbingService::RELATIONS_DETAIL)
            ->where('skripsi_id', $skripsi->id_skripsi)
            ->where('mahasiswa_id', $mahasiswa->id_mahasiswa)
            ->orderByDesc('id')
            ->get();

        $permohonanAktif = $riwayatPermohonan->first(
            fn ($item) => in_array($item->status, PermohonanPenggantianPembimbing::ACTIVE_STATUSES, true)
        );

        $layakMengajukan = $skripsi->status_judul === 'disetujui'
            && $hasBothActive
            && $permohonanAktif === null;

        $alasanKetidaklayakan = null;
        if ($skripsi->status_judul !== 'disetujui') {
            $alasanKetidaklayakan = 'Judul skripsi Anda belum berstatus disetujui.';
        } elseif (!$hasBothActive) {
            $alasanKetidaklayakan = 'Penggantian pembimbing hanya tersedia setelah kedua Pembimbing Skripsi (Pembimbing 1 dan Pembimbing 2) ditetapkan aktif.';
        } elseif ($permohonanAktif !== null) {
            $alasanKetidaklayakan = 'Anda masih memiliki permohonan penggantian pembimbing yang sedang berjalan.';
        }

        $skAktif = $penugasanAktif->first()?->skDokumen;
        $skTerkini = SkSkripsiDokumen::with(['dosen1Usulan', 'dosen2Usulan'])
            ->where('skripsi_id', $skripsi->id_skripsi)
            ->where('is_terkini', true)
            ->first();

        $riwayatPenugasan = PenugasanPembimbing::with(['dosen', 'skDokumen', 'digantikanOleh.dosen', 'logs'])
            ->where('skripsi_id', $skripsi->id_skripsi)
            ->where('tahap', 'skripsi')
            ->orderByDesc('id')
            ->get();

        return response()->json([
            'status' => 'success',
            'data'   => [
                'skripsi'               => $skripsi,
                'layak_mengajukan'      => $layakMengajukan,
                'alasan_ketidaklayakan' => $alasanKetidaklayakan,
                'penugasan_aktif'       => $penugasanAktif,
                'sk_aktif'              => $skAktif,
                'sk_terkini'            => $skTerkini,
                'permohonan_aktif'      => $permohonanAktif,
                'riwayat_permohonan'    => $riwayatPermohonan,
                'riwayat_penugasan'     => $riwayatPenugasan,
                'dosen_options'         => $dosenOptions,
            ],
        ]);
    }

    /**
     * [MAHASISWA] Mengajukan permohonan penggantian pembimbing.
     */
    public function store(StorePermohonanPenggantianRequest $request): JsonResponse
    {
        Gate::authorize('create', PermohonanPenggantianPembimbing::class);

        try {
            $permohonan = $this->service->ajukanPermohonan($request->user(), $request->validated());

            return response()->json([
                'status'  => 'success',
                'message' => 'Permohonan penggantian pembimbing berhasil diajukan dan sedang menunggu tinjauan Administrator.',
                'data'    => $permohonan->fresh(PenggantianPembimbingService::RELATIONS_DETAIL),
            ], 201);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [MAHASISWA] Mengunggah SK pengganti setelah permohonan disetujui Administrator.
     */
    public function unggahSk(UploadSkPenggantiRequest $request, int|string $id): JsonResponse
    {
        $permohonan = PermohonanPenggantianPembimbing::findOrFail($id);
        Gate::authorize('uploadSk', $permohonan);

        try {
            $updated = $this->service->unggahSkPengganti(
                $request->user(),
                $id,
                $request->validated(),
                $request->file('file_sk')
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'SK pengganti berhasil diunggah dan sedang menunggu validasi serta pemrosesan Administrator.',
                'data'    => $updated->fresh(PenggantianPembimbingService::RELATIONS_DETAIL),
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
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

