<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Events\AcademicNotificationBroadcasted;
use App\Models\Admin;
use App\Models\BchatRoom;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanKaprodi;
use App\Models\PenugasanPembimbing;
use App\Models\PengujiSempro;
use App\Models\Sempro;
use App\Models\SemproBeritaAcara;
use App\Models\SemproDokumen;
use App\Models\SemproNotulen;
use App\Models\SemproPenilaian;
use App\Models\Skripsi;
use App\Models\User;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Pengujian lengkap fitur Pelaksanaan Seminar Proposal UNUHA:
 * - Rumus SAPj, SAPb, NA = (4 RerataSAPj + 6 RerataSAPb) / 10 & konversi skala nilai UNUHA
 * - Blind grading sebelum 100% penilai submit
 * - Otorisasi peran Penguji 1, Penguji 2, Pembimbing aktif, Dosen luar, Mahasiswa, dan Admin
 * - Guard Berita Acara & Pengesahan Admin + pelepasan lock jika tidak lulus / arsip B-CHAT jika lulus
 * - Ekspor DOCX template resmi UNUHA khusus Admin (TTD kosong)
 */
class SemproPelaksanaanFeatureTest extends TestCase
{
    private User $adminUser;
    private User $mhsUser;
    private Mahasiswa $mhs;
    private Dosen $pembimbing1;
    private Dosen $penguji1;
    private Dosen $penguji2;
    private Dosen $kaprodi;
    private Dosen $dosenLuar;
    private Skripsi $skripsi;
    private BchatRoom $proposalRoom;
    private Sempro $sempro;

    protected function setUp(): void
    {
        parent::setUp();

        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        Config::set('database.connections.sqlite.foreign_key_constraints', true);
        DB::purge('sqlite');
        DB::setDefaultConnection('sqlite');

        Storage::fake('local');
        Event::fake([AcademicNotificationBroadcasted::class]);

        $this->createInMemorySchema();
        $this->seedFixtures();
    }

    private function createInMemorySchema(): void
    {
        Schema::create('users', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('email')->unique();
            $table->string('nomor_induk')->unique();
            $table->enum('role', ['admin', 'dosen', 'mahasiswa'])->default('mahasiswa');
            $table->string('password');
            $table->timestamps();
        });

        Schema::create('admin', function (Blueprint $table) {
            $table->id('id_admin');
            $table->foreignId('users_id')->constrained('users')->cascadeOnDelete();
            $table->string('nama_admin');
            $table->timestamps();
        });

        Schema::create('mahasiswa', function (Blueprint $table) {
            $table->id('id_mahasiswa');
            $table->foreignId('user_id')->constrained('users')->cascadeOnDelete();
            $table->string('NIM')->unique();
            $table->string('nama_mahasiswa');
            $table->string('prodi')->default('Pendidikan Teknologi Informasi');
            $table->string('fakultas')->default('Fakultas Ilmu Pendidikan');
            $table->timestamps();
        });

        Schema::create('dosen', function (Blueprint $table) {
            $table->id('id_dosen');
            $table->foreignId('user_id')->constrained('users')->cascadeOnDelete();
            $table->string('NIDN')->unique();
            $table->string('nama_dosen');
            $table->timestamps();
        });

        Schema::create('skripsi', function (Blueprint $table) {
            $table->id('id_skripsi');
            $table->unsignedBigInteger('id_mahasiswa');
            $table->string('judul');
            $table->string('status_judul')->default('disetujui');
        });

