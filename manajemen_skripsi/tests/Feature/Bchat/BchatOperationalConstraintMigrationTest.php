<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Models\BchatCommit;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatUserDevice;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\User;
use Illuminate\Database\Connection;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Database\Schema\Builder as SchemaBuilder;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Mockery;
use PDO;
use PDOException;
use PDOStatement;
use RuntimeException;
use Tests\TestCase;

/**
 * Pengujian terarah untuk migration operasional:
 * database/migrations/operational/2026_11_27_000028_apply_bchat_commits_session_unique_index_operational.php
 *
 * Seluruh eksekusi database nyata hanya berjalan pada manajemen_skripsi_test
 * dan memulihkan skema serta mempertahankan 0 mutasi baris data saat selesai.
 */
class BchatOperationalConstraintMigrationTest extends TestCase
{
    private const MIGRATION_REL_PATH = 'database/migrations/operational/2026_11_27_000028_apply_bchat_commits_session_unique_index_operational.php';
    private const OLD_MIGRATION_000026 = 'database/migrations/2026_11_20_000026_create_bchat_commits_table.php';
    private const TEST_MIGRATION_000027 = 'database/migrations/testing/2026_11_26_000027_update_bchat_commits_unique_index_for_sessions.php';

    protected function setUp(): void
    {
        parent::setUp();

        $session = DB::selectOne('SELECT DATABASE() AS active_db, CURRENT_USER() AS auth_user');
        $this->assertSame('manajemen_skripsi_test', $session->active_db ?? null);
        $this->assertContains(
            $session->auth_user ?? null,
            ['unuha_tester@localhost', 'unuha_tester@127.0.0.1']
        );
    }

    private function loadOperationalMigration(): object
    {
        $path = base_path(self::MIGRATION_REL_PATH);
        $this->assertFileExists($path);

        return require $path;
    }

    /**
     * @return array<string, array{is_unique: bool, columns: list<string>}>
     */
    private function inspectRealIndexes(): array
    {
        $rows = DB::select('SHOW INDEX FROM `bchat_commits`');
        $grouped = [];

        foreach ($rows as $row) {
            $keyName = (string) $row->Key_name;
            if (!isset($grouped[$keyName])) {
                $grouped[$keyName] = [
                    'is_unique' => ((int) $row->Non_unique === 0),
                    'seq_cols' => [],
                ];
            }
            $grouped[$keyName]['seq_cols'][(int) $row->Seq_in_index] = (string) $row->Column_name;
        }

        $result = [];
        foreach ($grouped as $keyName => $meta) {
            ksort($meta['seq_cols']);
            $result[$keyName] = [
                'is_unique' => $meta['is_unique'],
                'columns' => array_values($meta['seq_cols']),
            ];
        }

        return $result;
    }

    /**
     * @return array<string, array{column: string, referenced_table: string}>
     */
    private function inspectRealForeignKeys(): array
    {
        $rows = DB::select(
            'SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME
             FROM information_schema.KEY_COLUMN_USAGE
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL',
            ['manajemen_skripsi_test', 'bchat_commits']
        );

        $map = [];
        foreach ($rows as $row) {
            $map[(string) $row->CONSTRAINT_NAME] = [
                'column' => (string) $row->COLUMN_NAME,
                'referenced_table' => (string) $row->REFERENCED_TABLE_NAME,
            ];
        }

        return $map;
    }

    private function withMockedDbConnection(Connection $mockConn, callable $fn): void
    {
        $originalDb = app('db');
        $mockManager = Mockery::mock();
        $mockManager->shouldReceive('connection')->andReturn($mockConn);

        app()->instance('db', $mockManager);
        DB::clearResolvedInstance('db');

        try {
            $fn();
        } finally {
            app()->instance('db', $originalDb);
            DB::clearResolvedInstance('db');
        }
    }

    private function makeGuardMockConnection(
        string $driver,
        string $configDb,
        string $configUser,
        ?string $serverDb,
        ?string $serverUser,
        bool $pretending = false
    ): Connection {
        $conn = Mockery::mock(Connection::class);
        $conn->shouldReceive('getDriverName')->andReturn($driver);
        $conn->shouldReceive('getConfig')->with('database')->andReturn($configDb);
        $conn->shouldReceive('getConfig')->with('username')->andReturn($configUser);
        $conn->shouldReceive('pretending')->andReturn($pretending);

        if ($serverDb !== null || $serverUser !== null) {
            $sessionRows = [(object) ['active_db' => $serverDb, 'auth_user' => $serverUser]];
            if ($pretending) {
                $stmt = Mockery::mock(PDOStatement::class);
                $stmt->shouldReceive('execute')->with([])->andReturn(true);
                $stmt->shouldReceive('fetchAll')->with(PDO::FETCH_OBJ)->andReturn($sessionRows);

                $pdo = Mockery::mock(PDO::class);
                $pdo->shouldReceive('prepare')
                    ->with('SELECT DATABASE() AS active_db, CURRENT_USER() AS auth_user')
                    ->andReturn($stmt);

                $conn->shouldReceive('reconnectIfMissingConnection')->andReturnNull();
                $conn->shouldReceive('getPdo')->andReturn($pdo);
            } else {
                $conn->shouldReceive('select')
                    ->with('SELECT DATABASE() AS active_db, CURRENT_USER() AS auth_user', [])
                    ->andReturn($sessionRows);
            }
        }

        return $conn;
    }

