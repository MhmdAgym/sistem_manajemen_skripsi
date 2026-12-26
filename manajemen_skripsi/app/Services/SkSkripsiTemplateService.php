<?php

namespace App\Services;

use InvalidArgumentException;

class SkSkripsiTemplateService
{
    public const JENIS_PERMOHONAN = 'permohonan';
    public const JENIS_SK = 'sk';

    /**
     * Pemetaan statis template resmi kampus (diunduh polos tanpa autofill).
     *
     * @var array<string, array{path: string, filename: string, label: string, description: string}>
     */
    private const TEMPLATE_DEFINITIONS = [
        self::JENIS_PERMOHONAN => [
            'path'        => 'templates/sk_skripsi/template_permohonan_pembimbing_skripsi_unuha.docx',
            'filename'    => 'Template_Permohonan_Pembimbing_Skripsi_UNUHA.docx',
            'label'       => 'Surat Permohonan Usulan Pembimbing Skripsi',
            'description' => 'Surat usulan dari Ketua Program Studi kepada Dekan untuk penetapan Pembimbing 1 dan Pembimbing 2.',
        ],
        self::JENIS_SK => [
            'path'        => 'templates/sk_skripsi/template_sk_dekan_pembimbing_skripsi_unuha.docx',
            'filename'    => 'Template_SK_Dekan_Pembimbing_Skripsi_UNUHA.docx',
            'label'       => 'Draft SK Dekan Penunjukan Pembimbing Skripsi',
            'description' => 'Draft Surat Keputusan Dekan yang diisi nomor SK ke staf kemahasiswaan serta ditandatangani Dekan/Kaprodi.',
        ],
    ];

    /**
     * Daftar metadata template yang tersedia untuk ditampilkan pada UI Mahasiswa.
     *
     * @return array<int, array{jenis: string, label: string, description: string, filename: string, available: bool}>
     */
    public function availableTemplates(): array
    {
        $items = [];
        foreach (self::TEMPLATE_DEFINITIONS as $jenis => $meta) {
            $fullPath = resource_path($meta['path']);
            $items[] = [
                'jenis'       => $jenis,
                'label'       => $meta['label'],
                'description' => $meta['description'],
                'filename'    => $meta['filename'],
                'available'   => is_file($fullPath),
            ];
        }

        return $items;
    }

    /**
     * Mengambil path absolut & nama unduhan resmi berdasarkan whitelist jenis template.
     *
     * @return array{path: string, filename: string, label: string}
     */
    public function resolveTemplate(string $jenis): array
    {
        if (!isset(self::TEMPLATE_DEFINITIONS[$jenis])) {
            throw new InvalidArgumentException('Jenis template SK tidak dikenali.');
        }

        $meta = self::TEMPLATE_DEFINITIONS[$jenis];
        $fullPath = resource_path($meta['path']);

        if (!is_file($fullPath)) {
            throw new \RuntimeException("Berkas template resmi {$meta['filename']} belum tersedia di server.");
        }

        return [
            'path'     => $fullPath,
            'filename' => $meta['filename'],
            'label'    => $meta['label'],
        ];
    }
}
