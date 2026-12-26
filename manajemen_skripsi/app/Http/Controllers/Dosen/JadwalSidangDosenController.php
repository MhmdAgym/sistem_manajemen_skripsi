<?php

namespace App\Http\Controllers\Dosen;

use App\Http\Controllers\Controller;
use App\Http\Requests\Dosen\FinalisasiBeritaAcaraSemproRequest;
use App\Http\Requests\Dosen\StoreSemproNotulenRequest;
use App\Http\Requests\Dosen\StoreSemproPenilaianRequest;
use App\Models\Dosen;
use App\Models\DosenPembimbing;
use App\Models\PengujiSempro;
use App\Models\PenugasanPembimbing;
use App\Models\Sempro;
use App\Models\SemproDokumen;
use App\Models\UjianSkripsi;
use App\Models\User;
use App\Services\SemproPelaksanaanService;
use App\Services\SemproPendaftaranService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;

class JadwalSidangDosenController extends Controller
{
    public function __construct(
        private readonly SemproPendaftaranService $semproService,
        private readonly ?SemproPelaksanaanService $pelaksanaanService = null
    ) {
    }

    private function resolvePelaksanaanService(): SemproPelaksanaanService
    {
        return $this->pelaksanaanService ?? app(SemproPelaksanaanService::class);
    }

