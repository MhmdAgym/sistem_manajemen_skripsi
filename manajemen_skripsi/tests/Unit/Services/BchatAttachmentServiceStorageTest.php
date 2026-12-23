<?php

declare(strict_types=1);

namespace Tests\Unit\Services;

use App\Exceptions\BchatAttachmentException;
use App\Services\BchatAttachmentService;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Mockery;
use RuntimeException;
use Tests\TestCase;

class BchatAttachmentServiceStorageTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        // Isolasi penuh: paksa konfigurasi DB in-memory agar tidak pernah menyentuh MySQL :3307 / :3306
        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        Storage::fake('local');
    }

    protected function tearDown(): void
    {
        // Bukti empiris bahwa tidak ada koneksi DB (termasuk :3307 / :3306) yang dibuka
        $this->assertSame([], DB::getConnections(), 'Unit test BchatAttachmentService tidak boleh membuka koneksi DB apa pun.');
        Mockery::close();
        parent::tearDown();
    }

    public function test_normal_write_verifies_size_and_hash_and_leaves_no_temp_files(): void
    {
        $service = new BchatAttachmentService('local');
        $payload = random_bytes(4096);
        $hash = hash('sha256', $payload);
        $expectedPath = $service->generateStoragePath($hash);

        $result = $service->storeCiphertextChunk($payload, $hash);

        $this->assertSame([
            'storage_path'        => $expectedPath,
            'storage_hash_sha256' => $hash,
            'payload_length'      => strlen($payload),
        ], $result);

        $disk = Storage::disk('local');
        $disk->assertExists($expectedPath);
        $this->assertSame(strlen($payload), $disk->size($expectedPath));
        $this->assertSame($payload, $disk->get($expectedPath));
        $this->assertTrue($service->verifyChunkIntegrity($expectedPath, $hash));
        $this->assertSame([], $disk->allFiles('bchat_attachments/.tmp'));
    }

    public function test_rejects_empty_payload_and_expected_hash_mismatch(): void
    {
        $service = new BchatAttachmentService('local');

        try {
            $service->storeCiphertextChunk('');
            $this->fail('Expected EMPTY_CIPHERTEXT_PAYLOAD.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('EMPTY_CIPHERTEXT_PAYLOAD', $e->getErrorCode());
            $this->assertSame(422, $e->getHttpStatus());
        }

        try {
            $service->storeCiphertextChunk('ciphertext-data', str_repeat('a', 64));
            $this->fail('Expected STORAGE_HASH_MISMATCH.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_HASH_MISMATCH', $e->getErrorCode());
            $this->assertSame(422, $e->getHttpStatus());
        }
    }

    public function test_reuses_valid_existing_target_without_writing_or_overwriting(): void
    {
        $payload = random_bytes(2048);
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);

        $mockDisk = Mockery::mock(Filesystem::class);
        $mockDisk->shouldReceive('exists')->once()->with($canonicalPath)->andReturn(true);
        $mockDisk->shouldReceive('size')->once()->with($canonicalPath)->andReturn(strlen($payload));
        $mockDisk->shouldReceive('exists')->once()->with($canonicalPath)->andReturn(true);
        $mockDisk->shouldReceive('get')->once()->with($canonicalPath)->andReturn($payload);
        $mockDisk->shouldNotReceive('put');
        $mockDisk->shouldNotReceive('move');
        $mockDisk->shouldNotReceive('delete');

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        $result = $service->storeCiphertextChunk($payload, $hash);

        $this->assertSame($canonicalPath, $result['storage_path']);
        $this->assertSame($hash, $result['storage_hash_sha256']);
        $this->assertSame(strlen($payload), $result['payload_length']);
    }

    public function test_corrupt_existing_target_size_fails_closed_without_deleting_or_overwriting(): void
    {
        $service = new BchatAttachmentService('local');
        $payload = random_bytes(1024);
        $hash = hash('sha256', $payload);
        $canonicalPath = $service->generateStoragePath($hash);
        $disk = Storage::disk('local');

        $wrongSizeContent = substr($payload, 0, 512);
        $disk->put($canonicalPath, $wrongSizeContent);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_EXISTING_BLOB_CORRUPTED for wrong size.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_EXISTING_BLOB_CORRUPTED', $e->getErrorCode());
            $this->assertSame(500, $e->getHttpStatus());
        }

        $disk->assertExists($canonicalPath);
        $this->assertSame($wrongSizeContent, $disk->get($canonicalPath));
        $this->assertSame([], $disk->allFiles('bchat_attachments/.tmp'));
    }

    public function test_corrupt_existing_target_hash_fails_closed_without_deleting_or_overwriting(): void
    {
        $service = new BchatAttachmentService('local');
        $payload = random_bytes(1024);
        $hash = hash('sha256', $payload);
        $canonicalPath = $service->generateStoragePath($hash);
        $disk = Storage::disk('local');

        $corruptSameSize = str_repeat("\x5A", strlen($payload));
        $disk->put($canonicalPath, $corruptSameSize);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_EXISTING_BLOB_CORRUPTED for wrong hash.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_EXISTING_BLOB_CORRUPTED', $e->getErrorCode());
            $this->assertSame(500, $e->getHttpStatus());
        }

        $disk->assertExists($canonicalPath);
        $this->assertSame($corruptSameSize, $disk->get($canonicalPath));
        $this->assertSame([], $disk->allFiles('bchat_attachments/.tmp'));
    }

    public function test_put_returning_false_fails_and_cleans_up_temp_file(): void
    {
        $payload = 'ciphertext-put-false';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/[0-9a-f]{64}\.[0-9a-f-]{36}\.part$#';

        $mockDisk = Mockery::mock(Filesystem::class);
        $mockDisk->shouldReceive('exists')->once()->with($canonicalPath)->andReturn(false);
        $mockDisk->shouldReceive('put')->once()->with(Mockery::pattern($tmpPattern), $payload)->andReturn(false);
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->twice()->andReturn(true, false);
        $mockDisk->shouldReceive('delete')->once()->with(Mockery::pattern($tmpPattern))->andReturn(true);
        $mockDisk->shouldNotReceive('move');
        $mockDisk->shouldNotReceive('delete')->with($canonicalPath);

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_WRITE_FAILED.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_WRITE_FAILED', $e->getErrorCode());
            $this->assertSame(500, $e->getHttpStatus());
        }
    }

    public function test_put_throwing_exception_wraps_error_and_cleans_up_partial_temp_file(): void
    {
        $payload = 'ciphertext-put-exception';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/[0-9a-f]{64}\.[0-9a-f-]{36}\.part$#';

        $mockDisk = Mockery::mock(Filesystem::class);
        $mockDisk->shouldReceive('exists')->once()->with($canonicalPath)->andReturn(false);
        $mockDisk->shouldReceive('put')->once()->andThrow(new RuntimeException('Disk I/O exception'));
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->twice()->andReturn(true, false);
        $mockDisk->shouldReceive('delete')->once()->with(Mockery::pattern($tmpPattern))->andReturn(true);
        $mockDisk->shouldNotReceive('move');
        $mockDisk->shouldNotReceive('delete')->with($canonicalPath);

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_WRITE_EXCEPTION.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_WRITE_EXCEPTION', $e->getErrorCode());
            $this->assertSame(500, $e->getHttpStatus());
        }
    }

    public function test_temp_missing_after_put_fails_without_move(): void
    {
        $payload = 'ciphertext-temp-missing';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/.*\.part$#';

        $mockDisk = Mockery::mock(Filesystem::class);
        $mockDisk->shouldReceive('exists')->once()->with($canonicalPath)->andReturn(false);
        $mockDisk->shouldReceive('put')->once()->andReturn(true);
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->twice()->andReturn(false, false);
        $mockDisk->shouldNotReceive('move');
        $mockDisk->shouldNotReceive('delete');

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_TEMP_MISSING.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_TEMP_MISSING', $e->getErrorCode());
        }
    }

    public function test_temp_size_mismatch_prevents_move_and_cleans_up_temp_file(): void
    {
        $payload = 'ciphertext-temp-size';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/.*\.part$#';

        $mockDisk = Mockery::mock(Filesystem::class);
        $mockDisk->shouldReceive('exists')->once()->with($canonicalPath)->andReturn(false);
        $mockDisk->shouldReceive('put')->once()->andReturn(true);
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->times(3)->andReturn(true, true, false);
        $mockDisk->shouldReceive('size')->once()->with(Mockery::pattern($tmpPattern))->andReturn(1);
        $mockDisk->shouldReceive('delete')->once()->with(Mockery::pattern($tmpPattern))->andReturn(true);
        $mockDisk->shouldNotReceive('move');
        $mockDisk->shouldNotReceive('delete')->with($canonicalPath);

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_TEMP_SIZE_MISMATCH.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_TEMP_SIZE_MISMATCH', $e->getErrorCode());
        }
    }

    public function test_temp_hash_mismatch_prevents_move_and_cleans_up_temp_file(): void
    {
        $payload = 'ciphertext-temp-hash';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/.*\.part$#';

        $mockDisk = Mockery::mock(Filesystem::class);
        $mockDisk->shouldReceive('exists')->once()->with($canonicalPath)->andReturn(false);
        $mockDisk->shouldReceive('put')->once()->andReturn(true);
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->times(4)->andReturn(true, true, true, false);
        $mockDisk->shouldReceive('size')->once()->with(Mockery::pattern($tmpPattern))->andReturn(strlen($payload));
        $mockDisk->shouldReceive('get')->once()->with(Mockery::pattern($tmpPattern))->andReturn(str_repeat('X', strlen($payload)));
        $mockDisk->shouldReceive('delete')->once()->with(Mockery::pattern($tmpPattern))->andReturn(true);
        $mockDisk->shouldNotReceive('move');
        $mockDisk->shouldNotReceive('delete')->with($canonicalPath);

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_TEMP_HASH_MISMATCH.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_TEMP_HASH_MISMATCH', $e->getErrorCode());
        }
    }

    public function test_move_returning_false_fails_and_cleans_up_temp_without_deleting_target(): void
    {
        $payload = 'ciphertext-move-false';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/.*\.part$#';

        $mockDisk = Mockery::mock(Filesystem::class);
        $mockDisk->shouldReceive('exists')->with($canonicalPath)->twice()->andReturn(false, false);
        $mockDisk->shouldReceive('put')->once()->andReturn(true);
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->times(4)->andReturn(true, true, true, false);
        $mockDisk->shouldReceive('size')->once()->with(Mockery::pattern($tmpPattern))->andReturn(strlen($payload));
        $mockDisk->shouldReceive('get')->once()->with(Mockery::pattern($tmpPattern))->andReturn($payload);
        $mockDisk->shouldReceive('move')->once()->andReturn(false);
        $mockDisk->shouldReceive('delete')->once()->with(Mockery::pattern($tmpPattern))->andReturn(true);
        $mockDisk->shouldNotReceive('delete')->with($canonicalPath);

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_MOVE_FAILED.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_MOVE_FAILED', $e->getErrorCode());
        }
    }

    public function test_move_exception_and_temp_cleanup_failure_logs_warning_and_preserves_primary_exception(): void
    {
        $payload = 'ciphertext-move-throw';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/.*\.part$#';

        Log::shouldReceive('warning')
            ->once()
            ->with(
                Mockery::type('string'),
                Mockery::on(fn (array $ctx) => isset($ctx['tmp_path'], $ctx['error']))
            );

        $mockDisk = Mockery::mock(Filesystem::class);
        $mockDisk->shouldReceive('exists')->with($canonicalPath)->twice()->andReturn(false, false);
        $mockDisk->shouldReceive('put')->once()->andReturn(true);
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->times(3)->andReturn(true, true, true);
        $mockDisk->shouldReceive('size')->once()->with(Mockery::pattern($tmpPattern))->andReturn(strlen($payload));
        $mockDisk->shouldReceive('get')->once()->with(Mockery::pattern($tmpPattern))->andReturn($payload);
        $mockDisk->shouldReceive('move')->once()->andThrow(new RuntimeException('Win32 sharing violation'));
        $mockDisk->shouldReceive('delete')->once()->with(Mockery::pattern($tmpPattern))->andThrow(new RuntimeException('Temp locked'));
        $mockDisk->shouldNotReceive('delete')->with($canonicalPath);

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_WRITE_EXCEPTION.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_WRITE_EXCEPTION', $e->getErrorCode());
            $this->assertStringContainsString('Win32 sharing violation', $e->getMessage());
        }
    }

    public function test_reuses_valid_target_appearing_before_move_and_deletes_temp_file(): void
    {
        $payload = 'ciphertext-premove-race-valid';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/.*\.part$#';

        $mockDisk = Mockery::mock(Filesystem::class);
        // Cek awal target (false), cek pre-move target (true) -> cek getCiphertextChunk target (true)
        $mockDisk->shouldReceive('exists')->with($canonicalPath)->times(3)->andReturn(false, true, true);
        $mockDisk->shouldReceive('put')->once()->andReturn(true);
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->times(4)->andReturn(true, true, true, false);
        $mockDisk->shouldReceive('size')->with(Mockery::pattern($tmpPattern))->once()->andReturn(strlen($payload));
        $mockDisk->shouldReceive('get')->with(Mockery::pattern($tmpPattern))->once()->andReturn($payload);
        $mockDisk->shouldReceive('size')->with($canonicalPath)->once()->andReturn(strlen($payload));
        $mockDisk->shouldReceive('get')->with($canonicalPath)->once()->andReturn($payload);
        $mockDisk->shouldNotReceive('move');
        $mockDisk->shouldReceive('delete')->once()->with(Mockery::pattern($tmpPattern))->andReturn(true);
        $mockDisk->shouldNotReceive('delete')->with($canonicalPath);

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        $result = $service->storeCiphertextChunk($payload, $hash);
        $this->assertSame($canonicalPath, $result['storage_path']);
        $this->assertSame($hash, $result['storage_hash_sha256']);
    }

    public function test_final_verification_failure_after_move_fails_closed(): void
    {
        $payload = 'ciphertext-final-verify';
        $hash = hash('sha256', $payload);
        $service = new BchatAttachmentService('local');
        $canonicalPath = $service->generateStoragePath($hash);
        $tmpPattern = '#^bchat_attachments/\.tmp/.*\.part$#';

        $mockDisk = Mockery::mock(Filesystem::class);
        // Cek awal (false), cek pre-move (false), assertVerifiedBlob FINAL (true), getCiphertextChunk FINAL (true)
        $mockDisk->shouldReceive('exists')->with($canonicalPath)->times(4)->andReturn(false, false, true, true);
        $mockDisk->shouldReceive('put')->once()->andReturn(true);
        // assertVerifiedBlob TEMP (exists -> true, getCiphertextChunk exists -> true), finally (exists -> false)
        $mockDisk->shouldReceive('exists')->with(Mockery::pattern($tmpPattern))->times(3)->andReturn(true, true, false);
        $mockDisk->shouldReceive('size')->once()->with(Mockery::pattern($tmpPattern))->andReturn(strlen($payload));
        $mockDisk->shouldReceive('get')->once()->with(Mockery::pattern($tmpPattern))->andReturn($payload);
        $mockDisk->shouldReceive('move')->once()->andReturn(true);
        $mockDisk->shouldReceive('size')->once()->with($canonicalPath)->andReturn(strlen($payload));
        $mockDisk->shouldReceive('get')->once()->with($canonicalPath)->andReturn(str_repeat('Z', strlen($payload)));
        $mockDisk->shouldNotReceive('delete')->with($canonicalPath);

        Storage::shouldReceive('disk')->with('local')->andReturn($mockDisk);

        try {
            $service->storeCiphertextChunk($payload, $hash);
            $this->fail('Expected STORAGE_FINAL_HASH_MISMATCH.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_FINAL_HASH_MISMATCH', $e->getErrorCode());
        }
    }
}