    /**
     * 1. Static review struktur migration baru (daftar query tetap read-only & PDO hanya saat pretend)
     *    serta verifikasi 000026 & 000027 tetap tidak berubah.
     */
    public function test_static_review_and_existing_migrations_remain_intact(): void
    {
        $mig026Content = file_get_contents(base_path(self::OLD_MIGRATION_000026));
        $this->assertNotFalse($mig026Content);
        $this->assertStringContainsString("unique(['room_id', 'from_epoch', 'to_epoch'], 'uk_room_epoch_transition')", $mig026Content);
        $this->assertStringContainsString("index(['room_id', 'status', 'to_epoch'], 'idx_commit_room_lookup')", $mig026Content);
        $this->assertStringContainsString("foreign('room_id', 'fk_commit_room')", $mig026Content);
        $this->assertStringContainsString("foreign('session_id', 'fk_commit_session')", $mig026Content);

        $mig027Content = file_get_contents(base_path(self::TEST_MIGRATION_000027));
        $this->assertNotFalse($mig027Content);
        $this->assertStringContainsString("private const ALLOWED_DATABASE = 'manajemen_skripsi_test';", $mig027Content);
        $this->assertStringContainsString('private function assertTestDatabaseOnly(): void', $mig027Content);

        $migration = $this->loadOperationalMigration();
        $refConst = (new \ReflectionClass($migration))->getConstant('READ_ONLY_INSPECTION_QUERIES');
        $this->assertIsArray($refConst);
        $this->assertArrayHasKey('session_identity', $refConst);
        $this->assertArrayHasKey('show_indexes', $refConst);
        $this->assertArrayHasKey('foreign_keys', $refConst);

        foreach ($refConst as $key => $sql) {
            $trimmed = ltrim((string) $sql);
            $this->assertTrue(
                str_starts_with($trimmed, 'SELECT ') || str_starts_with($trimmed, 'SHOW '),
                "Query [{$key}] wajib berupa SELECT atau SHOW saja."
            );
            $this->assertDoesNotMatchRegularExpression('/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|REPLACE)\b/i', $trimmed);
        }

        $opContent = file_get_contents(base_path(self::MIGRATION_REL_PATH));
        $this->assertNotFalse($opContent);
        $this->assertStringContainsString('executeFixedReadOnlyInspection', $opContent);
        $this->assertStringContainsString('isPretending', $opContent);
        $this->assertStringContainsString('SELECT DATABASE() AS active_db, CURRENT_USER() AS auth_user', $opContent);
        $this->assertStringContainsString('assertFkSupportingIndexesExcluding', $opContent);
        $this->assertStringContainsString('replaceUniqueConstraint', $opContent);
        $this->assertStringContainsString('Rollback dibatalkan', $opContent);
    }

