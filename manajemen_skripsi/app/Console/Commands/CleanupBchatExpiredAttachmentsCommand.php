<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Models\BchatAttachment;
use App\Models\BchatAttachmentChunk;
use App\Models\BchatStorageBlob;
use App\Models\BchatUploadSession;
use App\Services\BchatAttachmentService;
use Illuminate\Cache\Lock;
use Illuminate\Cache\NoLock;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Symfony\Component\Console\Input\ArgvInput;
use Throwable;

class CleanupBchatExpiredAttachmentsCommand extends Command
{
    public const LOCK_KEY = 'bchat:cleanup-attachments:run';
    public const LOCK_TTL_SECONDS = 900;
    public const TIME_BUDGET_SECONDS = 420;
    public const MAX_ATTEMPTS = 6;
    public const ORPHAN_PENDING_HOURS = 24;
    public const DISK_GRACE_HOURS = 3;
    public const BATCH_SIZE = 50;

    /**
     * Nama dan tanda tangan perintah console.
     *
     * @var string
     */
    protected $signature = 'bchat:cleanup-attachments
                            {--limit=100 : Maksimal entitas per tahap yang dibersihkan per eksekusi}
                            {--replay-exhausted : Reset status exhausted pada lampiran ORPHANED (message_id NULL) sebelum Pass 3}
                            {--attachment-id= : Mode scoped ketat: jalankan hanya Pass 3 untuk tepat satu attachment ID ORPHANED (melewati Pass 1, 2, dan 4)}';

    /**
     * Deskripsi perintah console.
     *
     * @var string
     */
    protected $description = 'Membersihkan sesi unggah B-CHAT kedaluwarsa, chunk ORPHANED, serta blob/temp yatim secara aman dan idempoten';

