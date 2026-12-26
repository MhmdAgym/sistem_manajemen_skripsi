<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class SemproNotulen extends Model
{
    use HasFactory;

    protected $table = 'sempro_notulen';

    protected $fillable = [
        'sempro_id',
        'notulen_penguji_1',
        'notulen_penguji_2',
        'catatan_pembimbing',
        'tenggat_revisi',
        'diisi_oleh_user_id',
        'peran_pengisi',
        'updated_by_user_id',
        'locked_at',
    ];

    protected function casts(): array
    {
        return [
            'tenggat_revisi' => 'date:Y-m-d',
            'locked_at'      => 'datetime',
        ];
    }

    public function sempro(): BelongsTo
    {
        return $this->belongsTo(Sempro::class, 'sempro_id', 'id_sempro');
    }

    public function diisiOleh(): BelongsTo
    {
        return $this->belongsTo(User::class, 'diisi_oleh_user_id', 'id');
    }

    public function updatedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'updated_by_user_id', 'id');
    }
}

