<?php

declare(strict_types=1);

namespace App\Services;

use App\Exceptions\BchatAttachmentException;
use App\Models\BchatStorageBlob;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Throwable;

/**
 * Service fondasi penyimpanan ciphertext lampiran E2EE (B-CHAT EXP-02 / Tahap 1 Backend).
 *
 * Tanggung Jawab:
 * - Menentukan lokasi penyimpanan privat Laravel (storage/app/private/bchat_attachments/...).
 * - Menyimpan byte ciphertext biner secara aman ke disk privat terisolasi.
 * - Memverifikasi hash SHA-256 fisik ciphertext at-rest (Lapisan L-3 Storage Byte Integrity).
 * - Membaca ciphertext untuk kebutuhan pengunduhan/backend berikutnya.
 * - Menghindari eksposisi direktori atau URL publik langsung.
 * - ZERO PLAINTEXT KNOWLEDGE: Tidak mengakses CEK, tidak mengenkripsi/mendekripsi,
 *   dan tidak memproses nama berkas/MIME plaintext.
 */
class BchatAttachmentService
{
    public function __construct(
        protected readonly string $diskName = 'local'
    ) {
    }

    /**
     * Menghasilkan path penyimpanan kanonikal berbasis hash content-addressable:
     * bchat_attachments/{hash_prefix_2}/{storage_hash_sha256}.bin
     * sesuai spesifikasi migration 2026_11_07_000012_create_bchat_attachment_chunks_table.
     */
    public function generateStoragePath(string $storageHashSha256): string
    {
        $cleanHash = strtolower(trim($storageHashSha256));
        if (!preg_match('/^[0-9a-f]{64}$/', $cleanHash)) {
            throw new BchatAttachmentException(
                'Hash SHA-256 tidak valid untuk penentuan storage path.',
                'INVALID_HASH_FORMAT',
                422
            );
        }

        $prefix = substr($cleanHash, 0, 2);
        return "bchat_attachments/{$prefix}/{$cleanHash}.bin";
    }

    /**
     * Menyimpan potongan chunk ciphertext biner ke disk privat Laravel.
     *
     * @param string $rawCiphertextBytes Byte biner mentah chunk (Format A: Nonce || Cipher || Tag)
     * @param string|null $expectedHashSha256 Hash ekspektasi (jika dikirim oleh pengunggah untuk verifikasi)
     * @return array{storage_path: string, storage_hash_sha256: string, payload_length: int}
     *
     * @throws BchatAttachmentException Jika payload kosong, hash tidak cocok, atau gagal menulis disk
     */
    public function storeCiphertextChunk(string $rawCiphertextBytes, ?string $expectedHashSha256 = null): array
    {
        $payloadLength = strlen($rawCiphertextBytes);
        if ($payloadLength === 0) {
            throw new BchatAttachmentException(
                'Payload ciphertext biner kosong (0 byte ditolak mutlak).',
                'EMPTY_CIPHERTEXT_PAYLOAD',
                422
            );
        }

        // Kalkulasi hash SHA-256 fisik dari raw byte
        $calculatedHash = hash('sha256', $rawCiphertextBytes);

        if ($expectedHashSha256 !== null) {
            $cleanExpected = strtolower(trim($expectedHashSha256));
            if (!hash_equals($cleanExpected, $calculatedHash)) {
                throw new BchatAttachmentException(
                    'Hash SHA-256 fisik payload tidak cocok dengan hash yang diekspektasikan.',
                    'STORAGE_HASH_MISMATCH',
                    422
                );
            }
        }

        $storagePath = $this->generateStoragePath($calculatedHash);

        try {
            $disk = Storage::disk($this->diskName);

            // Reuse-if-valid: jika blob kanonikal sudah ada dan valid, hindari penimpaan in-place;
            // jika ada tetapi korup, fail-closed tanpa menghapus atau menimpanya.
            if ($disk->exists($storagePath)) {
                if ($this->hasValidBlobIntegrity($disk, $storagePath, $payloadLength, $calculatedHash)) {
                    return [
                        'storage_path'        => $storagePath,
                        'storage_hash_sha256' => $calculatedHash,
                        'payload_length'      => $payloadLength,
                    ];
                }

                throw new BchatAttachmentException(
                    'Berkas blob target sudah ada pada storage namun gagal verifikasi ukuran atau integritas SHA-256.',
                    'STORAGE_EXISTING_BLOB_CORRUPTED',
                    500
                );
            }

            return $this->writeChunkAtomicallyViaTemp(
                $disk,
                $storagePath,
                $rawCiphertextBytes,
                $payloadLength,
                $calculatedHash
            );
        } catch (BchatAttachmentException $e) {
            throw $e;
        } catch (Throwable $e) {
            throw new BchatAttachmentException(
                'Kesalahan sistem penyimpanan saat menyimpan ciphertext chunk: ' . $e->getMessage(),
                'STORAGE_WRITE_EXCEPTION',
                500,
                $e
            );
        }
    }

