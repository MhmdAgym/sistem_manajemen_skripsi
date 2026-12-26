<?php

namespace App\Http\Controllers\Mahasiswa;

use App\Http\Controllers\Controller;
use App\Http\Requests\Mahasiswa\StoreSkDokumenMahasiswaRequest;
use App\Http\Requests\Mahasiswa\UpdateSkDokumenMahasiswaRequest;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Sempro;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Models\User;
use App\Services\AcademicNotificationDispatcher;
use App\Services\SkSkripsiTemplateService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use InvalidArgumentException;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;

class SkSkripsiDokumenMahasiswaController extends Controller
{
    /**
     * [MAHASISWA] Memeriksa kelayakan akademik pengajuan Pembimbing Skripsi (Pasca-Sempro),
     * ringkasan pembimbing aktif, status SK terkini, dan daftar template resmi yang dapat diunduh.
     */
    public function statusKelayakan(Request $request, SkSkripsiTemplateService $templateService): JsonResponse
    {
        Gate::authorize('viewAny', SkSkripsiDokumen::class);

        $mahasiswa = $this->resolveMahasiswaOrFail($request->user());
        if ($mahasiswa instanceof JsonResponse) {
            return $mahasiswa;
        }

        $skripsi = Skripsi::where('id_mahasiswa', $mahasiswa->id_mahasiswa)->first();
        if (!$skripsi) {
            return response()->json([
                'status' => 'success',
                'data'   => [
                    'layak_mengajukan'      => false,
                    'alasan_ketidaklayakan' => 'Data skripsi Anda belum tersedia di sistem. Hubungi Administrator.',
                    'checklist'             => [
                        'judul_disetujui'               => false,
                        'sempro_lulus'                  => false,
                        'belum_punya_sk_aktif'          => false,
                        'belum_punya_penugasan_skripsi' => false,
                    ],
                    'skripsi'               => null,
                    'sempro_terbaru'        => null,
                    'pembimbing_proposal'   => null,
                    'pembimbing_skripsi'    => [],
                    'dokumen_terkini'       => null,
                    'template_tersedia'     => $templateService->availableTemplates(),
                ],
            ]);
        }

        $judulDisetujui = $skripsi->status_judul === 'disetujui';
        $semproTerbaru = Sempro::where('id_skripsi', $skripsi->id_skripsi)
            ->orderByDesc('id_sempro')
            ->first(['id_sempro', 'status_pendaftaran', 'status_sempro', 'tanggal_sempro', 'selesai_at']);

        $semproLulus = $this->hasPassedSempro((int) $skripsi->id_skripsi);

        $pembimbingProposal = PenugasanPembimbing::with('dosen')
            ->where('skripsi_id', $skripsi->id_skripsi)
            ->where('tahap', 'proposal')
            ->orderByRaw("CASE WHEN status_penugasan = 'AKTIF' THEN 0 ELSE 1 END")
            ->orderByDesc('id')
            ->first();

        $pembimbingSkripsiAktif = PenugasanPembimbing::with(['dosen', 'bchatRoom'])
            ->where('skripsi_id', $skripsi->id_skripsi)
            ->where('tahap', 'skripsi')
            ->where('status_penugasan', 'AKTIF')
            ->orderBy('pembimbing_ke', 'asc')
            ->get();

        $dokumenTerkini = SkSkripsiDokumen::with(['dosen1Usulan', 'dosen2Usulan', 'admin', 'indukDokumen'])
            ->where('skripsi_id', $skripsi->id_skripsi)
            ->where('is_terkini', true)
            ->first();

        $hasVerifiedSk = SkSkripsiDokumen::where('skripsi_id', $skripsi->id_skripsi)
            ->where('status_dokumen', 'TERVERIFIKASI')
            ->exists();
        $hasPendingSk = SkSkripsiDokumen::where('skripsi_id', $skripsi->id_skripsi)
            ->where('status_dokumen', 'MENUNGGU_PEMERIKSAAN')
            ->exists();

        $belumPunyaSkAktif = !$hasVerifiedSk && !$hasPendingSk;
        $belumPunyaPenugasanSkripsi = $pembimbingSkripsiAktif->isEmpty();

        $alasanKetidaklayakan = null;
        if (!$judulDisetujui) {
            $alasanKetidaklayakan = 'Judul skripsi Anda belum berstatus disetujui oleh Program Studi.';
        } elseif (!$semproLulus) {
            $alasanKetidaklayakan = 'Anda hanya dapat mengajukan Dosen Pembimbing Skripsi setelah dinyatakan LULUS Seminar Proposal dan disahkan oleh Administrator.';
        } elseif (!$belumPunyaPenugasanSkripsi) {
            $alasanKetidaklayakan = 'Dosen Pembimbing Skripsi Anda telah ditetapkan aktif.';
        } elseif ($hasVerifiedSk) {
            $alasanKetidaklayakan = 'Dokumen SK Pembimbing Skripsi Anda telah terverifikasi.';
        } elseif ($hasPendingSk) {
            $alasanKetidaklayakan = 'Berkas SK Pembimbing Skripsi Anda sedang menunggu verifikasi Administrator.';
        }

        $layakMengajukan = $judulDisetujui
            && $semproLulus
            && $belumPunyaSkAktif
            && $belumPunyaPenugasanSkripsi
            && ($dokumenTerkini?->status_dokumen !== 'PERLU_PERBAIKAN');

        return response()->json([
            'status' => 'success',
            'data'   => [
                'layak_mengajukan'      => $layakMengajukan,
                'dapat_unduh_template'  => $judulDisetujui && $semproLulus,
                'alasan_ketidaklayakan' => $alasanKetidaklayakan,
                'checklist'             => [
                    'judul_disetujui'               => $judulDisetujui,
                    'sempro_lulus'                  => $semproLulus,
                    'belum_punya_sk_aktif'          => $belumPunyaSkAktif,
                    'belum_punya_penugasan_skripsi' => $belumPunyaPenugasanSkripsi,
                ],
                'skripsi'               => [
                    'id_skripsi'   => $skripsi->id_skripsi,
                    'judul'        => $skripsi->judul,
                    'status_judul' => $skripsi->status_judul,
                ],
                'sempro_terbaru'        => $semproTerbaru,
                'pembimbing_proposal'   => $pembimbingProposal ? [
                    'id'               => $pembimbingProposal->id,
                    'dosen_id'         => $pembimbingProposal->dosen_id,
                    'status_penugasan' => $pembimbingProposal->status_penugasan,
                    'nama_dosen'       => $pembimbingProposal->dosen?->nama_dosen,
                    'NIDN'             => $pembimbingProposal->dosen?->NIDN,
                ] : null,
                'pembimbing_skripsi'    => $pembimbingSkripsiAktif->map(fn (PenugasanPembimbing $p) => [
                    'id'               => $p->id,
                    'pembimbing_ke'    => $p->pembimbing_ke,
                    'dosen_id'         => $p->dosen_id,
                    'status_penugasan' => $p->status_penugasan,
                    'tanggal_mulai'    => $p->tanggal_mulai?->toDateString(),
                    'sk_dokumen_id'    => $p->sk_dokumen_id,
                    'nama_dosen'       => $p->dosen?->nama_dosen,
                    'NIDN'             => $p->dosen?->NIDN,
                    'bchat_room_uuid'  => $p->bchatRoom?->room_uuid,
                    'bchat_room_status'=> $p->bchatRoom?->status,
                ])->values(),
                'dokumen_terkini'       => $dokumenTerkini,
                'template_tersedia'     => $templateService->availableTemplates(),
            ],
        ]);
    }

