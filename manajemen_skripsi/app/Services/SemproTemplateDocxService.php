<?php

namespace App\Services;

use App\Models\PenugasanKaprodi;
use App\Models\PenugasanPembimbing;
use App\Models\Sempro;
use App\Models\SemproBeritaAcara;
use App\Models\SemproNotulen;
use App\Models\SemproPenilaian;
use Carbon\Carbon;
use Illuminate\Support\Collection;

class SemproTemplateDocxService
{
    public const VALID_TYPES = ['penilaian', 'notulen', 'berita-acara', 'paket-lengkap'];

    private const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

    public function templatePath(): string
    {
        return resource_path('templates/sempro/template_pelaksanaan_sempro_unuha.docx');
    }

    /**
     * Menghasilkan berkas DOCX sementara hasil pengisian template resmi UNUHA (TTD dibiarkan kosong).
     * Pemanggil wajib menghapus berkas setelah di-stream/diunduh.
     */
    public function generatePopulatedDocx(
        Sempro $sempro,
        string $jenis,
        ?PenugasanKaprodi $kaprodiAktif = null,
        ?Collection $pembimbingAktif = null
    ): string {
        if (!in_array($jenis, self::VALID_TYPES, true)) {
            throw new \InvalidArgumentException("Jenis dokumen DOCX [{$jenis}] tidak valid.");
        }

        $template = $this->templatePath();
        if (!is_file($template)) {
            throw new \RuntimeException('Template resmi UNUHA (.docx) belum tersedia di server.');
        }

        if (!class_exists(\ZipArchive::class)) {
            throw new \RuntimeException('Ekstensi ZipArchive PHP belum tersedia untuk memproses DOCX.');
        }

        $tempPath = tempnam(sys_get_temp_dir(), 'sempro_unuha_');
        if ($tempPath === false || !copy($template, $tempPath)) {
            throw new \RuntimeException('Gagal menyiapkan berkas sementara DOCX.');
        }

        $zip = new \ZipArchive();
        if ($zip->open($tempPath) !== true) {
            @unlink($tempPath);
            throw new \RuntimeException('Gagal membuka arsip template DOCX.');
        }

        try {
            $documentXml = $zip->getFromName('word/document.xml');
            if ($documentXml === false || trim($documentXml) === '') {
                throw new \RuntimeException('Struktur word/document.xml pada template DOCX tidak valid.');
            }

            $dom = new \DOMDocument('1.0', 'UTF-8');
            $dom->preserveWhiteSpace = true;
            $dom->formatOutput = false;

            if (!@$dom->loadXML($documentXml, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING)) {
                throw new \RuntimeException('Gagal mem-parsing word/document.xml template DOCX.');
            }

            $this->populateDocumentDom($dom, $sempro, $jenis, $kaprodiAktif, $pembimbingAktif);

            $updatedXml = $dom->saveXML();
            if ($updatedXml === false) {
                throw new \RuntimeException('Gagal menyimpan XML hasil pengisian DOCX.');
            }

            $zip->addFromString('word/document.xml', $updatedXml);
        } catch (\Throwable $e) {
            $zip->close();
            @unlink($tempPath);
            throw $e;
        }

        $zip->close();

        return $tempPath;
    }