    /**
     * Menulis ciphertext ke temporary file terisolasi, memverifikasi integritasnya, lalu memindahkannya
     * secara non-overwrite hanya jika destination belum ada.
     *
     * @return array{storage_path: string, storage_hash_sha256: string, payload_length: int}
     */
    protected function writeChunkAtomicallyViaTemp(
        Filesystem $disk,
        string $storagePath,
        string $rawCiphertextBytes,
        int $payloadLength,
        string $calculatedHash
    ): array {
        $tmpPath = 'bchat_attachments/.tmp/' . $calculatedHash . '.' . Str::uuid()->toString() . '.part';

        try {
            $written = $disk->put($tmpPath, $rawCiphertextBytes);
            if ($written !== true) {
                throw new BchatAttachmentException(
                    'Gagal menuliskan file ciphertext ke temporary storage privat.',
                    'STORAGE_WRITE_FAILED',
                    500
                );
            }

            $this->assertVerifiedBlob($disk, $tmpPath, $payloadLength, $calculatedHash, 'TEMP');

            // Pastikan canonical target belum ada sebelum move(); jangan pernah menimpa target eksis.
            if ($disk->exists($storagePath)) {
                if ($this->hasValidBlobIntegrity($disk, $storagePath, $payloadLength, $calculatedHash)) {
                    return [
                        'storage_path'        => $storagePath,
                        'storage_hash_sha256' => $calculatedHash,
                        'payload_length'      => $payloadLength,
                    ];
                }

                throw new BchatAttachmentException(
                    'Berkas blob target sudah ada dalam keadaan korup sebelum pemindahan.',
                    'STORAGE_EXISTING_BLOB_CORRUPTED',
                    500
                );
            }

            $moved = $disk->move($tmpPath, $storagePath);
            if ($moved !== true) {
                throw new BchatAttachmentException(
                    'Gagal memindahkan file ciphertext sementara ke lokasi kanonikal.',
                    'STORAGE_MOVE_FAILED',
                    500
                );
            }

            $this->assertVerifiedBlob($disk, $storagePath, $payloadLength, $calculatedHash, 'FINAL');

            return [
                'storage_path'        => $storagePath,
                'storage_hash_sha256' => $calculatedHash,
                'payload_length'      => $payloadLength,
            ];
        } finally {
            $this->cleanupTemporaryFile($disk, $tmpPath);
        }
    }

    /**
     * Memeriksa apakah blob pada path tertentu ada dan cocok ukuran serta SHA-256-nya.
     */
    protected function hasValidBlobIntegrity(
        Filesystem $disk,
        string $path,
        int $expectedLength,
        string $expectedHash
    ): bool {
        if ((int) $disk->size($path) !== $expectedLength) {
            return false;
        }

        return $this->verifyChunkIntegrity($path, $expectedHash);
    }

