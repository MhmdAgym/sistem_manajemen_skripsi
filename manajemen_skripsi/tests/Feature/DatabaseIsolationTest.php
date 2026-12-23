<?php

namespace Tests\Feature;

use Illuminate\Database\Connection;
use Illuminate\Database\Connectors\ConnectorInterface;
use Illuminate\Database\Events\ConnectionEstablished;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Mockery;
use PDO;
use PDOStatement;
use Tests\TestCase;

class DatabaseIsolationTest extends TestCase
{
    private string|false $originalDisposableOptInGetenv = false;
    private mixed $originalDisposableOptInEnv = null;
    private bool $hadDisposableOptInEnv = false;
    private mixed $originalDisposableOptInServer = null;
    private bool $hadDisposableOptInServer = false;

    protected function setUp(): void
    {
        parent::setUp();

        $this->originalDisposableOptInGetenv = getenv('BCHAT_ALLOW_DISPOSABLE_TEST_DB');
        $this->hadDisposableOptInEnv = array_key_exists('BCHAT_ALLOW_DISPOSABLE_TEST_DB', $_ENV);
        $this->originalDisposableOptInEnv = $_ENV['BCHAT_ALLOW_DISPOSABLE_TEST_DB'] ?? null;
        $this->hadDisposableOptInServer = array_key_exists('BCHAT_ALLOW_DISPOSABLE_TEST_DB', $_SERVER);
        $this->originalDisposableOptInServer = $_SERVER['BCHAT_ALLOW_DISPOSABLE_TEST_DB'] ?? null;

        Config::set('app.env', 'testing');
        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        DB::purge('mysql');
        DB::setDefaultConnection('sqlite');
        $this->app->forgetInstance('config_loaded_from_cache');
    }

    protected function tearDown(): void
    {
        $this->app->detectEnvironment(fn (): string => 'testing');
        $this->app->forgetInstance('config_loaded_from_cache');
        Config::set('app.env', 'testing');
        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        Config::set('database.connections.mysql.port', '3306');

        if ($this->originalDisposableOptInGetenv === false) {
            putenv('BCHAT_ALLOW_DISPOSABLE_TEST_DB');
        } else {
            putenv('BCHAT_ALLOW_DISPOSABLE_TEST_DB=' . $this->originalDisposableOptInGetenv);
        }

        if ($this->hadDisposableOptInEnv) {
            $_ENV['BCHAT_ALLOW_DISPOSABLE_TEST_DB'] = $this->originalDisposableOptInEnv;
        } else {
            unset($_ENV['BCHAT_ALLOW_DISPOSABLE_TEST_DB']);
        }

        if ($this->hadDisposableOptInServer) {
            $_SERVER['BCHAT_ALLOW_DISPOSABLE_TEST_DB'] = $this->originalDisposableOptInServer;
        } else {
            unset($_SERVER['BCHAT_ALLOW_DISPOSABLE_TEST_DB']);
        }

        DB::purge('mysql');
        DB::purge('mariadb');
        DB::purge('mysql::read');
        DB::purge('mysql::write');
        DB::purge('mariadb::read');
        DB::purge('mariadb::write');
        DB::setDefaultConnection('sqlite');
        Mockery::close();

        parent::tearDown();
    }

    private function setDisposableOptIn(?string $value): void
    {
        if ($value === null) {
            putenv('BCHAT_ALLOW_DISPOSABLE_TEST_DB');
            unset($_ENV['BCHAT_ALLOW_DISPOSABLE_TEST_DB'], $_SERVER['BCHAT_ALLOW_DISPOSABLE_TEST_DB']);

            return;
        }

        putenv('BCHAT_ALLOW_DISPOSABLE_TEST_DB=' . $value);
        $_ENV['BCHAT_ALLOW_DISPOSABLE_TEST_DB'] = $value;
        $_SERVER['BCHAT_ALLOW_DISPOSABLE_TEST_DB'] = $value;
    }

    private function makeMockMysqlConnection(
        string $database = 'manajemen_skripsi_test',
        string $username = 'unuha_tester',
        string $host = '127.0.0.1',
        string $port = '3307'
    ): Connection {
        $mockConnection = $this->createMock(Connection::class);
        $mockConnection->method('getConfig')->willReturnMap([
            ['driver', null, 'mysql'],
            ['database', null, $database],
            ['username', null, $username],
            ['host', null, $host],
            ['port', null, $port],
        ]);

        return $mockConnection;
    }

    private function installConnectorSpy(string $driver = 'mysql'): Mockery\MockInterface
    {
        $spy = Mockery::mock(ConnectorInterface::class);
        $this->app->bind("db.connector.{$driver}", static fn (): ConnectorInterface => $spy);
        DB::purge($driver);
        DB::purge("{$driver}::read");
        DB::purge("{$driver}::write");

        return $spy;
    }

    private function makeInMemoryMockPdo(
        string $activeDb = 'manajemen_skripsi_test',
        string $authUser = 'unuha_tester@127.0.0.1',
        int|string $activePort = 3307,
        ?int $expectedIdentityCalls = null
    ): PDO {
        $stmt = Mockery::mock(PDOStatement::class);
        $stmt->shouldReceive('setFetchMode')->with(PDO::FETCH_OBJ)->andReturn(true);
        $stmt->shouldReceive('execute')->andReturn(true);
        $stmt->shouldReceive('fetchAll')->andReturn([
            (object) [
                'active_db'   => $activeDb,
                'auth_user'   => $authUser,
                'active_port' => $activePort,
            ],
        ]);

        $pdo = Mockery::mock(PDO::class);
        $expectation = $pdo->shouldReceive('prepare')
            ->with('SELECT DATABASE() as active_db, CURRENT_USER() as auth_user, @@port as active_port');
        if ($expectedIdentityCalls !== null) {
            $expectation->times($expectedIdentityCalls);
        }
        $expectation->andReturn($stmt);

        return $pdo;
    }

    private function validDisposableConfig(string $driver = 'mysql'): array
    {
        return [
            'driver'   => $driver,
            'host'     => '127.0.0.1',
            'port'     => '3307',
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ];
    }
    /**
     * 1. Konfigurasi SQLite :memory: yang sah dapat digunakan tanpa hambatan guard.
     */
    public function test_valid_sqlite_in_memory_connection_is_allowed(): void
    {
        $connection = DB::build([
            'driver'   => 'sqlite',
            'database' => ':memory:',
        ]);
        $this->assertEquals('sqlite', $connection->getDriverName());
        $this->assertEquals(':memory:', $connection->getConfig('database'));

        // Query in-memory sederhana harus berhasil
        $result = $connection->selectOne('SELECT 1 as val');
        $this->assertEquals(1, $result->val);
    }

    /**
     * 2. Konfigurasi SQLite berbasis file ditolak sebelum file dibuat atau diakses.
     */
    public function test_file_based_sqlite_connection_is_rejected(): void
    {
        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage('SECURITY VIOLATION: File-based SQLite database');

        DB::build([
            'driver'   => 'sqlite',
            'database' => database_path('unauthorized_test.sqlite'),
        ]);
    }