    private function populateDocumentDom(
        \DOMDocument $dom,
        Sempro $sempro,
        string $jenis,
        ?PenugasanKaprodi $kaprodiAktif,
        ?Collection $pembimbingAktif
    ): void {
        $xpath = new \DOMXPath($dom);
        $xpath->registerNamespace('w', self::W_NS);

        $body = $xpath->query('/w:document/w:body')->item(0);
        if (!$body instanceof \DOMElement) {
            throw new \RuntimeException('Elemen w:body tidak ditemukan pada template DOCX.');
        }

        $children = [];
        foreach ($body->childNodes as $child) {
            if ($child instanceof \DOMElement) {
                $children[] = $child;
            }
        }

        if (count($children) < 75) {
            throw new \RuntimeException('Struktur template DOCX UNUHA tidak sesuai indeks standar (minimum 75 node).');
        }

        $page1Proto = array_slice($children, 0, 18);   // BODY[0..17] (diakhiri page break [17])
        $page2Proto = array_slice($children, 18, 21);  // BODY[18..38] (diakhiri page break [38])
        $page3Proto = array_slice($children, 39, 35);  // BODY[39..73]
        $sectPr     = $children[74]->cloneNode(true);  // BODY[74]

        // Kloning prototipe sebelum membersihkan isi body
        $cloneNodes = static fn (array $nodes): array => array_map(
            static fn (\DOMElement $el): \DOMElement => $el->cloneNode(true),
            $nodes
        );

        while ($body->firstChild) {
            $body->removeChild($body->firstChild);
        }

        $includePenilaian  = in_array($jenis, ['penilaian', 'paket-lengkap'], true);
        $includeNotulen    = in_array($jenis, ['notulen', 'paket-lengkap'], true);
        $includeBerita     = in_array($jenis, ['berita-acara', 'paket-lengkap'], true);

        $sectionsToAppend = [];

        if ($includePenilaian) {
            $penilaianList = $this->sortPenilaian($sempro->penilaian ?? collect());
            if ($penilaianList->isEmpty()) {
                $sectionsToAppend[] = $this->fillPage1Section(
                    $dom,
                    $xpath,
                    $cloneNodes($page1Proto),
                    $sempro,
                    null
                );
            } else {
                foreach ($penilaianList as $penilaian) {
                    $sectionsToAppend[] = $this->fillPage1Section(
                        $dom,
                        $xpath,
                        $cloneNodes($page1Proto),
                        $sempro,
                        $penilaian
                    );
                }
            }
        }

        if ($includeNotulen) {
            $sectionsToAppend[] = $this->fillPage2Section(
                $dom,
                $xpath,
                $cloneNodes($page2Proto),
                $sempro,
                $kaprodiAktif,
                $pembimbingAktif
            );
        }

        if ($includeBerita) {
            $sectionsToAppend[] = $this->fillPage3Section(
                $dom,
                $xpath,
                $cloneNodes($page3Proto),
                $sempro,
                $kaprodiAktif
            );
        }

        $lastSectionIndex = count($sectionsToAppend) - 1;
        foreach ($sectionsToAppend as $secIdx => $nodes) {
            if ($secIdx === $lastSectionIndex && !empty($nodes)) {
                $lastNode = end($nodes);
                if ($lastNode instanceof \DOMElement && $this->containsPageBreak($xpath, $lastNode)) {
                    array_pop($nodes);
                }
            }
            foreach ($nodes as $node) {
                $body->appendChild($node);
            }
        }

        $body->appendChild($sectPr);
    }