    /**
     * Memastikan keberadaan, ukuran tepat, dan kecocokan SHA-256 berkas pada storage.
     */
    protected function assertVerifiedBlob(
        Filesystem $disk,
        string $path,
        int $expectedLength,
        string $expectedHash,
        string $stage
    ): void {
        if (!$disk->exists($path)) {
            throw new BchatAttachmentException(
                "Berkas ciphertext tahap {$stage} tidak ditemukan setelah operasi storage.",
                "STORAGE_{$stage}_MISSING",
                500
            );
        }

        if ((int) $disk->size($path) !== $expectedLength) {
            throw new BchatAttachmentException(
                "Ukuran berkas ciphertext tahap {$stage} tidak cocok dengan panjang payload.",
                "STORAGE_{$stage}_SIZE_MISMATCH",
                500
            );
        }

        if (!$this->verifyChunkIntegrity($path, $expectedHash)) {
            throw new BchatAttachmentException(
                "Hash SHA-256 berkas ciphertext tahap {$stage} tidak cocok dengan payload.",
                "STORAGE_{$stage}_HASH_MISMATCH",
                500
            );
        }
    }

    /**
     * Membersihkan hanya temporary file operasi saat ini tanpa pernah menyentuh target kanonikal
     * dan tanpa menyamarkan exception utama.
     */
    protected function cleanupTemporaryFile(Filesystem $disk, string $tmpPath): void
    {
        try {
            if (!$disk->exists($tmpPath)) {
                return;
            }

            $deleted = $disk->delete($tmpPath);
            if ($deleted !== true || $disk->exists($tmpPath)) {
                Log::warning('Gagal membersihkan temporary file chunk B-CHAT.', [
                    'tmp_path' => $tmpPath,
                ]);
            }
        } catch (Throwable $cleanupException) {
            Log::warning('Pengecualian saat membersihkan temporary file chunk B-CHAT.', [
                'tmp_path' => $tmpPath,
                'error'    => $cleanupException->getMessage(),
            ]);
        }
    }

    /**
     * Membaca potongan chunk ciphertext biner dari disk privat Laravel.
     *
     * @param string $storagePath Path relatif storage yang tersimpan di database
     * @return string Raw ciphertext bytes
     *
     * @throws BchatAttachmentException Jika path tidak aman, file tidak ditemukan, atau gagal dibaca
     */
    public function getCiphertextChunk(string $storagePath): string
    {
        $cleanPath = $this->sanitizeStoragePath($storagePath);

        try {
            $disk = Storage::disk($this->diskName);
            if (!$disk->exists($cleanPath)) {
                throw new BchatAttachmentException(
                    'Berkas chunk ciphertext tidak ditemukan pada media penyimpanan.',
                    'STORAGE_FILE_NOT_FOUND',
                    404
                );
            }

            $bytes = $disk->get($cleanPath);
            if ($bytes === null) {
                throw new BchatAttachmentException(
                    'Gagal membaca aliran byte dari media penyimpanan.',
                    'STORAGE_READ_FAILED',
                    500
                );
            }

            return $bytes;
        } catch (BchatAttachmentException $e) {
            throw $e;
        } catch (Throwable $e) {
            throw new BchatAttachmentException(
                'Kesalahan sistem penyimpanan saat membaca ciphertext chunk: ' . $e->getMessage(),
                'STORAGE_READ_EXCEPTION',
                500,
                $e
            );
        }
    }

    /**
     * Memverifikasi keberadaan chunk di disk privat.
     */
    public function hasChunk(string $storagePath): bool
    {
        $cleanPath = $this->sanitizeStoragePath($storagePath);
        return Storage::disk($this->diskName)->exists($cleanPath);
    }

    /**
     * Memverifikasi integritas fisik chunk at-rest (L-3 Storage Byte Integrity).
     */
    public function verifyChunkIntegrity(string $storagePath, string $expectedHash): bool
    {
        $bytes = $this->getCiphertextChunk($storagePath);
        $actualHash = hash('sha256', $bytes);
        return hash_equals(strtolower(trim($expectedHash)), $actualHash);
    }