    /**
     * 2. Guard database menolak target/user tidak sah pada mode normal MAUPUN mode pretend.
     */
    public function test_database_guards_reject_unauthorized_or_blocked_targets_in_normal_and_pretend_modes(): void
    {
        $migration = $this->loadOperationalMigration();

        Config::set('database.connections.op_guard_sqlite_check', [
            'driver' => 'sqlite',
            'database' => ':memory:',
        ]);
        $originalDefault = Config::get('database.default');
        Config::set('database.default', 'op_guard_sqlite_check');
        DB::purge('op_guard_sqlite_check');

        try {
            foreach (['up', 'down'] as $method) {
                try {
                    $migration->{$method}();
                    $this->fail("Guard {$method}() seharusnya menolak driver sqlite.");
                } catch (RuntimeException $e) {
                    $this->assertStringContainsString('guard driver', $e->getMessage());
                }
            }
        } finally {
            Config::set('database.default', $originalDefault);
            DB::purge($originalDefault);
        }

        $rejectedCases = [
            ['mysql', 'manajemen_skripsi_staging', 'root', null, null, 'guard database'],
            ['mysql', 'manajemen_skripsi_uat', 'root', null, null, 'guard database'],
            ['mysql', 'db_lain_tidak_dikenal', 'root', null, null, 'guard database'],
            ['mysql', 'manajemen_skripsi_test', 'unuha_tester', 'manajemen_skripsi_staging', 'unuha_tester@localhost', 'guard sesi'],
            ['mysql', 'manajemen_skripsi_test', 'unuha_tester', 'manajemen_skripsi', 'unuha_tester@localhost', 'guard konsistensi'],
            ['mysql', 'manajemen_skripsi_test', 'unuha_tester', 'manajemen_skripsi_test', 'root@localhost', 'guard user test'],
            ['mysql', 'manajemen_skripsi', 'unuha_tester', 'manajemen_skripsi', 'unuha_tester@localhost', 'guard anti-kontaminasi'],
            ['mysql', 'manajemen_skripsi', 'root', 'manajemen_skripsi', 'unuha_tester@localhost', 'guard anti-kontaminasi'],
        ];

        foreach ([false, true] as $pretendingMode) {
            foreach ($rejectedCases as [$driver, $cfgDb, $cfgUser, $srvDb, $srvUser, $expectedMsg]) {
                $mockConn = $this->makeGuardMockConnection($driver, $cfgDb, $cfgUser, $srvDb, $srvUser, $pretendingMode);
                $this->withMockedDbConnection($mockConn, function () use ($migration, $expectedMsg, $pretendingMode) {
                    foreach (['up', 'down'] as $method) {
                        try {
                            $migration->{$method}();
                            $modeLabel = $pretendingMode ? 'pretend' : 'normal';
                            $this->fail("Guard {$method}() [{$modeLabel}] seharusnya menolak [{$expectedMsg}].");
                        } catch (RuntimeException $e) {
                            $this->assertStringContainsString($expectedMsg, $e->getMessage());
                        }
                    }
                });
            }
        }
    }

    /**
     * 3. Siklus DDL nyata pada manajemen_skripsi_test dalam mode normal:
     *    down() -> idempotensi down() -> up() -> idempotensi up() -> verifikasi FK & index.
     */
    public function test_real_mysql_ddl_lifecycle_down_idempotent_up_and_fk_protection(): void
    {
        $this->assertSame(0, DB::table('bchat_commits')->count(), 'Test DDL mensyaratkan bchat_commits kosong.');
        $migration = $this->loadOperationalMigration();

        try {
            $initialIndexes = $this->inspectRealIndexes();
            $this->assertArrayHasKey('uk_room_session_epoch_transition', $initialIndexes);
            $this->assertSame(
                ['room_id', 'session_id', 'from_epoch', 'to_epoch'],
                $initialIndexes['uk_room_session_epoch_transition']['columns']
            );
            $this->assertTrue($initialIndexes['uk_room_session_epoch_transition']['is_unique']);

            // down() tanpa benturan
            $migration->down();
            $afterDownIndexes = $this->inspectRealIndexes();
            $this->assertArrayHasKey('uk_room_epoch_transition', $afterDownIndexes);
            $this->assertTrue($afterDownIndexes['uk_room_epoch_transition']['is_unique']);
            $this->assertSame(['room_id', 'from_epoch', 'to_epoch'], $afterDownIndexes['uk_room_epoch_transition']['columns']);
            $this->assertArrayNotHasKey('uk_room_session_epoch_transition', $afterDownIndexes);

            $fksAfterDown = $this->inspectRealForeignKeys();
            $this->assertArrayHasKey('fk_commit_room', $fksAfterDown);
            $this->assertArrayHasKey('fk_commit_session', $fksAfterDown);

            // idempotensi down()
            $migration->down();
            $afterDownRepeat = $this->inspectRealIndexes();
            $this->assertArrayHasKey('uk_room_epoch_transition', $afterDownRepeat);
            $this->assertArrayNotHasKey('uk_room_session_epoch_transition', $afterDownRepeat);

            // up() nyata
            $migration->up();
            $afterUpIndexes = $this->inspectRealIndexes();
            $this->assertArrayHasKey('uk_room_session_epoch_transition', $afterUpIndexes);
            $this->assertTrue($afterUpIndexes['uk_room_session_epoch_transition']['is_unique']);
            $this->assertSame(
                ['room_id', 'session_id', 'from_epoch', 'to_epoch'],
                $afterUpIndexes['uk_room_session_epoch_transition']['columns']
            );
            $this->assertArrayNotHasKey('uk_room_epoch_transition', $afterUpIndexes);
            $this->assertArrayHasKey('idx_commit_room_lookup', $afterUpIndexes);

            $fksAfterUp = $this->inspectRealForeignKeys();
            $this->assertArrayHasKey('fk_commit_room', $fksAfterUp);
            $this->assertSame('bchat_rooms', $fksAfterUp['fk_commit_room']['referenced_table']);
            $this->assertArrayHasKey('fk_commit_session', $fksAfterUp);
            $this->assertSame('bchat_room_sessions', $fksAfterUp['fk_commit_session']['referenced_table']);

            // idempotensi up()
            $migration->up();
            $afterUpRepeat = $this->inspectRealIndexes();
            $this->assertArrayHasKey('uk_room_session_epoch_transition', $afterUpRepeat);
            $this->assertArrayNotHasKey('uk_room_epoch_transition', $afterUpRepeat);
        } finally {
            $indexesNow = $this->inspectRealIndexes();
            if (!isset($indexesNow['uk_room_session_epoch_transition']) || isset($indexesNow['uk_room_epoch_transition'])) {
                $migration->up();
            }
            $this->assertSame(0, DB::table('bchat_commits')->count());
        }
    }

