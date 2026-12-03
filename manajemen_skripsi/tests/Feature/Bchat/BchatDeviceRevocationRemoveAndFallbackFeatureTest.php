<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Models\BchatCommit;
use App\Models\BchatDeviceEviction;
use App\Models\BchatKeyPackage;
use App\Models\BchatMessage;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatUserDevice;
use App\Models\BchatWelcomeChallenge;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\User;
use App\Services\BchatCommitRelayService;
use App\Services\BchatPopVerificationService;
use App\Services\BchatWelcomeAckVerificationService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class BchatDeviceRevocationRemoveAndFallbackFeatureTest extends TestCase
{
    use DatabaseTransactions;

    protected function setUp(): void
    {
        parent::setUp();

        $this->assertSame(
            'manajemen_skripsi_test',
            DB::connection()->getDatabaseName(),
            'CRITICAL SECURITY: Test suite B-CHAT HANYA boleh berjalan pada database manajemen_skripsi_test.'
        );
    }

    private function createDevice(User $user, string $name = 'Device', bool $trusted = true, ?\Carbon\Carbon $createdAt = null): array
    {
        $keyPair = sodium_crypto_sign_keypair();
        $pubKey = sodium_crypto_sign_publickey($keyPair);
        $privKey = sodium_crypto_sign_secretkey($keyPair);

        $device = BchatUserDevice::create([
            'user_id'                => $user->id,
            'device_uuid'            => (string) Str::uuid(),
            'device_name'            => $name,
            'public_key'             => bin2hex($pubKey),
            'public_key_fingerprint' => hash('sha256', $pubKey),
            'status'                 => 'ACTIVE',
            'is_trusted'             => $trusted ? 1 : 0,
            'trusted_at'             => $trusted ? ($createdAt ?? now()) : null,
        ]);

        if ($createdAt !== null) {
            $device->created_at = $createdAt;
            $device->save();
        }

        return [
            'device'  => $device->fresh(),
            'pubKey'  => $pubKey,
            'privKey' => $privKey,
        ];
    }

    private function createKeyPackage(User $user, BchatUserDevice $device): BchatKeyPackage
    {
        return BchatKeyPackage::create([
            'key_package_uuid' => (string) Str::uuid(),
            'user_id'          => $user->id,
            'device_id'        => $device->id,
            'key_package_hash' => hash('sha256', Str::random(32)),
            'key_package_data' => base64_encode(random_bytes(64)),
            'cipher_suite'     => 1,
            'init_key'         => bin2hex(random_bytes(32)),
            'leaf_node'        => 'leaf_node_stub',
            'is_consumed'      => false,
            'consumed_at'      => null,
            'expires_at'       => now()->addDays(7),
        ]);
    }

    private function setupActiveRoom(int $epoch = 1, int $seq = 3, ?\Carbon\Carbon $activatedAt = null): array
    {
        $passwordHash = Hash::make('RahasiaBchat123!');
        $userMhs = User::factory()->create([
            'role'        => 'mahasiswa',
            'nomor_induk' => '21' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
            'password'    => $passwordHash,
        ]);
        $mhs = Mahasiswa::create([
            'user_id'        => $userMhs->id,
            'NIM'            => $userMhs->nomor_induk,
            'nama_mahasiswa' => 'Mhs Fallback Test ' . Str::random(4),
            'prodi'          => 'Informatika',
        ]);
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhs->id_mahasiswa,
            'judul'        => 'Judul Uji Fallback P0-B ' . Str::random(5),
            'status_judul' => 'disetujui',
        ]);

        $userDsn = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => '01' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
            'password'    => $passwordHash,
        ]);
        $dosen = Dosen::create([
            'user_id'    => $userDsn->id,
            'NIDN'       => $userDsn->nomor_induk,
            'nama_dosen' => 'Dosen Fallback Test ' . Str::random(4),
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
            'current_epoch'           => $epoch,
            'current_sequence'        => $seq,
            'group_id_hash'           => hash('sha256', Str::random(32)),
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
            'current_sequence'   => $seq,
            'created_by_user_id' => $userMhs->id,
            'activated_at'       => $activatedAt ?? now()->subMinutes(10),
        ]);

        for ($s = 1; $s <= $seq; $s++) {
            BchatMessage::create([
                'room_id'             => $room->id,
                'session_id'          => $session->id,
                'server_sequence'     => $s,
                'message_uuid'        => (string) Str::uuid(),
                'sender_id'           => $userMhs->id,
                'epoch'               => 1,
                'generation'          => 0,
                'content_type'        => 1,
                'ciphertext_payload'  => base64_encode("hist_{$s}"),
                'payload_hash_sha256' => hash('sha256', "hist_{$s}"),
                'client_sent_at'      => now()->subMinutes(5),
            ]);
        }

        return [
            'room'    => $room,
            'session' => $session,
            'userMhs' => $userMhs,
            'userDsn' => $userDsn,
            'dosen'   => $dosen,
            'skripsi' => $skripsi,
        ];
    }

    private function revokeViaEndpoint(User $user, string $deviceUuid, string $reason = 'USER_REVOCATION'): \Illuminate\Testing\TestResponse
    {
        Sanctum::actingAs($user);
        $stepUp = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $deviceUuid,
        ]);
        $stepUp->assertStatus(200);

        return $this->postJson("/api/bchat/devices/{$deviceUuid}/revoke", [
            'step_up_token' => (string) $stepUp->json('data.step_up_token'),
            'reason'        => $reason,
        ]);
    }

    private function sendMessageRequest(BchatRoom $room, array $dev, int $epoch, string $tag): \Illuminate\Testing\TestResponse
    {
        $raw = "msg_{$tag}";

        return $this->postJson("/api/bchat/rooms/{$room->room_uuid}/messages", [
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => $epoch,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($raw),
            'payload_hash_sha256' => hash('sha256', $raw),
            'client_sent_at'      => now()->toIso8601String(),
        ], ['X-Bchat-Device-Uuid' => $dev['device']->device_uuid]);
    }

    private function completeSessionRotationViaHttp(array $ctx, array $initDev, array $recipDev, User $recipUser): string
    {
        Sanctum::actingAs($ctx['userMhs']);
        $nextRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/sessions/next", [
            'group_id_hash' => $ctx['room']->group_id_hash,
        ], ['X-Bchat-Device-Uuid' => $initDev['device']->device_uuid]);
        $nextRes->assertStatus(201);
        $session2Uuid = (string) $nextRes->json('data.session_uuid');

        $kpRecip = $this->createKeyPackage($recipUser, $recipDev['device']);
        $pubRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/sessions/{$session2Uuid}/welcome", [
            'recipient_device_uuid' => $recipDev['device']->device_uuid,
            'key_package_hash'      => $kpRecip->key_package_hash,
            'group_id_hash'         => hash('sha256', 'gen_next_' . $session2Uuid),
            'welcome_message'       => base64_encode(random_bytes(64)),
        ], ['X-Bchat-Device-Uuid' => $initDev['device']->device_uuid]);
        $pubRes->assertStatus(200);

        Sanctum::actingAs($recipUser);
        $chalRes = $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/sessions/{$session2Uuid}/welcome-challenge", [
            'X-Bchat-Device-Uuid' => $recipDev['device']->device_uuid,
        ]);
        $chalRes->assertStatus(200);
        $chalData = $chalRes->json('data');

        $ackPayload = BchatWelcomeAckVerificationService::buildPayload(
            roomUuid: $ctx['room']->room_uuid,
            recipientUserId: (int) $recipUser->id,
            welcomeOperationUuid: (string) $chalData['welcome_operation_uuid'],
            challengeUuid: (string) $chalData['challenge_uuid'],
            challengeGeneration: (int) $chalData['challenge_generation'],
            groupIdHashHexOrBin: (string) $chalData['group_id_hash'],
            epoch: 1,
            challengeNonceHexOrBin: (string) $chalData['challenge_nonce']
        );
        $ackSig = base64_encode(sodium_crypto_sign_detached($ackPayload, $recipDev['privKey']));

        $ackRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/sessions/{$session2Uuid}/ack", [
            'challenge_uuid' => (string) $chalData['challenge_uuid'],
            'signature'      => $ackSig,
        ], ['X-Bchat-Device-Uuid' => $recipDev['device']->device_uuid]);
        $ackRes->assertStatus(200);

        return $session2Uuid;
    }

    /**
     * G.21 & G.22: revokeDevice() pada device key-holder menghasilkan PENDING_REMOVE_COMMIT, memblokir message/upload & ADD Commit,
     * mempertahankan read history, dan kembali normal setelah Remove Commit + ACK selesai.
     */
    public function test_g21_g22_revoke_creates_pending_remove_commit_blocks_writes_and_resolves_after_remove_commit(): void
    {
        $ctx = $this->setupActiveRoom(1, 3, now()->subMinutes(10));
        $devMhs = $this->createDevice($ctx['userMhs'], 'Mhs Primary', true, now()->subMinutes(15));
        $devDsn1 = $this->createDevice($ctx['userDsn'], 'Dosen Chrome', true, now()->subMinutes(15));
        $devDsn2 = $this->createDevice($ctx['userDsn'], 'Dosen Edge', true, now()->subMinutes(15));

        $revokeRes = $this->revokeViaEndpoint($ctx['userDsn'], $devDsn2['device']->device_uuid);
        $revokeRes->assertStatus(200)->assertJsonCount(1, 'data.evictions');
        $this->assertSame(
            BchatDeviceEviction::MODE_PENDING_REMOVE_COMMIT,
            $revokeRes->json('data.evictions.0.resolution_mode')
        );

        // Room detail mengekspos pending_evictions & eviction_gate
        Sanctum::actingAs($ctx['userMhs']);
        $detailRes = $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}", [
            'X-Bchat-Device-Uuid' => $devMhs['device']->device_uuid,
        ]);
        $detailRes->assertStatus(200)->assertJson([
            'data' => [
                'eviction_gate' => [
                    'has_blocking_eviction'      => true,
                    'blocking_mode'              => BchatDeviceEviction::MODE_PENDING_REMOVE_COMMIT,
                    'fallback_required'          => false,
                    'requires_device_onboarding' => false,
                ],
            ],
        ]);

        // Message & attachment upload diblokir selama eviction unresolved, READ history tetap jalan
        $this->sendMessageRequest($ctx['room'], $devMhs, 1, 'blocked_eviction')
            ->assertStatus(409)
            ->assertJson(['error_code' => 'ROOM_TRANSITIONING_EVICTION']);

        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/attachments/upload-session", [
            'message_uuid'     => (string) Str::uuid(),
            'attachment_uuid'  => (string) Str::uuid(),
            'plaintext_bytes'  => 500,
            'ciphertext_bytes' => 528,
            'total_chunks'     => 1,
            'file_hash_sha256' => hash('sha256', 'att'),
        ], ['X-Bchat-Device-Uuid' => $devMhs['device']->device_uuid])
            ->assertStatus(409)
            ->assertJson(['error_code' => 'ROOM_TRANSITIONING_EVICTION']);

        $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'X-Bchat-Device-Uuid' => $devMhs['device']->device_uuid,
        ])->assertStatus(200)->assertJsonCount(3, 'data');

        // ADD Commit juga diblokir sebelum perangkat dicabut dieviksi
        $devMhs2 = $this->createDevice($ctx['userMhs'], 'Mhs Second');
        $kpMhs2 = $this->createKeyPackage($ctx['userMhs'], $devMhs2['device']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $devMhs['device']->device_uuid,
            'commit_type'         => 'ADD',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $devMhs2['device']->device_uuid,
            'key_package_hash'    => $kpMhs2->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ])->assertStatus(409)->assertJson(['error_code' => 'EVICTION_PENDING_BEFORE_ADD']);

        // G.22: Selesaikan Remove Commit -> eviksi final & chat terbuka lagi
        $commitUuid = (string) Str::uuid();
        $senderCanonical = BchatCommitRelayService::buildCanonicalAckPayload(
            commitType: 'REMOVE',
            roomUuid: $ctx['room']->room_uuid,
            sessionUuid: $ctx['session']->session_uuid,
            commitUuid: $commitUuid,
            signingDeviceUuid: $devMhs['device']->device_uuid,
            ackedEpoch: 2,
            removedDeviceUuid: $devDsn2['device']->device_uuid
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'          => $devMhs['device']->device_uuid,
            'commit_type'          => 'REMOVE',
            'commit_uuid'          => $commitUuid,
            'from_epoch'           => 1,
            'to_epoch'             => 2,
            'commit_wire_base64'   => base64_encode(random_bytes(64)),
            'removed_device_uuid'  => $devDsn2['device']->device_uuid,
            'removed_leaf_index'   => 2,
            'sender_ack_signature' => bin2hex(sodium_crypto_sign_detached($senderCanonical, $devMhs['privKey'])),
        ])->assertStatus(201);

        Sanctum::actingAs($ctx['userDsn']);
        $peerCanonical = BchatCommitRelayService::buildCanonicalAckPayload(
            commitType: 'REMOVE',
            roomUuid: $ctx['room']->room_uuid,
            sessionUuid: $ctx['session']->session_uuid,
            commitUuid: $commitUuid,
            signingDeviceUuid: $devDsn1['device']->device_uuid,
            ackedEpoch: 2,
            removedDeviceUuid: $devDsn2['device']->device_uuid
        );
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $devDsn1['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => bin2hex(sodium_crypto_sign_detached($peerCanonical, $devDsn1['privKey'])),
            'removed_device_uuid' => $devDsn2['device']->device_uuid,
            'removal_verified'    => true,
        ])->assertStatus(200)->assertJson(['is_complete' => true]);

        Sanctum::actingAs($ctx['userMhs']);
        $this->sendMessageRequest($ctx['room'], $devMhs, 2, 'after_remove_ok')->assertStatus(201);
    }

    /**
     * G.23: Fallback rotasi session untuk legacy state tanpa 0xff01 menjaga riwayat & membuka sesi generasi baru.
     */
    public function test_g23_fallback_session_rotation_resolves_eviction_and_preserves_history(): void
    {
        $ctx = $this->setupActiveRoom(1, 3, now()->subMinutes(10));
        $devMhs = $this->createDevice($ctx['userMhs'], 'Mhs Primary', true, now()->subMinutes(15));
        $devDsn1 = $this->createDevice($ctx['userDsn'], 'Dosen Chrome', true, now()->subMinutes(15));
        $devDsn2 = $this->createDevice($ctx['userDsn'], 'Dosen Legacy Edge', true, now()->subMinutes(15));

        $revokeRes = $this->revokeViaEndpoint($ctx['userDsn'], $devDsn2['device']->device_uuid);
        $revokeRes->assertStatus(200);
        $evictionUuid = (string) $revokeRes->json('data.evictions.0.eviction_uuid');

        Sanctum::actingAs($ctx['userMhs']);
        $fallbackRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/evictions/{$evictionUuid}/fallback-session", [
            'device_uuid' => $devMhs['device']->device_uuid,
            'reason'      => 'LEAF_EXTENSION_UNAVAILABLE',
        ], ['X-Bchat-Device-Uuid' => $devMhs['device']->device_uuid]);
        $fallbackRes->assertStatus(200)->assertJson([
            'data' => [
                'eviction_uuid'   => $evictionUuid,
                'resolution_mode' => BchatDeviceEviction::MODE_FALLBACK_SESSION_REQUIRED,
                'fallback_reason' => 'LEAF_EXTENSION_UNAVAILABLE',
            ],
        ]);

        // Message masih diblokir sebelum rotasi selesai
        $this->sendMessageRequest($ctx['room'], $devMhs, 1, 'blocked_fallback')
            ->assertStatus(409)
            ->assertJson(['error_code' => 'ROOM_REQUIRES_SESSION_ROTATION']);

        // Mahasiswa + Dosen Chrome menyelesaikan rotasi sesi generasi 2
        $session2Uuid = $this->completeSessionRotationViaHttp($ctx, $devMhs, $devDsn1, $ctx['userDsn']);

        // Sesi 1 diarsipkan, Sesi 2 aktif, eviction berstatus SUPERSEDED_BY_NEW_SESSION, pesan lama utuh!
        $this->assertSame('ARCHIVED', $ctx['session']->fresh()->status);
        $evictionFresh = BchatDeviceEviction::where('eviction_uuid', $evictionUuid)->firstOrFail();
        $this->assertSame(BchatDeviceEviction::MODE_SUPERSEDED_BY_NEW_SESSION, $evictionFresh->resolution_mode);
        $this->assertNotNull($evictionFresh->fallback_session_id);
        $this->assertSame(3, BchatMessage::where('room_id', $ctx['room']->id)->where('session_id', $ctx['session']->id)->count());

        Sanctum::actingAs($ctx['userMhs']);
        $newMsgRes = $this->sendMessageRequest($ctx['room'], $devMhs, 1, 'gen2_msg');
        $newMsgRes->assertStatus(201);
        $this->assertSame(4, (int) $newMsgRes->json('data.server_sequence'));
        $this->assertSame($session2Uuid, $newMsgRes->json('data.session_uuid'));
    }

    /**
     * G.24: Guard konkurensi menolak rotasi session maupun fallback transition ketika masih ada PENDING_ACKS commit.
     */
    public function test_g24_blocks_session_rotation_and_fallback_when_commit_is_pending_acks(): void
    {
        $ctx = $this->setupActiveRoom(1, 2, now()->subMinutes(10));
        $devMhs = $this->createDevice($ctx['userMhs'], 'Mhs Primary', true, now()->subMinutes(15));
        $devDsn1 = $this->createDevice($ctx['userDsn'], 'Dosen Chrome', true, now()->subMinutes(15));
        $devDsn2 = $this->createDevice($ctx['userDsn'], 'Dosen Edge', true, now()->subMinutes(15));

        $revokeRes = $this->revokeViaEndpoint($ctx['userDsn'], $devDsn2['device']->device_uuid);
        $revokeRes->assertStatus(200);
        $evictionUuid = (string) $revokeRes->json('data.evictions.0.eviction_uuid');

        Sanctum::actingAs($ctx['userMhs']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $devMhs['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'removed_device_uuid' => $devDsn2['device']->device_uuid,
            'removed_leaf_index'  => 2,
        ])->assertStatus(201);

        // createNextSession ditolak 409 saat PENDING_ACKS aktif
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/sessions/next", [
            'group_id_hash' => $ctx['room']->group_id_hash,
        ], ['X-Bchat-Device-Uuid' => $devMhs['device']->device_uuid])
            ->assertStatus(409)
            ->assertJson(['error_code' => 'TRANSITION_ALREADY_PENDING']);

        // markEvictionFallback juga ditolak 409 saat PENDING_ACKS aktif
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/evictions/{$evictionUuid}/fallback-session", [
            'device_uuid' => $devMhs['device']->device_uuid,
        ], ['X-Bchat-Device-Uuid' => $devMhs['device']->device_uuid])
            ->assertStatus(409)
            ->assertJson(['error_code' => 'TRANSITION_ALREADY_PENDING']);
    }

    /**
     * G.25: Pencabutan perangkat tepercaya terakhir pengguna memaksa REQUIRES_DEVICE_ONBOARDING (menolak Remove Commit) lalu selesai setelah onboarding & rotasi session.
     */
    public function test_g25_last_trusted_device_revoked_requires_onboarding_then_resolves_after_new_device_session_rotation(): void
    {
        $ctx = $this->setupActiveRoom(1, 2, now()->subMinutes(10));
        $devMhs = $this->createDevice($ctx['userMhs'], 'Mhs Primary', true, now()->subMinutes(15));
        $devDsnOnly = $this->createDevice($ctx['userDsn'], 'Dosen Only Device', true, now()->subMinutes(15));

        $revokeRes = $this->revokeViaEndpoint($ctx['userDsn'], $devDsnOnly['device']->device_uuid);
        $revokeRes->assertStatus(200);
        $this->assertSame(
            BchatDeviceEviction::MODE_REQUIRES_DEVICE_ONBOARDING,
            $revokeRes->json('data.evictions.0.resolution_mode')
        );

        // Mahasiswa dilarang menerbitkan Remove Commit ketika mitra kehilangan perangkat terakhirnya
        Sanctum::actingAs($ctx['userMhs']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $devMhs['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'removed_device_uuid' => $devDsnOnly['device']->device_uuid,
            'removed_leaf_index'  => 1,
        ])->assertStatus(409)->assertJson(['error_code' => 'REQUIRES_DEVICE_ONBOARDING']);

        // Kirim pesan ditolak dengan kode ROOM_REQUIRES_DEVICE_ONBOARDING
        $this->sendMessageRequest($ctx['room'], $devMhs, 1, 'blocked_onboarding')
            ->assertStatus(409)
            ->assertJson(['error_code' => 'ROOM_REQUIRES_DEVICE_ONBOARDING']);

        // Dosen mendaftarkan perangkat baru (terpercaya) -> rotasi sesi -> ruang kembali aktif
        $devDsnNew = $this->createDevice($ctx['userDsn'], 'Dosen New Trusted Device', true, now());
        $this->completeSessionRotationViaHttp($ctx, $devMhs, $devDsnNew, $ctx['userDsn']);

        Sanctum::actingAs($ctx['userMhs']);
        $this->sendMessageRequest($ctx['room'], $devMhs, 1, 'after_onboarding')->assertStatus(201);
    }

    /**
     * G.26: Managed device replacement tetap diblokir (409 MANAGED_REPLACEMENT_BLOCKED_ACTIVE_ROOM) ketika ada ruang ACTIVE.
     */
    public function test_g26_managed_replacement_remains_blocked_on_active_room(): void
    {
        $ctx = $this->setupActiveRoom(1, 1, now()->subMinutes(10));
        $devMhs = $this->createDevice($ctx['userMhs'], 'Mhs Active', true, now()->subMinutes(15));
        $this->createDevice($ctx['userDsn'], 'Dosen Active', true, now()->subMinutes(15));

        Sanctum::actingAs($ctx['userMhs']);

        $newKp = sodium_crypto_sign_keypair();
        $pubKey = sodium_crypto_sign_publickey($newKp);
        $privKey = sodium_crypto_sign_secretkey($newKp);
        $newUuid = (string) Str::uuid();

        $stepUpRes = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $newUuid,
        ])->assertStatus(200);

        $nonceRes = $this->postJson('/api/bchat/devices/registration-nonce', [
            'step_up_token' => (string) $stepUpRes->json('data.step_up_token'),
            'device_uuid'   => $newUuid,
            'public_key'    => bin2hex($pubKey),
        ]);
        $nonceRes->assertStatus(200);
        $nonceData = $nonceRes->json('data');

        $popPayload = BchatPopVerificationService::buildPayload(
            userId: (int) $ctx['userMhs']->id,
            deviceUuid: $newUuid,
            nonceHexOrBin: (string) $nonceData['registration_nonce'],
            issuedAt: (int) $nonceData['issued_at'],
            publicKeyHexOrBin: bin2hex($pubKey)
        );
        $popSig = sodium_crypto_sign_detached($popPayload, $privKey);

        $this->postJson('/api/bchat/devices/register', [
            'nonce_uuid'                  => $nonceData['nonce_uuid'],
            'pop_payload'                 => bin2hex($popPayload),
            'pop_signature'               => bin2hex($popSig),
            'device_name'                 => 'Replacement Blocked',
            'registration_mode'           => 'MANAGED_REPLACEMENT',
            'confirm_replacement'         => true,
            'expected_active_device_uuid' => $devMhs['device']->device_uuid,
        ])->assertStatus(409)->assertJson(['error_code' => 'MANAGED_REPLACEMENT_BLOCKED_ACTIVE_ROOM']);
    }

    /**
     * G.27 & G.28: Revoking device tanpa kunci sesi tidak membuat eviksi memblokir, dan room ARCHIVED_READONLY tidak tersentuh.
     */
    public function test_g27_g28_non_keyholding_device_no_eviction_and_archived_readonly_room_untouched(): void
    {
        // Room 1 ACTIVE: devDsnTrusted dibuat sebelum session.activated_at; devDsnLate dibuat SETELAH session.activated_at & belum pernah ikut commit
        $ctx = $this->setupActiveRoom(1, 2, now()->subMinutes(30));
        $devMhs = $this->createDevice($ctx['userMhs'], 'Mhs Active', true, now()->subMinutes(35));
        $devDsnTrusted = $this->createDevice($ctx['userDsn'], 'Dosen Trusted', true, now()->subMinutes(35));
        $devDsnLate = $this->createDevice($ctx['userDsn'], 'Dosen Late NeverJoined', true, now());

        // Room 2 ARCHIVED_READONLY milik dosen yang sama (skripsi terpisah agar memenuhi chk_penugasan_tahap_sk_bifurcation)
        $userMhs2 = User::factory()->create([
            'role'        => 'mahasiswa',
            'nomor_induk' => '21' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
            'password'    => Hash::make('RahasiaBchat123!'),
        ]);
        $mhs2 = Mahasiswa::create([
            'user_id'        => $userMhs2->id,
            'NIM'            => $userMhs2->nomor_induk,
            'nama_mahasiswa' => 'Mhs Archived Test ' . Str::random(4),
            'prodi'          => 'Informatika',
        ]);
        $skripsi2 = Skripsi::create([
            'id_mahasiswa' => $mhs2->id_mahasiswa,
            'judul'        => 'Judul Uji Archived P0-B ' . Str::random(5),
            'status_judul' => 'disetujui',
        ]);
        $penugasan2 = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsi2->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $ctx['dosen']->id_dosen,
            'status_penugasan' => 'DIGANTI',
            'tanggal_mulai'    => now()->subDays(3)->toDateString(),
        ]);
        $archivedRoom = BchatRoom::create([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $penugasan2->id,
            'tahap'                   => 'proposal',
            'pembimbing_ke'           => 1,
            'status'                  => 'ARCHIVED_READONLY',
            'current_epoch'           => 2,
            'current_sequence'        => 10,
        ]);
        BchatRoomMember::create([
            'room_id'   => $archivedRoom->id,
            'user_id'   => $userMhs2->id,
            'role'      => 'mahasiswa',
            'is_active' => true,
        ]);
        BchatRoomMember::create([
            'room_id'   => $archivedRoom->id,
            'user_id'   => $ctx['userDsn']->id,
            'role'      => 'dosen_pembimbing',
            'is_active' => true,
        ]);
        BchatRoomSession::create([
            'session_uuid'      => (string) Str::uuid(),
            'room_id'           => $archivedRoom->id,
            'generation_number' => 1,
            'status'            => 'ACTIVE',
            'start_epoch'       => 1,
            'start_sequence'    => 1,
            'current_sequence'  => 10,
            'activated_at'      => now()->subDays(2),
        ]);

        // Revoke devDsnLate -> tidak membuat eviction pada Room 1 (non key-holder) maupun Archived Room
        $resLate = $this->revokeViaEndpoint($ctx['userDsn'], $devDsnLate['device']->device_uuid);
        $resLate->assertStatus(200)->assertJsonCount(0, 'data.evictions');
        $this->assertSame(0, BchatDeviceEviction::where('room_id', $ctx['room']->id)->count());
        $this->assertSame(0, BchatDeviceEviction::where('room_id', $archivedRoom->id)->count());

        // Sekarang revoke devDsnTrusted -> membuat eviction HANYA untuk Room 1 ACTIVE, tetap TIDAK menyentuh Archived Room
        $resTrusted = $this->revokeViaEndpoint($ctx['userDsn'], $devDsnTrusted['device']->device_uuid);
        $resTrusted->assertStatus(200)->assertJsonCount(1, 'data.evictions');
        $this->assertSame(1, BchatDeviceEviction::where('room_id', $ctx['room']->id)->count());
        $this->assertSame(0, BchatDeviceEviction::where('room_id', $archivedRoom->id)->count());
        $this->assertSame('ARCHIVED_READONLY', $archivedRoom->fresh()->status);
    }
}