    /**
     * Menghapus chunk ciphertext secara fisik dari disk privat jika ada.
     */
    public function deleteChunk(string $storagePath): bool
    {
        $cleanPath = $this->sanitizeStoragePath($storagePath);
        $disk = Storage::disk($this->diskName);
        if ($disk->exists($cleanPath)) {
            return $disk->delete($cleanPath);
        }
        return false;
    }

    /**
     * Menghasilkan blob_key kanonikal (SHA-256 dari storage_path tersanitasi).
     */
    public function generateBlobKey(string $storagePath): string
    {
        $cleanPath = $this->sanitizeStoragePath($storagePath);

        return hash('sha256', $cleanPath);
    }

    /**
     * Mengunci baris registry bchat_storage_blobs secara atomik melalui upsert + SELECT ... FOR UPDATE.
     * Wajib dipanggil di dalam DB::transaction aktif sebelum operasi mutasi file fisik.
     */
    public function lockCanonicalBlob(string $storagePath, ?string $expectedHashSha256 = null): BchatStorageBlob
    {
        $cleanPath = $this->sanitizeStoragePath($storagePath);
        $blobKey = hash('sha256', $cleanPath);
        $cleanHash = null;

        if ($expectedHashSha256 !== null && trim($expectedHashSha256) !== '') {
            $cleanHash = strtolower(trim($expectedHashSha256));
            if (!preg_match('/^[0-9a-f]{64}$/', $cleanHash)) {
                throw new BchatAttachmentException(
                    'Hash SHA-256 tidak valid untuk penguncian blob registry.',
                    'INVALID_HASH_FORMAT',
                    422
                );
            }

            if ($this->isCanonicalBlobPath($cleanPath) && $cleanPath !== $this->generateStoragePath($cleanHash)) {
                throw new BchatAttachmentException(
                    'Ketidaksesuaian antara storage_path kanonikal dan hash SHA-256 blob.',
                    'STORAGE_PATH_HASH_MISMATCH',
                    500
                );
            }
        }

        $now = now();
        DB::table('bchat_storage_blobs')->upsert(
            [[
                'blob_key'            => $blobKey,
                'storage_path'        => $cleanPath,
                'storage_hash_sha256' => $cleanHash,
                'payload_length'      => null,
                'status'              => BchatStorageBlob::STATUS_WRITING,
                'last_verified_at'    => null,
                'created_at'          => $now,
                'updated_at'          => $now,
            ]],
            ['blob_key'],
            ['updated_at']
        );

        /** @var BchatStorageBlob|null $lockedBlob */
        $lockedBlob = BchatStorageBlob::where('blob_key', $blobKey)
            ->lockForUpdate()
            ->first();

        if ($lockedBlob === null || $lockedBlob->storage_path !== $cleanPath) {
            throw new BchatAttachmentException(
                'Inkonsistensi registry blob: baris terkunci tidak ditemukan atau storage_path tidak cocok dengan blob_key.',
                'STORAGE_REGISTRY_INVARIANT',
                500
            );
        }

        return $lockedBlob;
    }

    /**
     * Memeriksa keberadaan, ukuran tepat, dan kecocokan SHA-256 blob pada disk privat.
     */
    public function isValidBlobOnDisk(string $storagePath, int $expectedLength, string $expectedHashSha256): bool
    {
        $cleanPath = $this->sanitizeStoragePath($storagePath);
        $cleanHash = strtolower(trim($expectedHashSha256));

        $disk = Storage::disk($this->diskName);
        if (!$disk->exists($cleanPath)) {
            return false;
        }

        return $this->hasValidBlobIntegrity($disk, $cleanPath, $expectedLength, $cleanHash);
    }