    /**
     * 4. Mode --pretend penuh pada manajemen_skripsi_test (via DB::pretend & Artisan --pretend):
     *    mencatat CREATE UNIQUE INDEX & DROP INDEX, TIDAK mengeksekusi DDL, dan tidak mengubah data/migrations.
     */
    public function test_pretend_mode_records_ddl_queries_without_modifying_indexes_data_or_migrations(): void
    {
        $this->assertSame(0, DB::table('bchat_commits')->count(), 'Test pretend mensyaratkan bchat_commits kosong.');
        $migration = $this->loadOperationalMigration();
        $initialMigCount = DB::table('migrations')->count();

        try {
            // A. Uji down() dalam mode pretend saat indeks baru terpasang -> mencatat add old & drop new tanpa mengubah DB
            $downPretendQueries = DB::pretend(fn () => $migration->down());
            $downSqls = array_column($downPretendQueries, 'query');
            $this->assertCount(2, $downSqls);
            $this->assertStringContainsString('add unique `uk_room_epoch_transition`(`room_id`, `from_epoch`, `to_epoch`)', strtolower($downSqls[0]));
            $this->assertStringContainsString('drop index `uk_room_session_epoch_transition`', strtolower($downSqls[1]));

            $indexesAfterDownPretend = $this->inspectRealIndexes();
            $this->assertArrayHasKey('uk_room_session_epoch_transition', $indexesAfterDownPretend);
            $this->assertArrayNotHasKey('uk_room_epoch_transition', $indexesAfterDownPretend);

            // B. Pindahkan test DB sementara ke kondisi pra-migrasi (uk_room_epoch_transition) untuk menguji up() --pretend nyata
            $migration->down();
            $beforeUpPretendIndexes = $this->inspectRealIndexes();
            $beforeUpPretendFks = $this->inspectRealForeignKeys();
            $this->assertArrayHasKey('uk_room_epoch_transition', $beforeUpPretendIndexes);
            $this->assertArrayNotHasKey('uk_room_session_epoch_transition', $beforeUpPretendIndexes);

            // B.1 Uji via Artisan CLI migrate --path=... --pretend
            $exitCode = Artisan::call('migrate', [
                '--path' => self::MIGRATION_REL_PATH,
                '--pretend' => true,
            ]);
            $artisanOutput = Artisan::output();
            $this->assertSame(0, $exitCode, $artisanOutput);
            $this->assertStringContainsString('uk_room_session_epoch_transition', $artisanOutput);
            $this->assertStringContainsString('uk_room_epoch_transition', $artisanOutput);

            // B.2 Uji via DB::pretend() untuk memastikan hanya tepat 2 statement DDL yang direkam
            $upPretendQueries = DB::pretend(fn () => $migration->up());
            $upSqls = array_column($upPretendQueries, 'query');
            $this->assertCount(2, $upSqls);
            $this->assertStringContainsString('add unique `uk_room_session_epoch_transition`(`room_id`, `session_id`, `from_epoch`, `to_epoch`)', strtolower($upSqls[0]));
            $this->assertStringContainsString('drop index `uk_room_epoch_transition`', strtolower($upSqls[1]));

            // Pastikan tidak ada DDL yang dieksekusi selama --pretend: index, FK, data, dan migrations sama persis!
            $this->assertSame($beforeUpPretendIndexes, $this->inspectRealIndexes());
            $this->assertSame($beforeUpPretendFks, $this->inspectRealForeignKeys());
            $this->assertSame($initialMigCount, DB::table('migrations')->count());
            $this->assertDatabaseMissing('migrations', [
                'migration' => '2026_11_27_000028_apply_bchat_commits_session_unique_index_operational',
            ]);

            // C. Terapkan up() nyata lalu verifikasi idempotensi up() --pretend mencatat 0 query DDL
            $migration->up();
            $idempotentPretendQueries = DB::pretend(fn () => $migration->up());
            $this->assertSame([], $idempotentPretendQueries);
        } finally {
            $indexesNow = $this->inspectRealIndexes();
            if (!isset($indexesNow['uk_room_session_epoch_transition']) || isset($indexesNow['uk_room_epoch_transition'])) {
                $migration->up();
            }
            $this->assertSame(0, DB::table('bchat_commits')->count());
            $this->assertSame($initialMigCount, DB::table('migrations')->count());
        }
    }

