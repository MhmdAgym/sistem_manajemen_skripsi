<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Console\Commands\CleanupBchatExpiredAttachmentsCommand;
use App\Exceptions\BchatAttachmentException;
use App\Models\BchatAttachment;
use App\Models\BchatAttachmentChunk;
use App\Models\BchatMessage;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatStorageBlob;
use App\Models\BchatUploadSession;
use App\Models\BchatUserDevice;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\User;
use App\Services\BchatAttachmentService;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use RuntimeException;
use Tests\TestCase;

/**
 * Pengujian Terisolasi R2-B2B (SQLite :memory: + Storage::fake('local') + CACHE_STORE=array).
 *
 * CATATAN PENTING:
 * - Tidak mengakses MySQL (:3306 / :3307 / :3308).
 * - SQLite tidak membuktikan semantik X-lock multi-koneksi MySQL InnoDB; uji konkurensi
 *   multi-koneksi MySQL ditunda sampai persetujuan gate terpisah.
 */
class BchatStorageBlobAndCleanupIsolationTest extends TestCase
{
    private const MIGRATION_PATH = 'database/migrations/2026_12_14_000034_create_bchat_storage_blobs_and_cleanup_retry.php';

    protected function setUp(): void
    {
        parent::setUp();

        // Isolasi total: wajib SQLite in-memory, array cache, dan fake local storage
        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        Config::set('database.connections.sqlite.foreign_key_constraints', true);
        Config::set('cache.default', 'array');
        DB::purge('sqlite');
        DB::setDefaultConnection('sqlite');

        $conn = DB::connection();
        $this->assertSame('sqlite', $conn->getDriverName());
        $this->assertSame(':memory:', $conn->getConfig('database'));

        Storage::fake('local');
        Carbon::setTestNow();

        $this->createBaseSqliteSchema();
        (require base_path(self::MIGRATION_PATH))->up();
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        $this->assertSame('sqlite', DB::connection()->getDriverName());
        $this->assertSame(':memory:', DB::connection()->getConfig('database'));
        parent::tearDown();
    }

    private function createBaseSqliteSchema(): void
    {
        Schema::create('users', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('email')->unique();
            $table->timestamp('email_verified_at')->nullable();
            $table->string('password');
            $table->string('role')->default('mahasiswa');
            $table->string('nomor_induk')->nullable();
            $table->rememberToken();
            $table->timestamps();
        });

        Schema::create('mahasiswa', function (Blueprint $table) {
            $table->id('id_mahasiswa');
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('NIM')->nullable();
            $table->string('nama_mahasiswa')->nullable();
            $table->string('prodi')->nullable();
            $table->timestamps();
        });

        Schema::create('dosen', function (Blueprint $table) {
            $table->id('id_dosen');
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('NIDN')->nullable();
            $table->string('nama_dosen')->nullable();
            $table->string('prodi')->nullable();
            $table->timestamps();
        });

        Schema::create('skripsi', function (Blueprint $table) {
            $table->id('id_skripsi');
            $table->unsignedBigInteger('id_mahasiswa');
            $table->string('judul')->nullable();
            $table->string('status_judul')->default('diajukan');
            $table->timestamps();
        });

