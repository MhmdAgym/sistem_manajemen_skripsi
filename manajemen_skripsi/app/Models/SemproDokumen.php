<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class SemproDokumen extends Model
{
    use HasFactory;

    public const MAX_PROPOSAL_FILE_BYTES = 10_000_000; // 10 MB desimal khusus berkas Proposal
    public const MAX_REQUIREMENT_FILE_BYTES = 1_000_000; // 1 MB desimal untuk 8 berkas persyaratan lainnya
    public const MAX_FILE_BYTES = self::MAX_PROPOSAL_FILE_BYTES; // alias kompatibilitas

    public const SLOT_PROPOSAL = 'proposal';
    public const SLOT_TRANSKRIP = 'transkrip_sementara';
    public const SLOT_UKBI_NHEAT = 'sertifikat_ukbi_nheat';
    public const SLOT_OPDIK_ORIENTASI_PKKMB = 'sertifikat_opdik_orientasi_pkkmb';
    public const SLOT_BTA = 'sertifikat_bta';
    public const SLOT_KKN = 'sertifikat_kkn';
    public const SLOT_KRS = 'krs_terakhir';
    public const SLOT_BUKTI_PEMBAYARAN = 'bukti_pembayaran';
    public const SLOT_KARTU_PARTISIPASI = 'kartu_partisipasi_sempro';

    public const STATUS_MENUNGGU = 'MENUNGGU_PEMERIKSAAN';
    public const STATUS_TERVERIFIKASI = 'TERVERIFIKASI';
    public const STATUS_PERLU_PERBAIKAN = 'PERLU_PERBAIKAN';
    public const STATUS_DITOLAK = 'DITOLAK';

    public const VALID_STATUSES = [
        self::STATUS_MENUNGGU,
        self::STATUS_TERVERIFIKASI,
        self::STATUS_PERLU_PERBAIKAN,
        self::STATUS_DITOLAK,
    ];

    /**
     * Definisi resmi 9 slot berkas wajib pendaftaran Sempro UNUHA.
     * Urutan kunci menentukan urutan checklist dan form UI.
     */
    public const SLOT_DEFINITIONS = [
        self::SLOT_PROPOSAL => [
            'kode'           => self::SLOT_PROPOSAL,
            'urutan'         => 1,
            'nama'           => 'Naskah Proposal',
            'aturan'         => 'Format PDF atau DOCX (maks. 10 MB).',
            'mimes'          => ['pdf', 'docx'],
            'max_size_bytes' => self::MAX_PROPOSAL_FILE_BYTES,
            'alternatif'     => null,
        ],
        self::SLOT_TRANSKRIP => [
            'kode'           => self::SLOT_TRANSKRIP,
            'urutan'         => 2,
            'nama'           => 'Transkrip Nilai Sementara',
            'aturan'         => 'Wajib, format PDF (maks. 1 MB).',
            'mimes'          => ['pdf'],
            'max_size_bytes' => self::MAX_REQUIREMENT_FILE_BYTES,
            'alternatif'     => null,
        ],
        self::SLOT_UKBI_NHEAT => [
            'kode'           => self::SLOT_UKBI_NHEAT,
            'urutan'         => 3,
            'nama'           => 'Sertifikat UKBI / NHEAT',
            'aturan'         => 'Cukup salah satu (UKBI atau NHEAT), format PDF (maks. 1 MB).',
            'mimes'          => ['pdf'],
            'max_size_bytes' => self::MAX_REQUIREMENT_FILE_BYTES,
            'alternatif'     => null,
        ],
        self::SLOT_OPDIK_ORIENTASI_PKKMB => [
            'kode'           => self::SLOT_OPDIK_ORIENTASI_PKKMB,
            'urutan'         => 4,
            'nama'           => 'Sertifikat OPDIK / Orientasi / PKKMB',
            'aturan'         => 'Cukup salah satu (OPDIK, Orientasi, atau PKKMB), format PDF (maks. 1 MB).',
            'mimes'          => ['pdf'],
            'max_size_bytes' => self::MAX_REQUIREMENT_FILE_BYTES,
            'alternatif'     => null,
        ],
        self::SLOT_BTA => [
            'kode'           => self::SLOT_BTA,
            'urutan'         => 5,
            'nama'           => 'Sertifikat BTA',
            'aturan'         => 'Wajib (terpisah dari KKN), format PDF (maks. 1 MB).',
            'mimes'          => ['pdf'],
            'max_size_bytes' => self::MAX_REQUIREMENT_FILE_BYTES,
            'alternatif'     => null,
        ],
        self::SLOT_KKN => [
            'kode'           => self::SLOT_KKN,
            'urutan'         => 6,
            'nama'           => 'Sertifikat KKN',
            'aturan'         => 'Wajib (terpisah dari BTA), format PDF (maks. 1 MB).',
            'mimes'          => ['pdf'],
            'max_size_bytes' => self::MAX_REQUIREMENT_FILE_BYTES,
            'alternatif'     => null,
        ],
        self::SLOT_KRS => [
            'kode'           => self::SLOT_KRS,
            'urutan'         => 7,
            'nama'           => 'KRS Terakhir',
            'aturan'         => 'Wajib, format PDF (maks. 1 MB).',
            'mimes'          => ['pdf'],
            'max_size_bytes' => self::MAX_REQUIREMENT_FILE_BYTES,
            'alternatif'     => null,
        ],
        self::SLOT_BUKTI_PEMBAYARAN => [
            'kode'           => self::SLOT_BUKTI_PEMBAYARAN,
            'urutan'         => 8,
            'nama'           => 'Bukti Pembayaran Gabungan',
            'aturan'         => 'Satu file PDF gabungan: Ujian Proposal, PPL/Magang, KKN, dan Micro (maks. 1 MB).',
            'mimes'          => ['pdf'],
            'max_size_bytes' => self::MAX_REQUIREMENT_FILE_BYTES,
            'alternatif'     => null,
        ],
        self::SLOT_KARTU_PARTISIPASI => [
            'kode'           => self::SLOT_KARTU_PARTISIPASI,
            'urutan'         => 9,
            'nama'           => 'Kartu Partisipasi Seminar Proposal',
            'aturan'         => 'Wajib sudah ditandatangani Kaprodi, format PDF (maks. 1 MB).',
            'mimes'          => ['pdf'],
            'max_size_bytes' => self::MAX_REQUIREMENT_FILE_BYTES,
            'alternatif'     => null,
        ],
    ];

    protected $table = 'sempro_dokumen';

    protected $hidden = [
        'file_path',
    ];

    protected $fillable = [
        'sempro_id',
        'skripsi_id',
        'mahasiswa_id',
        'slot_kode',
        'jenis_alternatif',
        'versi_ke',
        'is_terkini',
        'induk_dokumen_id',
        'file_path',
        'file_mime',
        'file_ext',
        'file_size_bytes',
        'file_hash_sha256',
        'status_dokumen',
        'catatan_admin',
        'admin_id',
        'diperiksa_at',
    ];

    protected function casts(): array
    {
        return [
            'versi_ke'        => 'integer',
            'is_terkini'      => 'boolean',
            'file_size_bytes' => 'integer',
            'diperiksa_at'    => 'datetime',
        ];
    }

    public static function requiredSlotKeys(): array
    {
        return array_keys(self::SLOT_DEFINITIONS);
    }

    public static function slotDefinitionsList(): array
    {
        return array_values(self::SLOT_DEFINITIONS);
    }

    public static function slotFieldName(string $slotKode): string
    {
        return 'file_' . $slotKode;
    }

    public static function maxFileBytesForSlot(string $slotKode): int
    {
        return (int) (self::SLOT_DEFINITIONS[$slotKode]['max_size_bytes'] ?? self::MAX_REQUIREMENT_FILE_BYTES);
    }

    /**
     * Menghasilkan aturan validasi Laravel untuk 9 berkas Sempro secara seragam.
     *
     * @return array<string, array<int, mixed>>
     */
    public static function fileValidationRules(bool $required): array
    {
        $rules = [];
        foreach (self::SLOT_DEFINITIONS as $slotKode => $meta) {
            $field = self::slotFieldName($slotKode);
            $mimesRule = 'mimes:' . implode(',', $meta['mimes']);
            $maxBytes = self::maxFileBytesForSlot($slotKode);
            $maxLabel = $maxBytes === self::MAX_PROPOSAL_FILE_BYTES
                ? '10.000.000 byte (10 MB)'
                : '1.000.000 byte (1 MB)';
            $label = $meta['nama'];

            $rules[$field] = [
                $required ? 'required' : 'nullable',
                'file',
                $mimesRule,
                function (string $attribute, mixed $value, \Closure $fail) use ($maxBytes, $maxLabel, $label): void {
                    if (
                        $value instanceof \Illuminate\Http\UploadedFile
                        && $value->isValid()
                        && $value->getSize() > $maxBytes
                    ) {
                        $fail("Ukuran {$label} tidak boleh melebihi {$maxLabel}.");
                    }
                },
            ];
        }

        return $rules;
    }

    /**
     * @return array<string, string>
     */
    public static function fileValidationMessages(): array
    {
        $messages = [];
        foreach (self::SLOT_DEFINITIONS as $slotKode => $meta) {
            $field = self::slotFieldName($slotKode);
            $label = $meta['nama'];
            $allowedText = strtoupper(implode(' / ', $meta['mimes']));

            $messages["{$field}.required"] = "Berkas {$label} wajib diunggah.";
            $messages["{$field}.file"] = "Input {$label} harus berupa berkas yang valid.";
            $messages["{$field}.mimes"] = "Format berkas {$label} wajib berupa {$allowedText}.";
        }

        return $messages;
    }

    public function sempro(): BelongsTo
    {
        return $this->belongsTo(Sempro::class, 'sempro_id', 'id_sempro');
    }

    public function skripsi(): BelongsTo
    {
        return $this->belongsTo(Skripsi::class, 'skripsi_id', 'id_skripsi');
    }

    public function mahasiswa(): BelongsTo
    {
        return $this->belongsTo(Mahasiswa::class, 'mahasiswa_id', 'id_mahasiswa');
    }

    public function admin(): BelongsTo
    {
        return $this->belongsTo(User::class, 'admin_id', 'id');
    }

    public function indukDokumen(): BelongsTo
    {
        return $this->belongsTo(self::class, 'induk_dokumen_id', 'id');
    }
}