    /**
     * 5. Rollback down() fail-closed ketika ada benturan lintas sesi dan tidak menghapus data.
     */
    public function test_down_aborts_fail_closed_on_cross_session_conflict_without_deleting_data(): void
    {
        $migration = $this->loadOperationalMigration();
        $baseTxLevel = DB::transactionLevel();
        DB::beginTransaction();

        try {
            $userMhs = User::factory()->create(['role' => 'mahasiswa', 'nomor_induk' => (string) random_int(1000000000, 9999999999)]);
            $userDsn = User::factory()->create(['role' => 'dosen', 'nomor_induk' => (string) random_int(1000000000, 9999999999)]);

            $mhs = Mahasiswa::create([
                'user_id' => $userMhs->id,
                'NIM' => $userMhs->nomor_induk,
                'nama_mahasiswa' => 'Mhs Guard Test',
                'prodi' => 'Informatika',
            ]);
            $skripsi = Skripsi::create([
                'id_mahasiswa' => $mhs->id_mahasiswa,
                'judul' => 'Uji Rollback Fail-Closed',
                'status_judul' => 'diajukan',
            ]);
            $dosen = Dosen::create([
                'user_id' => $userDsn->id,
                'NIDN' => $userDsn->nomor_induk,
                'nama_dosen' => 'Dosen Guard Test',
                'prodi' => 'Informatika',
            ]);
            $penugasan = PenugasanPembimbing::create([
                'skripsi_id' => $skripsi->id_skripsi,
                'tahap' => 'proposal',
                'pembimbing_ke' => 1,
                'dosen_id' => $dosen->id_dosen,
                'status_penugasan' => 'AKTIF',
                'tanggal_mulai' => now()->toDateString(),
            ]);

            $room = BchatRoom::create([
                'room_uuid' => (string) Str::uuid(),
                'penugasan_pembimbing_id' => $penugasan->id,
                'tahap' => 'proposal',
                'pembimbing_ke' => 1,
                'status' => 'ACTIVE',
                'current_epoch' => 2,
                'current_sequence' => 1,
            ]);

            BchatRoomMember::create(['room_id' => $room->id, 'user_id' => $userMhs->id, 'role' => 'mahasiswa', 'is_active' => true]);
            BchatRoomMember::create(['room_id' => $room->id, 'user_id' => $userDsn->id, 'role' => 'dosen_pembimbing', 'is_active' => true]);

            $devMhs = BchatUserDevice::create([
                'user_id' => $userMhs->id,
                'device_uuid' => (string) Str::uuid(),
                'device_name' => 'Dev Mhs',
                'public_key' => bin2hex(random_bytes(32)),
                'public_key_fingerprint' => hash('sha256', random_bytes(32)),
                'status' => 'ACTIVE',
                'is_trusted' => 1,
                'trusted_at' => now(),
            ]);

            $session1 = BchatRoomSession::create([
                'session_uuid' => (string) Str::uuid(),
                'room_id' => $room->id,
                'generation_number' => 1,
                'status' => 'ARCHIVED',
                'start_epoch' => 1,
                'start_sequence' => 1,
                'current_sequence' => 1,
            ]);
            $session2 = BchatRoomSession::create([
                'session_uuid' => (string) Str::uuid(),
                'room_id' => $room->id,
                'generation_number' => 2,
                'status' => 'ACTIVE',
                'start_epoch' => 1,
                'start_sequence' => 2,
                'current_sequence' => 2,
            ]);

            $c1 = BchatCommit::create([
                'commit_uuid' => (string) Str::uuid(),
                'room_id' => $room->id,
                'session_id' => $session1->id,
                'sender_user_id' => $userMhs->id,
                'sender_device_id' => $devMhs->id,
                'from_epoch' => 1,
                'to_epoch' => 2,
                'commit_message' => random_bytes(32),
                'commit_hash' => hash('sha256', random_bytes(32)),
                'status' => 'ACTIVE',
            ]);
            $c2 = BchatCommit::create([
                'commit_uuid' => (string) Str::uuid(),
                'room_id' => $room->id,
                'session_id' => $session2->id,
                'sender_user_id' => $userMhs->id,
                'sender_device_id' => $devMhs->id,
                'from_epoch' => 1,
                'to_epoch' => 2,
                'commit_message' => random_bytes(32),
                'commit_hash' => hash('sha256', random_bytes(32)),
                'status' => 'ACTIVE',
            ]);

            foreach ([false, true] as $pretendFlag) {
                try {
                    if ($pretendFlag) {
                        DB::pretend(fn () => $migration->down());
                    } else {
                        $migration->down();
                    }
                    $this->fail('down() seharusnya gagal ketika terdapat commit 1->2 lintas sesi.');
                } catch (RuntimeException $e) {
                    $this->assertStringContainsString('Rollback dibatalkan', $e->getMessage());
                }
            }

            $this->assertDatabaseHas('bchat_commits', ['commit_uuid' => $c1->commit_uuid, 'session_id' => $session1->id]);
            $this->assertDatabaseHas('bchat_commits', ['commit_uuid' => $c2->commit_uuid, 'session_id' => $session2->id]);

            $indexes = $this->inspectRealIndexes();
            $this->assertArrayHasKey('uk_room_session_epoch_transition', $indexes);
            $this->assertArrayNotHasKey('uk_room_epoch_transition', $indexes);
        } finally {
            while (DB::transactionLevel() > $baseTxLevel) {
                DB::rollBack();
            }
            $this->assertSame(0, DB::table('bchat_commits')->count());
        }
    }

