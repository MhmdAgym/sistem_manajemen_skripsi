<?php

declare(strict_types=1);

use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    private const ALLOWED_DRIVERS = ['mysql', 'mariadb'];
    private const TEST_DATABASE = 'manajemen_skripsi_test';
    private const OPERATIONAL_DATABASE = 'manajemen_skripsi';
    private const ALLOWED_DATABASES = [
        self::TEST_DATABASE,
        self::OPERATIONAL_DATABASE,
    ];
    private const BLOCKED_DATABASES = [
        'manajemen_skripsi_staging',
        'manajemen_skripsi_uat',
    ];
    private const TEST_USERNAME = 'unuha_tester';
    private const ALLOWED_TEST_AUTH_USERS = [
        'unuha_tester@localhost',
        'unuha_tester@127.0.0.1',
    ];

    private const COMMITS_TABLE = 'bchat_commits';
    private const EVICTIONS_TABLE = 'bchat_device_evictions';
    private const PREREQUISITE_TABLES = [
        'bchat_commits',
        'bchat_rooms',
        'bchat_room_sessions',
        'bchat_user_devices',
        'users',
    ];
    private const REQUIRED_COMMIT_EXISTING_COLUMNS = [
        'room_id',
        'session_id',
        'commit_hash',
        'added_device_id',
        'status',
    ];
    private const SESSION_EPOCH_UNIQUE_INDEX = 'uk_room_session_epoch_transition';
    private const SESSION_EPOCH_UNIQUE_COLUMNS = ['room_id', 'session_id', 'from_epoch', 'to_epoch'];

    private const REMOVED_DEVICE_FK = 'fk_commit_removed_device';
    private const REMOVED_DEVICE_IDX = 'idx_commit_removed_device';
    private const REMOVED_DEVICE_IDX_COLUMNS = ['room_id', 'session_id', 'removed_device_id', 'status'];
    private const ADDED_COMMIT_COLUMNS = ['commit_type', 'removed_device_id', 'removed_leaf_index'];

    private const EXPECTED_ENGINE = 'innodb';
    private const EXPECTED_COLLATION = 'utf8mb4_unicode_ci';

    private const EVICTION_RESOLUTION_MODES = [
        'PENDING_REMOVE_COMMIT',
        'COMMIT_PENDING_ACKS',
        'FALLBACK_SESSION_REQUIRED',
        'REQUIRES_DEVICE_ONBOARDING',
        'EVICTED_BY_REMOVE_COMMIT',
        'SUPERSEDED_BY_NEW_SESSION',
    ];

    private const REQUIRED_EVICTION_COLUMNS = [
        'id',
        'eviction_uuid',
        'room_id',
        'session_id',
        'target_user_id',
        'target_device_id',
        'resolution_mode',
        'remove_commit_id',
        'removed_leaf_index',
        'initiator_device_id',
        'fallback_session_id',
        'fallback_reason',
        'resolved_at',
        'created_at',
        'updated_at',
    ];

    private const EVICTION_FOREIGN_KEYS = [
        'fk_eviction_room' => [
            'column' => 'room_id',
            'referenced_table' => 'bchat_rooms',
            'referenced_column' => 'id',
            'delete_rule' => 'RESTRICT',
            'update_rule' => 'CASCADE',
        ],
        'fk_eviction_session' => [
            'column' => 'session_id',
            'referenced_table' => 'bchat_room_sessions',
            'referenced_column' => 'id',
            'delete_rule' => 'RESTRICT',
            'update_rule' => 'CASCADE',
        ],
        'fk_eviction_target_user' => [
            'column' => 'target_user_id',
            'referenced_table' => 'users',
            'referenced_column' => 'id',
            'delete_rule' => 'RESTRICT',
            'update_rule' => 'CASCADE',
        ],
        'fk_eviction_target_device' => [
            'column' => 'target_device_id',
            'referenced_table' => 'bchat_user_devices',
            'referenced_column' => 'id',
            'delete_rule' => 'RESTRICT',
            'update_rule' => 'CASCADE',
        ],
        'fk_eviction_remove_commit' => [
            'column' => 'remove_commit_id',
            'referenced_table' => 'bchat_commits',
            'referenced_column' => 'id',
            'delete_rule' => 'SET NULL',
            'update_rule' => 'CASCADE',
        ],
        'fk_eviction_initiator_device' => [
            'column' => 'initiator_device_id',
            'referenced_table' => 'bchat_user_devices',
            'referenced_column' => 'id',
            'delete_rule' => 'SET NULL',
            'update_rule' => 'CASCADE',
        ],
        'fk_eviction_fallback_session' => [
            'column' => 'fallback_session_id',
            'referenced_table' => 'bchat_room_sessions',
            'referenced_column' => 'id',
            'delete_rule' => 'SET NULL',
            'update_rule' => 'CASCADE',
        ],
    ];

    private const EVICTION_EXPECTED_INDEXES = [
        'uk_bchat_eviction_uuid' => [
            'is_unique' => true,
            'columns' => ['eviction_uuid'],
        ],
        'uk_room_session_target_eviction' => [
            'is_unique' => true,
            'columns' => ['room_id', 'session_id', 'target_device_id'],
        ],
        'idx_eviction_room_mode' => [
            'is_unique' => false,
            'columns' => ['room_id', 'resolution_mode'],
        ],
    ];

    /**
     * Daftar statis kueri inspeksi read-only yang diizinkan (hanya SELECT / SHOW).
     */
    private const READ_ONLY_INSPECTION_QUERIES = [
        'session_identity' => 'SELECT DATABASE() AS active_db, CURRENT_USER() AS auth_user',
        'existing_tables' => "SELECT TABLE_NAME, ENGINE, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (?, ?, ?, ?, ?, ?) AND TABLE_TYPE IN ('BASE TABLE', 'SYSTEM VERSIONED')",
        'table_columns' => 'SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
        'referenced_id_columns' => "SELECT TABLE_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND COLUMN_NAME = 'id' AND TABLE_NAME IN (?, ?, ?, ?, ?)",
        'table_foreign_keys' => 'SELECT rc.CONSTRAINT_NAME, kcu.COLUMN_NAME, kcu.REFERENCED_TABLE_NAME, kcu.REFERENCED_COLUMN_NAME, rc.DELETE_RULE, rc.UPDATE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS rc INNER JOIN information_schema.KEY_COLUMN_USAGE kcu ON kcu.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA AND kcu.TABLE_NAME = rc.TABLE_NAME AND kcu.CONSTRAINT_NAME = rc.CONSTRAINT_NAME WHERE rc.CONSTRAINT_SCHEMA = ? AND rc.TABLE_NAME = ? AND kcu.REFERENCED_TABLE_NAME IS NOT NULL',
        'commits_indexes' => 'SHOW INDEX FROM `bchat_commits`',
        'evictions_indexes' => 'SHOW INDEX FROM `bchat_device_evictions`',
        'evictions_row_count' => 'SELECT COUNT(*) AS total FROM `bchat_device_evictions`',
        'commits_remove_type_count' => "SELECT COUNT(*) AS total FROM `bchat_commits` WHERE `commit_type` = 'REMOVE'",
        'commits_removed_device_count' => 'SELECT COUNT(*) AS total FROM `bchat_commits` WHERE `removed_device_id` IS NOT NULL',
        'commits_removed_leaf_count' => 'SELECT COUNT(*) AS total FROM `bchat_commits` WHERE `removed_leaf_index` IS NOT NULL',
    ];

    private function isPretending(ConnectionInterface $connection): bool
    {
        return method_exists($connection, 'pretending') && (bool) $connection->pretending();
    }

    /**
     * Menjalankan hanya query inspeksi read-only terdaftar (SELECT/SHOW), termasuk saat mode --pretend.
     *
     * @param list<int|string> $bindings
     * @return list<object>
     */
    private function executeFixedReadOnlyInspection(
        ConnectionInterface $connection,
        string $queryKey,
        array $bindings = []
    ): array {
        if (!isset(self::READ_ONLY_INSPECTION_QUERIES[$queryKey])) {
            throw new RuntimeException(
                "Migration dibatalkan: kunci inspeksi [{$queryKey}] tidak terdaftar."
            );
        }

        $sql = ltrim(self::READ_ONLY_INSPECTION_QUERIES[$queryKey]);
        if (!str_starts_with($sql, 'SELECT ') && !str_starts_with($sql, 'SHOW ')) {
            throw new RuntimeException(
                "Migration dibatalkan: query inspeksi [{$queryKey}] bukan SELECT/SHOW yang sah."
            );
        }

        try {
            if (!$this->isPretending($connection)) {
                return array_values($connection->select($sql, $bindings));
            }

            if (method_exists($connection, 'reconnectIfMissingConnection')) {
                $connection->reconnectIfMissingConnection();
            }

            $pdo = method_exists($connection, 'getPdo') ? $connection->getPdo() : null;
            if (!$pdo instanceof PDO) {
                throw new RuntimeException(
                    'Objek PDO koneksi tidak tersedia untuk inspeksi read-only pada mode pretend.'
                );
            }

            $statement = $pdo->prepare($sql);
            if ($statement === false) {
                throw new RuntimeException("Gagal menyiapkan statement PDO untuk inspeksi [{$queryKey}].");
            }

            if ($statement->execute($bindings) === false) {
                throw new RuntimeException("Gagal mengeksekusi statement PDO untuk inspeksi [{$queryKey}].");
            }

            $rows = $statement->fetchAll(PDO::FETCH_OBJ);

            return is_array($rows) ? array_values($rows) : [];
        } catch (RuntimeException $e) {
            throw $e;
        } catch (Throwable $e) {
            throw new RuntimeException(
                "Migration dibatalkan (inspeksi [{$queryKey}] gagal secara fail-closed): " . $e->getMessage(),
                0,
                $e
            );
        }
    }

    /**
     * Guard dua arah: hanya mengizinkan manajemen_skripsi_test (unuha_tester) dan manajemen_skripsi (non-tester).
     */
    private function assertAllowedDatabaseAndIdentity(ConnectionInterface $connection): string
    {
        $driver = strtolower((string) $connection->getDriverName());
        if (!in_array($driver, self::ALLOWED_DRIVERS, true)) {
            throw new RuntimeException(
                "Migration dibatalkan (guard driver): driver [{$driver}] tidak diizinkan, wajib mysql atau mariadb."
            );
        }

        $configDb = trim((string) $connection->getConfig('database'));
        $configUser = trim((string) $connection->getConfig('username'));

        if (
            $configDb === ''
            || in_array($configDb, self::BLOCKED_DATABASES, true)
            || !in_array($configDb, self::ALLOWED_DATABASES, true)
        ) {
            throw new RuntimeException(
                "Migration dibatalkan (guard database): database konfigurasi [{$configDb}] ditolak. Hanya [" . implode(', ', self::ALLOWED_DATABASES) . '] yang diizinkan.'
            );
        }

        $sessionRows = $this->executeFixedReadOnlyInspection($connection, 'session_identity');
        $session = $sessionRows[0] ?? null;
        $activeDb = trim((string) ($session->active_db ?? ''));
        $authUser = trim((string) ($session->auth_user ?? ''));

        if ($activeDb === '' || $authUser === '') {
            throw new RuntimeException(
                'Migration dibatalkan (guard sesi): SELECT DATABASE() atau CURRENT_USER() mengembalikan nilai kosong.'
            );
        }

        if (in_array($activeDb, self::BLOCKED_DATABASES, true) || !in_array($activeDb, self::ALLOWED_DATABASES, true)) {
            throw new RuntimeException(
                "Migration dibatalkan (guard sesi): database aktif server [{$activeDb}] ditolak."
            );
        }

        if ($activeDb !== $configDb) {
            throw new RuntimeException(
                "Migration dibatalkan (guard konsistensi): database aktif server [{$activeDb}] tidak cocok dengan konfigurasi [{$configDb}]."
            );
        }

        if ($activeDb === self::TEST_DATABASE) {
            if ($configUser !== self::TEST_USERNAME || !in_array($authUser, self::ALLOWED_TEST_AUTH_USERS, true)) {
                throw new RuntimeException(
                    'Migration dibatalkan (guard user test): koneksi ke [' . self::TEST_DATABASE . "] wajib menggunakan user tester sah, ditemukan config=[{$configUser}], server=[{$authUser}]."
                );
            }
        }

        if ($activeDb === self::OPERATIONAL_DATABASE) {
            if ($configUser === self::TEST_USERNAME || str_starts_with($authUser, self::TEST_USERNAME . '@')) {
                throw new RuntimeException(
                    "Migration dibatalkan (guard anti-kontaminasi): user test [{$authUser}] dilarang mengakses database operasional [" . self::OPERATIONAL_DATABASE . '].'
                );
            }
        }

        return $activeDb;
    }

    /**
     * @return array<string, array{engine: string, collation: string}>
     */
    private function getExistingTables(ConnectionInterface $connection, string $activeDb): array
    {
        $rows = $this->executeFixedReadOnlyInspection(
            $connection,
            'existing_tables',
            array_merge([$activeDb], self::PREREQUISITE_TABLES, [self::EVICTIONS_TABLE])
        );

        $tables = [];
        foreach ($rows as $row) {
            $name = strtolower((string) ($row->TABLE_NAME ?? $row->table_name ?? ''));
            if ($name === '') {
                continue;
            }
            $tables[$name] = [
                'engine' => strtolower((string) ($row->ENGINE ?? $row->engine ?? '')),
                'collation' => strtolower((string) ($row->TABLE_COLLATION ?? $row->table_collation ?? '')),
            ];
        }

        return $tables;
    }

    /**
     * @return array<string, array{type: string, nullable: bool, default: ?string}>
     */
    private function getTableColumns(ConnectionInterface $connection, string $activeDb, string $tableName): array
    {
        $rows = $this->executeFixedReadOnlyInspection($connection, 'table_columns', [$activeDb, $tableName]);
        $columns = [];

        foreach ($rows as $row) {
            $name = strtolower((string) ($row->COLUMN_NAME ?? $row->column_name ?? ''));
            if ($name === '') {
                continue;
            }
            $rawDefault = $row->COLUMN_DEFAULT ?? $row->column_default ?? null;
            $columns[$name] = [
                'type' => strtolower((string) ($row->COLUMN_TYPE ?? $row->column_type ?? '')),
                'nullable' => strtoupper((string) ($row->IS_NULLABLE ?? $row->is_nullable ?? 'NO')) === 'YES',
                'default' => $rawDefault === null ? null : (string) $rawDefault,
            ];
        }

        return $columns;
    }

    /**
     * @return array<string, array{column: string, referenced_table: string, referenced_column: string, delete_rule: string, update_rule: string}>
     */
    private function getTableForeignKeys(ConnectionInterface $connection, string $activeDb, string $tableName): array
    {
        $rows = $this->executeFixedReadOnlyInspection($connection, 'table_foreign_keys', [$activeDb, $tableName]);
        $fks = [];

        foreach ($rows as $row) {
            $name = (string) ($row->CONSTRAINT_NAME ?? $row->constraint_name ?? '');
            if ($name === '') {
                continue;
            }
            $fks[$name] = [
                'column' => strtolower((string) ($row->COLUMN_NAME ?? $row->column_name ?? '')),
                'referenced_table' => strtolower((string) ($row->REFERENCED_TABLE_NAME ?? $row->referenced_table_name ?? '')),
                'referenced_column' => strtolower((string) ($row->REFERENCED_COLUMN_NAME ?? $row->referenced_column_name ?? '')),
                'delete_rule' => strtoupper((string) ($row->DELETE_RULE ?? $row->delete_rule ?? '')),
                'update_rule' => strtoupper((string) ($row->UPDATE_RULE ?? $row->update_rule ?? '')),
            ];
        }

        return $fks;
    }

    /**
     * @return array<string, array{is_unique: bool, columns: list<string>}>
     */
    private function getTableIndexes(ConnectionInterface $connection, string $queryKey): array
    {
        $rows = $this->executeFixedReadOnlyInspection($connection, $queryKey);
        $grouped = [];

        foreach ($rows as $row) {
            $keyName = (string) ($row->Key_name ?? $row->key_name ?? '');
            $seq = (int) ($row->Seq_in_index ?? $row->seq_in_index ?? 0);
            $colName = strtolower((string) ($row->Column_name ?? $row->column_name ?? ''));
            $nonUnique = (int) ($row->Non_unique ?? $row->non_unique ?? 1);

            if ($keyName === '') {
                continue;
            }

            if (!isset($grouped[$keyName])) {
                $grouped[$keyName] = [
                    'is_unique' => ($nonUnique === 0),
                    'seq_cols' => [],
                ];
            }

            $grouped[$keyName]['seq_cols'][$seq] = $colName;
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
     * @param array<string, array{is_unique: bool, columns: list<string>}> $indexes
     * @param list<string> $expectedColumns
     */
    private function assertIndexMatches(array $indexes, string $indexName, bool $expectedUnique, array $expectedColumns): void
    {
        if (!isset($indexes[$indexName])) {
            throw new RuntimeException(
                "Migration dibatalkan: indeks wajib [{$indexName}] tidak ditemukan."
            );
        }

        $meta = $indexes[$indexName];
        if ($meta['is_unique'] !== $expectedUnique || $meta['columns'] !== $expectedColumns) {
            $actualKind = $meta['is_unique'] ? 'UNIQUE' : 'NON-UNIQUE';
            $expectedKind = $expectedUnique ? 'UNIQUE' : 'NON-UNIQUE';
            throw new RuntimeException(
                "Migration dibatalkan: definisi indeks [{$indexName}] tidak sesuai. Ditemukan {$actualKind} (" . implode(', ', $meta['columns']) . "), diharapkan {$expectedKind} (" . implode(', ', $expectedColumns) . ').'
            );
        }
    }

    /**
     * @param array<string, array{column: string, referenced_table: string, referenced_column: string, delete_rule: string, update_rule: string}> $fks
     * @param array{column: string, referenced_table: string, referenced_column: string, delete_rule: string, update_rule: string} $expected
     */
    private function assertForeignKeyMatches(array $fks, string $fkName, array $expected): void
    {
        if (!isset($fks[$fkName])) {
            throw new RuntimeException(
                "Migration dibatalkan: foreign key [{$fkName}] tidak ditemukan."
            );
        }

        $actual = $fks[$fkName];
        if (
            $actual['column'] !== $expected['column']
            || $actual['referenced_table'] !== $expected['referenced_table']
            || $actual['referenced_column'] !== $expected['referenced_column']
            || $actual['delete_rule'] !== $expected['delete_rule']
            || $actual['update_rule'] !== $expected['update_rule']
        ) {
            throw new RuntimeException(
                "Migration dibatalkan: definisi foreign key [{$fkName}] tidak sesuai (ditemukan {$actual['column']} -> {$actual['referenced_table']}.{$actual['referenced_column']} ON DELETE {$actual['delete_rule']} ON UPDATE {$actual['update_rule']})."
            );
        }
    }

    /**
     * Memverifikasi prasyarat skema dasar dan indeks unik session epoch pada bchat_commits.
     *
     * @return array<string, array{engine: string, collation: string}>
     */
    private function assertPrerequisiteSchema(ConnectionInterface $connection, string $activeDb): array
    {
        $tables = $this->getExistingTables($connection, $activeDb);

        foreach (self::PREREQUISITE_TABLES as $table) {
            if (!isset($tables[$table])) {
                throw new RuntimeException(
                    "Migration dibatalkan: tabel prasyarat [{$table}] tidak ditemukan pada database [{$activeDb}]."
                );
            }
            if ($tables[$table]['engine'] !== self::EXPECTED_ENGINE || $tables[$table]['collation'] !== self::EXPECTED_COLLATION) {
                throw new RuntimeException(
                    "Migration dibatalkan: engine/collation tabel [{$table}] tidak sesuai ({$tables[$table]['engine']}/{$tables[$table]['collation']})."
                );
            }
        }

        $refRows = $this->executeFixedReadOnlyInspection(
            $connection,
            'referenced_id_columns',
            array_merge([$activeDb], self::PREREQUISITE_TABLES)
        );
        $refTypes = [];
        foreach ($refRows as $row) {
            $tbl = strtolower((string) ($row->TABLE_NAME ?? $row->table_name ?? ''));
            $refTypes[$tbl] = strtolower((string) ($row->COLUMN_TYPE ?? $row->column_type ?? ''));
        }

        foreach (self::PREREQUISITE_TABLES as $table) {
            if (($refTypes[$table] ?? '') !== 'bigint unsigned') {
                throw new RuntimeException(
                    "Migration dibatalkan: tipe kolom [{$table}.id] harus bigint unsigned, ditemukan [" . ($refTypes[$table] ?? 'tidak ada') . '].'
                );
            }
        }

        $commitCols = $this->getTableColumns($connection, $activeDb, self::COMMITS_TABLE);
        foreach (self::REQUIRED_COMMIT_EXISTING_COLUMNS as $col) {
            if (!isset($commitCols[$col])) {
                throw new RuntimeException(
                    "Migration dibatalkan: kolom wajib [{$col}] tidak ditemukan pada tabel bchat_commits."
                );
            }
        }

        $commitIndexes = $this->getTableIndexes($connection, 'commits_indexes');
        $this->assertIndexMatches($commitIndexes, self::SESSION_EPOCH_UNIQUE_INDEX, true, self::SESSION_EPOCH_UNIQUE_COLUMNS);

        return $tables;
    }

    /**
     * Memastikan kolom tambahan bchat_commits (bila sudah ada sebagian/seluruhnya) sesuai tipe & default yang aman bagi histori.
     *
     * @param array<string, array{type: string, nullable: bool, default: ?string}> $commitCols
     */
    private function assertExistingAddedCommitColumnsMatch(array $commitCols): void
    {
        if (isset($commitCols['commit_type'])) {
            $meta = $commitCols['commit_type'];
            if ($meta['type'] !== "enum('add','remove')" || $meta['nullable'] || strtoupper((string) $meta['default']) !== 'ADD') {
                throw new RuntimeException(
                    "Migration dibatalkan: definisi kolom eksisting [bchat_commits.commit_type] tidak sesuai ({$meta['type']}, nullable=" . ($meta['nullable'] ? 'true' : 'false') . ', default=' . ($meta['default'] ?? 'NULL') . ').'
                );
            }
        }

        if (isset($commitCols['removed_device_id'])) {
            $meta = $commitCols['removed_device_id'];
            if ($meta['type'] !== 'bigint unsigned' || !$meta['nullable']) {
                throw new RuntimeException(
                    "Migration dibatalkan: definisi kolom eksisting [bchat_commits.removed_device_id] harus bigint unsigned nullable, ditemukan [{$meta['type']}]."
                );
            }
        }

        if (isset($commitCols['removed_leaf_index'])) {
            $meta = $commitCols['removed_leaf_index'];
            if ($meta['type'] !== 'int unsigned' || !$meta['nullable']) {
                throw new RuntimeException(
                    "Migration dibatalkan: definisi kolom eksisting [bchat_commits.removed_leaf_index] harus int unsigned nullable, ditemukan [{$meta['type']}]."
                );
            }
        }
    }

    /**
     * Memverifikasi struktur tabel bchat_device_evictions secara penuh (kolom, FK, dan indeks).
     */
    private function assertEvictionsTableMatchesSpec(ConnectionInterface $connection, string $activeDb): void
    {
        $cols = $this->getTableColumns($connection, $activeDb, self::EVICTIONS_TABLE);
        foreach (self::REQUIRED_EVICTION_COLUMNS as $colName) {
            if (!isset($cols[$colName])) {
                throw new RuntimeException(
                    "Migration dibatalkan: kolom wajib [{$colName}] tidak ditemukan pada tabel bchat_device_evictions."
                );
            }
        }

        $fks = $this->getTableForeignKeys($connection, $activeDb, self::EVICTIONS_TABLE);
        foreach (self::EVICTION_FOREIGN_KEYS as $fkName => $expected) {
            $this->assertForeignKeyMatches($fks, $fkName, $expected);
        }

        $indexes = $this->getTableIndexes($connection, 'evictions_indexes');
        foreach (self::EVICTION_EXPECTED_INDEXES as $idxName => $meta) {
            $this->assertIndexMatches($indexes, $idxName, $meta['is_unique'], $meta['columns']);
        }
    }

    /**
     * Memastikan FK room_id dan session_id pada bchat_commits tetap memiliki indeks pendukung saat idx_commit_removed_device dihapus.
     *
     * @param array<string, array{is_unique: bool, columns: list<string>}> $indexes
     */
    private function assertCommitFkSupportingIndexesExcluding(array $indexes, string $excludedIndexName): void
    {
        $hasRoomSupport = false;
        $hasSessionSupport = false;

        foreach ($indexes as $keyName => $meta) {
            if ($keyName === $excludedIndexName) {
                continue;
            }
            $firstCol = $meta['columns'][0] ?? null;
            if ($firstCol === 'room_id') {
                $hasRoomSupport = true;
            }
            if ($firstCol === 'session_id') {
                $hasSessionSupport = true;
            }
        }

        if (!$hasRoomSupport) {
            throw new RuntimeException(
                "Migration dibatalkan: tidak ada indeks pendukung tersisa untuk FK room_id jika [{$excludedIndexName}] dihapus."
            );
        }

        if (!$hasSessionSupport) {
            throw new RuntimeException(
                "Migration dibatalkan: tidak ada indeks pendukung tersisa untuk FK session_id jika [{$excludedIndexName}] dihapus."
            );
        }
    }

    /**
     * Run the migrations.
     */
    public function up(): void
    {
        $connection = DB::connection();
        $activeDb = $this->assertAllowedDatabaseAndIdentity($connection);
        $tables = $this->assertPrerequisiteSchema($connection, $activeDb);

        $isPretending = $this->isPretending($connection);
        $schema = $connection->getSchemaBuilder();

        $commitCols = $this->getTableColumns($connection, $activeDb, self::COMMITS_TABLE);
        $this->assertExistingAddedCommitColumnsMatch($commitCols);

        $missingCommitCols = array_values(array_filter(
            self::ADDED_COMMIT_COLUMNS,
            static fn (string $col): bool => !isset($commitCols[$col])
        ));

        if ($missingCommitCols !== []) {
            $schema->table(self::COMMITS_TABLE, function (Blueprint $table) use ($commitCols): void {
                if (!isset($commitCols['commit_type'])) {
                    $table->enum('commit_type', ['ADD', 'REMOVE'])
                        ->default('ADD')
                        ->after('commit_hash')
                        ->comment('Jenis proposal Commit MLS: ADD (default historis) atau REMOVE');
                }

                if (!isset($commitCols['removed_device_id'])) {
                    $table->unsignedBigInteger('removed_device_id')
                        ->nullable()
                        ->after('added_device_id')
                        ->comment('FK ke bchat_user_devices(id) perangkat target eviksi untuk commit REMOVE');
                }

                if (!isset($commitCols['removed_leaf_index'])) {
                    $table->unsignedInteger('removed_leaf_index')
                        ->nullable()
                        ->after('removed_device_id')
                        ->comment('LeafIndex target pada RatchetTree saat Remove Commit dibuat');
                }
            });
        }

        $commitFks = $this->getTableForeignKeys($connection, $activeDb, self::COMMITS_TABLE);
        $expectedRemovedFk = [
            'column' => 'removed_device_id',
            'referenced_table' => 'bchat_user_devices',
            'referenced_column' => 'id',
            'delete_rule' => 'SET NULL',
            'update_rule' => 'CASCADE',
        ];
        if (isset($commitFks[self::REMOVED_DEVICE_FK])) {
            $this->assertForeignKeyMatches($commitFks, self::REMOVED_DEVICE_FK, $expectedRemovedFk);
        } else {
            $schema->table(self::COMMITS_TABLE, function (Blueprint $table): void {
                $table->foreign('removed_device_id', self::REMOVED_DEVICE_FK)
                    ->references('id')
                    ->on('bchat_user_devices')
                    ->nullOnDelete()
                    ->cascadeOnUpdate();
            });
        }

        $commitIndexes = $this->getTableIndexes($connection, 'commits_indexes');
        if (isset($commitIndexes[self::REMOVED_DEVICE_IDX])) {
            $this->assertIndexMatches($commitIndexes, self::REMOVED_DEVICE_IDX, false, self::REMOVED_DEVICE_IDX_COLUMNS);
        } else {
            $schema->table(self::COMMITS_TABLE, function (Blueprint $table): void {
                $table->index(self::REMOVED_DEVICE_IDX_COLUMNS, self::REMOVED_DEVICE_IDX);
            });
        }

        if (isset($tables[self::EVICTIONS_TABLE])) {
            $this->assertEvictionsTableMatchesSpec($connection, $activeDb);
        } else {
            $schema->create(self::EVICTIONS_TABLE, function (Blueprint $table): void {
                $table->engine = 'InnoDB';
                $table->charset = 'utf8mb4';
                $table->collation = self::EXPECTED_COLLATION;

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

                $table->enum('resolution_mode', self::EVICTION_RESOLUTION_MODES)
                    ->default('PENDING_REMOVE_COMMIT');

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

        if ($isPretending) {
            return;
        }

        // Verifikasi pasca-DDL pada eksekusi nyata
        $finalCommitCols = $this->getTableColumns($connection, $activeDb, self::COMMITS_TABLE);
        foreach (self::ADDED_COMMIT_COLUMNS as $col) {
            if (!isset($finalCommitCols[$col])) {
                throw new RuntimeException(
                    "Migration gagal memverifikasi kolom baru [bchat_commits.{$col}]."
                );
            }
        }
        $this->assertExistingAddedCommitColumnsMatch($finalCommitCols);

        $finalCommitFks = $this->getTableForeignKeys($connection, $activeDb, self::COMMITS_TABLE);
        $this->assertForeignKeyMatches($finalCommitFks, self::REMOVED_DEVICE_FK, $expectedRemovedFk);

        $finalCommitIndexes = $this->getTableIndexes($connection, 'commits_indexes');
        $this->assertIndexMatches($finalCommitIndexes, self::REMOVED_DEVICE_IDX, false, self::REMOVED_DEVICE_IDX_COLUMNS);
        $this->assertIndexMatches($finalCommitIndexes, self::SESSION_EPOCH_UNIQUE_INDEX, true, self::SESSION_EPOCH_UNIQUE_COLUMNS);

        $finalTables = $this->getExistingTables($connection, $activeDb);
        if (!isset($finalTables[self::EVICTIONS_TABLE])) {
            throw new RuntimeException(
                'Migration gagal memverifikasi keberadaan tabel [bchat_device_evictions].'
            );
        }
        $this->assertEvictionsTableMatchesSpec($connection, $activeDb);
    }

    /**
     * Reverse the migrations without modifying atau menghapus data historis yang sudah ada.
     */
    public function down(): void
    {
        $connection = DB::connection();
        $activeDb = $this->assertAllowedDatabaseAndIdentity($connection);
        $tables = $this->assertPrerequisiteSchema($connection, $activeDb);

        $isPretending = $this->isPretending($connection);
        $schema = $connection->getSchemaBuilder();

        $evictionsExists = isset($tables[self::EVICTIONS_TABLE]);
        if ($evictionsExists) {
            $evictionCount = (int) (($this->executeFixedReadOnlyInspection($connection, 'evictions_row_count')[0]->total ?? 0));
            if ($evictionCount > 0) {
                throw new RuntimeException(
                    "Rollback dibatalkan tanpa menghapus data: terdapat {$evictionCount} baris pada bchat_device_evictions."
                );
            }
        }

        $commitCols = $this->getTableColumns($connection, $activeDb, self::COMMITS_TABLE);
        $removeUsageChecks = [
            'commit_type' => 'commits_remove_type_count',
            'removed_device_id' => 'commits_removed_device_count',
            'removed_leaf_index' => 'commits_removed_leaf_count',
        ];
        foreach ($removeUsageChecks as $col => $queryKey) {
            if (!isset($commitCols[$col])) {
                continue;
            }
            $usageCount = (int) (($this->executeFixedReadOnlyInspection($connection, $queryKey)[0]->total ?? 0));
            if ($usageCount > 0) {
                throw new RuntimeException(
                    "Rollback dibatalkan tanpa menghapus data: terdapat {$usageCount} baris bchat_commits yang menggunakan kolom [{$col}]."
                );
            }
        }

        if ($evictionsExists) {
            $schema->dropIfExists(self::EVICTIONS_TABLE);
        }

        $commitFks = $this->getTableForeignKeys($connection, $activeDb, self::COMMITS_TABLE);
        if (isset($commitFks[self::REMOVED_DEVICE_FK])) {
            $schema->table(self::COMMITS_TABLE, function (Blueprint $table): void {
                $table->dropForeign(self::REMOVED_DEVICE_FK);
            });
        }

        $commitIndexes = $this->getTableIndexes($connection, 'commits_indexes');
        if (isset($commitIndexes[self::REMOVED_DEVICE_IDX])) {
            $this->assertCommitFkSupportingIndexesExcluding($commitIndexes, self::REMOVED_DEVICE_IDX);
            $schema->table(self::COMMITS_TABLE, function (Blueprint $table): void {
                $table->dropIndex(self::REMOVED_DEVICE_IDX);
            });
        }

        $columnsToDrop = array_values(array_filter(
            ['removed_leaf_index', 'removed_device_id', 'commit_type'],
            static fn (string $col): bool => isset($commitCols[$col])
        ));
        if ($columnsToDrop !== []) {
            $schema->table(self::COMMITS_TABLE, function (Blueprint $table) use ($columnsToDrop): void {
                $table->dropColumn($columnsToDrop);
            });
        }

        if ($isPretending) {
            return;
        }

        $finalTables = $this->getExistingTables($connection, $activeDb);
        if (isset($finalTables[self::EVICTIONS_TABLE])) {
            throw new RuntimeException('Rollback gagal menghapus tabel [bchat_device_evictions].');
        }

        $finalCommitCols = $this->getTableColumns($connection, $activeDb, self::COMMITS_TABLE);
        foreach (self::ADDED_COMMIT_COLUMNS as $col) {
            if (isset($finalCommitCols[$col])) {
                throw new RuntimeException("Rollback gagal menghapus kolom [bchat_commits.{$col}].");
            }
        }

        $finalCommitIndexes = $this->getTableIndexes($connection, 'commits_indexes');
        $this->assertIndexMatches($finalCommitIndexes, self::SESSION_EPOCH_UNIQUE_INDEX, true, self::SESSION_EPOCH_UNIQUE_COLUMNS);
    }
};