    /**
     * Eksekusi perintah pembersihan lampiran kedaluwarsa.
     */
    public function handle(BchatAttachmentService $attachmentService): int
    {
        $attachmentIdOccurrences = $this->countAttachmentIdOptionOccurrences();
        if ($attachmentIdOccurrences > 1) {
            $this->error("Opsi --attachment-id hanya boleh diberikan tepat satu kali (ditemukan {$attachmentIdOccurrences} kemunculan).");

            return Command::FAILURE;
        }

        $rawAttachmentId = $this->option('attachment-id');
        $isScopedMode = $attachmentIdOccurrences === 1
            || $rawAttachmentId !== null
            || $this->input->hasParameterOption('--attachment-id', true);
        $scopedAttachmentId = null;

        if ($isScopedMode) {
            if ((bool) $this->option('replay-exhausted')) {
                $this->error('Opsi --replay-exhausted tidak dapat digabungkan dengan mode scoped --attachment-id.');

                return Command::FAILURE;
            }

            $scopedAttachmentId = $this->parsePositiveAttachmentId($rawAttachmentId);
            if ($scopedAttachmentId === null) {
                $this->error('Nilai --attachment-id tidak valid (wajib tepat satu bilangan bulat positif).');

                return Command::FAILURE;
            }
        }

        $rawLimit = $this->option('limit');
        $limit = (is_numeric($rawLimit) && (int) $rawLimit > 0) ? min(500, (int) $rawLimit) : 100;

        $lock = Cache::lock(self::LOCK_KEY, self::LOCK_TTL_SECONDS);
        if ($lock instanceof NoLock || !($lock instanceof Lock) || !method_exists($lock, 'isOwnedByCurrentProcess')) {
            Log::error('Cache lock driver tidak mendukung verifikasi kepemilikan yang aman; cleanup B-CHAT dibatalkan (fail-closed).', [
                'lock_class' => get_class($lock),
            ]);
            $this->error('Driver cache lock tidak mendukung verifikasi kepemilikan yang aman.');

            return Command::FAILURE;
        }

        if (!$lock->get()) {
            $this->info('Eksekusi cleanup B-CHAT lain sedang memegang lock aktif; keluar dengan aman.');

            return Command::SUCCESS;
        }

        $startedAt = now();
        $canContinue = static fn (): bool => $startedAt->diffInSeconds(now()) < self::TIME_BUDGET_SECONDS
            && $lock->isOwnedByCurrentProcess();

        $metrics = [
            'replayed'         => 0,
            'expired_sessions' => 0,
            'orphaned_pending' => 0,
            'deleted_chunks'   => 0,
            'deleted_blobs'    => 0,
            'healed_blobs'     => 0,
            'deleted_temps'    => 0,
            'failed_items'     => 0,
        ];

        $scopedPassed = true;

        try {
            if ($isScopedMode) {
                $scopedPassed = $this->runScopedPass3Attachment($scopedAttachmentId, $attachmentService, $canContinue, $metrics);
            } else {
                if ((bool) $this->option('replay-exhausted') && $canContinue()) {
                    $metrics['replayed'] = $this->replayExhaustedAttachments($limit);
                }

                if ($canContinue()) {
                    $metrics['expired_sessions'] = $this->runPass1ExpiredSessions($limit, $canContinue);
                }

                if ($canContinue()) {
                    $metrics['orphaned_pending'] = $this->runPass2StalePendingAttachments($limit, $canContinue);
                }

                if ($canContinue()) {
                    $this->runPass3OrphanChunks($limit, $attachmentService, $canContinue, $metrics);
                }

                if ($canContinue()) {
                    $this->runPass4DiskReconciliation($limit, $attachmentService, $canContinue, $metrics);
                }
            }
        } finally {
            try {
                $lock->release();
            } catch (Throwable $releaseErr) {
                Log::warning('Gagal melepas Cache::lock cleanup B-CHAT.', [
                    'error' => $this->sanitizeErrorMessage($releaseErr->getMessage()),
                ]);
            }
        }

        if ($isScopedMode) {
            $this->info(sprintf(
                'Cleanup B-CHAT scoped (attachment_id=%d): chunks=%d, blobs=%d, failed=%d.',
                $scopedAttachmentId,
                $metrics['deleted_chunks'],
                $metrics['deleted_blobs'],
                $metrics['failed_items']
            ));

            return ($scopedPassed && $metrics['failed_items'] === 0) ? Command::SUCCESS : Command::FAILURE;
        }

        $this->info(sprintf(
            'Cleanup B-CHAT selesai: replayed=%d, sessions=%d, pending_orphaned=%d, chunks=%d, blobs=%d, healed=%d, temps=%d, failed=%d.',
            $metrics['replayed'],
            $metrics['expired_sessions'],
            $metrics['orphaned_pending'],
            $metrics['deleted_chunks'],
            $metrics['deleted_blobs'],
            $metrics['healed_blobs'],
            $metrics['deleted_temps'],
            $metrics['failed_items']
        ));

        return $metrics['failed_items'] > 0 ? Command::FAILURE : Command::SUCCESS;
    }

    /**
     * Menghitung jumlah kemunculan opsi --attachment-id pada token argumen mentah sebelum
     * parser skalar Symfony Console menimpa nilai duplikat.
     */
    protected function countAttachmentIdOptionOccurrences(): int
    {
        if (!($this->input instanceof ArgvInput)) {
            return 0;
        }

        $occurrences = 0;
        foreach ($this->input->getRawTokens(false) as $token) {
            if ($token === '--') {
                break;
            }

            if ($token === '--attachment-id' || str_starts_with($token, '--attachment-id=')) {
                $occurrences++;
            }
        }

        return $occurrences;
    }

    /**
     * Memvalidasi tepat satu bilangan bulat positif tanpa spasi, desimal, atau multi-nilai.
     */
    protected function parsePositiveAttachmentId(mixed $rawValue): ?int
    {
        if (is_int($rawValue)) {
            return $rawValue > 0 ? $rawValue : null;
        }

        if (!is_string($rawValue) || $rawValue === '') {
            return null;
        }

        if (preg_match('/^[1-9][0-9]*$/', $rawValue) !== 1) {
            return null;
        }

        $parsed = filter_var($rawValue, FILTER_VALIDATE_INT);
        if ($parsed === false || $parsed <= 0) {
            return null;
        }

        return $parsed;
    }