    /**
     * 6. Cabang fail-closed pada mode normal & pretend:
     *    - Exception PDO saat inspeksi -> fail-closed sebelum DDL.
     *    - FK hilang / definisi index korup / NULL / orphan / duplikat / pendukung FK hilang -> fail-closed.
     *    - Guard operasional manajemen_skripsi menerima koneksi root@localhost yang sah & mencatat urutan DDL.
     */
    public function test_pretend_and_normal_fail_closed_on_inspection_errors_schema_anomalies_and_fk_loss(): void
    {
        $migration = $this->loadOperationalMigration();

        $tableRows = [
            (object) ['TABLE_NAME' => 'bchat_commits'],
            (object) ['TABLE_NAME' => 'bchat_rooms'],
            (object) ['TABLE_NAME' => 'bchat_room_sessions'],
        ];
        $colRows = [
            (object) ['COLUMN_NAME' => 'room_id'],
            (object) ['COLUMN_NAME' => 'session_id'],
            (object) ['COLUMN_NAME' => 'from_epoch'],
            (object) ['COLUMN_NAME' => 'to_epoch'],
        ];
        $fkRows = [
            (object) ['CONSTRAINT_NAME' => 'fk_commit_room', 'COLUMN_NAME' => 'room_id', 'REFERENCED_TABLE_NAME' => 'bchat_rooms'],
            (object) ['CONSTRAINT_NAME' => 'fk_commit_session', 'COLUMN_NAME' => 'session_id', 'REFERENCED_TABLE_NAME' => 'bchat_room_sessions'],
        ];
        $oldIndexes = [
            (object) ['Key_name' => 'uk_room_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 1, 'Column_name' => 'room_id'],
            (object) ['Key_name' => 'uk_room_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 2, 'Column_name' => 'from_epoch'],
            (object) ['Key_name' => 'uk_room_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 3, 'Column_name' => 'to_epoch'],
            (object) ['Key_name' => 'fk_commit_session', 'Non_unique' => 1, 'Seq_in_index' => 1, 'Column_name' => 'session_id'],
        ];

        // A. Exception PDO saat pretend (misal kehilangan koneksi ketika SHOW INDEX / cek FK) berhenti secara fail-closed
        $throwingPdo = Mockery::mock(PDO::class);
        $throwingPdo->shouldReceive('prepare')
            ->with('SELECT DATABASE() AS active_db, CURRENT_USER() AS auth_user')
            ->andReturnUsing(function () {
                $stmt = Mockery::mock(PDOStatement::class);
                $stmt->shouldReceive('execute')->andReturn(true);
                $stmt->shouldReceive('fetchAll')->with(PDO::FETCH_OBJ)->andReturn([(object) ['active_db' => 'manajemen_skripsi', 'auth_user' => 'root@localhost']]);

                return $stmt;
            });
        $throwingPdo->shouldReceive('prepare')
            ->with(Mockery::pattern('/information_schema\.TABLES/'))
            ->andThrow(new PDOException('Simulated inspection failure in pretend mode'));

        $pretendThrowConn = Mockery::mock(Connection::class);
        $pretendThrowConn->shouldReceive('getDriverName')->andReturn('mysql');
        $pretendThrowConn->shouldReceive('getConfig')->with('database')->andReturn('manajemen_skripsi');
        $pretendThrowConn->shouldReceive('getConfig')->with('username')->andReturn('root');
        $pretendThrowConn->shouldReceive('pretending')->andReturn(true);
        $pretendThrowConn->shouldReceive('reconnectIfMissingConnection')->andReturnNull();
        $pretendThrowConn->shouldReceive('getPdo')->andReturn($throwingPdo);

        $this->withMockedDbConnection($pretendThrowConn, function () use ($migration) {
            try {
                $migration->up();
                $this->fail('up() seharusnya berhenti fail-closed saat PDO melempar PDOException di mode pretend.');
            } catch (RuntimeException $e) {
                $this->assertStringContainsString('Simulated inspection failure in pretend mode', $e->getMessage());
            }
        });

        // B. Pretend juga menolak ketika getPdo() bernilai null
        $nullPdoConn = Mockery::mock(Connection::class);
        $nullPdoConn->shouldReceive('getDriverName')->andReturn('mysql');
        $nullPdoConn->shouldReceive('getConfig')->with('database')->andReturn('manajemen_skripsi');
        $nullPdoConn->shouldReceive('getConfig')->with('username')->andReturn('root');
        $nullPdoConn->shouldReceive('pretending')->andReturn(true);
        $nullPdoConn->shouldReceive('reconnectIfMissingConnection')->andReturnNull();
        $nullPdoConn->shouldReceive('getPdo')->andReturnNull();

        $this->withMockedDbConnection($nullPdoConn, function () use ($migration) {
            try {
                $migration->up();
                $this->fail('up() seharusnya gagal ketika PDO null pada mode pretend.');
            } catch (RuntimeException $e) {
                $this->assertStringContainsString('Objek PDO koneksi tidak tersedia', $e->getMessage());
            }
        });

        // C. Tolak FK wajib hilang pada mode pretend & normal sebelum DDL direkam
        $buildNormalMock = function (
            array $customFks,
            array $customIndexes,
            int $nullCnt = 0,
            int $orphanSessionCnt = 0,
            int $orphanRoomCnt = 0,
            array $dupRows = []
        ) use ($tableRows, $colRows): Connection {
            $conn = $this->makeGuardMockConnection('mysql', 'manajemen_skripsi', 'root', 'manajemen_skripsi', 'root@localhost', false);
            $conn->shouldReceive('getSchemaBuilder')->andReturn(Mockery::mock(SchemaBuilder::class));
            $conn->shouldReceive('select')->with(Mockery::pattern('/information_schema\.TABLES/'), Mockery::type('array'))->andReturn($tableRows);
            $conn->shouldReceive('select')->with(Mockery::pattern('/information_schema\.COLUMNS/'), Mockery::type('array'))->andReturn($colRows);
            $conn->shouldReceive('select')->with(Mockery::pattern('/KEY_COLUMN_USAGE/'), ['manajemen_skripsi', 'bchat_commits'])->andReturn($customFks);
            $conn->shouldReceive('select')->with('SHOW INDEX FROM `bchat_commits`', [])->andReturn($customIndexes);
            $conn->shouldReceive('select')->with(Mockery::pattern('/IS NULL OR/'), [])->andReturn([(object) ['total' => $nullCnt]]);
            $conn->shouldReceive('select')->with(Mockery::pattern('/bchat_room_sessions/'), [])->andReturn([(object) ['total' => $orphanSessionCnt]]);
            $conn->shouldReceive('select')->with(Mockery::pattern('/bchat_rooms/'), [])->andReturn([(object) ['total' => $orphanRoomCnt]]);
            $conn->shouldReceive('select')->with(Mockery::pattern('/GROUP BY room_id, session_id/'), [])->andReturn($dupRows);

            return $conn;
        };

        // C.1 FK fk_commit_room hilang
        $this->withMockedDbConnection($buildNormalMock([], $oldIndexes), function () use ($migration) {
            try {
                $migration->up();
                $this->fail('up() seharusnya gagal ketika fk_commit_room hilang.');
            } catch (RuntimeException $e) {
                $this->assertStringContainsString('foreign key wajib [fk_commit_room] tidak ditemukan', $e->getMessage());
            }
        });

        // C.2 Integritas data: NULL, orphan session, orphan room, duplikat
        $integrityCases = [
            [1, 0, 0, [], 'bernilai NULL'],
            [0, 1, 0, [], 'session_id tanpa pasangan'],
            [0, 0, 1, [], 'room_id tanpa pasangan'],
            [0, 0, 0, [(object) ['room_id' => 1, 'session_id' => 3, 'from_epoch' => 1, 'to_epoch' => 2, 'total' => 2]], 'ditemukan 2 duplikat'],
        ];
        foreach ($integrityCases as [$n, $os, $or, $dup, $expectedMsg]) {
            $this->withMockedDbConnection($buildNormalMock($fkRows, $oldIndexes, $n, $os, $or, $dup), function () use ($migration, $expectedMsg) {
                try {
                    $migration->up();
                    $this->fail("up() seharusnya gagal untuk [{$expectedMsg}].");
                } catch (RuntimeException $e) {
                    $this->assertStringContainsString($expectedMsg, $e->getMessage());
                }
            });
        }

        // C.3 Definisi index eksisting korup
        $corruptIndexRows = [
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 1, 'Seq_in_index' => 1, 'Column_name' => 'room_id'],
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 1, 'Seq_in_index' => 2, 'Column_name' => 'from_epoch'],
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 1, 'Seq_in_index' => 3, 'Column_name' => 'to_epoch'],
        ];
        $this->withMockedDbConnection($buildNormalMock($fkRows, $corruptIndexRows), function () use ($migration) {
            try {
                $migration->up();
                $this->fail('up() seharusnya gagal ketika definisi indeks korup.');
            } catch (RuntimeException $e) {
                $this->assertStringContainsString('definisi indeks [uk_room_session_epoch_transition] tidak sesuai', $e->getMessage());
            }
        });

        // D. Verifikasi koneksi operasional manajemen_skripsi yang sah mengeksekusi DDL dengan urutan create-first, drop-second
        $realConnForBlueprint = DB::connection();
        $realConnForBlueprint->useDefaultSchemaGrammar();
        $ddlOrder = [];

        $schemaOp = Mockery::mock(SchemaBuilder::class);
        $schemaOp->shouldReceive('table')
            ->twice()
            ->with('bchat_commits', Mockery::type('Closure'))
            ->andReturnUsing(function ($tableName, $closure) use (&$ddlOrder, $realConnForBlueprint) {
                $bp = new Blueprint($realConnForBlueprint, $tableName);
                $closure($bp);
                foreach ($bp->getCommands() as $cmd) {
                    $ddlOrder[] = $cmd->name . ':' . ($cmd->index ?? '');
                }
            });

        $afterCreateIndexes = array_merge($oldIndexes, [
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 1, 'Column_name' => 'room_id'],
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 2, 'Column_name' => 'session_id'],
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 3, 'Column_name' => 'from_epoch'],
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 4, 'Column_name' => 'to_epoch'],
        ]);
        $finalIndexes = [
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 1, 'Column_name' => 'room_id'],
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 2, 'Column_name' => 'session_id'],
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 3, 'Column_name' => 'from_epoch'],
            (object) ['Key_name' => 'uk_room_session_epoch_transition', 'Non_unique' => 0, 'Seq_in_index' => 4, 'Column_name' => 'to_epoch'],
            (object) ['Key_name' => 'fk_commit_session', 'Non_unique' => 1, 'Seq_in_index' => 1, 'Column_name' => 'session_id'],
        ];

        $connOp = $this->makeGuardMockConnection('mysql', 'manajemen_skripsi', 'root', 'manajemen_skripsi', 'root@localhost', false);
        $connOp->shouldReceive('getSchemaBuilder')->andReturn($schemaOp);
        $connOp->shouldReceive('select')->with(Mockery::pattern('/information_schema\.TABLES/'), Mockery::type('array'))->andReturn($tableRows);
        $connOp->shouldReceive('select')->with(Mockery::pattern('/information_schema\.COLUMNS/'), Mockery::type('array'))->andReturn($colRows);
        $connOp->shouldReceive('select')->with(Mockery::pattern('/KEY_COLUMN_USAGE/'), ['manajemen_skripsi', 'bchat_commits'])->andReturn($fkRows);
        $connOp->shouldReceive('select')->with('SHOW INDEX FROM `bchat_commits`', [])->andReturn($oldIndexes, $afterCreateIndexes, $finalIndexes);
        $connOp->shouldReceive('select')->with(Mockery::pattern('/IS NULL OR/'), [])->andReturn([(object) ['total' => 0]]);
        $connOp->shouldReceive('select')->with(Mockery::pattern('/bchat_room_sessions/'), [])->andReturn([(object) ['total' => 0]]);
        $connOp->shouldReceive('select')->with(Mockery::pattern('/bchat_rooms/'), [])->andReturn([(object) ['total' => 0]]);
        $connOp->shouldReceive('select')->with(Mockery::pattern('/GROUP BY room_id, session_id/'), [])->andReturn([]);

        $this->withMockedDbConnection($connOp, function () use ($migration, &$ddlOrder) {
            $migration->up();
            $this->assertSame(
                ['unique:uk_room_session_epoch_transition', 'dropUnique:uk_room_epoch_transition'],
                $ddlOrder
            );
        });

        // E. Guard assertFkSupportingIndexesExcluding menolak drop bila tak ada indeks ber-prefix room_id lain
        $ref = new \ReflectionMethod($migration, 'assertFkSupportingIndexesExcluding');
        $ref->setAccessible(true);
        try {
            $ref->invoke($migration, [
                'uk_room_epoch_transition' => ['is_unique' => true, 'columns' => ['room_id', 'from_epoch', 'to_epoch']],
                'fk_commit_session' => ['is_unique' => false, 'columns' => ['session_id']],
            ], 'uk_room_epoch_transition');
            $this->fail('assertFkSupportingIndexesExcluding seharusnya gagal bila tidak ada indeks ber-prefix room_id lain.');
        } catch (RuntimeException $e) {
            $this->assertStringContainsString('fk_commit_room', $e->getMessage());
        }
    }
}
