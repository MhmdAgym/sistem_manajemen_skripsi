<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class SemproLog extends Model
{
    use HasFactory;

    protected $table = 'sempro_logs';

    protected $fillable = [
        'sempro_id',
        'user_id',
        'aktor_nama',
        'aktor_role',
        'tindakan',
        'status_sebelum',
        'status_sesudah',
        'catatan',
        'metadata',
    ];

    protected function casts(): array
    {
        return [
            'metadata' => 'array',
        ];
    }

    public function sempro(): BelongsTo
    {
        return $this->belongsTo(Sempro::class, 'sempro_id', 'id_sempro');
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class, 'user_id', 'id');
    }
}

