<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Bchat;

use App\Exceptions\BchatAttachmentException;
use App\Http\Controllers\Api\Bchat\Concerns\ResolvesBchatCallingDevice;
use App\Http\Controllers\Controller;
use App\Http\Requests\Bchat\BchatCreateUploadSessionRequest;
use App\Http\Requests\Bchat\BchatUploadChunkRequest;
use App\Models\BchatAttachment;
use App\Models\BchatAttachmentChunk;
use App\Models\BchatCommit;
use App\Models\BchatDeviceEviction;
use App\Models\BchatRoom;
use App\Models\BchatRoomSession;
use App\Models\BchatStorageBlob;
use App\Models\BchatUploadSession;
use App\Policies\BchatAttachmentPolicy;
use App\Services\BchatAttachmentService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Throwable;

/**
 * Controller untuk API Pengunggahan dan Pengunduhan Ciphertext Lampiran E2EE (B-CHAT EXP-02 / Tahap 2).
 *
 * Menangani:
 * 1. POST /api/bchat/rooms/{roomUuid}/attachments/upload-session (Inisiasi Sesi Unggah)
 * 2. PUT /api/bchat/rooms/{roomUuid}/attachments/upload-session/{sessionUuid}/chunks/{chunkIndex} (Upload Chunk)
 * 3. POST /api/bchat/rooms/{roomUuid}/attachments/upload-session/{sessionUuid}/complete (Finalisasi Sesi)
 * 4. GET /api/bchat/rooms/{roomUuid}/attachments/{attachmentUuid}/chunks/{chunkIndex} (Download Chunk)
 *
 * Invarian Keamanan:
 * - Zero Plaintext Knowledge: Server hanya menerima dan melayani ciphertext biner.
 * - Anti-IDOR & Room Isolation: Akses diverifikasi ketat terhadap keanggotaan pengguna pada room terkait.
 * - Idempotensi Chunk: Upload ulang chunk dengan hash identik menghasilkan respons 200 OK.
 * - Zero Path Leakage: Lokasi absolut storage privat tidak pernah diekspos ke klien.
 */
class BchatAttachmentController extends Controller
{
    use ResolvesBchatCallingDevice;
    public function __construct(
        protected readonly BchatAttachmentService $attachmentService,
        protected readonly BchatAttachmentPolicy $attachmentPolicy = new BchatAttachmentPolicy()
    ) {
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/attachments/upload-session]
     *
     * Membuat sesi unggah lampiran dan mengaitkannya dengan record attachment PENDING_MESSAGE.
     */
    public function createUploadSession(BchatCreateUploadSessionRequest $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return $this->errorResponse('Pengguna belum terautentikasi.', 'UNAUTHENTICATED', 401);
        }

        $room = $this->findAndAuthorizeRoom($roomUuid, $user, 'upload');
        if ($room instanceof JsonResponse) {
            return $room;
        }

        // 1. Dapatkan sesi kriptografi MLS ACTIVE dari room
        $activeCryptoSession = BchatRoomSession::where('room_id', $room->id)
            ->where('status', 'ACTIVE')
            ->first();

        if (!$activeCryptoSession) {
            $hasAnySession = BchatRoomSession::where('room_id', $room->id)->exists();
            if ($hasAnySession) {
                return $this->errorResponse(
                    'Ruang obrolan tidak memiliki sesi kriptografi yang aktif untuk mengunggah lampiran.',
                    'NO_ACTIVE_CRYPTO_SESSION',
                    409
                );
            }

            // Auto-create Generasi 1 aktif jika room legacy/fixture aktif belum memiliki record session
            $activeCryptoSession = BchatRoomSession::create([
                'session_uuid'       => (string) Str::uuid(),
                'room_id'            => $room->id,
                'generation_number'  => 1,
                'status'             => 'ACTIVE',
                'group_id_hash'      => $room->group_id_hash,
                'start_epoch'        => 1,
                'start_sequence'     => 1,
                'current_sequence'   => (int) $room->current_sequence,
                'activated_at'       => now(),
            ]);
        }

        $attachmentUuid = strtolower(trim((string) $request->input('attachment_uuid')));
        $totalChunks = (int) $request->input('total_chunks');
        $ciphertextBytes = (int) $request->input('ciphertext_bytes');
        $plaintextBytes = (int) $request->input('plaintext_bytes');
        $fileHashSha256 = $request->has('file_hash_sha256')
            ? strtolower(trim((string) $request->input('file_hash_sha256')))
            : str_repeat('0', 64);