        Schema::create('penugasan_pembimbing', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('skripsi_id');
            $table->string('tahap');
            $table->unsignedTinyInteger('pembimbing_ke');
            $table->unsignedBigInteger('dosen_id');
            $table->unsignedBigInteger('sk_dokumen_id')->nullable();
            $table->unsignedBigInteger('pengajuan_dospem_id')->nullable();
            $table->string('status_penugasan');
            $table->date('tanggal_mulai');
            $table->date('tanggal_selesai')->nullable();
            $table->unsignedBigInteger('digantikan_oleh_id')->nullable();
            $table->timestamps();
        });

        Schema::create('penugasan_kaprodi', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('dosen_id');
            $table->string('prodi');
            $table->date('tanggal_mulai');
            $table->date('tanggal_selesai')->nullable();
            $table->boolean('is_aktif')->default(true);
            $table->timestamps();
        });

        Schema::create('bchat_rooms', function (Blueprint $table) {
            $table->id();
            $table->string('room_uuid')->unique();
            $table->unsignedBigInteger('penugasan_pembimbing_id')->unique();
            $table->string('tahap');
            $table->unsignedTinyInteger('pembimbing_ke');
            $table->unsignedBigInteger('current_sequence')->default(0);
            $table->string('status')->default('ACTIVE');
            $table->unsignedInteger('current_epoch')->default(1);
            $table->string('group_id_hash')->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_provisioning_outbox', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('penugasan_pembimbing_id');
            $table->string('status');
            $table->timestamp('failed_at')->nullable();
            $table->timestamp('next_attempt_at')->nullable();
            $table->timestamp('locked_at')->nullable();
            $table->string('locked_by')->nullable();
            $table->string('last_error_code')->nullable();
            $table->text('last_error')->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_welcome_challenges', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->string('operation_status');
            $table->string('challenge_status');
            $table->timestamps();
        });

        Schema::create('bchat_room_sessions', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->string('status');
            $table->timestamp('failed_at')->nullable();
            $table->text('failure_reason')->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_commits', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->string('status');
            $table->timestamps();
        });

        Schema::create('bchat_upload_sessions', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->string('status');
            $table->timestamps();
        });

        Schema::create('bchat_history_transfers', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->string('status');
            $table->timestamp('cancelled_at')->nullable();
            $table->timestamps();
        });

        Schema::create('sempro', function (Blueprint $table) {
            $table->id('id_sempro');
            $table->foreignId('id_skripsi')->constrained('skripsi', 'id_skripsi')->cascadeOnDelete();
            $table->date('tanggal_sempro');
            $table->enum('status_sempro', ['lulus', 'tidak lulus']);
            $table->timestamps();
        });

        Schema::create('penguji_sempro', function (Blueprint $table) {
            $table->id('id_penguji_sempro');
            $table->foreignId('id_dosen')->constrained('dosen', 'id_dosen')->cascadeOnDelete();
            $table->foreignId('id_sempro')->constrained('sempro', 'id_sempro')->cascadeOnDelete();
            $table->enum('peran', ['penguji 1', 'penguji 2']);
            $table->timestamps();
        });

        Schema::create('nilai_sempro', function (Blueprint $table) {
            $table->id('id_nilai_sempro');
            $table->foreignId('id_sempro')->constrained('sempro', 'id_sempro')->cascadeOnDelete();
            $table->date('tanggal_ujian');
            $table->enum('status_ujian', ['lulus', 'tidak lulus']);
            $table->foreignId('id_penguji_sempro')->constrained('penguji_sempro', 'id_penguji_sempro')->cascadeOnDelete();
            $table->timestamps();
        });

        Schema::create('notifications', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('type');
            $table->morphs('notifiable');
            $table->text('data');
            $table->timestamp('read_at')->nullable();
            $table->timestamps();
        });

        $m36 = require database_path('migrations/2026_12_24_000036_extend_sempro_for_registration_and_verification.php');
        $m36->up();

        $m37 = require database_path('migrations/2026_12_26_000037_create_sempro_pelaksanaan_tables.php');
        $m37->up();
    }

    private function seedFixtures(): void
    {
        $password = Hash::make('Password123!');

        $this->adminUser = User::create([
            'name'        => 'Admin Akademik UNUHA',
            'email'       => 'admin.sempro@test.local',
            'nomor_induk' => 'ADM101',
            'role'        => 'admin',
            'password'    => $password,
        ]);
        Admin::create(['users_id' => $this->adminUser->id, 'nama_admin' => 'Admin Akademik UNUHA']);

        $this->mhsUser = User::create([
            'name'        => 'Siti Mahasiswa UNUHA',
            'email'       => 'siti.mhs@test.local',
            'nomor_induk' => '2283207099',
            'role'        => 'mahasiswa',
            'password'    => $password,
        ]);
        $this->mhs = Mahasiswa::create([
            'user_id'        => $this->mhsUser->id,
            'NIM'            => '2283207099',
            'nama_mahasiswa' => 'Siti Mahasiswa UNUHA',
            'prodi'          => 'Pendidikan Teknologi Informasi',
            'fakultas'       => 'Fakultas Ilmu Pendidikan',
        ]);

        $this->pembimbing1 = $this->createDosen('DSN101', 'Dr. Pembimbing Proposal, M.Kom.');
        $this->penguji1 = $this->createDosen('DSN102', 'Dr. Ketua Penguji Satu, M.Pd.');
        $this->penguji2 = $this->createDosen('DSN103', 'Dr. Anggota Penguji Dua, M.Kom.');
        $this->kaprodi = $this->createDosen('DSN104', 'Dr. Kaprodi PTI, M.Pd.');
        $this->dosenLuar = $this->createDosen('DSN105', 'Dosen Luar, M.Si.');

        PenugasanKaprodi::create([
            'dosen_id'      => $this->kaprodi->id_dosen,
            'prodi'         => 'Pendidikan Teknologi Informasi',
            'tanggal_mulai' => now()->subMonths(6)->toDateString(),
            'is_aktif'      => true,
        ]);

        $this->skripsi = Skripsi::create([
            'id_mahasiswa' => $this->mhs->id_mahasiswa,
            'judul'        => 'Pengembangan Media Pembelajaran Adaptif Berbasis Web di UNUHA',
            'status_judul' => 'disetujui',
        ]);

        $penugasan = PenugasanPembimbing::create([
            'skripsi_id'       => $this->skripsi->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $this->pembimbing1->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->subDays(30)->toDateString(),
        ]);

        $this->proposalRoom = BchatRoom::create([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $penugasan->id,
            'tahap'                   => 'proposal',
            'pembimbing_ke'           => 1,
            'current_sequence'        => 1,
            'status'                  => 'ACTIVE',
            'current_epoch'           => 1,
            'group_id_hash'           => hash('sha256', (string) Str::uuid()),
        ]);

        $this->sempro = Sempro::create([
            'id_skripsi'         => $this->skripsi->id_skripsi,
            'tanggal_sempro'     => '2026-12-26',
            'waktu_sempro'       => '09:00',
            'ruangan'            => 'Kampus C Ruang Sidang 1',
            'status_sempro'      => 'tidak lulus',
            'status_pendaftaran' => Sempro::STATUS_TERJADWAL,
            'diajukan_at'        => now()->subDays(3),
            'diverifikasi_at'    => now()->subDays(2),
            'dijadwalkan_at'     => now()->subDay(),
            'active_lock_key'    => Sempro::activeLockKeyForSkripsi($this->skripsi->id_skripsi),
        ]);

        PengujiSempro::create([
            'id_sempro' => $this->sempro->id_sempro,
            'id_dosen'  => $this->penguji1->id_dosen,
            'peran'     => 'penguji 1',
        ]);
        PengujiSempro::create([
            'id_sempro' => $this->sempro->id_sempro,
            'id_dosen'  => $this->penguji2->id_dosen,
            'peran'     => 'penguji 2',
        ]);
    }

    private function createDosen(string $nidn, string $nama): Dosen
    {
        $user = User::create([
            'name'        => $nama,
            'email'       => strtolower($nidn) . '@test.local',
            'nomor_induk' => $nidn,
            'role'        => 'dosen',
            'password'    => Hash::make('Password123!'),
        ]);

        return Dosen::create([
            'user_id'    => $user->id,
            'NIDN'       => $nidn,
            'nama_dosen' => $nama,
        ]);
    }

    /**
     * @return array<string, float>
     */
    private function buildUniformScorePayload(float $scoreA, float $scoreB, ?float $scoreC = null): array
    {
        $payload = [
            'a1_kualitas_topik'           => $scoreA,
            'a2_kedalaman_materi'         => $scoreA,
            'a3_metodologi'               => $scoreA,
            'a4_teknik_penulisan'         => $scoreA,
            'a5_bahasa'                   => $scoreA,
            'a6_kualitas_referensi'       => $scoreA,
            'b1_penguasaan_materi'        => $scoreB,
            'b2_penyajian'                => $scoreB,
            'b3_kemampuan_mempertahankan' => $scoreB,
            'b4_sikap'                    => $scoreB,
        ];

        if ($scoreC !== null) {
            $payload['c1_proses_pembimbingan'] = $scoreC;
        }

        return $payload;
    }

    public function test_01_rumus_skor_unuha_skala_konversi_dan_passing_grade(): void
    {
        // Penguji: A = 80, B = 70 => SAPj = (6*80 + 4*70)/10 = 76.00
        $sapj = SemproPenilaian::computeScores(
            SemproPenilaian::PERAN_PENGUJI_1,
            $this->buildUniformScorePayload(80, 70, 99) // c1 wajib diabaikan/null untuk penguji
        );
        $this->assertSame(80.0, $sapj['rerata_a']);
        $this->assertSame(70.0, $sapj['rerata_b']);
        $this->assertNull($sapj['c1']);
        $this->assertSame(76.0, $sapj['skor_akhir']);

        // Pembimbing: A = 80, B = 70, C = 90 => SAPb = (5*80 + 3*70 + 2*90)/10 = 79.00
        $sapb = SemproPenilaian::computeScores(
            SemproPenilaian::PERAN_PEMBIMBING_1,
            $this->buildUniformScorePayload(80, 70, 90)
        );
        $this->assertSame(90.0, $sapb['c1']);
        $this->assertSame(79.0, $sapb['skor_akhir']);

        // Skala konversi dan passing grade NA >= 55 (C)
        $this->assertSame(['nilai_huruf' => 'A', 'angka_mutu' => 4.0, 'rekomendasi_hasil' => 'lulus'], SemproPenilaian::convertNilaiAkhir(85.0));
        $this->assertSame(['nilai_huruf' => 'B+', 'angka_mutu' => 3.5, 'rekomendasi_hasil' => 'lulus'], SemproPenilaian::convertNilaiAkhir(77.8));
        $this->assertSame(['nilai_huruf' => 'C', 'angka_mutu' => 2.0, 'rekomendasi_hasil' => 'lulus'], SemproPenilaian::convertNilaiAkhir(55.0));
        $this->assertSame(['nilai_huruf' => 'D', 'angka_mutu' => 1.0, 'rekomendasi_hasil' => 'tidak lulus'], SemproPenilaian::convertNilaiAkhir(54.99));
        $this->assertSame(['nilai_huruf' => 'E', 'angka_mutu' => 0.0, 'rekomendasi_hasil' => 'tidak lulus'], SemproPenilaian::convertNilaiAkhir(39.99));
    }

    public function test_02_blind_grading_menjaga_kerahasiaan_sebelum_semua_penilai_submit(): void
    {
        $id = $this->sempro->id_sempro;

        // 1. Penguji 1 mengirim nilai -> Penguji 2 & Pembimbing belum boleh melihat angka Penguji 1
        Sanctum::actingAs($this->penguji1->user);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(80, 70))
            ->assertOk()
            ->assertJsonPath('data.progress.submitted_count', 1)
            ->assertJsonPath('data.progress.total_required', 3)
            ->assertJsonPath('data.progress.blind_terbuka', false)
            ->assertJsonPath('data.rekap_nilai', null);

        Sanctum::actingAs($this->penguji2->user);
        $resP2 = $this->getJson("/api/dosen/sempro/{$id}/pelaksanaan")->assertOk();
        $penilaiList = collect($resP2->json('data.daftar_penilai'));
        $p1Entry = $penilaiList->firstWhere('peran_penilai', 'penguji_1');
        $this->assertTrue($p1Entry['sudah_submit']);
        $this->assertNull($p1Entry['penilaian']); // Blind!

        // 2. Penguji 2 mengirim nilai (84, 74 => SAPj = (504+296)/10 = 80.00) -> masih blind karena Pembimbing belum
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(84, 74))
            ->assertOk()
            ->assertJsonPath('data.progress.submitted_count', 2)
            ->assertJsonPath('data.progress.blind_terbuka', false);

        // 3. Pembimbing lupa C1 -> ditolak 422
        Sanctum::actingAs($this->pembimbing1->user);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(80, 80, null))
            ->assertStatus(422);

        // Pembimbing mengisi lengkap (A=85, B=80, C=90 => SAPb = (425+240+180)/10 = 84.50)
        // Rerata SAPj = (76 + 80)/2 = 78.00; NA = (4*78 + 6*84.5)/10 = (312 + 507)/10 = 81.90 (A-, 3.75, lulus)
        $resPembimbing = $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(85, 80, 90))
            ->assertOk()
            ->assertJsonPath('data.progress.submitted_count', 3)
            ->assertJsonPath('data.progress.semua_submit', true)
            ->assertJsonPath('data.progress.blind_terbuka', true);

        $this->assertEquals(78.0, $resPembimbing->json('data.rekap_nilai.rerata_sapj'));
        $this->assertEquals(84.5, $resPembimbing->json('data.rekap_nilai.rerata_sapb'));
        $this->assertEquals(81.9, $resPembimbing->json('data.rekap_nilai.nilai_akhir'));
        $this->assertSame('A-', $resPembimbing->json('data.rekap_nilai.nilai_huruf'));
        $this->assertSame('lulus', $resPembimbing->json('data.rekap_nilai.rekomendasi_hasil'));

        // Sekarang semua penilai terbuka di daftar_penilai
        $p1Revealed = collect($resPembimbing->json('data.daftar_penilai'))->firstWhere('peran_penilai', 'penguji_1');
        $this->assertNotNull($p1Revealed['penilaian']);
        $this->assertEquals(76.0, $p1Revealed['penilaian']['skor_akhir']);

        // Penguji 1 menerima notifikasi penilaian telah lengkap
        $this->assertTrue(
            $this->penguji1->user->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['title'] ?? '') === 'Penilaian Sempro Telah Lengkap')
        );
    }

    public function test_03_otorisasi_peran_notulen_finalisasi_penguji_1_dan_penolakan_cetak_non_admin(): void
    {
        $id = $this->sempro->id_sempro;

        // Dosen luar & Mahasiswa ditolak seluruh endpoint pelaksanaan (403)
        Sanctum::actingAs($this->dosenLuar->user);
        $this->getJson("/api/dosen/sempro/{$id}/pelaksanaan")->assertStatus(403);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(80, 80))->assertStatus(403);

        Sanctum::actingAs($this->mhsUser);
        $this->getJson("/api/dosen/sempro/{$id}/pelaksanaan")->assertStatus(403);
        $this->getJson('/api/admin/berita-acara')->assertStatus(403);
        $this->get("/api/admin/sempro/{$id}/dokumen-pelaksanaan/berita-acara/docx")->assertStatus(403);

        // Penguji 2 ditolak mengisi Notulen (403) dan ditolak memfinalisasi Berita Acara (403)
        Sanctum::actingAs($this->penguji2->user);
        $this->putJson("/api/dosen/sempro/{$id}/notulen", [
            'notulen_penguji_1' => 'Catatan 1',
            'notulen_penguji_2' => 'Catatan 2',
        ])->assertStatus(403);
        $this->postJson("/api/dosen/sempro/{$id}/berita-acara/finalisasi", [])->assertStatus(403);
        $this->getJson('/api/admin/berita-acara')->assertStatus(403);
        $this->get("/api/admin/sempro/{$id}/dokumen-pelaksanaan/paket-lengkap/docx")->assertStatus(403);

        // Pembimbing boleh mengisi Notulen (200), tapi ditolak memfinalisasi Berita Acara (403)
        Sanctum::actingAs($this->pembimbing1->user);
        $this->putJson("/api/dosen/sempro/{$id}/notulen", [
            'notulen_penguji_1'  => 'Perbaiki latar belakang masalah agar merujuk data empiris terbaru.',
            'notulen_penguji_2'  => 'Tambahkan bagan alur metode penelitian di Bab III.',
            'catatan_pembimbing' => 'Segera konsultasikan revisi dalam 2 minggu.',
            'tenggat_revisi'     => '2027-01-10',
        ])->assertOk();
        $this->postJson("/api/dosen/sempro/{$id}/berita-acara/finalisasi", [])->assertStatus(403);

        // Admin TIDAK bisa mengesahkan hasil sebelum penilaian lengkap + Penguji 1 memfinalisasi Berita Acara
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sempro/{$id}/hasil", [
            'status_sempro' => 'lulus',
        ])->assertStatus(409);

        // Penguji 1 mencoba finalisasi sebelum semua penilai submit -> ditolak 422
        Sanctum::actingAs($this->penguji1->user);
        $this->postJson("/api/dosen/sempro/{$id}/berita-acara/finalisasi", [])->assertStatus(422);
    }

    public function test_04_alur_penuh_finalisasi_penguji_1_pengesahan_admin_docx_resmi_dan_tampilan_mahasiswa(): void
    {
        $id = $this->sempro->id_sempro;

        // 1. Semua penilai wajib submit
        Sanctum::actingAs($this->penguji1->user);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(88, 84))->assertOk();

        Sanctum::actingAs($this->penguji2->user);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(82, 80))->assertOk();

        Sanctum::actingAs($this->pembimbing1->user);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(86, 84, 90))->assertOk();

        // 2. Penguji 1 mengisi/menyempurnakan Notulen lalu memfinalisasi Berita Acara
        Sanctum::actingAs($this->penguji1->user);
        $this->putJson("/api/dosen/sempro/{$id}/notulen", [
            'notulen_penguji_1'  => "1. Pertajam rumusan masalah.\n2. Perbaiki sitasi IEEE/APA.",
            'notulen_penguji_2'  => 'Tambahkan uji kelayakan instrumen pada Bab III.',
            'catatan_pembimbing' => 'Revisi maksimal 14 hari kerja.',
            'tenggat_revisi'     => '2027-01-12',
        ])->assertOk();

        $resFin = $this->postJson("/api/dosen/sempro/{$id}/berita-acara/finalisasi", [
            'lokasi_sidang'        => 'Kampus C Universitas Nurul Huda Tanah Merah',
            'waktu_mulai'          => '09:00',
            'waktu_selesai'        => '10:15',
            'catatan_berita_acara' => 'Ujian berjalan lancar dan kondusif.',
        ])
            ->assertOk()
            ->assertJsonPath('data.berita_acara.status_berita_acara', SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI);

        $baData = $resFin->json('data.berita_acara');
        $this->assertNotEmpty($baData['nomor_berita_acara']);
        $this->assertSame('A', $baData['nilai_huruf']);
        $this->assertSame('lulus', $baData['rekomendasi_hasil']);

        // Setelah difinalisasi, dosen terkunci dari mengubah penilaian & notulen (409)
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(50, 50))->assertStatus(409);
        $this->putJson("/api/dosen/sempro/{$id}/notulen", [
            'notulen_penguji_1' => 'Ubah paksa',
            'notulen_penguji_2' => 'Ubah paksa',
        ])->assertStatus(409);

        // Admin menerima notifikasi Berita Acara siap disahkan
        $this->assertTrue(
            $this->adminUser->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['url'] ?? '') === '/dashboardadmin/berita_acara')
        );

        // Mahasiswa TIDAK boleh melihat hasil evaluasi, notulen, berita acara, maupun nilai NA di JSON/log sebelum Admin mengesahkan
        Sanctum::actingAs($this->mhsUser);
        $resMhsPre = $this->getJson('/api/mahasiswa/sempro')->assertOk();
        $aktifPre = $resMhsPre->json('data.sempro_aktif');
        $this->assertNull($aktifPre['hasil_pelaksanaan']);
        $this->assertArrayNotHasKey('penilaian', $aktifPre);
        $this->assertArrayNotHasKey('notulen', $aktifPre);
        $this->assertArrayNotHasKey('berita_acara', $aktifPre);
        foreach ($aktifPre['logs'] ?? [] as $logItem) {
            $this->assertNull($logItem['metadata']);
            $this->assertStringNotContainsString('85.2', (string) ($logItem['catatan'] ?? ''));
            $this->assertStringNotContainsString('Pertajam rumusan masalah', (string) ($logItem['catatan'] ?? ''));
        }

        // 3. Admin memantau via /api/admin/berita-acara & mengesahkan hasil akhir lulus
        Sanctum::actingAs($this->adminUser);
        $this->getJson('/api/admin/berita-acara')
            ->assertOk()
            ->assertJsonPath('data.ringkasan.siap_disahkan', 1)
            ->assertJsonPath('data.items.0.status_berita_acara', SemproBeritaAcara::STATUS_DIFINALISASI_PENGUJI);

        $this->patchJson("/api/admin/sempro/{$id}/hasil", [
            'status_sempro' => 'lulus',
            'catatan_admin' => 'Disahkan resmi sesuai Berita Acara.',
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_SELESAI)
            ->assertJsonPath('data.status_sempro', 'lulus');

        $this->assertSame(SemproBeritaAcara::STATUS_DISAHKAN_ADMIN, $this->sempro->beritaAcara()->first()->status_berita_acara);
        $this->assertSame('ARCHIVED_READONLY', $this->proposalRoom->fresh()->status);

        // 4. Admin mengunduh DOCX template UNUHA terisi otomatis (TTD tetap kosong)
        foreach (['penilaian', 'notulen', 'berita-acara', 'paket-lengkap'] as $jenisDocx) {
            $docxResponse = $this->get("/api/admin/sempro/{$id}/dokumen-pelaksanaan/{$jenisDocx}/docx");
            $docxResponse->assertOk();
            $binary = $docxResponse->getFile() ? file_get_contents($docxResponse->getFile()->getPathname()) : '';
            $this->assertNotEmpty($binary, "DOCX binary [{$jenisDocx}] tidak boleh kosong.");

            $tmpInspect = tempnam(sys_get_temp_dir(), 'verify_docx_');
            file_put_contents($tmpInspect, $binary);
            $zip = new \ZipArchive();
            $this->assertTrue($zip->open($tmpInspect) === true, "Output [{$jenisDocx}] harus berupa arsip ZIP DOCX valid.");
            $xml = (string) $zip->getFromName('word/document.xml');
            $zip->close();
            @unlink($tmpInspect);

            $this->assertStringContainsString('Siti Mahasiswa UNUHA', $xml);
            if ($jenisDocx === 'notulen' || $jenisDocx === 'paket-lengkap') {
                $this->assertStringContainsString('Pertajam rumusan masalah.', $xml);
                $this->assertStringContainsString('Tambahkan uji kelayakan instrumen pada Bab III.', $xml);
            }
            if ($jenisDocx === 'berita-acara' || $jenisDocx === 'paket-lengkap') {
                $this->assertStringContainsString('LULUS', $xml);
                $this->assertStringContainsString('Dr. Ketua Penguji Satu, M.Pd.', $xml);
            }
        }

        // 5. Mahasiswa melihat hasil akhir, NA, huruf mutu, & notulen tanpa melihat skor mentah per dosen
        Sanctum::actingAs($this->mhsUser);
        $resMhs = $this->getJson('/api/mahasiswa/sempro')->assertOk();
        $hasilPelaksanaan = $resMhs->json('data.sempro_aktif.hasil_pelaksanaan');
        $this->assertNotNull($hasilPelaksanaan);
        $this->assertSame('lulus', $hasilPelaksanaan['keputusan_akhir']);
        $this->assertSame('A', $hasilPelaksanaan['nilai_huruf']);
        $this->assertSame('4.00', number_format((float) $hasilPelaksanaan['angka_mutu'], 2, '.', ''));
        $this->assertStringContainsString('Pertajam rumusan masalah.', $hasilPelaksanaan['notulen_penguji_1']);
        $this->assertArrayNotHasKey('penilaian', $resMhs->json('data.sempro_aktif'));
    }

    public function test_05_sempro_tidak_lulus_dibawah_55_melepaskan_lock_untuk_daftar_ulang(): void
    {
        $id = $this->sempro->id_sempro;

        // Semua penilai memberi nilai 50 -> NA = 50.00 (D, tidak lulus)
        Sanctum::actingAs($this->penguji1->user);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(50, 50))->assertOk();

        Sanctum::actingAs($this->penguji2->user);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(50, 50))->assertOk();

        Sanctum::actingAs($this->pembimbing1->user);
        $this->putJson("/api/dosen/sempro/{$id}/penilaian", $this->buildUniformScorePayload(50, 50, 50))->assertOk();

        Sanctum::actingAs($this->penguji1->user);
        $this->putJson("/api/dosen/sempro/{$id}/notulen", [
            'notulen_penguji_1' => 'Bab II & III perlu perombakan menyeluruh.',
            'notulen_penguji_2' => 'Metodologi belum sinkron dengan rumusan masalah.',
        ])->assertOk();

        $this->postJson("/api/dosen/sempro/{$id}/berita-acara/finalisasi", [])
            ->assertOk()
            ->assertJsonPath('data.berita_acara.nilai_huruf', 'D')
            ->assertJsonPath('data.berita_acara.rekomendasi_hasil', 'tidak lulus');

        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sempro/{$id}/hasil", [
            'status_sempro' => 'tidak lulus',
            'catatan_admin' => 'Silakan mengulang Sempro setelah perbaikan.',
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_SELESAI)
            ->assertJsonPath('data.status_sempro', 'tidak lulus');

        // active_lock_key dilepas & B-CHAT Proposal tetap ACTIVE
        $this->assertNull($this->sempro->fresh()->active_lock_key);
        $this->assertSame('ACTIVE', $this->proposalRoom->fresh()->status);

        // Mahasiswa melihat riwayat TIDAK LULUS + notulen revisi & layak mendaftar ulang
        Sanctum::actingAs($this->mhsUser);
        $resStatus = $this->getJson('/api/mahasiswa/sempro')->assertOk();
        $this->assertTrue((bool) $resStatus->json('data.layak_mendaftar'));
        $this->assertNull($resStatus->json('data.sempro_aktif'));
        $this->assertSame('tidak lulus', $resStatus->json('data.riwayat_sempro.0.hasil_pelaksanaan.keputusan_akhir'));
        $this->assertSame('D', $resStatus->json('data.riwayat_sempro.0.hasil_pelaksanaan.nilai_huruf'));
        $this->assertStringContainsString(
            'perombakan menyeluruh',
            (string) $resStatus->json('data.riwayat_sempro.0.hasil_pelaksanaan.notulen_penguji_1')
        );

        // Mahasiswa berhasil mengajukan pendaftaran Sempro ulang (percobaan ke-2)
        $rePayload = [
            'jenis_ukbi_nheat'            => 'ukbi',
            'jenis_opdik_orientasi_pkkmb' => 'opdik',
            'catatan_mahasiswa'           => 'Pendaftaran ulang setelah perbaikan sesuai notulen.',
        ];
        foreach (SemproDokumen::requiredSlotKeys() as $slotKode) {
            $field = SemproDokumen::slotFieldName($slotKode);
            $rePayload[$field] = UploadedFile::fake()->create("{$slotKode}_v2.pdf", 80, 'application/pdf');
        }

        $resReRegister = $this->postJson('/api/mahasiswa/sempro', $rePayload)
            ->assertCreated()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_MENUNGGU_VERIFIKASI);

        $secondId = (int) $resReRegister->json('data.id_sempro');
        $this->assertGreaterThan($id, $secondId);
        $this->assertSame(
            Sempro::activeLockKeyForSkripsi($this->skripsi->id_skripsi),
            Sempro::findOrFail($secondId)->active_lock_key
        );
    }
}
