<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Http\Middleware\EnsureEmailIsVerified;
use App\Models\BchatAttachment;
use App\Models\BchatAttachmentChunk;
use App\Models\BchatMessage;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatUploadSession;
use App\Models\BchatUserDevice;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\User;
use App\Services\BchatAttachmentService;
use App\Services\BchatMessageService;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Gate R2-A — Isolated P0-02 Test Suite (Attachment Download Authorization & DELETE Revocation).
 *
 * Menggunakan SQLite :memory: murni dan Storage::fake('local') tanpa menyentuh
 * database operasional (:3306) maupun database UAT (manajemen_skripsi_test).
 */
class BchatP02AttachmentRevocationTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        // Kunci koneksi pengujian ke SQLite in-memory murni (isolasi total dari MySQL UAT/operasional)
        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        Config::set('database.connections.sqlite.foreign_key_constraints', true);
        DB::purge('sqlite');
        DB::setDefaultConnection('sqlite');

        $connection = DB::connection();
        $this->assertSame('sqlite', $connection->getDriverName());
        $this->assertSame(':memory:', $connection->getConfig('database'));

        $this->createMinimalSqliteSchema(includeDeletedAt: true);
        Storage::fake('local');
        $this->withoutMiddleware([EnsureEmailIsVerified::class]);
    }

    private function createMinimalSqliteSchema(bool $includeDeletedAt): void
    {
        foreach ([
            'bchat_attachment_chunks',
            'bchat_attachments',
            'bchat_upload_sessions',
            'bchat_messages',
            'bchat_room_sessions',
            'bchat_room_members',
            'bchat_rooms',
            'bchat_user_devices',
            'penugasan_pembimbing',
            'skripsi',
            'dosen',
            'mahasiswa',
            'users',
        ] as $table) {
            Schema::dropIfExists($table);
        }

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
            $table->unsignedBigInteger('user_id');
            $table->string('NIM');
            $table->string('nama_mahasiswa');
            $table->string('prodi')->default('Informatika');
            $table->timestamps();
        });

        Schema::create('dosen', function (Blueprint $table) {
            $table->id('id_dosen');
            $table->unsignedBigInteger('user_id');
            $table->string('NIDN');
            $table->string('nama_dosen');
            $table->string('prodi')->default('Informatika');
            $table->timestamps();
        });

        Schema::create('skripsi', function (Blueprint $table) {
            $table->id('id_skripsi');
            $table->unsignedBigInteger('id_mahasiswa');
            $table->string('judul');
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

        Schema::create('bchat_messages', function (Blueprint $table) use ($includeDeletedAt) {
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
            if ($includeDeletedAt) {
                $table->timestamp('deleted_at')->nullable();
            }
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
            $table->string('status')->default('COMPLETED');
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
        });
    }

    private function createDevice(User $user): BchatUserDevice
    {
        $pub = random_bytes(32);

        return BchatUserDevice::create([
            'user_id'                => $user->id,
            'device_uuid'            => (string) Str::uuid(),
            'device_name'            => 'SQLite Test Device',
            'key_version'            => 1,
            'public_key'             => bin2hex($pub),
            'public_key_fingerprint' => hash('sha256', $pub),
            'status'                 => 'ACTIVE',
            'is_trusted'             => true,
            'trusted_at'             => now(),
            'last_active_at'         => now(),
        ]);
    }

    /**
     * @return array{room: BchatRoom, session: BchatRoomSession, mhs: User, dos: User, mhsDev: BchatUserDevice, dosDev: BchatUserDevice}
     */
    private function createRoomFixture(): array
    {
        $mhs = User::factory()->create(['role' => 'mahasiswa', 'nomor_induk' => '210001']);
        $dos = User::factory()->create(['role' => 'dosen', 'nomor_induk' => '010001']);

        $mhsProfile = Mahasiswa::create([
            'user_id'        => $mhs->id,
            'NIM'            => '210001',
            'nama_mahasiswa' => 'Mhs P02 Test',
            'prodi'          => 'Informatika',
        ]);
        $dosProfile = Dosen::create([
            'user_id'    => $dos->id,
            'NIDN'       => '010001',
            'nama_dosen' => 'Dosen P02 Test',
            'prodi'      => 'Informatika',
        ]);
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhsProfile->id_mahasiswa,
            'judul'        => 'Uji P02 Attachment',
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
            'group_id_hash'           => hash('sha256', 'p02-group'),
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

        return [
            'room'    => $room,
            'session' => $session,
            'mhs'     => $mhs,
            'dos'     => $dos,
            'mhsDev'  => $this->createDevice($mhs),
            'dosDev'  => $this->createDevice($dos),
        ];
    }

    /**
     * @return array{message: ?BchatMessage, attachment: BchatAttachment, chunkBytes: string}
     */
    private function seedAttachment(
        BchatRoom $room,
        BchatRoomSession $session,
        User $uploader,
        string $status,
        bool $withParentMessage = true,
        ?\DateTimeInterface $parentDeletedAt = null,
        bool $includeDeletedColumn = true
    ): array {
        $chunkBytes = random_bytes(128);
        $stored = (new BchatAttachmentService('local'))->storeCiphertextChunk($chunkBytes);

        $message = null;
        if ($withParentMessage) {
            $nextSeq = ((int) BchatMessage::where('room_id', $room->id)->max('server_sequence')) + 1;
            $rawMsg = random_bytes(32);
            $attrs = [
                'room_id'             => $room->id,
                'session_id'          => $session->id,
                'server_sequence'     => $nextSeq,
                'message_uuid'        => (string) Str::uuid(),
                'sender_id'           => $uploader->id,
                'epoch'               => 1,
                'generation'          => 0,
                'content_type'        => 2,
                'ciphertext_payload'  => $rawMsg,
                'payload_hash_sha256' => hash('sha256', $rawMsg),
                'client_sent_at'      => now(),
            ];
            if ($includeDeletedColumn && $parentDeletedAt !== null) {
                $attrs['deleted_at'] = $parentDeletedAt;
            }
            $message = BchatMessage::create($attrs);
            $room->current_sequence = $nextSeq;
            $room->save();
        }

        $uploadSession = BchatUploadSession::create([
            'session_uuid' => (string) Str::uuid(),
            'room_id'      => $room->id,
            'user_id'      => $uploader->id,
            'total_bytes'  => strlen($chunkBytes),
            'total_chunks' => 1,
            'status'       => 'COMPLETED',
            'expires_at'   => now()->addHour(),
        ]);

        $attachment = BchatAttachment::create([
            'attachment_uuid'   => (string) Str::uuid(),
            'upload_session_id' => $uploadSession->id,
            'room_id'           => $room->id,
            'session_id'        => $session->id,
            'message_id'        => $message?->id,
            'plaintext_bytes'   => 100,
            'ciphertext_bytes'  => strlen($chunkBytes),
            'total_chunks'      => 1,
            'file_hash_sha256'  => hash('sha256', $chunkBytes),
            'status'            => $status,
        ]);

        BchatAttachmentChunk::create([
            'attachment_id'       => $attachment->id,
            'chunk_index'         => 0,
            'payload_length'      => $stored['payload_length'],
            'storage_path'        => $stored['storage_path'],
            'storage_hash_sha256' => $stored['storage_hash_sha256'],
        ]);

        return [
            'message'    => $message,
            'attachment' => $attachment,
            'chunkBytes' => $chunkBytes,
        ];
    }

    public function test_01_attached_attachment_with_active_parent_message_downloads_successfully(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment($f['room'], $f['session'], $f['mhs'], 'ATTACHED', withParentMessage: true);

        Sanctum::actingAs($f['dos']);
        $res = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->get("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");

        $res->assertStatus(200);
        $this->assertSame($seeded['chunkBytes'], $res->getContent());
    }

    public function test_02_orphaned_attachment_is_rejected_with_410(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment($f['room'], $f['session'], $f['mhs'], 'ORPHANED', withParentMessage: true);

        Sanctum::actingAs($f['dos']);
        $res = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->getJson("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");

        $res->assertStatus(410)
            ->assertJson(['status' => 'error', 'error_code' => 'ATTACHMENT_REVOKED']);
    }

    public function test_03_pending_message_attachment_is_rejected(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment($f['room'], $f['session'], $f['mhs'], 'PENDING_MESSAGE', withParentMessage: true);

        Sanctum::actingAs($f['dos']);
        $res = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->getJson("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");

        $res->assertStatus(409)
            ->assertJson(['status' => 'error', 'error_code' => 'ATTACHMENT_NOT_ATTACHED']);
    }

    public function test_04_attachment_without_message_id_is_rejected(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment($f['room'], $f['session'], $f['mhs'], 'ATTACHED', withParentMessage: false);

        Sanctum::actingAs($f['dos']);
        $res = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->getJson("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");

        $res->assertStatus(409)
            ->assertJson(['status' => 'error', 'error_code' => 'ATTACHMENT_NOT_ATTACHED']);
    }

    public function test_05_attachment_with_deleted_parent_message_is_rejected_with_410(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment(
            $f['room'],
            $f['session'],
            $f['mhs'],
            'ATTACHED',
            withParentMessage: true,
            parentDeletedAt: now()
        );

        Sanctum::actingAs($f['dos']);
        $res = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->getJson("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");

        $res->assertStatus(410)
            ->assertJson(['status' => 'error', 'error_code' => 'ATTACHMENT_REVOKED']);
    }

    public function test_06_user_from_other_room_is_rejected_with_403(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment($f['room'], $f['session'], $f['mhs'], 'ATTACHED', withParentMessage: true);

        $outsider = User::factory()->create(['role' => 'dosen', 'nomor_induk' => '099999']);
        $outsiderDev = $this->createDevice($outsider);

        Sanctum::actingAs($outsider);
        $res = $this->withHeader('X-Bchat-Device-Uuid', $outsiderDev->device_uuid)
            ->getJson("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");

        $res->assertStatus(403)
            ->assertJson(['status' => 'error', 'error_code' => 'FORBIDDEN']);
    }

    public function test_07_admin_is_rejected_with_403(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment($f['room'], $f['session'], $f['mhs'], 'ATTACHED', withParentMessage: true);

        $admin = User::factory()->create(['role' => 'admin', 'nomor_induk' => '999001']);
        $adminDev = $this->createDevice($admin);

        Sanctum::actingAs($admin);
        $res = $this->withHeader('X-Bchat-Device-Uuid', $adminDev->device_uuid)
            ->getJson("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");

        $res->assertStatus(403)
            ->assertJson(['status' => 'error', 'error_code' => 'FORBIDDEN']);
    }

    public function test_08_delete_message_with_attachment_revokes_attachment_to_orphaned_without_deleting_files(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment($f['room'], $f['session'], $f['mhs'], 'ATTACHED', withParentMessage: true);
        $att = $seeded['attachment'];
        $chunkPath = BchatAttachmentChunk::where('attachment_id', $att->id)->firstOrFail()->storage_path;

        $ctrlRaw = random_bytes(32);
        Sanctum::actingAs($f['mhs']);
        $delRes = $this->withHeader('X-Bchat-Device-Uuid', $f['mhsDev']->device_uuid)
            ->postJson("/api/bchat/rooms/{$f['room']->room_uuid}/messages", [
                'message_uuid'        => (string) Str::uuid(),
                'epoch'               => 1,
                'generation'          => 1,
                'content_type'        => 3,
                'ciphertext_payload'  => base64_encode($ctrlRaw),
                'payload_hash_sha256' => hash('sha256', $ctrlRaw),
                'client_sent_at'      => now()->toIso8601String(),
                'control_action'      => 'DELETE',
                'target_message_uuid' => $seeded['message']->message_uuid,
            ]);

        $delRes->assertStatus(201);

        $att->refresh();
        $this->assertSame('ORPHANED', $att->status);
        $this->assertSame($seeded['message']->id, $att->message_id);
        $this->assertTrue(Storage::disk('local')->exists($chunkPath));

        Sanctum::actingAs($f['dos']);
        $dlRes = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->getJson("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$att->attachment_uuid}/chunks/0");
        $dlRes->assertStatus(410);
    }

    public function test_08b_delete_revocation_works_even_when_deleted_at_column_does_not_exist_yet(): void
    {
        $this->createMinimalSqliteSchema(includeDeletedAt: false);
        Storage::fake('local');

        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment(
            $f['room'],
            $f['session'],
            $f['mhs'],
            'ATTACHED',
            withParentMessage: true,
            parentDeletedAt: null,
            includeDeletedColumn: false
        );

        $ctrlRaw = random_bytes(32);
        Sanctum::actingAs($f['mhs']);
        $delRes = $this->withHeader('X-Bchat-Device-Uuid', $f['mhsDev']->device_uuid)
            ->postJson("/api/bchat/rooms/{$f['room']->room_uuid}/messages", [
                'message_uuid'        => (string) Str::uuid(),
                'epoch'               => 1,
                'generation'          => 1,
                'content_type'        => 3,
                'ciphertext_payload'  => base64_encode($ctrlRaw),
                'payload_hash_sha256' => hash('sha256', $ctrlRaw),
                'client_sent_at'      => now()->toIso8601String(),
                'control_action'      => 'DELETE',
                'target_message_uuid' => $seeded['message']->message_uuid,
            ]);

        $delRes->assertStatus(201);
        $this->assertSame('ORPHANED', $seeded['attachment']->fresh()->status);

        Sanctum::actingAs($f['dos']);
        $dlRes = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->getJson("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");
        $dlRes->assertStatus(410);
    }

    public function test_09_failed_or_unauthorized_delete_does_not_revoke_attachment(): void
    {
        $f = $this->createRoomFixture();
        $seeded = $this->seedAttachment($f['room'], $f['session'], $f['mhs'], 'ATTACHED', withParentMessage: true);

        // Dosen bukan pemilik pesan mahasiswa -> 403 FORBIDDEN_NOT_MESSAGE_OWNER
        $ctrlRaw = random_bytes(32);
        Sanctum::actingAs($f['dos']);
        $badOwnerRes = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->postJson("/api/bchat/rooms/{$f['room']->room_uuid}/messages", [
                'message_uuid'        => (string) Str::uuid(),
                'epoch'               => 1,
                'generation'          => 1,
                'content_type'        => 3,
                'ciphertext_payload'  => base64_encode($ctrlRaw),
                'payload_hash_sha256' => hash('sha256', $ctrlRaw),
                'client_sent_at'      => now()->toIso8601String(),
                'control_action'      => 'DELETE',
                'target_message_uuid' => $seeded['message']->message_uuid,
            ]);
        $badOwnerRes->assertStatus(403);
        $this->assertSame('ATTACHED', $seeded['attachment']->fresh()->status);

        // Epoch mismatch oleh pengirim sah -> rollback / gagal 422, attachment tetap ATTACHED
        Sanctum::actingAs($f['mhs']);
        $badEpochRes = $this->withHeader('X-Bchat-Device-Uuid', $f['mhsDev']->device_uuid)
            ->postJson("/api/bchat/rooms/{$f['room']->room_uuid}/messages", [
                'message_uuid'        => (string) Str::uuid(),
                'epoch'               => 999,
                'generation'          => 1,
                'content_type'        => 3,
                'ciphertext_payload'  => base64_encode($ctrlRaw),
                'payload_hash_sha256' => hash('sha256', $ctrlRaw),
                'client_sent_at'      => now()->toIso8601String(),
                'control_action'      => 'DELETE',
                'target_message_uuid' => $seeded['message']->message_uuid,
            ]);
        $badEpochRes->assertStatus(422);
        $this->assertSame('ATTACHED', $seeded['attachment']->fresh()->status);

        // Lampiran tetap bisa diunduh setelah upaya DELETE gagal
        Sanctum::actingAs($f['dos']);
        $dlRes = $this->withHeader('X-Bchat-Device-Uuid', $f['dosDev']->device_uuid)
            ->get("/api/bchat/rooms/{$f['room']->room_uuid}/attachments/{$seeded['attachment']->attachment_uuid}/chunks/0");
        $dlRes->assertStatus(200);
    }

    public function test_10_message_without_attachment_can_still_be_deleted_cleanly(): void
    {
        $f = $this->createRoomFixture();
        $rawMsg = random_bytes(32);
        $textMsg = BchatMessage::create([
            'room_id'             => $f['room']->id,
            'session_id'          => $f['session']->id,
            'server_sequence'     => 1,
            'message_uuid'        => (string) Str::uuid(),
            'sender_id'           => $f['mhs']->id,
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => $rawMsg,
            'payload_hash_sha256' => hash('sha256', $rawMsg),
            'client_sent_at'      => now(),
        ]);
        $f['room']->current_sequence = 1;
        $f['room']->save();

        $ctrlRaw = random_bytes(32);
        Sanctum::actingAs($f['mhs']);
        $delRes = $this->withHeader('X-Bchat-Device-Uuid', $f['mhsDev']->device_uuid)
            ->postJson("/api/bchat/rooms/{$f['room']->room_uuid}/messages", [
                'message_uuid'        => (string) Str::uuid(),
                'epoch'               => 1,
                'generation'          => 1,
                'content_type'        => 3,
                'ciphertext_payload'  => base64_encode($ctrlRaw),
                'payload_hash_sha256' => hash('sha256', $ctrlRaw),
                'client_sent_at'      => now()->toIso8601String(),
                'control_action'      => 'DELETE',
                'target_message_uuid' => $textMsg->message_uuid,
            ]);

        $delRes->assertStatus(201);
        $this->assertNotNull($textMsg->fresh()->deleted_at);
    }
}