    /**
     * [MAHASISWA] Daftar dosen aktif untuk pemilihan Pembimbing 1 & 2 sesuai SK fisik.
     */
    public function dosenOptions(Request $request): JsonResponse
    {
        Gate::authorize('viewAny', SkSkripsiDokumen::class);

        $mahasiswa = $this->resolveMahasiswaOrFail($request->user());
        if ($mahasiswa instanceof JsonResponse) {
            return $mahasiswa;
        }

        $skripsi = Skripsi::where('id_mahasiswa', $mahasiswa->id_mahasiswa)->first();
        $proposalDosenId = null;
        if ($skripsi) {
            $proposalDosenId = PenugasanPembimbing::where('skripsi_id', $skripsi->id_skripsi)
                ->where('tahap', 'proposal')
                ->orderByRaw("CASE WHEN status_penugasan = 'AKTIF' THEN 0 ELSE 1 END")
                ->orderByDesc('id')
                ->value('dosen_id');
        }

        $dosenList = Dosen::orderBy('nama_dosen', 'asc')
            ->get(['id_dosen', 'nama_dosen', 'NIDN'])
            ->map(fn (Dosen $dosen) => [
                'id_dosen'               => $dosen->id_dosen,
                'nama_dosen'             => $dosen->nama_dosen,
                'NIDN'                   => $dosen->NIDN,
                'is_pembimbing_proposal' => $proposalDosenId !== null && (int) $dosen->id_dosen === (int) $proposalDosenId,
            ]);

        return response()->json([
            'status' => 'success',
            'data'   => $dosenList,
        ]);
    }