    /**
     * Menjalankan Pass 3 secara eksklusif untuk satu attachment ID terverifikasi fail-closed.
     * Pass 1, Pass 2, dan Pass 4 tidak pernah dipanggil pada jalur ini.
     */
    protected function runScopedPass3Attachment(
        int $attachmentId,
        BchatAttachmentService $attachmentService,
        callable $canContinue,
        array &$metrics
    ): bool {
        try {
            $validationError = DB::transaction(function () use ($attachmentId): ?string {
                $lockedAtt = BchatAttachment::where('id', $attachmentId)
                    ->lockForUpdate()
                    ->first();

                if (!$lockedAtt) {
                    return "Attachment target ID {$attachmentId} tidak ditemukan.";
                }

                if ($lockedAtt->status !== 'ORPHANED') {
                    return "Attachment ID {$attachmentId} berstatus [{$lockedAtt->status}], wajib ORPHANED.";
                }

                if ($lockedAtt->message_id !== null) {
                    return "Attachment ID {$attachmentId} masih terikat pada message_id {$lockedAtt->message_id} dan dilarang dihapus oleh Pass 3.";
                }

                if ($lockedAtt->cleanup_exhausted_at !== null) {
                    return "Attachment ID {$attachmentId} sudah berstatus exhausted.";
                }

                if ($lockedAtt->cleanup_next_attempt_at !== null && $lockedAtt->cleanup_next_attempt_at->gt(now())) {
                    return "Attachment ID {$attachmentId} masih dalam jendela backoff retry hingga {$lockedAtt->cleanup_next_attempt_at->toIso8601String()}.";
                }

                return null;
            }, 3);
        } catch (Throwable $e) {
            $this->error("Gagal mengunci atau memverifikasi attachment target ID {$attachmentId}: {$this->sanitizeErrorMessage($e->getMessage())}");

            return false;
        }

        if ($validationError !== null) {
            $this->error($validationError);

            return false;
        }

        if (!$canContinue()) {
            $this->error('Batas waktu atau kepemilikan cache lock tidak lagi valid sebelum eksekusi Pass 3 scoped.');

            return false;
        }

        $this->processPass3Attachment($attachmentId, $attachmentService, $canContinue, $metrics);

        if (!$canContinue() && $metrics['failed_items'] === 0) {
            $this->error('Eksekusi Pass 3 scoped terhenti sebelum selesai karena time budget atau cache lock.');

            return false;
        }

        return $metrics['failed_items'] === 0;
    }

    /**
     * Mereset hanya lampiran ORPHANED (message_id NULL) yang mencapai batas retry.
     */
    protected function replayExhaustedAttachments(int $limit): int
    {
        return DB::transaction(function () use ($limit): int {
            $candidates = BchatAttachment::where('status', 'ORPHANED')
                ->whereNull('message_id')
                ->whereNotNull('cleanup_exhausted_at')
                ->orderBy('id', 'asc')
                ->limit($limit)
                ->lockForUpdate()
                ->get();

            $resetCount = 0;
            foreach ($candidates as $att) {
                if ($att->message_id !== null || $att->status !== 'ORPHANED') {
                    continue;
                }
                $att->cleanup_attempts = 0;
                $att->cleanup_next_attempt_at = null;
                $att->cleanup_last_error = null;
                $att->cleanup_exhausted_at = null;
                $att->save();
                $resetCount++;
            }

            return $resetCount;
        }, 3);
    }

