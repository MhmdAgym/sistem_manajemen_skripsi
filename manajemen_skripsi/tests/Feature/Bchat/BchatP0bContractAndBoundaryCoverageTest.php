<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Exceptions\BchatCommitRelayException;
use App\Models\BchatCommit;
use App\Models\BchatCommitAck;
use App\Models\BchatDeviceEviction;
use App\Models\BchatKeyPackage;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatUserDevice;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\User;
use App\Services\BchatCommitRelayService;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Gate 1.3 targeted contract, boundary, and transition coverage for P0-B / migration 000029.
 */
class BchatP0bContractAndBoundaryCoverageTest extends TestCase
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

    private function createDevice(
        User $user,
        string $name,
        bool $trusted = true,
        string $status = 'ACTIVE',
        ?Carbon $createdAt = null
    ): array {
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
            'trusted_at'             => $trusted ? ($createdAt ?? now()) : null,
            'revoked_at'             => $status === 'REVOKED' ? now() : null,
            'revocation_reason'      => $status === 'REVOKED' ? 'TEST_REVOKED' : null,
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

    /**
     * Builds an active B-CHAT room with optional extra trusted active member device for quorum checks.
     */
    private function setupActiveRoomContext(bool $withExtraMhsDevice = false, bool $edgeStartsActive = false): array
    {
        $devTime = now()->subMinutes(15);
        $userMhs = User::factory()->create([
            'role'        => 'mahasiswa',
            'nomor_induk' => '21' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
            'password'    => Hash::make('RahasiaBchat123!'),
        ]);
        $userDsn = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => '01' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
            'password'    => Hash::make('RahasiaBchat123!'),
        ]);

        $mhs = Mahasiswa::create([
            'user_id'        => $userMhs->id,
            'NIM'            => $userMhs->nomor_induk,
            'nama_mahasiswa' => 'Mhs Contract Test ' . Str::random(4),
            'prodi'          => 'Informatika',
        ]);
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhs->id_mahasiswa,
            'judul'        => 'Judul Contract P0-B ' . Str::random(5),
            'status_judul' => 'disetujui',
        ]);
        $dosen = Dosen::create([
            'user_id'    => $userDsn->id,
            'NIDN'       => $userDsn->nomor_induk,
            'nama_dosen' => 'Dosen Contract Test ' . Str::random(4),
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

        $devMhs = $this->createDevice($userMhs, 'Mhs Primary', true, 'ACTIVE', $devTime);
        $devMhsExtra = $withExtraMhsDevice
            ? $this->createDevice($userMhs, 'Mhs Secondary', true, 'ACTIVE', $devTime)
            : null;
        $devChrome = $this->createDevice($userDsn, 'Dosen Chrome', true, 'ACTIVE', $devTime);
        $devEdge = $this->createDevice(
            $userDsn,
            'Dosen Edge Target',
            true,
            $edgeStartsActive ? 'ACTIVE' : 'REVOKED',
            $devTime
        );

        return [
            'room'        => $room,
            'session'     => $session,
            'userMhs'     => $userMhs,
            'userDsn'     => $userDsn,
            'devMhs'      => $devMhs,
            'devMhsExtra' => $devMhsExtra,
            'devChrome'   => $devChrome,
            'devEdge'     => $devEdge,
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

    private function publishRemoveCommitViaHttp(array $ctx, mixed $leafIndex = 2): \Illuminate\Testing\TestResponse
    {
        Sanctum::actingAs($ctx['userMhs']);
        $commitUuid = (string) Str::uuid();
        $sig = $this->signRemoveAck($ctx, $ctx['devMhs'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);

        return $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits", [
            'device_uuid'          => $ctx['devMhs']['device']->device_uuid,
            'commit_type'          => 'REMOVE',
            'commit_uuid'          => $commitUuid,
            'from_epoch'           => 1,
            'to_epoch'             => 2,
            'commit_wire_base64'   => base64_encode(random_bytes(64)),
            'removed_device_uuid'  => $ctx['devEdge']['device']->device_uuid,
            'removed_leaf_index'   => $leafIndex,
            'sender_ack_signature' => $sig,
        ]);
    }

    /**
     * A.1 & A.2: REMOVE ACK without removal_verified or with removal_verified=null obeys Ed25519 domain binding & full quorum without bypass.
     *
     * @return void
     */
    public function test_remove_ack_contract_omitted_and_null_removal_verified_still_enforce_full_quorum(): void
    {
        foreach ([false, true] as $sendExplicitNull) {
            $ctx = $this->setupActiveRoomContext(withExtraMhsDevice: true);
            $pubRes = $this->publishRemoveCommitViaHttp($ctx, 2);
            $pubRes->assertStatus(201);
            $commitUuid = (string) $pubRes->json('data.commit_uuid');
            $commit = BchatCommit::where('commit_uuid', $commitUuid)->firstOrFail();

            Sanctum::actingAs($ctx['userDsn']);
            $chromeSig = $this->signRemoveAck($ctx, $ctx['devChrome'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);
            $payload = [
                'device_uuid'         => $ctx['devChrome']['device']->device_uuid,
                'acked_epoch'         => 2,
                'signature'           => $chromeSig,
                'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            ];
            if ($sendExplicitNull) {
                $payload['removal_verified'] = null;
            }

            // First peer ACK leaves commit PENDING_ACKS because devMhsExtra has not ACKed yet (no quorum bypass)
            $firstAckRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", $payload);
            $firstAckRes->assertStatus(200)->assertJson([
                'success'     => true,
                'is_replayed' => false,
                'status'      => 'PENDING_ACKS',
                'is_complete' => false,
            ]);

            $this->assertSame(1, (int) $ctx['room']->fresh()->current_epoch);
            $this->assertSame('PENDING_ACKS', $commit->fresh()->status);
            $this->assertSame(2, BchatCommitAck::where('commit_id', $commit->id)->count());

            $eviction = BchatDeviceEviction::where('room_id', $ctx['room']->id)
                ->where('target_device_id', $ctx['devEdge']['device']->id)
                ->firstOrFail();
            $this->assertSame(BchatDeviceEviction::MODE_COMMIT_PENDING_ACKS, $eviction->resolution_mode);
            $this->assertNull($eviction->resolved_at);

            // Final active peer (devMhsExtra) ACKs -> transition finalizes
            Sanctum::actingAs($ctx['userMhs']);
            $extraSig = $this->signRemoveAck($ctx, $ctx['devMhsExtra'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);
            $extraPayload = [
                'device_uuid'         => $ctx['devMhsExtra']['device']->device_uuid,
                'acked_epoch'         => 2,
                'signature'           => $extraSig,
                'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            ];
            if ($sendExplicitNull) {
                $extraPayload['removal_verified'] = null;
            }

            $finalAckRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", $extraPayload);
            $finalAckRes->assertStatus(200)->assertJson([
                'success'     => true,
                'is_replayed' => false,
                'status'      => 'ACTIVE',
                'is_complete' => true,
            ]);

            $this->assertSame(2, (int) $ctx['room']->fresh()->current_epoch);
            $this->assertSame('ACTIVE', $commit->fresh()->status);
            $this->assertSame(3, BchatCommitAck::where('commit_id', $commit->id)->count());
            $this->assertSame(BchatDeviceEviction::MODE_EVICTED_BY_REMOVE_COMMIT, $eviction->fresh()->resolution_mode);
            $this->assertNotNull($eviction->fresh()->resolved_at);
        }
    }

    /**
     * A.3, A.4, A.5 & A.6: Validates removal_verified=false rejection, mismatched removed_device_uuid rejection, and removal_verified=true success with quorum.
     */
    public function test_remove_ack_contract_false_mismatch_and_true_match_behave_consistently(): void
    {
        $ctx = $this->setupActiveRoomContext(withExtraMhsDevice: true);
        $pubRes = $this->publishRemoveCommitViaHttp($ctx, 2);
        $pubRes->assertStatus(201);
        $commitUuid = (string) $pubRes->json('data.commit_uuid');
        $commit = BchatCommit::where('commit_uuid', $commitUuid)->firstOrFail();
        $eviction = BchatDeviceEviction::where('room_id', $ctx['room']->id)
            ->where('target_device_id', $ctx['devEdge']['device']->id)
            ->firstOrFail();

        Sanctum::actingAs($ctx['userDsn']);
        $chromeSig = $this->signRemoveAck($ctx, $ctx['devChrome'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);

        // A.6: Mismatched removed_device_uuid must fail 422 REMOVED_DEVICE_MISMATCH without saving ACK or advancing epoch
        $mismatchRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $chromeSig,
            'removed_device_uuid' => $ctx['devMhs']['device']->device_uuid,
            'removal_verified'    => true,
        ]);
        $mismatchRes->assertStatus(422)->assertJson([
            'success'    => false,
            'error_code' => 'REMOVED_DEVICE_MISMATCH',
        ]);
        $this->assertSame(1, BchatCommitAck::where('commit_id', $commit->id)->count());
        $this->assertSame('PENDING_ACKS', $commit->fresh()->status);
        $this->assertSame(BchatDeviceEviction::MODE_COMMIT_PENDING_ACKS, $eviction->fresh()->resolution_mode);
        $this->assertSame(1, (int) $ctx['room']->fresh()->current_epoch);

        // A.3: removal_verified = false must fail 422 REMOVAL_NOT_VERIFIED
        $falseRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $chromeSig,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removal_verified'    => false,
        ]);
        $falseRes->assertStatus(422)->assertJson([
            'success'    => false,
            'error_code' => 'REMOVAL_NOT_VERIFIED',
        ]);
        $this->assertSame(1, BchatCommitAck::where('commit_id', $commit->id)->count());
        $this->assertSame('PENDING_ACKS', $commit->fresh()->status);
        $this->assertSame(BchatDeviceEviction::MODE_COMMIT_PENDING_ACKS, $eviction->fresh()->resolution_mode);
        $this->assertSame(1, (int) $ctx['room']->fresh()->current_epoch);

        // A.4 & A.5: removal_verified = true + matching removed_device_uuid succeeds for Chrome, stays PENDING until MhsExtra ACKs
        $chromeOk = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devChrome']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $chromeSig,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removal_verified'    => true,
        ]);
        $chromeOk->assertStatus(200)->assertJson([
            'success'     => true,
            'status'      => 'PENDING_ACKS',
            'is_complete' => false,
        ]);
        $this->assertSame(1, (int) $ctx['room']->fresh()->current_epoch);

        Sanctum::actingAs($ctx['userMhs']);
        $extraSig = $this->signRemoveAck($ctx, $ctx['devMhsExtra'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);
        $extraOk = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/commits/{$commitUuid}/ack", [
            'device_uuid'         => $ctx['devMhsExtra']['device']->device_uuid,
            'acked_epoch'         => 2,
            'signature'           => $extraSig,
            'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
            'removal_verified'    => true,
        ]);
        $extraOk->assertStatus(200)->assertJson([
            'success'     => true,
            'status'      => 'ACTIVE',
            'is_complete' => true,
        ]);
        $this->assertSame(2, (int) $ctx['room']->fresh()->current_epoch);
        $this->assertSame(3, BchatCommitAck::where('commit_id', $commit->id)->count());
        $this->assertSame(BchatDeviceEviction::MODE_EVICTED_BY_REMOVE_COMMIT, $eviction->fresh()->resolution_mode);
        $this->assertNotNull($eviction->fresh()->resolved_at);
    }

    /**
     * B.1 & B.2: Valid INT UNSIGNED lower (0) and upper (4294967295) bounds succeed on REMOVE Commit.
     */
    public function test_removed_leaf_index_zero_and_uint32_max_are_accepted(): void
    {
        foreach ([0, 4294967295] as $validLeafIndex) {
            $ctx = $this->setupActiveRoomContext();
            $res = $this->publishRemoveCommitViaHttp($ctx, $validLeafIndex);

            $res->assertStatus(201)->assertJson([
                'success' => true,
                'data'    => [
                    'commit_type'        => 'REMOVE',
                    'status'             => 'PENDING_ACKS',
                    'removed_leaf_index' => $validLeafIndex,
                ],
            ]);

            $commit = BchatCommit::where('commit_uuid', $res->json('data.commit_uuid'))->firstOrFail();
            $this->assertSame($validLeafIndex, (int) $commit->removed_leaf_index);

            $eviction = BchatDeviceEviction::where('remove_commit_id', $commit->id)->firstOrFail();
            $this->assertSame($validLeafIndex, (int) $eviction->removed_leaf_index);
        }
    }

    /**
     * B.3: Value 4294967296 overflows INT UNSIGNED and must be rejected cleanly with HTTP 422 (never HTTP 500) without mutating DB state.
     */
    public function test_removed_leaf_index_overflow_above_uint32_max_must_be_rejected_with_422_not_500(): void
    {
        $ctx = $this->setupActiveRoomContext();
        $res = $this->publishRemoveCommitViaHttp($ctx, 4294967296);

        $this->assertNotSame(
            500,
            $res->status(),
            'Overflow removed_leaf_index=4294967296 memicu HTTP 500 DB out-of-range error alih-alih validasi 422.'
        );
        $res->assertStatus(422);
        $this->assertSame(0, BchatCommit::where('room_id', $ctx['room']->id)->count());
        $this->assertSame(0, BchatDeviceEviction::where('room_id', $ctx['room']->id)->count());
        $this->assertSame(1, (int) $ctx['room']->fresh()->current_epoch);
    }

    /**
     * B.3b: Direct BchatCommitRelayService::publishCommit() call also enforces UINT32 max before DB writes or touching existing evictions.
     */
    public function test_service_rejects_removed_leaf_index_overflow_directly_without_mutating_state(): void
    {
        $ctx = $this->setupActiveRoomContext();
        $existingEviction = BchatDeviceEviction::create([
            'eviction_uuid'    => (string) Str::uuid(),
            'room_id'          => $ctx['room']->id,
            'session_id'       => $ctx['session']->id,
            'target_user_id'   => $ctx['userDsn']->id,
            'target_device_id' => $ctx['devEdge']['device']->id,
            'resolution_mode'  => BchatDeviceEviction::MODE_PENDING_REMOVE_COMMIT,
        ]);

        /** @var BchatCommitRelayService $service */
        $service = app(BchatCommitRelayService::class);
        $caught = null;
        try {
            $service->publishCommit($ctx['userMhs'], [
                'room_uuid'           => $ctx['room']->room_uuid,
                'device_uuid'         => $ctx['devMhs']['device']->device_uuid,
                'commit_type'         => 'REMOVE',
                'from_epoch'          => 1,
                'to_epoch'            => 2,
                'commit_wire_base64'  => base64_encode(random_bytes(64)),
                'removed_device_uuid' => $ctx['devEdge']['device']->device_uuid,
                'removed_leaf_index'  => 4294967296,
            ]);
        } catch (BchatCommitRelayException $e) {
            $caught = $e;
        }

        $this->assertNotNull($caught, 'Service wajib menolak removed_leaf_index=4294967296 dengan BchatCommitRelayException.');
        $this->assertSame(422, $caught->getStatusCode());
        $this->assertSame('REMOVED_LEAF_INDEX_OUT_OF_RANGE', $caught->getErrorCode());
        $this->assertSame(0, BchatCommit::where('room_id', $ctx['room']->id)->count());
        $this->assertSame(1, BchatDeviceEviction::where('room_id', $ctx['room']->id)->count());
        $evictionFresh = $existingEviction->fresh();
        $this->assertSame(BchatDeviceEviction::MODE_PENDING_REMOVE_COMMIT, $evictionFresh->resolution_mode);
        $this->assertNull($evictionFresh->remove_commit_id);
        $this->assertNull($evictionFresh->removed_leaf_index);
        $this->assertSame(1, (int) $ctx['room']->fresh()->current_epoch);
    }

    /**
     * B.4, B.5 & B.6: Negative, non-numeric string, and fractional removed_leaf_index are rejected with HTTP 422.
     */
    public function test_removed_leaf_index_negative_non_numeric_and_fractional_are_rejected_with_422(): void
    {
        foreach ([-1, 'not-a-number', 1.5, '2.75'] as $invalidLeafIndex) {
            $ctx = $this->setupActiveRoomContext();
            $res = $this->publishRemoveCommitViaHttp($ctx, $invalidLeafIndex);

            $res->assertStatus(422);
            $this->assertSame(0, BchatCommit::where('room_id', $ctx['room']->id)->count());
            $this->assertSame(0, BchatDeviceEviction::where('room_id', $ctx['room']->id)->count());
        }
    }

    /**
     * B.7: removed_leaf_index=null is rejected on REMOVE (422 REMOVED_LEAF_INDEX_REQUIRED) and accepted on ADD (201).
     */
    public function test_removed_leaf_index_null_handling_for_remove_and_add_commits(): void
    {
        // REMOVE with null -> 422 REMOVED_LEAF_INDEX_REQUIRED
        $ctxRemove = $this->setupActiveRoomContext();
        $removeRes = $this->publishRemoveCommitViaHttp($ctxRemove, null);
        $removeRes->assertStatus(422)->assertJson([
            'success'    => false,
            'error_code' => 'REMOVED_LEAF_INDEX_REQUIRED',
        ]);
        $this->assertSame(0, BchatCommit::where('room_id', $ctxRemove['room']->id)->count());

        // ADD with removed_leaf_index=null -> 201 PENDING_ACKS
        $ctxAdd = $this->setupActiveRoomContext();
        $newDev = $this->createDevice($ctxAdd['userDsn'], 'Dosen New ADD', true, 'ACTIVE');
        $kp = $this->createKeyPackage($ctxAdd['userDsn'], $newDev['device']);

        Sanctum::actingAs($ctxAdd['userMhs']);
        $addRes = $this->postJson("/api/bchat/rooms/{$ctxAdd['room']->room_uuid}/commits", [
            'device_uuid'         => $ctxAdd['devMhs']['device']->device_uuid,
            'commit_type'         => 'ADD',
            'from_epoch'          => 1,
            'to_epoch'            => 2,
            'commit_wire_base64'  => base64_encode(random_bytes(64)),
            'added_device_uuid'   => $newDev['device']->device_uuid,
            'key_package_hash'    => $kp->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
            'removed_leaf_index'  => null,
        ]);
        $addRes->assertStatus(201)->assertJson([
            'success' => true,
            'data'    => [
                'commit_type'        => 'ADD',
                'status'             => 'PENDING_ACKS',
                'removed_leaf_index' => null,
            ],
        ]);
    }

    /**
     * C: Eviction transitions cleanly from FALLBACK_SESSION_REQUIRED to COMMIT_PENDING_ACKS via REMOVE, then EVICTED_BY_REMOVE_COMMIT after peer ACK.
     */
    public function test_eviction_transition_from_fallback_session_required_to_commit_pending_acks_via_remove(): void
    {
        $ctx = $this->setupActiveRoomContext(withExtraMhsDevice: false, edgeStartsActive: true);

        // 1. Revoke Edge device via endpoint -> PENDING_REMOVE_COMMIT
        Sanctum::actingAs($ctx['userDsn']);
        $stepUpRes = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $ctx['devEdge']['device']->device_uuid,
        ])->assertStatus(200);

        $revokeRes = $this->postJson("/api/bchat/devices/{$ctx['devEdge']['device']->device_uuid}/revoke", [
            'step_up_token' => (string) $stepUpRes->json('data.step_up_token'),
            'reason'        => 'TEST_FALLBACK_THEN_REMOVE',
        ]);
        $revokeRes->assertStatus(200);
        $evictionUuid = (string) $revokeRes->json('data.evictions.0.eviction_uuid');
        $this->assertSame(BchatDeviceEviction::MODE_PENDING_REMOVE_COMMIT, $revokeRes->json('data.evictions.0.resolution_mode'));

        // 2. Mark eviction FALLBACK_SESSION_REQUIRED
        Sanctum::actingAs($ctx['userMhs']);
        $fallbackReason = 'DETERMINISTIC_LEAF_MAPPING_UNAVAILABLE';
        $fallbackRes = $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/evictions/{$evictionUuid}/fallback-session", [
            'device_uuid' => $ctx['devMhs']['device']->device_uuid,
            'reason'      => $fallbackReason,
        ], ['X-Bchat-Device-Uuid' => $ctx['devMhs']['device']->device_uuid]);
        $fallbackRes->assertStatus(200)->assertJson([
            'data' => [
                'eviction_uuid'   => $evictionUuid,
                'resolution_mode' => BchatDeviceEviction::MODE_FALLBACK_SESSION_REQUIRED,
                'fallback_reason' => $fallbackReason,
            ],
        ]);

        // 3. Another device recovers leaf mapping and publishes REMOVE Commit -> FALLBACK_SESSION_REQUIRED -> COMMIT_PENDING_ACKS
        $pubRes = $this->publishRemoveCommitViaHttp($ctx, 2);
        $pubRes->assertStatus(201)->assertJson([
            'success' => true,
            'data'    => [
                'commit_type' => 'REMOVE',
                'status'      => 'PENDING_ACKS',
            ],
        ]);
        $commitUuid = (string) $pubRes->json('data.commit_uuid');
        $commit = BchatCommit::where('commit_uuid', $commitUuid)->firstOrFail();

        $eviction = BchatDeviceEviction::where('eviction_uuid', $evictionUuid)->firstOrFail();
        $this->assertSame(BchatDeviceEviction::MODE_COMMIT_PENDING_ACKS, $eviction->resolution_mode);
        $this->assertSame($fallbackReason, $eviction->fallback_reason);
        $this->assertNull($eviction->resolved_at);
        $this->assertNull($eviction->fallback_session_id);
        $this->assertSame($commit->id, (int) $eviction->remove_commit_id);
        $this->assertSame((int) $ctx['devMhs']['device']->id, (int) $eviction->initiator_device_id);
        $this->assertSame('REVOKED', $ctx['devEdge']['device']->fresh()->status);
        $this->assertSame(1, (int) $ctx['room']->fresh()->current_epoch);
        $this->assertSame((int) $ctx['session']->id, (int) $commit->session_id);
        $this->assertSame('ACTIVE', $ctx['session']->fresh()->status);

        // 4. Remaining peer (Chrome) sends valid REMOVE ACK -> EVICTED_BY_REMOVE_COMMIT & epoch=2
        Sanctum::actingAs($ctx['userDsn']);
        $chromeSig = $this->signRemoveAck($ctx, $ctx['devChrome'], $commitUuid, 2, $ctx['devEdge']['device']->device_uuid);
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

        $evictionFinal = $eviction->fresh();
        $this->assertSame(BchatDeviceEviction::MODE_EVICTED_BY_REMOVE_COMMIT, $evictionFinal->resolution_mode);
        $this->assertNotNull($evictionFinal->resolved_at);
        $this->assertSame($fallbackReason, $evictionFinal->fallback_reason);
        $this->assertSame(2, (int) $ctx['room']->fresh()->current_epoch);
        $this->assertSame('ACTIVE', $ctx['session']->fresh()->status);
        $this->assertSame(2, BchatCommitAck::where('commit_id', $commit->id)->count());
    }
}

