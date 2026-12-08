<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Constants\AcademicConstant;
use App\Models\Admin;
use App\Models\BchatAttachment;
use App\Models\BchatAttachmentChunk;
use App\Models\BchatCommit;
use App\Models\BchatCommitAck;
use App\Models\BchatKeyPackage;
use App\Models\BchatMessage;
use App\Models\BchatProvisioningOutbox;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatUploadSession;
use App\Models\BchatUserDevice;
use App\Models\BchatWelcomeChallenge;
use App\Models\Dosen;
use App\Models\DosenPembimbing;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Models\User;
use App\Policies\BchatRoomPolicy;
use App\Services\BchatAttachmentService;
use App\Services\BchatProvisioningOutboxService;
use App\Services\BchatProvisioningWorkerService;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use RuntimeException;
use Tests\TestCase;

/**
 * Pengujian terarah P0-A B-CHAT pada database manajemen_skripsi_test:
 * 1. Sinkronisasi pergantian dosen pembimbing (DIGANTI) & pembatalan (DIBATALKAN).
 * 2. Pengarsipan room lama ke ARCHIVED_READONLY dengan retensi histori penuh & pemblokiran tulis.
 * 3. Provisioning room pengganti terisolasi via outbox/worker beserta idempotensi, retry, & rollback atomik.
 * 4. Penolakan mutlak akses Administrator di seluruh endpoint B-CHAT.
 */