    /**
     * [DOSEN] Mengambil daftar jadwal Seminar Proposal & Ujian Skripsi (baik sebagai Penguji maupun Pembimbing),
     * beserta daftar mahasiswa bimbingan aktif untuk halaman Dosen & Penguji.
     */
    public function index(Request $request): JsonResponse
    {
        $dosen = $this->resolveDosenOrFail($request->user());
        $supervisedSkripsiIds = $this->resolveActiveSupervisedSkripsiIds($dosen);

        // 1. Jadwal Sempro sebagai Penguji (TERJADWAL / SELESAI)
        $semproPengujiRecords = Sempro::with([
            'skripsi.mahasiswa',
            'skripsi.penugasanPembimbingAktif.dosen',
            'pengujiSempro.dosen',
            'penilaian',
            'notulen',
            'beritaAcara',
            'dokumenTerkini' => fn ($q) => $q->where('slot_kode', SemproDokumen::SLOT_PROPOSAL),
        ])
            ->whereHas('pengujiSempro', fn ($q) => $q->where('id_dosen', $dosen->id_dosen))
            ->whereIn('status_pendaftaran', [Sempro::STATUS_TERJADWAL, Sempro::STATUS_SELESAI])
            ->orderByRaw("CASE WHEN status_pendaftaran = 'TERJADWAL' THEN 0 ELSE 1 END")
            ->orderBy('tanggal_sempro', 'asc')
            ->orderByDesc('id_sempro')
            ->get();

        $semproPenguji = $semproPengujiRecords
            ->map(function (Sempro $sempro) use ($dosen) {
                $myPenguji = $sempro->pengujiSempro->firstWhere('id_dosen', $dosen->id_dosen);
                $peranLabel = $myPenguji?->peran === 'penguji 1' ? 'Penguji 1' : 'Penguji 2';

                return $this->formatSemproScheduleItem($sempro, $peranLabel, (int) $dosen->id_dosen);
            })
            ->values();

        // 2. Jadwal Sempro mahasiswa bimbingan (BERKAS_DISETUJUI / TERJADWAL / SELESAI)
        $semproBimbingan = collect();
        if (!empty($supervisedSkripsiIds)) {
            $semproBimbinganRecords = Sempro::with([
                'skripsi.mahasiswa',
                'skripsi.penugasanPembimbingAktif.dosen',
                'pengujiSempro.dosen',
                'penilaian',
                'notulen',
                'beritaAcara',
                'dokumenTerkini' => fn ($q) => $q->where('slot_kode', SemproDokumen::SLOT_PROPOSAL),
            ])
                ->whereIn('id_skripsi', $supervisedSkripsiIds)
                ->whereIn('status_pendaftaran', [
                    Sempro::STATUS_BERKAS_DISETUJUI,
                    Sempro::STATUS_TERJADWAL,
                    Sempro::STATUS_SELESAI,
                ])
                ->orderByRaw("CASE WHEN status_pendaftaran = 'TERJADWAL' THEN 0 WHEN status_pendaftaran = 'BERKAS_DISETUJUI' THEN 1 ELSE 2 END")
                ->orderBy('tanggal_sempro', 'asc')
                ->orderByDesc('id_sempro')
                ->get();

            $semproBimbingan = $semproBimbinganRecords
                ->map(function (Sempro $sempro) use ($dosen) {
                    $assignment = $sempro->skripsi?->penugasanPembimbingAktif?->firstWhere('dosen_id', $dosen->id_dosen);
                    $peranLabel = $assignment
                        ? ('Pembimbing ' . $assignment->pembimbing_ke . ' (' . ucfirst((string) $assignment->tahap) . ')')
                        : 'Pembimbing';

                    return $this->formatSemproScheduleItem($sempro, $peranLabel, (int) $dosen->id_dosen);
                })
                ->values();
        }

        // 3. Jadwal Ujian Skripsi (Penguji & Pembimbing)
        $ujianPenguji = collect();
        $ujianBimbingan = collect();

        if (Schema::hasTable('ujian_skripsi') && Schema::hasTable('dosen_penguji_skripsi')) {
            $ujianPengujiRecords = UjianSkripsi::with([
                'sempro.skripsi.mahasiswa',
                'sempro.skripsi.penugasanPembimbingAktif.dosen',
                'dosenPengujiSkripsi.dosen',
            ])
                ->whereHas('dosenPengujiSkripsi', fn ($q) => $q->where('id_dosen', $dosen->id_dosen))
                ->orderBy('tanggal_ujian', 'asc')
                ->orderByDesc('id_ujian_skripsi')
                ->get();

            $ujianPenguji = $ujianPengujiRecords
                ->map(function (UjianSkripsi $ujian) use ($dosen) {
                    $myRole = $ujian->dosenPengujiSkripsi->firstWhere('id_dosen', $dosen->id_dosen);
                    $peranLabel = $myRole?->peran === 'ketua' ? 'Ketua Penguji' : 'Anggota Penguji';

                    return $this->formatUjianScheduleItem($ujian, $peranLabel);
                })
                ->values();

            if (!empty($supervisedSkripsiIds)) {
                $ujianBimbinganRecords = UjianSkripsi::with([
                    'sempro.skripsi.mahasiswa',
                    'sempro.skripsi.penugasanPembimbingAktif.dosen',
                    'dosenPengujiSkripsi.dosen',
                ])
                    ->whereHas('sempro', fn ($q) => $q->whereIn('id_skripsi', $supervisedSkripsiIds))
                    ->orderBy('tanggal_ujian', 'asc')
                    ->orderByDesc('id_ujian_skripsi')
                    ->get();

                $ujianBimbingan = $ujianBimbinganRecords
                    ->map(function (UjianSkripsi $ujian) use ($dosen) {
                        $assignment = $ujian->sempro?->skripsi?->penugasanPembimbingAktif?->firstWhere('dosen_id', $dosen->id_dosen);
                        $peranLabel = $assignment
                            ? ('Pembimbing ' . $assignment->pembimbing_ke . ' (' . ucfirst((string) $assignment->tahap) . ')')
                            : 'Pembimbing';

                        return $this->formatUjianScheduleItem($ujian, $peranLabel);
                    })
                    ->values();
            }
        }

        // 4. Daftar mahasiswa bimbingan aktif (untuk Dashboard Dosen & Pembimbing Skripsi)
        $latestSemproBySkripsi = !empty($supervisedSkripsiIds)
            ? Sempro::whereIn('id_skripsi', $supervisedSkripsiIds)
                ->orderByDesc('id_sempro')
                ->get()
                ->unique('id_skripsi')
                ->keyBy('id_skripsi')
            : collect();

        $activeAssignments = PenugasanPembimbing::with(['skripsi.mahasiswa'])
            ->where('dosen_id', $dosen->id_dosen)
            ->where('status_penugasan', 'AKTIF')
            ->orderByDesc('tanggal_mulai')
            ->orderByDesc('id')
            ->get();

        $bimbinganAktif = $activeAssignments->map(function (PenugasanPembimbing $p) use ($latestSemproBySkripsi) {
            $mhs = $p->skripsi?->mahasiswa;
            /** @var Sempro|null $latestSempro */
            $latestSempro = $latestSemproBySkripsi->get($p->skripsi_id);

            return [
                'penugasan_id'       => $p->id,
                'skripsi_id'         => $p->skripsi_id,
                'tahap'              => $p->tahap,
                'pembimbing_ke'      => $p->pembimbing_ke,
                'tanggal_mulai'      => $p->tanggal_mulai,
                'judul'              => $p->skripsi?->judul,
                'status_judul'       => $p->skripsi?->status_judul,
                'mahasiswa'          => $mhs ? [
                    'id_mahasiswa'   => $mhs->id_mahasiswa,
                    'user_id'        => $mhs->user_id,
                    'NIM'            => $mhs->NIM,
                    'nama_mahasiswa' => $mhs->nama_mahasiswa,
                    'prodi'          => $mhs->prodi,
                    'fakultas'       => $mhs->fakultas,
                ] : null,
                'sempro_terbaru'     => $latestSempro ? [
                    'id_sempro'          => $latestSempro->id_sempro,
                    'status_pendaftaran' => $latestSempro->status_pendaftaran,
                    'status_sempro'      => $latestSempro->status_sempro,
                    'tanggal_sempro'     => $latestSempro->tanggal_sempro,
                    'waktu_sempro'       => $latestSempro->waktu_sempro,
                    'ruangan'            => $latestSempro->ruangan,
                ] : null,
            ];
        })->values();

        return response()->json([
            'status' => 'success',
            'data'   => [
                'dosen' => [
                    'id_dosen'   => $dosen->id_dosen,
                    'nama_dosen' => $dosen->nama_dosen,
                    'NIDN'       => $dosen->NIDN,
                ],
                'sempro_penguji'   => $semproPenguji,
                'sempro_bimbingan' => $semproBimbingan,
                'ujian_penguji'    => $ujianPenguji,
                'ujian_bimbingan'  => $ujianBimbingan,
                'bimbingan_aktif'  => $bimbinganAktif,
                'ringkasan'        => [
                    'bimbingan_aktif_count'        => $bimbinganAktif->count(),
                    'sempro_penguji_terjadwal'     => $semproPenguji->where('status_pendaftaran', Sempro::STATUS_TERJADWAL)->count(),
                    'sempro_penguji_total'         => $semproPenguji->count(),
                    'ujian_penguji_total'          => $ujianPenguji->count(),
                    'sempro_bimbingan_terjadwal'   => $semproBimbingan->where('status_pendaftaran', Sempro::STATUS_TERJADWAL)->count(),
                    'ujian_bimbingan_total'        => $ujianBimbingan->count(),
                ],
            ],
        ]);
    }

