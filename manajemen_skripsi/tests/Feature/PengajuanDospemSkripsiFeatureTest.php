<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\BchatProvisioningOutbox;
use App\Models\BchatRoom;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Sempro;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class PengajuanDospemSkripsiFeatureTest extends TestCase
{
    use DatabaseTransactions;

    private User $adminUser;
    private User $mhsUser;
    private Mahasiswa $mhs;
    private Skripsi $skripsi;
    private User $dosen1User;
    private Dosen $dosen1;
    private User $dosen2User;
    private Dosen $dosen2;
    private User $dosen3User;
    private Dosen $dosen3;

    protected function setUp(): void
    {
        parent::setUp();

        $this->assertSame(
            'manajemen_skripsi_test',
            DB::connection()->getDatabaseName(),
            'Pengujian Pengajuan Dospem Skripsi hanya boleh berjalan pada manajemen_skripsi_test.'
        );

        Storage::fake('local');

        $suffix = Str::lower(Str::random(6));
        $pw = Hash::make('password123');

        $this->adminUser = User::create([
            'name'              => "Admin DospemSkripsi {$suffix}",
            'email'             => "adm_dsk_{$suffix}@test.unuha.ac.id",
            'password'          => $pw,
            'role'              => 'admin',
            'nomor_induk'       => 'ADMSK-' . strtoupper($suffix),
            'email_verified_at' => now(),
        ]);

        $this->dosen1User = $this->createDosenUser($suffix, '1', $pw);
        $this->dosen1 = Dosen::create([
            'user_id'    => $this->dosen1User->id,
            'NIDN'       => $this->dosen1User->nomor_induk,
            'nama_dosen' => "Dosen Satu {$suffix}",
        ]);

        $this->dosen2User = $this->createDosenUser($suffix, '2', $pw);
        $this->dosen2 = Dosen::create([
            'user_id'    => $this->dosen2User->id,
            'NIDN'       => $this->dosen2User->nomor_induk,
            'nama_dosen' => "Dosen Dua {$suffix}",
        ]);

        $this->dosen3User = $this->createDosenUser($suffix, '3', $pw);
        $this->dosen3 = Dosen::create([
            'user_id'    => $this->dosen3User->id,
            'NIDN'       => $this->dosen3User->nomor_induk,
            'nama_dosen' => "Dosen Tiga {$suffix}",
        ]);

        $this->mhsUser = User::create([
            'name'              => "Mahasiswa Skripsi {$suffix}",
            'email'             => "mhs_dsk_{$suffix}@test.unuha.ac.id",
            'password'          => $pw,
            'role'              => 'mahasiswa',
            'nomor_induk'       => '77' . substr(preg_replace('/\D/', '', md5($suffix)) . '00000000', 0, 8),
            'email_verified_at' => now(),
        ]);
        $this->mhs = Mahasiswa::create([
            'user_id'        => $this->mhsUser->id,
            'NIM'            => $this->mhsUser->nomor_induk,
            'nama_mahasiswa' => $this->mhsUser->name,
            'prodi'          => 'Informatika',
            'fakultas'       => 'Fakultas Sains dan Teknologi',
        ]);
        $this->skripsi = Skripsi::create([
            'id_mahasiswa' => $this->mhs->id_mahasiswa,
            'judul'        => "Rancang Bangun Sistem Informasi {$suffix}",
            'status_judul' => 'disetujui',
        ]);
    }

    private function createDosenUser(string $suffix, string $idx, string $pw): User
    {
        return User::create([
            'name'              => "Dosen {$idx} {$suffix}",
            'email'             => "dos{$idx}_dsk_{$suffix}@test.unuha.ac.id",
            'password'          => $pw,
            'role'              => 'dosen',
            'nomor_induk'       => '55' . $idx . substr(preg_replace('/\D/', '', md5($suffix . $idx)) . '0000000', 0, 7),
            'email_verified_at' => now(),
        ]);
    }

    private function fakePdf(string $name = 'sk.pdf', int $bytesSize = 2048): UploadedFile
    {
        $header = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
        $content = $bytesSize > strlen($header)
            ? $header . str_repeat('0', $bytesSize - strlen($header))
            : $header;

        return UploadedFile::fake()->createWithContent($name, $content);
    }

    private function markSemproLulus(): Sempro
    {
        return Sempro::create([
            'id_skripsi'         => $this->skripsi->id_skripsi,
            'status_pendaftaran' => Sempro::STATUS_SELESAI,
            'status_sempro'      => 'lulus',
            'tanggal_sempro'     => '2026-12-10',
            'waktu_sempro'       => '09:00',
            'ruangan'            => 'Ruang Sidang 1',
            'selesai_at'         => now(),
            'active_lock_key'    => Sempro::activeLockKeyForSkripsi((int) $this->skripsi->id_skripsi),
        ]);
    }

    public function test_mahasiswa_blocked_before_passing_sempro_for_upload_and_template_download(): void
    {
        // Sempro belum lulus / masih terjadwal
        Sempro::create([
            'id_skripsi'         => $this->skripsi->id_skripsi,
            'status_pendaftaran' => Sempro::STATUS_TERJADWAL,
            'status_sempro'      => 'tidak lulus',
            'active_lock_key'    => Sempro::activeLockKeyForSkripsi((int) $this->skripsi->id_skripsi),
        ]);

        Sanctum::actingAs($this->mhsUser);

        $this->getJson('/api/mahasiswa/sk-dokumen/status-kelayakan')
            ->assertOk()
            ->assertJsonPath('data.layak_mengajukan', false)
            ->assertJsonPath('data.dapat_unduh_template', false)
            ->assertJsonPath('data.checklist.judul_disetujui', true)
            ->assertJsonPath('data.checklist.sempro_lulus', false);

        $this->get('/api/mahasiswa/sk-dokumen/template/permohonan')
            ->assertStatus(422);

        $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-PRE-SEMPRO-001',
            'tanggal_sk'        => '2026-12-20',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ])->assertStatus(422);
    }

    public function test_template_download_returns_clean_docx_and_rejects_invalid_or_unauthorized(): void
    {
        $this->markSemproLulus();

        Sanctum::actingAs($this->adminUser);
        $this->get('/api/mahasiswa/sk-dokumen/template/permohonan')->assertForbidden();

        Sanctum::actingAs($this->mhsUser);
        $this->get('/api/mahasiswa/sk-dokumen/template/unknown')->assertNotFound();

        $resPermohonan = $this->get('/api/mahasiswa/sk-dokumen/template/permohonan');
        $resPermohonan->assertOk();
        $this->assertStringContainsString(
            'wordprocessingml.document',
            (string) $resPermohonan->headers->get('Content-Type')
        );

        $resSk = $this->get('/api/mahasiswa/sk-dokumen/template/sk');
        $resSk->assertOk();
        $this->assertStringContainsString(
            'wordprocessingml.document',
            (string) $resSk->headers->get('Content-Type')
        );
    }

    public function test_upload_validation_enforces_pdf_max_1mb_and_two_distinct_advisors(): void
    {
        $this->markSemproLulus();
        Sanctum::actingAs($this->mhsUser);

        // 1. Dospem 2 kosong ditolak
        $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-NO-D2',
            'tanggal_sk'        => '2026-12-20',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
        ])->assertStatus(422)
            ->assertJsonValidationErrors(['dosen_2_usulan_id']);

        // 2. Dospem 1 === Dospem 2 ditolak
        $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-SAME-DOSEN',
            'tanggal_sk'        => '2026-12-20',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen1->id_dosen,
        ])->assertStatus(422)
            ->assertJsonValidationErrors(['dosen_2_usulan_id']);

        // 3. Ukuran file > 1 MB (1.000.001 byte) ditolak
        $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf('sk_besar.pdf', 1_000_001),
            'nomor_sk'          => 'SK-OVERSIZE',
            'tanggal_sk'        => '2026-12-20',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ])->assertStatus(422)
            ->assertJsonValidationErrors(['file_sk']);

        // 4. File non-PDF ditolak
        $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => UploadedFile::fake()->create('sk.docx', 50, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
            'nomor_sk'          => 'SK-DOCX',
            'tanggal_sk'        => '2026-12-20',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ])->assertStatus(422)
            ->assertJsonValidationErrors(['file_sk']);
    }

    public function test_full_end_to_end_sk_upload_revision_strict_verify_and_auto_bchat_skripsi(): void
    {
        $this->markSemproLulus();

        // Pembimbing Proposal sebelumnya adalah dosen1, sedangkan SK Skripsi menunjuk dosen2 & dosen3 (boleh berbeda)
        PenugasanPembimbing::create([
            'skripsi_id'       => $this->skripsi->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $this->dosen1->id_dosen,
            'status_penugasan' => 'DIGANTI',
            'tanggal_mulai'    => '2026-10-01',
        ]);

        Sanctum::actingAs($this->mhsUser);

        $this->getJson('/api/mahasiswa/sk-dokumen/status-kelayakan')
            ->assertOk()
            ->assertJsonPath('data.layak_mengajukan', true)
            ->assertJsonPath('data.dapat_unduh_template', true);

        $this->getJson('/api/mahasiswa/sk-dokumen/dosen-options')
            ->assertOk();

        // 1. Mahasiswa unggah SK v1
        $resUpload = $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf('sk_v1.pdf', 5000),
            'nomor_sk'          => '001/UNUHA.2/TU.00.00/XII/2026',
            'tanggal_sk'        => '2026-12-20',
            'dosen_1_usulan_id' => $this->dosen2->id_dosen,
            'dosen_2_usulan_id' => $this->dosen3->id_dosen,
        ]);
        $resUpload->assertCreated()
            ->assertJsonPath('data.versi_ke', 1)
            ->assertJsonPath('data.status_dokumen', 'MENUNGGU_PEMERIKSAAN')
            ->assertJsonMissingPath('data.file_path');
        $this->assertStringNotContainsString('file_path', $resUpload->getContent() ?: '');
        $skV1Id = (int) $resUpload->json('data.id');

        $this->get("/api/mahasiswa/sk-dokumen/{$skV1Id}/preview")->assertOk();

        // 2. Admin menolak PERLU_PERBAIKAN tanpa catatan wajib -> ditolak 422
        Sanctum::actingAs($this->adminUser);
        $this->get("/api/admin/sk-dokumen/{$skV1Id}/preview")->assertOk();

        $this->patchJson("/api/admin/sk-dokumen/{$skV1Id}/verifikasi", [
            'status_dokumen' => 'PERLU_PERBAIKAN',
            'catatan_admin'  => '',
        ])->assertStatus(422)
            ->assertJsonValidationErrors(['catatan_admin']);

        // 3. Admin mengembalikan SK untuk revisi karena nomor SK tidak cocok
        $this->patchJson("/api/admin/sk-dokumen/{$skV1Id}/verifikasi", [
            'status_dokumen' => 'PERLU_PERBAIKAN',
            'catatan_admin'  => 'Nomor SK di form berbeda dengan scan PDF.',
        ])->assertOk()
            ->assertJsonPath('data.status_dokumen', 'PERLU_PERBAIKAN');

        // 4. Mahasiswa kirim revisi v2
        Sanctum::actingAs($this->mhsUser);
        $resRev = $this->postJson("/api/mahasiswa/sk-dokumen/{$skV1Id}/revisi", [
            'file_sk'           => $this->fakePdf('sk_v2.pdf', 5000),
            'nomor_sk'          => '002/UNUHA.2/TU.00.00/XII/2026',
            'tanggal_sk'        => '2026-12-21',
            'dosen_1_usulan_id' => $this->dosen2->id_dosen,
            'dosen_2_usulan_id' => $this->dosen3->id_dosen,
        ]);
        $resRev->assertOk()
            ->assertJsonPath('data.versi_ke', 2)
            ->assertJsonPath('data.status_dokumen', 'MENUNGGU_PEMERIKSAAN');
        $skV2Id = (int) $resRev->json('data.id');

        $this->assertFalse((bool) SkSkripsiDokumen::findOrFail($skV1Id)->is_terkini);

        // 5. Admin mengesahkan SK v2 -> atomik membuat 2 PenugasanPembimbing + 2 Outbox + 2 BchatRoom Skripsi
        Sanctum::actingAs($this->adminUser);
        $resVerify = $this->patchJson("/api/admin/sk-dokumen/{$skV2Id}/verifikasi", [
            'status_dokumen' => 'TERVERIFIKASI',
            'catatan_admin'  => 'SK lengkap dan sesuai fisik.',
        ]);
        $resVerify->assertOk()
            ->assertJsonPath('data.status_dokumen', 'TERVERIFIKASI');

        $assignments = PenugasanPembimbing::where('skripsi_id', $this->skripsi->id_skripsi)
            ->where('tahap', 'skripsi')
            ->where('status_penugasan', 'AKTIF')
            ->orderBy('pembimbing_ke')
            ->get();

        $this->assertCount(2, $assignments);
        $this->assertSame((int) $this->dosen2->id_dosen, (int) $assignments[0]->dosen_id);
        $this->assertSame(1, (int) $assignments[0]->pembimbing_ke);
        $this->assertSame((int) $this->dosen3->id_dosen, (int) $assignments[1]->dosen_id);
        $this->assertSame(2, (int) $assignments[1]->pembimbing_ke);

        // Outbox & Room B-CHAT Skripsi langsung berstatus COMPLETED dan siap pakai tanpa CLI manual
        foreach ($assignments as $assignment) {
            $outbox = BchatProvisioningOutbox::where('penugasan_pembimbing_id', $assignment->id)
                ->where('event_type', 'SKRIPSI_ROOM_PROVISION')
                ->first();
            $this->assertNotNull($outbox);
            $this->assertSame('COMPLETED', $outbox->status);

            $room = BchatRoom::where('penugasan_pembimbing_id', $assignment->id)->first();
            $this->assertNotNull($room);
            $this->assertSame('skripsi', $room->tahap);
            $this->assertSame((int) $assignment->pembimbing_ke, (int) $room->pembimbing_ke);
        }

        // Cek status-kelayakan mahasiswa kini menampilkan Dospem 1 & 2 lengkap dengan bchat_room_uuid
        Sanctum::actingAs($this->mhsUser);
        $kelayakanFinal = $this->getJson('/api/mahasiswa/sk-dokumen/status-kelayakan')->assertOk();
        $this->assertFalse((bool) $kelayakanFinal->json('data.layak_mengajukan'));
        $this->assertCount(2, $kelayakanFinal->json('data.pembimbing_skripsi'));
        $this->assertNotEmpty($kelayakanFinal->json('data.pembimbing_skripsi.0.bchat_room_uuid'));
        $this->assertNotEmpty($kelayakanFinal->json('data.pembimbing_skripsi.1.bchat_room_uuid'));
    }
}
