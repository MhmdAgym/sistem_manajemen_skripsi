<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    private const ALLOWED_DATABASE = 'manajemen_skripsi_test';
    private const OLD_INDEX_NAME = 'uk_room_epoch_transition';
    private const NEW_INDEX_NAME = 'uk_room_session_epoch_transition';

    /**
     * Guard keamanan: memastikan migration ini hanya boleh dieksekusi pada database test.
     */
    private function assertTestDatabaseOnly(): void
    {
        $databaseName = DB::connection()->getDatabaseName();
        if ($databaseName !== self::ALLOWED_DATABASE) {
            throw new RuntimeException(
                "Migration dibatalkan (guard keamanan): hanya diizinkan berjalan pada database [" . self::ALLOWED_DATABASE . "], ditemukan [{$databaseName}]."
            );
        }
    }

    /**
     * Memeriksa apakah indeks dengan nama tertentu sudah ada pada tabel bchat_commits.
     */
    private function hasIndex(string $indexName): bool
    {
        $rows = DB::select('SHOW INDEX FROM `bchat_commits` WHERE Key_name = ?', [$indexName]);
        return count($rows) > 0;
    }

    /**
     * Run the migrations.
     */
    public function up(): void
    {
        $this->assertTestDatabaseOnly();

        if (!Schema::hasTable('bchat_commits')) {
            return;
        }

        // Pastikan data commit eksisting tidak memiliki duplikasi pada cakupan (room_id, session_id, from_epoch, to_epoch)
        $duplicate = DB::table('bchat_commits')
            ->select('room_id', 'session_id', 'from_epoch', 'to_epoch', DB::raw('COUNT(*) as total'))
            ->groupBy('room_id', 'session_id', 'from_epoch', 'to_epoch')
            ->having('total', '>', 1)
            ->first();

        if ($duplicate) {
            throw new RuntimeException(
                "Migration dibatalkan tanpa menghapus data: ditemukan duplikasi pada room_id={$duplicate->room_id}, session_id={$duplicate->session_id}, from_epoch={$duplicate->from_epoch}, to_epoch={$duplicate->to_epoch}."
            );
        }

        // Buat unique index baru terlebih dahulu agar FK room_id selalu tetap memiliki indeks pendukung
        if (!$this->hasIndex(self::NEW_INDEX_NAME)) {
            Schema::table('bchat_commits', function (Blueprint $table) {
                $table->unique(
                    ['room_id', 'session_id', 'from_epoch', 'to_epoch'],
                    self::NEW_INDEX_NAME
                );
            });
        }

        // Hapus unique index lama yang tidak mencakup session_id
        if ($this->hasIndex(self::OLD_INDEX_NAME)) {
            Schema::table('bchat_commits', function (Blueprint $table) {
                $table->dropUnique(self::OLD_INDEX_NAME);
            });
        }
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        $this->assertTestDatabaseOnly();

        if (!Schema::hasTable('bchat_commits')) {
            return;
        }

        // Fail-closed: jika sudah ada data commit lintas sesi pada (room_id, from_epoch, to_epoch) yang sama,
        // gagalkan rollback secara eksplisit dan jangan pernah menghapus data commit.
        $conflict = DB::table('bchat_commits')
            ->select('room_id', 'from_epoch', 'to_epoch', DB::raw('COUNT(*) as total'))
            ->groupBy('room_id', 'from_epoch', 'to_epoch')
            ->having('total', '>', 1)
            ->first();

        if ($conflict) {
            throw new RuntimeException(
                "Rollback dibatalkan: terdapat {$conflict->total} data commit untuk room_id={$conflict->room_id} ({$conflict->from_epoch}->{$conflict->to_epoch}) lintas generasi sesi. Mengembalikan unique constraint lama berpotensi melanggar integritas tanpa menghapus data."
            );
        }

        if (!$this->hasIndex(self::OLD_INDEX_NAME)) {
            Schema::table('bchat_commits', function (Blueprint $table) {
                $table->unique(
                    ['room_id', 'from_epoch', 'to_epoch'],
                    self::OLD_INDEX_NAME
                );
            });
        }

        if ($this->hasIndex(self::NEW_INDEX_NAME)) {
            Schema::table('bchat_commits', function (Blueprint $table) {
                $table->dropUnique(self::NEW_INDEX_NAME);
            });
        }
    }
};