    /**
     * 3. Konfigurasi MySQL dengan nama database tidak sah (misal database operasional)
     * ditolak pada Tier 1 sebelum koneksi fisik/PDO dibuka.
     */
    public function test_unauthorized_mysql_database_name_is_rejected_at_tier1(): void
    {
        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage("SECURITY VIOLATION: Testing attempted connection to unauthorized database [manajemen_skripsi]");

        DB::build([
            'driver'   => 'mysql',
            'host'     => '127.0.0.1',
            'port'     => '3306',
            'database' => 'manajemen_skripsi',
            'username' => 'unuha_tester',
        ]);
    }

    /**
     * 4. Konfigurasi MySQL dengan username selain unuha_tester ditolak pada Tier 1
     * sebelum koneksi fisik dibuka.
     */
    public function test_unauthorized_mysql_username_is_rejected_at_tier1(): void
    {
        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage("SECURITY VIOLATION: Testing attempted connection with unauthorized user [root]");

        DB::build([
            'driver'   => 'mysql',
            'host'     => '127.0.0.1',
            'port'     => '3306',
            'database' => 'manajemen_skripsi_test',
            'username' => 'root',
        ]);
    }

    /**
     * 5. Konfigurasi MySQL dengan host selain 127.0.0.1 (termasuk 'localhost' & IP lain)
     * ditolak pada Tier 1 sebelum koneksi fisik dibuka.
     */
    public function test_unauthorized_mysql_host_is_rejected_at_tier1(): void
    {
        $this->setDisposableOptIn('1');

        foreach (['localhost', '192.168.1.100'] as $badHost) {
            try {
                DB::build([
                    'driver'   => 'mysql',
                    'host'     => $badHost,
                    'port'     => '3307',
                    'database' => 'manajemen_skripsi_test',
                    'username' => 'unuha_tester',
                ]);
                $this->fail("Host [{$badHost}] seharusnya ditolak.");
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString(
                    "SECURITY VIOLATION: Testing attempted connection to unauthorized host [{$badHost}]. Only '127.0.0.1' is permitted.",
                    $e->getMessage()
                );
            }
        }
    }

    /**
     * 6. Konfigurasi MySQL dengan port 3306 dan 3308 (selain 3307) ditolak mutlak
     * pada Tier 1 bahkan jika BCHAT_ALLOW_DISPOSABLE_TEST_DB=1 aktif.
     */
    public function test_unauthorized_mysql_ports_3306_and_3308_are_rejected_at_tier1(): void
    {
        $this->setDisposableOptIn('1');

        foreach (['3306', '3308'] as $badPort) {
            Config::set('database.connections.mysql.port', $badPort);

            try {
                DB::build([
                    'driver'   => 'mysql',
                    'host'     => '127.0.0.1',
                    'port'     => $badPort,
                    'database' => 'manajemen_skripsi_test',
                    'username' => 'unuha_tester',
                ]);
                $this->fail("Port [{$badPort}] seharusnya ditolak tanpa pengecualian.");
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString(
                    "SECURITY VIOLATION: Testing attempted connection to unauthorized port [{$badPort}]. Only disposable port 3307 is permitted.",
                    $e->getMessage()
                );
            }
        }
    }

    /**
     * 7. Driver yang tidak diizinkan pada lingkungan testing (misal pgsql) ditolak seketika.
     */
    public function test_unauthorized_database_driver_is_rejected(): void
    {
        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage("SECURITY VIOLATION: Database driver [pgsql] is not allowed in testing mode.");

        DB::build([
            'driver'   => 'pgsql',
            'database' => 'manajemen_skripsi_test',
        ]);
    }

    /**
     * 8. Opt-in BCHAT_ALLOW_DISPOSABLE_TEST_DB yang hilang atau tidak bernilai '1' ditolak pada port 3307.
     */
    public function test_missing_or_invalid_disposable_opt_in_is_rejected_at_tier1(): void
    {
        Config::set('database.connections.mysql.port', '3307');

        foreach ([null, '', '0', 'true', 'yes'] as $invalidOptIn) {
            $this->setDisposableOptIn($invalidOptIn);

            try {
                DB::build([
                    'driver'   => 'mysql',
                    'host'     => '127.0.0.1',
                    'port'     => '3307',
                    'database' => 'manajemen_skripsi_test',
                    'username' => 'unuha_tester',
                ]);
                $this->fail('Opt-in invalid atau hilang seharusnya ditolak.');
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString(
                    'SECURITY VIOLATION: Testing MySQL on port 3307 requires BCHAT_ALLOW_DISPOSABLE_TEST_DB=1.',
                    $e->getMessage()
                );
            }
        }
    }

    /**
     * 9. Environment selain 'testing' ditolak oleh guard pada konteks pengujian / target testing DB.
     */
    public function test_non_testing_environment_is_rejected_by_guard(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql.port', '3307');

        foreach (['local', 'production', 'uat'] as $nonTestingEnv) {
            $this->app->detectEnvironment(fn (): string => $nonTestingEnv);
            Config::set('app.env', $nonTestingEnv);

            $mockConnection = $this->makeMockMysqlConnection();

            try {
                Event::dispatch(new ConnectionEstablished($mockConnection));
                $this->fail("Environment [{$nonTestingEnv}] seharusnya ditolak.");
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString(
                    'SECURITY VIOLATION: Testing database connection requires APP_ENV=testing.',
                    $e->getMessage()
                );
            }
        }
    }

    /**
     * 10. Config cache tidak dapat melewati guard bahkan bila port 3307 dan opt-in valid diset.
     */
    public function test_cached_configuration_is_rejected_at_tier1(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql.port', '3307');
        $this->app->instance('config_loaded_from_cache', true);

        $mockConnection = $this->makeMockMysqlConnection();

        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage('SECURITY VIOLATION: Cached configuration is prohibited in testing mode.');

        Event::dispatch(new ConnectionEstablished($mockConnection));
    }