    /**
     * Halaman 1: Mengisi Lembar Penilaian per Penilai (TTD tetap kosong).
     *
     * @param  array<int, \DOMElement>  $nodes
     * @return array<int, \DOMElement>
     */
    private function fillPage1Section(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        array $nodes,
        Sempro $sempro,
        ?SemproPenilaian $penilaian
    ): array {
        $mhs = $sempro->skripsi?->mahasiswa;
        $prodi = $mhs?->prodi ?: '-';
        $prodiUpper = mb_strtoupper($prodi, 'UTF-8');
        $tanggalRef = $sempro->beritaAcara?->tanggal_pelaksanaan ?? $sempro->tanggal_sempro;
        $year = $tanggalRef ? Carbon::parse($tanggalRef)->format('Y') : date('Y');
        $hariTanggal = $this->formatHariTanggalIndonesia($tanggalRef);

        // BODY[2]: Judul Lembar Penilaian
        if (isset($nodes[2])) {
            $this->replaceParagraphText(
                $dom,
                $xpath,
                $nodes[2],
                "LEMBAR PENILAIAN UJIAN PROPOSAL/SKRIPSI PROGRAM STUDI {$prodiUpper} TAHUN {$year}"
            );
        }

        // BODY[3]: TBL #1 (Nama, NIM, Penguji/Pembimbing, Hari/Tanggal)
        $peranLabel = $penilaian ? $this->formatPeranPenilaiLabel($penilaian->peran_penilai) : 'Penguji / Pembimbing';
        $penilaiNama = $penilaian?->dosen
            ? "{$penilaian->dosen->nama_dosen} ({$peranLabel})"
            : '-';

        if (isset($nodes[3])) {
            $rows1 = $this->getTableRows($xpath, $nodes[3]);
            $this->setTableCellText($dom, $xpath, $rows1, 0, 2, ' ' . ($mhs?->nama_mahasiswa ?: '-'));
            $this->setTableCellText($dom, $xpath, $rows1, 1, 2, ' ' . ($mhs?->NIM ?: '-'));
            $this->setTableCellText(
                $dom,
                $xpath,
                $rows1,
                2,
                0,
                $penilaian && !$penilaian->isPenguji() ? 'Pembimbing' : 'Penguji'
            );
            $this->setTableCellText($dom, $xpath, $rows1, 2, 2, ' ' . $penilaiNama);
            $this->setTableCellText($dom, $xpath, $rows1, 3, 2, ' ' . $hariTanggal);
        }

        // BODY[5]: TBL #2 (Komponen Nilai A, B, C, SAPj, SAPb)
        if (isset($nodes[5]) && $penilaian !== null) {
            $rows2 = $this->getTableRows($xpath, $nodes[5]);
            $isPenguji = $penilaian->isPenguji();
            $targetColRegular = $isPenguji ? 2 : 3;
            $emptyColRegular = $isPenguji ? 3 : 2;
            $targetColSummary = $isPenguji ? 1 : 2;

            // A.1 - A.6 (rows 3..8)
            $aFields = [
                3 => $penilaian->a1_kualitas_topik,
                4 => $penilaian->a2_kedalaman_materi,
                5 => $penilaian->a3_metodologi,
                6 => $penilaian->a4_teknik_penulisan,
                7 => $penilaian->a5_bahasa,
                8 => $penilaian->a6_kualitas_referensi,
            ];
            foreach ($aFields as $rIdx => $val) {
                $this->setTableCellText($dom, $xpath, $rows2, $rIdx, $targetColRegular, $this->fmtNum($val), true);
                $this->setTableCellText($dom, $xpath, $rows2, $rIdx, $emptyColRegular, '', true);
            }

            // Rerata A (row 9, cell col 1 = Penguji, col 2 = Pembimbing)
            $this->setTableCellText($dom, $xpath, $rows2, 9, $targetColSummary, $this->fmtNum($penilaian->rerata_a), true);
            $this->setTableCellText($dom, $xpath, $rows2, 9, $isPenguji ? 2 : 1, '', true);

            // B.1 - B.4 (rows 11..14)
            $bFields = [
                11 => $penilaian->b1_penguasaan_materi,
                12 => $penilaian->b2_penyajian,
                13 => $penilaian->b3_kemampuan_mempertahankan,
                14 => $penilaian->b4_sikap,
            ];
            foreach ($bFields as $rIdx => $val) {
                $this->setTableCellText($dom, $xpath, $rows2, $rIdx, $targetColRegular, $this->fmtNum($val), true);
                $this->setTableCellText($dom, $xpath, $rows2, $rIdx, $emptyColRegular, '', true);
            }

            // Rerata B (row 15)
            $this->setTableCellText($dom, $xpath, $rows2, 15, $targetColSummary, $this->fmtNum($penilaian->rerata_b), true);
            $this->setTableCellText($dom, $xpath, $rows2, 15, $isPenguji ? 2 : 1, '', true);

            // C.1 Proses pembimbingan (row 17, col 3 = Pembimbing) & SAPj (row 18, col 1) / SAPb (row 19, col 2)
            if (!$isPenguji) {
                $this->setTableCellText($dom, $xpath, $rows2, 17, 3, $this->fmtNum($penilaian->c1_proses_pembimbingan), true);
                $this->setTableCellText($dom, $xpath, $rows2, 19, 2, $this->fmtNum($penilaian->skor_akhir), true);
                $this->setTableCellText($dom, $xpath, $rows2, 18, 1, '', true);
            } else {
                $this->setTableCellText($dom, $xpath, $rows2, 18, 1, $this->fmtNum($penilaian->skor_akhir), true);
                $this->setTableCellText($dom, $xpath, $rows2, 19, 2, '', true);
            }
        }

        // BODY[11]: Garis titik-titik TTD Penguji/Pembimbing sengaja dibiarkan kosong untuk TTD basah.
        return $nodes;
    }