        try {
            $result = DB::transaction(function () use (
                $room,
                $user,
                $activeCryptoSession,
                $attachmentUuid,
                $totalChunks,
                $ciphertextBytes,
                $plaintextBytes,
                $fileHashSha256
            ) {
                // Periksa apakah attachment_uuid sudah pernah digunakan
                $existingAttachment = BchatAttachment::where('attachment_uuid', $attachmentUuid)->first();
                if ($existingAttachment) {
                    throw new BchatAttachmentException(
                        'Konflik identitas: attachment_uuid sudah terdaftar pada sistem.',
                        'ATTACHMENT_UUID_CONFLICT',
                        409
                    );
                }

                $sessionUuid = (string) Str::uuid();

                $session = BchatUploadSession::create([
                    'session_uuid' => $sessionUuid,
                    'room_id'      => $room->id,
                    'user_id'      => $user->id,
                    'total_bytes'  => $ciphertextBytes,
                    'total_chunks' => $totalChunks,
                    'status'       => 'UPLOADING',
                    'expires_at'   => now()->addMinutes(120), // TTL 120 menit
                ]);

                $attachment = BchatAttachment::create([
                    'attachment_uuid'   => $attachmentUuid,
                    'upload_session_id' => $session->id,
                    'room_id'           => $room->id,
                    'session_id'        => $activeCryptoSession->id,
                    'message_id'        => null, // Diisi nanti saat pesan manifest terkirim
                    'plaintext_bytes'   => $plaintextBytes,
                    'ciphertext_bytes'  => $ciphertextBytes,
                    'total_chunks'      => $totalChunks,
                    'file_hash_sha256'  => $fileHashSha256,
                    'status'            => 'PENDING_MESSAGE',
                ]);

                return [
                    'session'    => $session,
                    'attachment' => $attachment,
                ];
            });

        return response()->json([
            'status'  => 'success',
            'message' => 'Sesi unggah lampiran berhasil dibuat.',
            'data'    => [
                'session_uuid'     => $result['session']->session_uuid,
                'attachment_uuid'  => $result['attachment']->attachment_uuid,
                'room_uuid'        => $room->room_uuid,
                'total_chunks'     => $result['session']->total_chunks,
                'ciphertext_bytes' => $result['session']->total_bytes,
                'plaintext_bytes'  => $result['attachment']->plaintext_bytes,
                'status'           => $result['session']->status,
                'expires_at'       => $result['session']->expires_at->toIso8601String(),
            ],
        ], 201);
        } catch (BchatAttachmentException $e) {
            return $this->errorResponse($e->getMessage(), $e->getErrorCode(), $e->getHttpStatus());
        } catch (Throwable $e) {
            return $this->errorResponse(
                'Terjadi kesalahan internal saat membuat sesi unggah: ' . $e->getMessage(),
                'INTERNAL_SERVER_ERROR',
                500
            );
        }
    }

    /**
     * [GET /api/bchat/rooms/{roomUuid}/attachments/upload-session/{sessionUuid}]
     *
     * Mengambil status sesi unggah & daftar chunk yang sudah diterima agar klien dapat melanjutkan unggahan (resume).
     */
    public function showUploadSession(Request $request, string $roomUuid, string $sessionUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return $this->errorResponse('Pengguna belum terautentikasi.', 'UNAUTHENTICATED', 401);
        }

        $room = $this->findAndAuthorizeRoom($roomUuid, $user, 'upload');
        if ($room instanceof JsonResponse) {
            return $room;
        }

        $cleanSessionUuid = strtolower(trim($sessionUuid));
        if (!Str::isUuid($cleanSessionUuid)) {
            return $this->errorResponse('Format UUID sesi unggah tidak valid.', 'INVALID_SESSION_UUID', 422);
        }

        $session = BchatUploadSession::with('attachment')
            ->where('room_id', $room->id)
            ->where('session_uuid', $cleanSessionUuid)
            ->first();

        if (!$session) {
            return $this->errorResponse('Sesi unggah tidak ditemukan pada ruang obrolan ini.', 'SESSION_NOT_FOUND', 404);
        }

        if ((int) $session->user_id !== (int) $user->id) {
            return $this->errorResponse(
                'Anda tidak memiliki izin melihat status sesi milik pengguna lain.',
                'FORBIDDEN_NOT_SESSION_OWNER',
                403
            );
        }

        $uploadedChunks = [];
        if ($session->attachment) {
            $uploadedChunks = BchatAttachmentChunk::where('attachment_id', $session->attachment->id)
                ->orderBy('chunk_index', 'asc')
                ->pluck('chunk_index')
                ->map(fn ($idx) => (int) $idx)
                ->values()
                ->all();
        }

        return response()->json([
            'status'  => 'success',
            'message' => 'Status sesi unggah berhasil diambil.',
            'data'    => [
                'session_uuid'           => (string) $session->session_uuid,
                'attachment_uuid'        => $session->attachment?->attachment_uuid,
                'room_uuid'              => (string) $room->room_uuid,
                'status'                 => (string) $session->status,
                'total_chunks'           => (int) $session->total_chunks,
                'uploaded_chunk_indices' => $uploadedChunks,
                'is_expired'             => $session->isExpired() || $session->status === 'EXPIRED',
                'expires_at'             => $session->expires_at?->toIso8601String(),
            ],
        ], 200);
    }

    /**
     * [PUT /api/bchat/rooms/{roomUuid}/attachments/upload-session/{sessionUuid}/chunks/{chunkIndex}]
     *
     * Menerima potongan chunk ciphertext biner (application/octet-stream) dan menyimpannya secara atomik.
     */
    public function uploadChunk(
        BchatUploadChunkRequest $request,
        string $roomUuid,
        string $sessionUuid,
        string $chunkIndex
    ): JsonResponse {
        $user = $request->user();
        if (!$user) {
            return $this->errorResponse('Pengguna belum terautentikasi.', 'UNAUTHENTICATED', 401);
        }

        $room = $this->findAndAuthorizeRoom($roomUuid, $user, 'upload');
        if ($room instanceof JsonResponse) {
            return $room;
        }

        $cleanSessionUuid = strtolower(trim($sessionUuid));
        if (!Str::isUuid($cleanSessionUuid)) {
            return $this->errorResponse('Format UUID sesi unggah tidak valid.', 'INVALID_SESSION_UUID', 422);
        }

        // Validasi indeks chunk numerik integer awal (harus >= 0; batas atas diverifikasi di bawah lock)
        $chunkIndexInt = filter_var($chunkIndex, FILTER_VALIDATE_INT);
        if ($chunkIndexInt === false || $chunkIndexInt < 0) {
            return $this->errorResponse(
                "Indeks chunk ({$chunkIndex}) tidak valid (harus bilangan bulat non-negatif).",
                'CHUNK_INDEX_OUT_OF_RANGE',
                422
            );
        }

        // Ambil payload biner mentah dari body request
        $rawBytes = $request->getContent();
        $payloadLength = strlen($rawBytes);

        if ($payloadLength === 0) {
            return $this->errorResponse('Payload ciphertext biner kosong (0 byte ditolak mutlak).', 'EMPTY_CHUNK_PAYLOAD', 422);
        }

        // Validasi batas framing Format A: Li (1 B .. 1.048.576 B) + 28 B framing = 29 B .. 1.048.604 B
        if ($payloadLength < 29 || $payloadLength > 1048604) {
            return $this->errorResponse(
                "Ukuran chunk biner ({$payloadLength} B) melanggar batas framing Format A (29 B .. 1.048.604 B).",
                'INVALID_CHUNK_PAYLOAD_LENGTH',
                422
            );
        }

        $calculatedHash = hash('sha256', $rawBytes);

        // Verifikasi kesesuaian hash jika dikirimkan oleh klien
        $expectedHash = $request->header('X-Payload-Hash') ?? $request->input('chunk_hash_sha256');
        if ($expectedHash !== null) {
            $cleanExpected = strtolower(trim((string) $expectedHash));
            if (!hash_equals($cleanExpected, $calculatedHash)) {
                return $this->errorResponse(
                    'Hash SHA-256 fisik tidak cocok dengan hash yang dikirimkan.',
                    'PAYLOAD_HASH_MISMATCH',
                    422
                );
            }
        }

        try {
            // Urutan lock wajib (DAG): US -> A -> AC -> SB
            $txResult = DB::transaction(function () use (
                $room,
                $user,
                $cleanSessionUuid,
                $chunkIndexInt,
                $rawBytes,
                $payloadLength,
                $calculatedHash
            ) {
                $session = BchatUploadSession::where('room_id', $room->id)
                    ->where('session_uuid', $cleanSessionUuid)
                    ->lockForUpdate()
                    ->first();

                if (!$session) {
                    throw new BchatAttachmentException('Sesi unggah tidak ditemukan pada ruang obrolan ini.', 'SESSION_NOT_FOUND', 404);
                }

                if ((int) $session->user_id !== (int) $user->id) {
                    throw new BchatAttachmentException(
                        'Anda tidak memiliki izin mengunggah potongan chunk pada sesi milik pengguna lain.',
                        'FORBIDDEN_NOT_SESSION_OWNER',
                        403
                    );
                }

                if ($session->isExpired() || $session->status === 'EXPIRED') {
                    throw new BchatAttachmentException('Sesi unggah telah kedaluwarsa.', 'SESSION_EXPIRED', 410);
                }

                if ($session->status !== 'UPLOADING') {
                    throw new BchatAttachmentException(
                        "Sesi unggah tidak dalam status penerimaan berkas (status: {$session->status}).",
                        'INVALID_SESSION_STATUS',
                        409
                    );
                }

                if ($chunkIndexInt >= (int) $session->total_chunks) {
                    throw new BchatAttachmentException(
                        "Indeks chunk ({$chunkIndexInt}) di luar rentang sah [0.." . ($session->total_chunks - 1) . '].',
                        'CHUNK_INDEX_OUT_OF_RANGE',
                        422
                    );
                }

                $attachment = $session->attachment()->lockForUpdate()->first();
                if (!$attachment) {
                    throw new BchatAttachmentException('Relasi berkas lampiran tidak ditemukan pada sesi ini.', 'ATTACHMENT_NOT_FOUND', 500);
                }

                if ($attachment->message_id !== null || $attachment->status !== 'PENDING_MESSAGE') {
                    throw new BchatAttachmentException(
                        "Lampiran tidak berada dalam status PENDING_MESSAGE yang sah untuk unggahan (status: {$attachment->status}).",
                        'INVALID_ATTACHMENT_STATUS',
                        409
                    );
                }

                $existingChunk = BchatAttachmentChunk::where('attachment_id', $attachment->id)
                    ->where('chunk_index', $chunkIndexInt)
                    ->lockForUpdate()
                    ->first();

                if ($existingChunk && !hash_equals(strtolower($existingChunk->storage_hash_sha256), $calculatedHash)) {
                    throw new BchatAttachmentException(
                        'Benturan data: chunk dengan indeks ini sudah tersimpan dengan isi/hash yang berbeda.',
                        'CHUNK_HASH_CONFLICT',
                        409
                    );
                }

                $canonicalPath = $this->attachmentService->generateStoragePath($calculatedHash);
                $cleanPath = $existingChunk
                    ? $this->attachmentService->sanitizeStoragePath($existingChunk->storage_path)
                    : $canonicalPath;

                if ($cleanPath !== $canonicalPath) {
                    throw new BchatAttachmentException(
                        'Path chunk tersimpan tidak selaras dengan path kanonikal SHA-256.',
                        'STORAGE_PATH_HASH_MISMATCH',
                        500
                    );
                }

                // Kunci baris registry blob sebelum pemeriksaan/penulisan file fisik
                $lockedBlob = $this->attachmentService->lockCanonicalBlob($cleanPath, $calculatedHash);

                // Jika file fisik sudah ada di disk namun korup, cek apakah masih direferensikan DB
                if (
                    $this->attachmentService->hasChunk($cleanPath)
                    && !$this->attachmentService->isValidBlobOnDisk($cleanPath, $payloadLength, $calculatedHash)
                ) {
                    $hasRefs = BchatAttachmentChunk::where('storage_path', $cleanPath)->exists();
                    if ($hasRefs) {
                        throw new BchatAttachmentException(
                            'Berkas blob yang masih direferensikan database ditemukan dalam keadaan korup.',
                            'STORAGE_EXISTING_BLOB_CORRUPTED',
                            500
                        );
                    }

                    $this->attachmentService->deleteCorruptUnreferencedTarget($cleanPath);
                }

                // Baik unggahan baru maupun replay memverifikasi/memulihkan file fisik via R2-B2A
                $storeResult = $this->attachmentService->storeCiphertextChunk($rawBytes, $calculatedHash);

                $lockedBlob->storage_hash_sha256 = $calculatedHash;
                $lockedBlob->payload_length = $storeResult['payload_length'];
                $lockedBlob->status = BchatStorageBlob::STATUS_ACTIVE;
                $lockedBlob->last_verified_at = now();
                $lockedBlob->save();

                if ($existingChunk) {
                    return [
                        'session'     => $session,
                        'attachment'  => $attachment,
                        'chunk'       => $existingChunk,
                        'is_replayed' => true,
                    ];
                }

                $chunk = BchatAttachmentChunk::create([
                    'attachment_id'       => $attachment->id,
                    'chunk_index'         => $chunkIndexInt,
                    'payload_length'      => $storeResult['payload_length'],
                    'storage_path'        => $cleanPath,
                    'storage_hash_sha256' => $storeResult['storage_hash_sha256'],
                ]);

                return [
                    'session'     => $session,
                    'attachment'  => $attachment,
                    'chunk'       => $chunk,
                    'is_replayed' => false,
                ];
            }, 3);

            $isReplayed = (bool) $txResult['is_replayed'];
            $chunk = $txResult['chunk'];

            return response()->json([
                'status'  => 'success',
                'message' => $isReplayed
                    ? 'Potongan chunk sudah pernah diterima dan terverifikasi sebelumnya (idempoten).'
                    : 'Potongan chunk ciphertext berhasil disimpan.',
                'data'    => [
                    'session_uuid'        => $txResult['session']->session_uuid,
                    'attachment_uuid'     => $txResult['attachment']->attachment_uuid,
                    'chunk_index'         => $chunk->chunk_index,
                    'payload_length'      => $chunk->payload_length,
                    'storage_hash_sha256' => $chunk->storage_hash_sha256,
                    'is_replayed'         => $isReplayed,
                ],
            ], $isReplayed ? 200 : 201);
        } catch (BchatAttachmentException $e) {
            return $this->errorResponse($e->getMessage(), $e->getErrorCode(), $e->getHttpStatus());
        } catch (Throwable $e) {
            return $this->errorResponse(
                'Terjadi kesalahan internal saat menyimpan chunk: ' . $e->getMessage(),
                'INTERNAL_SERVER_ERROR',
                500
            );
        }
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/attachments/upload-session/{sessionUuid}/complete]
     *
     * Memfinalisasi sesi unggah setelah seluruh chunk terkumpul lengkap dan konsisten.
     */
    public function completeUploadSession(Request $request, string $roomUuid, string $sessionUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return $this->errorResponse('Pengguna belum terautentikasi.', 'UNAUTHENTICATED', 401);
        }

        $room = $this->findAndAuthorizeRoom($roomUuid, $user, 'upload');
        if ($room instanceof JsonResponse) {
            return $room;
        }

        $cleanSessionUuid = strtolower(trim($sessionUuid));
        if (!Str::isUuid($cleanSessionUuid)) {
            return $this->errorResponse('Format UUID sesi unggah tidak valid.', 'INVALID_SESSION_UUID', 422);
        }

        try {
            // Urutan lock wajib (DAG): RS -> US -> A -> AC
            $result = DB::transaction(function () use ($room, $user, $cleanSessionUuid, $request) {
                // 1. Kunci sesi kriptografi MLS aktif terlebih dahulu (sebelum US & A)
                $currentActiveSession = BchatRoomSession::where('room_id', $room->id)
                    ->where('status', 'ACTIVE')
                    ->lockForUpdate()
                    ->first();

                // 2. Kunci baris sesi unggah
                $session = BchatUploadSession::where('room_id', $room->id)
                    ->where('session_uuid', $cleanSessionUuid)
                    ->lockForUpdate()
                    ->first();

                if (!$session) {
                    throw new BchatAttachmentException(
                        'Sesi unggah tidak ditemukan pada ruang obrolan ini.',
                        'SESSION_NOT_FOUND',
                        404
                    );
                }

                if ((int) $session->user_id !== (int) $user->id) {
                    throw new BchatAttachmentException(
                        'Anda tidak memiliki izin memfinalisasi sesi milik pengguna lain.',
                        'FORBIDDEN_NOT_SESSION_OWNER',
                        403
                    );
                }

                // Idempotent hit: jika sudah selesai, kembalikan rekaman yang ada
                if ($session->status === 'COMPLETED') {
                    return [
                        'session'     => $session,
                        'attachment'  => $session->attachment,
                        'is_replayed' => true,
                    ];
                }

                if ($session->isExpired() || $session->status === 'EXPIRED') {
                    throw new BchatAttachmentException('Sesi unggah telah kedaluwarsa.', 'SESSION_EXPIRED', 410);
                }

                if ($session->status !== 'UPLOADING') {
                    throw new BchatAttachmentException(
                        "Sesi unggah tidak dapat difinalisasi pada status {$session->status}.",
                        'INVALID_SESSION_STATUS',
                        409
                    );
                }

                // 3. Kunci baris attachment
                $attachment = $session->attachment()->lockForUpdate()->first();
                if (!$attachment) {
                    throw new BchatAttachmentException('Record lampiran tidak ditemukan.', 'ATTACHMENT_NOT_FOUND', 500);
                }

                if ($attachment->message_id !== null || $attachment->status !== 'PENDING_MESSAGE') {
                    throw new BchatAttachmentException(
                        "Status lampiran tidak sah untuk difinalisasi (status: {$attachment->status}).",
                        'INVALID_ATTACHMENT_STATUS',
                        409
                    );
                }

                if (!$currentActiveSession) {
                    throw new BchatAttachmentException(
                        'Ruang obrolan tidak memiliki sesi kriptografi yang aktif untuk memfinalisasi lampiran.',
                        'NO_ACTIVE_CRYPTO_SESSION',
                        409
                    );
                }

                if ($attachment->session_id !== null && (int) $attachment->session_id !== (int) $currentActiveSession->id) {
                    throw new BchatAttachmentException(
                        'Sesi kriptografi tempat lampiran ini diunggah sudah tidak aktif atau telah berganti generasi.',
                        'CRYPTO_SESSION_MISMATCH',
                        409
                    );
                }

                if ($attachment->session_id === null) {
                    $attachment->session_id = $currentActiveSession->id;
                }

                // 4. Ambil & kunci seluruh chunk dalam urutan deterministik
                $chunks = BchatAttachmentChunk::where('attachment_id', $attachment->id)
                    ->orderBy('chunk_index', 'asc')
                    ->lockForUpdate()
                    ->get();

                // 1. Verifikasi kelengkapan jumlah chunk
                if ($chunks->count() !== (int) $session->total_chunks) {
                    throw new BchatAttachmentException(
                        "Finalisasi ditolak: jumlah chunk belum lengkap (ditemukan {$chunks->count()} dari {$session->total_chunks} chunk).",
                        'MISSING_CHUNKS',
                        422
                    );
                }

                // 2. Verifikasi indeks chunk berurutan tanpa celah
                $accumulatedBytes = 0;
                foreach ($chunks as $idx => $chunk) {
                    if ((int) $chunk->chunk_index !== $idx) {
                        throw new BchatAttachmentException(
                            "Integritas indeks chunk terputus pada urutan ke-{$idx} (tercatat indeks {$chunk->chunk_index}).",
                            'CHUNK_INDEX_GAP',
                            422
                        );
                    }

                    // Verifikasi fisik keberadaan file pada storage privat
                    if (!$this->attachmentService->hasChunk($chunk->storage_path)) {
                        throw new BchatAttachmentException(
                            "Chunk index {$idx} hilang dari media penyimpanan fisik.",
                            'STORAGE_CHUNK_MISSING',
                            500
                        );
                    }

                    $accumulatedBytes += (int) $chunk->payload_length;
                }

                // 3. Verifikasi total byte ciphertext terakumulasi
                if ($accumulatedBytes !== (int) $session->total_bytes) {
                    throw new BchatAttachmentException(
                        "Total byte ciphertext terakumulasi ({$accumulatedBytes} B) tidak cocok dengan deklarasi sesi ({$session->total_bytes} B).",
                        'TOTAL_BYTES_MISMATCH',
                        422
                    );
                }

                // 4. Update file hash jika dikirim pada payload complete
                if ($request->has('file_hash_sha256')) {
                    $cleanFileHash = strtolower(trim((string) $request->input('file_hash_sha256')));
                    if (!preg_match('/^[0-9a-f]{64}$/', $cleanFileHash)) {
                        throw new BchatAttachmentException('Format file_hash_sha256 tidak valid.', 'INVALID_FILE_HASH', 422);
                    }
                    $attachment->file_hash_sha256 = $cleanFileHash;
                }

                // Finalisasi status sesi dan attachment
                $session->status = 'COMPLETED';
                $session->save();

                $attachment->status = 'PENDING_MESSAGE';
                $attachment->save();

                return [
                    'session'     => $session,
                    'attachment'  => $attachment,
                    'is_replayed' => false,
                ];
            });

            return response()->json([
                'status'  => 'success',
                'message' => $result['is_replayed']
                    ? 'Sesi unggah sudah pernah difinalisasi sebelumnya (idempoten).'
                    : 'Sesi unggah lampiran berhasil difinalisasi.',
                'data'    => [
                    'session_uuid'     => $result['session']->session_uuid,
                    'attachment_uuid'  => $result['attachment']->attachment_uuid,
                    'room_uuid'        => $room->room_uuid,
                    'status'           => $result['attachment']->status,
                    'total_chunks'     => $result['attachment']->total_chunks,
                    'ciphertext_bytes' => $result['attachment']->ciphertext_bytes,
                    'plaintext_bytes'  => $result['attachment']->plaintext_bytes,
                    'file_hash_sha256' => $result['attachment']->file_hash_sha256,
                ],
            ], 200);
        } catch (BchatAttachmentException $e) {
            return $this->errorResponse($e->getMessage(), $e->getErrorCode(), $e->getHttpStatus());
        } catch (Throwable $e) {
            return $this->errorResponse(
                'Terjadi kesalahan internal saat memfinalisasi sesi unggah: ' . $e->getMessage(),
                'INTERNAL_SERVER_ERROR',
                500
            );
        }
    }

    /**
     * [GET /api/bchat/rooms/{roomUuid}/attachments/{attachmentUuid}/chunks/{chunkIndex}]
     *
     * Mengunduh potongan chunk ciphertext biner tanpa membocorkan path penyimpanan privat.
     */
    public function downloadChunk(
        Request $request,
        string $roomUuid,
        string $attachmentUuid,
        string $chunkIndex
    ): Response|JsonResponse {
        $user = $request->user();
        if (!$user) {
            return $this->errorResponse('Pengguna belum terautentikasi.', 'UNAUTHENTICATED', 401);
        }

        $room = $this->findAndAuthorizeRoom($roomUuid, $user, 'download');
        if ($room instanceof JsonResponse) {
            return $room;
        }

        $cleanAttUuid = strtolower(trim($attachmentUuid));
        if (!Str::isUuid($cleanAttUuid)) {
            return $this->errorResponse('Format UUID lampiran tidak valid.', 'INVALID_ATTACHMENT_UUID', 422);
        }

        // Cari lampiran dalam lingkup room yang sama beserta parent message (Isolasi room ketat)
        $attachment = BchatAttachment::with('message')
            ->where('room_id', $room->id)
            ->where('attachment_uuid', $cleanAttUuid)
            ->first();

        if (!$attachment) {
            return $this->errorResponse('Lampiran tidak ditemukan pada ruang obrolan ini.', 'ATTACHMENT_NOT_FOUND', 404);
        }

        // Tolak lampiran yang sudah dicabut/yatim (ORPHANED) atau parent message-nya telah dihapus
        $parentMessage = $attachment->message;
        $isParentDeleted = $parentMessage !== null
            && Schema::hasColumn('bchat_messages', 'deleted_at')
            && $parentMessage->getAttribute('deleted_at') !== null;

        if ($attachment->status === 'ORPHANED' || $isParentDeleted) {
            return $this->errorResponse(
                'Lampiran tidak lagi dapat diakses karena pesan terkait telah dihapus atau dicabut.',
                'ATTACHMENT_REVOKED',
                410
            );
        }

        // Lampiran wajib berstatus ATTACHED dan terikat pada pesan aktif di room yang sama
        if (
            $attachment->status !== 'ATTACHED'
            || $attachment->message_id === null
            || $parentMessage === null
            || (int) $parentMessage->room_id !== (int) $room->id
        ) {
            return $this->errorResponse(
                'Lampiran belum terikat pada pesan aktif yang sah untuk diunduh.',
                'ATTACHMENT_NOT_ATTACHED',
                409
            );
        }

        $chunkIndexInt = filter_var($chunkIndex, FILTER_VALIDATE_INT);
        if ($chunkIndexInt === false || $chunkIndexInt < 0) {
            return $this->errorResponse('Indeks chunk tidak valid.', 'INVALID_CHUNK_INDEX', 422);
        }

        $chunk = $attachment->chunks()->where('chunk_index', $chunkIndexInt)->first();
        if (!$chunk) {
            return $this->errorResponse('Potongan chunk tidak ditemukan pada lampiran ini.', 'CHUNK_NOT_FOUND', 404);
        }

        try {
            $bytes = $this->attachmentService->getCiphertextChunk($chunk->storage_path);

            return response($bytes, 200, [
                'Content-Type'          => 'application/octet-stream',
                'Content-Length'        => (string) $chunk->payload_length,
                'X-Storage-Hash-Sha256' => $chunk->storage_hash_sha256,
                'Cache-Control'         => 'private, no-cache, no-store, must-revalidate',
                'Pragma'                => 'no-cache',
            ]);
        } catch (BchatAttachmentException $e) {
            return $this->errorResponse($e->getMessage(), $e->getErrorCode(), $e->getHttpStatus());
        } catch (Throwable $e) {
            return $this->errorResponse(
                'Terjadi kesalahan internal saat membaca chunk: ' . $e->getMessage(),
                'INTERNAL_SERVER_ERROR',
                500
            );
        }
    }

    /**
     * Helper untuk memvalidasi format room_uuid, memeriksa keberadaan room,
     * serta mengotorisasi akses pengguna menggunakan BchatAttachmentPolicy.
     */
    protected function findAndAuthorizeRoom(string $roomUuid, $user, string $action): BchatRoom|JsonResponse
    {
        $cleanRoomUuid = strtolower(trim($roomUuid));
        if (!Str::isUuid($cleanRoomUuid)) {
            return $this->errorResponse('Format Room UUID tidak valid.', 'INVALID_ROOM_UUID', 422);
        }

        $room = BchatRoom::where('room_uuid', $cleanRoomUuid)->first();
        if (!$room) {
            return $this->errorResponse('Ruang obrolan tidak ditemukan.', 'ROOM_NOT_FOUND', 404);
        }

        $isAuthorized = match ($action) {
            'upload'   => $this->attachmentPolicy->upload($user, $room),
            'download' => $this->attachmentPolicy->viewAny($user, $room),
            default    => false,
        };

        if (!$isAuthorized) {
            return $this->errorResponse(
                'Pengguna tidak memiliki izin untuk melakukan tindakan ini pada ruang obrolan.',
                'FORBIDDEN',
                403
            );
        }

        // Validasi perangkat aktif & tepercaya (fail-closed)
        $deviceError = $this->validateActiveDevice($user);
        if ($deviceError instanceof JsonResponse) {
            return $deviceError;
        }

        // Blokir unggahan baru jika sesi aktif sedang menunggu PENDING_ACKS atau eviksi perangkat belum selesai
        if ($action === 'upload') {
            $activeSession = BchatRoomSession::where('room_id', $room->id)
                ->where('status', 'ACTIVE')
                ->first();

            if ($activeSession) {
                if (Schema::hasTable('bchat_commits')) {
                    $pendingCommit = BchatCommit::where('room_id', $room->id)
                        ->where('session_id', $activeSession->id)
                        ->where('status', 'PENDING_ACKS')
                        ->first();
                    if ($pendingCommit) {
                        return $this->errorResponse(
                            'Ruang obrolan sedang dalam proses transisi epoch. Unggahan lampiran ditangguhkan hingga sinkronisasi Commit selesai.',
                            'ROOM_TRANSITIONING_EPOCH',
                            409
                        );
                    }
                }

                if (Schema::hasTable('bchat_device_evictions')) {
                    $pendingEviction = BchatDeviceEviction::where('room_id', $room->id)
                        ->where('session_id', $activeSession->id)
                        ->whereIn('resolution_mode', BchatDeviceEviction::UNRESOLVED_MODES)
                        ->orderBy('id', 'asc')
                        ->first();
                    if ($pendingEviction) {
                        $errorCode = match ($pendingEviction->resolution_mode) {
                            BchatDeviceEviction::MODE_REQUIRES_DEVICE_ONBOARDING => 'ROOM_REQUIRES_DEVICE_ONBOARDING',
                            BchatDeviceEviction::MODE_FALLBACK_SESSION_REQUIRED  => 'ROOM_REQUIRES_SESSION_ROTATION',
                            default                                              => 'ROOM_TRANSITIONING_EVICTION',
                        };

                        return $this->errorResponse(
                            'Unggahan lampiran ditangguhkan hingga perangkat yang dicabut selesai dikeluarkan melalui Remove Commit atau rotasi sesi.',
                            $errorCode,
                            409
                        );
                    }
                }
            }
        }

        return $room;
    }

    /**
     * Helper standardisasi format respons JSON galat.
     */
    protected function errorResponse(string $message, string $errorCode, int $httpStatus): JsonResponse
    {
        return response()->json([
            'status'     => 'error',
            'message'    => $message,
            'error_code' => $errorCode,
        ], $httpStatus);
    }

    /**
     * Memvalidasi bahwa perangkat pemanggil teridentifikasi via X-Bchat-Device-Uuid,
     * berstatus ACTIVE, dan terverifikasi is_trusted = true (fail-closed).
     */
    protected function validateActiveDevice($user): ?JsonResponse
    {
        $deviceOrError = $this->resolveCallingDeviceOrResponse(request(), $user, 'Akses lampiran ditolak.');

        return $deviceOrError instanceof JsonResponse ? $deviceOrError : null;
    }
}

