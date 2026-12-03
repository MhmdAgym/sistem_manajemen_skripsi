<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Models\BchatCommit;
use App\Models\BchatDeviceEviction;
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
use Illuminate\Database\Schema\Builder as SchemaBuilder;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Mockery;
use PDO;
use PDOStatement;
use RuntimeException;
use Tests\TestCase;

/**
 * Pengujian terarah untuk migrasi operasional P0-B Tahap 3:
 * database/migrations/operational/2026_11_29_000029_add_remove_commit_and_eviction_tracking_operational.php
 *
 * Seluruh eksekusi database nyata hanya berjalan pada manajemen_skripsi_test
 * menggunakan user unuha_tester, memulihkan skema penuh, dan membersihkan fixture
 * miliknya sendiri tanpa menyentuh data lain atau database operasional/staging.
 */
class BchatOperationalEvictionMigrationTest extends TestCase
{
    private const MIGRATION_REL_PATH = 'database/migrations/operational/2026_11_29_000029_add_remove_commit_and_eviction_tracking_operational.php';
    private const MIGRATION_RECORD_NAME = '2026_11_29_000029_add_remove_commit_and_eviction_tracking_operational';
    private const EXISTING_MIGRATION_000028 = 'database/migrations/testing/2026_11_28_000028_add_remove_commit_and_eviction_tracking.php';
    private const EXISTING_MIGRATION_000028_OP = 'database/migrations/operational/2026_11_27_000028_apply_bchat_commits_session_unique_index_operational.php';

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
     * @return array{engine: string, collation: string}|null
     */
    private function inspectTableMeta(string $tableName): ?array
    {
        $row = DB::selectOne(
            "SELECT ENGINE, TABLE_COLLATION
             FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = 'manajemen_skripsi_test' AND TABLE_NAME = ?",
            [$tableName]
        );

        if ($row === null) {
            return null;
        }

        return [
            'engine' => strtolower((string) ($row->ENGINE ?? $row->engine ?? '')),
            'collation' => strtolower((string) ($row->TABLE_COLLATION ?? $row->table_collation ?? '')),
        ];
    }

    /**
     * @return array<string, array{type: string, nullable: bool, default: ?string}>
     */
    private function inspectColumns(string $tableName): array
    {
        $rows = DB::select(
            "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = 'manajemen_skripsi_test' AND TABLE_NAME = ?",
            [$tableName]
        );

        $map = [];
        foreach ($rows as $row) {
            $name = strtolower((string) ($row->COLUMN_NAME ?? $row->column_name ?? ''));
            $rawDefault = $row->COLUMN_DEFAULT ?? $row->column_default ?? null;
            $map[$name] = [
                'type' => strtolower((string) ($row->COLUMN_TYPE ?? $row->column_type ?? '')),
                'nullable' => strtoupper((string) ($row->IS_NULLABLE ?? $row->is_nullable ?? 'NO')) === 'YES',
                'default' => $rawDefault === null ? null : (string) $rawDefault,
            ];
        }

        return $map;
    }

    /**
     * @return array<string, array{column: string, referenced_table: string, referenced_column: string, delete_rule: string, update_rule: string}>
     */
    private function inspectForeignKeys(string $tableName): array
    {
        $rows = DB::select(
            "SELECT rc.CONSTRAINT_NAME, kcu.COLUMN_NAME, kcu.REFERENCED_TABLE_NAME, kcu.REFERENCED_COLUMN_NAME, rc.DELETE_RULE, rc.UPDATE_RULE
             FROM information_schema.REFERENTIAL_CONSTRAINTS rc
             INNER JOIN information_schema.KEY_COLUMN_USAGE kcu
                ON kcu.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA
               AND kcu.TABLE_NAME = rc.TABLE_NAME
               AND kcu.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
             WHERE rc.CONSTRAINT_SCHEMA = 'manajemen_skripsi_test'
               AND rc.TABLE_NAME = ?
               AND kcu.REFERENCED_TABLE_NAME IS NOT NULL",
            [$tableName]
        );

        $map = [];
        foreach ($rows as $row) {
            $name = (string) ($row->CONSTRAINT_NAME ?? $row->constraint_name ?? '');
            $map[$name] = [
                'column' => strtolower((string) ($row->COLUMN_NAME ?? $row->column_name ?? '')),
                'referenced_table' => strtolower((string) ($row->REFERENCED_TABLE_NAME ?? $row->referenced_table_name ?? '')),
                'referenced_column' => strtolower((string) ($row->REFERENCED_COLUMN_NAME ?? $row->referenced_column_name ?? '')),
                'delete_rule' => strtoupper((string) ($row->DELETE_RULE ?? $row->delete_rule ?? '')),
                'update_rule' => strtoupper((string) ($row->UPDATE_RULE ?? $row->update_rule ?? '')),
            ];
        }

        return $map;
    }