    /**
     * Pass 1: Transisi sesi unggah kedaluwarsa (tanpa lampiran ATTACHED/ber-message_id) menjadi EXPIRED
     * dan lampiran PENDING_MESSAGE miliknya menjadi ORPHANED. Urutan lock: US -> A.
     */
    protected function runPass1ExpiredSessions(int $limit, callable $canContinue): int
    {
        $lastId = 0;
        $processed = 0;
        $cleanedSessions = 0;

        while ($processed < $limit && $canContinue()) {
            $batchLimit = min(self::BATCH_SIZE, $limit - $processed);
            $sessions = BchatUploadSession::whereIn('status', ['UPLOADING', 'FAILED_ABANDONED'])
                ->whereNotNull('expires_at')
                ->where('expires_at', '<', now())
                ->whereDoesntHave('attachments', function ($q): void {
                    $q->whereNotNull('message_id')
                        ->orWhere('status', 'ATTACHED');
                })
                ->where('id', '>', $lastId)
                ->orderBy('id', 'asc')
                ->limit($batchLimit)
                ->get(['id']);

            if ($sessions->isEmpty()) {
                break;
            }

            foreach ($sessions as $session) {
                if (!$canContinue()) {
                    break 2;
                }

                $lastId = (int) $session->id;
                $processed++;

                try {
                    $updated = DB::transaction(function () use ($session): bool {
                        $lockedSession = BchatUploadSession::where('id', $session->id)
                            ->lockForUpdate()
                            ->first();

                        if (
                            !$lockedSession
                            || !in_array($lockedSession->status, ['UPLOADING', 'FAILED_ABANDONED'], true)
                            || $lockedSession->expires_at === null
                            || !$lockedSession->expires_at->lt(now())
                        ) {
                            return false;
                        }

                        $attachments = BchatAttachment::where('upload_session_id', $lockedSession->id)
                            ->orderBy('id', 'asc')
                            ->lockForUpdate()
                            ->get();

                        foreach ($attachments as $attachment) {
                            if ($attachment->message_id !== null || $attachment->status === 'ATTACHED') {
                                return false;
                            }
                        }

                        foreach ($attachments as $attachment) {
                            if ($attachment->status === 'PENDING_MESSAGE' && $attachment->message_id === null) {
                                $attachment->status = 'ORPHANED';
                                $attachment->save();
                            }
                        }

                        $lockedSession->status = 'EXPIRED';
                        $lockedSession->save();

                        return true;
                    }, 3);

                    if ($updated) {
                        $cleanedSessions++;
                    }
                } catch (Throwable $e) {
                    $this->warn("Pass 1 gagal pada sesi unggah ID {$session->id}: {$this->sanitizeErrorMessage($e->getMessage())}");
                }
            }
        }

        return $cleanedSessions;
    }

    /**
     * Pass 2: Lampiran PENDING_MESSAGE tanpa message_id melewati batas 24 jam menjadi ORPHANED.
     */
    protected function runPass2StalePendingAttachments(int $limit, callable $canContinue): int
    {
        $lastId = 0;
        $processed = 0;
        $transitioned = 0;
        $cutoff = now()->subHours(self::ORPHAN_PENDING_HOURS);

        while ($processed < $limit && $canContinue()) {
            $batchLimit = min(self::BATCH_SIZE, $limit - $processed);
            $candidates = BchatAttachment::where('status', 'PENDING_MESSAGE')
                ->whereNull('message_id')
                ->where('created_at', '<', $cutoff)
                ->where('id', '>', $lastId)
                ->orderBy('id', 'asc')
                ->limit($batchLimit)
                ->get(['id']);

            if ($candidates->isEmpty()) {
                break;
            }

            foreach ($candidates as $candidate) {
                if (!$canContinue()) {
                    break 2;
                }

                $lastId = (int) $candidate->id;
                $processed++;

                try {
                    $updated = DB::transaction(function () use ($candidate, $cutoff): bool {
                        $locked = BchatAttachment::where('id', $candidate->id)
                            ->lockForUpdate()
                            ->first();

                        if (
                            !$locked
                            || $locked->message_id !== null
                            || $locked->status !== 'PENDING_MESSAGE'
                            || $locked->created_at === null
                            || !$locked->created_at->lt($cutoff)
                        ) {
                            return false;
                        }

                        $locked->status = 'ORPHANED';
                        $locked->save();

                        return true;
                    }, 3);

                    if ($updated) {
                        $transitioned++;
                    }
                } catch (Throwable $e) {
                    $this->warn("Pass 2 gagal pada lampiran ID {$candidate->id}: {$this->sanitizeErrorMessage($e->getMessage())}");
                }
            }
        }

        return $transitioned;
    }