        Schema::create('penugasan_pembimbing', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('skripsi_id');
            $table->string('tahap')->default('proposal');
            $table->unsignedTinyInteger('pembimbing_ke')->default(1);
            $table->unsignedBigInteger('dosen_id');
            $table->string('status_penugasan')->default('AKTIF');
            $table->date('tanggal_mulai');
            $table->timestamps();
        });

        Schema::create('bchat_user_devices', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('user_id');
            $table->string('device_uuid', 36)->unique();
            $table->string('device_name');
            $table->unsignedInteger('key_version')->default(1);
            $table->text('public_key');
            $table->string('public_key_fingerprint', 64);
            $table->string('status')->default('ACTIVE');
            $table->boolean('is_trusted')->default(true);
            $table->timestamp('trusted_at')->nullable();
            $table->timestamp('revoked_at')->nullable();
            $table->timestamp('last_active_at')->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_rooms', function (Blueprint $table) {
            $table->id();
            $table->string('room_uuid', 36)->unique();
            $table->unsignedBigInteger('penugasan_pembimbing_id')->unique();
            $table->string('tahap')->default('proposal');
            $table->unsignedTinyInteger('pembimbing_ke')->default(1);
            $table->unsignedBigInteger('current_sequence')->default(0);
            $table->string('status')->default('ACTIVE');
            $table->unsignedBigInteger('current_epoch')->default(1);
            $table->string('group_id_hash', 64)->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_room_members', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->unsignedBigInteger('user_id');
            $table->string('role');
            $table->boolean('is_initiator')->default(false);
            $table->boolean('is_active')->default(true);
            $table->unsignedBigInteger('joined_at_epoch')->default(1);
            $table->timestamp('welcome_ack_at')->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_room_sessions', function (Blueprint $table) {
            $table->id();
            $table->string('session_uuid', 36)->unique();
            $table->unsignedBigInteger('room_id');
            $table->unsignedInteger('generation_number')->default(1);
            $table->string('status')->default('ACTIVE');
            $table->string('group_id_hash', 64)->nullable();
            $table->unsignedBigInteger('start_epoch')->default(1);
            $table->unsignedBigInteger('start_sequence')->default(1);
            $table->unsignedBigInteger('current_sequence')->default(0);
            $table->timestamp('activated_at')->nullable();
            $table->timestamp('archived_at')->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_messages', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->unsignedBigInteger('session_id')->nullable();
            $table->unsignedBigInteger('server_sequence');
            $table->string('message_uuid', 36);
            $table->unsignedBigInteger('sender_id');
            $table->unsignedBigInteger('epoch');
            $table->unsignedInteger('generation');
            $table->unsignedTinyInteger('content_type')->default(1);
            $table->binary('ciphertext_payload');
            $table->string('payload_hash_sha256', 64);
            $table->string('reply_to_message_uuid', 36)->nullable();
            $table->timestamp('edited_at')->nullable();
            $table->timestamp('deleted_at')->nullable();
            $table->timestamp('client_sent_at');
            $table->timestamps();
            $table->unique(['room_id', 'server_sequence']);
            $table->unique(['room_id', 'sender_id', 'message_uuid']);
        });

        Schema::create('bchat_upload_sessions', function (Blueprint $table) {
            $table->id();
            $table->string('session_uuid', 36)->unique();
            $table->unsignedBigInteger('room_id');
            $table->unsignedBigInteger('user_id');
            $table->unsignedBigInteger('total_bytes');
            $table->unsignedInteger('total_chunks');
            $table->string('status')->default('UPLOADING');
            $table->timestamp('expires_at');
            $table->timestamps();
        });

        Schema::create('bchat_attachments', function (Blueprint $table) {
            $table->id();
            $table->string('attachment_uuid', 36)->unique();
            $table->unsignedBigInteger('upload_session_id');
            $table->unsignedBigInteger('room_id');
            $table->unsignedBigInteger('session_id')->nullable();
            $table->unsignedBigInteger('message_id')->nullable();
            $table->unsignedBigInteger('plaintext_bytes');
            $table->unsignedBigInteger('ciphertext_bytes');
            $table->unsignedInteger('total_chunks');
            $table->string('file_hash_sha256', 64);
            $table->string('status')->default('PENDING_MESSAGE');
            $table->timestamps();
        });

        Schema::create('bchat_attachment_chunks', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('attachment_id');
            $table->unsignedInteger('chunk_index');
            $table->unsignedInteger('payload_length');
            $table->string('storage_path', 255);
            $table->string('storage_hash_sha256', 64);
            $table->timestamps();
            $table->unique(['attachment_id', 'chunk_index']);
        });
    }

    /**
     * @return array{room: BchatRoom, session: BchatRoomSession, mhs: User, dos: User, mhsDev: BchatUserDevice}
     */
    private function createRoomFixture(): array
    {
        $suffix = substr((string) Str::uuid(), 0, 8);
        $mhs = User::factory()->create(['role' => 'mahasiswa', 'nomor_induk' => '21' . $suffix]);
        $dos = User::factory()->create(['role' => 'dosen', 'nomor_induk' => '01' . $suffix]);

        $mhsProfile = Mahasiswa::create([
            'user_id'        => $mhs->id,
            'NIM'            => 'NIM-' . $suffix,
            'nama_mahasiswa' => 'Mhs Test ' . $suffix,
            'prodi'          => 'Informatika',
        ]);
        $dosProfile = Dosen::create([
            'user_id'    => $dos->id,
            'NIDN'       => 'NIDN-' . $suffix,
            'nama_dosen' => 'Dosen Test ' . $suffix,
            'prodi'      => 'Informatika',
        ]);
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhsProfile->id_mahasiswa,
            'judul'        => 'Skripsi Test',
            'status_judul' => 'diajukan',
        ]);
        $penugasan = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsi->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $dosProfile->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);

        $room = BchatRoom::create([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $penugasan->id,
            'tahap'                   => 'proposal',
            'pembimbing_ke'           => 1,
            'current_sequence'        => 0,
            'status'                  => 'ACTIVE',
            'current_epoch'           => 1,
            'group_id_hash'           => hash('sha256', 'group-' . $suffix),
        ]);

        BchatRoomMember::create([
            'room_id'         => $room->id,
            'user_id'         => $mhs->id,
            'role'            => 'mahasiswa',
            'is_initiator'    => true,
            'is_active'       => true,
            'joined_at_epoch' => 1,
        ]);
        BchatRoomMember::create([
            'room_id'         => $room->id,
            'user_id'         => $dos->id,
            'role'            => 'dosen_pembimbing',
            'is_initiator'    => false,
            'is_active'       => true,
            'joined_at_epoch' => 1,
        ]);

        $session = BchatRoomSession::create([
            'session_uuid'      => (string) Str::uuid(),
            'room_id'           => $room->id,
            'generation_number' => 1,
            'status'            => 'ACTIVE',
            'group_id_hash'     => $room->group_id_hash,
            'start_epoch'       => 1,
            'start_sequence'    => 1,
            'current_sequence'  => 0,
            'activated_at'      => now(),
        ]);

        $pub = random_bytes(32);
        $mhsDev = BchatUserDevice::create([
            'user_id'                => $mhs->id,
            'device_uuid'            => (string) Str::uuid(),
            'device_name'            => 'SQLite Device ' . $suffix,
            'key_version'            => 1,
            'public_key'             => bin2hex($pub),
            'public_key_fingerprint' => hash('sha256', $pub),
            'status'                 => 'ACTIVE',
            'is_trusted'             => true,
            'trusted_at'             => now(),
            'last_active_at'         => now(),
        ]);

        return compact('room', 'session', 'mhs', 'dos', 'mhsDev');
    }

    /**
     * @return array{uploadSession: BchatUploadSession, attachment: BchatAttachment}
     */
    private function createUploadSessionAndAttachment(
        array $fixture,
        int $totalBytes = 128,
        int $totalChunks = 1,
        string $sessionStatus = 'UPLOADING',
        ?Carbon $expiresAt = null,
        string $attStatus = 'PENDING_MESSAGE',
        ?int $messageId = null
    ): array {
        $uploadSession = BchatUploadSession::create([
            'session_uuid' => (string) Str::uuid(),
            'room_id'      => $fixture['room']->id,
            'user_id'      => $fixture['mhs']->id,
            'total_bytes'  => $totalBytes,
            'total_chunks' => $totalChunks,
            'status'       => $sessionStatus,
            'expires_at'   => $expiresAt ?? now()->addMinutes(120),
        ]);

        $attachment = BchatAttachment::create([
            'attachment_uuid'   => (string) Str::uuid(),
            'upload_session_id' => $uploadSession->id,
            'room_id'           => $fixture['room']->id,
            'session_id'        => $fixture['session']->id,
            'message_id'        => $messageId,
            'plaintext_bytes'   => max(1, $totalBytes - ($totalChunks * 28)),
            'ciphertext_bytes'  => $totalBytes,
            'total_chunks'      => $totalChunks,
            'file_hash_sha256'  => str_repeat('a', 64),
            'status'            => $attStatus,
        ]);

        return ['uploadSession' => $uploadSession, 'attachment' => $attachment];
    }

    public function test_01_migration_schema_and_backfill_unverified_and_conflict_rejection(): void
    {
        $this->assertTrue(Schema::hasTable('bchat_storage_blobs'));
        $this->assertTrue(Schema::hasColumns('bchat_storage_blobs', [
            'blob_key', 'storage_path', 'storage_hash_sha256', 'payload_length', 'status', 'last_verified_at',
        ]));
        $this->assertTrue(Schema::hasColumns('bchat_attachments', [
            'cleanup_attempts', 'cleanup_next_attempt_at', 'cleanup_last_error', 'cleanup_exhausted_at',
        ]));

        // Uji down() lalu backfill ulang untuk 2 chunk shared valid -> deduplikasi ke 1 row UNVERIFIED
        $migration = require base_path(self::MIGRATION_PATH);
        $migration->down();
        $this->assertFalse(Schema::hasTable('bchat_storage_blobs'));

        $f = $this->createRoomFixture();
        $payload = random_bytes(100);
        $hash = hash('sha256', $payload);
        $service = app(BchatAttachmentService::class);
        $path = $service->generateStoragePath($hash);

        $u1 = $this->createUploadSessionAndAttachment($f, 100, 1, 'COMPLETED');
        $u2 = $this->createUploadSessionAndAttachment($f, 100, 1, 'COMPLETED');

        BchatAttachmentChunk::create([
            'attachment_id' => $u1['attachment']->id, 'chunk_index' => 0,
            'payload_length' => 100, 'storage_path' => $path, 'storage_hash_sha256' => $hash,
        ]);
        BchatAttachmentChunk::create([
            'attachment_id' => $u2['attachment']->id, 'chunk_index' => 0,
            'payload_length' => 100, 'storage_path' => $path, 'storage_hash_sha256' => $hash,
        ]);

        $migration->up();

        $blobKey = $service->generateBlobKey($path);
        $blob = BchatStorageBlob::find($blobKey);
        $this->assertNotNull($blob);
        $this->assertSame(BchatStorageBlob::STATUS_UNVERIFIED, $blob->status);
        $this->assertNull($blob->last_verified_at);
        $this->assertSame(100, $blob->payload_length);

        // Uji konflik backfill: payload_length / hash bertentangan untuk storage_path sama -> gagalkan migration!
        $migration->down();
        $u3 = $this->createUploadSessionAndAttachment($f, 120, 1, 'COMPLETED');
        BchatAttachmentChunk::create([
            'attachment_id' => $u3['attachment']->id, 'chunk_index' => 0,
            'payload_length' => 120, 'storage_path' => $path, 'storage_hash_sha256' => $hash,
        ]);

        $this->expectException(RuntimeException::class);
        $migration->up();
    }

    public function test_02_blob_key_and_registry_locking_helper(): void
    {
        $service = app(BchatAttachmentService::class);
        $hash = hash('sha256', random_bytes(64));
        $path = $service->generateStoragePath($hash);

        $expectedKey = hash('sha256', $path);
        $this->assertSame($expectedKey, $service->generateBlobKey($path));

        $blob = DB::transaction(function () use ($service, $path, $hash) {
            return $service->lockCanonicalBlob($path, $hash);
        });
        $this->assertSame($expectedKey, $blob->blob_key);
        $this->assertSame(BchatStorageBlob::STATUS_WRITING, $blob->status);

        // Bila sudah ACTIVE, upsert ulang tidak menimpa status ACTIVE kembali menjadi WRITING
        $blob->status = BchatStorageBlob::STATUS_ACTIVE;
        $blob->save();

        $lockedAgain = DB::transaction(fn () => $service->lockCanonicalBlob($path, $hash));
        $this->assertSame(BchatStorageBlob::STATUS_ACTIVE, $lockedAgain->status);

        // Mismatch path vs hash ditolak fail-closed
        try {
            DB::transaction(fn () => $service->lockCanonicalBlob($path, str_repeat('f', 64)));
            $this->fail('Expected STORAGE_PATH_HASH_MISMATCH.');
        } catch (BchatAttachmentException $e) {
            $this->assertSame('STORAGE_PATH_HASH_MISMATCH', $e->getErrorCode());
        }
    }

    public function test_03_normal_upload_valid_replay_missing_file_recovery_corrupt_fail_closed_and_hash_conflict(): void
    {
        $f = $this->createRoomFixture();
        $payload = random_bytes(128);
        $hash = hash('sha256', $payload);
        $service = app(BchatAttachmentService::class);
        $path = $service->generateStoragePath($hash);
        $blobKey = $service->generateBlobKey($path);

        $up = $this->createUploadSessionAndAttachment($f, 128, 1, 'UPLOADING');
        Sanctum::actingAs($f['mhs']);

        $url = "/api/bchat/rooms/{$f['room']->room_uuid}/attachments/upload-session/{$up['uploadSession']->session_uuid}/chunks/0";
        $deviceUuid = $f['mhsDev']->device_uuid;

        // 1. Upload normal -> 201, file valid, registry ACTIVE
        $res1 = $this->putBinaryChunk($url, $deviceUuid, $payload);
        $res1->assertStatus(201)->assertJsonPath('data.is_replayed', false);

        Storage::disk('local')->assertExists($path);
        $blob = BchatStorageBlob::find($blobKey);
        $this->assertSame(BchatStorageBlob::STATUS_ACTIVE, $blob->status);
        $this->assertNotNull($blob->last_verified_at);

        // 2. Replay valid -> 200 is_replayed=true
        $res2 = $this->putBinaryChunk($url, $deviceUuid, $payload);
        $res2->assertStatus(200)->assertJsonPath('data.is_replayed', true);

        // 3. Replay dengan file fisik HILANG -> pulihkan dari $rawBytes request, bukan 200 palsu kosong
        Storage::disk('local')->delete($path);
        Storage::disk('local')->assertMissing($path);

        $res3 = $this->putBinaryChunk($url, $deviceUuid, $payload);
        $res3->assertStatus(200)->assertJsonPath('data.is_replayed', true);
        Storage::disk('local')->assertExists($path);
        $this->assertSame($payload, Storage::disk('local')->get($path));

        // 4. Replay dengan file fisik KORUP dan masih direferensikan chunk -> fail-closed 500
        $corruptBytes = str_repeat("\x11", 128);
        Storage::disk('local')->put($path, $corruptBytes);

        $res4 = $this->putBinaryChunk($url, $deviceUuid, $payload);
        $res4->assertStatus(500)->assertJsonPath('error_code', 'STORAGE_EXISTING_BLOB_CORRUPTED');
        $this->assertSame($corruptBytes, Storage::disk('local')->get($path));

        // Kembalikan valid untuk cek hash conflict dan completeUploadSession (RS -> US -> A -> AC)
        Storage::disk('local')->put($path, $payload);

        // 5. Hash berbeda pada chunk_index yang sama -> 409 CHUNK_HASH_CONFLICT
        $differentPayload = random_bytes(128);
        $res5 = $this->putBinaryChunk($url, $deviceUuid, $differentPayload);
        $res5->assertStatus(409)->assertJsonPath('error_code', 'CHUNK_HASH_CONFLICT');

        // 6. Finalisasi completeUploadSession (urutan lock RS -> US -> A -> AC)
        $completeUrl = "/api/bchat/rooms/{$f['room']->room_uuid}/attachments/upload-session/{$up['uploadSession']->session_uuid}/complete";
        $resComplete = $this->withHeaders(['X-Bchat-Device-Uuid' => $deviceUuid])
            ->postJson($completeUrl, ['file_hash_sha256' => $hash]);
        $resComplete->assertStatus(200);
        $this->assertSame('COMPLETED', $up['uploadSession']->fresh()->status);
    }

    public function test_04_corrupt_orphan_without_db_reference_is_cleaned_before_atomic_write(): void
    {
        $f = $this->createRoomFixture();
        $payload = random_bytes(160);
        $hash = hash('sha256', $payload);
        $service = app(BchatAttachmentService::class);
        $path = $service->generateStoragePath($hash);

        // File korup tanpa satu pun BchatAttachmentChunk di database
        Storage::disk('local')->put($path, 'corrupt-leftover');

        $up = $this->createUploadSessionAndAttachment($f, 160, 1, 'UPLOADING');
        Sanctum::actingAs($f['mhs']);
        $url = "/api/bchat/rooms/{$f['room']->room_uuid}/attachments/upload-session/{$up['uploadSession']->session_uuid}/chunks/0";

        $res = $this->putBinaryChunk($url, $f['mhsDev']->device_uuid, $payload);
        $res->assertStatus(201);

        $this->assertSame($payload, Storage::disk('local')->get($path));
        $this->assertSame(BchatStorageBlob::STATUS_ACTIVE, BchatStorageBlob::find($service->generateBlobKey($path))->status);
    }

    private function putBinaryChunk(string $url, string $deviceUuid, string $payload)
    {
        return $this->call(
            'PUT',
            $url,
            [],
            [],
            [],
            [
                'CONTENT_TYPE' => 'application/octet-stream',
                'HTTP_ACCEPT' => 'application/json',
                'HTTP_X_BCHAT_DEVICE_UUID' => $deviceUuid,
            ],
            $payload
        );
    }

    public function test_05_shared_blob_pass3_and_protection_for_attached_and_p02_orphaned(): void
    {
        $f = $this->createRoomFixture();
        $service = app(BchatAttachmentService::class);

        $sharedPayload = random_bytes(256);
        $sharedHash = hash('sha256', $sharedPayload);
        $sharedStored = $service->storeCiphertextChunk($sharedPayload, $sharedHash);
        $sharedPath = $sharedStored['storage_path'];
        $sharedKey = $service->generateBlobKey($sharedPath);
        DB::transaction(fn () => $service->lockCanonicalBlob($sharedPath, $sharedHash));

        // Att1: ATTACHED (message_id !== null) memakai sharedPath (meski uploadSession expired/UPLOADING!)
        $msgActive = BchatMessage::create([
            'room_id' => $f['room']->id, 'session_id' => $f['session']->id, 'server_sequence' => 1,
            'message_uuid' => (string) Str::uuid(), 'sender_id' => $f['mhs']->id,
            'epoch' => 1, 'generation' => 1, 'content_type' => 1,
            'ciphertext_payload' => 'cipher-1', 'payload_hash_sha256' => hash('sha256', 'cipher-1'),
            'client_sent_at' => now(),
        ]);
        $attAttached = $this->createUploadSessionAndAttachment(
            $f, 256, 1, 'UPLOADING', now()->subHours(5), 'ATTACHED', $msgActive->id
        );
        BchatAttachmentChunk::create([
            'attachment_id' => $attAttached['attachment']->id, 'chunk_index' => 0,
            'payload_length' => 256, 'storage_path' => $sharedPath, 'storage_hash_sha256' => $sharedHash,
        ]);

        // Att2: P0-02 ORPHANED (deleted message -> status=ORPHANED tapi message_id !== null!)
        $msgDeleted = BchatMessage::create([
            'room_id' => $f['room']->id, 'session_id' => $f['session']->id, 'server_sequence' => 2,
            'message_uuid' => (string) Str::uuid(), 'sender_id' => $f['mhs']->id,
            'epoch' => 1, 'generation' => 1, 'content_type' => 1,
            'ciphertext_payload' => 'cipher-2', 'payload_hash_sha256' => hash('sha256', 'cipher-2'),
            'deleted_at' => now(), 'client_sent_at' => now(),
        ]);
        $p02Payload = random_bytes(192);
        $p02Hash = hash('sha256', $p02Payload);
        $p02Stored = $service->storeCiphertextChunk($p02Payload, $p02Hash);
        $attP02 = $this->createUploadSessionAndAttachment(
            $f, 192, 1, 'COMPLETED', now()->subDays(2), 'ORPHANED', $msgDeleted->id
        );
        $chunkP02 = BchatAttachmentChunk::create([
            'attachment_id' => $attP02['attachment']->id, 'chunk_index' => 0,
            'payload_length' => 192, 'storage_path' => $p02Stored['storage_path'], 'storage_hash_sha256' => $p02Hash,
        ]);

        // Att3: ORPHANED (message_id NULL) dengan 2 chunk berbagi sharedPath + 1 chunk unik
        $uniqPayload = random_bytes(144);
        $uniqHash = hash('sha256', $uniqPayload);
        $uniqStored = $service->storeCiphertextChunk($uniqPayload, $uniqHash);
        DB::transaction(fn () => $service->lockCanonicalBlob($uniqStored['storage_path'], $uniqHash));

        $attOrphan = $this->createUploadSessionAndAttachment(
            $f, 400, 3, 'FAILED_ABANDONED', now()->subHours(4), 'PENDING_MESSAGE', null
        );
        $cOrphanShared0 = BchatAttachmentChunk::create([
            'attachment_id' => $attOrphan['attachment']->id, 'chunk_index' => 0,
            'payload_length' => 256, 'storage_path' => $sharedPath, 'storage_hash_sha256' => $sharedHash,
        ]);
        $cOrphanShared1 = BchatAttachmentChunk::create([
            'attachment_id' => $attOrphan['attachment']->id, 'chunk_index' => 1,
            'payload_length' => 256, 'storage_path' => $sharedPath, 'storage_hash_sha256' => $sharedHash,
        ]);
        $cOrphanUniq = BchatAttachmentChunk::create([
            'attachment_id' => $attOrphan['attachment']->id, 'chunk_index' => 2,
            'payload_length' => 144, 'storage_path' => $uniqStored['storage_path'], 'storage_hash_sha256' => $uniqHash,
        ]);

        $exitCode = Artisan::call('bchat:cleanup-attachments', ['--limit' => 100]);
        $this->assertSame(0, $exitCode);

        // Att1 ATTACHED & sesinya tak tersentuh; shared file & SB tetap ada!
        $this->assertSame('ATTACHED', $attAttached['attachment']->fresh()->status);
        $this->assertSame('UPLOADING', $attAttached['uploadSession']->fresh()->status);
        Storage::disk('local')->assertExists($sharedPath);
        $this->assertNotNull(BchatStorageBlob::find($sharedKey));

        // Att2 P0-02 (message_id !== null) tak tersentuh sama sekali!
        $this->assertSame('ORPHANED', $attP02['attachment']->fresh()->status);
        $this->assertNotNull($chunkP02->fresh());
        Storage::disk('local')->assertExists($p02Stored['storage_path']);

        // Att3: session EXPIRED, attachment dipertahankan sebagai ORPHANED (tidak dihapus!), semua chunk bersih, file unik terhapus
        $this->assertSame('EXPIRED', $attOrphan['uploadSession']->fresh()->status);
        $this->assertNotNull($attOrphan['attachment']->fresh());
        $this->assertSame('ORPHANED', $attOrphan['attachment']->fresh()->status);
        $this->assertNull($cOrphanShared0->fresh());
        $this->assertNull($cOrphanShared1->fresh());
        $this->assertNull($cOrphanUniq->fresh());
        Storage::disk('local')->assertMissing($uniqStored['storage_path']);
        $this->assertNull(BchatStorageBlob::find($service->generateBlobKey($uniqStored['storage_path'])));
    }

    public function test_06_pass1_no_starvation_over_100_expired_sessions_and_pass2_24h_cutoff(): void
    {
        $f = $this->createRoomFixture();

        // 115 sesi EXPIRED sudah bersih mendahului sesi UPLOADING baru kedaluwarsa
        for ($i = 0; $i < 115; $i++) {
            $this->createUploadSessionAndAttachment(
                $f, 64, 1, 'EXPIRED', now()->subHours(5), 'ORPHANED', null
            );
        }

        $targetNewExpired = $this->createUploadSessionAndAttachment(
            $f, 64, 1, 'UPLOADING', now()->subMinutes(10), 'PENDING_MESSAGE', null
        );

        // Pass 2: 1 pending > 24h dan 1 pending < 24h (pada sesi COMPLETED)
        $stalePending = $this->createUploadSessionAndAttachment(
            $f, 64, 1, 'COMPLETED', now()->addHour(), 'PENDING_MESSAGE', null
        );
        DB::table('bchat_attachments')->where('id', $stalePending['attachment']->id)->update([
            'created_at' => now()->subHours(25),
        ]);

        $freshPending = $this->createUploadSessionAndAttachment(
            $f, 64, 1, 'COMPLETED', now()->addHour(), 'PENDING_MESSAGE', null
        );

        Artisan::call('bchat:cleanup-attachments', ['--limit' => 100]);

        $this->assertSame('EXPIRED', $targetNewExpired['uploadSession']->fresh()->status);
        $this->assertSame('ORPHANED', $targetNewExpired['attachment']->fresh()->status);
        $this->assertSame('ORPHANED', $stalePending['attachment']->fresh()->status);
        $this->assertSame('PENDING_MESSAGE', $freshPending['attachment']->fresh()->status);
    }

    public function test_07_partial_cleanup_failure_retry_backoff_and_replay_exhausted(): void
    {
        $f = $this->createRoomFixture();
        $service = app(BchatAttachmentService::class);

        $p0 = random_bytes(64); $h0 = hash('sha256', $p0);
        $p1 = random_bytes(64); $h1 = hash('sha256', $p1);
        $p2 = random_bytes(64); $h2 = hash('sha256', $p2);

        $path0 = $service->storeCiphertextChunk($p0, $h0)['storage_path'];
        $path1 = $service->storeCiphertextChunk($p1, $h1)['storage_path'];
        $path2 = $service->storeCiphertextChunk($p2, $h2)['storage_path'];

        $up = $this->createUploadSessionAndAttachment($f, 192, 3, 'EXPIRED', now()->subHours(5), 'ORPHANED', null);
        $c0 = BchatAttachmentChunk::create(['attachment_id' => $up['attachment']->id, 'chunk_index' => 0, 'payload_length' => 64, 'storage_path' => $path0, 'storage_hash_sha256' => $h0]);
        $c1 = BchatAttachmentChunk::create(['attachment_id' => $up['attachment']->id, 'chunk_index' => 1, 'payload_length' => 64, 'storage_path' => $path1, 'storage_hash_sha256' => $h1]);
        $c2 = BchatAttachmentChunk::create(['attachment_id' => $up['attachment']->id, 'chunk_index' => 2, 'payload_length' => 64, 'storage_path' => $path2, 'storage_hash_sha256' => $h2]);

        // P0-02 exhausted tidak boleh di-reset oleh --replay-exhausted
        $msgDeleted = BchatMessage::create([
            'room_id' => $f['room']->id, 'session_id' => $f['session']->id, 'server_sequence' => 9,
            'message_uuid' => (string) Str::uuid(), 'sender_id' => $f['mhs']->id,
            'epoch' => 1, 'generation' => 1, 'content_type' => 1,
            'ciphertext_payload' => 'cipher-p02', 'payload_hash_sha256' => hash('sha256', 'cipher-p02'),
            'deleted_at' => now(), 'client_sent_at' => now(),
        ]);
        $p02 = $this->createUploadSessionAndAttachment($f, 64, 1, 'COMPLETED', now(), 'ORPHANED', $msgDeleted->id);
        $p02['attachment']->update(['cleanup_attempts' => 6, 'cleanup_exhausted_at' => now()]);

        // Override sebagian BchatAttachmentService agar chunk 1 gagal dihapus
        $failingService = new class('local', $path1) extends BchatAttachmentService {
            public function __construct(string $disk, private readonly string $failPath)
            {
                parent::__construct($disk);
            }

            public function deleteVerifiedChunk(string $storagePath): bool
            {
                if ($this->sanitizeStoragePath($storagePath) === $this->failPath) {
                    throw new BchatAttachmentException('Simulated permission error', 'STORAGE_DELETE_FAILED', 500);
                }

                return parent::deleteVerifiedChunk($storagePath);
            }
        };
        $this->app->instance(BchatAttachmentService::class, $failingService);

        $exitFail = Artisan::call('bchat:cleanup-attachments', ['--limit' => 50]);
        $this->assertSame(1, $exitFail);

        // chunk 0 terhapus, chunk 1 & chunk 2 masih ada, attachment TIDAK dihapus
        $this->assertNull($c0->fresh());
        $this->assertNotNull($c1->fresh());
        $this->assertNotNull($c2->fresh());
        $att = $up['attachment']->fresh();
        $this->assertNotNull($att);
        $this->assertSame(1, $att->cleanup_attempts);
        $this->assertNotNull($att->cleanup_next_attempt_at);
        $this->assertNull($att->cleanup_exhausted_at);

        // Simulasikan exhausted pada attempt ke-6 lalu pulihkan service dan jalankan --replay-exhausted
        $att->update(['cleanup_attempts' => 6, 'cleanup_next_attempt_at' => null, 'cleanup_exhausted_at' => now()]);
        $this->app->instance(BchatAttachmentService::class, new BchatAttachmentService('local'));

        // Tanpa --replay-exhausted item exhausted dilewati
        Artisan::call('bchat:cleanup-attachments', ['--limit' => 50]);
        $this->assertNotNull($c1->fresh());

        // Dengan --replay-exhausted item dipulihkan & sisa chunk bersih + metadata backoff direset
        $exitReplay = Artisan::call('bchat:cleanup-attachments', ['--limit' => 50, '--replay-exhausted' => true]);
        $this->assertSame(0, $exitReplay);
        $this->assertNull($c1->fresh());
        $this->assertNull($c2->fresh());

        $attFinal = $att->fresh();
        $this->assertSame('ORPHANED', $attFinal->status);
        $this->assertSame(0, $attFinal->cleanup_attempts);
        $this->assertNull($attFinal->cleanup_next_attempt_at);
        $this->assertNull($attFinal->cleanup_exhausted_at);

        // P0-02 exhausted tidak disentuh oleh --replay-exhausted
        $this->assertNotNull($p02['attachment']->fresh()->cleanup_exhausted_at);
    }

    public function test_08_pass4_disk_reconciliation_grace_period_heal_and_temp_cleanup(): void
    {
        $f = $this->createRoomFixture();
        $service = app(BchatAttachmentService::class);
        $disk = Storage::disk('local');

        // 1. Orphan canonical .bin & .tmp/*.part yang akan berumur > 3 jam setelah testNow maju +4 jam
        $oldHash = hash('sha256', 'old-orphan-bin');
        $oldBinPath = $service->generateStoragePath($oldHash);
        $disk->put($oldBinPath, 'old-orphan-bin');

        $oldTmpPath = 'bchat_attachments/.tmp/' . $oldHash . '.' . Str::uuid()->toString() . '.part';
        $disk->put($oldTmpPath, 'old-tmp-part');

        // 2. Canonical .bin yang punya chunk DB tetapi registry-nya belum ada / tertinggal WRITING -> heal UNVERIFIED
        $healPayload = 'chunk-missing-registry';
        $healHash = hash('sha256', $healPayload);
        $healPath = $service->generateStoragePath($healHash);
        $disk->put($healPath, $healPayload);
        $upHeal = $this->createUploadSessionAndAttachment($f, strlen($healPayload), 1, 'COMPLETED');
        BchatAttachmentChunk::create([
            'attachment_id' => $upHeal['attachment']->id, 'chunk_index' => 0,
            'payload_length' => strlen($healPayload), 'storage_path' => $healPath, 'storage_hash_sha256' => $healHash,
        ]);

        // 3. Registry SB lama tanpa chunk dan tanpa file fisik -> disapu Pass 4
        $missingFilePath = $service->generateStoragePath(hash('sha256', 'missing-everywhere'));
        $missingKey = $service->generateBlobKey($missingFilePath);
        DB::table('bchat_storage_blobs')->insert([
            'blob_key' => $missingKey, 'storage_path' => $missingFilePath,
            'status' => BchatStorageBlob::STATUS_UNVERIFIED, 'created_at' => now(), 'updated_at' => now(),
        ]);

        // Majukan waktu 4 jam (membuat berkas yang sudah ditulis berumur 4 jam relatif terhadap now())
        Carbon::setTestNow(now()->addHours(4));

        // 4. Tulis .bin baru & .tmp baru dengan timestamp saat ini (masih < 3 jam -> jangan disentuh!)
        $freshHash = hash('sha256', 'fresh-orphan-under-3h');
        $freshBinPath = $service->generateStoragePath($freshHash);
        $disk->put($freshBinPath, 'fresh-orphan-under-3h');
        @touch($disk->path($freshBinPath), now()->getTimestamp());

        $freshTmpPath = 'bchat_attachments/.tmp/' . $freshHash . '.' . Str::uuid()->toString() . '.part';
        $disk->put($freshTmpPath, 'fresh-tmp-part');
        @touch($disk->path($freshTmpPath), now()->getTimestamp());

        $exitCode = Artisan::call('bchat:cleanup-attachments', ['--limit' => 50]);
        $this->assertSame(0, $exitCode);

        // File lama > 3 jam terhapus; registry yatim terhapus
        $disk->assertMissing($oldBinPath);
        $disk->assertMissing($oldTmpPath);
        $this->assertNull(BchatStorageBlob::find($missingKey));

        // File berkas dengan chunk aktif tetap utuh & registry dipulihkan menjadi UNVERIFIED
        $disk->assertExists($healPath);
        $this->assertSame(BchatStorageBlob::STATUS_UNVERIFIED, BchatStorageBlob::find($service->generateBlobKey($healPath))?->status);

        // File baru < 3 jam tetap utuh
        $disk->assertExists($freshBinPath);
        $disk->assertExists($freshTmpPath);
    }

    public function test_09_cleanup_scheduler_is_not_automatically_enabled_and_fail_closed_nolock(): void
    {
        $schedule = $this->app->make(Schedule::class);
        $cleanupEvents = array_filter(
            $schedule->events(),
            static fn ($event): bool => str_contains((string) ($event->command ?? ''), 'bchat:cleanup-attachments')
        );
        $this->assertCount(0, $cleanupEvents, 'Scheduler bchat:cleanup-attachments tidak boleh aktif pada Gate R2-B2B.');

        // Fail-closed ketika cache store memakai driver 'null' (NoLock)
        Config::set('cache.default', 'null');
        Cache::forgetDriver('null');

        $exitCode = Artisan::call('bchat:cleanup-attachments', ['--limit' => 10]);
        $this->assertSame(1, $exitCode);
    }
}