    /**
     * @return array<string, array{is_unique: bool, columns: list<string>}>
     */
    private function inspectIndexes(string $tableName): array
    {
        $allowedTables = ['bchat_commits', 'bchat_device_evictions'];
        $this->assertContains($tableName, $allowedTables);

        $rows = DB::select("SHOW INDEX FROM `{$tableName}`");
        $grouped = [];

        foreach ($rows as $row) {
            $keyName = (string) ($row->Key_name ?? $row->key_name ?? '');
            $seq = (int) ($row->Seq_in_index ?? $row->seq_in_index ?? 0);
            $col = strtolower((string) ($row->Column_name ?? $row->column_name ?? ''));
            $nonUnique = (int) ($row->Non_unique ?? $row->non_unique ?? 1);

            if (!isset($grouped[$keyName])) {
                $grouped[$keyName] = [
                    'is_unique' => ($nonUnique === 0),
                    'seq_cols' => [],
                ];
            }
            $grouped[$keyName]['seq_cols'][$seq] = $col;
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

    private function assertSchemaMatchesFullSpec(): void
    {
        // 1. Verifikasi bchat_commits
        $commitCols = $this->inspectColumns('bchat_commits');
        $this->assertArrayHasKey('commit_type', $commitCols);
        $this->assertSame("enum('add','remove')", $commitCols['commit_type']['type']);
        $this->assertFalse($commitCols['commit_type']['nullable']);
        $this->assertSame('ADD', $commitCols['commit_type']['default']);

        $this->assertArrayHasKey('removed_device_id', $commitCols);
        $this->assertSame('bigint unsigned', $commitCols['removed_device_id']['type']);
        $this->assertTrue($commitCols['removed_device_id']['nullable']);
        $this->assertNull($commitCols['removed_device_id']['default']);

        $this->assertArrayHasKey('removed_leaf_index', $commitCols);
        $this->assertSame('int unsigned', $commitCols['removed_leaf_index']['type']);
        $this->assertTrue($commitCols['removed_leaf_index']['nullable']);
        $this->assertNull($commitCols['removed_leaf_index']['default']);

        $commitFks = $this->inspectForeignKeys('bchat_commits');
        $this->assertArrayHasKey('fk_commit_removed_device', $commitFks);
        $this->assertSame([
            'column' => 'removed_device_id',
            'referenced_table' => 'bchat_user_devices',
            'referenced_column' => 'id',
            'delete_rule' => 'SET NULL',
            'update_rule' => 'CASCADE',
        ], $commitFks['fk_commit_removed_device']);

        $commitIndexes = $this->inspectIndexes('bchat_commits');
        $this->assertArrayHasKey('idx_commit_removed_device', $commitIndexes);
        $this->assertFalse($commitIndexes['idx_commit_removed_device']['is_unique']);
        $this->assertSame(
            ['room_id', 'session_id', 'removed_device_id', 'status'],
            $commitIndexes['idx_commit_removed_device']['columns']
        );

        $this->assertArrayHasKey('uk_room_session_epoch_transition', $commitIndexes);
        $this->assertTrue($commitIndexes['uk_room_session_epoch_transition']['is_unique']);
        $this->assertSame(
            ['room_id', 'session_id', 'from_epoch', 'to_epoch'],
            $commitIndexes['uk_room_session_epoch_transition']['columns']
        );

        // 2. Verifikasi bchat_device_evictions (engine, collation, seluruh kolom, 7 FK, 3 indeks)
        $evictionMeta = $this->inspectTableMeta('bchat_device_evictions');
        $this->assertNotNull($evictionMeta);
        $this->assertSame('innodb', $evictionMeta['engine']);
        $this->assertSame('utf8mb4_unicode_ci', $evictionMeta['collation']);

        $evictionCols = $this->inspectColumns('bchat_device_evictions');
        $expectedEvictionCols = [
            'id' => ['type' => 'bigint unsigned', 'nullable' => false, 'default' => null],
            'eviction_uuid' => ['type' => 'char(36)', 'nullable' => false, 'default' => null],
            'room_id' => ['type' => 'bigint unsigned', 'nullable' => false, 'default' => null],
            'session_id' => ['type' => 'bigint unsigned', 'nullable' => false, 'default' => null],
            'target_user_id' => ['type' => 'bigint unsigned', 'nullable' => false, 'default' => null],
            'target_device_id' => ['type' => 'bigint unsigned', 'nullable' => false, 'default' => null],
            'resolution_mode' => [
                'type' => "enum('pending_remove_commit','commit_pending_acks','fallback_session_required','requires_device_onboarding','evicted_by_remove_commit','superseded_by_new_session')",
                'nullable' => false,
                'default' => 'PENDING_REMOVE_COMMIT',
            ],
            'remove_commit_id' => ['type' => 'bigint unsigned', 'nullable' => true, 'default' => null],
            'removed_leaf_index' => ['type' => 'int unsigned', 'nullable' => true, 'default' => null],
            'initiator_device_id' => ['type' => 'bigint unsigned', 'nullable' => true, 'default' => null],
            'fallback_session_id' => ['type' => 'bigint unsigned', 'nullable' => true, 'default' => null],
            'fallback_reason' => ['type' => 'varchar(255)', 'nullable' => true, 'default' => null],
            'resolved_at' => ['type' => 'timestamp', 'nullable' => true, 'default' => null],
            'created_at' => ['type' => 'timestamp', 'nullable' => true, 'default' => null],
            'updated_at' => ['type' => 'timestamp', 'nullable' => true, 'default' => null],
        ];

        $this->assertCount(count($expectedEvictionCols), $evictionCols);
        foreach ($expectedEvictionCols as $colName => $expectedMeta) {
            $this->assertArrayHasKey($colName, $evictionCols, "Kolom [{$colName}] wajib ada di bchat_device_evictions.");
            $this->assertSame($expectedMeta, $evictionCols[$colName], "Definisi kolom [{$colName}] tidak sesuai.");
        }

        $expectedEvictionFks = [
            'fk_eviction_room' => ['column' => 'room_id', 'referenced_table' => 'bchat_rooms', 'referenced_column' => 'id', 'delete_rule' => 'RESTRICT', 'update_rule' => 'CASCADE'],
            'fk_eviction_session' => ['column' => 'session_id', 'referenced_table' => 'bchat_room_sessions', 'referenced_column' => 'id', 'delete_rule' => 'RESTRICT', 'update_rule' => 'CASCADE'],
            'fk_eviction_target_user' => ['column' => 'target_user_id', 'referenced_table' => 'users', 'referenced_column' => 'id', 'delete_rule' => 'RESTRICT', 'update_rule' => 'CASCADE'],
            'fk_eviction_target_device' => ['column' => 'target_device_id', 'referenced_table' => 'bchat_user_devices', 'referenced_column' => 'id', 'delete_rule' => 'RESTRICT', 'update_rule' => 'CASCADE'],
            'fk_eviction_remove_commit' => ['column' => 'remove_commit_id', 'referenced_table' => 'bchat_commits', 'referenced_column' => 'id', 'delete_rule' => 'SET NULL', 'update_rule' => 'CASCADE'],
            'fk_eviction_initiator_device' => ['column' => 'initiator_device_id', 'referenced_table' => 'bchat_user_devices', 'referenced_column' => 'id', 'delete_rule' => 'SET NULL', 'update_rule' => 'CASCADE'],
            'fk_eviction_fallback_session' => ['column' => 'fallback_session_id', 'referenced_table' => 'bchat_room_sessions', 'referenced_column' => 'id', 'delete_rule' => 'SET NULL', 'update_rule' => 'CASCADE'],
        ];

        $evictionFks = $this->inspectForeignKeys('bchat_device_evictions');
        $this->assertCount(7, $evictionFks);
        foreach ($expectedEvictionFks as $fkName => $expectedFk) {
            $this->assertArrayHasKey($fkName, $evictionFks);
            $this->assertSame($expectedFk, $evictionFks[$fkName]);
        }

        $evictionIndexes = $this->inspectIndexes('bchat_device_evictions');
        $this->assertArrayHasKey('PRIMARY', $evictionIndexes);
        $this->assertArrayHasKey('uk_bchat_eviction_uuid', $evictionIndexes);
        $this->assertTrue($evictionIndexes['uk_bchat_eviction_uuid']['is_unique']);
        $this->assertSame(['eviction_uuid'], $evictionIndexes['uk_bchat_eviction_uuid']['columns']);

        $this->assertArrayHasKey('uk_room_session_target_eviction', $evictionIndexes);
        $this->assertTrue($evictionIndexes['uk_room_session_target_eviction']['is_unique']);
        $this->assertSame(['room_id', 'session_id', 'target_device_id'], $evictionIndexes['uk_room_session_target_eviction']['columns']);

        $this->assertArrayHasKey('idx_eviction_room_mode', $evictionIndexes);
        $this->assertFalse($evictionIndexes['idx_eviction_room_mode']['is_unique']);
        $this->assertSame(['room_id', 'resolution_mode'], $evictionIndexes['idx_eviction_room_mode']['columns']);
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
        $conn->shouldReceive('getSchemaBuilder')->never();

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
     * Membuat fixture terisolasi (user, device, room, session) dan mengembalikan daftar ID untuk cleanup presisi.
     *
     * @return array<string, mixed>
     */
    private function createIsolatedFixtureContext(): array
    {
        $userMhs = User::factory()->create([
            'role' => 'mahasiswa',
            'nomor_induk' => '91' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
        ]);
        $userDsn = User::factory()->create([
            'role' => 'dosen',
            'nomor_induk' => '81' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
        ]);

        $mhs = Mahasiswa::create([
            'user_id' => $userMhs->id,
            'NIM' => $userMhs->nomor_induk,
            'nama_mahasiswa' => 'Mhs Mig029 Test',
            'prodi' => 'Informatika',
        ]);
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhs->id_mahasiswa,
            'judul' => 'Uji Migrasi 000029 ' . Str::random(6),
            'status_judul' => 'disetujui',
        ]);
        $dosen = Dosen::create([
            'user_id' => $userDsn->id,
            'NIDN' => $userDsn->nomor_induk,
            'nama_dosen' => 'Dosen Mig029 Test',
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
            'group_id_hash' => hash('sha256', Str::random(32)),
        ]);

        BchatRoomMember::create([
            'room_id' => $room->id,
            'user_id' => $userMhs->id,
            'role' => 'mahasiswa',
            'is_active' => true,
        ]);
        BchatRoomMember::create([
            'room_id' => $room->id,
            'user_id' => $userDsn->id,
            'role' => 'dosen_pembimbing',
            'is_active' => true,
        ]);

        $session = BchatRoomSession::create([
            'session_uuid' => (string) Str::uuid(),
            'room_id' => $room->id,
            'generation_number' => 1,
            'status' => 'ACTIVE',
            'start_epoch' => 1,
            'start_sequence' => 1,
            'current_sequence' => 1,
            'created_by_user_id' => $userMhs->id,
            'activated_at' => now(),
        ]);

        $devMhs = BchatUserDevice::create([
            'user_id' => $userMhs->id,
            'device_uuid' => (string) Str::uuid(),
            'device_name' => 'Dev Mhs Mig029',
            'public_key' => bin2hex(random_bytes(32)),
            'public_key_fingerprint' => hash('sha256', random_bytes(32)),
            'status' => 'ACTIVE',
            'is_trusted' => 1,
            'trusted_at' => now(),
        ]);

        $devDsnRevoked = BchatUserDevice::create([
            'user_id' => $userDsn->id,
            'device_uuid' => (string) Str::uuid(),
            'device_name' => 'Dev Dsn Revoked Mig029',
            'public_key' => bin2hex(random_bytes(32)),
            'public_key_fingerprint' => hash('sha256', random_bytes(32)),
            'status' => 'REVOKED',
            'is_trusted' => 1,
            'trusted_at' => now()->subMinute(),
            'revoked_at' => now(),
            'revocation_reason' => 'TEST_FIXTURE',
        ]);

        return [
            'userMhs' => $userMhs,
            'userDsn' => $userDsn,
            'mhs' => $mhs,
            'skripsi' => $skripsi,
            'dosen' => $dosen,
            'penugasan' => $penugasan,
            'room' => $room,
            'session' => $session,
            'devMhs' => $devMhs,
            'devDsnRevoked' => $devDsnRevoked,
            'commitIds' => [],
            'evictionIds' => [],
        ];
    }

    /**
     * Menghapus HANYA record milik fixture ini secara presisi (child-to-parent).
     *
     * @param array<string, mixed> $ctx
     */
    private function cleanupIsolatedFixtureContext(array $ctx): void
    {
        if (!empty($ctx['evictionIds'])) {
            BchatDeviceEviction::whereIn('id', $ctx['evictionIds'])->delete();
        }
        if (!empty($ctx['commitIds'])) {
            BchatCommit::whereIn('id', $ctx['commitIds'])->delete();
        }

        BchatRoomSession::where('id', $ctx['session']->id)->delete();
        BchatRoomMember::where('room_id', $ctx['room']->id)->delete();
        BchatRoom::where('id', $ctx['room']->id)->delete();
        BchatUserDevice::whereIn('id', [$ctx['devMhs']->id, $ctx['devDsnRevoked']->id])->delete();
        PenugasanPembimbing::where('id', $ctx['penugasan']->id)->delete();
        Skripsi::where('id_skripsi', $ctx['skripsi']->id_skripsi)->delete();
        Dosen::where('id_dosen', $ctx['dosen']->id_dosen)->delete();
        Mahasiswa::where('id_mahasiswa', $ctx['mhs']->id_mahasiswa)->delete();
        User::whereIn('id', [$ctx['userMhs']->id, $ctx['userDsn']->id])->delete();
    }

    /**
     * 1. Verifikasi statis kueri inspeksi read-only 000029 dan keutuhan migrasi terdahulu.
     */
    public function test_static_review_and_read_only_queries_are_safe(): void
    {
        $this->assertFileExists(base_path(self::EXISTING_MIGRATION_000028));
        $this->assertFileExists(base_path(self::EXISTING_MIGRATION_000028_OP));

        $migration = $this->loadOperationalMigration();
        $queries = (new \ReflectionClass($migration))->getConstant('READ_ONLY_INSPECTION_QUERIES');
        $this->assertIsArray($queries);
        $this->assertArrayHasKey('session_identity', $queries);
        $this->assertArrayHasKey('evictions_row_count', $queries);
        $this->assertArrayHasKey('commits_remove_type_count', $queries);
        $this->assertArrayHasKey('commits_removed_device_count', $queries);
        $this->assertArrayHasKey('commits_removed_leaf_count', $queries);

        foreach ($queries as $key => $sql) {
            $trimmed = ltrim((string) $sql);
            $this->assertTrue(
                str_starts_with($trimmed, 'SELECT ') || str_starts_with($trimmed, 'SHOW '),
                "Query inspeksi [{$key}] wajib berupa SELECT atau SHOW saja."
            );
            $this->assertDoesNotMatchRegularExpression('/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|REPLACE)\b/i', $trimmed);
        }

        $content = file_get_contents(base_path(self::MIGRATION_REL_PATH));
        $this->assertNotFalse($content);
        $this->assertStringContainsString('assertAllowedDatabaseAndIdentity', $content);
        $this->assertStringContainsString('executeFixedReadOnlyInspection', $content);
        $this->assertStringContainsString('assertPrerequisiteSchema', $content);
        $this->assertStringContainsString('Rollback dibatalkan tanpa menghapus data', $content);
    }

    /**
     * 2. Guard database: mengizinkan manajemen_skripsi_test+unuha_tester dan menolak target/identitas/driver tidak sah tanpa DDL ke DB operasional.
     */
    public function test_database_guards_allow_unuha_tester_and_reject_invalid_targets_without_operational_ddl(): void
    {
        $migration = $this->loadOperationalMigration();

        // A. Guard positif: manajemen_skripsi_test + unuha_tester diizinkan (normal & pretend)
        $guardMethod = new \ReflectionMethod($migration, 'assertAllowedDatabaseAndIdentity');
        $guardMethod->setAccessible(true);

        foreach ([false, true] as $pretendMode) {
            foreach (['unuha_tester@localhost', 'unuha_tester@127.0.0.1'] as $authUser) {
                $okConn = $this->makeGuardMockConnection(
                    'mysql',
                    'manajemen_skripsi_test',
                    'unuha_tester',
                    'manajemen_skripsi_test',
                    $authUser,
                    $pretendMode
                );
                $this->assertSame('manajemen_skripsi_test', $guardMethod->invoke($migration, $okConn));
            }
        }

        // B. Driver non-MySQL/MariaDB: sqlite nyata (:memory:) dan mocked pgsql ditolak pada up() & down()
        Config::set('database.connections.op029_sqlite_guard', [
            'driver' => 'sqlite',
            'database' => ':memory:',
        ]);
        $originalDefault = Config::get('database.default');
        Config::set('database.default', 'op029_sqlite_guard');
        DB::purge('op029_sqlite_guard');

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

        // C. Staging, UAT, DB asing, identitas tidak cocok, pgsql, dan kontaminasi unuha_tester ke DB operasional ditolak
        $rejectedCases = [
            ['pgsql', 'manajemen_skripsi_test', 'unuha_tester', null, null, 'guard driver'],
            ['mysql', 'manajemen_skripsi_staging', 'root', null, null, 'guard database'],
            ['mysql', 'manajemen_skripsi_uat', 'root', null, null, 'guard database'],
            ['mysql', 'db_lain_tidak_dikenal', 'root', null, null, 'guard database'],
            ['mysql', 'manajemen_skripsi_test', 'unuha_tester', 'manajemen_skripsi_staging', 'unuha_tester@localhost', 'guard sesi'],
            ['mysql', 'manajemen_skripsi_test', 'unuha_tester', 'manajemen_skripsi', 'unuha_tester@localhost', 'guard konsistensi'],
            ['mysql', 'manajemen_skripsi_test', 'root', 'manajemen_skripsi_test', 'root@localhost', 'guard user test'],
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
     * 3. Struktur lengkap bchat_commits (3 kolom baru, FK, indeks) dan bchat_device_evictions (15 kolom, InnoDB, utf8mb4_unicode_ci, 7 FK, 3 indeks).
     */
    public function test_schema_structure_of_bchat_commits_and_bchat_device_evictions_matches_spec(): void
    {
        $this->assertSchemaMatchesFullSpec();
    }

    /**
     * 4 & 5. Siklus DDL nyata di manajemen_skripsi_test:
     *        - Rollback aman berhasil saat tidak ada data eviksi/REMOVE meskipun ada commit historis ADD.
     *        - Idempotensi down() dan mode --pretend.
     *        - Remigrate up() berhasil, mempertahankan uk_room_session_epoch_transition dan data commit historis ADD.
     *        - Cleanup hanya menghapus fixture miliknya sendiri.
     */
    public function test_real_mysql_ddl_safe_rollback_preserves_historical_add_commit_and_remigrate(): void
    {
        $this->assertSame(0, DB::table('bchat_device_evictions')->count(), 'Test DDL mensyaratkan bchat_device_evictions kosong di awal.');
        $this->assertSame(
            0,
            DB::table('bchat_commits')
                ->where('commit_type', 'REMOVE')
                ->orWhereNotNull('removed_device_id')
                ->orWhereNotNull('removed_leaf_index')
                ->count(),
            'Test DDL mensyaratkan belum ada metadata REMOVE pada bchat_commits.'
        );

        $initialCommitCount = DB::table('bchat_commits')->count();
        $initialMigCount = DB::table('migrations')->count();
        $migration = $this->loadOperationalMigration();
        $ctx = $this->createIsolatedFixtureContext();

        try {
            $historicalBytes = random_bytes(64);
            $historicalHash = hash('sha256', $historicalBytes);
            $historicalCommit = BchatCommit::create([
                'commit_uuid' => (string) Str::uuid(),
                'room_id' => $ctx['room']->id,
                'session_id' => $ctx['session']->id,
                'sender_user_id' => $ctx['userMhs']->id,
                'sender_device_id' => $ctx['devMhs']->id,
                'from_epoch' => 1,
                'to_epoch' => 2,
                'commit_message' => $historicalBytes,
                'commit_hash' => $historicalHash,
                'commit_type' => 'ADD',
                'removed_device_id' => null,
                'removed_leaf_index' => null,
                'status' => 'ACTIVE',
                'transition_completed_at' => now(),
            ]);
            $ctx['commitIds'][] = $historicalCommit->id;

            // A. Rollback aman berhasil meski ada commit historis bertipe ADD
            $migration->down();

            $this->assertNull($this->inspectTableMeta('bchat_device_evictions'));
            $colsAfterDown = $this->inspectColumns('bchat_commits');
            $this->assertArrayNotHasKey('commit_type', $colsAfterDown);
            $this->assertArrayNotHasKey('removed_device_id', $colsAfterDown);
            $this->assertArrayNotHasKey('removed_leaf_index', $colsAfterDown);

            $fksAfterDown = $this->inspectForeignKeys('bchat_commits');
            $this->assertArrayNotHasKey('fk_commit_removed_device', $fksAfterDown);

            $idxAfterDown = $this->inspectIndexes('bchat_commits');
            $this->assertArrayNotHasKey('idx_commit_removed_device', $idxAfterDown);
            $this->assertArrayHasKey('uk_room_session_epoch_transition', $idxAfterDown);

            // Commit historis ADD tetap terjaga saat rollback
            $this->assertDatabaseHas('bchat_commits', [
                'id' => $historicalCommit->id,
                'commit_uuid' => $historicalCommit->commit_uuid,
                'commit_hash' => $historicalHash,
                'from_epoch' => 1,
                'to_epoch' => 2,
                'status' => 'ACTIVE',
            ]);

            // Idempotensi down()
            $migration->down();
            $this->assertNull($this->inspectTableMeta('bchat_device_evictions'));

            // B. Uji --pretend saat skema berada di state pra-000029 (mencatat DDL tanpa mengubah DB atau migrations)
            $pretendQueries = DB::pretend(fn () => $migration->up());
            $this->assertNotEmpty($pretendQueries);
            $this->assertNull($this->inspectTableMeta('bchat_device_evictions'));

            if (!DB::table('migrations')->where('migration', self::MIGRATION_RECORD_NAME)->exists()) {
                $exitCode = Artisan::call('migrate', [
                    '--path' => self::MIGRATION_REL_PATH,
                    '--pretend' => true,
                ]);
                $artisanOut = Artisan::output();
                $this->assertSame(0, $exitCode, $artisanOut);
                $this->assertStringContainsString('bchat_device_evictions', $artisanOut);
                $this->assertStringContainsString('commit_type', $artisanOut);
                $this->assertNull($this->inspectTableMeta('bchat_device_evictions'));
                $this->assertSame($initialMigCount, DB::table('migrations')->count());
            }

            // C. Remigrate up() nyata -> seluruh struktur kembali utuh + data historis tetap terjaga
            $migration->up();
            $this->assertSchemaMatchesFullSpec();

            $reloadedCommit = BchatCommit::find($historicalCommit->id);
            $this->assertNotNull($reloadedCommit);
            $this->assertSame($historicalCommit->commit_uuid, $reloadedCommit->commit_uuid);
            $this->assertSame($historicalHash, $reloadedCommit->commit_hash);
            $this->assertSame($historicalBytes, $reloadedCommit->commit_message);
            $this->assertSame('ADD', $reloadedCommit->commit_type);
            $this->assertNull($reloadedCommit->removed_device_id);
            $this->assertNull($reloadedCommit->removed_leaf_index);

            // Idempotensi up() nyata & --pretend (0 DDL queries)
            $migration->up();
            $idempotentPretend = DB::pretend(fn () => $migration->up());
            $this->assertSame([], $idempotentPretend);
        } finally {
            if ($this->inspectTableMeta('bchat_device_evictions') === null) {
                $migration->up();
            }
            $this->cleanupIsolatedFixtureContext($ctx);
            $this->assertSame($initialCommitCount, DB::table('bchat_commits')->count());
            $this->assertSame(0, DB::table('bchat_device_evictions')->count());
            $this->assertSame($initialMigCount, DB::table('migrations')->count());
        }
    }

    /**
     * 4 (lanjutan). Rollback down() ditolak fail-closed jika bchat_device_evictions berisi data
     *               atau jika bchat_commits memiliki commit REMOVE / metadata removal, tanpa menghapus objek maupun data.
     */
    public function test_down_aborts_fail_closed_when_eviction_or_remove_metadata_exists(): void
    {
        $migration = $this->loadOperationalMigration();
        $baseTxLevel = DB::transactionLevel();

        $cases = [
            'eviction_row' => ['expected_substr' => 'bchat_device_evictions'],
            'commit_type_remove' => ['expected_substr' => 'commit_type'],
            'removed_device_id_set' => ['expected_substr' => 'removed_device_id'],
            'removed_leaf_index_set' => ['expected_substr' => 'removed_leaf_index'],
        ];

        foreach ($cases as $caseKey => $meta) {
            DB::beginTransaction();

            try {
                $ctx = $this->createIsolatedFixtureContext();

                $commitPayload = [
                    'commit_uuid' => (string) Str::uuid(),
                    'room_id' => $ctx['room']->id,
                    'session_id' => $ctx['session']->id,
                    'sender_user_id' => $ctx['userMhs']->id,
                    'sender_device_id' => $ctx['devMhs']->id,
                    'from_epoch' => 1,
                    'to_epoch' => 2,
                    'commit_message' => random_bytes(64),
                    'commit_hash' => hash('sha256', random_bytes(32)),
                    'commit_type' => $caseKey === 'commit_type_remove' ? 'REMOVE' : 'ADD',
                    'removed_device_id' => $caseKey === 'removed_device_id_set' ? $ctx['devDsnRevoked']->id : null,
                    'removed_leaf_index' => $caseKey === 'removed_leaf_index_set' ? 2 : null,
                    'status' => 'ACTIVE',
                ];
                $commit = BchatCommit::create($commitPayload);

                $eviction = null;
                if ($caseKey === 'eviction_row') {
                    $eviction = BchatDeviceEviction::create([
                        'eviction_uuid' => (string) Str::uuid(),
                        'room_id' => $ctx['room']->id,
                        'session_id' => $ctx['session']->id,
                        'target_user_id' => $ctx['userDsn']->id,
                        'target_device_id' => $ctx['devDsnRevoked']->id,
                        'resolution_mode' => BchatDeviceEviction::MODE_PENDING_REMOVE_COMMIT,
                        'remove_commit_id' => $commit->id,
                        'initiator_device_id' => $ctx['devMhs']->id,
                    ]);
                }

                foreach ([false, true] as $pretendFlag) {
                    try {
                        if ($pretendFlag) {
                            DB::pretend(fn () => $migration->down());
                        } else {
                            $migration->down();
                        }
                        $this->fail("Rollback seharusnya ditolak pada skenario [{$caseKey}].");
                    } catch (RuntimeException $e) {
                        $this->assertStringContainsString('Rollback dibatalkan tanpa menghapus data', $e->getMessage());
                        $this->assertStringContainsString($meta['expected_substr'], $e->getMessage());
                    }
                }

                // Pastikan objek skema & baris data tidak tersentuh
                $this->assertSchemaMatchesFullSpec();
                $this->assertDatabaseHas('bchat_commits', ['id' => $commit->id, 'commit_uuid' => $commit->commit_uuid]);
                if ($eviction !== null) {
                    $this->assertDatabaseHas('bchat_device_evictions', ['id' => $eviction->id, 'eviction_uuid' => $eviction->eviction_uuid]);
                }
            } finally {
                while (DB::transactionLevel() > $baseTxLevel) {
                    DB::rollBack();
                }
            }
        }
    }
}