    /**
     * Pass 3: Bersihkan chunk milik lampiran ORPHANED (message_id NULL).
     * Urutan lock per chunk: A -> AC -> SB.
     */
    protected function runPass3OrphanChunks(
        int $limit,
        BchatAttachmentService $attachmentService,
        callable $canContinue,
        array &$metrics
    ): void {
        $remaining = $limit;

        foreach (['FRESH', 'DUE_RETRY'] as $mode) {
            $lastId = 0;

            while ($remaining > 0 && $canContinue()) {
                $batchLimit = min(self::BATCH_SIZE, $remaining);

                $query = BchatAttachment::where('status', 'ORPHANED')
                    ->whereNull('message_id')
                    ->whereNull('cleanup_exhausted_at')
                    ->whereHas('chunks')
                    ->where('id', '>', $lastId)
                    ->orderBy('id', 'asc');

                if ($mode === 'FRESH') {
                    $query->whereNull('cleanup_next_attempt_at');
                } else {
                    $query->whereNotNull('cleanup_next_attempt_at')
                        ->where('cleanup_next_attempt_at', '<=', now());
                }

                $targets = $query->limit($batchLimit)->get(['id']);
                if ($targets->isEmpty()) {
                    break;
                }

                foreach ($targets as $target) {
                    if (!$canContinue() || $remaining <= 0) {
                        break 3;
                    }

                    $lastId = (int) $target->id;
                    $remaining--;

                    $this->processPass3Attachment((int) $target->id, $attachmentService, $canContinue, $metrics);
                }
            }
        }
    }

    /**
     * Memproses seluruh chunk kandidat untuk satu attachment ORPHANED (message_id NULL).
     * Kegagalan satu chunk langsung menghentikan pemrosesan attachment tersebut pada run ini.
     */
    protected function processPass3Attachment(
        int $attachmentId,
        BchatAttachmentService $attachmentService,
        callable $canContinue,
        array &$metrics
    ): void {
        $chunkIds = BchatAttachmentChunk::where('attachment_id', $attachmentId)
            ->orderBy('id', 'asc')
            ->pluck('id');

        $interrupted = false;

        foreach ($chunkIds as $chunkId) {
            if (!$canContinue()) {
                $interrupted = true;
                break;
            }

            $outcome = $this->cleanupSingleChunkPass3($attachmentId, (int) $chunkId, $attachmentService);

            if ($outcome['error'] !== null) {
                $metrics['failed_items']++;
                $this->recordBackoffFailure($attachmentId, $outcome['error']);

                return;
            }

            if ($outcome['deleted_chunk']) {
                $metrics['deleted_chunks']++;
            }
            if ($outcome['deleted_blob']) {
                $metrics['deleted_blobs']++;
            }
        }

        if (!$interrupted) {
            $this->resetBackoffMetadataIfClean($attachmentId);
        }
    }

