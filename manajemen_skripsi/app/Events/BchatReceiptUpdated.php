<?php

declare(strict_types=1);

namespace App\Events;

use Illuminate\Broadcasting\InteractsWithSockets;
use Illuminate\Broadcasting\PrivateChannel;
use Illuminate\Contracts\Broadcasting\ShouldBroadcast;
use Illuminate\Foundation\Events\Dispatchable;
use Illuminate\Queue\SerializesModels;

/**
 * Sinyal tipis WebSocket Reverb saat tanda terima pesan (DELIVERED/READ) diperbarui.
 * Zero plaintext/ciphertext: hanya membawa metadata sequence & status non-sensitif.
 */
class BchatReceiptUpdated implements ShouldBroadcast
{
    use Dispatchable, InteractsWithSockets, SerializesModels;

    public bool $afterCommit = false;

    public function __construct(
        public readonly string $roomUuid,
        public readonly int $readerUserId,
        public readonly string $receiptStatus,
        public readonly int $upToSequence,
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
        return 'receipt.updated';
    }

    public function broadcastWith(): array
    {
        return [
            'room_uuid'      => $this->roomUuid,
            'reader_user_id' => $this->readerUserId,
            'status'         => $this->receiptStatus,
            'up_to_sequence' => $this->upToSequence,
            'updated_at'     => $this->updatedAt,
        ];
    }
}