    /**
     * Halaman 2: Mengisi Hasil Notulen Ujian Proposal (TTD Kaprodi tetap kosong).
     *
     * @param  array<int, \DOMElement>  $nodes
     * @return array<int, \DOMElement>
     */
    private function fillPage2Section(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        array $nodes,
        Sempro $sempro,
        ?PenugasanKaprodi $kaprodiAktif,
        ?Collection $pembimbingAktif
    ): array {
        $mhs = $sempro->skripsi?->mahasiswa;
        $prodi = $mhs?->prodi ?: '-';
        $judul = $sempro->skripsi?->judul ?: '-';

        $pembimbingNames = ($pembimbingAktif ?? collect())
            ->map(fn (PenugasanPembimbing $p) => $p->dosen?->nama_dosen)
            ->filter()
            ->implode(', ');
        if ($pembimbingNames === '') {
            $pembimbingNames = '-';
        }

        /** @var SemproNotulen|null $notulen */
        $notulen = $sempro->notulen;
        $ba = $sempro->beritaAcara;
        $tanggalRef = $ba?->tanggal_pelaksanaan ?? $sempro->tanggal_sempro;
        $tanggalIndo = $this->formatTanggalBulanTahun($tanggalRef);
        $kaprodiNama = $ba?->kaprodi_nama ?? $kaprodiAktif?->dosen?->nama_dosen;

        // Index relatif di page2Proto = BODY index - 18
        // BODY[22] => [4] TBL #3
        if (isset($nodes[4])) {
            $rows3 = $this->getTableRows($xpath, $nodes[4]);
            $this->setTableCellText($dom, $xpath, $rows3, 1, 1, ': ' . ($mhs?->nama_mahasiswa ?: '-'));
            $this->setTableCellText($dom, $xpath, $rows3, 2, 1, ': ' . ($mhs?->NIM ?: '-'));
            $this->setTableCellText($dom, $xpath, $rows3, 3, 1, ': ' . $prodi);
            $this->setTableCellText($dom, $xpath, $rows3, 4, 1, ': ' . $judul);
            $this->setTableCellText($dom, $xpath, $rows3, 5, 1, ': ' . $pembimbingNames);
        }

        // BODY[23] => [5]: Hapus garis titik-titik sisa bawah tabel judul
        if (isset($nodes[5])) {
            $this->replaceParagraphText($dom, $xpath, $nodes[5], '');
        }

        // BODY[25..27] => [7..9]: Hasil Notulen Penguji 1
        $notulen1Text = trim((string) ($notulen?->notulen_penguji_1 ?? '-'));
        if (isset($nodes[7])) {
            $this->replaceParagraphMultilineText($dom, $xpath, $nodes[7], $notulen1Text);
        }
        foreach ([8, 9] as $clearIdx) {
            if (isset($nodes[$clearIdx])) {
                $this->replaceParagraphText($dom, $xpath, $nodes[$clearIdx], '');
            }
        }

        // BODY[29..32] => [11..14]: Hasil Notulen Penguji 2 (+ catatan pembimbing / tenggat bila ada)
        $notulen2Parts = [trim((string) ($notulen?->notulen_penguji_2 ?? '-'))];
        if (!empty($notulen?->catatan_pembimbing)) {
            $notulen2Parts[] = 'Catatan Pembimbing: ' . trim((string) $notulen->catatan_pembimbing);
        }
        if (!empty($notulen?->tenggat_revisi)) {
            $notulen2Parts[] = 'Tenggat Revisi: ' . $this->formatTanggalBulanTahun($notulen->tenggat_revisi);
        }
        $notulen2Text = implode("\n", array_filter($notulen2Parts, fn ($v) => $v !== ''));

        if (isset($nodes[11])) {
            $this->replaceParagraphMultilineText($dom, $xpath, $nodes[11], $notulen2Text);
        }
        foreach ([12, 13, 14] as $clearIdx) {
            if (isset($nodes[$clearIdx])) {
                $this->replaceParagraphText($dom, $xpath, $nodes[$clearIdx], '');
            }
        }

        // BODY[33] => [15]: OKU Timur, Tanggal
        if (isset($nodes[15])) {
            $this->replaceParagraphText($dom, $xpath, $nodes[15], "OKU Timur, {$tanggalIndo}");
        }

        // BODY[34] => [16]: Kaprodi <Prodi>
        if (isset($nodes[16])) {
            $kaprodiLabel = $kaprodiNama
                ? "Kaprodi {$prodi}\n\n\n\n{$kaprodiNama}"
                : "Kaprodi {$prodi}";
            $this->replaceParagraphText($dom, $xpath, $nodes[16], "Kaprodi {$prodi}");
        }

        // BODY[36] => [18]: Garis titik-titik TTD Kaprodi tetap dibiarkan kosong untuk tanda tangan basah.
        return $nodes;
    }