    /**
     * Membersihkan satu chunk dalam transaksi terisolasi (Urutan lock: A -> AC -> SB).
     * Nol consistent/plain SELECT sebelum X-lock SB diperoleh.
     *
     * @return array{deleted_chunk: bool, deleted_blob: bool, error: ?string}
     */
    protected function cleanupSingleChunkPass3(
        int $attachmentId,
        int $chunkId,
        BchatAttachmentService $attachmentService
    ): array {
        $deletedChunk = false;
        $deletedBlob = false;

        try {
            DB::transaction(function () use (
                $attachmentId,
                $chunkId,
                $attachmentService,
                &$deletedChunk,
                &$deletedBlob
            ): void {
                // 1. Kunci attachment (A) dan validasi invarian P0-02 serta ATTACHED
                $lockedAtt = BchatAttachment::where('id', $attachmentId)
                    ->lockForUpdate()
                    ->first();

                if (!$lockedAtt || $lockedAtt->message_id !== null || $lockedAtt->status !== 'ORPHANED') {
                    return;
                }

                // 2. Kunci chunk target (AC) & pastikan masih dimiliki attachment ini
                $lockedChunk = BchatAttachmentChunk::where('id', $chunkId)
                    ->where('attachment_id', $attachmentId)
                    ->lockForUpdate()
                    ->first();

                if (!$lockedChunk) {
                    return;
                }

                $cleanPath = $attachmentService->sanitizeStoragePath((string) $lockedChunk->storage_path);

                // 3. Kunci registry blob (SB) - tidak ada plain SELECT sebelum baris ini
                $lockedBlob = $attachmentService->lockCanonicalBlob($cleanPath, $lockedChunk->storage_hash_sha256);

                // 4. ReadView consistent read terbentuk SESUDAH X-lock SB
                $stillReferenced = BchatAttachmentChunk::where('storage_path', $cleanPath)
                    ->where('id', '!=', $lockedChunk->id)
                    ->exists();

                // Kondisi 1: Referensi chunk lain masih ada -> hapus hanya chunk target
                if ($stillReferenced) {
                    $lockedChunk->delete();
                    $deletedChunk = true;

                    return;
                }

                // Kondisi 3: Tidak ada referensi lain & file fisik sudah hilang -> bersihkan chunk & SB
                if (!$attachmentService->hasChunk($cleanPath)) {
                    $lockedChunk->delete();
                    $lockedBlob->delete();
                    $deletedChunk = true;
                    $deletedBlob = true;

                    return;
                }

                // Kondisi 2 & 4: Tidak ada referensi lain & file masih ada -> DELETING, delete, verify
                $lockedBlob->status = BchatStorageBlob::STATUS_DELETING;
                $lockedBlob->save();

                $attachmentService->deleteVerifiedChunk($cleanPath);

                $lockedChunk->delete();
                $lockedBlob->delete();
                $deletedChunk = true;
                $deletedBlob = true;
            }, 3);

            return [
                'deleted_chunk' => $deletedChunk,
                'deleted_blob'  => $deletedBlob,
                'error'         => null,
            ];
        } catch (Throwable $e) {
            return [
                'deleted_chunk' => false,
                'deleted_blob'  => false,
                'error'         => $this->sanitizeErrorMessage($e->getMessage()),
            ];
        }
    }

