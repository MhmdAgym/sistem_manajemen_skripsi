<?php

declare(strict_types=1);

namespace App\Events;

use Illuminate\Broadcasting\InteractsWithSockets;
use Illuminate\Broadcasting\PrivateChannel;
use Illuminate\Contracts\Broadcasting\ShouldBroadcast;
use Illuminate\Foundation\Events\Dispatchable;
use Illuminate\Queue\SerializesModels;

/**
 * Sinyal tipis WebSocket Reverb saat status lifecycle room berubah (ARCHIVED_READONLY / ACTIVE).
 */
class BchatRoomStatusUpdated implements ShouldBroadcast
{
    use Dispatchable, InteractsWithSockets, SerializesModels;

    public bool $afterCommit = false;

    public function __construct(
        public readonly string $roomUuid,
        public readonly string $status,
        public readonly int $actorUserId,
        public readonly string $reason,
        public readonly string $updatedAt
    ) {
    }

    public function broadcastOn(): array
    {
        return [
            new PrivateChannel("bchat.rooms.{$this->roomUuid}"),
        ];
    }

    public function broadcastAs(): string
    {
        return 'room.status_updated';
    }

    public function broadcastWith(): array
    {
        return [
            'room_uuid'     => $this->roomUuid,
            'status'        => $this->status,
            'actor_user_id' => $this->actorUserId,
            'reason'        => $this->reason,
            'updated_at'    => $this->updatedAt,
        ];
    }
}