    /**
     * Menghapus chunk ciphertext secara fisik dan memverifikasi file benar-benar sudah hilang.
     * Melempar exception jika penghapusan gagal atau file masih tersisa di disk.
     */
    public function deleteVerifiedChunk(string $storagePath): bool
    {
        $cleanPath = $this->sanitizeStoragePath($storagePath);
        $disk = Storage::disk($this->diskName);

        if (!$disk->exists($cleanPath)) {
            return true;
        }

        $deleted = $disk->delete($cleanPath);
        if ($deleted !== true || $disk->exists($cleanPath)) {
            throw new BchatAttachmentException(
                'Gagal menghapus berkas ciphertext dari storage privat atau file masih tersisa.',
                'STORAGE_DELETE_FAILED',
                500
            );
        }

        return true;
    }

    /**
     * Menghapus sisa blob korup yatim (wajib hanya dipanggil setelah verifikasi tidak ada referensi DB di bawah X-lock).
     */
    public function deleteCorruptUnreferencedTarget(string $storagePath): void
    {
        $this->deleteVerifiedChunk($storagePath);
    }

    /**
     * Memeriksa apakah path mengikuti pola blob kanonikal B-CHAT:
     * bchat_attachments/{2-hex}/{64-hex}.bin
     */
    public function isCanonicalBlobPath(string $storagePath): bool
    {
        $clean = trim(str_replace('\\', '/', $storagePath));

        return preg_match('#^bchat_attachments/([0-9a-f]{2})/\1[0-9a-f]{62}\.bin$#', $clean) === 1;
    }

    /**
     * Mengekstrak hash SHA-256 64-hex dari path blob kanonikal yang valid.
     */
    public function extractHashFromCanonicalBlobPath(string $storagePath): ?string
    {
        $clean = trim(str_replace('\\', '/', $storagePath));
        if (preg_match('#^bchat_attachments/([0-9a-f]{2})/(\1[0-9a-f]{62})\.bin$#', $clean, $matches) !== 1) {
            return null;
        }

        return $matches[2];
    }

    /**
     * Memeriksa apakah path merupakan temporary file hasil penulisan atomik B-CHAT:
     * bchat_attachments/.tmp/{64-hex}.{uuid}.part
     */
    public function isTemporaryPartPath(string $storagePath): bool
    {
        $clean = trim(str_replace('\\', '/', $storagePath));

        return preg_match(
            '#^bchat_attachments/\.tmp/[0-9a-f]{64}\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.part$#i',
            $clean
        ) === 1;
    }

    /**
     * Mendaftar seluruh berkas di bawah direktori bchat_attachments/ pada disk privat.
     *
     * @return array<int, string>
     */
    public function listAttachmentFiles(): array
    {
        $files = Storage::disk($this->diskName)->allFiles('bchat_attachments');

        return array_values(array_map(
            static fn (string $path): string => trim(str_replace('\\', '/', $path)),
            $files
        ));
    }

    /**
     * Membaca timestamp modifikasi terakhir berkas storage (UNIX epoch seconds).
     */
    public function lastModifiedTimestamp(string $storagePath): int
    {
        $cleanPath = $this->sanitizeStoragePath($storagePath);

        return (int) Storage::disk($this->diskName)->lastModified($cleanPath);
    }

    /**
     * Validasi mitigasi path traversal untuk mencegah akses di luar direktori kanonikal.
     */
    public function sanitizeStoragePath(string $path): string
    {
        $clean = trim(str_replace('\\', '/', $path));

        // Larang path traversal, path absolut Windows/Unix, atau null-byte injection
        if (
            str_contains($clean, '..') ||
            str_starts_with($clean, '/') ||
            str_contains($clean, ':') ||
            str_contains($clean, "\0")
        ) {
            throw new BchatAttachmentException(
                'Akses path tidak sah terdeteksi (path traversal prohibited).',
                'INVALID_STORAGE_PATH',
                400
            );
        }

        // Wajib berada di dalam direktori bchat_attachments/
        if (!str_starts_with($clean, 'bchat_attachments/')) {
            throw new BchatAttachmentException(
                'Storage path berada di luar direktori aman lampiran.',
                'INVALID_STORAGE_DIRECTORY',
                400
            );
        }

        return $clean;
    }
}

