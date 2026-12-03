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

    private const TABLE_NAME = 'bchat_commits';
    private const REQUIRED_TABLES = ['bchat_commits', 'bchat_rooms', 'bchat_room_sessions'];
    private const OLD_INDEX_NAME = 'uk_room_epoch_transition';
    private const OLD_INDEX_COLUMNS = ['room_id', 'from_epoch', 'to_epoch'];
    private const NEW_INDEX_NAME = 'uk_room_session_epoch_transition';
    private const NEW_INDEX_COLUMNS = ['room_id', 'session_id', 'from_epoch', 'to_epoch'];
    private const REQUIRED_FKS = [
        'fk_commit_room' => ['column' => 'room_id', 'referenced_table' => 'bchat_rooms'],
        'fk_commit_session' => ['column' => 'session_id', 'referenced_table' => 'bchat_room_sessions'],
    ];

    /**
     * Daftar statis kueri inspeksi read-only yang diizinkan (hanya SELECT / SHOW).
     * Tidak ada helper SQL arbitrer untuk mencegah eksekusi query tak terotorisasi via PDO.
     */
    private const READ_ONLY_INSPECTION_QUERIES = [
        'session_identity' => 'SELECT DATABASE() AS active_db, CURRENT_USER() AS auth_user',
        'existing_tables' => "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (?, ?, ?) AND TABLE_TYPE IN ('BASE TABLE', 'SYSTEM VERSIONED')",
        'existing_columns' => 'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME IN (?, ?, ?, ?)',
        'foreign_keys' => 'SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL',
        'show_indexes' => 'SHOW INDEX FROM `bchat_commits`',
        'null_constraint_count' => 'SELECT COUNT(*) AS total FROM `bchat_commits` WHERE `room_id` IS NULL OR `session_id` IS NULL OR `from_epoch` IS NULL OR `to_epoch` IS NULL',
        'orphan_session_count' => 'SELECT COUNT(*) AS total FROM `bchat_commits` c LEFT JOIN `bchat_room_sessions` s ON s.id = c.session_id WHERE s.id IS NULL',
        'orphan_room_count' => 'SELECT COUNT(*) AS total FROM `bchat_commits` c LEFT JOIN `bchat_rooms` r ON r.id = c.room_id WHERE r.id IS NULL',
        'duplicate_target_tuple' => 'SELECT room_id, session_id, from_epoch, to_epoch, COUNT(*) AS total FROM `bchat_commits` GROUP BY room_id, session_id, from_epoch, to_epoch HAVING COUNT(*) > 1 LIMIT 1',
        'cross_session_conflict' => 'SELECT room_id, from_epoch, to_epoch, COUNT(*) AS total FROM `bchat_commits` GROUP BY room_id, from_epoch, to_epoch HAVING COUNT(*) > 1 LIMIT 1',
    ];

    /**
     * Memeriksa apakah koneksi Laravel sedang berjalan dalam mode --pretend.
     */
    private function isPretending(ConnectionInterface $connection): bool
    {
        return method_exists($connection, 'pretending') && (bool) $connection->pretending();
    }

    /**
     * Menjalankan hanya query inspeksi read-only terdaftar (SELECT/SHOW).
     * Saat mode --pretend aktif, pembacaan dijalankan langsung melalui PDO koneksi yang sama
     * agar pemeriksaan identitas, skema, dan integritas tetap faktual tanpa menjalankan DDL.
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
     * Memastikan migration hanya dieksekusi pada manajemen_skripsi_test atau manajemen_skripsi
     * dengan identitas sesi MySQL aktual dan user koneksi yang sesuai.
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

        if ($configDb === '' || in_array($configDb, self::BLOCKED_DATABASES, true) || !in_array($configDb, self::ALLOWED_DATABASES, true)) {
            throw new RuntimeException(
                "Migration dibatalkan (guard database): database konfigurasi [{$configDb}] ditolak. Hanya [" . implode(', ', self::ALLOWED_DATABASES) . "] yang diizinkan."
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
                    "Migration dibatalkan (guard user test): koneksi ke [" . self::TEST_DATABASE . "] wajib menggunakan user tester sah, ditemukan config=[{$configUser}], server=[{$authUser}]."
                );
            }
        }

        if ($activeDb === self::OPERATIONAL_DATABASE) {
            if ($configUser === self::TEST_USERNAME || str_starts_with($authUser, self::TEST_USERNAME . '@')) {
                throw new RuntimeException(
                    "Migration dibatalkan (guard anti-kontaminasi): user test [{$authUser}] dilarang mengakses database operasional [" . self::OPERATIONAL_DATABASE . "]."
                );
            }
        }

        return $activeDb;
    }

    /**
     * Memverifikasi keberadaan tabel target, kolom constraint, dan foreign key wajib.
     */
    private function assertTargetSchemaAndForeignKeys(ConnectionInterface $connection, string $activeDb): void
    {
        $tableRows = $this->executeFixedReadOnlyInspection(
            $connection,
            'existing_tables',
            array_merge([$activeDb], self::REQUIRED_TABLES)
        );
        $foundTables = [];
        foreach ($tableRows as $row) {
            $name = strtolower((string) ($row->TABLE_NAME ?? $row->table_name ?? ''));
            if ($name !== '') {
                $foundTables[$name] = true;
            }
        }

        foreach (self::REQUIRED_TABLES as $requiredTable) {
            if (!isset($foundTables[$requiredTable])) {
                throw new RuntimeException(
                    "Migration dibatalkan: tabel wajib [{$requiredTable}] tidak ditemukan pada database [{$activeDb}]."
                );
            }
        }

        $columnRows = $this->executeFixedReadOnlyInspection(
            $connection,
            'existing_columns',
            array_merge([$activeDb, self::TABLE_NAME], self::NEW_INDEX_COLUMNS)
        );
        $foundColumns = [];
        foreach ($columnRows as $row) {
            $col = strtolower((string) ($row->COLUMN_NAME ?? $row->column_name ?? ''));
            if ($col !== '') {
                $foundColumns[$col] = true;
            }
        }

        foreach (self::NEW_INDEX_COLUMNS as $requiredColumn) {
            if (!isset($foundColumns[$requiredColumn])) {
                throw new RuntimeException(
                    'Migration dibatalkan: satu atau lebih kolom constraint (room_id, session_id, from_epoch, to_epoch) tidak ditemukan pada tabel bchat_commits.'
                );
            }
        }

        $this->assertRequiredForeignKeysPresent($connection, $activeDb);
    }

    /**
     * Memeriksa definisi aktual foreign key fk_commit_room dan fk_commit_session di information_schema.
     */
    private function assertRequiredForeignKeysPresent(ConnectionInterface $connection, string $activeDb): void
    {
        $rows = $this->executeFixedReadOnlyInspection($connection, 'foreign_keys', [$activeDb, self::TABLE_NAME]);

        $fkMap = [];
        foreach ($rows as $row) {
            $name = (string) ($row->CONSTRAINT_NAME ?? $row->constraint_name ?? '');
            $fkMap[$name] = [
                'column' => (string) ($row->COLUMN_NAME ?? $row->column_name ?? ''),
                'referenced_table' => (string) ($row->REFERENCED_TABLE_NAME ?? $row->referenced_table_name ?? ''),
            ];
        }

        foreach (self::REQUIRED_FKS as $fkName => $expected) {
            if (!isset($fkMap[$fkName])) {
                throw new RuntimeException(
                    "Migration dibatalkan: foreign key wajib [{$fkName}] tidak ditemukan pada tabel bchat_commits."
                );
            }
            if ($fkMap[$fkName]['column'] !== $expected['column'] || $fkMap[$fkName]['referenced_table'] !== $expected['referenced_table']) {
                throw new RuntimeException(
                    "Migration dibatalkan: definisi foreign key [{$fkName}] tidak sesuai (ditemukan {$fkMap[$fkName]['column']} -> {$fkMap[$fkName]['referenced_table']})."
                );
            }
        }
    }

    /**
     * Membaca peta indeks aktual bchat_commits (unik/tidak dan urutan kolom).
     *
     * @return array<string, array{is_unique: bool, columns: list<string>}>
     */
    private function getTableIndexes(ConnectionInterface $connection): array
    {
        $rows = $this->executeFixedReadOnlyInspection($connection, 'show_indexes');
        $grouped = [];

        foreach ($rows as $row) {
            $keyName = (string) ($row->Key_name ?? $row->key_name ?? '');
            $seq = (int) ($row->Seq_in_index ?? $row->seq_in_index ?? 0);
            $colName = (string) ($row->Column_name ?? $row->column_name ?? '');
            $nonUnique = (int) ($row->Non_unique ?? $row->non_unique ?? 1);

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
     * Memastikan definisi indeks (status unik dan urutan kolom persis) sesuai spesifikasi.
     *
     * @param array{is_unique: bool, columns: list<string>} $indexMeta
     * @param list<string> $expectedColumns
     */
    private function assertIndexMatches(array $indexMeta, bool $expectedUnique, array $expectedColumns, string $indexName): void
    {
        if ($indexMeta['is_unique'] !== $expectedUnique || $indexMeta['columns'] !== $expectedColumns) {
            $actualUnique = $indexMeta['is_unique'] ? 'UNIQUE' : 'NON-UNIQUE';
            $actualCols = implode(', ', $indexMeta['columns']);
            $expectedCols = implode(', ', $expectedColumns);
            throw new RuntimeException(
                "Migration dibatalkan: definisi indeks [{$indexName}] tidak sesuai. Ditemukan {$actualUnique} ({$actualCols}), diharapkan UNIQUE ({$expectedCols})."
            );
        }
    }

    /**
     * Memastikan FK room_id dan session_id tetap memiliki indeks pendukung bila indeks target dihapus.
     *
     * @param array<string, array{is_unique: bool, columns: list<string>}> $indexes
     */
    private function assertFkSupportingIndexesExcluding(array $indexes, string $excludedIndexName): void
    {
        $hasRoomSupport = false;
        $hasSessionSupport = false;

        foreach ($indexes as $keyName => $meta) {
            if ($keyName === $excludedIndexName) {
                continue;
            }
            $firstColumn = $meta['columns'][0] ?? null;
            if ($firstColumn === 'room_id') {
                $hasRoomSupport = true;
            }
            if ($firstColumn === 'session_id') {
                $hasSessionSupport = true;
            }
        }

        if (!$hasRoomSupport) {
            throw new RuntimeException(
                "Migration dibatalkan: tidak ada indeks pendukung tersisa untuk FK room_id (fk_commit_room) jika [{$excludedIndexName}] dihapus."
            );
        }

        if (!$hasSessionSupport) {
            throw new RuntimeException(
                "Migration dibatalkan: tidak ada indeks pendukung tersisa untuk FK session_id (fk_commit_session) jika [{$excludedIndexName}] dihapus."
            );
        }
    }

    /**
     * Memeriksa nilai NULL, referensi orphan, dan duplikasi data sebelum up() menambah unique index baru.
     */
    private function assertUpDataIntegrity(ConnectionInterface $connection): void
    {
        $nullRows = (int) (($this->executeFixedReadOnlyInspection($connection, 'null_constraint_count')[0]->total ?? 0));
        if ($nullRows > 0) {
            throw new RuntimeException(
                "Migration dibatalkan tanpa mengubah data: ditemukan {$nullRows} baris bchat_commits dengan kolom constraint bernilai NULL."
            );
        }

        $orphanSessions = (int) (($this->executeFixedReadOnlyInspection($connection, 'orphan_session_count')[0]->total ?? 0));
        if ($orphanSessions > 0) {
            throw new RuntimeException(
                "Migration dibatalkan tanpa mengubah data: ditemukan {$orphanSessions} baris bchat_commits dengan session_id tanpa pasangan di bchat_room_sessions."
            );
        }

        $orphanRooms = (int) (($this->executeFixedReadOnlyInspection($connection, 'orphan_room_count')[0]->total ?? 0));
        if ($orphanRooms > 0) {
            throw new RuntimeException(
                "Migration dibatalkan tanpa mengubah data: ditemukan {$orphanRooms} baris bchat_commits dengan room_id tanpa pasangan di bchat_rooms."
            );
        }

        $dupRows = $this->executeFixedReadOnlyInspection($connection, 'duplicate_target_tuple');
        $duplicate = $dupRows[0] ?? null;
        if ($duplicate) {
            throw new RuntimeException(
                "Migration dibatalkan tanpa menghapus data: ditemukan {$duplicate->total} duplikat pada room_id={$duplicate->room_id}, session_id={$duplicate->session_id}, from_epoch={$duplicate->from_epoch}, to_epoch={$duplicate->to_epoch}."
            );
        }
    }

    /**
     * Menukar unique constraint dengan pola aman create-first, verify-definition, verify-FK, lalu drop-second.
     * Pada mode --pretend, DDL hanya direkam oleh Schema Builder koneksi Laravel tanpa mengeksekusinya.
     *
     * @param list<string> $targetColumns
     */
    private function replaceUniqueConstraint(
        ConnectionInterface $connection,
        string $activeDb,
        string $targetIndexName,
        array $targetColumns,
        string $legacyIndexName
    ): void {
        $isPretending = $this->isPretending($connection);
        $schema = $connection->getSchemaBuilder();
        $indexes = $this->getTableIndexes($connection);

        if (isset($indexes[$targetIndexName])) {
            $this->assertIndexMatches($indexes[$targetIndexName], true, $targetColumns, $targetIndexName);
        } else {
            $schema->table(self::TABLE_NAME, function (Blueprint $table) use ($targetColumns, $targetIndexName) {
                $table->unique($targetColumns, $targetIndexName);
            });
        }

        if ($isPretending) {
            $projectedIndexes = $this->getTableIndexes($connection);
            if ($projectedIndexes !== $indexes) {
                throw new RuntimeException(
                    'Migration dibatalkan (guard pretend): terdeteksi perubahan indeks aktual saat mode pretend berjalan.'
                );
            }
            $projectedIndexes[$targetIndexName] = [
                'is_unique' => true,
                'columns' => $targetColumns,
            ];

            if (isset($projectedIndexes[$legacyIndexName])) {
                $this->assertFkSupportingIndexesExcluding($projectedIndexes, $legacyIndexName);
                $this->assertRequiredForeignKeysPresent($connection, $activeDb);

                $schema->table(self::TABLE_NAME, function (Blueprint $table) use ($legacyIndexName) {
                    $table->dropUnique($legacyIndexName);
                });
            }

            if ($this->getTableIndexes($connection) !== $indexes) {
                throw new RuntimeException(
                    'Migration dibatalkan (guard pretend): indeks database berubah saat mode pretend.'
                );
            }
            $this->assertRequiredForeignKeysPresent($connection, $activeDb);

            return;
        }

        $indexesAfterCreate = $this->getTableIndexes($connection);
        if (!isset($indexesAfterCreate[$targetIndexName])) {
            throw new RuntimeException(
                "Migration dibatalkan: indeks target [{$targetIndexName}] gagal terverifikasi setelah pembuatan."
            );
        }
        $this->assertIndexMatches($indexesAfterCreate[$targetIndexName], true, $targetColumns, $targetIndexName);

        if (isset($indexesAfterCreate[$legacyIndexName])) {
            $this->assertFkSupportingIndexesExcluding($indexesAfterCreate, $legacyIndexName);
            $this->assertRequiredForeignKeysPresent($connection, $activeDb);

            $schema->table(self::TABLE_NAME, function (Blueprint $table) use ($legacyIndexName) {
                $table->dropUnique($legacyIndexName);
            });
        }

        $finalIndexes = $this->getTableIndexes($connection);
        if (!isset($finalIndexes[$targetIndexName])) {
            throw new RuntimeException(
                "Migration gagal memverifikasi keberadaan akhir indeks [{$targetIndexName}]."
            );
        }
        $this->assertIndexMatches($finalIndexes[$targetIndexName], true, $targetColumns, $targetIndexName);

        if (isset($finalIndexes[$legacyIndexName])) {
            throw new RuntimeException(
                "Migration gagal menghapus indeks lama [{$legacyIndexName}]."
            );
        }

        $this->assertRequiredForeignKeysPresent($connection, $activeDb);
    }

    /**
     * Run the migrations.
     */
    public function up(): void
    {
        $connection = DB::connection();
        $activeDb = $this->assertAllowedDatabaseAndIdentity($connection);
        $this->assertTargetSchemaAndForeignKeys($connection, $activeDb);
        $this->assertUpDataIntegrity($connection);

        $this->replaceUniqueConstraint(
            $connection,
            $activeDb,
            self::NEW_INDEX_NAME,
            self::NEW_INDEX_COLUMNS,
            self::OLD_INDEX_NAME
        );
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        $connection = DB::connection();
        $activeDb = $this->assertAllowedDatabaseAndIdentity($connection);
        $this->assertTargetSchemaAndForeignKeys($connection, $activeDb);

        $conflictRows = $this->executeFixedReadOnlyInspection($connection, 'cross_session_conflict');
        $conflict = $conflictRows[0] ?? null;

        if ($conflict) {
            throw new RuntimeException(
                "Rollback dibatalkan: terdapat {$conflict->total} data commit untuk room_id={$conflict->room_id} ({$conflict->from_epoch}->{$conflict->to_epoch}) lintas generasi sesi. Mengembalikan unique constraint lama berpotensi melanggar integritas tanpa menghapus data."
            );
        }

        $this->replaceUniqueConstraint(
            $connection,
            $activeDb,
            self::OLD_INDEX_NAME,
            self::OLD_INDEX_COLUMNS,
            self::NEW_INDEX_NAME
        );
    }
};