    /**
     * Halaman 3: Mengisi Berita Acara Ujian Proposal (TTD Kaprodi & Ketua Tim Penguji tetap kosong).
     *
     * @param  array<int, \DOMElement>  $nodes
     * @return array<int, \DOMElement>
     */
    private function fillPage3Section(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        array $nodes,
        Sempro $sempro,
        ?PenugasanKaprodi $kaprodiAktif
    ): array {
        $mhs = $sempro->skripsi?->mahasiswa;
        $prodi = $mhs?->prodi ?: '-';
        $prodiUpper = mb_strtoupper($prodi, 'UTF-8');
        $judul = $sempro->skripsi?->judul ?: '-';

        /** @var SemproBeritaAcara|null $ba */
        $ba = $sempro->beritaAcara;
        $tanggalPelaksanaan = $ba?->tanggal_pelaksanaan ?? $sempro->tanggal_sempro;
        $carbonTanggal = $tanggalPelaksanaan ? Carbon::parse($tanggalPelaksanaan)->locale('id') : Carbon::now()->locale('id');

        $hariText = $carbonTanggal->translatedFormat('l');
        $tanggalAngka = $carbonTanggal->format('d');
        $bulanText = $carbonTanggal->translatedFormat('F');
        $tahunAngka = (int) $carbonTanggal->format('Y');
        $tahunTerbilang = $this->tahunTerbilang($tahunAngka);
        $tanggalIndo = $this->formatTanggalBulanTahun($carbonTanggal);

        $lokasi = trim((string) ($ba?->lokasi_sidang ?: ($sempro->ruangan ?: 'Kampus Universitas Nurul Huda')));

        $penguji1 = $ba?->ketuaPenguji?->nama_dosen
            ?? $sempro->pengujiSempro?->firstWhere('peran', 'penguji 1')?->dosen?->nama_dosen
            ?? '-';
        $penguji2 = $ba?->penguji2?->nama_dosen
            ?? $sempro->pengujiSempro?->firstWhere('peran', 'penguji 2')?->dosen?->nama_dosen
            ?? '-';

        $statusHasil = $ba?->keputusan_akhir ?? $ba?->rekomendasi_hasil ?? $sempro->status_sempro;
        $isLulus = $statusHasil === 'lulus';
        $hasilUpper = $isLulus ? 'LULUS' : 'TIDAK LULUS';
        $nilaiAkhirStr = $ba !== null ? number_format((float) $ba->nilai_akhir, 2, ',', '.') : '-';
        $hurufMutuStr = $ba?->nilai_huruf ?: '-';

        $tanggalLulusText = $isLulus
            ? $this->formatTanggalBulanTahun($ba?->disahkan_admin_at ?? $tanggalPelaksanaan)
            : '-';

        // Index relatif di page3Proto = BODY index - 39
        // BODY[43] => [4]: PROGRAM STUDI ...
        if (isset($nodes[4])) {
            $this->replaceParagraphText($dom, $xpath, $nodes[4], "PROGRAM STUDI {$prodiUpper}");
        }

        // BODY[45] & BODY[46] => [6] & [7]: Hari/Tanggal/Bulan/Tahun
        if (isset($nodes[6])) {
            $this->replaceParagraphText(
                $dom,
                $xpath,
                $nodes[6],
                "Pada hari ini {$hariText} tanggal {$tanggalAngka} bulan {$bulanText} tahun {$tahunTerbilang}"
            );
        }
        if (isset($nodes[7])) {
            $this->replaceParagraphText($dom, $xpath, $nodes[7], '');
        }

        // BODY[47] => [8]: bertempat di ...
        if (isset($nodes[8])) {
            $this->replaceParagraphText(
                $dom,
                $xpath,
                $nodes[8],
                "bertempat di {$lokasi} telah dilaksanakan Ujian Proposal Skripsi terhadap mahasiswa :"
            );
        }

        // BODY[49] => [10]: TBL #4 (Nama, Program Studi, Judul Proposal)
        if (isset($nodes[10])) {
            $rows4 = $this->getTableRows($xpath, $nodes[10]);
            $this->setTableCellText($dom, $xpath, $rows4, 0, 1, ': ' . ($mhs?->nama_mahasiswa ?: '-'));
            $this->setTableCellText($dom, $xpath, $rows4, 1, 1, ': ' . $prodi);
            $this->setTableCellText($dom, $xpath, $rows4, 2, 1, ': ' . $judul);
        }

        // BODY[50..53] => [11..14]: Hapus garis titik-titik sisa bawah tabel judul
        foreach ([11, 12, 13, 14] as $clearIdx) {
            if (isset($nodes[$clearIdx])) {
                $this->replaceParagraphText($dom, $xpath, $nodes[$clearIdx], '');
            }
        }

        // BODY[56] => [17]: Berdasarkan hasil pengujian ... LULUS / TIDAK LULUS
        if (isset($nodes[17])) {
            $this->replaceParagraphTextWithBoldSuffix(
                $dom,
                $xpath,
                $nodes[17],
                'Berdasarkan hasil pengujian, maka mahasiswa tersebut dinyatakan ',
                $hasilUpper
            );
        }

        // BODY[57] => [18]: dengan nilai ... dengan huruf mutu ...
        if (isset($nodes[18])) {
            $this->replaceParagraphText(
                $dom,
                $xpath,
                $nodes[18],
                "Ujian Proposal Skripsi dengan nilai {$nilaiAkhirStr} dengan huruf mutu {$hurufMutuStr}"
            );
        }

        // BODY[60] => [21]: Penguji I, BODY[61] => [22]: Penguji II
        if (isset($nodes[21])) {
            $this->replaceLabelTabValueParagraph($dom, $xpath, $nodes[21], 'Penguji I ', ': ' . $penguji1);
        }
        if (isset($nodes[22])) {
            $this->replaceLabelTabValueParagraph($dom, $xpath, $nodes[22], 'Penguji II ', ': ' . $penguji2);
        }

        // BODY[64] => [25]: Tanggal lulus
        if (isset($nodes[25])) {
            $this->replaceParagraphText($dom, $xpath, $nodes[25], "Tanggal lulus : {$tanggalLulusText}");
        }

        // BODY[67] => [28]: Mengetahui \t OKU Timur, <tanggal>
        if (isset($nodes[28])) {
            $this->replaceTwoColumnTabParagraph($dom, $xpath, $nodes[28], 'Mengetahui', "OKU Timur, {$tanggalIndo}");
        }

        // BODY[68] => [29]: Kaprodi <Prodi> \t Ketua Tim Penguji
        if (isset($nodes[29])) {
            $this->replaceTwoColumnTabParagraph($dom, $xpath, $nodes[29], "Kaprodi {$prodi}", 'Ketua Tim Penguji');
        }

        // BODY[73] => [34]: Garis titik-titik TTD Kaprodi & Ketua Tim Penguji dibiarkan kosong untuk TTD basah.
        return $nodes;
    }

