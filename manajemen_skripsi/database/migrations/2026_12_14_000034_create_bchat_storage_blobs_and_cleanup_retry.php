<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        // Pra-cek tabel prasyarat wajib secara fail-closed sebelum pra-cek backfill maupun DDL.
        $missingTables = [];
        foreach (['bchat_attachments', 'bchat_attachment_chunks'] as $requiredTable) {
            if (!Schema::hasTable($requiredTable)) {
                $missingTables[] = $requiredTable;
            }
        }
        if ($missingTables !== []) {
            throw new RuntimeException(
                'Migration B-CHAT membutuhkan tabel prasyarat yang belum tersedia: ' . implode(', ', $missingTables) . '.'
            );
        }

        // Pra-cek konsistensi backfill sebelum mengubah skema:
        // Jika terdapat duplikasi blob_key/path dengan hash atau payload_length bertentangan, hentikan fail-closed.
        $backfillRows = [];
        if (Schema::hasTable('bchat_attachment_chunks')) {
            $seenByBlobKey = [];

            DB::table('bchat_attachment_chunks')
                ->select(['id', 'storage_path', 'storage_hash_sha256', 'payload_length', 'created_at', 'updated_at'])
                ->orderBy('id', 'asc')
                ->chunk(500, function ($chunks) use (&$seenByBlobKey, &$backfillRows): void {
                    $now = now();
                    foreach ($chunks as $chunk) {
                        $cleanPath = trim(str_replace('\\', '/', (string) $chunk->storage_path));
                        if ($cleanPath === '') {
                            throw new RuntimeException(
                                "Konflik backfill migration: bchat_attachment_chunks ID {$chunk->id} memiliki storage_path kosong."
                            );
                        }

                        $blobKey = hash('sha256', $cleanPath);
                        $cleanHash = strtolower(trim((string) $chunk->storage_hash_sha256));
                        $payloadLength = (int) $chunk->payload_length;

                        if (isset($seenByBlobKey[$blobKey])) {
                            $existing = $seenByBlobKey[$blobKey];
                            if (
                                $existing['storage_path'] !== $cleanPath
                                || $existing['storage_hash_sha256'] !== $cleanHash
                                || $existing['payload_length'] !== $payloadLength
                            ) {
                                throw new RuntimeException(
                                    "Konflik backfill blob_key [{$blobKey}] untuk path [{$cleanPath}] "
                                    . "pada chunk ID {$chunk->id}: hash atau payload_length bertentangan dengan data sebelumnya."
                                );
                            }
                            continue;
                        }

                        $record = [
                            'blob_key'            => $blobKey,
                            'storage_path'        => $cleanPath,
                            'storage_hash_sha256' => $cleanHash !== '' ? $cleanHash : null,
                            'payload_length'      => $payloadLength,
                            'status'              => 'UNVERIFIED',
                            'last_verified_at'    => null,
                            'created_at'          => $chunk->created_at ?? $now,
                            'updated_at'          => $chunk->updated_at ?? $now,
                        ];

                        $seenByBlobKey[$blobKey] = $record;
                        $backfillRows[] = $record;
                    }
                });
        }

        if (!Schema::hasTable('bchat_storage_blobs')) {
            Schema::create('bchat_storage_blobs', function (Blueprint $table) {
                // Satu-satunya unique constraint (PRIMARY KEY) agar IODKU/upsert bebas konflik lintas unique index.
                $table->char('blob_key', 64)->primary();
                $table->string('storage_path', 255);
                $table->char('storage_hash_sha256', 64)->nullable();
                $table->unsignedInteger('payload_length')->nullable();
                $table->enum('status', ['WRITING', 'UNVERIFIED', 'ACTIVE', 'DELETING'])->default('WRITING');
                $table->timestamp('last_verified_at')->nullable();
                $table->timestamps();

                $table->index('storage_path', 'idx_blob_storage_path');
                $table->index('storage_hash_sha256', 'idx_blob_sha256');
            });
        }

        foreach (array_chunk($backfillRows, 500) as $batch) {
            DB::table('bchat_storage_blobs')->insertOrIgnore($batch);
        }

        if (Schema::hasTable('bchat_attachment_chunks')) {
            if (!Schema::hasIndex('bchat_attachment_chunks', 'idx_attach_chunk_storage_path')) {
                Schema::table('bchat_attachment_chunks', function (Blueprint $table) {
                    $table->index('storage_path', 'idx_attach_chunk_storage_path');
                });
            }
        }

        if (Schema::hasTable('bchat_attachments')) {
            $hasCleanupQueueIdx = Schema::hasIndex('bchat_attachments', 'idx_attach_cleanup_queue');
            $hasOrphan24hIdx = Schema::hasIndex('bchat_attachments', 'idx_attach_orphan_24h');

            Schema::table('bchat_attachments', function (Blueprint $table) use ($hasCleanupQueueIdx, $hasOrphan24hIdx) {
                if (!Schema::hasColumn('bchat_attachments', 'cleanup_attempts')) {
                    $table->unsignedTinyInteger('cleanup_attempts')->default(0)->after('status');
                }
                if (!Schema::hasColumn('bchat_attachments', 'cleanup_next_attempt_at')) {
                    $table->timestamp('cleanup_next_attempt_at')->nullable()->after('cleanup_attempts');
                }
                if (!Schema::hasColumn('bchat_attachments', 'cleanup_last_error')) {
                    $table->string('cleanup_last_error', 500)->nullable()->after('cleanup_next_attempt_at');
                }
                if (!Schema::hasColumn('bchat_attachments', 'cleanup_exhausted_at')) {
                    $table->timestamp('cleanup_exhausted_at')->nullable()->after('cleanup_last_error');
                }

                if (!$hasCleanupQueueIdx) {
                    $table->index(
                        ['status', 'message_id', 'cleanup_exhausted_at', 'cleanup_next_attempt_at', 'id'],
                        'idx_attach_cleanup_queue'
                    );
                }
                if (!$hasOrphan24hIdx) {
                    $table->index(
                        ['status', 'message_id', 'created_at', 'id'],
                        'idx_attach_orphan_24h'
                    );
                }
            });
        }
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        if (Schema::hasTable('bchat_attachments')) {
            $hasCleanupQueueIdx = Schema::hasIndex('bchat_attachments', 'idx_attach_cleanup_queue');
            $hasOrphan24hIdx = Schema::hasIndex('bchat_attachments', 'idx_attach_orphan_24h');

            Schema::table('bchat_attachments', function (Blueprint $table) use ($hasCleanupQueueIdx, $hasOrphan24hIdx) {
                if ($hasCleanupQueueIdx) {
                    $table->dropIndex('idx_attach_cleanup_queue');
                }
                if ($hasOrphan24hIdx) {
                    $table->dropIndex('idx_attach_orphan_24h');
                }

                $dropCols = [];
                foreach (['cleanup_attempts', 'cleanup_next_attempt_at', 'cleanup_last_error', 'cleanup_exhausted_at'] as $col) {
                    if (Schema::hasColumn('bchat_attachments', $col)) {
                        $dropCols[] = $col;
                    }
                }
                if ($dropCols !== []) {
                    $table->dropColumn($dropCols);
                }
            });
        }

        if (Schema::hasTable('bchat_attachment_chunks')) {
            if (Schema::hasIndex('bchat_attachment_chunks', 'idx_attach_chunk_storage_path')) {
                Schema::table('bchat_attachment_chunks', function (Blueprint $table) {
                    $table->dropIndex('idx_attach_chunk_storage_path');
                });
            }
        }

        Schema::dropIfExists('bchat_storage_blobs');
    }
};