    /**
     * Pass 4: Rekonsiliasi file kanonikal (.bin > 3 jam), registry yatim tanpa file/chunk, dan .tmp/*.part > 3 jam.
     */
    protected function runPass4DiskReconciliation(
        int $limit,
        BchatAttachmentService $attachmentService,
        callable $canContinue,
        array &$metrics
    ): void {
        $graceCutoff = now()->subHours(self::DISK_GRACE_HOURS);
        $graceCutoffTs = $graceCutoff->getTimestamp();
        $processed = 0;

        try {
            $files = $attachmentService->listAttachmentFiles();
        } catch (Throwable $e) {
            $metrics['failed_items']++;
            $this->warn("Pass 4 gagal mendaftar berkas disk: {$this->sanitizeErrorMessage($e->getMessage())}");

            return;
        }

        foreach ($files as $filePath) {
            if ($processed >= $limit || !$canContinue()) {
                break;
            }

            // A. Pembersihan .tmp/*.part kedaluwarsa > 3 jam
            if ($attachmentService->isTemporaryPartPath($filePath)) {
                try {
                    if ($attachmentService->lastModifiedTimestamp($filePath) <= $graceCutoffTs) {
                        $processed++;
                        $attachmentService->deleteVerifiedChunk($filePath);
                        $metrics['deleted_temps']++;
                    }
                } catch (Throwable $e) {
                    $metrics['failed_items']++;
                    $this->warn("Pass 4 gagal hapus temp file [{$filePath}]: {$this->sanitizeErrorMessage($e->getMessage())}");
                }
                continue;
            }

            // B. Hanya proses berkas blob kanonikal .bin yang sudah melewati grace period > 3 jam
            if (!$attachmentService->isCanonicalBlobPath($filePath)) {
                continue;
            }

            try {
                if ($attachmentService->lastModifiedTimestamp($filePath) > $graceCutoffTs) {
                    continue;
                }
            } catch (Throwable) {
                continue;
            }

            $processed++;
            $extractedHash = $attachmentService->extractHashFromCanonicalBlobPath($filePath);

            try {
                DB::transaction(function () use (
                    $filePath,
                    $extractedHash,
                    $graceCutoffTs,
                    $attachmentService,
                    &$metrics
                ): void {
                    // Kunci SB terlebih dahulu (0 plain SELECT sebelum baris ini)
                    $lockedBlob = $attachmentService->lockCanonicalBlob($filePath, $extractedHash);

                    // Non-locking SELECT pada AC sesudah X-lock SB (mencegah siklus SB <-> AC)
                    $hasAnyChunk = BchatAttachmentChunk::where('storage_path', $filePath)->exists();

                    if ($hasAnyChunk) {
                        if ($lockedBlob->status === BchatStorageBlob::STATUS_WRITING) {
                            $lockedBlob->status = BchatStorageBlob::STATUS_UNVERIFIED;
                            $lockedBlob->last_verified_at = null;
                            $lockedBlob->save();
                            $metrics['healed_blobs']++;
                        }

                        return;
                    }

                    if (!$attachmentService->hasChunk($filePath)) {
                        $lockedBlob->delete();
                        $metrics['deleted_blobs']++;

                        return;
                    }

                    if ($attachmentService->lastModifiedTimestamp($filePath) > $graceCutoffTs) {
                        if ($lockedBlob->status === BchatStorageBlob::STATUS_WRITING) {
                            $lockedBlob->delete();
                        }

                        return;
                    }

                    $lockedBlob->status = BchatStorageBlob::STATUS_DELETING;
                    $lockedBlob->save();

                    $attachmentService->deleteVerifiedChunk($filePath);

                    $lockedBlob->delete();
                    $metrics['deleted_blobs']++;
                }, 3);
            } catch (Throwable $e) {
                $metrics['failed_items']++;
                $this->warn("Pass 4 gagal rekonsiliasi blob [{$filePath}]: {$this->sanitizeErrorMessage($e->getMessage())}");
            }
        }

        // C. Sweep registry yatim (baris bchat_storage_blobs lama > 3 jam yang file & chunk-nya sama-sama sudah hilang)
        $this->sweepOrphanRegistryRows($limit - $processed, $graceCutoff, $attachmentService, $canContinue, $metrics);
    }

    /**
     * Menghapus baris bchat_storage_blobs lama tanpa chunk maupun file fisik.
     */
    protected function sweepOrphanRegistryRows(
        int $remaining,
        Carbon $graceCutoff,
        BchatAttachmentService $attachmentService,
        callable $canContinue,
        array &$metrics
    ): void {
        if ($remaining <= 0) {
            return;
        }

        $lastKey = '';
        while ($remaining > 0 && $canContinue()) {
            $batchLimit = min(self::BATCH_SIZE, $remaining);
            $blobs = BchatStorageBlob::where('updated_at', '<=', $graceCutoff)
                ->where('blob_key', '>', $lastKey)
                ->orderBy('blob_key', 'asc')
                ->limit($batchLimit)
                ->get(['blob_key']);

            if ($blobs->isEmpty()) {
                break;
            }

            foreach ($blobs as $blob) {
                if (!$canContinue() || $remaining <= 0) {
                    break 2;
                }

                $lastKey = (string) $blob->blob_key;
                $remaining--;

                try {
                    DB::transaction(function () use ($lastKey, $graceCutoff, $attachmentService, &$metrics): void {
                        $lockedBlob = BchatStorageBlob::where('blob_key', $lastKey)
                            ->lockForUpdate()
                            ->first();

                        if (!$lockedBlob || $lockedBlob->updated_at === null || $lockedBlob->updated_at->gt($graceCutoff)) {
                            return;
                        }

                        $cleanPath = $attachmentService->sanitizeStoragePath((string) $lockedBlob->storage_path);
                        $hasAnyChunk = BchatAttachmentChunk::where('storage_path', $cleanPath)->exists();

                        if (!$hasAnyChunk && !$attachmentService->hasChunk($cleanPath)) {
                            $lockedBlob->delete();
                            $metrics['deleted_blobs']++;
                        }
                    }, 3);
                } catch (Throwable $e) {
                    $metrics['failed_items']++;
                    $this->warn("Pass 4 gagal sweep registry [{$lastKey}]: {$this->sanitizeErrorMessage($e->getMessage())}");
                }
            }
        }
    }

