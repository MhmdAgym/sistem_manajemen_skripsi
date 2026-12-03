<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class BchatDeviceEviction extends Model
{
    use HasFactory;

    public const MODE_PENDING_REMOVE_COMMIT = 'PENDING_REMOVE_COMMIT';
    public const MODE_COMMIT_PENDING_ACKS = 'COMMIT_PENDING_ACKS';
    public const MODE_FALLBACK_SESSION_REQUIRED = 'FALLBACK_SESSION_REQUIRED';
    public const MODE_REQUIRES_DEVICE_ONBOARDING = 'REQUIRES_DEVICE_ONBOARDING';
    public const MODE_EVICTED_BY_REMOVE_COMMIT = 'EVICTED_BY_REMOVE_COMMIT';
    public const MODE_SUPERSEDED_BY_NEW_SESSION = 'SUPERSEDED_BY_NEW_SESSION';

    public const UNRESOLVED_MODES = [
        self::MODE_PENDING_REMOVE_COMMIT,
        self::MODE_COMMIT_PENDING_ACKS,
        self::MODE_FALLBACK_SESSION_REQUIRED,
        self::MODE_REQUIRES_DEVICE_ONBOARDING,
    ];

    protected $table = 'bchat_device_evictions';

    protected $fillable = [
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
    ];

    protected function casts(): array
    {
        return [
            'room_id'              => 'integer',
            'session_id'           => 'integer',
            'target_user_id'       => 'integer',
            'target_device_id'     => 'integer',
            'remove_commit_id'     => 'integer',
            'removed_leaf_index'   => 'integer',
            'initiator_device_id'  => 'integer',
            'fallback_session_id'  => 'integer',
            'resolved_at'          => 'datetime',
        ];
    }

    public function isUnresolved(): bool
    {
        return in_array($this->resolution_mode, self::UNRESOLVED_MODES, true);
    }

    public function room(): BelongsTo
    {
        return $this->belongsTo(BchatRoom::class, 'room_id');
    }

    public function session(): BelongsTo
    {
        return $this->belongsTo(BchatRoomSession::class, 'session_id');
    }

    public function targetUser(): BelongsTo
    {
        return $this->belongsTo(User::class, 'target_user_id');
    }

    public function targetDevice(): BelongsTo
    {
        return $this->belongsTo(BchatUserDevice::class, 'target_device_id');
    }

    public function removeCommit(): BelongsTo
    {
        return $this->belongsTo(BchatCommit::class, 'remove_commit_id');
    }

    public function fallbackSession(): BelongsTo
    {
        return $this->belongsTo(BchatRoomSession::class, 'fallback_session_id');
    }
}

