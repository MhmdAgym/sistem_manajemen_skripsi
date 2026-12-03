<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    private const ALLOWED_DATABASE = 'manajemen_skripsi_test';
    private const REMOVED_DEVICE_FK = 'fk_commit_removed_device';
    private const REMOVED_DEVICE_IDX = 'idx_commit_removed_device';

    /**
     * Guard keamanan: memastikan migration Tahap 3 ini HANYA berjalan pada database pengujian.
     */
    private function assertTestDatabaseOnly(): void
    {
        $databaseName = DB::connection()->getDatabaseName();
        if ($databaseName !== self::ALLOWED_DATABASE) {
            throw new RuntimeException(
                'Migration dibatalkan (guard keamanan): hanya diizinkan pada [' . self::ALLOWED_DATABASE . "], aktual [{$databaseName}]."
            );
        }
    }

    private function hasIndex(string $table, string $indexName): bool
    {
        $rows = DB::select("SHOW INDEX FROM `{$table}` WHERE Key_name = ?", [$indexName]);

        return count($rows) > 0;
    }

    private function hasForeignKey(string $table, string $constraintName): bool
    {
        $rows = DB::select(
            'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? AND CONSTRAINT_TYPE = ?',
            [$table, $constraintName, 'FOREIGN KEY']
        );

        return count($rows) > 0;
    }

    /**
     * Run the migrations.
     */
    public function up(): void
    {
        $this->assertTestDatabaseOnly();

        if (Schema::hasTable('bchat_commits')) {
            Schema::table('bchat_commits', function (Blueprint $table) {
                if (!Schema::hasColumn('bchat_commits', 'commit_type')) {
                    $table->enum('commit_type', ['ADD', 'REMOVE'])
                        ->default('ADD')
                        ->after('commit_hash')
                        ->comment('Jenis proposal Commit MLS: ADD (default historis) atau REMOVE');
                }

                if (!Schema::hasColumn('bchat_commits', 'removed_device_id')) {
                    $table->unsignedBigInteger('removed_device_id')
                        ->nullable()
                        ->after('added_device_id')
                        ->comment('FK ke bchat_user_devices(id) perangkat target eviksi untuk commit REMOVE');
                }

                if (!Schema::hasColumn('bchat_commits', 'removed_leaf_index')) {
                    $table->unsignedInteger('removed_leaf_index')
                        ->nullable()
                        ->after('removed_device_id')
                        ->comment('LeafIndex target pada RatchetTree saat Remove Commit dibuat');
                }
            });

            if (Schema::hasColumn('bchat_commits', 'removed_device_id') && !$this->hasForeignKey('bchat_commits', self::REMOVED_DEVICE_FK)) {
                Schema::table('bchat_commits', function (Blueprint $table) {
                    $table->foreign('removed_device_id', self::REMOVED_DEVICE_FK)
                        ->references('id')
                        ->on('bchat_user_devices')
                        ->nullOnDelete()
                        ->cascadeOnUpdate();
                });
            }

            if (!$this->hasIndex('bchat_commits', self::REMOVED_DEVICE_IDX)) {
                Schema::table('bchat_commits', function (Blueprint $table) {
                    $table->index(
                        ['room_id', 'session_id', 'removed_device_id', 'status'],
                        self::REMOVED_DEVICE_IDX
                    );
                });
            }
        }

        if (!Schema::hasTable('bchat_device_evictions')) {
            Schema::create('bchat_device_evictions', function (Blueprint $table) {
                $table->id();

                $table->char('eviction_uuid', 36)->unique('uk_bchat_eviction_uuid');

                $table->unsignedBigInteger('room_id')->comment('FK ke bchat_rooms(id)');
                $table->foreign('room_id', 'fk_eviction_room')
                    ->references('id')
                    ->on('bchat_rooms')
                    ->restrictOnDelete()
                    ->cascadeOnUpdate();

                $table->unsignedBigInteger('session_id')->comment('FK ke bchat_room_sessions(id) tempat target tercatat');
                $table->foreign('session_id', 'fk_eviction_session')
                    ->references('id')
                    ->on('bchat_room_sessions')
                    ->restrictOnDelete()
                    ->cascadeOnUpdate();

                $table->unsignedBigInteger('target_user_id')->comment('FK ke users(id) pemilik perangkat dicabut');
                $table->foreign('target_user_id', 'fk_eviction_target_user')
                    ->references('id')
                    ->on('users')
                    ->restrictOnDelete()
                    ->cascadeOnUpdate();

                $table->unsignedBigInteger('target_device_id')->comment('FK ke bchat_user_devices(id) perangkat dicabut');
                $table->foreign('target_device_id', 'fk_eviction_target_device')
                    ->references('id')
                    ->on('bchat_user_devices')
                    ->restrictOnDelete()
                    ->cascadeOnUpdate();

                $table->enum('resolution_mode', [
                    'PENDING_REMOVE_COMMIT',
                    'COMMIT_PENDING_ACKS',
                    'FALLBACK_SESSION_REQUIRED',
                    'REQUIRES_DEVICE_ONBOARDING',
                    'EVICTED_BY_REMOVE_COMMIT',
                    'SUPERSEDED_BY_NEW_SESSION',
                ])->default('PENDING_REMOVE_COMMIT');

                $table->unsignedBigInteger('remove_commit_id')->nullable()->comment('FK ke bchat_commits(id) untuk eviksi via Remove Commit');
                $table->foreign('remove_commit_id', 'fk_eviction_remove_commit')
                    ->references('id')
                    ->on('bchat_commits')
                    ->nullOnDelete()
                    ->cascadeOnUpdate();

                $table->unsignedInteger('removed_leaf_index')->nullable()->comment('LeafIndex target pada RatchetTree saat Remove Commit dibuat');
                $table->unsignedBigInteger('initiator_device_id')->nullable()->comment('FK ke bchat_user_devices(id) perangkat yang membuat Remove Commit');
                $table->foreign('initiator_device_id', 'fk_eviction_initiator_device')
                    ->references('id')
                    ->on('bchat_user_devices')
                    ->nullOnDelete()
                    ->cascadeOnUpdate();

                $table->unsignedBigInteger('fallback_session_id')->nullable()->comment('FK ke bchat_room_sessions(id) baru jika resolved via rotasi sesi');
                $table->foreign('fallback_session_id', 'fk_eviction_fallback_session')
                    ->references('id')
                    ->on('bchat_room_sessions')
                    ->nullOnDelete()
                    ->cascadeOnUpdate();

                $table->string('fallback_reason', 255)->nullable();
                $table->timestamp('resolved_at')->nullable();
                $table->timestamps();

                $table->unique(
                    ['room_id', 'session_id', 'target_device_id'],
                    'uk_room_session_target_eviction'
                );
                $table->index(['room_id', 'resolution_mode'], 'idx_eviction_room_mode');
            });
        }
    }

    /**
     * Reverse the migrations without modifying atau menghapus commit historis.
     */
    public function down(): void
    {
        $this->assertTestDatabaseOnly();

        if (Schema::hasTable('bchat_device_evictions')) {
            // Hapus FK initiator_device_id sebelum drop tabel
            if ($this->hasForeignKey('bchat_device_evictions', 'fk_eviction_initiator_device')) {
                Schema::table('bchat_device_evictions', function (Blueprint $table) {
                    $table->dropForeign('fk_eviction_initiator_device');
                });
            }
            Schema::dropIfExists('bchat_device_evictions');
        }

        if (Schema::hasTable('bchat_commits')) {
            if ($this->hasForeignKey('bchat_commits', self::REMOVED_DEVICE_FK)) {
                Schema::table('bchat_commits', function (Blueprint $table) {
                    $table->dropForeign(self::REMOVED_DEVICE_FK);
                });
            }

            if ($this->hasIndex('bchat_commits', self::REMOVED_DEVICE_IDX)) {
                Schema::table('bchat_commits', function (Blueprint $table) {
                    $table->dropIndex(self::REMOVED_DEVICE_IDX);
                });
            }

            Schema::table('bchat_commits', function (Blueprint $table) {
                $toDrop = [];
                foreach (['removed_leaf_index', 'removed_device_id', 'commit_type'] as $column) {
                    if (Schema::hasColumn('bchat_commits', $column)) {
                        $toDrop[] = $column;
                    }
                }
                if (!empty($toDrop)) {
                    $table->dropColumn($toDrop);
                }
            });
        }
    }
};