    /**
     * [DOSEN] Mengunduh / mempratinjau Naskah Proposal mahasiswa khusus bagi Penguji terkait atau Pembimbing aktif.
     */
    public function downloadProposal(
        Request $request,
        int|string $id
    ): BinaryFileResponse|StreamedResponse|JsonResponse {
        $dosen = $this->resolveDosenOrFail($request->user());
        $sempro = Sempro::findOrFail($id);

        if (!$this->canAccessSemproProposal($dosen, $sempro)) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Anda tidak memiliki izin mengakses naskah proposal untuk seminar proposal ini.',
            ], 403);
        }

        $dokumen = SemproDokumen::where('sempro_id', $sempro->id_sempro)
            ->where('slot_kode', SemproDokumen::SLOT_PROPOSAL)
            ->where('is_terkini', true)
            ->firstOrFail();

        if (!Storage::disk('local')->exists($dokumen->file_path)) {
            abort(404, 'Berkas fisik naskah proposal tidak ditemukan.');
        }

        $ext = preg_replace('/[^A-Za-z0-9]/', '', (string) $dokumen->file_ext) ?: 'pdf';
        $downloadName = "Proposal_Sempro_{$sempro->id_sempro}_v{$dokumen->versi_ke}.{$ext}";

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
     * [DOSEN] Pratinjau aman DOCX Naskah Proposal bagi Penguji terkait atau Pembimbing aktif.
     */
    public function previewProposal(Request $request, int|string $id): JsonResponse
    {
        $dosen = $this->resolveDosenOrFail($request->user());
        $sempro = Sempro::findOrFail($id);

        if (!$this->canAccessSemproProposal($dosen, $sempro)) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Anda tidak memiliki izin mempratinjau naskah proposal untuk seminar proposal ini.',
            ], 403);
        }

        $dokumen = SemproDokumen::where('sempro_id', $sempro->id_sempro)
            ->where('slot_kode', SemproDokumen::SLOT_PROPOSAL)
            ->where('is_terkini', true)
            ->firstOrFail();

        try {
            return response()->json([
                'status' => 'success',
                'data'   => $this->semproService->buildDocxPreviewPayload($dokumen),
            ]);
        } catch (\DomainException $e) {
            $code = in_array($e->getCode(), [403, 404, 409, 422], true) ? $e->getCode() : 422;

            return response()->json([
                'status'  => 'error',
                'message' => $e->getMessage(),
            ], $code);
        }
    }

    private function resolveDosenOrFail(User $user): Dosen
    {
        $dosen = $user->dosen ?? Dosen::where('user_id', $user->id)->first();
        if (!$dosen) {
            abort(404, 'Profil dosen tidak ditemukan untuk akun ini.');
        }

        return $dosen;
    }

    /**
     * @return array<int, int>
     */
    private function resolveActiveSupervisedSkripsiIds(Dosen $dosen): array
    {
        $ids = PenugasanPembimbing::where('dosen_id', $dosen->id_dosen)
            ->where('status_penugasan', 'AKTIF')
            ->pluck('skripsi_id')
            ->all();

        if (Schema::hasTable('dosen_pembimbing')) {
            $legacyIds = DosenPembimbing::where('id_dosen', $dosen->id_dosen)
                ->pluck('id_skripsi')
                ->all();
            $ids = array_merge($ids, $legacyIds);
        }

        return array_values(array_unique(array_map('intval', $ids)));
    }

    private function canAccessSemproProposal(Dosen $dosen, Sempro $sempro): bool
    {
        $isExaminer = PengujiSempro::where('id_sempro', $sempro->id_sempro)
            ->where('id_dosen', $dosen->id_dosen)
            ->exists()
            && in_array($sempro->status_pendaftaran, [Sempro::STATUS_TERJADWAL, Sempro::STATUS_SELESAI], true);

        if ($isExaminer) {
            return true;
        }

        $isAdvisor = PenugasanPembimbing::where('skripsi_id', $sempro->id_skripsi)
            ->where('dosen_id', $dosen->id_dosen)
            ->where('status_penugasan', 'AKTIF')
            ->exists();

        if ($isAdvisor) {
            return true;
        }

        if (Schema::hasTable('dosen_pembimbing')) {
            return DosenPembimbing::where('id_skripsi', $sempro->id_skripsi)
                ->where('id_dosen', $dosen->id_dosen)
                ->exists();
        }

        return false;
    }

    /**
     * [DOSEN] Menampilkan lembar pelaksanaan Sempro (Penilaian blind/rekap, Notulen, Berita Acara).
     */
    public function showPelaksanaan(Request $request, int|string $id): JsonResponse
    {
        try {
            return response()->json([
                'status' => 'success',
                'data'   => $this->resolvePelaksanaanService()->getPelaksanaanForDosen($request->user(), $id),
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [DOSEN] Menyimpan Lembar Penilaian Ujian (Penguji 1, Penguji 2, atau Pembimbing Proposal aktif).
     */
    public function simpanPenilaian(StoreSemproPenilaianRequest $request, int|string $id): JsonResponse
    {
        try {
            return response()->json([
                'status'  => 'success',
                'message' => 'Lembar Penilaian Ujian Seminar Proposal berhasil disimpan.',
                'data'    => $this->resolvePelaksanaanService()->simpanPenilaianDosen(
                    $request->user(),
                    $id,
                    $request->validated()
                ),
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [DOSEN] Menyimpan Hasil Notulen Ujian Proposal (Penguji 1 atau Pembimbing aktif).
     */
    public function simpanNotulen(StoreSemproNotulenRequest $request, int|string $id): JsonResponse
    {
        try {
            return response()->json([
                'status'  => 'success',
                'message' => 'Hasil Notulen Ujian Seminar Proposal berhasil disimpan.',
                'data'    => $this->resolvePelaksanaanService()->simpanNotulenDosen(
                    $request->user(),
                    $id,
                    $request->validated()
                ),
            ]);
        } catch (\DomainException $e) {
            return $this->domainErrorResponse($e);
        }
    }

    /**
     * [DOSEN PENGUJI 1] Memfinalisasi Berita Acara Ujian Seminar Proposal.
     */
    public function finalisasiBeritaAcara(FinalisasiBeritaAcaraSemproRequest $request, int|string $id): JsonResponse
    {
        try {
            return response()->json([
                'status'  => 'success',
                'message' => 'Berita Acara Ujian Seminar Proposal berhasil difinalisasi dan dikirim ke Administrator untuk pengesahan akhir.',
                'data'    => $this->resolvePelaksanaanService()->finalisasiBeritaAcaraPenguji1(
                    $request->user(),
                    $id,
                    $request->validated()
                ),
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

    /**
     * @return array<string, mixed>
     */
    private function formatSemproScheduleItem(Sempro $sempro, string $peranSaya, int $dosenId): array
    {
        $mhs = $sempro->skripsi?->mahasiswa;
        /** @var SemproDokumen|null $proposalDoc */
        $proposalDoc = $sempro->dokumenTerkini->firstWhere('slot_kode', SemproDokumen::SLOT_PROPOSAL);
        $pelaksanaanStatus = in_array($sempro->status_pendaftaran, [Sempro::STATUS_TERJADWAL, Sempro::STATUS_SELESAI], true)
            ? $this->resolvePelaksanaanService()->summarizeForScheduleCard($sempro, $dosenId)
            : null;

        return [
            'jenis'              => 'SEMPRO',
            'id_sempro'          => $sempro->id_sempro,
            'id_skripsi'         => $sempro->id_skripsi,
            'peran_saya'         => $peranSaya,
            'status_pendaftaran' => $sempro->status_pendaftaran,
            'status_sempro'      => $sempro->status_sempro,
            'tanggal'            => $sempro->tanggal_sempro,
            'waktu'              => $sempro->waktu_sempro,
            'ruangan'            => $sempro->ruangan,
            'judul_skripsi'      => $sempro->skripsi?->judul,
            'pelaksanaan_status' => $pelaksanaanStatus,
            'mahasiswa'          => $mhs ? [
                'id_mahasiswa'   => $mhs->id_mahasiswa,
                'user_id'        => $mhs->user_id,
                'NIM'            => $mhs->NIM,
                'nama_mahasiswa' => $mhs->nama_mahasiswa,
                'prodi'          => $mhs->prodi,
                'fakultas'       => $mhs->fakultas,
            ] : null,
            'penguji'            => $sempro->pengujiSempro->sortBy('peran')->values()->map(fn ($p) => [
                'id_dosen'   => $p->id_dosen,
                'peran'      => $p->peran,
                'nama_dosen' => $p->dosen?->nama_dosen,
                'NIDN'       => $p->dosen?->NIDN,
            ])->all(),
            'pembimbing'         => ($sempro->skripsi?->penugasanPembimbingAktif ?? collect())->sortBy('pembimbing_ke')->values()->map(fn ($p) => [
                'id_dosen'      => $p->dosen_id,
                'tahap'         => $p->tahap,
                'pembimbing_ke' => $p->pembimbing_ke,
                'nama_dosen'    => $p->dosen?->nama_dosen,
            ])->all(),
            'proposal_dokumen'   => $proposalDoc ? [
                'id'              => $proposalDoc->id,
                'file_ext'        => $proposalDoc->file_ext,
                'file_size_bytes' => $proposalDoc->file_size_bytes,
                'versi_ke'        => $proposalDoc->versi_ke,
            ] : null,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function formatUjianScheduleItem(UjianSkripsi $ujian, string $peranSaya): array
    {
        $skripsi = $ujian->sempro?->skripsi;
        $mhs = $skripsi?->mahasiswa;

        return [
            'jenis'            => 'UJIAN_SKRIPSI',
            'id_ujian_skripsi' => $ujian->id_ujian_skripsi,
            'id_sempro'        => $ujian->id_sempro,
            'id_skripsi'       => $skripsi?->id_skripsi,
            'peran_saya'       => $peranSaya,
            'status_ujian'     => $ujian->status_ujian,
            'tanggal'          => $ujian->tanggal_ujian,
            'waktu'            => null,
            'ruangan'          => null,
            'judul_skripsi'    => $skripsi?->judul,
            'mahasiswa'        => $mhs ? [
                'id_mahasiswa'   => $mhs->id_mahasiswa,
                'user_id'        => $mhs->user_id,
                'NIM'            => $mhs->NIM,
                'nama_mahasiswa' => $mhs->nama_mahasiswa,
                'prodi'          => $mhs->prodi,
                'fakultas'       => $mhs->fakultas,
            ] : null,
            'penguji'          => $ujian->dosenPengujiSkripsi->values()->map(fn ($p) => [
                'id_dosen'   => $p->id_dosen,
                'peran'      => $p->peran,
                'nama_dosen' => $p->dosen?->nama_dosen,
                'NIDN'       => $p->dosen?->NIDN,
            ])->all(),
            'pembimbing'       => ($skripsi?->penugasanPembimbingAktif ?? collect())->sortBy('pembimbing_ke')->values()->map(fn ($p) => [
                'id_dosen'      => $p->dosen_id,
                'tahap'         => $p->tahap,
                'pembimbing_ke' => $p->pembimbing_ke,
                'nama_dosen'    => $p->dosen?->nama_dosen,
            ])->all(),
        ];
    }
}