    private function sortPenilaian(Collection $penilaian): Collection
    {
        $order = [
            SemproPenilaian::PERAN_PENGUJI_1    => 1,
            SemproPenilaian::PERAN_PENGUJI_2    => 2,
            SemproPenilaian::PERAN_PEMBIMBING_1 => 3,
            SemproPenilaian::PERAN_PEMBIMBING_2 => 4,
        ];

        return $penilaian->sortBy(fn (SemproPenilaian $p) => $order[$p->peran_penilai] ?? 9)->values();
    }

    private function formatPeranPenilaiLabel(string $peran): string
    {
        return match ($peran) {
            SemproPenilaian::PERAN_PENGUJI_1    => 'Penguji 1',
            SemproPenilaian::PERAN_PENGUJI_2    => 'Penguji 2',
            SemproPenilaian::PERAN_PEMBIMBING_1 => 'Pembimbing 1',
            SemproPenilaian::PERAN_PEMBIMBING_2 => 'Pembimbing 2',
            default                             => ucfirst($peran),
        };
    }

    /**
     * @return array<int, \DOMElement>
     */
    private function getTableRows(\DOMXPath $xpath, \DOMElement $table): array
    {
        $rows = [];
        foreach ($xpath->query('./w:tr', $table) as $tr) {
            if ($tr instanceof \DOMElement) {
                $rows[] = $tr;
            }
        }

        return $rows;
    }

