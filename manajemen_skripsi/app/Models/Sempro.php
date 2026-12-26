<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;

class Sempro extends Model
{
    use HasFactory;

    public const STATUS_MENUNGGU_VERIFIKASI = 'MENUNGGU_VERIFIKASI';
    public const STATUS_REVISI_BERKAS = 'REVISI_BERKAS';
    public const STATUS_BERKAS_DISETUJUI = 'BERKAS_DISETUJUI';
    public const STATUS_TERJADWAL = 'TERJADWAL';
    public const STATUS_DITOLAK = 'DITOLAK';
    public const STATUS_SELESAI = 'SELESAI';

    public const ACTIVE_PENDAFTARAN_STATUSES = [
        self::STATUS_MENUNGGU_VERIFIKASI,
        self::STATUS_REVISI_BERKAS,
        self::STATUS_BERKAS_DISETUJUI,
        self::STATUS_TERJADWAL,
    ];

    protected $table = 'sempro';

    protected $primaryKey = 'id_sempro';

    protected $fillable = [
        'id_skripsi',
        'tanggal_sempro',
        'waktu_sempro',
        'ruangan',
        'status_sempro',
        'status_pendaftaran',
        'catatan_mahasiswa',
        'catatan_admin',
        'diajukan_at',
        'revisi_dikirim_at',
        'diverifikasi_at',
        'admin_verifikator_id',
        'dijadwalkan_at',
        'selesai_at',
        'active_lock_key',
    ];

    protected function casts(): array
    {
        return [
            'diajukan_at'       => 'datetime',
            'revisi_dikirim_at' => 'datetime',
            'diverifikasi_at'   => 'datetime',
            'dijadwalkan_at'    => 'datetime',
            'selesai_at'        => 'datetime',
        ];
    }

    public static function activeLockKeyForSkripsi(int $skripsiId): string
    {
        return "sempro_skripsi_{$skripsiId}";
    }

    // Relasi ke model Skripsi
    public function skripsi(): BelongsTo
    {
        return $this->belongsTo(Skripsi::class, 'id_skripsi', 'id_skripsi');
    }

    // Relasi ke model PengujiSempro
    public function pengujiSempro(): HasMany
    {
        return $this->hasMany(PengujiSempro::class, 'id_sempro', 'id_sempro');
    }

    // Relasi ke model NilaiSempro
    public function nilaiSempro(): HasMany
    {
        return $this->hasMany(NilaiSempro::class, 'id_sempro', 'id_sempro');
    }

    // Relasi ke model UjianSkripsi
    public function ujianSkripsi(): HasOne
    {
        return $this->hasOne(UjianSkripsi::class, 'id_sempro', 'id_sempro');
    }

    public function dokumen(): HasMany
    {
        return $this->hasMany(SemproDokumen::class, 'sempro_id', 'id_sempro');
    }

    public function dokumenTerkini(): HasMany
    {
        return $this->hasMany(SemproDokumen::class, 'sempro_id', 'id_sempro')
            ->where('is_terkini', true);
    }

    public function logs(): HasMany
    {
        return $this->hasMany(SemproLog::class, 'sempro_id', 'id_sempro')
            ->orderByDesc('id');
    }

    public function adminVerifikator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'admin_verifikator_id', 'id');
    }

    public function penilaian(): HasMany
    {
        return $this->hasMany(SemproPenilaian::class, 'sempro_id', 'id_sempro');
    }

    public function notulen(): HasOne
    {
        return $this->hasOne(SemproNotulen::class, 'sempro_id', 'id_sempro');
    }

    public function beritaAcara(): HasOne
    {
        return $this->hasOne(SemproBeritaAcara::class, 'sempro_id', 'id_sempro');
    }
}