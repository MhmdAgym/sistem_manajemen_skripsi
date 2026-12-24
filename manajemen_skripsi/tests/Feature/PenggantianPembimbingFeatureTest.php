<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\PenugasanPembimbingLog;
use App\Models\PermohonanPenggantianPembimbing;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Models\User;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use RuntimeException;
use Tests\TestCase;

/**
 * Pengujian fitur end-to-end OPEN-17 Penggantian Pembimbing Skripsi.
 * Berjalan terisolasi pada SQLite :memory: + Storage::fake('local') tanpa menyentuh
 * database operasional (:3306) maupun UAT (:3307).
 */
class PenggantianPembimbingFeatureTest extends TestCase
{
    private User $adminUser;
    private User $mhsUser;
    private Mahasiswa $mhs;
    private User $otherMhsUser;
    private Mahasiswa $otherMhs;
    private User $dosen1User;
    private Dosen $dosen1;
    private Dosen $dosen2;
    private Dosen $dosen3;
    private Dosen $dosen4;
    private Skripsi $skripsi;
    private SkSkripsiDokumen $oldSk;
    private PenugasanPembimbing $oldPenugasan1;
    private PenugasanPembimbing $oldPenugasan2;

    protected function setUp(): void
    {
        parent::setUp();

        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        Config::set('database.connections.sqlite.foreign_key_constraints', true);
        DB::purge('sqlite');
        DB::setDefaultConnection('sqlite');

        $connection = DB::connection();
        $this->assertSame('sqlite', $connection->getDriverName());
        $this->assertSame(':memory:', $connection->getConfig('database'));

        Storage::fake('local');
        $this->createMinimalSchema();
        $this->seedBaselineFixtures();
    }

    private function createMinimalSchema(): void
    {
        foreach ([
            'permohonan_penggantian_pembimbing',
            'bchat_rooms',
            'penugasan_pembimbing_logs',
            'penugasan_pembimbing',
            'sk_skripsi_dokumen',
            'skripsi',
            'dosen',
            'mahasiswa',
            'users',
        ] as $table) {
            Schema::dropIfExists($table);
        }

        Schema::create('users', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('email')->unique();
            $table->timestamp('email_verified_at')->nullable();
            $table->string('password');
            $table->string('role')->default('mahasiswa');
            $table->string('nomor_induk')->nullable();
            $table->rememberToken();
            $table->timestamps();
        });

        Schema::create('mahasiswa', function (Blueprint $table) {
            $table->id('id_mahasiswa');
            $table->unsignedBigInteger('user_id');
            $table->string('NIM');
            $table->string('nama_mahasiswa');
            $table->string('prodi')->default('Informatika');
            $table->string('fakultas')->default('Fakultas Sains dan Teknologi');
            $table->timestamps();
        });

        Schema::create('dosen', function (Blueprint $table) {
            $table->id('id_dosen');
            $table->unsignedBigInteger('user_id');
            $table->string('NIDN');
            $table->string('nama_dosen');
            $table->string('prodi')->default('Informatika');
            $table->timestamps();
        });

        Schema::create('skripsi', function (Blueprint $table) {
            $table->id('id_skripsi');
            $table->unsignedBigInteger('id_mahasiswa');
            $table->string('judul');
            $table->string('status_judul')->default('disetujui');
        });

