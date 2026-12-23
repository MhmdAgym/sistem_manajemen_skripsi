<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Events\BchatCommitPublished;
use App\Models\BchatCommit;
use App\Models\BchatCommitAck;
use App\Models\BchatKeyPackage;
use App\Models\BchatMessage;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatUserDevice;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * PENGUJIAN INTEGRASI TERISOLASI B-CHAT OPSI B — COMMIT RELAY (GERBANG 2)
 *
 * Menguji integrasi nyata pada database manajemen_skripsi_test:
 * - 10 Skenario Wajib alur Commit Relay, Two-Phase Epoch, ACK, Reconnect, Idempotensi, & History.
 * - 4 Skenario Pengujian Proteksi Keamanan & Invariant.
 */
class BchatCommitRelayFeatureTest extends TestCase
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

        if (Schema::hasTable('bchat_commits')) {
            if (!Schema::hasColumn('bchat_commits', 'key_package_id')) {
                $migration = require database_path('migrations/2026_11_20_000026_create_bchat_commits_table.php');
                $migration->down();
                $migration->up();
            }
        } else {
            $migration = require database_path('migrations/2026_11_20_000026_create_bchat_commits_table.php');
            $migration->up();
        }
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function createDevice(User $user, ?array $keyPair = null, string $name = 'Test Device'): array
    {
        if (!$keyPair) {
            $keyPair = sodium_crypto_sign_keypair();
        }
        $pubKey = sodium_crypto_sign_publickey($keyPair);
        $privKey = sodium_crypto_sign_secretkey($keyPair);

        $device = BchatUserDevice::create([
            'user_id'                => $user->id,
            'device_uuid'            => (string) Str::uuid(),
            'device_name'            => $name,
            'public_key'             => bin2hex($pubKey),
            'public_key_fingerprint' => hash('sha256', $pubKey),
            'status'                 => 'ACTIVE',
            'is_trusted'             => 1,
            'trusted_at'             => now(),
        ]);

        return [
            'device'  => $device,
            'pubKey'  => $pubKey,
            'privKey' => $privKey,
        ];
    }

    private function createKeyPackage(User $user, BchatUserDevice $device): BchatKeyPackage
    {
        return BchatKeyPackage::create([
            'user_id'          => $user->id,
            'device_id'        => $device->id,
            'key_package_hash' => hash('sha256', Str::random(32)),
            'key_package_data' => random_bytes(64),
            'is_consumed'      => false,
            'consumed_at'      => null,
        ]);
    }

    private function setupActiveRoomWithMembers(): array
    {
        $userMhs = User::factory()->create([
            'role'        => 'mahasiswa',
            'nomor_induk' => (string) rand(1000000000, 9999999999),
        ]);
        $userDsn = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => (string) rand(1000000000, 9999999999),
        ]);

        $mhs = Mahasiswa::create([
            'user_id'        => $userMhs->id,
            'NIM'            => $userMhs->nomor_induk,
            'nama_mahasiswa' => 'Mahasiswa Test ' . Str::random(4),
            'prodi'          => 'Informatika',
        ]);

        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhs->id_mahasiswa,
            'judul'        => 'Proposal E2EE Feature Test ' . Str::random(5),
            'status_judul' => 'diajukan',
        ]);

        $dosen = Dosen::create([
            'user_id'    => $userDsn->id,
            'NIDN'       => $userDsn->nomor_induk,
            'nama_dosen' => 'Dosen Pembimbing Test ' . Str::random(4),
            'prodi'      => 'Informatika',
        ]);

        $penugasan = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsi->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $dosen->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);

        $room = BchatRoom::create([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $penugasan->id,
            'tahap'                   => 'proposal',
            'pembimbing_ke'           => 1,
            'status'                  => 'ACTIVE',
            'current_epoch'           => 1,
            'current_sequence'        => 10,
        ]);

        BchatRoomMember::create([
            'room_id'   => $room->id,
            'user_id'   => $userMhs->id,
            'role'      => 'mahasiswa',
            'is_active' => true,
        ]);

        BchatRoomMember::create([
            'room_id'   => $room->id,
            'user_id'   => $userDsn->id,
            'role'      => 'dosen_pembimbing',
            'is_active' => true,
        ]);

        $session = BchatRoomSession::create([
            'session_uuid'       => (string) Str::uuid(),
            'room_id'            => $room->id,
            'generation_number'  => 1,
            'status'             => 'ACTIVE',
            'start_epoch'        => 1,
            'start_sequence'     => 1,
            'current_sequence'   => 10,
            'created_by_user_id' => $userMhs->id,
            'activated_at'       => now(),
        ]);

        $devMhs = $this->createDevice($userMhs, null, 'Mahasiswa Device 4');
        $devChrome = $this->createDevice($userDsn, null, 'Dosen Chrome Device 3');
        $devEdge = $this->createDevice($userDsn, null, 'Dosen Edge Device 5');

        return [
            'room'      => $room,
            'session'   => $session,
            'userMhs'   => $userMhs,
            'userDsn'   => $userDsn,
            'devMhs'    => $devMhs,
            'devChrome' => $devChrome,
            'devEdge'   => $devEdge,
        ];
    }

    // =========================================================================
    // 10 SKENARIO WAJIB GERBANG 2: PENGUJIAN TERPADU
    // =========================================================================

    /**
     * Skenario 1: Commit diterbitkan tanpa langsung menaikkan current_epoch
     */
    public function test_skenario_1_commit_published_without_premature_epoch_advance(): void
    {
        Event::fake([BchatCommitPublished::class]);
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);

        $response = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);

        $response->assertStatus(201);
        $response->assertJson([
            'success' => true,
            'data'    => [
                'from_epoch' => '1',
                'to_epoch'   => '2',
                'status'     => 'PENDING_ACKS',
            ],
        ]);

        // Bukti DB Pengujian: room.current_epoch TETAP 1!
        $this->assertEquals(1, $ctx['room']->fresh()->current_epoch);

        // Bukti DB Pengujian: status commit PENDING_ACKS
        $commit = BchatCommit::where('room_id', $ctx['room']->id)->first();
        $this->assertNotNull($commit);
        $this->assertEquals('PENDING_ACKS', $commit->status);

        // Bukti DB Pengujian: KeyPackage terkonsumsi atomik
        $this->assertTrue((bool) $kpEdge->fresh()->is_consumed);
        $this->assertNotNull($kpEdge->fresh()->consumed_at);

        Event::assertDispatched(BchatCommitPublished::class);
    }

    /**
     * Skenario 2: Perangkat lama belum ACK: transisi tetap tertahan
     */
    public function test_skenario_2_existing_device_not_acked_transition_remains_pending(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        // Edge (perangkat baru) mengirim WELCOME_ACK duluan, tapi Chrome (lama) BELUM ACK
        Sanctum::actingAs($ctx['userDsn']);
        $canonicalEdge = "WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devEdge']['device']->device_uuid}:2";
        $sigEdge = sodium_crypto_sign_detached($canonicalEdge, $ctx['devEdge']['privKey']);

        $ackRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);
        $ackRes->assertStatus(200);
        $ackRes->assertJson(['is_complete' => false]);

        // Transisi tetap tertahan di PENDING_ACKS dan epoch tetap 1!
        $this->assertEquals(1, $ctx['room']->fresh()->current_epoch);
        $this->assertEquals('PENDING_ACKS', BchatCommit::where('commit_uuid', $commitUuid)->value('status'));

        // Pesan aplikasi tetap diblokir
        Sanctum::actingAs($ctx['userMhs']);
        $dummyPayload = random_bytes(32);
        $msgRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 1,
            'generation'          => 1,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($dummyPayload),
            'payload_hash_sha256' => hash('sha256', $dummyPayload),
            'client_sent_at'      => now()->toIso8601String(),
        ], [
            'X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid,
        ]);
        $msgRes->assertStatus(409);
        $msgRes->assertJson(['error_code' => 'ROOM_TRANSITIONING_EPOCH']);
    }

    /**
     * Skenario 3: Perangkat baru belum WELCOME_ACK: transisi tetap tertahan
     */
    public function test_skenario_3_new_device_not_welcome_acked_transition_remains_pending(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        // Chrome (lama) mengirim COMMIT_ACK, tapi Edge (baru) BELUM kirim WELCOME_ACK
        Sanctum::actingAs($ctx['userDsn']);
        $canonicalChrome = "COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2";
        $sigChrome = sodium_crypto_sign_detached($canonicalChrome, $ctx['devChrome']['privKey']);

        $ackRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);
        $ackRes->assertStatus(200);
        $ackRes->assertJson(['is_complete' => false]);

        // Transisi tetap tertahan di PENDING_ACKS dan epoch tetap 1!
        $this->assertEquals(1, $ctx['room']->fresh()->current_epoch);
        $this->assertEquals('PENDING_ACKS', BchatCommit::where('commit_uuid', $commitUuid)->value('status'));
    }

    /**
     * Skenario 4: Kedua jenis ACK lengkap: epoch baru aktif
     */
    public function test_skenario_4_both_acks_complete_advances_epoch_to_active(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        Sanctum::actingAs($ctx['userDsn']);

        // 1. Chrome COMMIT_ACK
        $canonicalChrome = "COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2";
        $sigChrome = sodium_crypto_sign_detached($canonicalChrome, $ctx['devChrome']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);

        // 2. Edge WELCOME_ACK
        $canonicalEdge = "WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devEdge']['device']->device_uuid}:2";
        $sigEdge = sodium_crypto_sign_detached($canonicalEdge, $ctx['devEdge']['privKey']);
        $ackRes2 = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);

        $ackRes2->assertStatus(200);
        $ackRes2->assertJson([
            'is_complete' => true,
            'status'      => 'ACTIVE',
        ]);

        // Verifikasi mutasi state database pengujian
        $this->assertEquals(2, $ctx['room']->fresh()->current_epoch);
        $commit = BchatCommit::where('commit_uuid', $commitUuid)->first();
        $this->assertEquals('ACTIVE', $commit->status);
        $this->assertNotNull($commit->transition_completed_at);
    }

    /**
     * Skenario 5: Perangkat lama dan baru dapat bertukar pesan setelah aktivasi
     */
    public function test_skenario_5_old_and_new_devices_exchange_messages_after_activation(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        // Jalankan alur aktivasi lengkap -> Epoch 2
        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        Sanctum::actingAs($ctx['userDsn']);
        $sigChrome = sodium_crypto_sign_detached("COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2", $ctx['devChrome']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);

        $sigEdge = sodium_crypto_sign_detached("WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devEdge']['device']->device_uuid}:2", $ctx['devEdge']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);

        $this->assertEquals(2, $ctx['room']->fresh()->current_epoch);

        // A. Edge (perangkat baru) mengirim pesan di Epoch 2
        $edgePayload = random_bytes(48);
        $edgeMsgUuid = (string) Str::uuid();
        $msgResEdge = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'device_uuid'         => $ctx['devEdge']['device']->device_uuid,
            'message_uuid'        => $edgeMsgUuid,
            'epoch'               => 2,
            'generation'          => 1,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($edgePayload),
            'payload_hash_sha256' => hash('sha256', $edgePayload),
            'client_sent_at'      => now()->toIso8601String(),
        ], [
            'X-Bchat-Device-Uuid' => $ctx['devEdge']['device']->device_uuid,
        ]);
        $msgResEdge->assertStatus(201);
        $this->assertDatabaseHas('bchat_messages', [
            'room_id'      => $ctx['room']->id,
            'sender_id'    => $ctx['userDsn']->id,
            'message_uuid' => $edgeMsgUuid,
            'epoch'        => 2,
        ]);

        // B. Mahasiswa membalas di Epoch 2
        Sanctum::actingAs($ctx['userMhs']);
        $mhsPayload = random_bytes(48);
        $mhsMsgUuid = (string) Str::uuid();
        $msgResMhs = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'message_uuid'        => $mhsMsgUuid,
            'epoch'               => 2,
            'generation'          => 1,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($mhsPayload),
            'payload_hash_sha256' => hash('sha256', $mhsPayload),
            'client_sent_at'      => now()->toIso8601String(),
        ], [
            'X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid,
        ]);
        $msgResMhs->assertStatus(201);
        $this->assertDatabaseHas('bchat_messages', [
            'room_id'      => $ctx['room']->id,
            'sender_id'    => $ctx['userMhs']->id,
            'message_uuid' => $mhsMsgUuid,
            'epoch'        => 2,
        ]);

        // C. Mencoba mengirim dengan epoch lama (1) DITOLAK dengan EPOCH_MISMATCH
        $oldEpochPayload = random_bytes(32);
        $msgResOld = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 1,
            'generation'          => 1,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($oldEpochPayload),
            'payload_hash_sha256' => hash('sha256', $oldEpochPayload),
            'client_sent_at'      => now()->toIso8601String(),
        ], [
            'X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid,
        ]);
        $msgResOld->assertStatus(422);
        $msgResOld->assertJson(['error_code' => 'EPOCH_MISMATCH']);
    }

    /**
     * Skenario 6: Salah satu perangkat offline: transisi tidak boleh difinalisasi secara prematur
     */
    public function test_skenario_6_device_offline_prevents_premature_transition_finalization(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        // Chrome mengirim COMMIT_ACK, tetapi Edge dalam kondisi OFFLINE (tidak merespons)
        Sanctum::actingAs($ctx['userDsn']);
        $sigChrome = sodium_crypto_sign_detached("COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2", $ctx['devChrome']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);

        // Simulasi waktu berlalu 15 menit saat Edge offline
        Carbon::setTestNow(now()->addMinutes(15));

        // Verifikasi tidak ada finalisasi prematur otomatis
        $commit = BchatCommit::where('commit_uuid', $commitUuid)->first();
        $this->assertEquals('PENDING_ACKS', $commit->status);
        $this->assertNull($commit->transition_completed_at);
        $this->assertEquals(1, $ctx['room']->fresh()->current_epoch);

        // Pengiriman pesan tetap diblokir
        Sanctum::actingAs($ctx['userMhs']);
        $dummyPayload = random_bytes(32);
        $msgRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 1,
            'generation'          => 1,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($dummyPayload),
            'payload_hash_sha256' => hash('sha256', $dummyPayload),
            'client_sent_at'      => now()->toIso8601String(),
        ], [
            'X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid,
        ]);
        $msgRes->assertStatus(409);
        $msgRes->assertJson(['error_code' => 'ROOM_TRANSITIONING_EPOCH']);
    }

    /**
     * Skenario 7: Perangkat kembali online dan menyelesaikan proses yang tertunda
     */
    public function test_skenario_7_device_comes_online_and_completes_pending_transition(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        // Chrome sudah ACK lebih awal
        Sanctum::actingAs($ctx['userDsn']);
        $sigChrome = sodium_crypto_sign_detached("COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2", $ctx['devChrome']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);

        // Edge kembali online: query pending commit dari endpoint
        $queryRes = $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits?device_uuid={$ctx['devEdge']['device']->device_uuid}");
        $queryRes->assertStatus(200);
        $this->assertEquals('PENDING_ACKS', $queryRes->json('data.0.status'));

        // Edge menyelesaikan proses yang tertunda dengan mengirimkan WELCOME_ACK
        $sigEdge = sodium_crypto_sign_detached("WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devEdge']['device']->device_uuid}:2", $ctx['devEdge']['privKey']);
        $ackRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);

        $ackRes->assertStatus(200);
        $ackRes->assertJson(['is_complete' => true, 'status' => 'ACTIVE']);

        // Transisi sukses dan pesan kini dapat mengalir
        $this->assertEquals(2, $ctx['room']->fresh()->current_epoch);
    }

    /**
     * Skenario 8: Reload browser tidak merusak GroupState atau status transisi
     */
    public function test_skenario_8_browser_reload_preserves_state_and_allows_reconnect(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        // Jalankan transisi penuh ke Epoch 2
        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        Sanctum::actingAs($ctx['userDsn']);
        $sigChrome = sodium_crypto_sign_detached("COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2", $ctx['devChrome']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);

        $sigEdge = sodium_crypto_sign_detached("WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devEdge']['device']->device_uuid}:2", $ctx['devEdge']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);

        // Simulasi Reload Browser: Fetch ulang room info & commit history
        $roomInfo = $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}", [
            'X-Bchat-Device-Uuid' => $ctx['devEdge']['device']->device_uuid,
        ]);
        $roomInfo->assertStatus(200);
        $this->assertEquals(2, $roomInfo->json('data.current_epoch'));

        $commitsList = $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits?device_uuid={$ctx['devEdge']['device']->device_uuid}&since_epoch=0");
        $commitsList->assertStatus(200);
        $this->assertEquals('ACTIVE', $commitsList->json('data.0.status'));
        $this->assertEquals('2', $commitsList->json('data.0.to_epoch'));
    }

    /**
     * Skenario 9: ACK duplikat dan retry tidak menghasilkan transisi ganda
     */
    public function test_skenario_9_duplicate_ack_and_retry_idempotent_no_double_transition(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        Sanctum::actingAs($ctx['userDsn']);
        $sigChrome = sodium_crypto_sign_detached("COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2", $ctx['devChrome']['privKey']);
        $sigEdge = sodium_crypto_sign_detached("WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devEdge']['device']->device_uuid}:2", $ctx['devEdge']['privKey']);

        // Pengiriman ACK pertama (normal)
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);

        $this->assertEquals(2, $ctx['room']->fresh()->current_epoch);

        // Simulasi Retry / Duplicate ACK dari Chrome
        $dupResChrome = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);
        $dupResChrome->assertStatus(200);
        $dupResChrome->assertJson(['is_complete' => true]);

        // Simulasi Retry / Duplicate WELCOME_ACK dari Edge
        $dupResEdge = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);
        $dupResEdge->assertStatus(200);
        $dupResEdge->assertJson(['is_complete' => true]);

        // Verifikasi tidak ada penambahan ACK ganda di DB
        $commit = BchatCommit::where('commit_uuid', $commitUuid)->first();
        $ackCount = BchatCommitAck::where('commit_id', $commit->id)->count();
        // Inisiator (Mhs) + Chrome + Edge = tepat 3 rekaman ACK
        $this->assertEquals(3, $ackCount);

        // Epoch tetap 2 (tidak melompat ke 3 atau seterusnya)
        $this->assertEquals(2, $ctx['room']->fresh()->current_epoch);
    }

    /**
     * Skenario 10: Riwayat pesan lama tetap dapat diakses sesuai kemampuan kriptografis perangkat
     */
    public function test_skenario_10_legacy_messages_accessible_according_to_device_crypto_capabilities(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        // Buat 3 pesan di Epoch 1 sebelum transisi
        for ($i = 1; $i <= 3; $i++) {
            BchatMessage::create([
                'room_id'             => $ctx['room']->id,
                'session_id'          => $ctx['session']->id,
                'sender_id'           => $ctx['userMhs']->id,
                'device_id'           => $ctx['devMhs']['device']->id,
                'message_uuid'        => (string) Str::uuid(),
                'server_sequence'     => $i,
                'epoch'               => 1,
                'generation'          => 1,
                'content_type'        => 1,
                'ciphertext_payload'  => base64_encode("Ciphertext Epoch 1 #{$i}"),
                'payload_hash_sha256' => hash('sha256', "Ciphertext Epoch 1 #{$i}"),
                'client_sent_at'      => now(),
                'server_received_at'  => now(),
            ]);
        }

        // Lakukan transisi ke Epoch 2
        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        Sanctum::actingAs($ctx['userDsn']);
        $sigChrome = sodium_crypto_sign_detached("COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2", $ctx['devChrome']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);
        $sigEdge = sodium_crypto_sign_detached("WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devEdge']['device']->device_uuid}:2", $ctx['devEdge']['privKey']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);

        // Buat 1 pesan baru di Epoch 2
        $newPayload = random_bytes(32);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'device_uuid'         => $ctx['devEdge']['device']->device_uuid,
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 2,
            'generation'          => 1,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($newPayload),
            'payload_hash_sha256' => hash('sha256', $newPayload),
            'client_sent_at'      => now()->toIso8601String(),
        ], [
            'X-Bchat-Device-Uuid' => $ctx['devEdge']['device']->device_uuid,
        ]);

        // Verifikasi endpoint riwayat pesan mengembalikan seluruh pesan (3 pesan Epoch 1 + 1 pesan Epoch 2)
        $messagesRes = $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'X-Bchat-Device-Uuid' => $ctx['devEdge']['device']->device_uuid,
        ]);
        $messagesRes->assertStatus(200);
        $retrieved = $messagesRes->json('data');
        $this->assertCount(4, $retrieved);
        $epochs = array_column($retrieved, 'epoch');
        $this->assertContains(1, $epochs);
        $this->assertContains(2, $epochs);
    }

    // =========================================================================
    // SKENARIO PENGUJIAN PROTEKSI KEAMANAN & INVARIANT
    // =========================================================================

    /**
     * Security 1: KeyPackage milik pengguna nonanggota ditolak
     */
    public function test_security_keypackage_of_non_room_member_is_rejected(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $outsiderUser = User::factory()->create(['role' => 'mahasiswa', 'nomor_induk' => '9999999999']);
        $outsiderDev = $this->createDevice($outsiderUser, null, 'Outsider Device');
        $outsiderKp = $this->createKeyPackage($outsiderUser, $outsiderDev['device']);

        $res = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $outsiderDev['device']->device_uuid,
            'key_package_hash'    => $outsiderKp->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);

        $res->assertStatus(403);
        $res->assertJson([
            'success'    => false,
            'error_code' => 'ADDED_DEVICE_NOT_ROOM_MEMBER',
        ]);

        $this->assertFalse((bool) $outsiderKp->fresh()->is_consumed);
    }

    /**
     * Security 2: KeyPackage yang sudah dikonsumsi tidak dapat digunakan ulang
     */
    public function test_security_already_consumed_keypackage_is_rejected(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $kpEdge->is_consumed = true;
        $kpEdge->consumed_at = now()->subHour();
        $kpEdge->save();

        $res = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);

        $res->assertStatus(409);
        $res->assertJson([
            'success'    => false,
            'error_code' => 'KEY_PACKAGE_ALREADY_CONSUMED',
        ]);
    }

    /**
     * Security 3: Pemisahan ACK: Welcome ACK tidak dapat menggantikan Commit ACK dan sebaliknya
     */
    public function test_security_welcome_ack_and_commit_ack_separation_is_enforced(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $commitUuid = $pubRes->json('data.commit_uuid');

        Sanctum::actingAs($ctx['userDsn']);

        // A. Perangkat baru (Edge) mencoba mengirim COMMIT_ACK -> DITOLAK
        $sigEdge = sodium_crypto_sign_detached("payload", $ctx['devEdge']['privKey']);
        $resEdgeWrong = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ]);
        $resEdgeWrong->assertStatus(422);
        $resEdgeWrong->assertJson([
            'success'    => false,
            'error_code' => 'INVALID_ACK_TYPE_FOR_DEVICE',
        ]);

        // B. Perangkat lama (Chrome) mencoba mengirim WELCOME_ACK -> DITOLAK
        $sigChrome = sodium_crypto_sign_detached("payload", $ctx['devChrome']['privKey']);
        $resChromeWrong = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ]);
        $resChromeWrong->assertStatus(422);
        $resChromeWrong->assertJson([
            'success'    => false,
            'error_code' => 'DEVICE_NOT_ADDED_RECIPIENT',
        ]);
    }

    /**
     * Security 4: Transisi ganda diblokir saat transisi sedang PENDING_ACKS
     */
    public function test_security_concurrent_or_double_transition_is_blocked(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge1 = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge1->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);

        // Mencoba membuat transisi commit kedua saat yang pertama masih PENDING_ACKS
        $kpEdge2 = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $res2 = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge2->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);

        $res2->assertStatus(409);
        $res2->assertJson([
            'success'    => false,
            'error_code' => 'TRANSITION_ALREADY_PENDING',
        ]);
    }

    /**
     * Regresi: Commit Relay 1->2 pada generasi sesi baru tidak terblokir oleh Commit generasi lama,
     * dan daftar commit serta ACK hanya berlaku pada sesi ACTIVE saat ini.
     */
    public function test_session_scoped_commit_relay_succeeds_across_session_generations(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        // 1. Sesi generasi 1 mengeksekusi Commit Relay 1->2 hingga ACTIVE
        $kpEdgeGen1 = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubGen1 = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdgeGen1->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $pubGen1->assertStatus(201);
        $commitGen1Uuid = $pubGen1->json('data.commit_uuid');

        Sanctum::actingAs($ctx['userDsn']);
        $sigChromeGen1 = sodium_crypto_sign_detached(
            "COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitGen1Uuid}:{$ctx['devChrome']['device']->device_uuid}:2",
            $ctx['devChrome']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitGen1Uuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChromeGen1),
        ])->assertStatus(200);

        $sigEdgeGen1 = sodium_crypto_sign_detached(
            "WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitGen1Uuid}:{$ctx['devEdge']['device']->device_uuid}:2",
            $ctx['devEdge']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitGen1Uuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdgeGen1),
        ])->assertStatus(200);

        // 2. Arsipkan Sesi 1 dan aktifkan Sesi generasi 2 pada Epoch 1
        $ctx['session']->update([
            'status'       => 'ARCHIVED',
            'end_sequence' => 59,
            'archived_at'  => now(),
        ]);
        $sessionGen2 = BchatRoomSession::create([
            'room_id'           => $ctx['room']->id,
            'session_uuid'      => (string) Str::uuid(),
            'generation_number' => 2,
            'start_epoch'       => 1,
            'start_sequence'    => 60,
            'current_sequence'  => 59,
            'status'            => 'ACTIVE',
            'activated_at'      => now(),
        ]);
        $ctx['room']->refresh();
        $ctx['room']->current_epoch = 1;
        $ctx['room']->current_sequence = 59;
        $ctx['room']->save();

        // 3. ACK pada commit milik sesi yang sudah diarsipkan harus ditolak (409 SESSION_NOT_ACTIVE)
        $oldAckRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitGen1Uuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChromeGen1),
        ]);
        $oldAckRes->assertStatus(409);
        $oldAckRes->assertJson([
            'success'    => false,
            'error_code' => 'SESSION_NOT_ACTIVE',
        ]);

        // 4. Sesi generasi 2 harus bersih dari commit generasi 1 dan bisa menerbitkan Commit Relay 1->2 baru
        $listGen2 = $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits?device_uuid={$ctx['devEdge']['device']->device_uuid}&include_active_welcome=1");
        $listGen2->assertStatus(200);
        $listGen2->assertJsonCount(0, 'data');

        Sanctum::actingAs($ctx['userMhs']);
        $kpEdgeGen2 = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $pubGen2 = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdgeGen2->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $this->assertSame(201, $pubGen2->status(), (string) $pubGen2->getContent());
        $commitGen2Uuid = $pubGen2->json('data.commit_uuid');
        $this->assertNotEquals($commitGen1Uuid, $commitGen2Uuid);
        $this->assertDatabaseHas('bchat_commits', [
            'commit_uuid' => $commitGen2Uuid,
            'session_id'  => $sessionGen2->id,
            'from_epoch'  => 1,
            'to_epoch'    => 2,
            'status'      => 'PENDING_ACKS',
        ]);

        // 5. Kedua perangkat menuntaskan ACK pada Generasi 2 -> room & commit Generasi 2 menjadi ACTIVE Epoch 2
        Sanctum::actingAs($ctx['userDsn']);
        $sigChromeGen2 = sodium_crypto_sign_detached(
            "COMMIT_ACK:{$ctx['room']->room_uuid}:{$sessionGen2->session_uuid}:{$commitGen2Uuid}:{$ctx['devChrome']['device']->device_uuid}:2",
            $ctx['devChrome']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitGen2Uuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChromeGen2),
        ])->assertStatus(200);

        $sigEdgeGen2 = sodium_crypto_sign_detached(
            "WELCOME_ACK:{$ctx['room']->room_uuid}:{$sessionGen2->session_uuid}:{$commitGen2Uuid}:{$ctx['devEdge']['device']->device_uuid}:2",
            $ctx['devEdge']['privKey']
        );
        $ackWelcomeGen2 = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitGen2Uuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdgeGen2),
        ]);
        $ackWelcomeGen2->assertStatus(200);
        $ackWelcomeGen2->assertJson([
            'success'     => true,
            'status'      => 'ACTIVE',
            'is_complete' => true,
        ]);
        $this->assertEquals(2, (int) $ctx['room']->fresh()->current_epoch);

        // 6. Verifikasi struktur indeks bchat_commits mencakup session_id & rollback down() fail-closed bila ada data lintas sesi
        $this->assertSame('manajemen_skripsi_test', \Illuminate\Support\Facades\DB::connection()->getDatabaseName());
        $newIdxCols = collect(\Illuminate\Support\Facades\DB::select("SHOW INDEX FROM `bchat_commits` WHERE Key_name = 'uk_room_session_epoch_transition'"))
            ->sortBy('Seq_in_index')
            ->pluck('Column_name')
            ->values()
            ->all();
        $this->assertSame(['room_id', 'session_id', 'from_epoch', 'to_epoch'], $newIdxCols);

        $migration = require database_path('migrations/testing/2026_11_26_000027_update_bchat_commits_unique_index_for_sessions.php');
        try {
            $migration->down();
            $this->fail('Rollback migration seharusnya gagal ketika terdapat commit 1->2 lintas sesi.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('Rollback dibatalkan', $e->getMessage());
        }

        // Data commit generasi 1 dan generasi 2 tetap utuh (tidak dihapus saat rollback ditolak)
        $this->assertDatabaseHas('bchat_commits', ['commit_uuid' => $commitGen1Uuid]);
        $this->assertDatabaseHas('bchat_commits', ['commit_uuid' => $commitGen2Uuid]);
    }

    /**
     * Regresi: Kegagalan tak terduga dengan byte SQL/biner pada controller tidak menghasilkan
     * crash InvalidArgumentException (Malformed UTF-8) maupun membocorkan material mentah.
     */
    public function test_commit_relay_publish_sanitizes_binary_exception_without_utf8_crash(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $mockService = \Mockery::mock(\App\Services\BchatCommitRelayService::class);
        $mockService->shouldReceive('publishCommit')
            ->once()
            ->andThrow(new \RuntimeException(
                "SQLSTATE[23000]: Integrity constraint violation (Connection: mysql, SQL: insert into bchat_commits (commit_message) values (\xFF\xFE\x00\x80SECRET_BINARY_BYTES))"
            ));
        $this->app->instance(\App\Services\BchatCommitRelayService::class, $mockService);

        $res = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'        => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'         => 1,
            'to_epoch'           => 2,
            'commit_wire_base64' => base64_encode(random_bytes(32)),
        ]);

        $res->assertStatus(500);
        $res->assertJson([
            'success'    => false,
            'message'    => 'Terjadi kesalahan sistem saat mempublikasikan Commit.',
            'error_code' => 'INTERNAL_COMMIT_ERROR',
        ]);
        $rawBody = (string) $res->getContent();
        $this->assertTrue(mb_check_encoding($rawBody, 'UTF-8'));
        $this->assertStringNotContainsString('SQLSTATE', $rawBody);
        $this->assertStringNotContainsString('SECRET_BINARY_BYTES', $rawBody);
    }

    /**
     * Guard keamanan migration: menolak up() dan down() jika database aktif bukan manajemen_skripsi_test.
     */
    public function test_migration_guard_aborts_when_database_is_not_test(): void
    {
        \Illuminate\Support\Facades\Config::set('database.connections.non_test_guard_check', [
            'driver'   => 'sqlite',
            'database' => ':memory:',
        ]);
        $originalDefault = \Illuminate\Support\Facades\Config::get('database.default');
        \Illuminate\Support\Facades\Config::set('database.default', 'non_test_guard_check');
        \Illuminate\Support\Facades\DB::purge('non_test_guard_check');

        try {
            $migration = require database_path('migrations/testing/2026_11_26_000027_update_bchat_commits_unique_index_for_sessions.php');

            try {
                $migration->up();
                $this->fail('Guard up() seharusnya menolak database non-test.');
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString('manajemen_skripsi_test', $e->getMessage());
            }

            try {
                $migration->down();
                $this->fail('Guard down() seharusnya menolak database non-test.');
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString('manajemen_skripsi_test', $e->getMessage());
            }
        } finally {
            \Illuminate\Support\Facades\Config::set('database.default', $originalDefault);
            \Illuminate\Support\Facades\DB::purge($originalDefault);
        }
    }

    /**
     * Idempotensi publish Commit dalam sesi yang sama:
     * - Retry identik saat PENDING_ACKS dan setelah ACTIVE mengembalikan 200 is_replayed = true tanpa duplikasi.
     * - Retry commit_hash sama dengan from_epoch/to_epoch berbeda atau lintas sesi ditolak (409 COMMIT_CONFLICT).
     */
    public function test_publish_commit_idempotency_within_same_session_and_context_conflict(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();
        Sanctum::actingAs($ctx['userMhs']);

        $kpEdge = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $commitWire = base64_encode(random_bytes(64));
        $welcomeWire = base64_encode(random_bytes(64));

        // 1. Publikasi awal 1->2
        $payload = [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => $commitWire,
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpEdge->key_package_hash,
            'welcome_wire_base64' => $welcomeWire,
        ];

        $firstRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", $payload);
        $firstRes->assertStatus(201);
        $firstRes->assertJson(['success' => true, 'is_replayed' => false]);
        $commitUuid = $firstRes->json('data.commit_uuid');

        // 2. Retry commit_hash sama tetapi epoch berbeda saat PENDING_ACKS harus ditolak (409 COMMIT_CONFLICT)
        $mismatchPendingRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            ...$payload,
            'from_epoch' => 2,
            'to_epoch'   => 3,
        ]);
        $mismatchPendingRes->assertStatus(409);
        $mismatchPendingRes->assertJson(['success' => false, 'error_code' => 'COMMIT_CONFLICT']);

        // 3. Retry identik saat masih PENDING_ACKS -> 200 is_replayed = true (tidak gagal KEY_PACKAGE_ALREADY_CONSUMED)
        $replayPendingRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", $payload);
        $replayPendingRes->assertStatus(200);
        $replayPendingRes->assertJson([
            'success'     => true,
            'is_replayed' => true,
            'data'        => [
                'commit_uuid' => $commitUuid,
                'status'      => 'PENDING_ACKS',
            ],
        ]);
        $this->assertSame(1, BchatCommit::where('room_id', $ctx['room']->id)->count());

        // 4. Selesaikan ACK -> commit ACTIVE dan room.current_epoch = 2
        Sanctum::actingAs($ctx['userDsn']);
        $sigChrome = sodium_crypto_sign_detached(
            "COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devChrome']['device']->device_uuid}:2",
            $ctx['devChrome']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChrome),
        ])->assertStatus(200);

        $sigEdge = sodium_crypto_sign_detached(
            "WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$commitUuid}:{$ctx['devEdge']['device']->device_uuid}:2",
            $ctx['devEdge']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdge),
        ])->assertStatus(200);

        // 5. Retry identik setelah ACTIVE (room sudah di epoch 2) tetap 200 is_replayed = true
        Sanctum::actingAs($ctx['userMhs']);
        $replayActiveRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", $payload);
        $replayActiveRes->assertStatus(200);
        $replayActiveRes->assertJson([
            'success'     => true,
            'is_replayed' => true,
            'data'        => [
                'commit_uuid' => $commitUuid,
                'status'      => 'ACTIVE',
            ],
        ]);

        // 6. Retry commit_hash sama dengan from_epoch berbeda setelah ACTIVE -> 409 COMMIT_CONFLICT
        $mismatchActiveRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            ...$payload,
            'from_epoch' => 2,
            'to_epoch'   => 3,
        ]);
        $mismatchActiveRes->assertStatus(409);
        $mismatchActiveRes->assertJson(['success' => false, 'error_code' => 'COMMIT_CONFLICT']);

        // 7. Memakai ulang commit_hash dari sesi lama pada sesi baru -> 409 COMMIT_CONFLICT (tidak mengembalikan commit sesi lama)
        $ctx['session']->update([
            'status'       => 'ARCHIVED',
            'end_epoch'    => 2,
            'end_sequence' => 10,
            'archived_at'  => now(),
        ]);
        BchatRoomSession::create([
            'room_id'           => $ctx['room']->id,
            'session_uuid'      => (string) Str::uuid(),
            'generation_number' => 2,
            'start_epoch'       => 1,
            'start_sequence'    => 11,
            'current_sequence'  => 10,
            'status'            => 'ACTIVE',
            'activated_at'      => now(),
        ]);
        $ctx['room']->update(['current_epoch' => 1]);

        $crossSessionHashConflict = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", $payload);
        $crossSessionHashConflict->assertStatus(409);
        $crossSessionHashConflict->assertJson(['success' => false, 'error_code' => 'COMMIT_CONFLICT']);
    }

    /**
     * Regresi fail-closed:
     * 1. Duplikasi transisi (room_id, session_id, from_epoch, to_epoch) pada sesi yang sama dengan payload berbeda
     *    ketika commit lama berstatus ABORTED ditolak rapi dengan 409 EPOCH_TRANSITION_ALREADY_EXISTS (bukan HTTP 500)
     *    dan tidak mengkonsumsi KeyPackage baru.
     * 2. Commit berstatus ABORTED tidak dapat di-ACK, ACK baru pada commit ACTIVE tidak memundurkan epoch room,
     *    dan cross-room commit_uuid ditolak 404 COMMIT_NOT_FOUND.
     * 3. Commit PENDING_ACKS di sesi ARCHIVED tidak membocorkan daftar GET /commits (dan kosong bila tak ada sesi ACTIVE)
     *    serta tidak memblokir pengiriman pesan pada sesi ACTIVE baru.
     */
    public function test_fail_closed_aborted_transition_conflict_ack_guards_and_archived_session_isolation(): void
    {
        $ctx = $this->setupActiveRoomWithMembers();

        // A. Buat commit 1->2 pada sesi 1 lalu tandai ABORTED
        $abortedCommit = BchatCommit::create([
            'commit_uuid'      => (string) Str::uuid(),
            'room_id'          => $ctx['room']->id,
            'session_id'       => $ctx['session']->id,
            'sender_user_id'   => $ctx['userMhs']->id,
            'sender_device_id' => $ctx['devMhs']['device']->id,
            'from_epoch'       => 1,
            'to_epoch'         => 2,
            'commit_message'   => random_bytes(48),
            'commit_hash'      => hash('sha256', random_bytes(48)),
            'added_device_id'  => $ctx['devEdge']['device']->id,
            'status'           => 'ABORTED',
        ]);

        // Publikasi 1->2 baru dengan payload berbeda di sesi yang sama wajib ditolak 409 EPOCH_TRANSITION_ALREADY_EXISTS
        Sanctum::actingAs($ctx['userMhs']);
        $kpFresh = $this->createKeyPackage($ctx['userDsn'], $ctx['devEdge']['device']);
        $dupSameSessionRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpFresh->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $dupSameSessionRes->assertStatus(409);
        $dupSameSessionRes->assertJson(['success' => false, 'error_code' => 'EPOCH_TRANSITION_ALREADY_EXISTS']);
        $this->assertFalse((bool) $kpFresh->fresh()->is_consumed);

        // ACK Commit & Welcome ACK terhadap commit ABORTED wajib ditolak fail-closed 409 COMMIT_NOT_ACTIVE_FOR_ACK
        Sanctum::actingAs($ctx['userDsn']);
        $sigAbortedCommit = sodium_crypto_sign_detached(
            "COMMIT_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$abortedCommit->commit_uuid}:{$ctx['devChrome']['device']->device_uuid}:2",
            $ctx['devChrome']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$abortedCommit->commit_uuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigAbortedCommit),
        ])->assertStatus(409)->assertJson(['success' => false, 'error_code' => 'COMMIT_NOT_ACTIVE_FOR_ACK']);

        $sigAbortedWelcome = sodium_crypto_sign_detached(
            "WELCOME_ACK:{$ctx['room']->room_uuid}:{$ctx['session']->session_uuid}:{$abortedCommit->commit_uuid}:{$ctx['devEdge']['device']->device_uuid}:2",
            $ctx['devEdge']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$abortedCommit->commit_uuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigAbortedWelcome),
        ])->assertStatus(409)->assertJson(['success' => false, 'error_code' => 'COMMIT_NOT_ACTIVE_FOR_ACK']);
        $this->assertSame('ABORTED', $abortedCommit->fresh()->status);

        // B. Commit PENDING_ACKS pada sesi yang diarsipkan:
        //    - Jika tidak ada sesi ACTIVE, GET /commits harus mengembalikan [] (tidak membocorkan sesi lama).
        //    - Setelah sesi generasi 2 ACTIVE, commit PENDING_ACKS dari sesi 1 tidak menghalangi publish 1->2 maupun pesan di sesi 2!
        $abortedCommit->update(['status' => 'PENDING_ACKS']);
        $ctx['session']->update([
            'status'       => 'ARCHIVED',
            'end_epoch'    => 1,
            'end_sequence' => 10,
            'archived_at'  => now(),
        ]);

        $noActiveListRes = $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits?device_uuid={$ctx['devEdge']['device']->device_uuid}&include_active_welcome=1");
        $noActiveListRes->assertStatus(200);
        $noActiveListRes->assertJsonCount(0, 'data');

        $session2 = BchatRoomSession::create([
            'room_id'           => $ctx['room']->id,
            'session_uuid'      => (string) Str::uuid(),
            'generation_number' => 2,
            'start_epoch'       => 1,
            'start_sequence'    => 11,
            'current_sequence'  => 10,
            'status'            => 'ACTIVE',
            'activated_at'      => now(),
        ]);

        // Kirim pesan pada sesi 2 TIDAK diblokir oleh commit PENDING_ACKS pada sesi 1 yang sudah ARCHIVED
        Sanctum::actingAs($ctx['userMhs']);
        $msgBytes = random_bytes(32);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 1,
            'generation'          => 1,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($msgBytes),
            'payload_hash_sha256' => hash('sha256', $msgBytes),
            'client_sent_at'      => now()->toIso8601String(),
        ], [
            'X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid,
        ])->assertStatus(201);

        // Publish & tuntaskan Commit Relay 1->2 pada sesi 2
        $pubGen2 = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $ctx['devEdge']['device']->device_uuid,
            'key_package_hash'    => $kpFresh->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $pubGen2->assertStatus(201);
        $commitGen2Uuid = $pubGen2->json('data.commit_uuid');

        Sanctum::actingAs($ctx['userDsn']);
        $sigChromeGen2 = sodium_crypto_sign_detached(
            "COMMIT_ACK:{$ctx['room']->room_uuid}:{$session2->session_uuid}:{$commitGen2Uuid}:{$ctx['devChrome']['device']->device_uuid}:2",
            $ctx['devChrome']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitGen2Uuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChromeGen2),
        ])->assertStatus(200);

        $sigEdgeGen2 = sodium_crypto_sign_detached(
            "WELCOME_ACK:{$ctx['room']->room_uuid}:{$session2->session_uuid}:{$commitGen2Uuid}:{$ctx['devEdge']['device']->device_uuid}:2",
            $ctx['devEdge']['privKey']
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitGen2Uuid}/welcome-ack", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigEdgeGen2),
        ])->assertStatus(200);

        // C. Non-replayed ACK baru dari perangkat baru pada commit yang sudah ACTIVE (saat room sudah maju ke Epoch 3)
        //    tidak boleh diterima maupun memundurkan room.current_epoch kembali ke 2.
        $ctx['room']->update(['current_epoch' => 3]);
        $lateDevDsn = $this->createDevice($ctx['userDsn'], null, 'Late Untouched Device');
        $sigLate = sodium_crypto_sign_detached(
            "COMMIT_ACK:{$ctx['room']->room_uuid}:{$session2->session_uuid}:{$commitGen2Uuid}:{$lateDevDsn['device']->device_uuid}:2",
            $lateDevDsn['privKey']
        );
        $lateAckRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitGen2Uuid}/ack", [
            'device_uuid' => $lateDevDsn['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigLate),
        ]);
        $lateAckRes->assertStatus(409);
        $lateAckRes->assertJson(['success' => false, 'error_code' => 'INVALID_COMMIT_STATUS']);
        $this->assertSame(3, (int) $ctx['room']->fresh()->current_epoch);

        // D. Cross-room commit_uuid ditolak 404 COMMIT_NOT_FOUND
        $wrongRoomUuid = (string) Str::uuid();
        $wrongRoomAck = $this->postJson("/api/bchat/rooms/{$wrongRoomUuid}/commits/{$commitGen2Uuid}/ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex($sigChromeGen2),
        ]);
        $wrongRoomAck->assertStatus(404);
        $wrongRoomAck->assertJson(['success' => false, 'error_code' => 'COMMIT_NOT_FOUND']);
    }

    /**
     * Skenario Abort Commit Tertunda (Opsi B):
     * Membatalkan transisi PENDING_ACKS yang macet agar pencabutan perangkat hilang dan rotasi sesi dapat berjalan,
     * membersihkan Welcome Challenge aktif, idempoten saat diulang, serta tetap menolak pembatalan commit ACTIVE.
     */
    public function test_abort_pending_commit_unblocks_device_revocation_and_cleans_up_welcome_challenge(): void
    {
        Event::fake([BchatCommitPublished::class]);
        $ctx = $this->setupActiveRoomWithMembers();
        $devNew = $this->createDevice($ctx['userDsn'], null, 'Chrome Baru');
        $kpNew = $this->createKeyPackage($ctx['userDsn'], $devNew['device']);

        // 1. Terbitkan Commit ADD oleh Edge (devEdge) untuk Chrome Baru (devNew) -> PENDING_ACKS
        Sanctum::actingAs($ctx['userDsn']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devEdge']['device']->device_uuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $devNew['device']->device_uuid,
            'key_package_hash'    => $kpNew->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $pubRes->assertStatus(201);
        $commitUuid = (string) $pubRes->json('data.commit_uuid');
        $welcomeOpUuid = (string) $pubRes->json('data.welcome_operation_uuid');

        // 2. Selama PENDING_ACKS, pencabutan devChrome diblokir 409 REVOKE_BLOCKED_PENDING_COMMIT
        $blockedRevoke = $this->postJson("/api/bchat/devices/{$ctx['devChrome']['device']->device_uuid}/revoke", [
            'password' => 'password',
            'reason'   => 'Perangkat lama hilang',
        ]);
        $blockedRevoke->assertStatus(409)
            ->assertJson(['error_code' => 'REVOKE_BLOCKED_PENDING_COMMIT']);

        // 3. Non-member dilarang membatalkan commit
        $intruder = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => (string) rand(1000000000, 9999999999),
        ]);
        $intruderDev = $this->createDevice($intruder, null, 'Intruder Dev');
        Sanctum::actingAs($intruder);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/abort", [
            'device_uuid' => $intruderDev['device']->device_uuid,
            'reason'      => 'Unauthorized attempt',
        ])->assertStatus(403)
            ->assertJson(['error_code' => 'NOT_ROOM_MEMBER']);

        // 4. Dosen membatalkan commit PENDING_ACKS yang macet
        Sanctum::actingAs($ctx['userDsn']);
        $abortRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/abort", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'reason'      => 'Perangkat primer hilang sebelum memberi ACK',
        ]);
        $abortRes->assertStatus(200)
            ->assertJson([
                'success'     => true,
                'is_replayed' => false,
                'data'        => [
                    'commit_uuid' => $commitUuid,
                    'status'      => 'ABORTED',
                ],
            ]);

        $this->assertSame('ABORTED', BchatCommit::where('commit_uuid', $commitUuid)->firstOrFail()->status);
        $this->assertTrue((bool) $kpNew->fresh()->is_consumed);

        $challenge = \App\Models\BchatWelcomeChallenge::where('welcome_operation_uuid', $welcomeOpUuid)->firstOrFail();
        $this->assertSame('REVOKED_SUPERSEDED', $challenge->operation_status);
        $this->assertSame('EXPIRED', $challenge->challenge_status);

        // 5. Idempotensi saat abort dipanggil ulang
        $replayAbort = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/abort", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
        ]);
        $replayAbort->assertStatus(200)
            ->assertJson([
                'success'     => true,
                'is_replayed' => true,
                'data'        => ['status' => 'ABORTED'],
            ]);

        // 6. Setelah PENDING_ACKS dibatalkan, pencabutan devChrome berhasil 200
        $ctx['userDsn']->update(['password' => bcrypt('SecretPass123!')]);
        $unblockedRevoke = $this->postJson("/api/bchat/devices/{$ctx['devChrome']['device']->device_uuid}/revoke", [
            'password' => 'SecretPass123!',
            'reason'   => 'Perangkat lama hilang',
        ]);
        $unblockedRevoke->assertStatus(200);
        $this->assertSame('REVOKED', $ctx['devChrome']['device']->fresh()->status);

        // 7. Commit yang sudah ACTIVE tidak dapat dibatalkan
        $activeCommit = BchatCommit::create([
            'commit_uuid'      => (string) Str::uuid(),
            'room_id'          => $ctx['room']->id,
            'session_id'       => $ctx['session']->id,
            'sender_user_id'   => $ctx['userMhs']->id,
            'sender_device_id' => $ctx['devMhs']['device']->id,
            'from_epoch'       => 2,
            'to_epoch'         => 3,
            'commit_message'   => random_bytes(32),
            'commit_hash'      => hash('sha256', random_bytes(32)),
            'status'           => 'ACTIVE',
        ]);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$activeCommit->commit_uuid}/abort", [
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
        ])->assertStatus(409)
            ->assertJson(['error_code' => 'COMMIT_NOT_PENDING_FOR_ABORT']);
    }
}
