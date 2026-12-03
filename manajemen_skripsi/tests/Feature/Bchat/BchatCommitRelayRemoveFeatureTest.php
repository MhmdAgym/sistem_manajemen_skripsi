<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Events\BchatCommitPublished;
use App\Models\BchatCommit;
use App\Models\BchatCommitAck;
use App\Models\BchatDeviceEviction;
use App\Models\BchatKeyPackage;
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
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class BchatCommitRelayRemoveFeatureTest extends TestCase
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

    private function createDevice(User $user, string $name = 'Test Device', bool $trusted = true, string $status = 'ACTIVE'): array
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
            'status'                 => $status,
            'is_trusted'             => $trusted ? 1 : 0,
            'trusted_at'             => $trusted ? now() : null,
            'revoked_at'             => $status === 'REVOKED' ? now() : null,
            'revocation_reason'      => $status === 'REVOKED' ? 'TEST_REVOKED' : null,
        ]);

        return [
            'device'  => $device,
            'pubKey'  => $pubKey,
            'privKey' => $privKey,
        ];
    }

    private function setupActiveRoomContext(): array
    {
        $userMhs = User::factory()->create([
            'role'        => 'mahasiswa',
            'nomor_induk' => '21' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
        ]);
        $userDsn = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => '01' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
        ]);

        $mhs = Mahasiswa::create([
            'user_id'        => $userMhs->id,
            'NIM'            => $userMhs->nomor_induk,
            'nama_mahasiswa' => 'Mhs Remove Test ' . Str::random(4),
            'prodi'          => 'Informatika',
        ]);
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhs->id_mahasiswa,
            'judul'        => 'Judul Remove Commit Test ' . Str::random(5),
            'status_judul' => 'disetujui',
        ]);

        $dosen = Dosen::create([
            'user_id'    => $userDsn->id,
            'NIDN'       => $userDsn->nomor_induk,
            'nama_dosen' => 'Dosen Remove Test ' . Str::random(4),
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
            'current_sequence'        => 5,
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
            'current_sequence'   => 5,
            'created_by_user_id' => $userMhs->id,
            'activated_at'       => now()->subMinutes(10),
        ]);

        $devMhs = $this->createDevice($userMhs, 'Mhs Dev 4');
        $devChrome = $this->createDevice($userDsn, 'Dosen Chrome Dev 3');
        $devEdge = $this->createDevice($userDsn, 'Dosen Edge Dev 5 (Revoked)', true, 'REVOKED');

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

    private function signRemoveAck(array $ctx, array $signerDev, string $commitUuid, int $toEpoch, string $removedUuid): string
    {
        $canonical = BchatCommitRelayService::buildCanonicalAckPayload(
            commitType: 'REMOVE',
            roomUuid: $ctx['room']->room_uuid,
            sessionUuid: $ctx['session']->session_uuid,
            commitUuid: $commitUuid,
            signingDeviceUuid: $signerDev['device']->device_uuid,
            ackedEpoch: $toEpoch,
            removedDeviceUuid: $removedUuid,
            ackType: 'COMMIT_ACK'
        );

        return bin2hex(sodium_crypto_sign_detached($canonical, $signerDev['privKey']));
    }

    public function test_migration_schema_contains_remove_commit_and_eviction_tracking(): void
    {
        $this->assertTrue(Schema::hasColumns('bchat_commits', ['commit_type', 'removed_device_id', 'removed_leaf_index']));
        $this->assertTrue(Schema::hasTable('bchat_device_evictions'));
        $this->assertTrue(Schema::hasColumns('bchat_device_evictions', [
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
        ]));
    }

    /**
     * G.10: publishCommit REMOVE pada target REVOKED menghasilkan PENDING_ACKS tanpa menaikkan epoch & tanpa Welcome/KeyPackage.
     */
    public function test_g10_publish_remove_commit_enters_pending_acks_without_premature_epoch_advance(): void
    {
        Event::fake([BchatCommitPublished::class]);
        $ctx = $this->setupActiveRoomContext();
        Sanctum::actingAs($ctx['userMhs']);

        $commitUuid = (string) Str::uuid();
        $senderSig = $this->signRemoveAck(
            $ctx,
            $ctx['devMhs'],
            $commitUuid,
            2,
            $ctx['devEdge']['device']->device_uuid
        );

        $res = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'          => $ctx['devMhs']['device']->device_uuid,
            'commit_type'          => 'REMOVE',
            'commit_uuid'          => $commitUuid,
            'from_epoch'           => 1,
            'to_epoch'             => 2,
            'commit_wire_base64'   => base64_encode(random_bytes(72)),
            'removed_device_uuid'  => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'   => 2,
            'sender_ack_signature' => $senderSig,
        ]);

        $res->assertStatus(201)->assertJson([
            'success' => true,
            'data'    => [
                'commit_uuid'         => $commitUuid,
                'commit_type'         => 'REMOVE',
                'from_epoch'          => '1',
                'to_epoch'            => '2',
                'status'              => 'PENDING_ACKS',
                'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
                'removed_leaf_index'  => 2,
            ],
        ]);

        // Epoch TIDAK boleh maju prematur sebelum ACK dari sisa anggota lengkap
        $this->assertSame(1, (int) $ctx['room']->fresh()->current_epoch);
        $this->assertSame(0, BchatWelcomeChallenge::where('room_id', $ctx['room']->id)->count());

        $eviction = BchatDeviceEviction::where('room_id', $ctx['room']->id)
            ->where('target_device_id', $ctx['devEdge']['device']->id)
            ->first();
        $this->assertNotNull($eviction);
        $this->assertSame(BchatDeviceEviction::MODE_COMMIT_PENDING_ACKS, $eviction->resolution_mode);
        $this->assertSame(2, (int) $eviction->removed_leaf_index);

        Event::assertDispatched(BchatCommitPublished::class, function (BchatCommitPublished $event) use ($ctx, $commitUuid) {
            return $event->commitUuid === $commitUuid
                && $event->commitType === 'REMOVE'
                && $event->removedDeviceUuid === $ctx['devEdge']['device']->device_uuid;
        });
    }

    /**
     * G.11: publishCommit REMOVE menolak target ACTIVE (belum revoked), self-remove, non-member, dan field ADD tercampur.
     */
    public function test_g11_publish_remove_commit_rejects_active_target_self_nonmember_and_mixed_fields(): void
    {
        $ctx = $this->setupActiveRoomContext();
        Sanctum::actingAs($ctx['userMhs']);

        // 1. Target masih ACTIVE
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(48)),
            'removed_device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'removed_leaf_index'  => 1,
        ])->assertStatus(409)->assertJson(['error_code' => 'TARGET_DEVICE_NOT_REVOKED']);

        // 2. Self-remove
        $ctx['devMhs']['device']->update(['status' => 'ACTIVE', 'is_trusted' => 1]);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(48)),
            'removed_device_uuid' => $ctx['devMhs']['device']->device_uuid,
            'removed_leaf_index'  => 0,
        ])->assertStatus(422)->assertJson(['error_code' => 'CANNOT_REMOVE_SELF']);

        // 3. Target bukan anggota room
        $outsiderUser = User::factory()->create(['role' => 'mahasiswa']);
        $outsiderDev = $this->createDevice($outsiderUser, 'Outsider Revoked', false, 'REVOKED');
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(48)),
            'removed_device_uuid' => $outsiderDev['device']->device_uuid,
            'removed_leaf_index'  => 3,
        ])->assertStatus(403)->assertJson(['error_code' => 'REMOVED_DEVICE_NOT_ROOM_MEMBER']);

        // 4. Campur field ADD + REMOVE
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(48)),
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 2,
            'added_device_uuid'   => $ctx['devChrome']['device']->device_uuid,
            'welcome_wire_base64' => base64_encode(random_bytes(32)),
        ])->assertStatus(422)->assertJson(['error_code' => 'INVALID_REMOVE_COMMIT_FIELDS']);
    }

    /**
     * G.12 & G.13: Blokir saat PENDING_ACKS/PENDING session, serta idempotensi & conflict detection REMOVE Commit.
     */
    public function test_g12_g13_pending_block_idempotency_and_conflict_on_remove_commit(): void
    {
        $ctx = $this->setupActiveRoomContext();
        Sanctum::actingAs($ctx['userMhs']);

        $wire = base64_encode(random_bytes(64));
        $commitUuid = (string) Str::uuid();

        // Publish pertama
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'commit_uuid'         => $commitUuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => $wire,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 2,
        ])->assertStatus(201);

        // Idempotent replay dengan konteks sama
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'commit_uuid'         => $commitUuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => $wire,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 2,
        ])->assertStatus(200)->assertJson(['is_replayed' => true]);

        // Conflict: commit_hash sama tetapi leaf index / target berbeda
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'commit_uuid'         => $commitUuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => $wire,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 1,
        ])->assertStatus(409)->assertJson(['error_code' => 'COMMIT_CONFLICT']);

        // Pending transition lain ditolak
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 2,
        ])->assertStatus(409)->assertJson(['error_code' => 'TRANSITION_ALREADY_PENDING']);
    }

    /**
     * G.12b: publishCommit REMOVE ditolak ketika ada rotasi session berstatus PENDING.
     */
    public function test_g12b_publish_remove_commit_blocked_when_session_rotation_pending(): void
    {
        $ctx = $this->setupActiveRoomContext();
        BchatRoomSession::create([
            'session_uuid'       => (string) Str::uuid(),
            'room_id'            => $ctx['room']->id,
            'generation_number'  => 2,
            'status'             => 'PENDING',
            'group_id_hash'      => $ctx['room']->group_id_hash,
            'start_epoch'        => 1,
            'start_sequence'     => 6,
            'current_sequence'   => 5,
            'created_by_user_id' => $ctx['userMhs']->id,
        ]);

        Sanctum::actingAs($ctx['userMhs']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 2,
        ])->assertStatus(409)->assertJson(['error_code' => 'SESSION_ROTATION_PENDING']);
    }

    /**
     * G.14–G.17 & G.20: Domain-separated COMMIT_ACK_REMOVE, penolakan ACK oleh target dicabut / WELCOME_ACK, kuorum sisa device, & blokir double remove.
     */
    public function test_g14_g15_g16_g17_g20_remove_commit_ack_quorum_finalization_and_double_remove_guard(): void
    {
        $ctx = $this->setupActiveRoomContext();
        Sanctum::actingAs($ctx['userMhs']);

        $commitUuid = (string) Str::uuid();
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'commit_uuid'         => $commitUuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 2,
        ])->assertStatus(201);

        // G.16: WELCOME_ACK pada REMOVE commit wajib ditolak
        Sanctum::actingAs($ctx['userDsn']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/welcome-ack", [
            'device_uuid' => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch' => 2,
            'signature'   => bin2hex(random_bytes(64)),
        ])->assertStatus(422)->assertJson(['error_code' => 'INVALID_ACK_TYPE_FOR_REMOVE_COMMIT']);

        // G.15: Target yang dicabut dilarang mengirim COMMIT_ACK (controller + service guard)
        $revokedAckSig = $this->signRemoveAck($ctx, $ctx['devEdge'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devEdge']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $revokedAckSig,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removal_verified'    => true,
        ])->assertStatus(403);

        // G.14: Domain separation — signature format ADD ("COMMIT_ACK:...") harus ditolak untuk REMOVE Commit
        $wrongDomainPayload = BchatCommitRelayService::buildCanonicalAckPayload(
            commitType: 'ADD',
            roomUuid: $ctx['room']->room_uuid,
            sessionUuid: $ctx['session']->session_uuid,
            commitUuid: $commitUuid,
            signingDeviceUuid: $ctx['devChrome']['device']->device_uuid,
            ackedEpoch: 2
        );
        $wrongSig = bin2hex(sodium_crypto_sign_detached($wrongDomainPayload, $ctx['devChrome']['privKey']));
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $wrongSig,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removal_verified'    => true,
        ])->assertStatus(422)->assertJson(['error_code' => 'INVALID_COMMIT_ACK_SIGNATURE']);

        // G.14b: removal_verified = false wajib ditolak
        $chromeSig = $this->signRemoveAck($ctx, $ctx['devChrome'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $chromeSig,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removal_verified'    => false,
        ])->assertStatus(422)->assertJson(['error_code' => 'REMOVAL_NOT_VERIFIED']);

        // G.17: Chrome (satu-satunya anggota tersisa selain initiator) mengirim ACK valid -> epoch maju ke 2 & eviction final!
        $ackRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $chromeSig,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removal_verified'    => true,
        ]);
        $ackRes->assertStatus(200)->assertJson([
            'success'     => true,
            'status'      => 'ACTIVE',
            'is_complete' => true,
        ]);

        $this->assertSame(2, (int) $ctx['room']->fresh()->current_epoch);
        $commit = BchatCommit::where('commit_uuid', $commitUuid)->firstOrFail();
        $this->assertSame('ACTIVE', $commit->status);
        $this->assertNotNull($commit->transition_completed_at);

        $eviction = BchatDeviceEviction::where('room_id', $ctx['room']->id)
            ->where('target_device_id', $ctx['devEdge']['device']->id)
            ->firstOrFail();
        $this->assertSame(BchatDeviceEviction::MODE_EVICTED_BY_REMOVE_COMMIT, $eviction->resolution_mode);
        $this->assertNotNull($eviction->resolved_at);

        // G.20: Double-removal pada target yang sama ditolak 409
        Sanctum::actingAs($ctx['userMhs']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'from_epoch'          => 2,
            'to_epoch'            => 3,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 2,
        ])->assertStatus(409)->assertJson(['error_code' => 'DEVICE_ALREADY_REMOVED']);
    }

    /**
     * G.18 & G.19: Two-phase gate memblokir pesan & upload saat PENDING_ACKS, mengizinkan setelah selesai, serta menolak target device revoked pada operational endpoints.
     */
    public function test_g18_g19_two_phase_gate_blocks_writes_during_remove_pending_and_blocks_revoked_device(): void
    {
        $ctx = $this->setupActiveRoomContext();
        Sanctum::actingAs($ctx['userMhs']);

        $commitUuid = (string) Str::uuid();
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
            'commit_type'         => 'REMOVE',
            'commit_uuid'         => $commitUuid,
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'  => 2,
        ])->assertStatus(201);

        $rawCipher = 'blocked-during-pending-remove';
        // Pesan diblokir 409 selama PENDING_ACKS
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($rawCipher),
            'payload_hash_sha256' => hash('sha256', $rawCipher),
            'client_sent_at'      => now()->toIso8601String(),
        ], ['X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid])
            ->assertStatus(409)
            ->assertJson(['error_code' => 'ROOM_TRANSITIONING_EPOCH']);

        // Upload lampiran diblokir 409 selama PENDING_ACKS
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/attachments/upload-session", [
            'message_uuid'     => (string) Str::uuid(),
            'attachment_uuid'  => (string) Str::uuid(),
            'plaintext_bytes'  => 1000,
            'ciphertext_bytes' => 1028,
            'total_chunks'     => 1,
            'file_hash_sha256' => hash('sha256', 'file'),
        ], ['X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid])
            ->assertStatus(409)
            ->assertJson(['error_code' => 'ROOM_TRANSITIONING_EPOCH']);

        // Read histori tetap diizinkan untuk device aktif tepercaya
        $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid,
        ])->assertStatus(200);

        // G.19: Revoked target device ditolak membaca maupun mengirim pesan (403)
        Sanctum::actingAs($ctx['userDsn']);
        $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'X-Bchat-Device-Uuid' => $ctx['devEdge']['device']->device_uuid,
        ])->assertStatus(403);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($rawCipher),
            'payload_hash_sha256' => hash('sha256', $rawCipher),
            'client_sent_at'      => now()->toIso8601String(),
        ], ['X-Bchat-Device-Uuid' => $ctx['devEdge']['device']->device_uuid])
            ->assertStatus(403);

        // Chrome ACK -> finalizes epoch=2, membuka kembali penulisan pada epoch 2
        $chromeSig = $this->signRemoveAck($ctx, $ctx['devChrome'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $chromeSig,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removal_verified'    => true,
        ])->assertStatus(200);

        $rawCipherOk = 'allowed-at-epoch-2';
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 2,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($rawCipherOk),
            'payload_hash_sha256' => hash('sha256', $rawCipherOk),
            'client_sent_at'      => now()->toIso8601String(),
        ], ['X-Bchat-Device-Uuid' => $ctx['devChrome']['device']->device_uuid])
            ->assertStatus(201);
    }
}