    /**
     * Mencatat kegagalan cleanup dan menghitung backoff deterministik di luar transaksi chunk.
     */
    protected function recordBackoffFailure(int $attachmentId, string $errorMessage): void
    {
        try {
            DB::transaction(function () use ($attachmentId, $errorMessage): void {
                $locked = BchatAttachment::where('id', $attachmentId)
                    ->lockForUpdate()
                    ->first();

                if (!$locked || $locked->message_id !== null || $locked->status !== 'ORPHANED') {
                    return;
                }

                $attempts = ((int) $locked->cleanup_attempts) + 1;
                $locked->cleanup_attempts = $attempts;
                $locked->cleanup_last_error = $errorMessage;

                if ($attempts >= self::MAX_ATTEMPTS) {
                    $locked->cleanup_next_attempt_at = null;
                    $locked->cleanup_exhausted_at = now();
                    Log::error('Lampiran ORPHANED B-CHAT mencapai batas maksimal retry cleanup (exhausted).', [
                        'attachment_id' => $locked->id,
                        'attempts'      => $attempts,
                        'error'         => $errorMessage,
                    ]);
                } else {
                    $delaySeconds = min(86400, 3600 * (2 ** $attempts));
                    $locked->cleanup_next_attempt_at = now()->addSeconds($delaySeconds);
                }

                $locked->save();
            }, 3);
        } catch (Throwable $backoffErr) {
            Log::warning('Gagal memperbarui metadata backoff cleanup B-CHAT.', [
                'attachment_id' => $attachmentId,
                'error'         => $this->sanitizeErrorMessage($backoffErr->getMessage()),
            ]);
        }
    }

    /**
     * Mereset metadata backoff setelah seluruh chunk milik attachment ORPHANED bersih,
     * sambil tetap mempertahankan baris metadata attachment ORPHANED.
     */
    protected function resetBackoffMetadataIfClean(int $attachmentId): void
    {
        try {
            DB::transaction(function () use ($attachmentId): void {
                $locked = BchatAttachment::where('id', $attachmentId)
                    ->lockForUpdate()
                    ->first();

                if (!$locked || $locked->message_id !== null || $locked->status !== 'ORPHANED') {
                    return;
                }

                if (BchatAttachmentChunk::where('attachment_id', $attachmentId)->exists()) {
                    return;
                }

                if (
                    (int) $locked->cleanup_attempts === 0
                    && $locked->cleanup_next_attempt_at === null
                    && $locked->cleanup_last_error === null
                    && $locked->cleanup_exhausted_at === null
                ) {
                    return;
                }

                $locked->cleanup_attempts = 0;
                $locked->cleanup_next_attempt_at = null;
                $locked->cleanup_last_error = null;
                $locked->cleanup_exhausted_at = null;
                $locked->save();
            }, 3);
        } catch (Throwable $e) {
            Log::warning('Gagal mereset metadata backoff lampiran B-CHAT.', [
                'attachment_id' => $attachmentId,
                'error'         => $this->sanitizeErrorMessage($e->getMessage()),
            ]);
        }
    }

    /**
     * Sanitasi pesan error UTF-8 aman (tanpa karakter kontrol, <= 500 karakter).
     */
    protected function sanitizeErrorMessage(string $message): string
    {
        $clean = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $message) ?? $message;
        $clean = trim($clean);
        if ($clean === '') {
            return 'UNKNOWN_CLEANUP_ERROR';
        }

        return mb_substr($clean, 0, 500, 'UTF-8');
    }
}