    /**
     * 11. Tier 2 (connector-level PDO): Jika query verifikasi sesi gagal di PDO,
     * guard menolak koneksi secara fail-closed dan PDO gagal tidak dikembalikan ke Laravel.
     */
    public function test_tier2_session_verification_failure_is_rejected(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));
        $spy = $this->installConnectorSpy('mysql');

        $pdo = Mockery::mock(PDO::class);
        $pdo->shouldReceive('prepare')
            ->once()
            ->with('SELECT DATABASE() as active_db, CURRENT_USER() as auth_user, @@port as active_port')
            ->andThrow(new \PDOException('Server communication lost'));
        $spy->shouldReceive('connect')->once()->andReturn($pdo);

        $connection = DB::connection('mysql');

        try {
            $connection->getPdo();
            $this->fail('Tier 2 PDO failure seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('SECURITY VIOLATION: Failed to verify MySQL session identity', $e->getMessage());
        }

        $this->assertInstanceOf(\Closure::class, $connection->getRawPdo());
    }

    /**
     * 12. Tier 2 (connector-level PDO): Jika konfigurasi lolos Tier 1 tetapi DATABASE() server tidak cocok,
     * guard menolak dan tidak mengembalikan PDO ke Laravel.
     */
    public function test_tier2_active_database_mismatch_is_rejected(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));
        $spy = $this->installConnectorSpy('mysql');

        $mockPdo = $this->makeInMemoryMockPdo('manajemen_skripsi', 'unuha_tester@localhost', 3307, 1);
        $spy->shouldReceive('connect')->once()->andReturn($mockPdo);

        $connection = DB::connection('mysql');

        try {
            $connection->getPdo();
            $this->fail('Tier 2 active_db mismatch seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString(
                "SECURITY VIOLATION: Active server database is [manajemen_skripsi]. Expected 'manajemen_skripsi_test'.",
                $e->getMessage()
            );
        }

        $this->assertInstanceOf(\Closure::class, $connection->getRawPdo());
    }

    /**
     * 13. Tier 2 (connector-level PDO): Jika CURRENT_USER() server bukan unuha_tester@localhost
     * atau unuha_tester@127.0.0.1 (misal wildcard), guard menolak koneksi.
     */
    public function test_tier2_authenticated_user_mismatch_is_rejected(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));
        $spy = $this->installConnectorSpy('mysql');

        $mockPdo = $this->makeInMemoryMockPdo('manajemen_skripsi_test', 'unuha_tester@%', 3307, 1);
        $spy->shouldReceive('connect')->once()->andReturn($mockPdo);

        $connection = DB::connection('mysql');

        try {
            $connection->getPdo();
            $this->fail('Tier 2 auth_user mismatch seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString(
                "SECURITY VIOLATION: Authenticated MySQL user is [unuha_tester@%]. Expected 'unuha_tester@localhost'.",
                $e->getMessage()
            );
        }

        $this->assertInstanceOf(\Closure::class, $connection->getRawPdo());
    }

    /**
     * 14. Tier 2 (connector-level PDO): Jika @@port server tidak bernilai 3307 (misal 3306), guard menolak koneksi.
     */
    public function test_tier2_active_port_mismatch_is_rejected(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));
        $spy = $this->installConnectorSpy('mysql');

        $mockPdo = $this->makeInMemoryMockPdo('manajemen_skripsi_test', 'unuha_tester@127.0.0.1', 3306, 1);
        $spy->shouldReceive('connect')->once()->andReturn($mockPdo);

        $connection = DB::connection('mysql');

        try {
            $connection->getPdo();
            $this->fail('Tier 2 active_port mismatch seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString(
                "SECURITY VIOLATION: Active disposable MySQL server port is [3306]. Expected '3307'.",
                $e->getMessage()
            );
        }

        $this->assertInstanceOf(\Closure::class, $connection->getRawPdo());
    }

    /**
     * 15. Kombinasi valid port 3307 + BCHAT_ALLOW_DISPOSABLE_TEST_DB=1 + identitas PDO lengkap
     * lolos validasi Tier 1 dan Tier 2 tepat satu kali dan mengembalikan PDO terverifikasi.
     */
    public function test_tier2_valid_disposable_3307_session_identity_is_accepted(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));
        $spy = $this->installConnectorSpy('mysql');

        $mockPdo = $this->makeInMemoryMockPdo('manajemen_skripsi_test', 'unuha_tester@localhost', 3307, 1);
        $spy->shouldReceive('connect')->once()->andReturn($mockPdo);

        $connection = DB::connection('mysql');
        $this->assertSame($mockPdo, $connection->getPdo());
    }

    /**
     * 16. Verifikasi runtime MySQL riil jika dijalankan melalui runner phpunit.mysql.xml.
     * Jika dijalankan dengan runner SQLite standar, pengujian ini diskip secara aman.
     */
    public function test_real_mysql_connection_when_configured(): void
    {
        if (config('database.default') !== 'mysql') {
            $this->markTestSkipped('Test ini hanya aktif saat dijalankan melalui runner phpunit.mysql.xml.');
        }

        $this->assertEquals('testing', app()->environment());
        $this->assertEquals('mysql', config('database.default'));
        $this->assertEquals('127.0.0.1', config('database.connections.mysql.host'));
        $this->assertEquals('3307', (string) config('database.connections.mysql.port'));
        $this->assertEquals('manajemen_skripsi_test', config('database.connections.mysql.database'));
        $this->assertEquals('unuha_tester', config('database.connections.mysql.username'));

        // Koneksi riil harus lolos guard dan identitas sesi harus cocok
        $session = DB::selectOne("SELECT DATABASE() as active_db, CURRENT_USER() as auth_user, @@port as active_port");
        $this->assertEquals('manajemen_skripsi_test', $session->active_db);
        $this->assertEquals('3307', (string) $session->active_port);
        $this->assertContains(
            $session->auth_user,
            ['unuha_tester@localhost', 'unuha_tester@127.0.0.1']
        );
    }

    /**
     * 17. Bagian 5.A: Connector spy membuktikan connect() TIDAK pernah dipanggil
     * untuk seluruh kombinasi konfigurasi invalid pada jalur testing.
     */
    public function test_connector_wrapper_rejects_all_invalid_configs_before_delegate_connect(): void
    {
        $spy = $this->installConnectorSpy('mysql');
        $spy->shouldNotReceive('connect');

        $connector = $this->app->make('db.connector.mysql');
        $baseValidConfig = [
            'driver'   => 'mysql',
            'host'     => '127.0.0.1',
            'port'     => '3307',
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
        ];

        $invalidScenarios = [
            'port_3306' => [
                'optIn' => '1', 'env' => 'testing', 'cached' => false,
                'cfg' => array_merge($baseValidConfig, ['port' => '3306']),
                'mysqlPort' => '3306', 'msg' => 'unauthorized port [3306]',
            ],
            'port_3308' => [
                'optIn' => '1', 'env' => 'testing', 'cached' => false,
                'cfg' => array_merge($baseValidConfig, ['port' => '3308']),
                'mysqlPort' => '3308', 'msg' => 'unauthorized port [3308]',
            ],
            'host_localhost' => [
                'optIn' => '1', 'env' => 'testing', 'cached' => false,
                'cfg' => array_merge($baseValidConfig, ['host' => 'localhost']),
                'mysqlPort' => '3307', 'msg' => 'unauthorized host [localhost]',
            ],
            'host_remote' => [
                'optIn' => '1', 'env' => 'testing', 'cached' => false,
                'cfg' => array_merge($baseValidConfig, ['host' => '10.0.0.5']),
                'mysqlPort' => '3307', 'msg' => 'unauthorized host [10.0.0.5]',
            ],
            'db_operational' => [
                'optIn' => '1', 'env' => 'testing', 'cached' => false,
                'cfg' => array_merge($baseValidConfig, ['database' => 'manajemen_skripsi']),
                'mysqlPort' => '3307', 'msg' => 'unauthorized database [manajemen_skripsi]',
            ],
            'user_root' => [
                'optIn' => '1', 'env' => 'testing', 'cached' => false,
                'cfg' => array_merge($baseValidConfig, ['username' => 'root']),
                'mysqlPort' => '3307', 'msg' => 'unauthorized user [root]',
            ],
            'opt_in_missing' => [
                'optIn' => null, 'env' => 'testing', 'cached' => false,
                'cfg' => $baseValidConfig,
                'mysqlPort' => '3307', 'msg' => 'requires BCHAT_ALLOW_DISPOSABLE_TEST_DB=1',
            ],
            'opt_in_non_one' => [
                'optIn' => 'true', 'env' => 'testing', 'cached' => false,
                'cfg' => $baseValidConfig,
                'mysqlPort' => '3307', 'msg' => 'requires BCHAT_ALLOW_DISPOSABLE_TEST_DB=1',
            ],
            'env_local' => [
                'optIn' => '1', 'env' => 'local', 'cached' => false,
                'cfg' => $baseValidConfig,
                'mysqlPort' => '3307', 'msg' => 'requires APP_ENV=testing',
            ],
            'config_cached' => [
                'optIn' => '1', 'env' => 'testing', 'cached' => true,
                'cfg' => $baseValidConfig,
                'mysqlPort' => '3307', 'msg' => 'Cached configuration is prohibited',
            ],
        ];

        foreach ($invalidScenarios as $label => $case) {
            $this->setDisposableOptIn($case['optIn']);
            $this->app->detectEnvironment(fn (): string => $case['env']);
            Config::set('app.env', $case['env']);
            Config::set('database.connections.mysql.port', $case['mysqlPort']);
            if ($case['cached']) {
                $this->app->instance('config_loaded_from_cache', true);
            } else {
                $this->app->forgetInstance('config_loaded_from_cache');
            }

            try {
                $connector->connect($case['cfg']);
                $this->fail("Scenario [{$label}] seharusnya ditolak sebelum delegate::connect().");
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString($case['msg'], $e->getMessage(), "Mismatch pada scenario [{$label}].");
            }
        }
    }

    /**
     * 18. Bagian 5.B: Jalur DB::connection('mysql'), DB::build(), DB::connection('mysql::read'),
     * dan DB::connection('mysql::write') tidak memanggil delegate::connect() untuk port invalid.
     */
    public function test_all_mysql_connection_paths_reject_invalid_ports_before_connector_connect(): void
    {
        $spy = $this->installConnectorSpy('mysql');
        $spy->shouldNotReceive('connect');

        $this->setDisposableOptIn('1');

        // 1 & 2. DB::connection('mysql') dan DB::build() dengan port 3306 / 3308
        foreach (['3306', '3308'] as $badPort) {
            Config::set('database.connections.mysql', [
                'driver'   => 'mysql',
                'host'     => '127.0.0.1',
                'port'     => $badPort,
                'database' => 'manajemen_skripsi_test',
                'username' => 'unuha_tester',
                'password' => '',
                'prefix'   => '',
            ]);
            DB::purge('mysql');

            try {
                DB::connection('mysql');
                $this->fail("DB::connection('mysql') port {$badPort} seharusnya ditolak.");
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString("unauthorized port [{$badPort}]", $e->getMessage());
            }

            try {
                DB::build([
                    'driver'   => 'mysql',
                    'host'     => '127.0.0.1',
                    'port'     => $badPort,
                    'database' => 'manajemen_skripsi_test',
                    'username' => 'unuha_tester',
                    'password' => '',
                ]);
                $this->fail("DB::build() port {$badPort} seharusnya ditolak.");
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString("unauthorized port [{$badPort}]", $e->getMessage());
            }
        }

        // 3 & 4. Jalur ::read dan ::write (baik outer port salah maupun split read/write block ber-port 3306/3308 dengan outer 3307)
        Config::set('database.connections.mysql', [
            'driver'   => 'mysql',
            'host'     => '127.0.0.1',
            'port'     => '3307',
            'read'     => ['host' => ['127.0.0.1'], 'port' => '3306'],
            'write'    => ['host' => ['127.0.0.1'], 'port' => '3308'],
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ]);
        foreach (['mysql::read' => '3306', 'mysql::write' => '3308'] as $connName => $badInnerPort) {
            DB::purge('mysql');
            DB::purge($connName);

            try {
                DB::connection($connName);
                $this->fail("Jalur [{$connName}] split read/write port {$badInnerPort} seharusnya ditolak sebelum connect().");
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString("unauthorized port [{$badInnerPort}]", $e->getMessage());
            }
        }
    }

    /**
     * 19. Bagian 5.C: Konfigurasi disposable 3307 yang valid melewati pre-guard, meneruskan
     * konfigurasi yang tepat ke connector spy pada semua jalur tanpa membuka koneksi jaringan.
     */
    public function test_valid_disposable_3307_paths_delegate_exact_config_to_connector_spy(): void
    {
        $spy = $this->installConnectorSpy('mysql');
        $mockPdo = $this->makeInMemoryMockPdo();

        $this->setDisposableOptIn('1');
        $validMysqlConfig = [
            'driver'   => 'mysql',
            'host'     => '127.0.0.1',
            'port'     => '3307',
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ];
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $validMysqlConfig);

        $spy->shouldReceive('connect')
            ->times(5)
            ->withArgs(function (array $cfg): bool {
                return ($cfg['host'] ?? null) === '127.0.0.1'
                    && (string) ($cfg['port'] ?? '') === '3307'
                    && ($cfg['database'] ?? null) === 'manajemen_skripsi_test'
                    && ($cfg['username'] ?? null) === 'unuha_tester';
            })
            ->andReturn($mockPdo);

        // 1. Direct connector call
        $directPdo = $this->app->make('db.connector.mysql')->connect($validMysqlConfig);
        $this->assertSame($mockPdo, $directPdo);

        // 2. DB::connection('mysql') -> lazy PDO dievaluasi saat Tier 2 selectOne()
        DB::purge('mysql');
        $connDefault = DB::connection('mysql');
        $this->assertSame($mockPdo, $connDefault->getPdo());

        // 3. DB::build() -> lazy PDO dievaluasi saat Tier 2 selectOne()
        $connBuilt = DB::build($validMysqlConfig);
        $this->assertSame($mockPdo, $connBuilt->getPdo());

        // 4. DB::connection('mysql::read') -> eager read PDO + Tier 2
        DB::purge('mysql');
        DB::purge('mysql::read');
        $connRead = DB::connection('mysql::read');
        $this->assertSame($mockPdo, $connRead->getPdo());

        // 5. DB::connection('mysql::write') -> eager write PDO + Tier 2
        DB::purge('mysql');
        DB::purge('mysql::write');
        $connWrite = DB::connection('mysql::write');
        $this->assertSame($mockPdo, $connWrite->getPdo());
    }

    /**
     * 20. Bagian 5.D: Connector MariaDB (db.connector.mariadb) memakai guard yang sama
     * dan tidak dapat menjadi jalur bypass.
     */
    public function test_mariadb_connector_is_wrapped_and_enforces_same_pre_connection_guard(): void
    {
        $spy = $this->installConnectorSpy('mariadb');
        $mockPdo = $this->makeInMemoryMockPdo();

        $this->setDisposableOptIn('1');

        // Invalid port 3306 via direct connector & DB::connection('mariadb::read') harus ditolak sebelum connect()
        Config::set('database.connections.mariadb', [
            'driver'   => 'mariadb',
            'host'     => '127.0.0.1',
            'port'     => '3306',
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ]);

        $spy->shouldNotReceive('connect')->withArgs(fn (array $cfg): bool => (string) ($cfg['port'] ?? '') !== '3307');

        try {
            $this->app->make('db.connector.mariadb')->connect([
                'driver'   => 'mariadb',
                'host'     => '127.0.0.1',
                'port'     => '3306',
                'database' => 'manajemen_skripsi_test',
                'username' => 'unuha_tester',
            ]);
            $this->fail('Direct mariadb connector port 3306 seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('unauthorized port [3306]', $e->getMessage());
        }

        try {
            DB::connection('mariadb::read');
            $this->fail("DB::connection('mariadb::read') port 3306 seharusnya ditolak.");
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('unauthorized port [3306]', $e->getMessage());
        }

        // Jalur valid mariadb 3307 diterima oleh wrapper dan diteruskan ke spy
        $validMariadbConfig = [
            'driver'   => 'mariadb',
            'host'     => '127.0.0.1',
            'port'     => '3307',
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ];
        $spy->shouldReceive('connect')
            ->once()
            ->withArgs(fn (array $cfg): bool => (string) ($cfg['port'] ?? '') === '3307')
            ->andReturn($mockPdo);

        $this->assertSame($mockPdo, $this->app->make('db.connector.mariadb')->connect($validMariadbConfig));
    }

    /**
     * 21. Bagian 5.E: SQLite :memory: tetap berfungsi tanpa memanggil connector MySQL/MariaDB.
     */
    public function test_sqlite_in_memory_does_not_invoke_mysql_or_mariadb_connectors(): void
    {
        $mysqlSpy = $this->installConnectorSpy('mysql');
        $mariadbSpy = $this->installConnectorSpy('mariadb');
        $mysqlSpy->shouldNotReceive('connect');
        $mariadbSpy->shouldNotReceive('connect');

        $rowDefault = DB::connection('sqlite')->selectOne('SELECT 1 as ok');
        $this->assertSame(1, (int) $rowDefault->ok);

        $rowDynamic = DB::build([
            'driver'   => 'sqlite',
            'database' => ':memory:',
        ])->selectOne('SELECT 2 as ok');
        $this->assertSame(2, (int) $rowDynamic->ok);
    }

    /**
     * 22. P0-05T-4S-T (A): Jalur valid MariaDB melalui DB::connection('mariadb')
     * meneruskan konfigurasi aktual ke connector spy dan menggunakan mock PDO tanpa koneksi jaringan.
     */
    public function test_valid_mariadb_default_connection_delegates_to_connector_spy_with_mock_pdo(): void
    {
        $spy = $this->installConnectorSpy('mariadb');
        $mockPdo = $this->makeInMemoryMockPdo();

        $this->setDisposableOptIn('1');
        $validMariadbConfig = [
            'driver'   => 'mariadb',
            'host'     => '127.0.0.1',
            'port'     => '3307',
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ];
        Config::set('app.env', 'testing');
        Config::set('database.default', 'mariadb');
        Config::set('database.connections.mariadb', $validMariadbConfig);
        DB::purge('mariadb');

        $spy->shouldReceive('connect')
            ->once()
            ->withArgs(function (array $cfg): bool {
                return ($cfg['driver'] ?? null) === 'mariadb'
                    && ($cfg['host'] ?? null) === '127.0.0.1'
                    && (string) ($cfg['port'] ?? '') === '3307'
                    && ($cfg['database'] ?? null) === 'manajemen_skripsi_test'
                    && ($cfg['username'] ?? null) === 'unuha_tester';
            })
            ->andReturn($mockPdo);

        $connection = DB::connection('mariadb');
        $this->assertSame($mockPdo, $connection->getPdo());
    }

    /**
     * 23. P0-05T-4S-T (B): Jalur valid MariaDB read melalui DB::connection('mariadb::read')
     * mem-merge blok read dan meneruskan konfigurasi valid ke connector spy dengan mock PDO.
     */
    public function test_valid_mariadb_read_connection_merges_read_config_and_uses_mock_pdo(): void
    {
        $spy = $this->installConnectorSpy('mariadb');
        $mockPdo = $this->makeInMemoryMockPdo();

        $this->setDisposableOptIn('1');
        Config::set('app.env', 'testing');
        Config::set('database.default', 'mariadb');
        Config::set('database.connections.mariadb', [
            'driver'   => 'mariadb',
            'host'     => '127.0.0.1',
            'port'     => '3307',
            'charset'  => 'utf8',
            'read'     => [
                'host'    => ['127.0.0.1'],
                'port'    => '3307',
                'charset' => 'utf8mb4',
            ],
            'write'    => [
                'host'    => '127.0.0.1',
                'port'    => '3307',
                'charset' => 'utf8',
            ],
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ]);
        DB::purge('mariadb');
        DB::purge('mariadb::read');

        $spy->shouldReceive('connect')
            ->once()
            ->withArgs(function (array $cfg): bool {
                return ($cfg['driver'] ?? null) === 'mariadb'
                    && ($cfg['host'] ?? null) === '127.0.0.1'
                    && (string) ($cfg['port'] ?? '') === '3307'
                    && ($cfg['database'] ?? null) === 'manajemen_skripsi_test'
                    && ($cfg['username'] ?? null) === 'unuha_tester'
                    && ($cfg['charset'] ?? null) === 'utf8mb4'
                    && !array_key_exists('read', $cfg)
                    && !array_key_exists('write', $cfg);
            })
            ->andReturn($mockPdo);

        $connRead = DB::connection('mariadb::read');
        $this->assertSame($mockPdo, $connRead->getReadPdo());
        $this->assertSame($mockPdo, $connRead->getPdo());
    }

    /**
     * 24. P0-05T-4S-T (C): Ketika database.default=mysql, port default invalid ditolak
     * sebelum connector::connect(), dan ketika port default 3307 valid, konfigurasi dinamis
     * invalid tetap ditolak sebelum connector::connect().
     */
    public function test_invalid_default_mysql_and_dynamic_configs_with_default_3307_reject_before_connect(): void
    {
        $spy = $this->installConnectorSpy('mysql');
        $spy->shouldNotReceive('connect');

        $this->setDisposableOptIn('1');
        Config::set('app.env', 'testing');
        Config::set('database.default', 'mysql');

        // Bagian C.1: database.default=mysql dengan port koneksi default 3306 yang tidak diizinkan
        Config::set('database.connections.mysql', [
            'driver'   => 'mysql',
            'host'     => '127.0.0.1',
            'port'     => '3306',
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ]);

        $assertRejected = function (callable $action, string $expectedMessage): void {
            $thrown = null;

            try {
                $action();
            } catch (\RuntimeException $e) {
                $thrown = $e;
            }

            $this->assertNotNull($thrown, "Expected RuntimeException containing [{$expectedMessage}], but none was thrown.");
            $this->assertStringContainsString($expectedMessage, $thrown->getMessage());
        };

        DB::purge('mysql');
        $assertRejected(static fn () => DB::connection('mysql')->getPdo(), 'unauthorized port [3306]');

        DB::purge('mysql');
        $assertRejected(static fn () => DB::connection()->getPdo(), 'unauthorized port [3306]');

        $assertRejected(
            static fn () => DB::build([
                'driver'   => 'mysql',
                'host'     => '127.0.0.1',
                'port'     => '3307',
                'database' => 'manajemen_skripsi_test',
                'username' => 'unuha_tester',
                'password' => '',
            ])->getPdo(),
            'Configured MySQL port [3306] must match disposable port 3307'
        );

        // Bagian C.2: database.default=mysql dengan port default 3307 yang sah,
        // namun konfigurasi dinamis invalid harus tetap ditolak sebelum connector::connect().
        Config::set('database.connections.mysql.port', '3307');
        DB::purge('mysql');

        $assertRejected(
            static fn () => DB::build([
                'driver'   => 'mysql',
                'host'     => '127.0.0.1',
                'port'     => '3306',
                'database' => 'manajemen_skripsi_test',
                'username' => 'unuha_tester',
                'password' => '',
            ])->getPdo(),
            'unauthorized port [3306]'
        );

        $assertRejected(
            static fn () => DB::build([
                'driver'   => 'mysql',
                'host'     => '127.0.0.1',
                'port'     => '3307',
                'database' => 'manajemen_skripsi',
                'username' => 'unuha_tester',
                'password' => '',
            ])->getPdo(),
            "Only 'manajemen_skripsi_test' is permitted"
        );

        $assertRejected(
            fn () => $this->app->make('db.connector.mysql')->connect([
                'driver'      => 'mysql',
                'host'        => '127.0.0.1',
                'port'        => '3307',
                'unix_socket' => '/tmp/mysql.sock',
                'database'    => 'manajemen_skripsi_test',
                'username'    => 'unuha_tester',
            ]),
            'UNIX socket database connection is prohibited'
        );
    }

    /**
     * 25. P0-05T-9: Jika delegate gagal membuat PDO (misal Access denied / Connection refused),
     * exception asli diteruskan keluar tanpa menjalankan Tier 2 atau rekursi.
     */
    public function test_delegate_pdo_failure_bubbles_original_exception_without_tier2_or_recursion(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));
        $spy = $this->installConnectorSpy('mysql');

        $spy->shouldReceive('connect')
            ->once()
            ->andThrow(new \PDOException('SQLSTATE[HY000] [1045] Access denied for user'));

        $connection = DB::connection('mysql');

        try {
            $connection->getPdo();
            $this->fail('Kegagalan PDO pada delegate seharusnya meneruskan PDOException.');
        } catch (\PDOException $e) {
            $this->assertStringContainsString('Access denied for user', $e->getMessage());
        }

        $this->assertInstanceOf(\Closure::class, $connection->getRawPdo());
    }

    /**
     * 26. P0-05T-9: Kegagalan query identitas Tier 2 saat menjalankan query Laravel (selectOne)
     * tidak memicu pemanggilan ulang delegate::connect() atau reconnect, serta non-PDO ditolak fail-closed.
     */
    public function test_tier2_failure_during_laravel_query_does_not_trigger_reconnect_or_delegate_recall(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));
        $spy = $this->installConnectorSpy('mysql');

        $stmt = Mockery::mock(PDOStatement::class);
        $stmt->shouldReceive('setFetchMode')->with(PDO::FETCH_OBJ)->andReturn(true);
        $stmt->shouldReceive('execute')->once()->andThrow(new \PDOException('Lost connection to MySQL server'));

        $failingPdo = Mockery::mock(PDO::class);
        $failingPdo->shouldReceive('prepare')
            ->once()
            ->with('SELECT DATABASE() as active_db, CURRENT_USER() as auth_user, @@port as active_port')
            ->andReturn($stmt);

        // Kunci: meskipun pesan PDO mengandung 'Lost connection', delegate::connect hanya boleh terpanggil tepat 1 kali!
        $spy->shouldReceive('connect')->once()->andReturn($failingPdo);

        $connection = DB::connection('mysql');

        try {
            $connection->selectOne('SELECT 1 as ok');
            $this->fail('Kegagalan Tier 2 saat query Laravel seharusnya ditolak fail-closed.');
        } catch (\Throwable $e) {
            $this->assertStringContainsString('SECURITY VIOLATION: Failed to verify MySQL session identity', $e->getMessage());
        }

        $this->assertInstanceOf(\Closure::class, $connection->getRawPdo());

        // Uji non-PDO return dari delegate ditolak fail-closed
        $badDelegate = Mockery::mock(ConnectorInterface::class);
        $this->app->bind('db.connector.mysql', static fn (): ConnectorInterface => $badDelegate);
        $badDelegate->shouldReceive('connect')->once()->andReturn(new \stdClass());

        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage('SECURITY VIOLATION: Database connector [mysql] returned non-PDO instance.');
        $this->app->make('db.connector.mysql')->connect($this->validDisposableConfig('mysql'));
    }

    /**
     * 27. P0-05T-9: Connector MariaDB memakai mekanisme verifikasi Tier 2 PDO yang identik dengan MySQL.
     */
    public function test_mariadb_enforces_tier2_server_identity_verification_on_pdo(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mariadb');
        Config::set('database.connections.mariadb', $this->validDisposableConfig('mariadb'));
        $spy = $this->installConnectorSpy('mariadb');

        $badDbPdo = $this->makeInMemoryMockPdo('manajemen_skripsi', 'unuha_tester@127.0.0.1', 3307, 1);
        $badPortPdo = $this->makeInMemoryMockPdo('manajemen_skripsi_test', 'unuha_tester@127.0.0.1', 3306, 1);
        $goodPdo = $this->makeInMemoryMockPdo('manajemen_skripsi_test', 'unuha_tester@127.0.0.1', 3307, 1);

        $spy->shouldReceive('connect')
            ->times(3)
            ->andReturn($badDbPdo, $badPortPdo, $goodPdo);

        DB::purge('mariadb');
        $connBadDb = DB::connection('mariadb');
        try {
            $connBadDb->getPdo();
            $this->fail('MariaDB Tier 2 active_db mismatch seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString("Active server database is [manajemen_skripsi]", $e->getMessage());
        }
        $this->assertInstanceOf(\Closure::class, $connBadDb->getRawPdo());

        DB::purge('mariadb');
        $connBadPort = DB::connection('mariadb');
        try {
            $connBadPort->getPdo();
            $this->fail('MariaDB Tier 2 active_port mismatch seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString("Active disposable MySQL server port is [3306]", $e->getMessage());
        }
        $this->assertInstanceOf(\Closure::class, $connBadPort->getRawPdo());

        DB::purge('mariadb');
        $this->assertSame($goodPdo, DB::connection('mariadb')->getPdo());
    }

    /**
     * 28. P0-05T-9: Listener ConnectionEstablished tidak menjalankan Tier 2 MySQL/MariaDB maupun selectOne(),
     * dan satu koneksi Laravel hanya menjalankan query identitas tepat 1 kali melalui connector wrapper.
     */
    public function test_connection_established_does_not_repeat_tier2_mysql_verification(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));

        // 1. Dispatch langsung ConnectionEstablished pada mock Connection: selectOne() tidak boleh pernah dipanggil
        $mockConnection = $this->makeMockMysqlConnection();
        $mockConnection->expects($this->never())->method('selectOne');
        Event::dispatch(new ConnectionEstablished($mockConnection));

        // 2. End-to-end query via DB::connection('mysql')->selectOne():
        //    Tier 2 identitas pada PDO hanya berjalan 1x (di wrapper), tidak 2x bersama ConnectionEstablished.
        $spy = $this->installConnectorSpy('mysql');

        $identityStmt = Mockery::mock(PDOStatement::class);
        $identityStmt->shouldReceive('setFetchMode')->with(PDO::FETCH_OBJ)->andReturn(true);
        $identityStmt->shouldReceive('execute')->once()->andReturn(true);
        $identityStmt->shouldReceive('fetchAll')->once()->andReturn([
            (object) [
                'active_db'   => 'manajemen_skripsi_test',
                'auth_user'   => 'unuha_tester@127.0.0.1',
                'active_port' => 3307,
            ],
        ]);

        $appStmt = Mockery::mock(PDOStatement::class);
        $appStmt->shouldReceive('setFetchMode')->andReturn(true);
        $appStmt->shouldReceive('execute')->once()->andReturn(true);
        $appStmt->shouldReceive('fetchAll')->once()->andReturn([
            (object) ['ok' => 1],
        ]);

        $pdo = Mockery::mock(PDO::class);
        $pdo->shouldReceive('prepare')
            ->once()
            ->with('SELECT DATABASE() as active_db, CURRENT_USER() as auth_user, @@port as active_port')
            ->andReturn($identityStmt);
        $pdo->shouldReceive('prepare')
            ->once()
            ->with('SELECT 1 as ok')
            ->andReturn($appStmt);

        $spy->shouldReceive('connect')->once()->andReturn($pdo);

        DB::purge('mysql');
        $row = DB::connection('mysql')->selectOne('SELECT 1 as ok');
        $this->assertSame(1, (int) $row->ok);
    }

    /**
     * 29. P0-05T-9S (Test A): Jalur MariaDB write melalui DB::connection('mariadb::write')
     * memeriksa blok write pada Tier 1 sebelum delegate dan memverifikasi Tier 2 tepat satu kali pada PDO.
     */
    public function test_valid_mariadb_write_connection_merges_write_config_and_verifies_tier2_once(): void
    {
        $spy = $this->installConnectorSpy('mariadb');
        $this->setDisposableOptIn('1');
        Config::set('app.env', 'testing');
        Config::set('database.default', 'mariadb');

        // Pastikan Tier 1 menolak port 3306 pada blok write sebelum delegate::connect() dipanggil
        Config::set('database.connections.mariadb', [
            'driver'   => 'mariadb',
            'host'     => '127.0.0.1',
            'port'     => '3307',
            'charset'  => 'utf8',
            'read'     => [
                'host'    => ['127.0.0.1'],
                'port'    => '3307',
                'charset' => 'latin1',
            ],
            'write'    => [
                'host'    => '127.0.0.1',
                'port'    => '3306',
                'charset' => 'utf8mb4',
            ],
            'database' => 'manajemen_skripsi_test',
            'username' => 'unuha_tester',
            'password' => '',
            'prefix'   => '',
        ]);
        DB::purge('mariadb');
        DB::purge('mariadb::write');

        $spy->shouldNotReceive('connect')->withArgs(fn (array $cfg): bool => (string) ($cfg['port'] ?? '') !== '3307');

        try {
            DB::connection('mariadb::write');
            $this->fail("DB::connection('mariadb::write') port 3306 seharusnya ditolak pada Tier 1.");
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('unauthorized port [3306]', $e->getMessage());
        }

        // Konfigurasi valid write: root + blok write (charset utf8mb4 membedakan dari root utf8 dan read latin1)
        $mockPdo = $this->makeInMemoryMockPdo('manajemen_skripsi_test', 'unuha_tester@127.0.0.1', 3307, 1);

        Config::set('database.connections.mariadb.write', [
            'host'    => '127.0.0.1',
            'port'    => '3307',
            'charset' => 'utf8mb4',
        ]);
        DB::purge('mariadb');
        DB::purge('mariadb::write');

        $spy->shouldReceive('connect')
            ->once()
            ->withArgs(function (array $cfg): bool {
                return ($cfg['driver'] ?? null) === 'mariadb'
                    && ($cfg['host'] ?? null) === '127.0.0.1'
                    && (string) ($cfg['port'] ?? '') === '3307'
                    && ($cfg['database'] ?? null) === 'manajemen_skripsi_test'
                    && ($cfg['username'] ?? null) === 'unuha_tester'
                    && ($cfg['charset'] ?? null) === 'utf8mb4'
                    && !array_key_exists('read', $cfg)
                    && !array_key_exists('write', $cfg);
            })
            ->andReturn($mockPdo);

        $connWrite = DB::connection('mariadb::write');
        $this->assertSame($mockPdo, $connWrite->getPdo());
        $this->assertSame($mockPdo, $connWrite->getReadPdo());
    }

    /**
     * 30. P0-05T-9S (Test B): Siklus DB::connection('mysql') -> PDO 1 -> DB::reconnect('mysql') -> PDO 2
     * menghasilkan PDO baru yang berbeda, menjalankan Tier 1 sebelum setiap delegate, dan Tier 2 tepat 1x per PDO.
     */
    public function test_successful_db_reconnect_resolves_distinct_pdo_and_revalidates_tier2_once_per_pdo(): void
    {
        $this->setDisposableOptIn('1');
        Config::set('app.env', 'testing');
        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $this->validDisposableConfig('mysql'));
        $spy = $this->installConnectorSpy('mysql');

        $buildPdoWithAppQuery = function (string $querySql, int $seqValue): PDO {
            $identityStmt = Mockery::mock(PDOStatement::class);
            $identityStmt->shouldReceive('setFetchMode')->with(PDO::FETCH_OBJ)->andReturn(true);
            $identityStmt->shouldReceive('execute')->once()->andReturn(true);
            $identityStmt->shouldReceive('fetchAll')->once()->andReturn([
                (object) [
                    'active_db'   => 'manajemen_skripsi_test',
                    'auth_user'   => 'unuha_tester@127.0.0.1',
                    'active_port' => 3307,
                ],
            ]);

            $appStmt = Mockery::mock(PDOStatement::class);
            $appStmt->shouldReceive('setFetchMode')->andReturn(true);
            $appStmt->shouldReceive('execute')->once()->andReturn(true);
            $appStmt->shouldReceive('fetchAll')->once()->andReturn([
                (object) ['seq' => $seqValue],
            ]);

            $pdo = Mockery::mock(PDO::class);
            $pdo->shouldReceive('prepare')
                ->once()
                ->with('SELECT DATABASE() as active_db, CURRENT_USER() as auth_user, @@port as active_port')
                ->andReturn($identityStmt);
            $pdo->shouldReceive('prepare')
                ->once()
                ->with($querySql)
                ->andReturn($appStmt);

            return $pdo;
        };

        $firstPdo = $buildPdoWithAppQuery('SELECT 1 as seq', 1);
        $secondPdo = $buildPdoWithAppQuery('SELECT 2 as seq', 2);

        $spy->shouldReceive('connect')->twice()->andReturn($firstPdo, $secondPdo);

        // Koneksi pertama
        DB::purge('mysql');
        $conn1 = DB::connection('mysql');
        $this->assertInstanceOf(\Closure::class, $conn1->getRawPdo());
        $this->assertSame($firstPdo, $conn1->getPdo());
        $this->assertSame(1, (int) $conn1->selectOne('SELECT 1 as seq')->seq);

        // Reconnect normal: ConnectionEstablished berjalan tanpa Tier 2 (PDO masih Closure sebelum getPdo/query)
        $conn2 = DB::reconnect('mysql');
        $this->assertInstanceOf(\Closure::class, $conn2->getRawPdo());

        $resolvedSecondPdo = $conn2->getPdo();
        $this->assertSame($secondPdo, $resolvedSecondPdo);
        $this->assertNotSame($firstPdo, $resolvedSecondPdo);
        $this->assertSame(2, (int) $conn2->selectOne('SELECT 2 as seq')->seq);

        // Pastikan Tier 1 tetap berjalan sebelum delegate pada reconnect jika config diubah menjadi invalid
        Config::set('database.connections.mysql.port', '3306');
        $thrownPort = null;
        try {
            DB::reconnect('mysql');
        } catch (\RuntimeException $e) {
            $thrownPort = $e;
        }
        $this->assertNotNull($thrownPort, 'DB::reconnect() dengan konfigurasi port 3306 seharusnya ditolak Tier 1.');
        $this->assertStringContainsString('Configured MySQL port [3306] must match disposable port 3307', $thrownPort->getMessage());

        // Pastikan wrapper Tier 1 menolak sebelum delegate::connect() jika opt-in dicabut sebelum resolve PDO reconnect
        Config::set('database.connections.mysql.port', '3307');
        $connPendingResolve = DB::reconnect('mysql');
        $this->setDisposableOptIn('0');
        $thrownOptIn = null;
        try {
            $connPendingResolve->getPdo();
        } catch (\RuntimeException $e) {
            $thrownOptIn = $e;
        }
        $this->assertNotNull($thrownOptIn, 'Resolve PDO hasil reconnect tanpa opt-in valid seharusnya ditolak Tier 1 wrapper.');
        $this->assertStringContainsString('requires BCHAT_ALLOW_DISPOSABLE_TEST_DB=1', $thrownOptIn->getMessage());
    }

    /**
     * 31. P0-05T-9S (Test C): Environment UAT menjalankan verifikasi identitas PDO sesuai aturan UAT
     * (tanpa @@port testing 3307) dan menolak database/user salah atau kegagalan query tanpa membocorkan secret.
     */
    public function test_uat_environment_verifies_server_identity_on_pdo_without_testing_port_3307(): void
    {
        $this->app->detectEnvironment(fn (): string => 'uat');
        Config::set('app.env', 'uat');
        $this->setDisposableOptIn(null);

        $uatQuery = 'SELECT DATABASE() as active_db, CURRENT_USER() as auth_user';
        $validUatConfig = [
            'driver'   => 'mysql',
            'host'     => '127.0.0.1',
            'port'     => '3306',
            'database' => 'manajemen_skripsi_uat',
            'username' => 'unuha_uat_user',
            'password' => '',
            'prefix'   => '',
        ];

        Config::set('database.default', 'mysql');
        Config::set('database.connections.mysql', $validUatConfig);
        $spy = $this->installConnectorSpy('mysql');

        $makeUatMockPdo = static function (string $activeDb, string $authUser) use ($uatQuery): PDO {
            $stmt = Mockery::mock(PDOStatement::class);
            $stmt->shouldReceive('setFetchMode')->with(PDO::FETCH_OBJ)->andReturn(true);
            $stmt->shouldReceive('execute')->once()->andReturn(true);
            $stmt->shouldReceive('fetchAll')->once()->andReturn([
                (object) [
                    'active_db' => $activeDb,
                    'auth_user' => $authUser,
                ],
            ]);

            $pdo = Mockery::mock(PDO::class);
            $pdo->shouldReceive('prepare')->once()->with($uatQuery)->andReturn($stmt);

            return $pdo;
        };

        $goodUatPdo = $makeUatMockPdo('manajemen_skripsi_uat', 'unuha_uat_user@127.0.0.1');
        $badDbUatPdo = $makeUatMockPdo('manajemen_skripsi', 'unuha_uat_user@127.0.0.1');
        $badUserUatPdo = $makeUatMockPdo('manajemen_skripsi_uat', 'unuha_tester@localhost');

        $failingStmt = Mockery::mock(PDOStatement::class);
        $failingStmt->shouldReceive('setFetchMode')->with(PDO::FETCH_OBJ)->andReturn(true);
        $failingStmt->shouldReceive('execute')->once()->andThrow(
            new \PDOException('SQLSTATE[HY000] [1045] Access denied secret_uat_password_token_xyz', 1045)
        );
        $failingQueryPdo = Mockery::mock(PDO::class);
        $failingQueryPdo->shouldReceive('prepare')->once()->with($uatQuery)->andReturn($failingStmt);

        $spy->shouldReceive('connect')
            ->times(4)
            ->andReturn($goodUatPdo, $badDbUatPdo, $badUserUatPdo, $failingQueryPdo);

        // 1. Valid UAT identity pada port 3306 tanpa @@port testing 3307 diterima
        DB::purge('mysql');
        $connValid = DB::connection('mysql');
        $this->assertSame($goodUatPdo, $connValid->getPdo());

        // 2. Database salah pada UAT ditolak & PDO tidak dikembalikan
        DB::purge('mysql');
        $connBadDb = DB::connection('mysql');
        try {
            $connBadDb->getPdo();
            $this->fail('UAT active_db manajemen_skripsi seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString("Active server database is [manajemen_skripsi]. Expected 'manajemen_skripsi_uat'.", $e->getMessage());
        }
        $this->assertInstanceOf(\Closure::class, $connBadDb->getRawPdo());

        // 3. Testing user pada UAT ditolak & PDO tidak dikembalikan
        DB::purge('mysql');
        $connBadUser = DB::connection('mysql');
        try {
            $connBadUser->getPdo();
            $this->fail('UAT auth_user unuha_tester@localhost seharusnya ditolak.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('Testing user prohibited in UAT.', $e->getMessage());
        }
        $this->assertInstanceOf(\Closure::class, $connBadUser->getRawPdo());

        // 4. Kegagalan query identitas UAT ditolak fail-closed tanpa membocorkan pesan/secret PDO
        DB::purge('mysql');
        $connFailQuery = DB::connection('mysql');
        try {
            $connFailQuery->getPdo();
            $this->fail('UAT identity query failure seharusnya ditolak fail-closed.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('SECURITY VIOLATION: Failed to verify MySQL session identity in UAT', $e->getMessage());
            $this->assertStringNotContainsString('secret_uat_password_token_xyz', $e->getMessage());
        }
        $this->assertInstanceOf(\Closure::class, $connFailQuery->getRawPdo());
    }
}