    /**
     * @param  array<int, \DOMElement>  $rows
     */
    private function setTableCellText(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        array $rows,
        int $rowIndex,
        int $colIndex,
        string $text,
        bool $center = false
    ): void {
        if (!isset($rows[$rowIndex])) {
            return;
        }

        $cells = [];
        foreach ($xpath->query('./w:tc', $rows[$rowIndex]) as $tc) {
            if ($tc instanceof \DOMElement) {
                $cells[] = $tc;
            }
        }
        if (!isset($cells[$colIndex])) {
            return;
        }

        $cell = $cells[$colIndex];
        $paragraphs = $xpath->query('./w:p', $cell);
        $firstP = $paragraphs->item(0);
        if (!$firstP instanceof \DOMElement) {
            $firstP = $dom->createElementNS(self::W_NS, 'w:p');
            $cell->appendChild($firstP);
        }

        for ($i = $paragraphs->length - 1; $i >= 1; $i--) {
            $extra = $paragraphs->item($i);
            if ($extra && $extra->parentNode) {
                $extra->parentNode->removeChild($extra);
            }
        }

        if ($center) {
            $pPr = $xpath->query('./w:pPr', $firstP)->item(0);
            if (!$pPr instanceof \DOMElement) {
                $pPr = $dom->createElementNS(self::W_NS, 'w:pPr');
                $firstP->insertBefore($pPr, $firstP->firstChild);
            }
            $jc = $xpath->query('./w:jc', $pPr)->item(0);
            if (!$jc instanceof \DOMElement) {
                $jc = $dom->createElementNS(self::W_NS, 'w:jc');
                $pPr->appendChild($jc);
            }
            $jc->setAttributeNS(self::W_NS, 'w:val', 'center');
        }

        $this->replaceParagraphText($dom, $xpath, $firstP, $text);
    }

    private function replaceParagraphText(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        \DOMElement $p,
        string $text
    ): void {
        $templateRPr = $this->extractFirstRunProperties($xpath, $p);
        $this->removeRunsFromParagraph($p);

        $run = $dom->createElementNS(self::W_NS, 'w:r');
        if ($templateRPr !== null) {
            $run->appendChild($templateRPr->cloneNode(true));
        }
        $t = $dom->createElementNS(self::W_NS, 'w:t');
        $t->setAttribute('xml:space', 'preserve');
        $t->appendChild($dom->createTextNode($text));
        $run->appendChild($t);
        $p->appendChild($run);
    }

    private function replaceParagraphMultilineText(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        \DOMElement $p,
        string $text
    ): void {
        $templateRPr = $this->extractFirstRunProperties($xpath, $p);
        $this->removeRunsFromParagraph($p);

        $lines = preg_split("/\r\n|\r|\n/", $text) ?: [''];
        $run = $dom->createElementNS(self::W_NS, 'w:r');
        if ($templateRPr !== null) {
            $run->appendChild($templateRPr->cloneNode(true));
        }

        foreach ($lines as $idx => $line) {
            if ($idx > 0) {
                $run->appendChild($dom->createElementNS(self::W_NS, 'w:br'));
            }
            $t = $dom->createElementNS(self::W_NS, 'w:t');
            $t->setAttribute('xml:space', 'preserve');
            $t->appendChild($dom->createTextNode($line));
            $run->appendChild($t);
        }

        $p->appendChild($run);
    }

    private function replaceParagraphTextWithBoldSuffix(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        \DOMElement $p,
        string $prefix,
        string $boldSuffix
    ): void {
        $baseRPr = $this->extractFirstRunProperties($xpath, $p);
        $this->removeRunsFromParagraph($p);

        $r1 = $dom->createElementNS(self::W_NS, 'w:r');
        if ($baseRPr !== null) {
            $r1->appendChild($baseRPr->cloneNode(true));
        }
        $t1 = $dom->createElementNS(self::W_NS, 'w:t');
        $t1->setAttribute('xml:space', 'preserve');
        $t1->appendChild($dom->createTextNode($prefix));
        $r1->appendChild($t1);
        $p->appendChild($r1);

        $r2 = $dom->createElementNS(self::W_NS, 'w:r');
        $rPr2 = $baseRPr ? $baseRPr->cloneNode(true) : $dom->createElementNS(self::W_NS, 'w:rPr');
        if ($rPr2 instanceof \DOMElement && $xpath->query('./w:b', $rPr2)->length === 0) {
            $rPr2->appendChild($dom->createElementNS(self::W_NS, 'w:b'));
        }
        $r2->appendChild($rPr2);
        $t2 = $dom->createElementNS(self::W_NS, 'w:t');
        $t2->setAttribute('xml:space', 'preserve');
        $t2->appendChild($dom->createTextNode($boldSuffix));
        $r2->appendChild($t2);
        $p->appendChild($r2);
    }

