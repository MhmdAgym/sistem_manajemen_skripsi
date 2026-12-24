<?php

namespace App\Providers;

use Illuminate\Auth\Notifications\ResetPassword;
use Illuminate\Auth\Notifications\VerifyEmail;
use Illuminate\Database\Connectors\ConnectorInterface;
use Illuminate\Database\Connectors\MariaDbConnector;
use Illuminate\Database\Connectors\MySqlConnector;
use Illuminate\Database\Events\ConnectionEstablished;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\ServiceProvider;
use App\Models\SkSkripsiDokumen;
use App\Models\PenugasanPembimbing;
use App\Models\PermohonanPenggantianPembimbing;
use App\Models\Sempro;
use App\Policies\SkSkripsiDokumenPolicy;
use App\Policies\PenugasanPembimbingPolicy;
use App\Policies\PermohonanPenggantianPembimbingPolicy;
use App\Policies\SemproPolicy;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        $validateClientConfig = function (string $driver, array $config): void {
            $database = (string) ($config['database'] ?? '');
            $username = (string) ($config['username'] ?? '');
            $rawHost = $config['host'] ?? '';
            $host = is_string($rawHost) ? $rawHost : '';
            $rawPort = $config['port'] ?? null;
            $port = (string) ($rawPort !== null && $rawPort !== '' ? $rawPort : '3306');

            // Evaluasi Konteks Pengujian: 5 indikator komprehensif
            $isTestingContext = (
                defined('STRICT_TEST_DATABASE_ISOLATION') ||
                app()->environment('testing') ||
                app()->runningUnitTests() ||
                $database === 'manajemen_skripsi_test' ||
                $username === 'unuha_tester'
            );

            if ($isTestingContext) {
                // ========================================================
                // JALUR 1: KONEKSI LINGKUNGAN PENGUJIAN (STRICT FAIL-CLOSED)
                // ========================================================
                if ($driver === 'sqlite') {
                    if ($database === ':memory:') {
                        return;
                    }
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: File-based SQLite database [{$database}] is prohibited in testing mode."
                    );
                }

                if ($driver !== 'mysql' && $driver !== 'mariadb') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Database driver [{$driver}] is not allowed in testing mode."
                    );
                }

                // Tier 1: Validasi Konfigurasi Klien (Sebelum Connector/PDO/Query)
                if (app()->configurationIsCached()) {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Cached configuration is prohibited in testing mode."
                    );
                }

                if (!app()->environment('testing') || (string) config('app.env') !== 'testing') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Testing database connection requires APP_ENV=testing."
                    );
                }

                if ($database !== 'manajemen_skripsi_test') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Testing attempted connection to unauthorized database [{$database}]. Only 'manajemen_skripsi_test' is permitted."
                    );
                }

                if ($username !== 'unuha_tester') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Testing attempted connection with unauthorized user [{$username}]. Only 'unuha_tester' is permitted."
                    );
                }

                if ($host !== '127.0.0.1') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Testing attempted connection to unauthorized host [{$host}]. Only '127.0.0.1' is permitted."
                    );
                }

                if (!empty($config['unix_socket'])) {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: UNIX socket database connection is prohibited in testing mode."
                    );
                }

                if ($port !== '3307') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Testing attempted connection to unauthorized port [{$port}]. Only disposable port 3307 is permitted."
                    );
                }

                $configuredMysqlPort = (string) config('database.connections.mysql.port');
                if ((string) config('database.default') === 'mysql' && $configuredMysqlPort !== '3307') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Configured MySQL port [{$configuredMysqlPort}] must match disposable port 3307."
                    );
                }

                if (\Illuminate\Support\Env::get('BCHAT_ALLOW_DISPOSABLE_TEST_DB') !== '1') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Testing MySQL on port 3307 requires BCHAT_ALLOW_DISPOSABLE_TEST_DB=1."
                    );
                }

                return;
            }

            // ========================================================
            // JALUR 3: KONEKSI LINGKUNGAN UAT (STRICT FAIL-CLOSED)
            // ========================================================
            if (app()->environment('uat')) {
                if ($driver !== 'mysql' && $driver !== 'mariadb') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Database driver [{$driver}] is not allowed in UAT mode."
                    );
                }

                if ($database !== 'manajemen_skripsi_uat') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: UAT environment attempted connection to unauthorized database [{$database}]. Only 'manajemen_skripsi_uat' is permitted."
                    );
                }

                if ($username === 'unuha_tester') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Testing user [unuha_tester] is prohibited in UAT mode."
                    );
                }

                if ($host !== '127.0.0.1' && $host !== 'localhost') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: UAT attempted connection to unauthorized host [{$host}]. Only local loopback (127.0.0.1/localhost) is permitted."
                    );
                }

                if ($port !== '3306') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: UAT attempted connection to unauthorized port [{$port}]. Only port 3306 is permitted."
                    );
                }

                return;
            }

            // ========================================================
            // JALUR 2: KONEKSI OPERASIONAL (ANTI-KONTAMINASI SILANG)
            // ========================================================
            if ($database === 'manajemen_skripsi_test') {
                throw new \RuntimeException(
                    "SECURITY VIOLATION: Operational application attempted connection to test database [manajemen_skripsi_test]."
                );
            }

            if ($username === 'unuha_tester') {
                throw new \RuntimeException(
                    "SECURITY VIOLATION: Operational application attempted connection using test user [unuha_tester]."
                );
            }

            if ($database === 'manajemen_skripsi_uat') {
                throw new \RuntimeException(
                    "SECURITY VIOLATION: Operational application attempted connection to UAT database [manajemen_skripsi_uat]."
                );
            }
        };

        $fetchServerSession = static function (\PDO $pdo, string $sessionQuery, string $failurePrefix): object {
            try {
                $statement = $pdo->prepare($sessionQuery);
                if ($statement === false) {
                    throw new \RuntimeException('PDO prepare returned false.');
                }

                $statement->setFetchMode(\PDO::FETCH_OBJ);
                if ($statement->execute() === false) {
                    throw new \RuntimeException('PDO statement execution returned false.');
                }

                $rows = $statement->fetchAll();
            } catch (\Throwable $e) {
                throw new \RuntimeException(
                    "{$failurePrefix} (code: " . (string) $e->getCode() . ").",
                    0,
                    $e
                );
            }

            $rawSession = is_array($rows) && array_key_exists(0, $rows) ? $rows[0] : null;

            return is_array($rawSession) ? (object) $rawSession : (object) ($rawSession ?? []);
        };

        $verifyServerIdentityOnPdo = function (\PDO $pdo, array $config) use ($fetchServerSession): void {
            $database = (string) ($config['database'] ?? '');
            $username = (string) ($config['username'] ?? '');
            $isTestingContext = (
                defined('STRICT_TEST_DATABASE_ISOLATION') ||
                app()->environment('testing') ||
                app()->runningUnitTests() ||
                $database === 'manajemen_skripsi_test' ||
                $username === 'unuha_tester'
            );

            // Tier 2: Validasi Sesi Server Aktif langsung pada objek PDO (Testing MySQL/MariaDB)
            if ($isTestingContext) {
                $session = $fetchServerSession(
                    $pdo,
                    'SELECT DATABASE() as active_db, CURRENT_USER() as auth_user, @@port as active_port',
                    'SECURITY VIOLATION: Failed to verify MySQL session identity'
                );

                if (empty($session->active_db) || empty($session->auth_user)) {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Server session identity returned empty or null values."
                    );
                }

                if ($session->active_db !== 'manajemen_skripsi_test') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Active server database is [{$session->active_db}]. Expected 'manajemen_skripsi_test'."
                    );
                }

                // Strictly periksa 'unuha_tester@localhost' atau 'unuha_tester@127.0.0.1'
                if ($session->auth_user !== 'unuha_tester@localhost' && $session->auth_user !== 'unuha_tester@127.0.0.1') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Authenticated MySQL user is [{$session->auth_user}]. Expected 'unuha_tester@localhost'."
                    );
                }

                $activePort = (string) ($session->active_port ?? '');
                if ($activePort !== '3307') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Active disposable MySQL server port is [{$activePort}]. Expected '3307'."
                    );
                }

                return;
            }

            // Tier 2: Validasi Sesi Server Aktif langsung pada objek PDO (UAT)
            if (app()->environment('uat')) {
                $session = $fetchServerSession(
                    $pdo,
                    'SELECT DATABASE() as active_db, CURRENT_USER() as auth_user',
                    'SECURITY VIOLATION: Failed to verify MySQL session identity in UAT'
                );

                if (empty($session->active_db) || empty($session->auth_user)) {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Server session identity returned empty or null values in UAT."
                    );
                }

                if ($session->active_db !== 'manajemen_skripsi_uat') {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Active server database is [{$session->active_db}]. Expected 'manajemen_skripsi_uat'."
                    );
                }

                if ($session->active_db === 'manajemen_skripsi' || $session->active_db === 'manajemen_skripsi_test') {
                    throw new \RuntimeException(
                        "FATAL SECURITY VIOLATION: Attempted connection to protected database [{$session->active_db}] during UAT."
                    );
                }

                if (str_starts_with((string) $session->auth_user, 'unuha_tester@')) {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Authenticated MySQL user is [{$session->auth_user}]. Testing user prohibited in UAT."
                    );
                }
            }
        };

        $validateConnection = function ($connection) use ($validateClientConfig): void {
            $driver = (string) $connection->getConfig('driver');
            $config = [
                'driver'      => $driver,
                'database'    => $connection->getConfig('database'),
                'username'    => $connection->getConfig('username'),
                'host'        => $connection->getConfig('host'),
                'port'        => $connection->getConfig('port'),
                'unix_socket' => $connection->getConfig('unix_socket'),
            ];

            // Tier 1 saja pada ConnectionEstablished (mempertahankan SQLite :memory: dan validasi driver/config;
            // Tier 2 MySQL/MariaDB dilakukan di connector wrapper pada objek PDO nyata tanpa memicu reconnect).
            $validateClientConfig($driver, $config);
        };

        // Bungkus container connector MySQL/MariaDB tanpa recursive resolution (menutup ::read, ::write, dan panggilan langsung)
        foreach ([
            'db.connector.mysql'   => ['driver' => 'mysql', 'factory' => static fn (): ConnectorInterface => new MySqlConnector()],
            'db.connector.mariadb' => ['driver' => 'mariadb', 'factory' => static fn (): ConnectorInterface => new MariaDbConnector()],
        ] as $bindingKey => $connectorMeta) {
            $expectedDriver = $connectorMeta['driver'];
            $this->app->bindIf($bindingKey, $connectorMeta['factory']);
            $this->app->extend($bindingKey, function (ConnectorInterface $innerConnector) use ($expectedDriver, $validateClientConfig, $verifyServerIdentityOnPdo): ConnectorInterface {
                if (property_exists($innerConnector, 'isBchatPreConnectionGuard') && $innerConnector->isBchatPreConnectionGuard === true) {
                    return $innerConnector;
                }

                return new class($innerConnector, $expectedDriver, $validateClientConfig, $verifyServerIdentityOnPdo) implements ConnectorInterface {
                    public bool $isBchatPreConnectionGuard = true;

                    public function __construct(
                        private readonly ConnectorInterface $delegate,
                        private readonly string $expectedDriver,
                        private readonly \Closure $preConnectValidator,
                        private readonly \Closure $postConnectValidator
                    ) {
                    }

                    public function connect(array $config)
                    {
                        $driver = (string) ($config['driver'] ?? $this->expectedDriver);
                        if ($driver !== $this->expectedDriver) {
                            throw new \RuntimeException(
                                "SECURITY VIOLATION: Connector driver mismatch [{$driver}] for [{$this->expectedDriver}]."
                            );
                        }

                        // Tier 1: Validasi konfigurasi klien sebelum membuka koneksi PDO
                        ($this->preConnectValidator)($driver, $config);

                        // Jika delegate gagal membuat PDO, biarkan exception aslinya keluar tanpa Tier 2 / reconnect
                        $pdo = $this->delegate->connect($config);

                        if (!$pdo instanceof \PDO) {
                            throw new \RuntimeException(
                                "SECURITY VIOLATION: Database connector [{$this->expectedDriver}] returned non-PDO instance."
                            );
                        }

                        // Tier 2: Verifikasi identitas server langsung pada PDO sebelum dikembalikan ke Laravel
                        ($this->postConnectValidator)($pdo, $config);

                        return $pdo;
                    }
                };
            });
        }

        // Pasang guard koneksi pada event ConnectionEstablished
        Event::listen(ConnectionEstablished::class, function (ConnectionEstablished $event) use ($validateConnection) {
            $validateConnection($event->connection);
        });

        // Periksa koneksi yang mungkin sudah aktif sebelumnya
        if (app()->bound('db')) {
            foreach (\Illuminate\Support\Facades\DB::getConnections() as $existingConnection) {
                $validateConnection($existingConnection);
            }
        }
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        ResetPassword::toMailUsing(function (object $notifiable, string $token) {
            $url = config('app.frontend_url')."/password-reset/$token?email={$notifiable->getEmailForPasswordReset()}";

            return (new MailMessage)
                ->subject('Reset Password - Sistem Manajemen Skripsi')
                ->view('emails.reset-password', [
                    'user' => $notifiable,
                    'url' => $url,
                ]);
        });

        VerifyEmail::toMailUsing(function (object $notifiable, string $url) {
            return (new MailMessage)
                ->subject('Verifikasi Alamat Email - Sistem Manajemen Skripsi')
                ->view('emails.verify-email', [
                    'user' => $notifiable,
                    'url' => $url,
                ]);
        });

        // Registrasi eksplisit Policy Modul Akademik B-CHAT
        Gate::policy(SkSkripsiDokumen::class, SkSkripsiDokumenPolicy::class);
        Gate::policy(PenugasanPembimbing::class, PenugasanPembimbingPolicy::class);
        Gate::policy(PermohonanPenggantianPembimbing::class, PermohonanPenggantianPembimbingPolicy::class);
        Gate::policy(Sempro::class, SemproPolicy::class);
        Gate::policy(\App\Models\BchatRoom::class, \App\Policies\BchatRoomPolicy::class);

        // Hardening Isolasi Storage Root pada Lingkungan Testing (Fail-Closed)
        if (defined('STRICT_TEST_DATABASE_ISOLATION') || $this->app->environment('testing') || $this->app->runningUnitTests()) {
            $this->enforceTestingStorageRoots();
        }
    }

    /**
     * Memastikan root disk 'local' dan 'public' pada mode testing selalu terisolasi
     * di bawah storage/framework/testing dan menolak traversal maupun symlink escape.
     */
    private function enforceTestingStorageRoots(): void
    {
        $storagePath = storage_path();
        if (! is_dir($storagePath)) {
            throw new \RuntimeException(
                'SECURITY VIOLATION: Application storage root [storage] must be a valid existing directory.'
            );
        }

        $storageBase = $this->resolveCanonicalTestingPath($storagePath, 'storage_base');
        if (! is_dir($storageBase)) {
            throw new \RuntimeException(
                'SECURITY VIOLATION: Canonical application storage root [storage] is not a valid directory.'
            );
        }

        $frameworkPath = storage_path('framework');
        if (is_link($frameworkPath)) {
            throw new \RuntimeException(
                'SECURITY VIOLATION: Testing framework base [storage/framework] cannot be a symlink.'
            );
        }

        if (! is_dir($frameworkPath)) {
            throw new \RuntimeException(
                'SECURITY VIOLATION: Testing framework base [storage/framework] must be a valid existing directory.'
            );
        }

        $frameworkBase = $this->resolveCanonicalTestingPath($frameworkPath, 'framework_base');
        if (! is_dir($frameworkBase)) {
            throw new \RuntimeException(
                'SECURITY VIOLATION: Canonical testing framework base [storage/framework] is not a valid directory.'
            );
        }

        $expectedFrameworkBase = $this->normalizePathForComparison(rtrim($storageBase, '/') . '/framework');
        if ($this->normalizePathForComparison($frameworkBase) !== $expectedFrameworkBase) {
            throw new \RuntimeException(
                'SECURITY VIOLATION: Testing framework base [storage/framework] resolves outside canonical storage root.'
            );
        }

        $testingPath = storage_path('framework/testing');
        if (is_link($testingPath)) {
            throw new \RuntimeException(
                'SECURITY VIOLATION: Testing storage base [storage/framework/testing] cannot be a symlink.'
            );
        }

        $testingBase = $this->resolveCanonicalTestingPath($testingPath, null);
        $expectedTestingBase = $this->normalizePathForComparison(rtrim($frameworkBase, '/') . '/testing');
        if ($this->normalizePathForComparison($testingBase) !== $expectedTestingBase) {
            throw new \RuntimeException(
                'SECURITY VIOLATION: Testing storage base [storage/framework/testing] resolves outside storage/framework.'
            );
        }

        $prohibitedRoots = array_values(array_unique([
            $this->normalizePathForComparison(storage_path('app/private')),
            $this->normalizePathForComparison(storage_path('app/public')),
            $this->resolveCanonicalTestingPathAllowOutside(storage_path('app/private')),
            $this->resolveCanonicalTestingPathAllowOutside(storage_path('app/public')),
        ]));

        foreach (['FILESYSTEM_LOCAL_ROOT', 'FILESYSTEM_PUBLIC_ROOT'] as $envKey) {
            $rawEnv = \Illuminate\Support\Env::get($envKey);
            if ($rawEnv !== null && trim((string) $rawEnv) !== '') {
                $this->assertSafeRawPathSyntax((string) $rawEnv, "env:{$envKey}");
            }
        }

        foreach (['local', 'public'] as $diskName) {
            $configuredRoot = config("filesystems.disks.{$diskName}.root");
            if (! is_string($configuredRoot) || trim($configuredRoot) === '') {
                throw new \RuntimeException(
                    "SECURITY VIOLATION: Testing storage disk [{$diskName}] root must be configured and non-empty."
                );
            }

            $canonicalRoot = $this->resolveCanonicalTestingPath($configuredRoot, $diskName);
            $normRoot = $this->normalizePathForComparison($canonicalRoot);
            $normTestingBase = $this->normalizePathForComparison($testingBase);

            $isInsideTestingRoot = (
                $normRoot === $normTestingBase ||
                str_starts_with($normRoot, $normTestingBase . '/')
            );

            if (! $isInsideTestingRoot) {
                throw new \RuntimeException(
                    "SECURITY VIOLATION: Testing storage disk [{$diskName}] root escapes approved testing directory."
                );
            }

            foreach ($prohibitedRoots as $prohibited) {
                if ($prohibited !== '' && ($normRoot === $prohibited || str_starts_with($normRoot, $prohibited . '/'))) {
                    throw new \RuntimeException(
                        "SECURITY VIOLATION: Testing storage disk [{$diskName}] targets prohibited application storage directory."
                    );
                }
            }
        }
    }

    /**
     * Memeriksa komponen berbahaya sebelum resolusi path kanonis dilakukan.
     */
    private function assertSafeRawPathSyntax(string $rawPath, string $label): void
    {
        if (trim($rawPath) === '' || str_contains($rawPath, "\0")) {
            throw new \RuntimeException("SECURITY VIOLATION: Invalid empty or null-byte storage path [{$label}].");
        }

        if (str_starts_with($rawPath, '\\\\') || str_starts_with($rawPath, '//') || str_contains($rawPath, '://')) {
            throw new \RuntimeException("SECURITY VIOLATION: UNC or stream-wrapper storage path is prohibited in testing [{$label}].");
        }

        $forward = str_replace('\\', '/', $rawPath);
        if (preg_match('/^[A-Za-z]:(?!\/)/', $forward) === 1) {
            throw new \RuntimeException("SECURITY VIOLATION: Drive-relative Windows storage path is prohibited in testing [{$label}].");
        }

        foreach (explode('/', $forward) as $segment) {
            if ($segment === '..') {
                throw new \RuntimeException("SECURITY VIOLATION: Path traversal '..' is prohibited in testing storage path [{$label}].");
            }
        }
    }

    /**
     * Melakukan kanonisasi path tanpa membuat direktori baru; memeriksa symlink
     * pada seluruh komponen existing (termasuk parent terdekat bila target belum ada).
     */
    private function resolveCanonicalTestingPath(string $path, ?string $diskLabel): string
    {
        $label = $diskLabel ?? 'testing_base';
        $this->assertSafeRawPathSyntax($path, $label);

        $forward = str_replace('\\', '/', $path);
        $isAbsolute = (
            str_starts_with($forward, '/') ||
            preg_match('/^[A-Za-z]:\//', $forward) === 1
        );

        if (! $isAbsolute) {
            $baseForward = rtrim(str_replace('\\', '/', base_path()), '/');
            $forward = $baseForward . '/' . ltrim($forward, '/');
        }

        if (preg_match('/^([A-Za-z]:\/|\/)(.*)$/', $forward, $matches) !== 1) {
            throw new \RuntimeException("SECURITY VIOLATION: Unable to parse absolute storage path [{$label}].");
        }

        $prefix = $matches[1];
        $cleanSegments = [];
        foreach (explode('/', $matches[2]) as $segment) {
            if ($segment === '' || $segment === '.') {
                continue;
            }
            if ($segment === '..') {
                throw new \RuntimeException("SECURITY VIOLATION: Traversal segment '..' rejected in [{$label}].");
            }
            $cleanSegments[] = $segment;
        }

        $probeSegments = $cleanSegments;
        $tailSegments = [];

        while (true) {
            $probe = $prefix . implode('/', $probeSegments);
            if ($probe === '') {
                $probe = $prefix;
            }

            if (is_link($probe)) {
                $resolvedLink = realpath($probe);
                if ($resolvedLink === false || ! is_dir($resolvedLink)) {
                    throw new \RuntimeException("SECURITY VIOLATION: Unresolvable, dangling, or non-directory symlink in testing storage path [{$label}].");
                }
                $canonicalBase = rtrim(str_replace('\\', '/', $resolvedLink), '/');
                return empty($tailSegments)
                    ? $canonicalBase
                    : $canonicalBase . '/' . implode('/', $tailSegments);
            }

            if (file_exists($probe)) {
                if (! is_dir($probe)) {
                    throw new \RuntimeException("SECURITY VIOLATION: Testing storage root target is not a directory [{$label}].");
                }
                $resolvedDir = realpath($probe);
                if ($resolvedDir === false) {
                    throw new \RuntimeException("SECURITY VIOLATION: Failed to canonicalize testing storage path [{$label}].");
                }
                $canonicalBase = rtrim(str_replace('\\', '/', $resolvedDir), '/');
                return empty($tailSegments)
                    ? $canonicalBase
                    : $canonicalBase . '/' . implode('/', $tailSegments);
            }

            if (empty($probeSegments)) {
                throw new \RuntimeException("SECURITY VIOLATION: No existing ancestor found for testing storage path [{$label}].");
            }

            array_unshift($tailSegments, array_pop($probeSegments));
        }
    }

    /**
     * Resolusi aman opsional untuk daftar path produksi yang dilarang saat testing.
     */
    private function resolveCanonicalTestingPathAllowOutside(string $path): string
    {
        $resolved = realpath($path);
        if ($resolved !== false) {
            return $this->normalizePathForComparison($resolved);
        }

        return $this->normalizePathForComparison($path);
    }

    /**
     * Normalisasi path untuk perbandingan containment yang aman lintas OS (case-insensitive di Windows).
     */
    private function normalizePathForComparison(string $path): string
    {
        $normalized = str_replace('\\', '/', $path);
        if (strlen($normalized) > 3 || (strlen($normalized) > 1 && ! preg_match('/^[A-Za-z]:\/$/', $normalized))) {
            $normalized = rtrim($normalized, '/');
        }

        if (PHP_OS_FAMILY === 'Windows') {
            return strtolower($normalized);
        }

        return $normalized;
    }
}
