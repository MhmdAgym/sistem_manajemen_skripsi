<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class SemproBeritaAcara extends Model
{
    use HasFactory;

    public const STATUS_DRAFT = 'DRAFT';
    public const STATUS_DIFINALISASI_PENGUJI = 'DIFINALISASI_PENGUJI';
    public const STATUS_DISAHKAN_ADMIN = 'DISAHKAN_ADMIN';

    protected $table = 'sempro_berita_acara';

    protected $fillable = [
        'sempro_id',
        'nomor_berita_acara',
        'tanggal_pelaksanaan',
        'waktu_mulai',
        'waktu_selesai',
        'lokasi_sidang',
        'nilai_akhir',
        'nilai_huruf',
        'angka_mutu',
        'rekomendasi_hasil',
        'keputusan_akhir',
        'status_berita_acara',
        'ketua_penguji_dosen_id',
        'penguji_2_dosen_id',
        'kaprodi_nama',
        'kaprodi_nidn',
        'catatan_berita_acara',
        'difinalisasi_penguji_by_user_id',
        'difinalisasi_penguji_at',
        'disahkan_admin_by_user_id',
        'disahkan_admin_at',
    ];

    protected function casts(): array
    {
        return [
            'tanggal_pelaksanaan'      => 'date:Y-m-d',
            'nilai_akhir'              => 'float',
            'angka_mutu'               => 'float',
            'difinalisasi_penguji_at'  => 'datetime',
            'disahkan_admin_at'        => 'datetime',
        ];
    }

    public function sempro(): BelongsTo
    {
        return $this->belongsTo(Sempro::class, 'sempro_id', 'id_sempro');
    }

    public function ketuaPenguji(): BelongsTo
    {
        return $this->belongsTo(Dosen::class, 'ketua_penguji_dosen_id', 'id_dosen');
    }

    public function penguji2(): BelongsTo
    {
        return $this->belongsTo(Dosen::class, 'penguji_2_dosen_id', 'id_dosen');
    }

    public function difinalisasiPengujiBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'difinalisasi_penguji_by_user_id', 'id');
    }

    public function disahkanAdminBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'disahkan_admin_by_user_id', 'id');
    }
}