    private function replaceLabelTabValueParagraph(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        \DOMElement $p,
        string $label,
        string $value
    ): void {
        $baseRPr = $this->extractFirstRunProperties($xpath, $p);
        $this->removeRunsFromParagraph($p);

        $r1 = $dom->createElementNS(self::W_NS, 'w:r');
        if ($baseRPr !== null) {
            $r1->appendChild($baseRPr->cloneNode(true));
        }
        $t1 = $dom->createElementNS(self::W_NS, 'w:t');
        $t1->setAttribute('xml:space', 'preserve');
        $t1->appendChild($dom->createTextNode($label));
        $r1->appendChild($t1);
        $p->appendChild($r1);

        $r2 = $dom->createElementNS(self::W_NS, 'w:r');
        if ($baseRPr !== null) {
            $r2->appendChild($baseRPr->cloneNode(true));
        }
        $r2->appendChild($dom->createElementNS(self::W_NS, 'w:tab'));
        $t2 = $dom->createElementNS(self::W_NS, 'w:t');
        $t2->setAttribute('xml:space', 'preserve');
        $t2->appendChild($dom->createTextNode($value));
        $r2->appendChild($t2);
        $p->appendChild($r2);
    }

    private function replaceTwoColumnTabParagraph(
        \DOMDocument $dom,
        \DOMXPath $xpath,
        \DOMElement $p,
        string $leftText,
        string $rightText
    ): void {
        $this->replaceLabelTabValueParagraph($dom, $xpath, $p, $leftText, $rightText);
    }

    private function extractFirstRunProperties(\DOMXPath $xpath, \DOMElement $p): ?\DOMElement
    {
        $rPr = $xpath->query('./w:r[1]/w:rPr', $p)->item(0);
        if ($rPr instanceof \DOMElement) {
            $cloned = $rPr->cloneNode(true);
            return $cloned instanceof \DOMElement ? $cloned : null;
        }
        $pRPr = $xpath->query('./w:pPr/w:rPr', $p)->item(0);
        if ($pRPr instanceof \DOMElement) {
            $cloned = $pRPr->cloneNode(true);
            return $cloned instanceof \DOMElement ? $cloned : null;
        }

        return null;
    }

    private function removeRunsFromParagraph(\DOMElement $p): void
    {
        $toRemove = [];
        foreach ($p->childNodes as $child) {
            if ($child instanceof \DOMElement && $child->localName !== 'pPr') {
                $toRemove[] = $child;
            }
        }
        foreach ($toRemove as $el) {
            $p->removeChild($el);
        }
    }

    private function containsPageBreak(\DOMXPath $xpath, \DOMElement $el): bool
    {
        return $xpath->query('.//w:br[@w:type="page"]', $el)->length > 0;
    }

    private function fmtNum(?float $value): string
    {
        if ($value === null) {
            return '';
        }

        return number_format($value, 2, ',', '.');
    }

    private function formatHariTanggalIndonesia(mixed $date): string
    {
        if (empty($date)) {
            return '-';
        }
        $c = Carbon::parse($date)->locale('id');

        return $c->translatedFormat('l, d F Y');
    }

    private function formatTanggalBulanTahun(mixed $date): string
    {
        if (empty($date)) {
            return '-';
        }

        return Carbon::parse($date)->locale('id')->translatedFormat('d F Y');
    }

    private function tahunTerbilang(int $tahun): string
    {
        if ($tahun >= 2000 && $tahun < 2100) {
            $sisa = $tahun - 2000;
            $suffix = $sisa > 0 ? ' ' . $this->angkaTerbilang($sisa) : '';

            return 'Dua Ribu' . $suffix;
        }

        return (string) $tahun;
    }

    private function angkaTerbilang(int $n): string
    {
        $satuan = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan', 'Sepuluh', 'Sebelas'];
        if ($n < 12) {
            return $satuan[$n];
        }
        if ($n < 20) {
            return $satuan[$n - 10] . ' Belas';
        }
        if ($n < 100) {
            $puluh = intdiv($n, 10);
            $sisa = $n % 10;

            return $satuan[$puluh] . ' Puluh' . ($sisa > 0 ? ' ' . $satuan[$sisa] : '');
        }

        return (string) $n;
    }
}
