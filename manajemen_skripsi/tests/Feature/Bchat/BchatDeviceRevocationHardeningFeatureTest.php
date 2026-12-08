<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Models\BchatCommit;
use App\Models\BchatDevicePairing;
use App\Models\BchatHistoryTransfer;
use App\Models\BchatKeyPackage;
use App\Models\BchatMessage;
use App\Models\BchatRegistrationNonce;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatStepUpToken;
use App\Models\BchatUserDevice;
use App\Models\BchatWsAuthChallenge;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\User;
use App\Services\BchatPopVerificationService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class BchatDeviceRevocationHardeningFeatureTest extends TestCase
{
    use DatabaseTransactions;

    protected function setUp(): void
    {
        parent::setUp();

        $activeDb = DB::connection()->getDatabaseName();
        $this->assertSame(
            'manajemen_skripsi_test',
            $activeDb,
            'CRITICAL SECURITY: Test suite B-CHAT HANYA boleh berjalan pada database manajemen_skripsi_test.'
        );
    }

    /**
     * Membuat pasangan mahasiswa + dosen + skripsi + penugasan + BchatRoom + session aktif + members.
     *
     * @return array{
     *     mhs: User,
     *     dosen: User,
     *     room: BchatRoom,
     *     session: BchatRoomSession,
     *     penugasan: PenugasanPembimbing,
     *     skripsi: Skripsi
     * }
     */
    private function createStudentAdvisorRoom(
        string $roomStatus = 'ACTIVE',
        string $penugasanStatus = 'AKTIF',
        int $epoch = 1,
        int $sequence = 0,
        string $sessionStatus = 'ACTIVE'
    ): array {
        $password = Hash::make('RahasiaBchat123!');

        $mhsUser = User::factory()->create([
            'role'        => 'mahasiswa',
            'nomor_induk' => '21' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
            'password'    => $password,
        ]);
        $mhs = Mahasiswa::create([
            'user_id'        => $mhsUser->id,
            'NIM'            => $mhsUser->nomor_induk,
            'nama_mahasiswa' => 'Mahasiswa Revoke ' . Str::random(4),
            'prodi'          => 'Informatika',
        ]);
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhs->id_mahasiswa,
            'judul'        => 'Judul Uji P0-B ' . Str::random(6),
            'status_judul' => 'disetujui',
        ]);

        $dosenUser = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => '01' . str_pad((string) random_int(1, 99999999), 8, '0', STR_PAD_LEFT),
            'password'    => $password,
        ]);
        $dosen = Dosen::create([
            'user_id'    => $dosenUser->id,
            'NIDN'       => $dosenUser->nomor_induk,
            'nama_dosen' => 'Dosen Revoke ' . Str::random(4),
            'prodi'      => 'Informatika',
        ]);

        $penugasan = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsi->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $dosen->id_dosen,
            'status_penugasan' => $penugasanStatus,
            'tanggal_mulai'    => now()->toDateString(),
        ]);

        $groupIdHash = hash('sha256', Str::random(32));
        $room = BchatRoom::create([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $penugasan->id,
            'tahap'                   => 'proposal',
            'pembimbing_ke'           => 1,
            'current_sequence'        => $sequence,
            'status'                  => $roomStatus,
            'current_epoch'           => $epoch,
            'group_id_hash'           => $groupIdHash,
        ]);

        $session = BchatRoomSession::create([
            'session_uuid'      => (string) Str::uuid(),
            'room_id'           => $room->id,
            'generation_number' => 1,
            'status'            => $sessionStatus,
            'group_id_hash'     => $groupIdHash,
            'start_epoch'       => $epoch > 0 ? $epoch : 1,
            'start_sequence'    => 1,
            'end_sequence'      => $sessionStatus === 'ARCHIVED' ? $sequence : null,
            'current_sequence'  => $sequence,
            'activated_at'      => $sessionStatus !== 'PENDING' ? now()->subHour() : null,
            'archived_at'       => $sessionStatus === 'ARCHIVED' ? now()->subMinutes(10) : null,
        ]);

        BchatRoomMember::create([
            'room_id'         => $room->id,
            'user_id'         => $mhsUser->id,
            'role'            => 'mahasiswa',
            'is_initiator'    => true,
            'is_active'       => true,
            'joined_at_epoch' => $epoch > 0 ? $epoch : 1,
        ]);

        BchatRoomMember::create([
            'room_id'         => $room->id,
            'user_id'         => $dosenUser->id,
            'role'            => 'dosen_pembimbing',
            'is_initiator'    => false,
            'is_active'       => true,
            'joined_at_epoch' => $epoch > 0 ? $epoch : 1,
        ]);

        return [
            'mhs'       => $mhsUser,
            'dosen'     => $dosenUser,
            'room'      => $room,
            'session'   => $session,
            'penugasan' => $penugasan,
            'skripsi'   => $skripsi,
        ];
    }

    /**
     * Membuat perangkat user dengan pasangan kunci Ed25519 nyata.
     *
     * @return array{
     *     device: BchatUserDevice,
     *     public_key: string,
     *     secret_key: string,
     *     public_key_hex: string,
     *     fingerprint: string
     * }
     */
    private function createDeviceForUser(
        User $user,
        string $status = 'ACTIVE',
        bool $isTrusted = true,
        int $keyVersion = 1,
        string $name = 'Device Test'
    ): array {
        $kp = sodium_crypto_sign_keypair();
        $pub = sodium_crypto_sign_publickey($kp);
        $sec = sodium_crypto_sign_secretkey($kp);

        $device = BchatUserDevice::create([
            'user_id'                => $user->id,
            'device_uuid'            => (string) Str::uuid(),
            'device_name'            => $name,
            'public_key'             => bin2hex($pub),
            'public_key_fingerprint' => hash('sha256', $pub),
            'key_version'            => $keyVersion,
            'status'                 => $status,
            'is_trusted'             => $isTrusted,
            'trusted_at'             => $isTrusted ? now() : null,
            'revoked_at'             => $status === 'REVOKED' ? now() : null,
            'revocation_reason'      => $status === 'REVOKED' ? 'TEST_REVOCATION' : null,
            'last_seen_at'           => now(),
        ]);

        return [
            'device'         => $device,
            'public_key'     => $pub,
            'secret_key'     => $sec,
            'public_key_hex' => bin2hex($pub),
            'fingerprint'    => hash('sha256', $pub),
        ];
    }

    /**
     * Helper membuat KeyPackage siap pakai untuk perangkat tertentu.
     */
    private function createKeyPackageForDevice(User $user, BchatUserDevice $device, bool $consumed = false): BchatKeyPackage
    {
        $raw = random_bytes(64);

        return BchatKeyPackage::create([
            'user_id'          => $user->id,
            'device_id'        => $device->id,
            'key_package_hash' => hash('sha256', $raw),
            'key_package_data' => base64_encode($raw),
            'is_consumed'      => $consumed,
            'consumed_at'      => $consumed ? now() : null,
        ]);
    }

    /**
     * Memverifikasi penolakan fail-closed pada seluruh endpoint operasional B-CHAT.
     *
     * @param array<string, string> $headers
     */
    private function assertOperationalEndpointsRejected(
        User $user,
        BchatRoom $room,
        BchatUserDevice $partnerDevice,
        array $headers,
        ?string $commitDeviceUuid = null,
        bool $headerIsOmitted = false,
        ?string $historySourceDeviceUuid = null
    ): void {
        Sanctum::actingAs($user);

        $fakeUploadUuid = (string) Str::uuid();
        $fakeAttachmentUuid = (string) Str::uuid();
        $fakeChallengeUuid = (string) Str::uuid();
        $fakeCommitUuid = (string) Str::uuid();

        $rawMessageCiphertext = 'encrypted_msg_' . Str::random(12);
        $validMessagePayload = [
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($rawMessageCiphertext),
            'payload_hash_sha256' => hash('sha256', $rawMessageCiphertext),
            'client_sent_at'      => now()->toIso8601String(),
        ];

        $validUploadSessionPayload = [
            'attachment_uuid'  => (string) Str::uuid(),
            'total_chunks'     => 1,
            'plaintext_bytes'  => 100,
            'ciphertext_bytes' => 128,
            'file_hash_sha256' => hash('sha256', 'dummy-file'),
        ];

        $validWelcomePayload = [
            'recipient_device_uuid' => $partnerDevice->device_uuid,
            'key_package_hash'      => hash('sha256', 'kp'),
            'group_id_hash'         => $room->group_id_hash,
            'epoch'                 => 1,
            'welcome_message'       => base64_encode('welcome-wire-bytes'),
        ];

        $validWelcomeAckPayload = [
            'challenge_uuid' => $fakeChallengeUuid,
            'signature'      => base64_encode(str_repeat('a', 64)),
        ];

        $validHistoryTransferPayload = [
            'source_device_uuid'             => $historySourceDeviceUuid ?? $partnerDevice->device_uuid,
            'key_exchange_algorithm'         => 'ECDH-P256',
            'recipient_ephemeral_public_key' => str_repeat('04', 65),
            'transfer_nonce'                 => bin2hex(random_bytes(32)),
            'request_signature'              => base64_encode(str_repeat('b', 64)),
        ];

        $standardChecks = [
            ['GET', "/api/bchat/rooms", [], [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}", [], [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}/partner-key-package", [], [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}/devices/{$partnerDevice->device_uuid}/key-package", [], [403]],
            ['POST', "/api/bchat/rooms/{$room->room_uuid}/welcome", $validWelcomePayload, [403]],
            ['POST', "/api/bchat/rooms/{$room->room_uuid}/welcome-challenge", [], [403]],
            ['POST', "/api/bchat/rooms/{$room->room_uuid}/welcome-ack", $validWelcomeAckPayload, [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}/sessions", [], [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}/sessions/active", [], [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}/sessions/pending", [], [403]],
            ['POST', "/api/bchat/rooms/{$room->room_uuid}/sessions/next", [], [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}/messages", [], [403]],
            ['POST', "/api/bchat/rooms/{$room->room_uuid}/messages", $validMessagePayload, [403]],
            ['POST', "/api/bchat/rooms/{$room->room_uuid}/attachments/upload-session", $validUploadSessionPayload, [403]],
            ['POST', "/api/bchat/rooms/{$room->room_uuid}/attachments/upload-session/{$fakeUploadUuid}/complete", [], [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}/attachments/{$fakeAttachmentUuid}/chunks/0", [], [403]],
            ['GET', "/api/bchat/rooms/{$room->room_uuid}/commits", [], $headerIsOmitted ? [403, 422] : [403]],
            [
                'GET',
                '/api/bchat/history-transfers/pending',
                [],
                $headerIsOmitted ? [403, 422] : [403],
            ],
            [
                'POST',
                "/api/bchat/rooms/{$room->room_uuid}/history-transfers",
                $validHistoryTransferPayload,
                $headerIsOmitted ? [403, 422] : [403],
            ],
        ];

        foreach ($standardChecks as [$method, $uri, $payload, $expectedStatuses]) {
            $res = $method === 'GET'
                ? $this->getJson($uri, $headers)
                : $this->postJson($uri, $payload, $headers);

            $this->assertContains(
                $res->getStatusCode(),
                $expectedStatuses,
                "{$method} {$uri} seharusnya ditolak (" . implode('/', $expectedStatuses) . "), aktual HTTP {$res->getStatusCode()}: " . $res->getContent()
            );
        }

        // PUT raw binary chunk check (controller membaca X-Bchat-Device-Uuid dari request header via HTTP_ server key)
        $serverHeaders = [
            'CONTENT_TYPE' => 'application/octet-stream',
            'HTTP_ACCEPT'  => 'application/json',
        ];
        if (array_key_exists('X-Bchat-Device-Uuid', $headers)) {
            $serverHeaders['HTTP_X_BCHAT_DEVICE_UUID'] = $headers['X-Bchat-Device-Uuid'];
        }
        $putRes = $this->call(
            'PUT',
            "/api/bchat/rooms/{$room->room_uuid}/attachments/upload-session/{$fakeUploadUuid}/chunks/0",
            [],
            [],
            [],
            $serverHeaders,
            'ciphertext-chunk-bytes'
        );
        $this->assertContains(
            $putRes->getStatusCode(),
            [403],
            "PUT upload chunk seharusnya ditolak (403), aktual HTTP {$putRes->getStatusCode()}: " . $putRes->getContent()
        );

        // Endpoint commit publish & commit ack ketika caller tidak punya device valid/header mismatch
        if ($commitDeviceUuid !== null) {
            $pubCommitRes = $this->postJson("/api/bchat/rooms/{$room->room_uuid}/commits", [
                'device_uuid'        => $commitDeviceUuid,
                'from_epoch'         => 1,
                'to_epoch'           => 2,
                'commit_wire_base64' => base64_encode('mock-commit'),
            ], $headers);
            $this->assertContains(
                $pubCommitRes->getStatusCode(),
                [403, 404],
                "POST /commits seharusnya ditolak (403/404), aktual HTTP {$pubCommitRes->getStatusCode()}: " . $pubCommitRes->getContent()
            );

            $ackCommitRes = $this->postJson("/api/bchat/rooms/{$room->room_uuid}/commits/{$fakeCommitUuid}/ack", [
                'device_uuid' => $commitDeviceUuid,
                'signature'   => base64_encode(str_repeat('c', 64)),
                'acked_epoch' => 2,
            ], $headers);
            $this->assertContains(
                $ackCommitRes->getStatusCode(),
                [403],
                "POST /commits/{uuid}/ack seharusnya ditolak (403), aktual HTTP {$ackCommitRes->getStatusCode()}: " . $ackCommitRes->getContent()
            );
        }
    }

    /**
     * Skenario 1: User tanpa perangkat aktif ditolak pada seluruh endpoint operasional B-CHAT.
     */
    public function test_01_user_without_active_device_rejected_on_all_operational_endpoints(): void
    {
        $ctx = $this->createStudentAdvisorRoom();
        $partnerDev = $this->createDeviceForUser($ctx['dosen'], 'ACTIVE', true);

        // User mahasiswa tidak memiliki perangkat sama sekali
        $this->assertSame(0, BchatUserDevice::where('user_id', $ctx['mhs']->id)->count());

        $randomDeviceUuid = (string) Str::uuid();
        $this->assertOperationalEndpointsRejected(
            user: $ctx['mhs'],
            room: $ctx['room'],
            partnerDevice: $partnerDev['device'],
            headers: ['X-Bchat-Device-Uuid' => $randomDeviceUuid],
            commitDeviceUuid: $randomDeviceUuid,
            headerIsOmitted: false
        );

        // Tanpa header sama sekali pun wajib ditolak
        $this->assertOperationalEndpointsRejected(
            user: $ctx['mhs'],
            room: $ctx['room'],
            partnerDevice: $partnerDev['device'],
            headers: [],
            commitDeviceUuid: $randomDeviceUuid,
            headerIsOmitted: true
        );
    }

    /**
     * Skenario 2: Header X-Bchat-Device-Uuid yang dihilangkan atau dikosongkan ditolak
     * meskipun user memiliki perangkat ACTIVE + is_trusted (zero fallback).
     */
    public function test_02_omitting_or_blanking_device_header_rejected_even_when_user_has_active_trusted_device(): void
    {
        $ctx = $this->createStudentAdvisorRoom();
        $mhsDev = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 1, 'Trusted Active Device');
        $partnerDev = $this->createDeviceForUser($ctx['dosen'], 'ACTIVE', true);

        // Kasus A: Header dihilangkan sepenuhnya
        $this->assertOperationalEndpointsRejected(
            user: $ctx['mhs'],
            room: $ctx['room'],
            partnerDevice: $partnerDev['device'],
            headers: [],
            commitDeviceUuid: null,
            headerIsOmitted: true,
            historySourceDeviceUuid: $mhsDev['device']->device_uuid
        );

        // Kasus B: Header berisi whitespace kosong
        $this->assertOperationalEndpointsRejected(
            user: $ctx['mhs'],
            room: $ctx['room'],
            partnerDevice: $partnerDev['device'],
            headers: ['X-Bchat-Device-Uuid' => '   '],
            commitDeviceUuid: null,
            headerIsOmitted: true,
            historySourceDeviceUuid: $mhsDev['device']->device_uuid
        );

        // Kontrol positif: dengan header sah, GET /rooms berhasil 200
        Sanctum::actingAs($ctx['mhs']);
        $this->getJson('/api/bchat/rooms', ['X-Bchat-Device-Uuid' => $mhsDev['device']->device_uuid])
            ->assertStatus(200);
    }

    /**
     * Skenario 3: Perangkat REVOKED tidak dapat men-bypass kontrol akses dengan mengosongkan header X-Bchat-Device-Uuid.
     */
    public function test_03_revoked_device_cannot_bypass_by_omitting_device_header(): void
    {
        $ctx = $this->createStudentAdvisorRoom();
        $revokedDev = $this->createDeviceForUser($ctx['mhs'], 'REVOKED', true, 1, 'Revoked Laptop');
        $partnerDev = $this->createDeviceForUser($ctx['dosen'], 'ACTIVE', true);

        $this->assertOperationalEndpointsRejected(
            user: $ctx['mhs'],
            room: $ctx['room'],
            partnerDevice: $partnerDev['device'],
            headers: [],
            commitDeviceUuid: null,
            headerIsOmitted: true,
            historySourceDeviceUuid: $revokedDev['device']->device_uuid
        );
    }

    /**
     * Skenario 4: Perangkat REVOKED ditolak pada seluruh endpoint operasional B-CHAT.
     */
    public function test_04_revoked_device_rejected_on_all_operational_endpoints(): void
    {
        $ctx = $this->createStudentAdvisorRoom();
        $revokedDev = $this->createDeviceForUser($ctx['mhs'], 'REVOKED', true, 1, 'Revoked Device');
        $partnerDev = $this->createDeviceForUser($ctx['dosen'], 'ACTIVE', true);
        $this->createKeyPackageForDevice($ctx['dosen'], $partnerDev['device']);

        $this->assertOperationalEndpointsRejected(
            user: $ctx['mhs'],
            room: $ctx['room'],
            partnerDevice: $partnerDev['device'],
            headers: ['X-Bchat-Device-Uuid' => $revokedDev['device']->device_uuid],
            commitDeviceUuid: $revokedDev['device']->device_uuid,
            headerIsOmitted: false
        );

        Sanctum::actingAs($ctx['mhs']);
        $this->postJson('/api/bchat/broadcasting/challenge', [
            'device_uuid'  => $revokedDev['device']->device_uuid,
            'socket_id'    => '1234.5678',
            'channel_name' => 'private-bchat.rooms.' . $ctx['room']->room_uuid,
        ], ['X-Bchat-Device-Uuid' => $revokedDev['device']->device_uuid])
            ->assertStatus(403)
            ->assertJson(['error_code' => 'DEVICE_NOT_ACTIVE']);

        // Verifikasi sisi penerima (dosen) dengan perangkat REVOKED pada welcome-challenge & welcome-ack
        $dosenRevoked = $this->createDeviceForUser($ctx['dosen'], 'REVOKED', true, 2, 'Dosen Revoked');
        Sanctum::actingAs($ctx['dosen']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/welcome-challenge", [], [
            'X-Bchat-Device-Uuid' => $dosenRevoked['device']->device_uuid,
        ])->assertStatus(422)
            ->assertJson(['error_code' => 'RECIPIENT_DEVICE_NOT_ACTIVE']);

        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/welcome-ack", [
            'challenge_uuid' => (string) Str::uuid(),
            'signature'      => base64_encode(str_repeat('a', 64)),
        ], [
            'X-Bchat-Device-Uuid' => $dosenRevoked['device']->device_uuid,
        ])->assertStatus(422)
            ->assertJson(['error_code' => 'RECIPIENT_DEVICE_NOT_ACTIVE']);
    }

    /**
     * Skenario 5: Perangkat untrusted (ACTIVE, is_trusted = false) ditolak pada seluruh endpoint operasional B-CHAT.
     */
    public function test_05_untrusted_device_rejected_on_all_operational_endpoints(): void
    {
        $ctx = $this->createStudentAdvisorRoom();
        $untrustedDev = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', false, 1, 'Untrusted Browser');
        $partnerDev = $this->createDeviceForUser($ctx['dosen'], 'ACTIVE', true);
        $this->createKeyPackageForDevice($ctx['dosen'], $partnerDev['device']);

        $this->assertOperationalEndpointsRejected(
            user: $ctx['mhs'],
            room: $ctx['room'],
            partnerDevice: $partnerDev['device'],
            headers: ['X-Bchat-Device-Uuid' => $untrustedDev['device']->device_uuid],
            commitDeviceUuid: $untrustedDev['device']->device_uuid,
            headerIsOmitted: false
        );

        Sanctum::actingAs($ctx['mhs']);
        $this->postJson('/api/bchat/broadcasting/challenge', [
            'device_uuid'  => $untrustedDev['device']->device_uuid,
            'socket_id'    => '1234.5678',
            'channel_name' => 'private-bchat.rooms.' . $ctx['room']->room_uuid,
        ], ['X-Bchat-Device-Uuid' => $untrustedDev['device']->device_uuid])
            ->assertStatus(403)
            ->assertJson(['error_code' => 'DEVICE_NOT_TRUSTED']);

        // Verifikasi sisi penerima (dosen) dengan perangkat untrusted pada welcome-challenge & welcome-ack
        $dosenUntrusted = $this->createDeviceForUser($ctx['dosen'], 'ACTIVE', false, 2, 'Dosen Untrusted');
        Sanctum::actingAs($ctx['dosen']);
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/welcome-challenge", [], [
            'X-Bchat-Device-Uuid' => $dosenUntrusted['device']->device_uuid,
        ])->assertStatus(403)
            ->assertJson(['error_code' => 'DEVICE_NOT_TRUSTED']);

        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/welcome-ack", [
            'challenge_uuid' => (string) Str::uuid(),
            'signature'      => base64_encode(str_repeat('a', 64)),
        ], [
            'X-Bchat-Device-Uuid' => $dosenUntrusted['device']->device_uuid,
        ])->assertStatus(403)
            ->assertJson(['error_code' => 'DEVICE_NOT_TRUSTED']);
    }

    /**
     * Skenario 6: Revoking Device A tidak memutus atau mencabut Device B maupun artefak miliknya.
     */
    public function test_06_revoking_device_a_preserves_device_b_and_its_artifacts(): void
    {
        $ctx = $this->createStudentAdvisorRoom('ACTIVE', 'AKTIF', 1, 2);
        $devA = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 1, 'Device A');
        $devB = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 2, 'Device B');
        $devC = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 3, 'Device C');
        $partnerDev = $this->createDeviceForUser($ctx['dosen'], 'ACTIVE', true, 1, 'Dosen Device');

        // Artefak Device A dan Device B
        $wsChallengeA = BchatWsAuthChallenge::create([
            'user_id'         => $ctx['mhs']->id,
            'device_id'       => $devA['device']->id,
            'challenge_uuid'  => (string) Str::uuid(),
            'device_uuid'     => $devA['device']->device_uuid,
            'socket_id'       => '100.1',
            'channel_name'    => 'private-bchat.rooms.' . $ctx['room']->room_uuid,
            'challenge_nonce' => bin2hex(random_bytes(32)),
            'status'          => 'ISSUED',
            'expires_at'      => now()->addMinutes(5),
        ]);

        $wsChallengeB = BchatWsAuthChallenge::create([
            'user_id'         => $ctx['mhs']->id,
            'device_id'       => $devB['device']->id,
            'challenge_uuid'  => (string) Str::uuid(),
            'device_uuid'     => $devB['device']->device_uuid,
            'socket_id'       => '200.1',
            'channel_name'    => 'private-bchat.rooms.' . $ctx['room']->room_uuid,
            'challenge_nonce' => bin2hex(random_bytes(32)),
            'status'          => 'ISSUED',
            'expires_at'      => now()->addMinutes(5),
        ]);

        // Transfer milik Device A (wajib dibatalkan) vs transfer murni antara Device B & C (wajib tetap utuh)
        $transferA = BchatHistoryTransfer::create([
            'transfer_uuid'                  => (string) Str::uuid(),
            'user_id'                        => $ctx['mhs']->id,
            'room_id'                        => $ctx['room']->id,
            'room_uuid'                      => $ctx['room']->room_uuid,
            'recipient_device_id'            => $devA['device']->id,
            'recipient_device_uuid'          => $devA['device']->device_uuid,
            'source_device_id'               => $devB['device']->id,
            'source_device_uuid'             => $devB['device']->device_uuid,
            'key_exchange_algorithm'         => 'ECDH-P256',
            'recipient_ephemeral_public_key' => str_repeat('04', 65),
            'transfer_nonce'                 => bin2hex(random_bytes(32)),
            'request_signature'              => base64_encode(str_repeat('a', 64)),
            'status'                         => 'READY',
            'snapshot_ciphertext'            => base64_encode('ciphertext-a'),
            'snapshot_hash_sha256'           => hash('sha256', 'ciphertext-a'),
            'expires_at'                     => now()->addMinutes(10),
        ]);

        $transferBC = BchatHistoryTransfer::create([
            'transfer_uuid'                  => (string) Str::uuid(),
            'user_id'                        => $ctx['mhs']->id,
            'room_id'                        => $ctx['room']->id,
            'room_uuid'                      => $ctx['room']->room_uuid,
            'recipient_device_id'            => $devC['device']->id,
            'recipient_device_uuid'          => $devC['device']->device_uuid,
            'source_device_id'               => $devB['device']->id,
            'source_device_uuid'             => $devB['device']->device_uuid,
            'key_exchange_algorithm'         => 'ECDH-P256',
            'recipient_ephemeral_public_key' => str_repeat('04', 65),
            'transfer_nonce'                 => bin2hex(random_bytes(32)),
            'request_signature'              => base64_encode(str_repeat('b', 64)),
            'status'                         => 'READY',
            'snapshot_ciphertext'            => base64_encode('ciphertext-bc'),
            'snapshot_hash_sha256'           => hash('sha256', 'ciphertext-bc'),
            'expires_at'                     => now()->addMinutes(10),
        ]);

        $kpB = $this->createKeyPackageForDevice($ctx['mhs'], $devB['device'], false);

        $pairingB = BchatDevicePairing::create([
            'user_id'                       => $ctx['mhs']->id,
            'pairing_uuid'                  => (string) Str::uuid(),
            'pairing_code'                  => 'PAIRB123',
            'target_device_id'              => $devC['device']->id,
            'target_device_uuid'            => $devC['device']->device_uuid,
            'target_public_key_fingerprint' => $devC['fingerprint'],
            'challenge_nonce'               => bin2hex(random_bytes(32)),
            'status'                        => 'PENDING',
            'approver_device_id'            => $devB['device']->id,
            'approver_device_uuid'          => $devB['device']->device_uuid,
            'expires_at'                    => now()->addMinutes(10),
        ]);

        Sanctum::actingAs($ctx['mhs']);

        $stepUpRes = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $devA['device']->device_uuid,
        ]);
        $stepUpRes->assertStatus(200);
        $stepUpToken = (string) $stepUpRes->json('data.step_up_token');

        $revokeRes = $this->postJson("/api/bchat/devices/{$devA['device']->device_uuid}/revoke", [
            'step_up_token' => $stepUpToken,
            'reason'        => 'USER_REVOCATION',
        ]);
        $revokeRes->assertStatus(200);

        // Device A dicabut & artefaknya dibersihkan
        $this->assertSame('REVOKED', $devA['device']->fresh()->status);
        $this->assertSame('EXPIRED', $wsChallengeA->fresh()->status);
        $this->assertSame('CANCELLED', $transferA->fresh()->status);
        $this->assertNull($transferA->fresh()->snapshot_ciphertext);

        // Device B & seluruh artefaknya tetap aktif dan utuh
        $freshB = $devB['device']->fresh();
        $this->assertSame('ACTIVE', $freshB->status);
        $this->assertTrue((bool) $freshB->is_trusted);
        $this->assertSame('ISSUED', $wsChallengeB->fresh()->status);
        $this->assertSame('READY', $transferBC->fresh()->status);
        $this->assertNotNull($transferBC->fresh()->snapshot_ciphertext);
        $this->assertFalse((bool) $kpB->fresh()->is_consumed);
        $this->assertSame('PENDING', $pairingB->fresh()->status);

        // Device B tetap dapat mengoperasikan API B-CHAT secara normal
        $headersB = ['X-Bchat-Device-Uuid' => $devB['device']->device_uuid];
        $this->getJson('/api/bchat/rooms', $headersB)->assertStatus(200);
        $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}", $headersB)->assertStatus(200);
        $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", $headersB)->assertStatus(200);

        $rawMsg = 'pesan-dari-device-b';
        $this->postJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($rawMsg),
            'payload_hash_sha256' => hash('sha256', $rawMsg),
            'client_sent_at'      => now()->toIso8601String(),
        ], $headersB)->assertStatus(201);

        // Device partner tetap dapat berkomunikasi di room
        Sanctum::actingAs($ctx['dosen']);
        $this->getJson("/api/bchat/rooms/{$ctx['room']->room_uuid}/messages", [
            'X-Bchat-Device-Uuid' => $partnerDev['device']->device_uuid,
        ])->assertStatus(200);
    }

    /**
     * Skenario 7: Tantangan BchatWsAuthChallenge ISSUED milik perangkat yang dicabut
     * otomatis menjadi EXPIRED dan /broadcasting/auth menolaknya dengan HTTP 403.
     */
    public function test_07_revoked_device_pending_ws_auth_challenge_expired_and_broadcasting_auth_rejected(): void
    {
        config(['broadcasting.default' => 'reverb']);
        require base_path('routes/channels.php');

        $ctx = $this->createStudentAdvisorRoom();
        $devA = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 1, 'Device A');
        $channelName = 'private-bchat.rooms.' . $ctx['room']->room_uuid;
        $socketId = '9876.5432';

        Sanctum::actingAs($ctx['mhs']);

        // 1. Kontrol positif: sebelum revoke, challenge sah dapat lolos /broadcasting/auth (200)
        $chRes1 = $this->postJson('/api/bchat/broadcasting/challenge', [
            'device_uuid'  => $devA['device']->device_uuid,
            'socket_id'    => $socketId,
            'channel_name' => $channelName,
        ], ['X-Bchat-Device-Uuid' => $devA['device']->device_uuid]);
        $chRes1->assertStatus(201);
        $data1 = $chRes1->json('data');
        $sig1Hex = bin2hex(sodium_crypto_sign_detached(hex2bin((string) $data1['payload_hex']), $devA['secret_key']));

        $this->postJson('/broadcasting/auth', [
            'socket_id'    => $socketId,
            'channel_name' => $channelName,
        ], [
            'X-Bchat-Device-Uuid'    => $devA['device']->device_uuid,
            'X-Bchat-Challenge-Uuid' => $data1['challenge_uuid'],
            'X-Bchat-Signature'      => $sig1Hex,
        ])->assertStatus(200);

        // 2. Terbitkan challenge kedua berstatus ISSUED lalu cabut Device A
        $chRes2 = $this->postJson('/api/bchat/broadcasting/challenge', [
            'device_uuid'  => $devA['device']->device_uuid,
            'socket_id'    => $socketId,
            'channel_name' => $channelName,
        ], ['X-Bchat-Device-Uuid' => $devA['device']->device_uuid]);
        $chRes2->assertStatus(201);
        $data2 = $chRes2->json('data');

        $pendingChallenge = BchatWsAuthChallenge::where('challenge_uuid', $data2['challenge_uuid'])->firstOrFail();
        $this->assertSame('ISSUED', $pendingChallenge->status);

        $stepUp = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $devA['device']->device_uuid,
        ]);
        $this->postJson("/api/bchat/devices/{$devA['device']->device_uuid}/revoke", [
            'step_up_token' => $stepUp->json('data.step_up_token'),
            'reason'        => 'USER_REVOCATION',
        ])->assertStatus(200);

        // Challenge ISSUED wajib otomatis menjadi EXPIRED
        $this->assertSame('EXPIRED', $pendingChallenge->fresh()->status);

        // Upaya memakai challenge (atau signature sah perangkat lama) di /broadcasting/auth wajib ditolak 403
        $sig2Hex = bin2hex(sodium_crypto_sign_detached(hex2bin((string) $data2['payload_hex']), $devA['secret_key']));
        $this->postJson('/broadcasting/auth', [
            'socket_id'    => $socketId,
            'channel_name' => $channelName,
        ], [
            'X-Bchat-Device-Uuid'    => $devA['device']->device_uuid,
            'X-Bchat-Challenge-Uuid' => $data2['challenge_uuid'],
            'X-Bchat-Signature'      => $sig2Hex,
        ])->assertStatus(403);
    }

    /**
     * Skenario 8: History transfer REQUESTED/READY yang melibatkan perangkat dicabut (source maupun recipient)
     * otomatis dibatalkan dengan snapshot_ciphertext = null.
     */
    public function test_08_revoking_device_cancels_active_history_transfers_for_source_and_recipient_and_wipes_ciphertext(): void
    {
        $ctx = $this->createStudentAdvisorRoom();
        $devA = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 1, 'Device A');
        $devB = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 2, 'Device B');
        $devC = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 3, 'Device C');

        $asSource = BchatHistoryTransfer::create([
            'transfer_uuid'                  => (string) Str::uuid(),
            'user_id'                        => $ctx['mhs']->id,
            'room_id'                        => $ctx['room']->id,
            'room_uuid'                      => $ctx['room']->room_uuid,
            'recipient_device_id'            => $devB['device']->id,
            'recipient_device_uuid'          => $devB['device']->device_uuid,
            'source_device_id'               => $devA['device']->id,
            'source_device_uuid'             => $devA['device']->device_uuid,
            'key_exchange_algorithm'         => 'ECDH-P256',
            'recipient_ephemeral_public_key' => str_repeat('04', 65),
            'transfer_nonce'                 => bin2hex(random_bytes(32)),
            'request_signature'              => base64_encode(str_repeat('1', 64)),
            'status'                         => 'REQUESTED',
            'expires_at'                     => now()->addMinutes(10),
        ]);

        $asRecipientReady = BchatHistoryTransfer::create([
            'transfer_uuid'                  => (string) Str::uuid(),
            'user_id'                        => $ctx['mhs']->id,
            'room_id'                        => $ctx['room']->id,
            'room_uuid'                      => $ctx['room']->room_uuid,
            'recipient_device_id'            => $devA['device']->id,
            'recipient_device_uuid'          => $devA['device']->device_uuid,
            'source_device_id'               => $devC['device']->id,
            'source_device_uuid'             => $devC['device']->device_uuid,
            'key_exchange_algorithm'         => 'ECDH-P256',
            'recipient_ephemeral_public_key' => str_repeat('04', 65),
            'transfer_nonce'                 => bin2hex(random_bytes(32)),
            'request_signature'              => base64_encode(str_repeat('2', 64)),
            'status'                         => 'READY',
            'snapshot_ciphertext'            => base64_encode('sensitive-history-snapshot'),
            'snapshot_hash_sha256'           => hash('sha256', 'sensitive-history-snapshot'),
            'expires_at'                     => now()->addMinutes(10),
        ]);

        $completedHist = BchatHistoryTransfer::create([
            'transfer_uuid'                  => (string) Str::uuid(),
            'user_id'                        => $ctx['mhs']->id,
            'room_id'                        => $ctx['room']->id,
            'room_uuid'                      => $ctx['room']->room_uuid,
            'recipient_device_id'            => $devA['device']->id,
            'recipient_device_uuid'          => $devA['device']->device_uuid,
            'source_device_id'               => $devB['device']->id,
            'source_device_uuid'             => $devB['device']->device_uuid,
            'key_exchange_algorithm'         => 'ECDH-P256',
            'recipient_ephemeral_public_key' => str_repeat('04', 65),
            'transfer_nonce'                 => bin2hex(random_bytes(32)),
            'request_signature'              => base64_encode(str_repeat('3', 64)),
            'status'                         => 'COMPLETED',
            'snapshot_ciphertext'            => null,
            'completed_at'                   => now()->subMinutes(5),
            'expires_at'                     => now()->addMinutes(5),
        ]);

        Sanctum::actingAs($ctx['mhs']);
        $stepUp = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $devA['device']->device_uuid,
        ])->assertStatus(200);

        $this->postJson("/api/bchat/devices/{$devA['device']->device_uuid}/revoke", [
            'step_up_token' => $stepUp->json('data.step_up_token'),
            'reason'        => 'USER_REVOCATION',
        ])->assertStatus(200);

        $freshSource = $asSource->fresh();
        $this->assertSame('CANCELLED', $freshSource->status);
        $this->assertNotNull($freshSource->cancelled_at);
        $this->assertNull($freshSource->snapshot_ciphertext);

        $freshRecip = $asRecipientReady->fresh();
        $this->assertSame('CANCELLED', $freshRecip->status);
        $this->assertNotNull($freshRecip->cancelled_at);
        $this->assertNull($freshRecip->snapshot_ciphertext);

        // Status COMPLETED historis tetap dipertahankan
        $this->assertSame('COMPLETED', $completedHist->fresh()->status);
    }

    /**
     * Skenario 9: revokeDevice() ditolak HTTP 409 REVOKE_BLOCKED_PENDING_COMMIT saat ada commit PENDING_ACKS
     * dan tidak mengonsumsi step_up_token.
     */
    public function test_09_revoke_blocked_with_409_during_pending_commit_without_consuming_step_up_token(): void
    {
        $ctx = $this->createStudentAdvisorRoom();
        $devA = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 1, 'Device A');

        $pendingCommit = BchatCommit::create([
            'commit_uuid'      => (string) Str::uuid(),
            'room_id'          => $ctx['room']->id,
            'session_id'       => $ctx['session']->id,
            'sender_user_id'   => $ctx['mhs']->id,
            'sender_device_id' => $devA['device']->id,
            'from_epoch'       => 1,
            'to_epoch'         => 2,
            'commit_message'   => base64_encode('pending-commit-wire'),
            'commit_hash'      => hash('sha256', 'pending-commit-wire'),
            'status'           => 'PENDING_ACKS',
        ]);

        Sanctum::actingAs($ctx['mhs']);
        $stepUpRes = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $devA['device']->device_uuid,
        ])->assertStatus(200);

        $plainToken = (string) $stepUpRes->json('data.step_up_token');
        $tokenRow = BchatStepUpToken::where('token_hash', hash('sha256', $plainToken))->firstOrFail();
        $this->assertFalse((bool) $tokenRow->is_consumed);

        // Upaya revoke saat PENDING_ACKS wajib ditolak 409 tanpa mengonsumsi token
        $blockedRes = $this->postJson("/api/bchat/devices/{$devA['device']->device_uuid}/revoke", [
            'step_up_token' => $plainToken,
            'reason'        => 'USER_REVOCATION',
        ]);
        $blockedRes->assertStatus(409)
            ->assertJson(['error_code' => 'REVOKE_BLOCKED_PENDING_COMMIT']);

        $this->assertSame('ACTIVE', $devA['device']->fresh()->status);
        $this->assertFalse((bool) $tokenRow->fresh()->is_consumed);
        $this->assertNull($tokenRow->fresh()->consumed_at);

        // Setelah commit menjadi ACTIVE, token yang sama tetap sah dipakai satu kali
        $pendingCommit->update([
            'status'                  => 'ACTIVE',
            'transition_completed_at' => now(),
        ]);

        $this->postJson("/api/bchat/devices/{$devA['device']->device_uuid}/revoke", [
            'step_up_token' => $plainToken,
            'reason'        => 'USER_REVOCATION',
        ])->assertStatus(200);

        $this->assertSame('REVOKED', $devA['device']->fresh()->status);
        $this->assertTrue((bool) $tokenRow->fresh()->is_consumed);
        $this->assertNotNull($tokenRow->fresh()->consumed_at);
    }

    /**
     * Skenario 10: revokeDevice() dengan step_up_token valid mengeksekusi atomik, menolak tanpa step-up,
     * serta menolak replay step_up_token yang sudah terpakai.
     */
    public function test_10_revoke_with_step_up_token_succeeds_atomically_and_marks_token_consumed(): void
    {
        $ctx = $this->createStudentAdvisorRoom();
        $devA = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 1, 'Device A');
        $devB = $this->createDeviceForUser($ctx['mhs'], 'ACTIVE', true, 2, 'Device B');

        Sanctum::actingAs($ctx['mhs']);

        // 1. Tanpa password maupun step_up_token -> wajib ditolak 403 STEP_UP_REQUIRED
        $this->postJson("/api/bchat/devices/{$devA['device']->device_uuid}/revoke", [
            'reason' => 'USER_REVOCATION',
        ])->assertStatus(403)
            ->assertJson(['error_code' => 'STEP_UP_REQUIRED']);
        $this->assertSame('ACTIVE', $devA['device']->fresh()->status);

        // 2. Step-up token valid -> sukses 200 & token dikonsumsi
        $stepUpRes = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $devA['device']->device_uuid,
        ])->assertStatus(200);
        $plainToken = (string) $stepUpRes->json('data.step_up_token');
        $tokenRow = BchatStepUpToken::where('token_hash', hash('sha256', $plainToken))->firstOrFail();

        $this->postJson("/api/bchat/devices/{$devA['device']->device_uuid}/revoke", [
            'step_up_token' => $plainToken,
            'reason'        => 'USER_REVOCATION',
        ])->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'data'   => [
                    'device_uuid' => $devA['device']->device_uuid,
                    'status'      => 'REVOKED',
                ],
            ]);

        $this->assertSame('REVOKED', $devA['device']->fresh()->status);
        $this->assertNotNull($devA['device']->fresh()->revoked_at);
        $this->assertTrue((bool) $tokenRow->fresh()->is_consumed);
        $this->assertNotNull($tokenRow->fresh()->consumed_at);

        // 3. Replay token yang sudah consumed untuk mencabut Device B -> ditolak 403 INVALID_STEP_UP_TOKEN
        $this->postJson("/api/bchat/devices/{$devB['device']->device_uuid}/revoke", [
            'step_up_token' => $plainToken,
            'reason'        => 'USER_REVOCATION',
        ])->assertStatus(403)
            ->assertJson(['error_code' => 'INVALID_STEP_UP_TOKEN']);
        $this->assertSame('ACTIVE', $devB['device']->fresh()->status);
    }

    /**
     * Skenario 11: Managed Replacement ditolak HTTP 409 MANAGED_REPLACEMENT_BLOCKED_ACTIVE_ROOM pada room ACTIVE,
     * namun tetap diizinkan saat fase onboarding (PENDING_WELCOME_ACK) sebelum aktivasi room.
     */
    public function test_11_managed_replacement_blocked_in_active_room_but_allowed_during_pending_welcome_ack(): void
    {
        // Kasus A: Room ACTIVE -> Managed Replacement wajib ditolak 409
        $ctxActive = $this->createStudentAdvisorRoom('ACTIVE', 'AKTIF', 1, 0, 'ACTIVE');
        $oldActiveDev = $this->createDeviceForUser($ctxActive['mhs'], 'ACTIVE', true, 1, 'Old Active');

        Sanctum::actingAs($ctxActive['mhs']);

        $newKp1 = sodium_crypto_sign_keypair();
        $newPub1 = sodium_crypto_sign_publickey($newKp1);
        $newSec1 = sodium_crypto_sign_secretkey($newKp1);
        $newUuid1 = (string) Str::uuid();

        $stepUp1 = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $newUuid1,
        ])->assertStatus(200);

        $nonceRes1 = $this->postJson('/api/bchat/devices/registration-nonce', [
            'step_up_token' => $stepUp1->json('data.step_up_token'),
            'device_uuid'   => $newUuid1,
            'public_key'    => bin2hex($newPub1),
        ])->assertStatus(200);
        $nonce1 = $nonceRes1->json('data');

        $popPayload1 = BchatPopVerificationService::buildPayload(
            userId: $ctxActive['mhs']->id,
            deviceUuid: $newUuid1,
            nonceHexOrBin: $nonce1['registration_nonce'],
            issuedAt: (int) $nonce1['issued_at'],
            publicKeyHexOrBin: bin2hex($newPub1)
        );
        $popSig1 = sodium_crypto_sign_detached($popPayload1, $newSec1);

        $blockedReplaceRes = $this->postJson('/api/bchat/devices/register', [
            'nonce_uuid'                  => $nonce1['nonce_uuid'],
            'pop_payload'                 => bin2hex($popPayload1),
            'pop_signature'               => bin2hex($popSig1),
            'device_name'                 => 'Replacement Attempt Blocked',
            'registration_mode'           => 'MANAGED_REPLACEMENT',
            'confirm_replacement'         => true,
            'expected_active_device_uuid' => $oldActiveDev['device']->device_uuid,
        ]);
        $blockedReplaceRes->assertStatus(409)
            ->assertJson(['error_code' => 'MANAGED_REPLACEMENT_BLOCKED_ACTIVE_ROOM']);

        $this->assertSame('ACTIVE', $oldActiveDev['device']->fresh()->status);
        $this->assertNull(BchatUserDevice::where('device_uuid', $newUuid1)->first());
        $this->assertSame('ISSUED', BchatRegistrationNonce::where('nonce_uuid', $nonce1['nonce_uuid'])->firstOrFail()->status);

        // Kasus B: Room PENDING_WELCOME_ACK (belum aktif & tanpa commit PENDING_ACKS) -> Managed Replacement diizinkan
        $ctxPending = $this->createStudentAdvisorRoom('PENDING_WELCOME_ACK', 'AKTIF', 0, 0, 'PENDING');
        $oldOnboardingDev = $this->createDeviceForUser($ctxPending['mhs'], 'ACTIVE', true, 1, 'Old Onboarding');

        Sanctum::actingAs($ctxPending['mhs']);

        $newKp2 = sodium_crypto_sign_keypair();
        $newPub2 = sodium_crypto_sign_publickey($newKp2);
        $newSec2 = sodium_crypto_sign_secretkey($newKp2);
        $newUuid2 = (string) Str::uuid();

        $stepUp2 = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $newUuid2,
        ])->assertStatus(200);

        $nonceRes2 = $this->postJson('/api/bchat/devices/registration-nonce', [
            'step_up_token' => $stepUp2->json('data.step_up_token'),
            'device_uuid'   => $newUuid2,
            'public_key'    => bin2hex($newPub2),
        ])->assertStatus(200);
        $nonce2 = $nonceRes2->json('data');

        $popPayload2 = BchatPopVerificationService::buildPayload(
            userId: $ctxPending['mhs']->id,
            deviceUuid: $newUuid2,
            nonceHexOrBin: $nonce2['registration_nonce'],
            issuedAt: (int) $nonce2['issued_at'],
            publicKeyHexOrBin: bin2hex($newPub2)
        );
        $popSig2 = sodium_crypto_sign_detached($popPayload2, $newSec2);

        $allowedReplaceRes = $this->postJson('/api/bchat/devices/register', [
            'nonce_uuid'                  => $nonce2['nonce_uuid'],
            'pop_payload'                 => bin2hex($popPayload2),
            'pop_signature'               => bin2hex($popSig2),
            'device_name'                 => 'Replacement Allowed Onboarding',
            'registration_mode'           => 'MANAGED_REPLACEMENT',
            'confirm_replacement'         => true,
            'expected_active_device_uuid' => $oldOnboardingDev['device']->device_uuid,
        ]);
        $allowedReplaceRes->assertStatus(201)
            ->assertJson([
                'status' => 'success',
                'data'   => [
                    'device_uuid'    => $newUuid2,
                    'status'         => 'ACTIVE',
                    'is_replacement' => true,
                ],
            ]);

        $this->assertSame('REVOKED', $oldOnboardingDev['device']->fresh()->status);
        $this->assertSame('MANAGED_REPLACEMENT', $oldOnboardingDev['device']->fresh()->revocation_reason);
    }

    /**
     * Skenario 12: revokeDevice() tidak memutasi ruang ARCHIVED_READONLY beserta commit, sesi, dan pesannya,
     * serta perangkat sah yang tersisa tetap dapat membaca riwayat ruang arsip tersebut.
     */
    public function test_12_revoke_does_not_mutate_archived_readonly_room_and_remaining_device_still_reads_it(): void
    {
        $ctxArchived = $this->createStudentAdvisorRoom('ARCHIVED_READONLY', 'DIGANTI', 2, 1, 'ARCHIVED');
        $devA = $this->createDeviceForUser($ctxArchived['mhs'], 'ACTIVE', true, 1, 'Device A');
        $devB = $this->createDeviceForUser($ctxArchived['mhs'], 'ACTIVE', true, 2, 'Device B');

        $archivedMsg = BchatMessage::create([
            'room_id'             => $ctxArchived['room']->id,
            'session_id'          => $ctxArchived['session']->id,
            'server_sequence'     => 1,
            'message_uuid'        => (string) Str::uuid(),
            'sender_id'           => $ctxArchived['mhs']->id,
            'epoch'               => 2,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode('archived-secret'),
            'payload_hash_sha256' => hash('sha256', 'archived-secret'),
            'client_sent_at'      => now()->subHour(),
        ]);

        $archivedCommit = BchatCommit::create([
            'commit_uuid'      => (string) Str::uuid(),
            'room_id'          => $ctxArchived['room']->id,
            'session_id'       => $ctxArchived['session']->id,
            'sender_user_id'   => $ctxArchived['mhs']->id,
            'sender_device_id' => $devA['device']->id,
            'from_epoch'       => 1,
            'to_epoch'         => 2,
            'commit_message'   => base64_encode('archived-commit'),
            'commit_hash'      => hash('sha256', 'archived-commit'),
            'status'           => 'ACTIVE',
        ]);

        $roomBefore = $ctxArchived['room']->fresh();
        $sessionBefore = $ctxArchived['session']->fresh();
        $msgBefore = $archivedMsg->fresh();
        $commitBefore = $archivedCommit->fresh();

        Sanctum::actingAs($ctxArchived['mhs']);
        $stepUpRes = $this->postJson('/api/bchat/devices/step-up', [
            'password'    => 'RahasiaBchat123!',
            'device_uuid' => $devA['device']->device_uuid,
        ])->assertStatus(200);

        $this->postJson("/api/bchat/devices/{$devA['device']->device_uuid}/revoke", [
            'step_up_token' => $stepUpRes->json('data.step_up_token'),
            'reason'        => 'USER_REVOCATION',
        ])->assertStatus(200);

        $this->assertSame('REVOKED', $devA['device']->fresh()->status);

        // Ruang ARCHIVED_READONLY dan seluruh entitasnya wajib 100% tidak bermutasi
        $roomAfter = $ctxArchived['room']->fresh();
        $sessionAfter = $ctxArchived['session']->fresh();
        $msgAfter = $archivedMsg->fresh();
        $commitAfter = $archivedCommit->fresh();

        $this->assertSame('ARCHIVED_READONLY', $roomAfter->status);
        $this->assertSame($roomBefore->current_epoch, $roomAfter->current_epoch);
        $this->assertSame($roomBefore->current_sequence, $roomAfter->current_sequence);
        $this->assertSame((string) $roomBefore->updated_at, (string) $roomAfter->updated_at);
        $this->assertSame('ARCHIVED', $sessionAfter->status);
        $this->assertSame($sessionBefore->current_sequence, $sessionAfter->current_sequence);
        $this->assertSame($msgBefore->ciphertext_payload, $msgAfter->ciphertext_payload);
        $this->assertSame('ACTIVE', $commitAfter->status);
        $this->assertSame($commitBefore->commit_hash, $commitAfter->commit_hash);

        // Perangkat sah B tetap dapat membaca daftar room arsip & riwayat pesannya, namun menulis tetap ditolak
        $headersB = ['X-Bchat-Device-Uuid' => $devB['device']->device_uuid];
        $this->getJson("/api/bchat/rooms/{$ctxArchived['room']->room_uuid}", $headersB)->assertStatus(200);
        $this->getJson("/api/bchat/rooms/{$ctxArchived['room']->room_uuid}/messages", $headersB)
            ->assertStatus(200)
            ->assertJsonCount(1, 'data');

        $rawAttempt = 'write-on-archived';
        $this->postJson("/api/bchat/rooms/{$ctxArchived['room']->room_uuid}/messages", [
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 2,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($rawAttempt),
            'payload_hash_sha256' => hash('sha256', $rawAttempt),
            'client_sent_at'      => now()->toIso8601String(),
        ], $headersB)->assertStatus(403);
    }
}