class BchatAdvisorReplacementAndAdminAccessFeatureTest extends TestCase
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

        Storage::fake('local');
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    // =========================================================================
    // FIXTURE HELPERS
    // =========================================================================

    private function buatAdmin(): array
    {
        $user = User::factory()->create([
            'role'        => 'admin',
            'nomor_induk' => 'ADM_' . uniqid(),
            'name'        => 'Admin P0A Test',
        ]);

        $admin = Admin::create([
            'users_id'   => $user->id,
            'nama_admin' => 'Admin P0A Test',
        ]);

        return compact('user', 'admin');
    }

    private function buatMahasiswa(): array
    {
        $nim = (string) random_int(1000000000, 9999999999);
        $user = User::factory()->create([
            'role'        => 'mahasiswa',
            'nomor_induk' => $nim,
            'name'        => 'Mahasiswa ' . $nim,
        ]);

        $prodi = 'Informatika';
        $fakultas = AcademicConstant::getFakultasForProdi($prodi) ?? 'Fakultas Sains dan Teknologi';

        $mahasiswa = Mahasiswa::create([
            'user_id'        => $user->id,
            'NIM'            => $nim,
            'nama_mahasiswa' => 'Mahasiswa ' . $nim,
            'prodi'          => $prodi,
            'fakultas'       => $fakultas,
        ]);

        return compact('user', 'mahasiswa');
    }

    private function buatDosen(string $label = 'Dosen'): array
    {
        $nidn = (string) random_int(1000000000, 9999999999);
        $user = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => $nidn,
            'name'        => "{$label} {$nidn}",
        ]);

        $dosen = Dosen::create([
            'user_id'    => $user->id,
            'NIDN'       => $nidn,
            'nama_dosen' => "{$label} {$nidn}",
            'prodi'      => 'Informatika',
        ]);

        return compact('user', 'dosen');
    }

    private function buatDeviceAktif(User $user): array
    {
        $keypair = sodium_crypto_sign_keypair();
        $secretKey = sodium_crypto_sign_secretkey($keypair);
        $publicKey = sodium_crypto_sign_publickey($keypair);

        $device = BchatUserDevice::create([
            'user_id'                => $user->id,
            'device_uuid'            => (string) Str::uuid(),
            'device_name'            => 'Device ' . $user->role,
            'key_version'            => 1,
            'public_key'             => bin2hex($publicKey),
            'public_key_fingerprint' => hash('sha256', $publicKey),
            'status'                 => 'ACTIVE',
            'is_trusted'             => true,
            'trusted_at'             => now(),
            'last_active_at'         => now(),
        ]);

        return compact('device', 'secretKey', 'publicKey');
    }

    private function buatRoomAktifDenganRiwayat(
        Mahasiswa $mahasiswa,
        User $mhsUser,
        BchatUserDevice $mhsDevice,
        Dosen $dosen,
        User $dosUser,
        string $tahap = 'proposal',
        int $pembimbingKe = 1,
        ?SkSkripsiDokumen $skDokumen = null
    ): array {
        $skripsi = $skDokumen
            ? Skripsi::findOrFail($skDokumen->skripsi_id)
            : Skripsi::create([
                'id_mahasiswa' => $mahasiswa->id_mahasiswa,
                'judul'        => 'Judul Skripsi P0-A ' . Str::random(6),
                'status_judul' => 'disetujui',
            ]);

        $penugasan = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsi->id_skripsi,
            'tahap'            => $tahap,
            'pembimbing_ke'    => $pembimbingKe,
            'dosen_id'         => $dosen->id_dosen,
            'sk_dokumen_id'    => $skDokumen?->id,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->subDays(10)->toDateString(),
        ]);

        if ($tahap === 'proposal') {
            DosenPembimbing::updateOrCreate(
                ['id_skripsi' => $skripsi->id_skripsi],
                ['id_dosen' => $dosen->id_dosen]
            );
        }

        $oldGroupIdHash = hash('sha256', 'old_group_state_' . Str::random(12));

        $room = BchatRoom::create([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $penugasan->id,
            'tahap'                   => $tahap,
            'pembimbing_ke'           => $pembimbingKe,
            'current_sequence'        => 2,
            'status'                  => 'ACTIVE',
            'current_epoch'           => 2,
            'group_id_hash'           => $oldGroupIdHash,
        ]);

        $mhsMember = BchatRoomMember::create([
            'room_id'         => $room->id,
            'user_id'         => $mhsUser->id,
            'role'            => 'mahasiswa',
            'is_initiator'    => true,
            'is_active'       => true,
            'joined_at_epoch' => 1,
            'welcome_ack_at'  => now()->subDays(9),
        ]);

        $dosMember = BchatRoomMember::create([
            'room_id'         => $room->id,
            'user_id'         => $dosUser->id,
            'role'            => 'dosen_pembimbing',
            'is_initiator'    => false,
            'is_active'       => true,
            'joined_at_epoch' => 1,
            'welcome_ack_at'  => now()->subDays(9),
        ]);

        $sessionActive = BchatRoomSession::create([
            'session_uuid'       => (string) Str::uuid(),
            'room_id'            => $room->id,
            'generation_number'  => 1,
            'status'             => 'ACTIVE',
            'group_id_hash'      => $oldGroupIdHash,
            'start_epoch'        => 1,
            'start_sequence'     => 1,
            'current_sequence'   => 2,
            'created_by_user_id' => $mhsUser->id,
            'activated_at'       => now()->subDays(9),
        ]);

        $message1 = BchatMessage::create([
            'room_id'             => $room->id,
            'session_id'          => $sessionActive->id,
            'server_sequence'     => 1,
            'message_uuid'        => (string) Str::uuid(),
            'sender_id'           => $mhsUser->id,
            'epoch'               => 2,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => 'historis_ciphertext_bimbingan_1',
            'payload_hash_sha256' => hash('sha256', 'historis_ciphertext_bimbingan_1'),
            'client_sent_at'      => now()->subDays(5),
        ]);

        // Lampiran terenkripsi at-rest yang sudah ATTACHED ke pesan #2
        $rawChunk = random_bytes(64);
        $storedChunk = app(BchatAttachmentService::class)->storeCiphertextChunk($rawChunk);

        $uploadSessionCompleted = BchatUploadSession::create([
            'session_uuid' => (string) Str::uuid(),
            'room_id'      => $room->id,
            'user_id'      => $mhsUser->id,
            'total_bytes'  => strlen($rawChunk),
            'total_chunks' => 1,
            'status'       => 'COMPLETED',
            'expires_at'   => now()->addHour(),
        ]);

        $message2 = BchatMessage::create([
            'room_id'             => $room->id,
            'session_id'          => $sessionActive->id,
            'server_sequence'     => 2,
            'message_uuid'        => (string) Str::uuid(),
            'sender_id'           => $dosUser->id,
            'epoch'               => 2,
            'generation'          => 0,
            'content_type'        => 2,
            'ciphertext_payload'  => 'historis_ciphertext_manifest_2',
            'payload_hash_sha256' => hash('sha256', 'historis_ciphertext_manifest_2'),
            'client_sent_at'      => now()->subDays(4),
        ]);

        $attachment = BchatAttachment::create([
            'attachment_uuid'   => (string) Str::uuid(),
            'upload_session_id' => $uploadSessionCompleted->id,
            'room_id'           => $room->id,
            'session_id'        => $sessionActive->id,
            'message_id'        => $message2->id,
            'plaintext_bytes'   => 36,
            'ciphertext_bytes'  => strlen($rawChunk),
            'total_chunks'      => 1,
            'file_hash_sha256'  => hash('sha256', 'plaintext_mock'),
            'status'            => 'ATTACHED',
        ]);

        BchatAttachmentChunk::create([
            'attachment_id'       => $attachment->id,
            'chunk_index'         => 0,
            'storage_path'        => $storedChunk['storage_path'],
            'storage_hash_sha256' => $storedChunk['storage_hash_sha256'],
            'payload_length'      => $storedChunk['payload_length'],
        ]);

        // Bukti MLS Commit ACTIVE & ACK yang harus tetap terjaga
        $commitBytes = 'historical_commit_wire_epoch_1_to_2_' . Str::random(12);
        $activeCommit = BchatCommit::create([
            'commit_uuid'             => (string) Str::uuid(),
            'room_id'                 => $room->id,
            'session_id'              => $sessionActive->id,
            'sender_user_id'          => $mhsUser->id,
            'sender_device_id'        => $mhsDevice->id,
            'from_epoch'              => 1,
            'to_epoch'                => 2,
            'commit_message'          => $commitBytes,
            'commit_hash'             => hash('sha256', $commitBytes),
            'status'                  => 'ACTIVE',
            'transition_completed_at' => now()->subDays(6),
        ]);

        $commitAck = BchatCommitAck::create([
            'commit_id'         => $activeCommit->id,
            'device_id'         => $mhsDevice->id,
            'user_id'           => $mhsUser->id,
            'ack_type'          => 'COMMIT_ACK',
            'acked_epoch'       => 2,
            'signature'         => str_repeat('a', 128),
            'canonical_payload' => 'ack_payload_proof',
            'acked_at'          => now()->subDays(6),
        ]);

        // Operasi yang masih menggantung untuk memverifikasi penghentian operasi tertunda saat pengarsipan
        $pendingUploadSession = BchatUploadSession::create([
            'session_uuid' => (string) Str::uuid(),
            'room_id'      => $room->id,
            'user_id'      => $mhsUser->id,
            'total_bytes'  => 128,
            'total_chunks' => 1,
            'status'       => 'UPLOADING',
            'expires_at'   => now()->addMinutes(60),
        ]);

        return [
            'skripsi'              => $skripsi,
            'penugasan'            => $penugasan,
            'room'                 => $room,
            'mhsMember'            => $mhsMember,
            'dosMember'            => $dosMember,
            'sessionActive'        => $sessionActive,
            'messages'             => [$message1, $message2],
            'attachment'           => $attachment,
            'rawChunk'             => $rawChunk,
            'activeCommit'         => $activeCommit,
            'commitAck'            => $commitAck,
            'pendingUploadSession' => $pendingUploadSession,
        ];
    }

    private function buatSkDokumenTerverifikasi(
        Mahasiswa $mahasiswa,
        Skripsi $skripsi,
        Dosen $dosen1,
        ?Dosen $dosen2 = null,
        ?User $adminUser = null
    ): SkSkripsiDokumen {
        $adminId = $adminUser?->id;

        SkSkripsiDokumen::where('skripsi_id', $skripsi->id_skripsi)
            ->where('is_terkini', true)
            ->update(['is_terkini' => false]);

        return SkSkripsiDokumen::create([
            'skripsi_id'        => $skripsi->id_skripsi,
            'mahasiswa_id'      => $mahasiswa->id_mahasiswa,
            'versi_ke'          => ((int) SkSkripsiDokumen::where('skripsi_id', $skripsi->id_skripsi)->max('versi_ke')) + 1,
            'is_terkini'        => true,
            'nomor_sk'          => 'SK/' . Str::upper(Str::random(6)) . '/2026',
            'tanggal_sk'        => now()->toDateString(),
            'file_path'         => 'sk_dokumen/' . Str::uuid() . '.pdf',
            'file_hash_sha256'  => hash('sha256', Str::random(16)),
            'file_size_bytes'   => 102400,
            'status_dokumen'    => 'TERVERIFIKASI',
            'admin_id'          => $adminId,
            'diperiksa_at'      => now(),
            'dosen_1_usulan_id' => $dosen1->id_dosen,
            'dosen_2_usulan_id' => $dosen2?->id_dosen,
        ]);
    }

    // =========================================================================
    // SKENARIO 1: PERGANTIAN DOSEN (PROPOSAL) — ATOMIC REPLACE + ARSIP READ-ONLY
    // =========================================================================

    public function test_01_proposal_replacement_archives_old_room_preserves_history_blocks_writes_and_provisions_isolated_new_room(): void
    {
        ['user' => $adminUser] = $this->buatAdmin();
        ['user' => $mhsUser, 'mahasiswa' => $mahasiswa] = $this->buatMahasiswa();
        ['user' => $dosOldUser, 'dosen' => $dosOld] = $this->buatDosen('DosenLama');
        ['user' => $dosNewUser, 'dosen' => $dosNew] = $this->buatDosen('DosenPengganti');

        $mhsDev = $this->buatDeviceAktif($mhsUser);
        $dosOldDev = $this->buatDeviceAktif($dosOldUser);
        $dosNewDev = $this->buatDeviceAktif($dosNewUser);

        $fixture = $this->buatRoomAktifDenganRiwayat(
            $mahasiswa,
            $mhsUser,
            $mhsDev['device'],
            $dosOld,
            $dosOldUser,
            'proposal',
            1
        );

        /** @var PenugasanPembimbing $oldPenugasan */
        $oldPenugasan = $fixture['penugasan'];
        /** @var BchatRoom $oldRoom */
        $oldRoom = $fixture['room'];
        /** @var BchatAttachment $oldAttachment */
        $oldAttachment = $fixture['attachment'];
        /** @var BchatUploadSession $pendingUploadSession */
        $pendingUploadSession = $fixture['pendingUploadSession'];

        // 1. Admin melakukan pergantian pembimbing secara atomik
        Sanctum::actingAs($adminUser);
        $replaceRes = $this->postJson("/api/admin/penugasan-pembimbing/{$oldPenugasan->id}/ganti", [
            'dosen_id' => $dosNew->id_dosen,
            'alasan'   => 'Dosen pembimbing sebelumnya mendapat tugas belajar.',
        ]);

        $replaceRes->assertStatus(201)
            ->assertJson([
                'status' => 'success',
            ]);

        // 2. Verifikasi status penugasan lama = DIGANTI & tertaut ke penugasan baru
        $oldPenugasanFresh = $oldPenugasan->fresh();
        $this->assertSame('DIGANTI', $oldPenugasanFresh->status_penugasan);
        $this->assertNotNull($oldPenugasanFresh->tanggal_selesai);
        $this->assertNotNull($oldPenugasanFresh->digantikan_oleh_id);

        $newPenugasan = PenugasanPembimbing::findOrFail($oldPenugasanFresh->digantikan_oleh_id);
        $this->assertSame('AKTIF', $newPenugasan->status_penugasan);
        $this->assertSame((int) $dosNew->id_dosen, (int) $newPenugasan->dosen_id);
        $this->assertSame('proposal', $newPenugasan->tahap);
        $this->assertSame(1, (int) $newPenugasan->pembimbing_ke);

        // Tabel legacy proposal ter-update ke dosen pengganti
        $this->assertDatabaseHas('dosen_pembimbing', [
            'id_skripsi' => $oldPenugasan->skripsi_id,
            'id_dosen'   => $dosNew->id_dosen,
        ]);

        // 3. Room lama masuk ARCHIVED_READONLY & seluruh histori + anggota + bukti MLS tetap utuh
        $oldRoomFresh = $oldRoom->fresh();
        $this->assertSame('ARCHIVED_READONLY', $oldRoomFresh->status);
        $this->assertSame(2, BchatRoomMember::where('room_id', $oldRoom->id)->count());
        $this->assertSame(2, BchatMessage::where('room_id', $oldRoom->id)->count());
        $this->assertDatabaseHas('bchat_attachments', ['id' => $oldAttachment->id, 'status' => 'ATTACHED']);
        $this->assertDatabaseHas('bchat_room_sessions', ['id' => $fixture['sessionActive']->id, 'status' => 'ACTIVE']);
        $this->assertDatabaseHas('bchat_commits', ['id' => $fixture['activeCommit']->id, 'status' => 'ACTIVE']);
        $this->assertDatabaseHas('bchat_commit_acks', ['id' => $fixture['commitAck']->id]);
        $this->assertDatabaseHas('bchat_upload_sessions', ['id' => $pendingUploadSession->id, 'status' => 'FAILED_ABANDONED']);

        // 4. Mahasiswa & Dosen lama TETAP dapat membaca histori lama dan mengunduh lampiran arsip
        foreach ([
            [$mhsUser, $mhsDev['device']],
            [$dosOldUser, $dosOldDev['device']],
        ] as [$memberUser, $memberDevice]) {
            Sanctum::actingAs($memberUser);

            $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->getJson('/api/bchat/rooms')
                ->assertStatus(200)
                ->assertJsonFragment([
                    'room_uuid' => $oldRoom->room_uuid,
                    'status'    => 'ARCHIVED_READONLY',
                ]);

            $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->getJson("/api/bchat/rooms/{$oldRoom->room_uuid}")
                ->assertStatus(200)
                ->assertJsonPath('data.status', 'ARCHIVED_READONLY')
                ->assertJsonPath('data.capabilities.can_read_messages', true)
                ->assertJsonPath('data.capabilities.can_send_messages', false);

            $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->getJson("/api/bchat/rooms/{$oldRoom->room_uuid}/messages")
                ->assertStatus(200)
                ->assertJsonCount(2, 'data');

            $chunkRes = $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->get("/api/bchat/rooms/{$oldRoom->room_uuid}/attachments/{$oldAttachment->attachment_uuid}/chunks/0");
            $chunkRes->assertStatus(200);
            $this->assertSame($fixture['rawChunk'], $chunkRes->getContent());

            // 5. SELURUH operasi tulis pada room arsip DITOLAK MUTLAK
            $rawMsg = 'attempt_send_to_archived_' . Str::random(5);
            $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->postJson("/api/bchat/rooms/{$oldRoom->room_uuid}/messages", [
                    'message_uuid'        => (string) Str::uuid(),
                    'epoch'               => 2,
                    'generation'          => 0,
                    'content_type'        => 1,
                    'ciphertext_payload'  => base64_encode($rawMsg),
                    'payload_hash_sha256' => hash('sha256', $rawMsg),
                    'client_sent_at'      => now()->toIso8601String(),
                ])
                ->assertStatus(403)
                ->assertJsonPath('error_code', 'FORBIDDEN_CANNOT_SEND_MESSAGE');

            $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->postJson("/api/bchat/rooms/{$oldRoom->room_uuid}/attachments/upload-session", [
                    'attachment_uuid'  => (string) Str::uuid(),
                    'total_chunks'     => 1,
                    'plaintext_bytes'  => 100,
                    'ciphertext_bytes' => 128,
                    'file_hash_sha256' => hash('sha256', 'blocked_upload'),
                ])
                ->assertStatus(403);

            $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->call(
                    'PUT',
                    "/api/bchat/rooms/{$oldRoom->room_uuid}/attachments/upload-session/{$pendingUploadSession->session_uuid}/chunks/0",
                    [],
                    [],
                    [],
                    ['CONTENT_TYPE' => 'application/octet-stream', 'HTTP_ACCEPT' => 'application/json'],
                    'chunk_bytes'
                )
                ->assertStatus(403);

            $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->postJson("/api/bchat/rooms/{$oldRoom->room_uuid}/attachments/upload-session/{$pendingUploadSession->session_uuid}/complete")
                ->assertStatus(403);

            $this->withHeader('X-Bchat-Device-Uuid', $memberDevice->device_uuid)
                ->postJson("/api/bchat/rooms/{$oldRoom->room_uuid}/sessions/next")
                ->assertStatus(403);
        }

        // 6. Jalankan Provisioning Outbox Worker untuk penugasan pengganti
        $this->assertDatabaseHas('bchat_provisioning_outbox', [
            'penugasan_pembimbing_id' => $newPenugasan->id,
            'event_type'              => 'PROPOSAL_ROOM_PROVISION',
            'status'                  => 'PENDING',
        ]);

        $worker = new BchatProvisioningWorkerService('worker:test-p0a:1001:abcdef01');
        $processed = $worker->processNext();
        $this->assertTrue($processed);

        $newRoom = BchatRoom::where('penugasan_pembimbing_id', $newPenugasan->id)->first();
        $this->assertNotNull($newRoom);
        $this->assertNotSame($oldRoom->id, $newRoom->id);
        $this->assertNotSame($oldRoom->room_uuid, $newRoom->room_uuid);
        $this->assertSame('PENDING_WELCOME_ACK', $newRoom->status);
        $this->assertNull($newRoom->group_id_hash);
        $this->assertNotSame($oldRoom->group_id_hash, $newRoom->group_id_hash);

        $newMembers = BchatRoomMember::where('room_id', $newRoom->id)->get();
        $this->assertCount(2, $newMembers);
        $this->assertNotNull($newMembers->firstWhere('user_id', $mhsUser->id));
        $this->assertNotNull($newMembers->firstWhere('user_id', $dosNewUser->id));
        $this->assertNull($newMembers->firstWhere('user_id', $dosOldUser->id));

        // Isolasi silang: Dosen Pengganti DITOLAK mengakses room arsip lama; Dosen Lama DITOLAK mengakses room baru
        Sanctum::actingAs($dosNewUser);
        $this->withHeader('X-Bchat-Device-Uuid', $dosNewDev['device']->device_uuid)
            ->getJson("/api/bchat/rooms/{$oldRoom->room_uuid}")->assertStatus(403);
        $this->withHeader('X-Bchat-Device-Uuid', $dosNewDev['device']->device_uuid)
            ->getJson("/api/bchat/rooms/{$newRoom->room_uuid}")->assertStatus(200);

        Sanctum::actingAs($dosOldUser);
        $this->withHeader('X-Bchat-Device-Uuid', $dosOldDev['device']->device_uuid)
            ->getJson("/api/bchat/rooms/{$newRoom->room_uuid}")->assertStatus(403);
    }

    // =========================================================================
    // SKENARIO 2: PERGANTIAN DUA LANGKAH PADA TAHAP SKRIPSI (STATUS DIGANTI + STORE BARU)
    // =========================================================================

    public function test_02_two_step_skripsi_replacement_archives_old_room_and_provisions_new_room(): void
    {
        ['user' => $adminUser] = $this->buatAdmin();
        ['user' => $mhsUser, 'mahasiswa' => $mahasiswa] = $this->buatMahasiswa();
        ['user' => $dosOldUser, 'dosen' => $dosOld] = $this->buatDosen('SkripsiOld');
        ['user' => $dosNewUser, 'dosen' => $dosNew] = $this->buatDosen('SkripsiNew');
        $mhsDev = $this->buatDeviceAktif($mhsUser);

        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mahasiswa->id_mahasiswa,
            'judul'        => 'Skripsi Dua Langkah P0-A',
            'status_judul' => 'disetujui',
        ]);
        $skAwal = $this->buatSkDokumenTerverifikasi($mahasiswa, $skripsi, $dosOld, null, $adminUser);

        $fixture = $this->buatRoomAktifDenganRiwayat(
            $mahasiswa,
            $mhsUser,
            $mhsDev['device'],
            $dosOld,
            $dosOldUser,
            'skripsi',
            1,
            $skAwal
        );
        $oldPenugasan = $fixture['penugasan'];
        $oldRoom = $fixture['room'];

        // Langkah 1: Admin mengubah penugasan lama ke DIGANTI
        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$oldPenugasan->id}/status", [
            'status_penugasan' => 'DIGANTI',
            'alasan'           => 'Pembaruan SK pembimbing skripsi.',
        ])->assertStatus(200);

        $this->assertSame('DIGANTI', $oldPenugasan->fresh()->status_penugasan);
        $this->assertSame('ARCHIVED_READONLY', $oldRoom->fresh()->status);

        // Belum ada room pengganti sebelum penugasan baru dibuat
        $this->assertSame(1, BchatRoom::whereIn('penugasan_pembimbing_id', PenugasanPembimbing::where('skripsi_id', $skripsi->id_skripsi)->pluck('id'))->count());

        // Langkah 2: Admin menerbitkan penugasan baru dengan SK baru yang menetapkan dosNew
        $skPengganti = $this->buatSkDokumenTerverifikasi($mahasiswa, $skripsi, $dosNew, null, $adminUser);
        $storeRes = $this->postJson('/api/admin/penugasan-pembimbing', [
            'sk_dokumen_id' => $skPengganti->id,
            'pembimbing_ke' => 1,
            'dosen_id'      => $dosNew->id_dosen,
            'tanggal_mulai' => now()->toDateString(),
        ]);

        $storeRes->assertStatus(201);
        $newPenugasanId = (int) $storeRes->json('data.id');

        $this->assertSame($newPenugasanId, (int) $oldPenugasan->fresh()->digantikan_oleh_id);
        $this->assertDatabaseHas('bchat_provisioning_outbox', [
            'penugasan_pembimbing_id' => $newPenugasanId,
            'event_type'              => 'SKRIPSI_ROOM_PROVISION',
            'status'                  => 'PENDING',
        ]);

        $worker = new BchatProvisioningWorkerService('worker:test-p0a:1002:abcdef02');
        $this->assertTrue($worker->processNext());

        $newRoom = BchatRoom::where('penugasan_pembimbing_id', $newPenugasanId)->first();
        $this->assertNotNull($newRoom);
        $this->assertNotSame($oldRoom->room_uuid, $newRoom->room_uuid);
        $this->assertSame('skripsi', $newRoom->tahap);
        $this->assertSame(1, (int) $newRoom->pembimbing_ke);
        $this->assertSame('PENDING_WELCOME_ACK', $newRoom->status);
    }

    // =========================================================================
    // SKENARIO 3: PEMBATALAN (DIBATALKAN) TANPA DOSEN PENGGANTI
    // =========================================================================

    public function test_03_cancellation_dibatalkan_archives_active_room_without_creating_replacement_and_cancels_pending_outbox(): void
    {
        ['user' => $adminUser] = $this->buatAdmin();
        ['user' => $mhsUser, 'mahasiswa' => $mahasiswa] = $this->buatMahasiswa();
        ['user' => $dosUser, 'dosen' => $dosen] = $this->buatDosen('DosenBatal');
        $mhsDev = $this->buatDeviceAktif($mhsUser);
        $dosDev = $this->buatDeviceAktif($dosUser);

        $fixture = $this->buatRoomAktifDenganRiwayat(
            $mahasiswa,
            $mhsUser,
            $mhsDev['device'],
            $dosen,
            $dosUser,
            'proposal',
            1
        );
        $penugasan = $fixture['penugasan'];
        $room = $fixture['room'];

        $totalPenugasanBefore = PenugasanPembimbing::count();
        $totalOutboxBefore = BchatProvisioningOutbox::count();
        $totalRoomsBefore = BchatRoom::count();

        // Admin membatalkan penugasan tanpa menetapkan pengganti
        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasan->id}/status", [
            'status_penugasan' => 'DIBATALKAN',
            'alasan'           => 'Pembatalan administratif karena perubahan judul.',
        ])->assertStatus(200);

        // Room tidak boleh tertinggal dalam status ACTIVE
        $this->assertSame('DIBATALKAN', $penugasan->fresh()->status_penugasan);
        $this->assertSame('ARCHIVED_READONLY', $room->fresh()->status);
        $this->assertNotSame('ACTIVE', $room->fresh()->status);

        // Tidak boleh membuat penugasan, outbox, maupun room pengganti
        $this->assertSame($totalPenugasanBefore, PenugasanPembimbing::count());
        $this->assertSame($totalOutboxBefore, BchatProvisioningOutbox::count());
        $this->assertSame($totalRoomsBefore, BchatRoom::count());

        // Sesuai policy DIBATALKAN: akses list kosong dan detail/pesan/tulis ditolak 403
        Sanctum::actingAs($mhsUser);
        $this->withHeader('X-Bchat-Device-Uuid', $mhsDev['device']->device_uuid)
            ->getJson('/api/bchat/rooms')->assertStatus(200)->assertJsonCount(0, 'data');
        $this->withHeader('X-Bchat-Device-Uuid', $mhsDev['device']->device_uuid)
            ->getJson("/api/bchat/rooms/{$room->room_uuid}")->assertStatus(403);
        $this->withHeader('X-Bchat-Device-Uuid', $mhsDev['device']->device_uuid)
            ->getJson("/api/bchat/rooms/{$room->room_uuid}/messages")
            ->assertStatus(403);

        Sanctum::actingAs($dosUser);
        $this->withHeader('X-Bchat-Device-Uuid', $dosDev['device']->device_uuid)
            ->getJson("/api/bchat/rooms/{$room->room_uuid}/messages")
            ->assertStatus(403);

        // Penugasan yang sudah DIBATALKAN dan roomnya telah diarsipkan ditolak untuk diaktifkan ulang
        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasan->id}/status", [
            'status_penugasan' => 'AKTIF',
        ])->assertStatus(409);

        // Kasus B: Pembatalan saat outbox masih PENDING (worker belum berjalan)
        ['user' => $mhs2User, 'mahasiswa' => $mhs2] = $this->buatMahasiswa();
        ['user' => $dos2User, 'dosen' => $dos2] = $this->buatDosen('DosenBatalPending');
        $skripsi2 = Skripsi::create([
            'id_mahasiswa' => $mhs2->id_mahasiswa,
            'judul'        => 'Skripsi Batal Saat Pending Outbox',
            'status_judul' => 'disetujui',
        ]);
        $pendingPenugasan = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsi2->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $dos2->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);
        $outboxPending = DB::transaction(fn () => app(BchatProvisioningOutboxService::class)->recordRoomProvisioningEvent($pendingPenugasan));

        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$pendingPenugasan->id}/status", [
            'status_penugasan' => 'DIBATALKAN',
        ])->assertStatus(200);

        $this->assertSame('FAILED', $outboxPending->fresh()->status);
        $this->assertSame('ASSIGNMENT_INACTIVE', $outboxPending->fresh()->last_error_code);
        $this->assertNull(BchatRoom::where('penugasan_pembimbing_id', $pendingPenugasan->id)->first());
    }

    // =========================================================================
    // SKENARIO 4: IDEMPOTENSI, RETRY WORKER, & ROLLBACK ATOMIK SAAT KEGAGALAN
    // =========================================================================

    public function test_04_replacement_provisioning_is_idempotent_recoverable_and_rolls_back_atomically_on_outbox_failure(): void
    {
        ['user' => $adminUser] = $this->buatAdmin();
        ['user' => $mhsUser, 'mahasiswa' => $mahasiswa] = $this->buatMahasiswa();
        ['user' => $dosOldUser, 'dosen' => $dosOld] = $this->buatDosen('OldIdemp');
        ['user' => $dosNewUser, 'dosen' => $dosNew] = $this->buatDosen('NewIdemp');
        $mhsDev = $this->buatDeviceAktif($mhsUser);

        $fixture = $this->buatRoomAktifDenganRiwayat(
            $mahasiswa,
            $mhsUser,
            $mhsDev['device'],
            $dosOld,
            $dosOldUser,
            'proposal',
            1
        );
        $oldPenugasan = $fixture['penugasan'];
        $oldRoom = $fixture['room'];

        // Bagian A: Simulasi kegagalan outbox harus me-rollback seluruh perubahan secara atomik
        $this->mock(BchatProvisioningOutboxService::class, function ($mock): void {
            $mock->shouldReceive('recordRoomProvisioningEvent')
                ->once()
                ->andThrow(new RuntimeException('Simulasi kegagalan transactional outbox.'));
        });

        $penugasanCountBefore = PenugasanPembimbing::count();
        $outboxCountBefore = BchatProvisioningOutbox::count();

        Sanctum::actingAs($adminUser);
        $this->postJson("/api/admin/penugasan-pembimbing/{$oldPenugasan->id}/ganti", [
            'dosen_id' => $dosNew->id_dosen,
        ])->assertStatus(500);

        // Status penugasan & room lama wajib UTUH seperti sebelum kegagalan
        $this->assertSame('AKTIF', $oldPenugasan->fresh()->status_penugasan);
        $this->assertNull($oldPenugasan->fresh()->digantikan_oleh_id);
        $this->assertSame('ACTIVE', $oldRoom->fresh()->status);
        $this->assertSame('UPLOADING', $fixture['pendingUploadSession']->fresh()->status);
        $this->assertSame($penugasanCountBefore, PenugasanPembimbing::count());
        $this->assertSame($outboxCountBefore, BchatProvisioningOutbox::count());

        // Pulihkan container instance asli agar bagian B berjalan nyata
        $this->app->forgetInstance(BchatProvisioningOutboxService::class);

        // Bagian B: Pergantian berhasil -> Uji retry kegagalan sementara worker & idempotensi replay
        $resGanti = $this->postJson("/api/admin/penugasan-pembimbing/{$oldPenugasan->id}/ganti", [
            'dosen_id' => $dosNew->id_dosen,
        ])->assertStatus(201);

        $newPenugasan = PenugasanPembimbing::findOrFail((int) $resGanti->json('data.new_penugasan.id'));

        // Panggil recordRoomProvisioningEvent ulang -> idempoten (tepat 1 outbox)
        $replayedOutbox = DB::transaction(fn () => app(BchatProvisioningOutboxService::class)->recordRoomProvisioningEvent($newPenugasan));
        $this->assertSame(1, BchatProvisioningOutbox::where('penugasan_pembimbing_id', $newPenugasan->id)->count());

        // Simulasikan kegagalan teknis worker lalu pemulihan via retry schedule
        $worker = new BchatProvisioningWorkerService('worker:test-retry:1003:abcdef03');
        $claimed1 = $worker->claimNextPendingEvent();
        $this->assertNotNull($claimed1);
        $this->assertSame($replayedOutbox->id, $claimed1->id);

        $worker->handleTechnicalFailure(
            $claimed1->id,
            (int) $claimed1->generation_token,
            'LOCK_WAIT_TIMEOUT',
            'Simulasi gangguan sementara DB'
        );

        $afterFail = $replayedOutbox->fresh();
        $this->assertSame('PENDING', $afterFail->status);
        $this->assertSame(1, (int) $afterFail->attempts);
        $this->assertNull(BchatRoom::where('penugasan_pembimbing_id', $newPenugasan->id)->first());

        // Majukan waktu melewati backoff 10 detik, lalu proses kembali -> sukses & tepat 1 room
        Carbon::setTestNow(Carbon::now('UTC')->addSeconds(15));
        $this->assertTrue($worker->processNext());
        $this->assertSame('COMPLETED', $replayedOutbox->fresh()->status);
        $this->assertSame(1, BchatRoom::where('penugasan_pembimbing_id', $newPenugasan->id)->count());

        // Simulasikan eksekusi worker ulang (replay idempoten) saat room sudah ada -> tidak duplikat
        DB::table('bchat_provisioning_outbox')
            ->where('id', $replayedOutbox->id)
            ->update(['status' => 'PENDING', 'next_attempt_at' => null]);

        $this->assertTrue($worker->processNext());
        $this->assertSame(1, BchatRoom::where('penugasan_pembimbing_id', $newPenugasan->id)->count());
    }

    // =========================================================================
    // SKENARIO 5: PENOLAKAN AKSES ADMINISTRATOR DI SELURUH DOMAIN B-CHAT
    // =========================================================================

    public function test_05_admin_is_strictly_rejected_from_rooms_list_detail_messages_attachments_and_sessions(): void
    {
        ['user' => $adminUser] = $this->buatAdmin();
        ['user' => $mhsUser, 'mahasiswa' => $mahasiswa] = $this->buatMahasiswa();
        ['user' => $dosUser, 'dosen' => $dosen] = $this->buatDosen('DosenRahasia');
        $mhsDev = $this->buatDeviceAktif($mhsUser);

        $fixture = $this->buatRoomAktifDenganRiwayat(
            $mahasiswa,
            $mhsUser,
            $mhsDev['device'],
            $dosen,
            $dosUser,
            'proposal',
            1
        );
        /** @var BchatRoom $room */
        $room = $fixture['room'];
        /** @var BchatAttachment $attachment */
        $attachment = $fixture['attachment'];
        /** @var BchatUploadSession $pendingUpload */
        $pendingUpload = $fixture['pendingUploadSession'];

        // 1. Verifikasi Policy viewAny & Gate langsung
        $this->assertFalse(Gate::forUser($adminUser)->allows('viewAny', BchatRoom::class));
        $this->assertFalse((new BchatRoomPolicy())->viewAny($adminUser));

        Sanctum::actingAs($adminUser);

        // 2. Daftar room (GET /api/bchat/rooms) DITOLAK 403 & tidak membocorkan room_uuid
        $listRes = $this->getJson('/api/bchat/rooms');
        $listRes->assertStatus(403)
            ->assertJsonPath('error_code', 'FORBIDDEN');
        $this->assertStringNotContainsString($room->room_uuid, $listRes->getContent());

        // 3. Detail room, histori pesan, dan pengiriman pesan DITOLAK 403
        $detailRes = $this->getJson("/api/bchat/rooms/{$room->room_uuid}");
        $detailRes->assertStatus(403);
        $this->assertStringNotContainsString($room->group_id_hash, $detailRes->getContent());

        $msgIndexRes = $this->getJson("/api/bchat/rooms/{$room->room_uuid}/messages");
        $msgIndexRes->assertStatus(403);
        $this->assertStringNotContainsString('historis_ciphertext_bimbingan_1', $msgIndexRes->getContent());

        $rawAdminMsg = 'admin_probe_message';
        $this->postJson("/api/bchat/rooms/{$room->room_uuid}/messages", [
            'message_uuid'        => (string) Str::uuid(),
            'epoch'               => 2,
            'generation'          => 0,
            'content_type'        => 1,
            'ciphertext_payload'  => base64_encode($rawAdminMsg),
            'payload_hash_sha256' => hash('sha256', $rawAdminMsg),
            'client_sent_at'      => now()->toIso8601String(),
        ])->assertStatus(403);

        // 4. Lampiran (upload-session, chunk upload, complete, & download chunk) DITOLAK 403
        $this->postJson("/api/bchat/rooms/{$room->room_uuid}/attachments/upload-session", [
            'attachment_uuid'  => (string) Str::uuid(),
            'total_chunks'     => 1,
            'plaintext_bytes'  => 100,
            'ciphertext_bytes' => 128,
            'file_hash_sha256' => hash('sha256', 'admin_probe'),
        ])->assertStatus(403);

        $this->call(
            'PUT',
            "/api/bchat/rooms/{$room->room_uuid}/attachments/upload-session/{$pendingUpload->session_uuid}/chunks/0",
            [],
            [],
            [],
            ['CONTENT_TYPE' => 'application/octet-stream', 'HTTP_ACCEPT' => 'application/json'],
            'bytes'
        )->assertStatus(403);

        $this->postJson("/api/bchat/rooms/{$room->room_uuid}/attachments/upload-session/{$pendingUpload->session_uuid}/complete")
            ->assertStatus(403);

        $downloadRes = $this->get("/api/bchat/rooms/{$room->room_uuid}/attachments/{$attachment->attachment_uuid}/chunks/0");
        $downloadRes->assertStatus(403);
        $this->assertNotSame($fixture['rawChunk'], $downloadRes->getContent());

        // 5. Endpoint sesi & key-package/handshake DITOLAK 403
        $this->getJson("/api/bchat/rooms/{$room->room_uuid}/sessions")->assertStatus(403);
        $this->getJson("/api/bchat/rooms/{$room->room_uuid}/sessions/active")->assertStatus(403);
        $this->getJson("/api/bchat/rooms/{$room->room_uuid}/sessions/pending")->assertStatus(403);
        $this->getJson("/api/bchat/rooms/{$room->room_uuid}/partner-key-package")->assertStatus(403);
        $this->getJson("/api/bchat/rooms/{$room->room_uuid}/devices/{$mhsDev['device']->device_uuid}/key-package")->assertStatus(403);
        $this->getJson("/api/bchat/rooms/{$room->room_uuid}/commits?device_uuid={$mhsDev['device']->device_uuid}")->assertStatus(403);
    }

    // =========================================================================
    // SKENARIO 6: PENCEGAHAN REAKTIVASI PENUGASAN TERMINAL TANPA ROOM & KONFLIK 409
    // =========================================================================

    public function test_06_terminal_assignments_without_room_cannot_be_reactivated_and_slot_conflicts_return_409(): void
    {
        ['user' => $adminUser] = $this->buatAdmin();
        ['mahasiswa' => $mahasiswa] = $this->buatMahasiswa();
        ['dosen' => $dos1] = $this->buatDosen('NoRoomSatu');
        ['dosen' => $dos2] = $this->buatDosen('NoRoomDua');

        $skripsiBatal = Skripsi::create([
            'id_mahasiswa' => $mahasiswa->id_mahasiswa,
            'judul'        => 'Uji Reaktivasi DIBATALKAN Tanpa Room',
            'status_judul' => 'disetujui',
        ]);

        // 1. Penugasan proposal DIBATALKAN sebelum worker membuat BchatRoom (outbox FAILED ASSIGNMENT_INACTIVE)
        $penugasanBatal = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsiBatal->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $dos1->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);
        $outboxBatal = DB::transaction(fn () => app(BchatProvisioningOutboxService::class)->recordRoomProvisioningEvent($penugasanBatal));

        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasanBatal->id}/status", [
            'status_penugasan' => 'DIBATALKAN',
            'alasan'           => 'Pembatalan sebelum provisioning room selesai.',
        ])->assertStatus(200);

        $this->assertNull(BchatRoom::where('penugasan_pembimbing_id', $penugasanBatal->id)->first());
        $this->assertSame('FAILED', $outboxBatal->fresh()->status);
        $this->assertSame('ASSIGNMENT_INACTIVE', $outboxBatal->fresh()->last_error_code);

        // Reaktivasi penugasan DIBATALKAN tanpa room wajib ditolak HTTP 409 & tidak menghidupkan outbox
        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasanBatal->id}/status", [
            'status_penugasan' => 'AKTIF',
        ])->assertStatus(409);

        $this->assertSame('DIBATALKAN', $penugasanBatal->fresh()->status_penugasan);
        $this->assertSame('FAILED', $outboxBatal->fresh()->status);
        $this->assertSame('ASSIGNMENT_INACTIVE', $outboxBatal->fresh()->last_error_code);
        $this->assertNull(BchatRoom::where('penugasan_pembimbing_id', $penugasanBatal->id)->first());

        // 2. Penugasan DIGANTI tanpa room & sebelum pengganti diterbitkan (digantikan_oleh_id = null)
        $skripsiGanti = Skripsi::create([
            'id_mahasiswa' => $mahasiswa->id_mahasiswa,
            'judul'        => 'Uji Reaktivasi DIGANTI Tanpa Room',
            'status_judul' => 'disetujui',
        ]);
        $penugasanGanti = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsiGanti->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $dos1->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);
        $outboxGanti = DB::transaction(fn () => app(BchatProvisioningOutboxService::class)->recordRoomProvisioningEvent($penugasanGanti));

        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasanGanti->id}/status", [
            'status_penugasan' => 'DIGANTI',
            'alasan'           => 'Penonaktifan sebelum room terbentuk.',
        ])->assertStatus(200);

        $this->assertNull($penugasanGanti->fresh()->digantikan_oleh_id);
        $this->assertNull(BchatRoom::where('penugasan_pembimbing_id', $penugasanGanti->id)->first());

        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasanGanti->id}/status", [
            'status_penugasan' => 'AKTIF',
        ])->assertStatus(409);

        $this->assertSame('DIGANTI', $penugasanGanti->fresh()->status_penugasan);
        $this->assertSame('FAILED', $outboxGanti->fresh()->status);

        // 3. Konflik slot aktif: store() pada slot terisi & percobaan reaktivasi saat slot telah diisi dosen baru wajib HTTP 409 (bukan 500)
        $this->postJson('/api/admin/penugasan-pembimbing', [
            'tahap'         => 'proposal',
            'skripsi_id'    => $skripsiGanti->id_skripsi,
            'pembimbing_ke' => 1,
            'dosen_id'      => $dos2->id_dosen,
            'tanggal_mulai' => now()->toDateString(),
        ])->assertStatus(201);

        $this->postJson('/api/admin/penugasan-pembimbing', [
            'tahap'         => 'proposal',
            'skripsi_id'    => $skripsiGanti->id_skripsi,
            'pembimbing_ke' => 1,
            'dosen_id'      => $dos1->id_dosen,
            'tanggal_mulai' => now()->toDateString(),
        ])->assertStatus(409);

        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasanGanti->id}/status", [
            'status_penugasan' => 'AKTIF',
        ])->assertStatus(409);
    }

    // =========================================================================
    // SKENARIO 7: SINKRONISASI TABEL LEGACY dosen_pembimbing & RETENSI HISTORI
    // =========================================================================

    public function test_07_proposal_deactivation_syncs_legacy_dosen_pembimbing_and_preserves_audit_history(): void
    {
        ['user' => $adminUser] = $this->buatAdmin();
        ['user' => $mhsUser, 'mahasiswa' => $mahasiswa] = $this->buatMahasiswa();
        ['user' => $dosOldUser, 'dosen' => $dosOld] = $this->buatDosen('LegacyOld');
        ['user' => $dosNewUser, 'dosen' => $dosNew] = $this->buatDosen('LegacyNew');
        $mhsDev = $this->buatDeviceAktif($mhsUser);

        $fixture = $this->buatRoomAktifDenganRiwayat(
            $mahasiswa,
            $mhsUser,
            $mhsDev['device'],
            $dosOld,
            $dosOldUser,
            'proposal',
            1
        );
        $skripsi = $fixture['skripsi'];
        $penugasan = $fixture['penugasan'];
        $room = $fixture['room'];

        $catatanBimbingan = DB::table('bimbingan')->insertGetId([
            'id_skripsi' => $skripsi->id_skripsi,
            'tanggal'    => now()->toDateString(),
            'catatan'    => 'Bimbingan Bab 1 historis yang wajib dipertahankan.',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        // Pastikan relasi legacy awalnya aktif untuk dosOld
        $this->assertDatabaseHas('dosen_pembimbing', [
            'id_skripsi' => $skripsi->id_skripsi,
            'id_dosen'   => $dosOld->id_dosen,
        ]);

        Sanctum::actingAs($dosOldUser);
        $this->getJson('/api/bimbingan')
            ->assertStatus(200)
            ->assertJsonFragment(['id_bimbingan' => $catatanBimbingan]);

        // A. Pembatalan (DIBATALKAN) proposal via update() membersihkan baris legacy dosen_pembimbing & menjaga histori/audit
        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasan->id}/status", [
            'status_penugasan' => 'DIBATALKAN',
            'alasan'           => 'Pembatalan penugasan proposal.',
        ])->assertStatus(200);

        $this->assertDatabaseMissing('dosen_pembimbing', [
            'id_skripsi' => $skripsi->id_skripsi,
            'id_dosen'   => $dosOld->id_dosen,
        ]);
        $this->assertDatabaseHas('bimbingan', ['id_bimbingan' => $catatanBimbingan]);
        $this->assertDatabaseHas('penugasan_pembimbing', ['id' => $penugasan->id, 'status_penugasan' => 'DIBATALKAN']);
        $this->assertDatabaseHas('penugasan_pembimbing_logs', ['penugasan_pembimbing_id' => $penugasan->id, 'tindakan' => 'PEMBATALAN_PENUGASAN']);
        $this->assertSame('ARCHIVED_READONLY', $room->fresh()->status);

        // Dosen lama tidak lagi dianggap pembimbing aktif oleh controller akademik lama
        Sanctum::actingAs($dosOldUser);
        $this->getJson('/api/bimbingan')
            ->assertStatus(200)
            ->assertJsonMissing(['id_bimbingan' => $catatanBimbingan]);
        $this->postJson('/api/bimbingan', [
            'id_skripsi' => $skripsi->id_skripsi,
            'tanggal'    => now()->toDateString(),
            'catatan'    => 'Percobaan input setelah DIBATALKAN',
        ])->assertStatus(403);

        // B. Jalur 2 langkah DIGANTI + store() menyinkronkan dosen pengganti ke tabel legacy & mengaktifkan controller akademik bagi dosen baru
        $skripsi2 = Skripsi::create([
            'id_mahasiswa' => $mahasiswa->id_mahasiswa,
            'judul'        => 'Skripsi Dua Langkah Legacy Proposal',
            'status_judul' => 'disetujui',
        ]);
        $penugasan2 = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsi2->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $dosOld->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);
        DosenPembimbing::create([
            'id_skripsi' => $skripsi2->id_skripsi,
            'id_dosen'   => $dosOld->id_dosen,
        ]);

        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasan2->id}/status", [
            'status_penugasan' => 'DIGANTI',
            'alasan'           => 'Langkah 1 pergantian dua tahap.',
        ])->assertStatus(200);

        $this->assertDatabaseMissing('dosen_pembimbing', [
            'id_skripsi' => $skripsi2->id_skripsi,
            'id_dosen'   => $dosOld->id_dosen,
        ]);

        $this->postJson('/api/admin/penugasan-pembimbing', [
            'tahap'         => 'proposal',
            'skripsi_id'    => $skripsi2->id_skripsi,
            'pembimbing_ke' => 1,
            'dosen_id'      => $dosNew->id_dosen,
            'tanggal_mulai' => now()->toDateString(),
        ])->assertStatus(201);

        $this->assertDatabaseHas('dosen_pembimbing', [
            'id_skripsi' => $skripsi2->id_skripsi,
            'id_dosen'   => $dosNew->id_dosen,
        ]);

        Sanctum::actingAs($dosOldUser);
        $this->postJson('/api/bimbingan', [
            'id_skripsi' => $skripsi2->id_skripsi,
            'tanggal'    => now()->toDateString(),
            'catatan'    => 'Dosen lama ditolak pasca DIGANTI',
        ])->assertStatus(403);

        Sanctum::actingAs($dosNewUser);
        $this->postJson('/api/bimbingan', [
            'id_skripsi' => $skripsi2->id_skripsi,
            'tanggal'    => now()->toDateString(),
            'catatan'    => 'Dosen pengganti berhak mencatat bimbingan.',
        ])->assertStatus(201);
    }

    // =========================================================================
    // SKENARIO 8: ISOLASI COMMIT RELAY & KEY PACKAGE (DIBATALKAN, ARSIP, AKTIF)
    // =========================================================================

    public function test_08_commit_relay_and_device_key_package_isolation_for_cancelled_archived_and_active_proposal_rooms(): void
    {
        ['user' => $adminUser] = $this->buatAdmin();
        ['user' => $mhsUser, 'mahasiswa' => $mahasiswa] = $this->buatMahasiswa();
        ['user' => $dosUser, 'dosen' => $dosen] = $this->buatDosen('IsolasiRelay');
        $mhsDev = $this->buatDeviceAktif($mhsUser);
        $dosDev1 = $this->buatDeviceAktif($dosUser);
        $dosDev2 = $this->buatDeviceAktif($dosUser);

        $fixture = $this->buatRoomAktifDenganRiwayat(
            $mahasiswa,
            $mhsUser,
            $mhsDev['device'],
            $dosen,
            $dosUser,
            'proposal',
            1
        );
        $penugasan = $fixture['penugasan'];
        $room = $fixture['room'];

        $kpDosDev2 = BchatKeyPackage::create([
            'user_id'          => $dosUser->id,
            'device_id'        => $dosDev2['device']->id,
            'key_package_hash' => hash('sha256', 'kp_active_room_' . Str::random(12)),
            'key_package_data' => random_bytes(64),
            'is_consumed'      => false,
        ]);

        // 1. Room proposal AKTIF tetap dapat mengambil device KeyPackage & menjalankan Commit Relay penuh
        Sanctum::actingAs($mhsUser);
        $kpRes = $this->getJson("/api/bchat/rooms/{$room->room_uuid}/devices/{$dosDev2['device']->device_uuid}/key-package", [
            'X-Bchat-Device-Uuid' => $mhsDev['device']->device_uuid,
        ]);
        $kpRes->assertStatus(200)
            ->assertJsonPath('data.key_package_hash', $kpDosDev2->key_package_hash);
        $this->assertFalse((bool) $kpDosDev2->fresh()->is_consumed);

        $commitBytes = random_bytes(48);
        $pubCommitRes = $this->postJson("/api/bchat/rooms/{$room->room_uuid}/commits", [
            'device_uuid'         => $mhsDev['device']->device_uuid,
            'from_epoch'          => 2,
            'to_epoch'            => 3,
            'commit_wire_base64'  => base64_encode($commitBytes),
            'added_device_uuid'   => $dosDev2['device']->device_uuid,
            'key_package_hash'    => $kpDosDev2->key_package_hash,
            'welcome_wire_base64' => base64_encode(random_bytes(64)),
        ]);
        $pubCommitRes->assertStatus(201);
        $newCommitUuid = (string) $pubCommitRes->json('data.commit_uuid');
        $this->assertTrue((bool) $kpDosDev2->fresh()->is_consumed);

        $pendingListRes = $this->getJson("/api/bchat/rooms/{$room->room_uuid}/commits?device_uuid={$mhsDev['device']->device_uuid}");
        $pendingListRes->assertStatus(200);

        Sanctum::actingAs($dosUser);
        $dosPendingRes = $this->getJson("/api/bchat/rooms/{$room->room_uuid}/commits?device_uuid={$dosDev1['device']->device_uuid}", [
            'X-Bchat-Device-Uuid' => $dosDev1['device']->device_uuid,
        ]);
        $dosPendingRes->assertStatus(200)
            ->assertJsonFragment(['commit_uuid' => $newCommitUuid]);

        $sigDos1 = sodium_crypto_sign_detached(
            "COMMIT_ACK:{$room->room_uuid}:{$fixture['sessionActive']->session_uuid}:{$newCommitUuid}:{$dosDev1['device']->device_uuid}:3",
            $dosDev1['secretKey']
        );
        $this->postJson("/api/bchat/rooms/{$room->room_uuid}/commits/{$newCommitUuid}/ack", [
            'device_uuid' => $dosDev1['device']->device_uuid,
            'acked_epoch' => 3,
            'signature'   => bin2hex($sigDos1),
        ], [
            'X-Bchat-Device-Uuid' => $dosDev1['device']->device_uuid,
        ])->assertStatus(200);

        $sigDos2 = sodium_crypto_sign_detached(
            "WELCOME_ACK:{$room->room_uuid}:{$fixture['sessionActive']->session_uuid}:{$newCommitUuid}:{$dosDev2['device']->device_uuid}:3",
            $dosDev2['secretKey']
        );
        $this->postJson("/api/bchat/rooms/{$room->room_uuid}/commits/{$newCommitUuid}/welcome-ack", [
            'device_uuid' => $dosDev2['device']->device_uuid,
            'acked_epoch' => 3,
            'signature'   => bin2hex($sigDos2),
        ], [
            'X-Bchat-Device-Uuid' => $dosDev2['device']->device_uuid,
        ])->assertStatus(200)
            ->assertJsonPath('status', 'ACTIVE');

        $this->assertSame(3, (int) $room->fresh()->current_epoch);

        // Siapkan KeyPackage tambahan untuk menguji penolakan pengambilan pada room arsip DIGANTI & DIBATALKAN
        $kpArchiveProbe = BchatKeyPackage::create([
            'user_id'          => $dosUser->id,
            'device_id'        => $dosDev1['device']->id,
            'key_package_hash' => hash('sha256', 'kp_archive_probe_' . Str::random(12)),
            'key_package_data' => random_bytes(64),
            'is_consumed'      => false,
        ]);

        // 2. Room DIGANTI -> ARCHIVED_READONLY: histori arsip tetap terbaca, GET /commits kosong, KeyPackage ditolak 403
        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasan->id}/status", [
            'status_penugasan' => 'DIGANTI',
            'alasan'           => 'Arsipkan room sebelum uji isolasi arsip.',
        ])->assertStatus(200);

        foreach ([[$mhsUser, $mhsDev['device']], [$dosUser, $dosDev1['device']]] as [$usr, $dev]) {
            Sanctum::actingAs($usr);

            // Hak baca histori arsip tetap berjalan penuh
            $this->withHeader('X-Bchat-Device-Uuid', $dev->device_uuid)
                ->getJson("/api/bchat/rooms/{$room->room_uuid}/messages")
                ->assertStatus(200)
                ->assertJsonCount(2, 'data');

            // Tidak mengembalikan pending commits maupun membuka transisi pada arsip
            $this->getJson("/api/bchat/rooms/{$room->room_uuid}/commits?device_uuid={$dev->device_uuid}&since_epoch=0&include_active_welcome=1")
                ->assertStatus(200)
                ->assertJsonCount(0, 'data');

            // Pengambilan device KeyPackage pada room arsip ditolak 403
            $this->getJson("/api/bchat/rooms/{$room->room_uuid}/devices/{$dosDev1['device']->device_uuid}/key-package", [
                'X-Bchat-Device-Uuid' => $dev->device_uuid,
            ])->assertStatus(403);
        }
        $this->assertFalse((bool) $kpArchiveProbe->fresh()->is_consumed);

        // 3. Penugasan DIBATALKAN (dengan atau tanpa room arsip): ditolak 403 saat GET /commits & GET /devices/*/key-package
        ['user' => $mhs3User, 'mahasiswa' => $mhs3] = $this->buatMahasiswa();
        ['user' => $dos3User, 'dosen' => $dos3] = $this->buatDosen('BatalRelay');
        $mhs3Dev = $this->buatDeviceAktif($mhs3User);
        $dos3Dev = $this->buatDeviceAktif($dos3User);

        $fixtureBatal = $this->buatRoomAktifDenganRiwayat(
            $mhs3,
            $mhs3User,
            $mhs3Dev['device'],
            $dos3,
            $dos3User,
            'proposal',
            1
        );
        $penugasan3 = $fixtureBatal['penugasan'];
        $room3 = $fixtureBatal['room'];

        BchatKeyPackage::create([
            'user_id'          => $dos3User->id,
            'device_id'        => $dos3Dev['device']->id,
            'key_package_hash' => hash('sha256', 'kp_batal_probe_' . Str::random(12)),
            'key_package_data' => random_bytes(64),
            'is_consumed'      => false,
        ]);

        Sanctum::actingAs($adminUser);
        $this->patchJson("/api/admin/penugasan-pembimbing/{$penugasan3->id}/status", [
            'status_penugasan' => 'DIBATALKAN',
            'alasan'           => 'Pembatalan untuk uji isolasi commits dan key package.',
        ])->assertStatus(200);

        foreach ([[$mhs3User, $mhs3Dev['device']], [$dos3User, $dos3Dev['device']]] as [$usr, $dev]) {
            Sanctum::actingAs($usr);
            $this->getJson("/api/bchat/rooms/{$room3->room_uuid}/commits?device_uuid={$dev->device_uuid}")
                ->assertStatus(403);
            $this->getJson("/api/bchat/rooms/{$room3->room_uuid}/devices/{$dos3Dev['device']->device_uuid}/key-package")
                ->assertStatus(403);
        }
    }
}
