<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Http\Requests\Bchat\BchatSendMessageRequest;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\PenugasanPembimbing;
use App\Models\User;
use App\Policies\BchatRoomPolicy;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Validator;
use Tests\TestCase;

/**
 * Suite uji integrasi backend B-CHAT (Lifecycle arsip Sempro/Ujian, Reopen, Receipts, Kuota 5 lampiran).
 *
 * Catatan: Menggunakan DatabaseTransactions agar siap dijalankan oleh pengguna
 * pada environment testing yang disetujui.
 */
class BchatIntegrationSuiteTest extends TestCase
{
    use DatabaseTransactions;

    public function test_send_message_request_rejects_more_than_five_attachments(): void
    {
        $request = new BchatSendMessageRequest();
        $uuids = [
            '11111111-1111-4111-8111-111111111111',
            '22222222-2222-4222-8222-222222222222',
            '33333333-3333-4333-8333-333333333333',
            '44444444-4444-4444-8444-444444444444',
            '55555555-5555-4555-8555-555555555555',
            '66666666-6666-4666-8666-666666666666',
        ];

        $raw = random_bytes(16);
        $validator = Validator::make([
            'message_uuid'        => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 2,
            'ciphertext_payload'  => base64_encode($raw),
            'payload_hash_sha256' => hash('sha256', $raw),
            'client_sent_at'      => now()->toIso8601String(),
            'attachment_uuids'    => $uuids,
        ], $request->rules());

        $this->assertTrue($validator->fails());
        $this->assertArrayHasKey('attachment_uuids', $validator->errors()->toArray());
    }

    public function test_room_policy_allows_reopen_only_for_active_lecturer_on_archived_room(): void
    {
        $policy = new BchatRoomPolicy();

        $dosen = new User(['role' => 'dosen']);
        $dosen->id = 101;
        $mahasiswa = new User(['role' => 'mahasiswa']);
        $mahasiswa->id = 102;
        $admin = new User(['role' => 'admin']);
        $admin->id = 103;

        $penugasan = new PenugasanPembimbing(['status_penugasan' => 'AKTIF']);
        $room = $this->createMockRoomWithMember($penugasan, 'ARCHIVED_READONLY', $dosen->id, 'dosen_pembimbing', true);

        $this->assertTrue($policy->reopen($dosen, $room));
        $this->assertFalse($policy->reopen($mahasiswa, $room));
        $this->assertFalse($policy->reopen($admin, $room));

        $penugasanDiganti = new PenugasanPembimbing(['status_penugasan' => 'DIGANTI']);
        $replacedRoom = $this->createMockRoomWithMember($penugasanDiganti, 'ARCHIVED_READONLY', $dosen->id, 'dosen_pembimbing', true);
        $this->assertFalse($policy->reopen($dosen, $replacedRoom));
    }

    public function test_service_status_endpoint_returns_valid_non_secret_status(): void
    {
        $user = User::factory()->make(['id' => 999999, 'role' => 'dosen']);
        $response = $this->actingAs($user, 'sanctum')->getJson('/api/bchat/service-status');

        $response->assertStatus(200)
            ->assertJsonStructure([
                'status',
                'data' => ['service_status', 'database_ok', 'checked_at'],
            ]);
    }

    private function createMockRoomWithMember(
        PenugasanPembimbing $penugasan,
        string $status,
        int $userId,
        string $memberRole,
        bool $isActive
    ): BchatRoom {
        $member = new BchatRoomMember([
            'user_id'   => $userId,
            'role'      => $memberRole,
            'is_active' => $isActive,
        ]);

        $room = new class extends BchatRoom {
            private ?BchatRoomMember $mockMember = null;

            public function __construct(array $attributes = [])
            {
                parent::__construct($attributes);
            }

            public function setMockMember(BchatRoomMember $member): void
            {
                $this->mockMember = $member;
            }

            public function members(): \Illuminate\Database\Eloquent\Relations\HasMany
            {
                $mockMember = $this->mockMember;
                return new class($this->newQuery(), $this, '', '', $mockMember) extends \Illuminate\Database\Eloquent\Relations\HasMany {
                    private ?int $filteredUserId = null;

                    public function __construct($query, $parent, $foreignKey, $localKey, private ?BchatRoomMember $m)
                    {
                        parent::__construct($query, $parent, $foreignKey, $localKey);
                    }

                    public function where($column, $operator = null, $value = null, $boolean = 'and')
                    {
                        if ($column === 'user_id') {
                            $this->filteredUserId = (int) ($value ?? $operator);
                        }

                        return $this;
                    }

                    public function first($columns = ['*'])
                    {
                        if ($this->m === null) {
                            return null;
                        }
                        if ($this->filteredUserId !== null && (int) $this->m->user_id !== $this->filteredUserId) {
                            return null;
                        }

                        return $this->m;
                    }
                };
            }
        };

        $room->setMockMember($member);

        $room->status = $status;
        $room->setRelation('penugasanPembimbing', $penugasan);

        return $room;
    }
}

