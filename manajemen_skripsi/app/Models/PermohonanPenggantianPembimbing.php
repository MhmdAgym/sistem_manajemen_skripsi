<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class PermohonanPenggantianPembimbing extends Model
{
    use HasFactory;

    public const STATUS_MENUNGGU_PERSETUJUAN = 'MENUNGGU_PERSETUJUAN';
    public const STATUS_DISETUJUI_UNGGAH_SK = 'DISETUJUI_UNGGAH_SK';
    public const STATUS_MENUNGGU_VALIDASI_SK = 'MENUNGGU_VALIDASI_SK';
    public const STATUS_SELESAI = 'SELESAI';
    public const STATUS_DITOLAK = 'DITOLAK';
    public const STATUS_DIBATALKAN = 'DIBATALKAN';

    public const ACTIVE_STATUSES = [
        self::STATUS_MENUNGGU_PERSETUJUAN,
        self::STATUS_DISETUJUI_UNGGAH_SK,
        self::STATUS_MENUNGGU_VALIDASI_SK,
    ];

    protected $table = 'permohonan_penggantian_pembimbing';

    protected $fillable = [
        'skripsi_id',
        'mahasiswa_id',
        'status',
        'alasan_mahasiswa',
        'catatan_admin',
        'admin_peninjau_id',
        'ditinjau_at',
        'disetujui_unggah_at',
        'sk_dokumen_lama_id',
        'sk_dokumen_pengganti_id',
        'sk_diunggah_at',
        'diproses_by_admin_id',
        'diproses_at',
        'penugasan_lama_1_id',
        'penugasan_lama_2_id',
        'penugasan_baru_1_id',
        'penugasan_baru_2_id',
    ];

    protected function casts(): array
    {
        return [
            'ditinjau_at'         => 'datetime',
            'disetujui_unggah_at' => 'datetime',
            'sk_diunggah_at'      => 'datetime',
            'diproses_at'         => 'datetime',
        ];
    }

    public function skripsi(): BelongsTo
    {
        return $this->belongsTo(Skripsi::class, 'skripsi_id', 'id_skripsi');
    }

    public function mahasiswa(): BelongsTo
    {
        return $this->belongsTo(Mahasiswa::class, 'mahasiswa_id', 'id_mahasiswa');
    }

    public function adminPeninjau(): BelongsTo
    {
        return $this->belongsTo(User::class, 'admin_peninjau_id', 'id');
    }

    public function diprosesByAdmin(): BelongsTo
    {
        return $this->belongsTo(User::class, 'diproses_by_admin_id', 'id');
    }

    public function skDokumenLama(): BelongsTo
    {
        return $this->belongsTo(SkSkripsiDokumen::class, 'sk_dokumen_lama_id', 'id');
    }

    public function skDokumenPengganti(): BelongsTo
    {
        return $this->belongsTo(SkSkripsiDokumen::class, 'sk_dokumen_pengganti_id', 'id');
    }

    public function penugasanLama1(): BelongsTo
    {
        return $this->belongsTo(PenugasanPembimbing::class, 'penugasan_lama_1_id', 'id');
    }

    public function penugasanLama2(): BelongsTo
    {
        return $this->belongsTo(PenugasanPembimbing::class, 'penugasan_lama_2_id', 'id');
    }

    public function penugasanBaru1(): BelongsTo
    {
        return $this->belongsTo(PenugasanPembimbing::class, 'penugasan_baru_1_id', 'id');
    }

    public function penugasanBaru2(): BelongsTo
    {
        return $this->belongsTo(PenugasanPembimbing::class, 'penugasan_baru_2_id', 'id');
    }
}