        Schema::create('sk_skripsi_dokumen', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('skripsi_id');
            $table->unsignedBigInteger('mahasiswa_id');
            $table->unsignedInteger('versi_ke')->default(1);
            $table->boolean('is_terkini')->default(true);
            $table->unsignedBigInteger('induk_dokumen_id')->nullable();
            $table->string('nomor_sk', 100);
            $table->date('tanggal_sk');
            $table->string('file_path', 255);
            $table->char('file_hash_sha256', 64);
            $table->unsignedBigInteger('file_size_bytes');
            $table->string('status_dokumen')->default('MENUNGGU_PEMERIKSAAN');
            $table->unsignedBigInteger('admin_id')->nullable();
            $table->timestamp('diperiksa_at')->nullable();
            $table->text('catatan_admin')->nullable();
            $table->unsignedBigInteger('dosen_1_usulan_id')->nullable();
            $table->unsignedBigInteger('dosen_2_usulan_id')->nullable();
            $table->timestamps();
            $table->unique(['skripsi_id', 'versi_ke']);
        });

        Schema::create('penugasan_pembimbing', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('skripsi_id');
            $table->string('tahap');
            $table->unsignedTinyInteger('pembimbing_ke');
            $table->unsignedBigInteger('dosen_id');
            $table->unsignedBigInteger('sk_dokumen_id')->nullable();
            $table->unsignedBigInteger('pengajuan_dospem_id')->nullable();
            $table->string('status_penugasan')->default('AKTIF');
            $table->date('tanggal_mulai');
            $table->date('tanggal_selesai')->nullable();
            $table->unsignedBigInteger('digantikan_oleh_id')->nullable();
            $table->timestamps();
        });

        Schema::create('penugasan_pembimbing_logs', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('penugasan_pembimbing_id');
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('aktor_nama', 150);
            $table->string('aktor_role', 50);
            $table->string('tindakan', 50);
            $table->string('status_sebelum', 50)->nullable();
            $table->string('status_sesudah', 50);
            $table->unsignedBigInteger('snapshot_dosen_lama_id')->nullable();
            $table->unsignedBigInteger('snapshot_dosen_baru_id')->nullable();
            $table->text('catatan')->nullable();
            $table->timestamp('created_at')->useCurrent();
        });

        Schema::create('bchat_rooms', function (Blueprint $table) {
            $table->id();
            $table->string('room_uuid', 36)->unique();
            $table->unsignedBigInteger('penugasan_pembimbing_id')->unique();
            $table->string('tahap');
            $table->unsignedTinyInteger('pembimbing_ke');
            $table->string('status')->default('ACTIVE');
            $table->timestamps();
        });

        Schema::create('permohonan_penggantian_pembimbing', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('skripsi_id');
            $table->unsignedBigInteger('mahasiswa_id');
            $table->string('status')->default('MENUNGGU_PERSETUJUAN');
            $table->text('alasan_mahasiswa');
            $table->text('catatan_admin')->nullable();
            $table->unsignedBigInteger('admin_peninjau_id')->nullable();
            $table->timestamp('ditinjau_at')->nullable();
            $table->timestamp('disetujui_unggah_at')->nullable();
            $table->unsignedBigInteger('sk_dokumen_lama_id')->nullable();
            $table->unsignedBigInteger('sk_dokumen_pengganti_id')->nullable();
            $table->timestamp('sk_diunggah_at')->nullable();
            $table->unsignedBigInteger('diproses_by_admin_id')->nullable();
            $table->timestamp('diproses_at')->nullable();
            $table->unsignedBigInteger('penugasan_lama_1_id')->nullable();
            $table->unsignedBigInteger('penugasan_lama_2_id')->nullable();
            $table->unsignedBigInteger('penugasan_baru_1_id')->nullable();
            $table->unsignedBigInteger('penugasan_baru_2_id')->nullable();
            $table->timestamps();
        });
    }

    private function seedBaselineFixtures(): void
    {
        $pw = Hash::make('password123');

        $this->adminUser = User::create([
            'name'              => 'Admin Penggantian',
            'email'             => 'admin_ganti@test.unuha.ac.id',
            'password'          => $pw,
            'role'              => 'admin',
            'nomor_induk'       => 'ADM-001',
            'email_verified_at' => now(),
        ]);

        $this->mhsUser = User::create([
            'name'              => 'Mahasiswa Pemohon',
            'email'             => 'mhs_pemohon@test.unuha.ac.id',
            'password'          => $pw,
            'role'              => 'mahasiswa',
            'nomor_induk'       => '220001',
            'email_verified_at' => now(),
        ]);
        $this->mhs = Mahasiswa::create([
            'user_id'        => $this->mhsUser->id,
            'NIM'            => '220001',
            'nama_mahasiswa' => 'Mahasiswa Pemohon',
        ]);

        $this->otherMhsUser = User::create([
            'name'              => 'Mahasiswa Lain',
            'email'             => 'mhs_lain@test.unuha.ac.id',
            'password'          => $pw,
            'role'              => 'mahasiswa',
            'nomor_induk'       => '220002',
            'email_verified_at' => now(),
        ]);
        $this->otherMhs = Mahasiswa::create([
            'user_id'        => $this->otherMhsUser->id,
            'NIM'            => '220002',
            'nama_mahasiswa' => 'Mahasiswa Lain',
        ]);

        $dosens = [];
        foreach ([1, 2, 3, 4] as $idx) {
            $u = User::create([
                'name'              => "Dosen Pembimbing {$idx}",
                'email'             => "dosen{$idx}@test.unuha.ac.id",
                'password'          => $pw,
                'role'              => 'dosen',
                'nomor_induk'       => "11000{$idx}",
                'email_verified_at' => now(),
            ]);
            if ($idx === 1) {
                $this->dosen1User = $u;
            }
            $dosens[$idx] = Dosen::create([
                'user_id'    => $u->id,
                'NIDN'       => "11000{$idx}",
                'nama_dosen' => "Dosen Pembimbing {$idx}",
            ]);
        }
        $this->dosen1 = $dosens[1];
        $this->dosen2 = $dosens[2];
        $this->dosen3 = $dosens[3];
        $this->dosen4 = $dosens[4];

        $this->skripsi = Skripsi::create([
            'id_mahasiswa' => $this->mhs->id_mahasiswa,
            'judul'        => 'Implementasi Penggantian Pembimbing Skripsi',
            'status_judul' => 'disetujui',
        ]);

        $oldPath = 'sk_skripsi/sk_lama_001.pdf';
        $oldContent = "%PDF-1.4\n% old SK\n%%EOF\n";
        Storage::disk('local')->put($oldPath, $oldContent);

        $this->oldSk = SkSkripsiDokumen::create([
            'skripsi_id'        => $this->skripsi->id_skripsi,
            'mahasiswa_id'      => $this->mhs->id_mahasiswa,
            'versi_ke'          => 1,
            'is_terkini'        => true,
            'induk_dokumen_id'  => null,
            'nomor_sk'          => 'SK-LAMA-001',
            'tanggal_sk'        => '2026-10-01',
            'file_path'         => $oldPath,
            'file_hash_sha256'  => hash('sha256', $oldContent),
            'file_size_bytes'   => strlen($oldContent),
            'status_dokumen'    => 'TERVERIFIKASI',
            'admin_id'          => $this->adminUser->id,
            'diperiksa_at'      => now()->subDays(10),
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ]);

        $this->oldPenugasan1 = PenugasanPembimbing::create([
            'skripsi_id'       => $this->skripsi->id_skripsi,
            'tahap'            => 'skripsi',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $this->dosen1->id_dosen,
            'sk_dokumen_id'    => $this->oldSk->id,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => '2026-10-02',
        ]);

        $this->oldPenugasan2 = PenugasanPembimbing::create([
            'skripsi_id'       => $this->skripsi->id_skripsi,
            'tahap'            => 'skripsi',
            'pembimbing_ke'    => 2,
            'dosen_id'         => $this->dosen2->id_dosen,
            'sk_dokumen_id'    => $this->oldSk->id,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => '2026-10-02',
        ]);

        PenugasanPembimbingLog::create([
            'penugasan_pembimbing_id' => $this->oldPenugasan1->id,
            'user_id'                 => $this->adminUser->id,
            'aktor_nama'              => $this->adminUser->name,
            'aktor_role'              => 'admin',
            'tindakan'                => 'PENETAPAN_AWAL',
            'status_sebelum'          => null,
            'status_sesudah'          => 'AKTIF',
            'snapshot_dosen_lama_id'  => null,
            'snapshot_dosen_baru_id'  => $this->dosen1->id_dosen,
            'catatan'                 => 'Penetapan awal Pembimbing 1 berdasarkan SK-LAMA-001.',
            'created_at'              => now()->subDays(10),
        ]);

        // Pastikan keberadaan room B-CHAT lama tidak otomatis dimutasi oleh OPEN-17
        DB::table('bchat_rooms')->insert([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $this->oldPenugasan1->id,
            'tahap'                   => 'skripsi',
            'pembimbing_ke'           => 1,
            'status'                  => 'ACTIVE',
            'created_at'              => now()->subDays(10),
            'updated_at'              => now()->subDays(10),
        ]);
    }

    private function fakePdf(string $name = 'sk_pengganti.pdf'): UploadedFile
    {
        return UploadedFile::fake()->createWithContent(
            $name,
            "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
        );
    }

    public function test_01_to_03_and_07_to_09_full_end_to_end_replacement_lifecycle(): void
    {
        // 1. Mahasiswa mengajukan permohonan penggantian pembimbing
        Sanctum::actingAs($this->mhsUser);
        $resAjukan = $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Dosen pembimbing sedang tugas belajar di luar kota.',
        ]);
        $resAjukan->assertCreated()
            ->assertJsonPath('data.status', 'MENUNGGU_PERSETUJUAN');
        $permohonanId = (int) $resAjukan->json('data.id');

        // 2. Mahasiswa tidak dapat mengunggah SK pengganti sebelum Admin memberi izin
        $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$permohonanId}/unggah-sk", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-PREMATUR-001',
            'tanggal_sk'        => '2026-12-20',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen4->id_dosen,
        ])->assertForbidden();

        // Guard unggah SK reguler tetap utuh menolak (409 karena sudah ada SK TERVERIFIKASI)
        $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-REGULER-BLOCKED',
            'tanggal_sk'        => '2026-12-20',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen4->id_dosen,
        ])->assertStatus(409);

        // 3a. Admin meninjau dan membuka akses unggah SK pengganti
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/penggantian-pembimbing/{$permohonanId}/tinjau", [
            'keputusan'     => 'SETUJUI',
            'catatan_admin' => 'Silakan unggah SK pengganti resmi dari TU.',
        ])->assertOk()
            ->assertJsonPath('data.status', 'DISETUJUI_UNGGAH_SK');

        // 3b. Mahasiswa mengunggah SK pengganti setelah izin diberikan
        Sanctum::actingAs($this->mhsUser);
        $resUpload = $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$permohonanId}/unggah-sk", [
            'file_sk'           => $this->fakePdf('sk_pengganti_v2.pdf'),
            'nomor_sk'          => 'SK-BARU-002',
            'tanggal_sk'        => '2026-12-22',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen4->id_dosen,
        ]);
        $resUpload->assertOk()
            ->assertJsonPath('data.status', 'MENUNGGU_VALIDASI_SK')
            ->assertJsonPath('data.sk_dokumen_pengganti.nomor_sk', 'SK-BARU-002')
            ->assertJsonPath('data.sk_dokumen_pengganti.versi_ke', 2);

        $newSkId = (int) $resUpload->json('data.sk_dokumen_pengganti.id');

        // Sebelum diproses Admin, SK lama tetap terikat pada penugasan aktif & metadata SK lama tidak berubah
        $this->oldSk->refresh();
        $this->assertSame('SK-LAMA-001', $this->oldSk->nomor_sk);
        $this->assertSame(1, $this->oldSk->versi_ke);
        $this->assertSame('TERVERIFIKASI', $this->oldSk->status_dokumen);
        $this->assertSame($this->oldSk->id, $this->oldPenugasan1->fresh()->sk_dokumen_id);
        $this->assertSame($this->oldSk->id, $this->oldPenugasan2->fresh()->sk_dokumen_id);

        // Mahasiswa tidak dapat mengunduh melalui admin atau memproses sendiri
        $this->postJson("/api/admin/penggantian-pembimbing/{$permohonanId}/proses", [
            'dosen_1_id' => $this->dosen3->id_dosen,
            'dosen_2_id' => $this->dosen4->id_dosen,
        ])->assertForbidden();

        // 7 & 8 & 9. Admin memvalidasi kedua pembimbing dan memproses penggantian secara atomik
        Sanctum::actingAs($this->adminUser);
        $this->get("/api/admin/penggantian-pembimbing/{$permohonanId}/download-sk")->assertOk();

        $resProses = $this->postJson("/api/admin/penggantian-pembimbing/{$permohonanId}/proses", [
            'aksi'          => 'PROSES',
            'dosen_1_id'    => $this->dosen3->id_dosen,
            'dosen_2_id'    => $this->dosen4->id_dosen,
            'catatan_admin' => 'SK pengganti tervalidasi lengkap.',
        ]);
        $resProses->assertOk()
            ->assertJsonPath('data.status', 'SELESAI');

        // Kedua penugasan lama berubah DIGANTI dan memiliki silsilah digantikan_oleh_id
        $old1Fresh = $this->oldPenugasan1->fresh();
        $old2Fresh = $this->oldPenugasan2->fresh();
        $this->assertSame('DIGANTI', $old1Fresh->status_penugasan);
        $this->assertSame('DIGANTI', $old2Fresh->status_penugasan);
        $this->assertNotNull($old1Fresh->digantikan_oleh_id);
        $this->assertNotNull($old2Fresh->digantikan_oleh_id);

        // Dua penugasan baru berstatus AKTIF dan keduanya merujuk pada SK pengganti yang sama
        $new1 = PenugasanPembimbing::findOrFail($old1Fresh->digantikan_oleh_id);
        $new2 = PenugasanPembimbing::findOrFail($old2Fresh->digantikan_oleh_id);
        $this->assertSame('AKTIF', $new1->status_penugasan);
        $this->assertSame('AKTIF', $new2->status_penugasan);
        $this->assertSame(1, $new1->pembimbing_ke);
        $this->assertSame(2, $new2->pembimbing_ke);
        $this->assertSame($this->dosen3->id_dosen, $new1->dosen_id);
        $this->assertSame($this->dosen4->id_dosen, $new2->dosen_id);
        $this->assertSame($newSkId, $new1->sk_dokumen_id);
        $this->assertSame($newSkId, $new2->sk_dokumen_id);

        // SK lama & riwayat penugasan lama serta log tidak terhapus
        $this->assertDatabaseHas('sk_skripsi_dokumen', ['id' => $this->oldSk->id, 'nomor_sk' => 'SK-LAMA-001']);
        $this->assertSame(2, PenugasanPembimbingLog::where('penugasan_pembimbing_id', $old1Fresh->id)->count());
        $this->assertDatabaseHas('penugasan_pembimbing_logs', [
            'penugasan_pembimbing_id' => $old1Fresh->id,
            'tindakan'                => 'PERGANTIAN_PEMBIMBING',
            'status_sesudah'          => 'DIGANTI',
            'snapshot_dosen_lama_id'  => $this->dosen1->id_dosen,
            'snapshot_dosen_baru_id'  => $this->dosen3->id_dosen,
        ]);
        $this->assertDatabaseHas('penugasan_pembimbing_logs', [
            'penugasan_pembimbing_id' => $new2->id,
            'tindakan'                => 'PENETAPAN_AWAL',
            'status_sesudah'          => 'AKTIF',
            'snapshot_dosen_lama_id'  => $this->dosen2->id_dosen,
            'snapshot_dosen_baru_id'  => $this->dosen4->id_dosen,
        ]);

        // Kebijakan ARCHIVED/FROZEN B-CHAT tidak ditetapkan oleh OPEN-17
        $this->assertSame(
            'ACTIVE',
            DB::table('bchat_rooms')->where('penugasan_pembimbing_id', $old1Fresh->id)->value('status')
        );
    }

    public function test_04_admin_can_reject_request_and_student_can_resubmit(): void
    {
        Sanctum::actingAs($this->mhsUser);
        $p1 = $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Alasan awal yang kurang lengkap.',
        ])->assertCreated();
        $id1 = (int) $p1->json('data.id');

        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/penggantian-pembimbing/{$id1}/tinjau", [
            'keputusan'     => 'TOLAK',
            'catatan_admin' => 'Lampirkan alasan akademik yang jelas.',
        ])->assertOk()->assertJsonPath('data.status', 'DITOLAK');

        // Setelah ditolak, akses unggah SK tetap ditolak (403)
        Sanctum::actingAs($this->mhsUser);
        $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$id1}/unggah-sk", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-REJECTED-UPLOAD',
            'tanggal_sk'        => '2026-12-22',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen4->id_dosen,
        ])->assertForbidden();

        // Mahasiswa dapat mengajukan ulang permohonan baru setelah ditolak
        $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Alasan diperbaiki: pembimbing pindah instansi.',
        ])->assertCreated()->assertJsonPath('data.status', 'MENUNGGU_PERSETUJUAN');
    }

    public function test_05_and_06_incomplete_sk_or_unvalidated_positions_are_rejected(): void
    {
        Sanctum::actingAs($this->mhsUser);
        $permohonanId = (int) $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Permohonan pengujian validasi dua pembimbing.',
        ])->assertCreated()->json('data.id');

        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/penggantian-pembimbing/{$permohonanId}/tinjau", [
            'keputusan' => 'SETUJUI',
        ])->assertOk();

        // 5a. SK tanpa Pembimbing 2 ditolak (422)
        Sanctum::actingAs($this->mhsUser);
        $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$permohonanId}/unggah-sk", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-INCOMPLETE-001',
            'tanggal_sk'        => '2026-12-22',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
        ])->assertStatus(422)->assertJsonValidationErrors(['dosen_2_usulan_id']);

        // 5b. SK dengan Pembimbing 1 & 2 sama ditolak (422)
        $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$permohonanId}/unggah-sk", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-SAME-DOSEN',
            'tanggal_sk'        => '2026-12-22',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen3->id_dosen,
        ])->assertStatus(422)->assertJsonValidationErrors(['dosen_2_usulan_id']);

        // Unggah SK valid
        $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$permohonanId}/unggah-sk", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-VALID-002',
            'tanggal_sk'        => '2026-12-22',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen4->id_dosen,
        ])->assertOk();

        // 6a. Admin memproses tanpa memvalidasi posisi pembimbing 2 ditolak (422)
        Sanctum::actingAs($this->adminUser);
        $this->postJson("/api/admin/penggantian-pembimbing/{$permohonanId}/proses", [
            'dosen_1_id' => $this->dosen3->id_dosen,
        ])->assertStatus(422)->assertJsonValidationErrors(['dosen_2_id']);

        // 6b. Admin memvalidasi dosen yang tidak cocok dengan SK ditolak (422)
        $this->postJson("/api/admin/penggantian-pembimbing/{$permohonanId}/proses", [
            'dosen_1_id' => $this->dosen3->id_dosen,
            'dosen_2_id' => $this->dosen2->id_dosen,
        ])->assertStatus(422);

        // 5c. Jika SK di DB tidak lengkap (misal dosen_2_usulan_id null), admin ditolak memproses (422)
        $permohonan = PermohonanPenggantianPembimbing::findOrFail($permohonanId);
        SkSkripsiDokumen::where('id', $permohonan->sk_dokumen_pengganti_id)->update(['dosen_2_usulan_id' => null]);

        $this->postJson("/api/admin/penggantian-pembimbing/{$permohonanId}/proses", [
            'dosen_1_id' => $this->dosen3->id_dosen,
            'dosen_2_id' => $this->dosen4->id_dosen,
        ])->assertStatus(422);

        // Kedua penugasan lama tetap AKTIF
        $this->assertSame('AKTIF', $this->oldPenugasan1->fresh()->status_penugasan);
        $this->assertSame('AKTIF', $this->oldPenugasan2->fresh()->status_penugasan);
    }

    public function test_10_mid_transaction_failure_rolls_back_all_changes_atomically(): void
    {
        Sanctum::actingAs($this->mhsUser);
        $permohonanId = (int) $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Simulasi kegagalan tengah transaksi.',
        ])->assertCreated()->json('data.id');

        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/penggantian-pembimbing/{$permohonanId}/tinjau", [
            'keputusan' => 'SETUJUI',
        ])->assertOk();

        Sanctum::actingAs($this->mhsUser);
        $skId = (int) $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$permohonanId}/unggah-sk", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-ROLLBACK-001',
            'tanggal_sk'        => '2026-12-22',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen4->id_dosen,
        ])->assertOk()->json('data.sk_dokumen_pengganti.id');

        // Paksa kegagalan saat penulisan log ke-2 (setelah slot 1 dimutasi)
        $logCount = 0;
        PenugasanPembimbingLog::creating(function () use (&$logCount) {
            $logCount++;
            if ($logCount >= 2) {
                throw new RuntimeException('Simulated failure during atomic replacement');
            }
        });

        Sanctum::actingAs($this->adminUser);
        $this->postJson("/api/admin/penggantian-pembimbing/{$permohonanId}/proses", [
            'dosen_1_id' => $this->dosen3->id_dosen,
            'dosen_2_id' => $this->dosen4->id_dosen,
        ])->assertStatus(500);

        // Pastikan seluruh perubahan di-rollback: tidak ada penugasan baru, penugasan lama tetap AKTIF, SK tetap MENUNGGU_PEMERIKSAAN
        $this->assertSame('AKTIF', $this->oldPenugasan1->fresh()->status_penugasan);
        $this->assertSame('AKTIF', $this->oldPenugasan2->fresh()->status_penugasan);
        $this->assertNull($this->oldPenugasan1->fresh()->digantikan_oleh_id);
        $this->assertSame(2, PenugasanPembimbing::where('skripsi_id', $this->skripsi->id_skripsi)->count());
        $this->assertSame('MENUNGGU_PEMERIKSAAN', SkSkripsiDokumen::findOrFail($skId)->status_dokumen);
        $this->assertSame('MENUNGGU_VALIDASI_SK', PermohonanPenggantianPembimbing::findOrFail($permohonanId)->status);
    }

    public function test_11_double_submission_and_double_processing_are_prevented_without_duplicates(): void
    {
        Sanctum::actingAs($this->mhsUser);
        $permohonanId = (int) $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Permohonan pertama aktif.',
        ])->assertCreated()->json('data.id');

        // Pengajuan kedua ketika masih ada permohonan aktif ditolak (409)
        $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Permohonan duplikat bersamaan.',
        ])->assertStatus(409);

        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/penggantian-pembimbing/{$permohonanId}/tinjau", [
            'keputusan' => 'SETUJUI',
        ])->assertOk();

        // Tinjau ulang ditolak (409)
        $this->patchJson("/api/admin/penggantian-pembimbing/{$permohonanId}/tinjau", [
            'keputusan' => 'SETUJUI',
        ])->assertStatus(409);

        Sanctum::actingAs($this->mhsUser);
        $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$permohonanId}/unggah-sk", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-ONCE-001',
            'tanggal_sk'        => '2026-12-22',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen4->id_dosen,
        ])->assertOk();

        Sanctum::actingAs($this->adminUser);
        $this->postJson("/api/admin/penggantian-pembimbing/{$permohonanId}/proses", [
            'dosen_1_id' => $this->dosen3->id_dosen,
            'dosen_2_id' => $this->dosen4->id_dosen,
        ])->assertOk()->assertJsonPath('data.status', 'SELESAI');

        // Pemrosesan ulang / race ditolak dengan 409 dan tidak menghasilkan penugasan ganda
        $this->postJson("/api/admin/penggantian-pembimbing/{$permohonanId}/proses", [
            'dosen_1_id' => $this->dosen3->id_dosen,
            'dosen_2_id' => $this->dosen4->id_dosen,
        ])->assertStatus(409);

        $this->assertSame(
            2,
            PenugasanPembimbing::where('skripsi_id', $this->skripsi->id_skripsi)->where('status_penugasan', 'AKTIF')->count()
        );
        $this->assertSame(
            2,
            PenugasanPembimbing::where('skripsi_id', $this->skripsi->id_skripsi)->where('status_penugasan', 'DIGANTI')->count()
        );
    }

    public function test_12_role_and_ownership_authorization_is_strictly_enforced(): void
    {
        // Guest ditolak (401)
        $this->getJson('/api/mahasiswa/penggantian-pembimbing')->assertUnauthorized();
        $this->getJson('/api/admin/penggantian-pembimbing')->assertUnauthorized();

        // Mahasiswa pemilik mengajukan dan disetujui Admin
        Sanctum::actingAs($this->mhsUser);
        $permohonanId = (int) $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Uji batas otorisasi.',
        ])->assertCreated()->json('data.id');

        // Mahasiswa pemilik tidak boleh memanggil endpoint admin (403)
        $this->getJson('/api/admin/penggantian-pembimbing')->assertForbidden();
        $this->patchJson("/api/admin/penggantian-pembimbing/{$permohonanId}/tinjau", [
            'keputusan' => 'SETUJUI',
        ])->assertForbidden();

        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/penggantian-pembimbing/{$permohonanId}/tinjau", [
            'keputusan' => 'SETUJUI',
        ])->assertOk();

        // Mahasiswa lain tidak dapat mengunggah SK untuk permohonan milik mahasiswa pemilik (403)
        Sanctum::actingAs($this->otherMhsUser);
        $this->postJson("/api/mahasiswa/penggantian-pembimbing/{$permohonanId}/unggah-sk", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-HIJACK-001',
            'tanggal_sk'        => '2026-12-22',
            'dosen_1_usulan_id' => $this->dosen3->id_dosen,
            'dosen_2_usulan_id' => $this->dosen4->id_dosen,
        ])->assertForbidden();

        // Dosen tidak dapat mengakses endpoint mahasiswa maupun admin (403)
        Sanctum::actingAs($this->dosen1User);
        $this->getJson('/api/mahasiswa/penggantian-pembimbing')->assertForbidden();
        $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Dosen mencoba ajukan.',
        ])->assertForbidden();
        $this->getJson('/api/admin/penggantian-pembimbing')->assertForbidden();
    }

    public function test_13_internal_database_error_does_not_leak_sql_details_in_api_response(): void
    {
        config(['app.debug' => true]);

        $mockService = \Mockery::mock(\App\Services\PenggantianPembimbingService::class);
        $mockService->shouldReceive('ajukanPermohonan')
            ->once()
            ->andThrow(new \Illuminate\Database\QueryException(
                'mysql',
                'select * from `permohonan_penggantian_pembimbing` order by `id` desc',
                [],
                new \PDOException("SQLSTATE[42S02]: Base table or view not found: 1146 Table 'manajemen_skripsi.permohonan_penggantian_pembimbing' doesn't exist (Connection: mysql, Host: 127.0.0.1, Port: 3306, Database: manajemen_skripsi)")
            ));
        $this->app->instance(\App\Services\PenggantianPembimbingService::class, $mockService);

        Sanctum::actingAs($this->mhsUser);
        $res = $this->postJson('/api/mahasiswa/penggantian-pembimbing', [
            'alasan_mahasiswa' => 'Pembimbing pindah instansi sehingga perlu penggantian resmi.',
        ]);

        $res->assertStatus(500)
            ->assertJson([
                'status'     => 'error',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ]);

        $body = $res->getContent() ?: '';
        $this->assertStringNotContainsString('SQLSTATE', $body);
        $this->assertStringNotContainsString('Base table or view not found', $body);
        $this->assertStringNotContainsString('permohonan_penggantian_pembimbing', $body);
        $this->assertStringNotContainsString('127.0.0.1', $body);
        $this->assertStringNotContainsString('3306', $body);
        $this->assertStringNotContainsString('manajemen_skripsi', $body);
    }
}

