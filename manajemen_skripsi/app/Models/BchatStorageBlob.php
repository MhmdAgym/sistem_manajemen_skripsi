<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class BchatStorageBlob extends Model
{
    public const STATUS_WRITING = 'WRITING';
    public const STATUS_UNVERIFIED = 'UNVERIFIED';
    public const STATUS_ACTIVE = 'ACTIVE';
    public const STATUS_DELETING = 'DELETING';

    protected $table = 'bchat_storage_blobs';

    protected $primaryKey = 'blob_key';

    public $incrementing = false;

    protected $keyType = 'string';

    protected $fillable = [
        'blob_key',
        'storage_path',
        'storage_hash_sha256',
        'payload_length',
        'status',
        'last_verified_at',
    ];

    protected function casts(): array
    {
        return [
            'payload_length'   => 'integer',
            'last_verified_at' => 'datetime',
            'created_at'       => 'datetime',
            'updated_at'       => 'datetime',
        ];
    }
}