    /**
     * [MAHASISWA] Mengunduh file template resmi (.docx) secara polos apa adanya.
     */
    public function downloadTemplate(
        Request $request,
        string $jenis,
        SkSkripsiTemplateService $templateService
    ): BinaryFileResponse|JsonResponse {
        Gate::authorize('viewAny', SkSkripsiDokumen::class);

        $mahasiswa = $this->resolveMahasiswaOrFail($request->user());
        if ($mahasiswa instanceof JsonResponse) {
            return $mahasiswa;
        }

        $skripsi = Skripsi::where('id_mahasiswa', $mahasiswa->id_mahasiswa)->first();
        if (!$skripsi || $skripsi->status_judul !== 'disetujui') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Template pengajuan pembimbing skripsi hanya dapat diunduh setelah judul skripsi disetujui.',
            ], 422);
        }

        if (!$this->hasPassedSempro((int) $skripsi->id_skripsi)) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Template pengajuan pembimbing skripsi hanya dapat diunduh setelah Anda dinyatakan LULUS Seminar Proposal.',
            ], 422);
        }

        try {
            $resolved = $templateService->resolveTemplate($jenis);
        } catch (InvalidArgumentException $e) {
            return response()->json([
                'status'  => 'error',
                'message' => $e->getMessage(),
            ], 404);
        } catch (\RuntimeException $e) {
            return response()->json([
                'status'  => 'error',
                'message' => $e->getMessage(),
            ], 500);
        }

        return response()->download($resolved['path'], $resolved['filename'], [
            'Content-Type'           => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    /**
     * [MAHASISWA] Menampilkan riwayat seluruh unggahan dokumen SK milik mahasiswa yang login.
     * Menerapkan Policy viewAny dan query scoping terisolasi ke mahasiswa_id milik akun login.
     */
    public function index(Request $request): JsonResponse
    {
        Gate::authorize('viewAny', SkSkripsiDokumen::class);

        $mahasiswa = $this->resolveMahasiswaOrFail($request->user());
        if ($mahasiswa instanceof JsonResponse) {
            return $mahasiswa;
        }

        $dokumenList = SkSkripsiDokumen::where('mahasiswa_id', $mahasiswa->id_mahasiswa)
            ->with(['skripsi', 'dosen1Usulan', 'dosen2Usulan', 'admin', 'indukDokumen', 'penugasanPembimbing.dosen'])
            ->orderBy('versi_ke', 'desc')
            ->get();

        return response()->json([
            'status' => 'success',
            'data'   => $dokumenList,
        ]);
    }

    /**
     * [MAHASISWA] Unggah dokumen SK fisik awal bertanda tangan dari Dekan/Kaprodi.
     * Menerapkan Policy create, kelayakan judul + Sempro lulus, dan transaksi atomik.
     */
    public function store(StoreSkDokumenMahasiswaRequest $request): JsonResponse
    {
        Gate::authorize('create', SkSkripsiDokumen::class);

        $mahasiswa = $this->resolveMahasiswaOrFail($request->user());
        if ($mahasiswa instanceof JsonResponse) {
            return $mahasiswa;
        }

        // 1. Validasi keberadaan dan kelayakan judul skripsi mahasiswa
        $skripsi = Skripsi::where('id_mahasiswa', $mahasiswa->id_mahasiswa)->first();

        if (!$skripsi) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Data skripsi Anda belum tersedia di sistem. Hubungi Administrator.',
            ], 422);
        }

        if ($skripsi->status_judul !== 'disetujui') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Judul skripsi Anda belum disetujui oleh Program Studi. Pengunggahan SK belum diizinkan.',
            ], 422);
        }

        // 2. Cegah duplikasi berkas aktif atau penugasan pembimbing skripsi yang sudah aktif
        if ($this->hasExistingVerifiedOrPendingSkOrAssignment((int) $skripsi->id_skripsi)) {
            return $this->conflictExistingSkResponse((int) $skripsi->id_skripsi);
        }

        // 3. Wajib dinyatakan LULUS Seminar Proposal & disahkan Admin sebelum mengunggah SK Skripsi
        if (!$this->hasPassedSempro((int) $skripsi->id_skripsi)) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Pengajuan Dosen Pembimbing Skripsi & unggah SK hanya dapat dilakukan setelah Anda dinyatakan LULUS Seminar Proposal.',
            ], 422);
        }

        $validated = $request->validated();
        $file = $request->file('file_sk');

        // 4. Inspeksi fisik berkas dan penyimpanan privat dengan UUID unik
        $sha256 = hash_file('sha256', $file->getRealPath());
        $fileSizeBytes = $file->getSize();
        $fileUuid = (string) Str::uuid();
        $filename = 'sk_' . $skripsi->id_skripsi . '_' . $fileUuid . '.pdf';
        $storagePath = $file->storeAs('sk_skripsi', $filename, 'local');

        if (!$storagePath) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Gagal menyimpan berkas SK ke penyimpanan sistem.',
            ], 500);
        }

        // 5. Transaksi atomik pembuatan draf dokumen SK
        try {
            $dokumenBaru = DB::transaction(function () use ($skripsi, $mahasiswa, $validated, $storagePath, $sha256, $fileSizeBytes) {
                $lockedSkripsi = Skripsi::where('id_skripsi', $skripsi->id_skripsi)
                    ->lockForUpdate()
                    ->firstOrFail();

                if ($this->hasExistingVerifiedOrPendingSkOrAssignment((int) $lockedSkripsi->id_skripsi)) {
                    throw new \DomainException('Skripsi ini sudah memiliki SK terverifikasi, menunggu pemeriksaan, atau pembimbing skripsi aktif.', 409);
                }

                if (!$this->hasPassedSempro((int) $lockedSkripsi->id_skripsi)) {
                    throw new \DomainException('Kelulusan Seminar Proposal belum terpenuhi untuk mengajukan SK Pembimbing Skripsi.', 422);
                }

                // Nonaktifkan status is_terkini dokumen terdahulu jika ada
                SkSkripsiDokumen::where('skripsi_id', $lockedSkripsi->id_skripsi)->update(['is_terkini' => false]);

                $maxVersi = SkSkripsiDokumen::where('skripsi_id', $lockedSkripsi->id_skripsi)->max('versi_ke') ?? 0;
                $versiKe = $maxVersi + 1;

                return SkSkripsiDokumen::create([
                    'skripsi_id'        => $lockedSkripsi->id_skripsi,
                    'mahasiswa_id'      => $mahasiswa->id_mahasiswa,
                    'versi_ke'          => $versiKe,
                    'is_terkini'        => true,
                    'induk_dokumen_id'  => null,
                    'nomor_sk'          => $validated['nomor_sk'],
                    'tanggal_sk'        => $validated['tanggal_sk'],
                    'file_path'         => $storagePath,
                    'file_hash_sha256'  => $sha256,
                    'file_size_bytes'   => $fileSizeBytes,
                    'status_dokumen'    => 'MENUNGGU_PEMERIKSAAN',
                    'admin_id'          => null,
                    'diperiksa_at'      => null,
                    'catatan_admin'     => null,
                    'dosen_1_usulan_id' => $validated['dosen_1_usulan_id'],
                    'dosen_2_usulan_id' => $validated['dosen_2_usulan_id'],
                ]);
            });
        } catch (\DomainException $e) {
            Storage::disk('local')->delete($storagePath);
            return response()->json([
                'status'  => 'error',
                'message' => $e->getMessage(),
            ], in_array($e->getCode(), [409, 422], true) ? $e->getCode() : 422);
        } catch (\Throwable $e) {
            Storage::disk('local')->delete($storagePath);
            throw $e;
        }

        // Pasca-commit: transaksi database telah sukses dan berkas fisik aman terlindungi
        app(AcademicNotificationDispatcher::class)
            ->dispatchEvtSkDokumenDiupload($dokumenBaru, false);

        try {
            $dokumenBaru->load(['skripsi', 'dosen1Usulan', 'dosen2Usulan']);

            return response()->json([
                'status'  => 'success',
                'message' => 'Dokumen SK Pembimbing Skripsi berhasil diunggah dan sedang menunggu verifikasi Administrator.',
                'data'    => $dokumenBaru,
            ], 201);
        } catch (\Throwable $e) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Dokumen SK berhasil diunggah dan disimpan, namun terjadi kendala saat memuat data respon. Silakan muat ulang halaman.',
            ], 500);
        }
    }

    /**
     * [MAHASISWA] Menampilkan detail satu dokumen SK milik mahasiswa.
     */
    public function show(Request $request, int|string $id): JsonResponse
    {
        $dokumen = SkSkripsiDokumen::with(['skripsi', 'dosen1Usulan', 'dosen2Usulan', 'admin', 'indukDokumen'])
            ->findOrFail($id);

        Gate::authorize('view', $dokumen);

        return response()->json([
            'status' => 'success',
            'data'   => $dokumen,
        ]);
    }

    /**
     * [MAHASISWA] Mengajukan revisi berkas SK Pembimbing Skripsi sebagai record versi baru.
     */
    public function update(UpdateSkDokumenMahasiswaRequest $request, int|string $id): JsonResponse
    {
        $dokumen = SkSkripsiDokumen::findOrFail($id);
        Gate::authorize('update', $dokumen);

        if (!$dokumen->is_terkini) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Revisi hanya dapat diajukan berdasarkan dokumen SK versi aktif terkini.',
            ], 422);
        }

        if ($dokumen->status_dokumen !== 'PERLU_PERBAIKAN') {
            return response()->json([
                'status'  => 'error',
                'message' => "Revisi dokumen hanya diizinkan untuk dokumen yang berstatus PERLU_PERBAIKAN. Status dokumen saat ini: {$dokumen->status_dokumen}.",
            ], 422);
        }

        if (!$request->hasFile('file_sk') || !$request->file('file_sk')->isValid()) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Berkas scan PDF lembar SK revisi wajib diunggah.',
            ], 422);
        }

        $validated = $request->validated();
        $file = $request->file('file_sk');

        $sha256 = hash_file('sha256', $file->getRealPath());
        $fileSizeBytes = $file->getSize();
        $fileUuid = (string) Str::uuid();
        $filename = 'sk_' . $dokumen->skripsi_id . '_' . $fileUuid . '.pdf';
        $storagePath = $file->storeAs('sk_skripsi', $filename, 'local');

        if (!$storagePath) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Gagal menyimpan berkas fisik revisi ke penyimpanan sistem.',
            ], 500);
        }

        try {
            $dokumenBaru = DB::transaction(function () use ($dokumen, $validated, $storagePath, $sha256, $fileSizeBytes) {
                $lockedSkripsi = Skripsi::where('id_skripsi', $dokumen->skripsi_id)
                    ->lockForUpdate()
                    ->firstOrFail();

                $lockedDokumen = SkSkripsiDokumen::where('id', $dokumen->id)
                    ->lockForUpdate()
                    ->firstOrFail();

                if (!$lockedDokumen->is_terkini) {
                    throw new \DomainException('Dokumen ini sudah tidak berstatus terkini karena telah direvisi oleh transaksi lain.', 409);
                }

                if ($lockedDokumen->status_dokumen !== 'PERLU_PERBAIKAN') {
                    throw new \DomainException("Revisi dokumen hanya diizinkan jika berstatus PERLU_PERBAIKAN. Status saat ini: {$lockedDokumen->status_dokumen}.", 422);
                }

                $maxVersi = SkSkripsiDokumen::where('skripsi_id', $lockedSkripsi->id_skripsi)->max('versi_ke') ?? $lockedDokumen->versi_ke;
                $versiBaru = max((int) $lockedDokumen->versi_ke, (int) $maxVersi) + 1;

                $lockedDokumen->update([
                    'is_terkini' => false,
                ]);

                return SkSkripsiDokumen::create([
                    'skripsi_id'        => $lockedSkripsi->id_skripsi,
                    'mahasiswa_id'      => $lockedDokumen->mahasiswa_id,
                    'versi_ke'          => $versiBaru,
                    'is_terkini'        => true,
                    'induk_dokumen_id'  => $lockedDokumen->id,
                    'nomor_sk'          => $validated['nomor_sk'],
                    'tanggal_sk'        => $validated['tanggal_sk'],
                    'file_path'         => $storagePath,
                    'file_hash_sha256'  => $sha256,
                    'file_size_bytes'   => $fileSizeBytes,
                    'status_dokumen'    => 'MENUNGGU_PEMERIKSAAN',
                    'admin_id'          => null,
                    'diperiksa_at'      => null,
                    'catatan_admin'     => null,
                    'dosen_1_usulan_id' => $validated['dosen_1_usulan_id'],
                    'dosen_2_usulan_id' => $validated['dosen_2_usulan_id'],
                ]);
            });
        } catch (\DomainException $e) {
            Storage::disk('local')->delete($storagePath);
            return response()->json([
                'status'  => 'error',
                'message' => $e->getMessage(),
            ], $e->getCode() ?: 422);
        } catch (\Illuminate\Database\QueryException $e) {
            Storage::disk('local')->delete($storagePath);
            return response()->json([
                'status'  => 'error',
                'message' => 'Terjadi konflik versi dokumen SK pada sistem basis data. Silakan muat ulang halaman.',
            ], 409);
        } catch (\Throwable $e) {
            Storage::disk('local')->delete($storagePath);
            throw $e;
        }

        // Pasca-commit: kirim notifikasi revisi ke Admin
        app(AcademicNotificationDispatcher::class)
            ->dispatchEvtSkDokumenDiupload($dokumenBaru, true);

        try {
            $dokumenBaru->load(['skripsi', 'dosen1Usulan', 'dosen2Usulan', 'indukDokumen']);

            return response()->json([
                'status'  => 'success',
                'message' => 'Revisi dokumen SK Pembimbing Skripsi berhasil diajukan sebagai versi baru dan sedang menunggu verifikasi Administrator.',
                'data'    => $dokumenBaru,
            ]);
        } catch (\Throwable $e) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Revisi dokumen SK berhasil disimpan, namun terjadi kendala saat memuat data respon. Silakan muat ulang halaman.',
            ], 500);
        }
    }

    /**
     * [MAHASISWA] Mengunduh berkas fisik scan PDF dari storage privat dengan otorisasi.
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
     * [MAHASISWA] Pratinjau berkas scan PDF secara inline dari storage privat.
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

    private function resolveMahasiswaOrFail(?User $user): Mahasiswa|JsonResponse
    {
        if (!$user) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Pengguna tidak terautentikasi.',
            ], 401);
        }

        $mahasiswa = Mahasiswa::where('user_id', $user->id)->first();
        if (!$mahasiswa) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Profil mahasiswa tidak ditemukan untuk akun ini.',
            ], 404);
        }

        return $mahasiswa;
    }

    private function hasPassedSempro(int $skripsiId): bool
    {
        return Sempro::where('id_skripsi', $skripsiId)
            ->where('status_pendaftaran', 'SELESAI')
            ->where('status_sempro', 'lulus')
            ->exists();
    }

    private function hasExistingVerifiedOrPendingSkOrAssignment(int $skripsiId): bool
    {
        $hasSk = SkSkripsiDokumen::where('skripsi_id', $skripsiId)
            ->whereIn('status_dokumen', ['TERVERIFIKASI', 'MENUNGGU_PEMERIKSAAN'])
            ->exists();

        if ($hasSk) {
            return true;
        }

        return PenugasanPembimbing::where('skripsi_id', $skripsiId)
            ->where('tahap', 'skripsi')
            ->where('status_penugasan', 'AKTIF')
            ->exists();
    }

    private function conflictExistingSkResponse(int $skripsiId): JsonResponse
    {
        $dokumenTerverifikasi = SkSkripsiDokumen::where('skripsi_id', $skripsiId)
            ->where('status_dokumen', 'TERVERIFIKASI')
            ->exists();

        if ($dokumenTerverifikasi) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Skripsi Anda sudah memiliki dokumen SK yang terverifikasi sah.',
            ], 409);
        }

        $dokumenMenunggu = SkSkripsiDokumen::where('skripsi_id', $skripsiId)
            ->where('status_dokumen', 'MENUNGGU_PEMERIKSAAN')
            ->exists();

        if ($dokumenMenunggu) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Anda masih memiliki berkas SK yang sedang menunggu pemeriksaan oleh Administrator.',
            ], 409);
        }

        return response()->json([
            'status'  => 'error',
            'message' => 'Skripsi Anda sudah memiliki penugasan Dosen Pembimbing Skripsi yang berstatus aktif.',
        ], 409);
    }
}

