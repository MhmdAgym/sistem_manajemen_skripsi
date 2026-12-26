<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class SemproPenilaian extends Model
{
    use HasFactory;

    public const PERAN_PENGUJI_1 = 'penguji_1';
    public const PERAN_PENGUJI_2 = 'penguji_2';
    public const PERAN_PEMBIMBING_1 = 'pembimbing_1';
    public const PERAN_PEMBIMBING_2 = 'pembimbing_2';

    public const PASSING_GRADE_NA = 55.0;

    protected $table = 'sempro_penilaian';

    protected $fillable = [
        'sempro_id',
        'dosen_id',
        'peran_penilai',
        'a1_kualitas_topik',
        'a2_kedalaman_materi',
        'a3_metodologi',
        'a4_teknik_penulisan',
        'a5_bahasa',
        'a6_kualitas_referensi',
        'rerata_a',
        'b1_penguasaan_materi',
        'b2_penyajian',
        'b3_kemampuan_mempertahankan',
        'b4_sikap',
        'rerata_b',
        'c1_proses_pembimbingan',
        'skor_akhir',
        'catatan_penilai',
        'submitted_at',
        'locked_at',
    ];

    protected function casts(): array
    {
        return [
            'a1_kualitas_topik'          => 'float',
            'a2_kedalaman_materi'        => 'float',
            'a3_metodologi'              => 'float',
            'a4_teknik_penulisan'        => 'float',
            'a5_bahasa'                  => 'float',
            'a6_kualitas_referensi'      => 'float',
            'rerata_a'                   => 'float',
            'b1_penguasaan_materi'       => 'float',
            'b2_penyajian'               => 'float',
            'b3_kemampuan_mempertahankan'=> 'float',
            'b4_sikap'                   => 'float',
            'rerata_b'                   => 'float',
            'c1_proses_pembimbingan'     => 'float',
            'skor_akhir'                 => 'float',
            'submitted_at'               => 'datetime',
            'locked_at'                  => 'datetime',
        ];
    }

    public function sempro(): BelongsTo
    {
        return $this->belongsTo(Sempro::class, 'sempro_id', 'id_sempro');
    }

    public function dosen(): BelongsTo
    {
        return $this->belongsTo(Dosen::class, 'dosen_id', 'id_dosen');
    }

    public function isPenguji(): bool
    {
        return in_array($this->peran_penilai, [self::PERAN_PENGUJI_1, self::PERAN_PENGUJI_2], true);
    }

    public static function isPeranPenguji(string $peran): bool
    {
        return in_array($peran, [self::PERAN_PENGUJI_1, self::PERAN_PENGUJI_2], true);
    }

    /**
     * Menghitung Rerata A, Rerata B, dan Skor Akhir (SAPj atau SAPb) sesuai rumus resmi UNUHA.
     *
     * @param  array<string, mixed>  $scores
     * @return array{rerata_a: float, rerata_b: float, c1: float|null, skor_akhir: float}
     */
    public static function computeScores(string $peranPenilai, array $scores): array
    {
        $aValues = [
            (float) $scores['a1_kualitas_topik'],
            (float) $scores['a2_kedalaman_materi'],
            (float) $scores['a3_metodologi'],
            (float) $scores['a4_teknik_penulisan'],
            (float) $scores['a5_bahasa'],
            (float) $scores['a6_kualitas_referensi'],
        ];

        $bValues = [
            (float) $scores['b1_penguasaan_materi'],
            (float) $scores['b2_penyajian'],
            (float) $scores['b3_kemampuan_mempertahankan'],
            (float) $scores['b4_sikap'],
        ];

        $rerataA = round(array_sum($aValues) / 6, 2);
        $rerataB = round(array_sum($bValues) / 4, 2);

        if (self::isPeranPenguji($peranPenilai)) {
            $skorAkhir = round(((6 * $rerataA) + (4 * $rerataB)) / 10, 2);
            return [
                'rerata_a'   => $rerataA,
                'rerata_b'   => $rerataB,
                'c1'         => null,
                'skor_akhir' => $skorAkhir,
            ];
        }

        $c1 = round((float) $scores['c1_proses_pembimbingan'], 2);
        $skorAkhir = round(((5 * $rerataA) + (3 * $rerataB) + (2 * $c1)) / 10, 2);

        return [
            'rerata_a'   => $rerataA,
            'rerata_b'   => $rerataB,
            'c1'         => $c1,
            'skor_akhir' => $skorAkhir,
        ];
    }

    /**
     * Mengonversi Nilai Akhir (NA) ke Huruf Mutu, Angka Mutu, dan Rekomendasi Kelulusan resmi UNUHA.
     *
     * @return array{nilai_huruf: string, angka_mutu: float, rekomendasi_hasil: string}
     */
    public static function convertNilaiAkhir(float $nilaiAkhir): array
    {
        $na = round($nilaiAkhir, 2);

        $scale = match (true) {
            $na >= 85.0 => ['nilai_huruf' => 'A',  'angka_mutu' => 4.00],
            $na >= 80.0 => ['nilai_huruf' => 'A-', 'angka_mutu' => 3.75],
            $na >= 75.0 => ['nilai_huruf' => 'B+', 'angka_mutu' => 3.50],
            $na >= 70.0 => ['nilai_huruf' => 'B',  'angka_mutu' => 3.00],
            $na >= 65.0 => ['nilai_huruf' => 'B-', 'angka_mutu' => 2.75],
            $na >= 60.0 => ['nilai_huruf' => 'C+', 'angka_mutu' => 2.50],
            $na >= 55.0 => ['nilai_huruf' => 'C',  'angka_mutu' => 2.00],
            $na >= 40.0 => ['nilai_huruf' => 'D',  'angka_mutu' => 1.00],
            default     => ['nilai_huruf' => 'E',  'angka_mutu' => 0.00],
        };

        $scale['rekomendasi_hasil'] = $na >= self::PASSING_GRADE_NA ? 'lulus' : 'tidak lulus';

        return $scale;
    }
}

