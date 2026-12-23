<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Models\BchatUserDevice;
use App\Models\User;
use App\Services\BchatSecurityAuditService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Mockery;
use RuntimeException;
use Tests\TestCase;

class BchatSecurityAuditLogsFeatureTest extends TestCase
{
    use DatabaseTransactions;

    protected function setUp(): void
    {
        parent::setUp();

        $activeDb = DB::connection()->getDatabaseName();
        $this->assertEquals(
            'manajemen_skripsi_test',
            $activeDb,
            'CRITICAL SECURITY: Test suite B-CHAT HANYA boleh berjalan pada database manajemen_skripsi_test.'
        );
    }

    public function test_security_logs_fallback_uses_device_name_without_sql_error(): void
    {
        $user = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => (string) rand(1000000000, 9999999999),
        ]);

        $kp = sodium_crypto_sign_keypair();
        $pub = sodium_crypto_sign_publickey($kp);

        BchatUserDevice::create([
            'user_id'                => $user->id,
            'device_uuid'            => (string) Str::uuid(),
            'device_name'            => 'Chrome Device Baru',
            'public_key'             => bin2hex($pub),
            'public_key_fingerprint' => hash('sha256', $pub),
            'status'                 => 'ACTIVE',
            'is_trusted'             => true,
            'trusted_at'             => now(),
        ]);

        Sanctum::actingAs($user);
        $res = $this->getJson('/api/bchat/security-logs');

        $res->assertStatus(200)
            ->assertJson(['status' => 'success']);

        $summaries = collect($res->json('data'))->pluck('summary')->implode(' | ');
        $this->assertStringContainsString('Chrome Device Baru', $summaries);
    }

    public function test_security_logs_never_leaks_sql_or_schema_details_even_when_app_debug_true(): void
    {
        config(['app.debug' => true]);

        $user = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => (string) rand(1000000000, 9999999999),
        ]);

        $mockAudit = Mockery::mock(BchatSecurityAuditService::class);
        $mockAudit->shouldReceive('listForUser')
            ->once()
            ->andThrow(new RuntimeException(
                'SQLSTATE[42S22]: Column not found: 1054 Unknown column \'device_label\' (Connection: mysql, Host: 127.0.0.1, Port: 3306, Database: manajemen_skripsi, SQL: select * from bchat_user_devices)'
            ));
        $this->app->instance(BchatSecurityAuditService::class, $mockAudit);

        Sanctum::actingAs($user);
        $res = $this->getJson('/api/bchat/security-logs');

        $res->assertStatus(500)
            ->assertJson([
                'status'     => 'error',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ]);

        $body = $res->getContent() ?: '';
        $this->assertStringNotContainsString('SQLSTATE', $body);
        $this->assertStringNotContainsString('127.0.0.1', $body);
        $this->assertStringNotContainsString('manajemen_skripsi', $body);
        $this->assertStringNotContainsString('bchat_user_devices', $body);
        $this->assertStringNotContainsString('device_label', $body);
    }
}

