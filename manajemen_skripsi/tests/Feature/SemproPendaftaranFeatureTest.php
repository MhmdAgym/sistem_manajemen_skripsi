<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Events\AcademicNotificationBroadcasted;
use App\Models\Admin;
use App\Models\BchatRoom;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\PengujiSempro;
use App\Models\Sempro;
use App\Models\SemproDokumen;
use App\Models\SemproLog;
use App\Models\Skripsi;
use App\Models\User;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Http\UploadedFile;
use Illuminate\Notifications\DatabaseNotification;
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
 * Pengujian terfokus fitur Pendaftaran Seminar Proposal (SEMPRO-02).
 * Berjalan terisolasi penuh pada SQLite :memory: + Storage::fake('local') tanpa menyentuh
 * database operasional (:3306) maupun UAT (:3307).
 */
class SemproPendaftaranFeatureTest extends TestCase
{
    private User $adminUser;
    private User $mhsUser;
    private Mahasiswa $mhs;
    private User $otherMhsUser;
    private Mahasiswa $otherMhs;
    private Dosen $pembimbing1;
    private Dosen $penguji1;
    private Dosen $penguji2;
    private Skripsi $skripsi;
    private PenugasanPembimbing $penugasanProposal;
    private BchatRoom $proposalRoom;

    protected function setUp(): void
    {
        parent::setUp();

        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        Config::set('database.connections.sqlite.foreign_key_constraints', true);
        DB::purge('sqlite');
        DB::setDefaultConnection('sqlite');

        $this->assertSame('sqlite', DB::connection()->getDriverName());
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

        Schema::create('mahasiswa', function (Blueprint $table) {
            $table->id('id_mahasiswa');
            $table->foreignId('user_id')->constrained('users')->cascadeOnDelete();
            $table->string('NIM')->unique();
            $table->string('nama_mahasiswa');
            $table->string('prodi')->default('Informatika');
            $table->string('fakultas')->default('Fakultas Sains dan Teknologi');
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
            $table->string('status_judul')->default('diajukan');
        });

        Schema::create('bimbingan', function (Blueprint $table) {
            $table->id('id_bimbingan');
            $table->unsignedBigInteger('id_skripsi');
            $table->date('tanggal');
            $table->text('catatan');
            $table->timestamps();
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

        // Jalankan skema dasar sempro lalu migrasi baru SEMPRO-02 secara langsung di :memory:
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

        Schema::create('admin', function (Blueprint $table) {
            $table->id('id_admin');
            $table->foreignId('users_id')->constrained('users')->cascadeOnDelete();
            $table->string('nama_admin');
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

        Schema::create('penugasan_kaprodi', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('dosen_id');
            $table->string('prodi');
            $table->date('tanggal_mulai');
            $table->date('tanggal_selesai')->nullable();
            $table->boolean('is_aktif')->default(true);
            $table->timestamps();
        });

        $migration = require database_path('migrations/2026_12_24_000036_extend_sempro_for_registration_and_verification.php');
        $migration->up();

        $migrationPelaksanaan = require database_path('migrations/2026_12_26_000037_create_sempro_pelaksanaan_tables.php');
        $migrationPelaksanaan->up();
    }

    private function seedFixtures(): void
    {
        $password = Hash::make('Password123!');

        $this->adminUser = User::create([
            'name'        => 'Admin Akademik',
            'email'       => 'admin@test.local',
            'nomor_induk' => 'ADM001',
            'role'        => 'admin',
            'password'    => $password,
        ]);
        Admin::create([
            'users_id'   => $this->adminUser->id,
            'nama_admin' => 'Admin Akademik',
        ]);

        $this->mhsUser = User::create([
            'name'        => 'Mahasiswa Sempro',
            'email'       => 'mhs@test.local',
            'nomor_induk' => '220001',
            'role'        => 'mahasiswa',
            'password'    => $password,
        ]);
        $this->mhs = Mahasiswa::create([
            'user_id'        => $this->mhsUser->id,
            'NIM'            => '220001',
            'nama_mahasiswa' => 'Mahasiswa Sempro',
        ]);

        $this->otherMhsUser = User::create([
            'name'        => 'Mahasiswa Lain',
            'email'       => 'mhs2@test.local',
            'nomor_induk' => '220002',
            'role'        => 'mahasiswa',
            'password'    => $password,
        ]);
        $this->otherMhs = Mahasiswa::create([
            'user_id'        => $this->otherMhsUser->id,
            'NIM'            => '220002',
            'nama_mahasiswa' => 'Mahasiswa Lain',
        ]);

        $this->pembimbing1 = $this->createDosen('DSN001', 'Dr. Pembimbing Satu');
        $this->penguji1 = $this->createDosen('DSN002', 'Dr. Penguji Satu');
        $this->penguji2 = $this->createDosen('DSN003', 'Dr. Penguji Dua');

        $this->skripsi = Skripsi::create([
            'id_mahasiswa' => $this->mhs->id_mahasiswa,
            'judul'        => 'Implementasi Pendaftaran Seminar Proposal UNUHA',
            'status_judul' => 'disetujui',
        ]);

        $this->penugasanProposal = PenugasanPembimbing::create([
            'skripsi_id'       => $this->skripsi->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $this->pembimbing1->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->subDays(10)->toDateString(),
        ]);

        $this->proposalRoom = BchatRoom::create([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $this->penugasanProposal->id,
            'tahap'                   => 'proposal',
            'pembimbing_ke'           => 1,
            'current_sequence'        => 2,
            'status'                  => 'ACTIVE',
            'current_epoch'           => 1,
            'group_id_hash'           => hash('sha256', (string) Str::uuid()),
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

    private function fakePdf(string $name = 'dokumen.pdf', int $kb = 50): UploadedFile
    {
        return UploadedFile::fake()->create($name, $kb, 'application/pdf');
    }

    private function fakeDocx(string $name = 'proposal.docx'): UploadedFile
    {
        return UploadedFile::fake()->create(
            $name,
            60,
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function buildValidNineDocumentsPayload(
        string $ukbiNheat = 'ukbi',
        string $opdikGroup = 'opdik',
        bool $proposalDocx = false
    ): array {
        return [
            'jenis_ukbi_nheat'                     => $ukbiNheat,
            'jenis_opdik_orientasi_pkkmb'          => $opdikGroup,
            'catatan_mahasiswa'                    => 'Berkas lengkap siap diverifikasi.',
            'file_proposal'                        => $proposalDocx ? $this->fakeDocx() : $this->fakePdf('proposal.pdf'),
            'file_transkrip_sementara'             => $this->fakePdf('transkrip.pdf'),
            'file_sertifikat_ukbi_nheat'           => $this->fakePdf("{$ukbiNheat}.pdf"),
            'file_sertifikat_opdik_orientasi_pkkmb'=> $this->fakePdf("{$opdikGroup}.pdf"),
            'file_sertifikat_bta'                  => $this->fakePdf('bta.pdf'),
            'file_sertifikat_kkn'                  => $this->fakePdf('kkn.pdf'),
            'file_krs_terakhir'                    => $this->fakePdf('krs.pdf'),
            'file_bukti_pembayaran'                => $this->fakePdf('bukti_bayar_gabungan.pdf'),
            'file_kartu_partisipasi_sempro'        => $this->fakePdf('kartu_partisipasi.pdf'),
        ];
    }

    // =========================================================================
    // 1. PENGUJIAN KELAYAKAN AKADEMIK (TIDAK CEK JUMLAH BIMBINGAN)
    // =========================================================================

    public function test_01_kelayakan_judul_belum_disetujui_dan_pembimbing_nonaktif_ditolak(): void
    {
        Sanctum::actingAs($this->mhsUser);

        // 1. Judul belum disetujui ditolak
        $this->skripsi->update(['status_judul' => 'diajukan']);
        $this->getJson('/api/mahasiswa/sempro')
            ->assertOk()
            ->assertJsonPath('data.layak_mendaftar', false)
            ->assertJsonPath('data.checklist_kelayakan.judul_disetujui', false);

        $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertStatus(422);

        // 2. Judul disetujui, namun Pembimbing Proposal tidak AKTIF (DIGANTI) ditolak
        $this->skripsi->update(['status_judul' => 'disetujui']);
        $this->penugasanProposal->update(['status_penugasan' => 'DIGANTI']);

        $this->getJson('/api/mahasiswa/sempro')
            ->assertOk()
            ->assertJsonPath('data.layak_mendaftar', false)
            ->assertJsonPath('data.checklist_kelayakan.judul_disetujui', true)
            ->assertJsonPath('data.checklist_kelayakan.pembimbing_proposal_aktif', false);

        $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertStatus(422);
    }

    public function test_02_kelayakan_diterima_walau_log_bimbingan_nol(): void
    {
        $this->assertSame(0, DB::table('bimbingan')->where('id_skripsi', $this->skripsi->id_skripsi)->count());

        Sanctum::actingAs($this->mhsUser);
        $this->getJson('/api/mahasiswa/sempro')
            ->assertOk()
            ->assertJsonPath('data.layak_mendaftar', true)
            ->assertJsonPath('data.checklist_kelayakan.judul_disetujui', true)
            ->assertJsonPath('data.checklist_kelayakan.pembimbing_proposal_aktif', true);

        $res = $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload('nheat', 'pkkmb', true))
            ->assertCreated();

        $semproId = (int) $res->json('data.id_sempro');
        $this->assertSame(Sempro::STATUS_MENUNGGU_VERIFIKASI, $res->json('data.status_pendaftaran'));
        $this->assertCount(9, $res->json('data.dokumen_terkini'));

        // Pastikan file_path tidak terekspos di JSON respons
        $this->assertStringNotContainsString('sempro_docs/', $res->getContent() ?: '');
        $this->assertStringNotContainsString('file_path', $res->getContent() ?: '');

        // Pastikan file fisik tersimpan pada disk 'local'
        $docs = SemproDokumen::where('sempro_id', $semproId)->get();
        $this->assertCount(9, $docs);
        foreach ($docs as $doc) {
            Storage::disk('local')->assertExists($doc->file_path);
        }
    }

    // =========================================================================
    // 2. VALIDASI 9 DOKUMEN WAJIB, ALTERNATIF, UKURAN, FORMAT, & ISOLASI
    // =========================================================================

    public function test_03_validasi_kombinasi_alternatif_bta_kkn_terpisah_dan_kelengkapan_9_dokumen(): void
    {
        Sanctum::actingAs($this->mhsUser);

        // 1. Kekurangan BTA atau KKN ditolak (keduanya terpisah dan wajib)
        $missingBta = $this->buildValidNineDocumentsPayload('ukbi', 'orientasi');
        unset($missingBta['file_sertifikat_bta']);
        $this->postJson('/api/mahasiswa/sempro', $missingBta)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['file_sertifikat_bta']);

        $missingKkn = $this->buildValidNineDocumentsPayload('ukbi', 'orientasi');
        unset($missingKkn['file_sertifikat_kkn']);
        $this->postJson('/api/mahasiswa/sempro', $missingKkn)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['file_sertifikat_kkn']);

        // 2. Bukti pembayaran hilang ditolak
        $missingPay = $this->buildValidNineDocumentsPayload();
        unset($missingPay['file_bukti_pembayaran']);
        $this->postJson('/api/mahasiswa/sempro', $missingPay)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['file_bukti_pembayaran']);

        // 3. Format & ukuran file tidak valid ditolak
        $badFormat = $this->buildValidNineDocumentsPayload();
        $badFormat['file_sertifikat_bta'] = $this->fakeDocx('bta.docx');
        $this->postJson('/api/mahasiswa/sempro', $badFormat)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['file_sertifikat_bta']);

        $oversized = $this->buildValidNineDocumentsPayload();
        $oversized['file_proposal'] = UploadedFile::fake()->create('proposal_besar.pdf', 10_500, 'application/pdf');
        $this->postJson('/api/mahasiswa/sempro', $oversized)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['file_proposal']);

        // Berkas persyaratan selain Proposal dibatasi maksimal 1 MB (1.000.000 byte)
        $oversizedReq = $this->buildValidNineDocumentsPayload();
        $oversizedReq['file_transkrip_sementara'] = UploadedFile::fake()->create('transkrip_besar.pdf', 1_100, 'application/pdf');
        $this->postJson('/api/mahasiswa/sempro', $oversizedReq)
            ->assertStatus(422)
            ->assertJsonValidationErrors(['file_transkrip_sementara']);

        // Proposal > 1 MB dan <= 10 MB tetap diterima (contoh: ~5 MB), sedangkan persyaratan <= 1 MB diterima
        $validLargeProposal = $this->buildValidNineDocumentsPayload('ukbi', 'orientasi');
        $validLargeProposal['file_proposal'] = UploadedFile::fake()->create('proposal_5mb.pdf', 5_000, 'application/pdf');
        $validLargeProposal['file_bukti_pembayaran'] = UploadedFile::fake()->create('bayar_900kb.pdf', 900, 'application/pdf');

        // 4. Pilihan orientasi saja diterima sah (hanya 1 dari OPDIK/Orientasi/PKKMB & 1 bukti bayar gabungan)
        $this->postJson('/api/mahasiswa/sempro', $validLargeProposal)
            ->assertCreated();
    }

    public function test_12_batas_ukuran_berkas_revisi_dan_metadata_slot_sesuai_ketentuan(): void
    {
        Sanctum::actingAs($this->mhsUser);
        $this->getJson('/api/mahasiswa/sempro')
            ->assertOk()
            ->assertJsonPath('data.slot_dokumen_definisi.0.kode', SemproDokumen::SLOT_PROPOSAL)
            ->assertJsonPath('data.slot_dokumen_definisi.0.max_size_bytes', SemproDokumen::MAX_PROPOSAL_FILE_BYTES)
            ->assertJsonPath('data.slot_dokumen_definisi.1.kode', SemproDokumen::SLOT_TRANSKRIP)
            ->assertJsonPath('data.slot_dokumen_definisi.1.max_size_bytes', SemproDokumen::MAX_REQUIREMENT_FILE_BYTES)
            ->assertJsonPath('data.slot_dokumen_definisi.2.alternatif', null)
            ->assertJsonPath('data.slot_dokumen_definisi.3.alternatif', null);

        // Pengajuan langsung 9 berkas tanpa field pilihan jenis_ukbi_nheat / jenis_opdik_orientasi_pkkmb harus diterima
        $directPayload = $this->buildValidNineDocumentsPayload();
        unset($directPayload['jenis_ukbi_nheat'], $directPayload['jenis_opdik_orientasi_pkkmb']);

        $created = $this->postJson('/api/mahasiswa/sempro', $directPayload)
            ->assertCreated();
        $semproId = (int) $created->json('data.id_sempro');

        Sanctum::actingAs($this->adminUser);
        $verifyItems = array_map(
            fn (string $slot) => [
                'slot_kode'      => $slot,
                'status_dokumen' => $slot === SemproDokumen::SLOT_TRANSKRIP
                    ? SemproDokumen::STATUS_PERLU_PERBAIKAN
                    : SemproDokumen::STATUS_TERVERIFIKASI,
                'catatan_admin'  => $slot === SemproDokumen::SLOT_TRANSKRIP ? 'Perlu perbaikan.' : null,
            ],
            SemproDokumen::requiredSlotKeys()
        );
        $this->patchJson("/api/admin/sempro/{$semproId}/verifikasi-dokumen", ['items' => $verifyItems])->assertOk();
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'          => 'MINTA_REVISI',
            'catatan_admin' => 'Perbaiki transkrip.',
        ])->assertOk();

        // Revisi slot persyaratan > 1 MB ditolak
        Sanctum::actingAs($this->mhsUser);
        $this->postJson("/api/mahasiswa/sempro/{$semproId}/revisi", [
            'file_transkrip_sementara' => UploadedFile::fake()->create('transkrip_revisi_besar.pdf', 1_100, 'application/pdf'),
        ])->assertStatus(422)->assertJsonValidationErrors(['file_transkrip_sementara']);

        // Revisi dengan Proposal 4 MB + Transkrip <= 1 MB diterima
        $this->postJson("/api/mahasiswa/sempro/{$semproId}/revisi", [
            'file_proposal'            => UploadedFile::fake()->create('proposal_revisi_4mb.pdf', 4_000, 'application/pdf'),
            'file_transkrip_sementara' => $this->fakePdf('transkrip_revisi_ok.pdf', 800),
        ])->assertOk()->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_MENUNGGU_VERIFIKASI);
    }

    public function test_04_semua_alternatif_ukbi_nheat_dan_opdik_orientasi_pkkmb_diterima_independen(): void
    {
        $combos = [
            ['ukbi', 'opdik'],
            ['nheat', 'orientasi'],
            ['ukbi', 'pkkmb'],
        ];

        foreach ($combos as $idx => [$altUkbi, $altOpdik]) {
            $mhsUser = User::create([
                'name'        => "Mhs Combo {$idx}",
                'email'       => "combo{$idx}@test.local",
                'nomor_induk' => "23000{$idx}",
                'role'        => 'mahasiswa',
                'password'    => Hash::make('Password123!'),
            ]);
            $mhs = Mahasiswa::create([
                'user_id'        => $mhsUser->id,
                'NIM'            => "23000{$idx}",
                'nama_mahasiswa' => "Mhs Combo {$idx}",
            ]);
            $skripsi = Skripsi::create([
                'id_mahasiswa' => $mhs->id_mahasiswa,
                'judul'        => "Judul Combo {$idx}",
                'status_judul' => 'disetujui',
            ]);
            PenugasanPembimbing::create([
                'skripsi_id'       => $skripsi->id_skripsi,
                'tahap'            => 'proposal',
                'pembimbing_ke'    => 1,
                'dosen_id'         => $this->pembimbing1->id_dosen,
                'status_penugasan' => 'AKTIF',
                'tanggal_mulai'    => now()->toDateString(),
            ]);

            Sanctum::actingAs($mhsUser);
            $res = $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload($altUkbi, $altOpdik))
                ->assertCreated();

            $docs = collect($res->json('data.dokumen_terkini'))->keyBy('slot_kode');
            $this->assertSame($altUkbi, $docs[SemproDokumen::SLOT_UKBI_NHEAT]['jenis_alternatif']);
            $this->assertSame($altOpdik, $docs[SemproDokumen::SLOT_OPDIK_ORIENTASI_PKKMB]['jenis_alternatif']);
        }
    }

    public function test_05_isolasi_dokumen_privat_antar_mahasiswa_dan_anti_self_approval(): void
    {
        Sanctum::actingAs($this->mhsUser);
        $created = $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertCreated();

        $semproId = (int) $created->json('data.id_sempro');
        $docId = (int) $created->json('data.dokumen_terkini.0.id');

        // Mahasiswa pemilik boleh mengunduh dokumennya sendiri
        $this->get("/api/mahasiswa/sempro/{$semproId}/dokumen/{$docId}/download")->assertOk();

        // Mahasiswa pemilik tidak boleh memverifikasi atau menyetujui pengajuannya sendiri
        $this->patchJson("/api/admin/sempro/{$semproId}/verifikasi-dokumen", [
            'items' => [['slot_kode' => 'proposal', 'status_dokumen' => 'TERVERIFIKASI']],
        ])->assertForbidden();
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang 1',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertForbidden();

        // Mahasiswa lain tidak dapat mengakses/mengunduh dokumen milik mahasiswa pertama
        Sanctum::actingAs($this->otherMhsUser);
        $this->get("/api/mahasiswa/sempro/{$semproId}/dokumen/{$docId}/download")->assertForbidden();
    }

    // =========================================================================
    // 3. ALUR LENGKAP ADMIN: VERIFIKASI -> REVISI -> JADWAL + PENGUJI -> LULUS + B-CHAT
    // =========================================================================

    public function test_06_alur_lengkap_revisi_verifikasi_penjadwalan_dan_arsip_bchat_lulus(): void
    {
        // 1. Mahasiswa mengajukan pendaftaran Sempro (9 dokumen)
        Sanctum::actingAs($this->mhsUser);
        $resSubmit = $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertCreated();
        $semproId = (int) $resSubmit->json('data.id_sempro');

        // Pendaftaran ganda aktif harus ditolak (409)
        $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertStatus(409);

        // 2. Admin menandai Proposal TERVERIFIKASI, namun Kartu Partisipasi PERLU_PERBAIKAN -> kembalikan revisi
        Sanctum::actingAs($this->adminUser);
        $verifyItems = [];
        foreach (SemproDokumen::requiredSlotKeys() as $slot) {
            $verifyItems[] = [
                'slot_kode'      => $slot,
                'status_dokumen' => $slot === SemproDokumen::SLOT_KARTU_PARTISIPASI
                    ? SemproDokumen::STATUS_PERLU_PERBAIKAN
                    : SemproDokumen::STATUS_TERVERIFIKASI,
                'catatan_admin'  => $slot === SemproDokumen::SLOT_KARTU_PARTISIPASI
                    ? 'Tanda tangan Kaprodi belum terlihat jelas.'
                    : null,
            ];
        }
        $this->patchJson("/api/admin/sempro/{$semproId}/verifikasi-dokumen", ['items' => $verifyItems])
            ->assertOk();

        // Admin tidak dapat menjadwalkan sebelum seluruh 9 dokumen berstatus TERVERIFIKASI
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '10:00 WIB',
            'ruangan'        => 'Ruang Sidang Utama',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertStatus(422);

        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'          => 'MINTA_REVISI',
            'catatan_admin' => 'Harap unggah ulang Kartu Partisipasi yang sudah ditandatangani Kaprodi.',
        ])->assertOk()->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_REVISI_BERKAS);

        // 3. Mahasiswa mengirim revisi untuk slot yang diminta perbaikan
        Sanctum::actingAs($this->mhsUser);
        $oldCard = SemproDokumen::where('sempro_id', $semproId)
            ->where('slot_kode', SemproDokumen::SLOT_KARTU_PARTISIPASI)
            ->where('is_terkini', true)
            ->firstOrFail();

        $resRevisi = $this->postJson("/api/mahasiswa/sempro/{$semproId}/revisi", [
            'catatan_mahasiswa'             => 'Kartu partisipasi sudah di-scan ulang.',
            'file_kartu_partisipasi_sempro' => $this->fakePdf('kartu_revisi.pdf'),
        ])->assertOk()->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_MENUNGGU_VERIFIKASI);

        // Versi lama tetap tersimpan & is_terkini = false, versi baru = 2 & induk = id versi lama
        $this->assertFalse((bool) $oldCard->fresh()->is_terkini);
        Storage::disk('local')->assertExists($oldCard->file_path);
        $newCard = SemproDokumen::where('sempro_id', $semproId)
            ->where('slot_kode', SemproDokumen::SLOT_KARTU_PARTISIPASI)
            ->where('is_terkini', true)
            ->firstOrFail();
        $this->assertSame(2, $newCard->versi_ke);
        $this->assertSame($oldCard->id, $newCard->induk_dokumen_id);
        $this->assertCount(9, $resRevisi->json('data.dokumen_terkini'));

        // 4. Admin memverifikasi dokumen revisi & menjadwalkan (duplikat penguji harus ditolak!)
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sempro/{$semproId}/verifikasi-dokumen", [
            'items' => [
                [
                    'slot_kode'      => SemproDokumen::SLOT_KARTU_PARTISIPASI,
                    'status_dokumen' => SemproDokumen::STATUS_TERVERIFIKASI,
                ],
            ],
        ])->assertOk();

        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '10:00 WIB',
            'ruangan'        => 'Ruang Sidang 2',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji1->id_dosen, // duplikat
        ])->assertStatus(422)->assertJsonValidationErrors(['penguji_2_id']);

        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '10:00 WIB',
            'ruangan'        => 'Ruang Sidang 2',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_TERJADWAL)
            ->assertJsonPath('data.ruangan', 'Ruang Sidang 2');

        $this->assertSame(2, PengujiSempro::where('id_sempro', $semproId)->count());

        // 5. Pelaksanaan Sempro lengkap (Penilaian semua penilai, Notulen, Finalisasi BA Penguji 1) -> Admin mengesahkan lulus
        $this->completePelaksanaanSemproViaApi($semproId);

        $this->patchJson("/api/admin/sempro/{$semproId}/hasil", [
            'status_sempro' => 'lulus',
            'catatan_admin' => 'Lulus dengan revisi minor.',
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_SELESAI)
            ->assertJsonPath('data.status_sempro', 'lulus');

        $this->assertSame('ARCHIVED_READONLY', $this->proposalRoom->fresh()->status);
        $this->assertSame('AKTIF', $this->penugasanProposal->fresh()->status_penugasan);

        // 6. Verifikasi riwayat audit sempro_logs lengkap tercatat
        $tindakanList = SemproLog::where('sempro_id', $semproId)->orderBy('id')->pluck('tindakan')->all();
        $this->assertSame([
            'SUBMIT_AWAL',
            'VERIFIKASI_DOKUMEN',
            'MINTA_REVISI',
            'SUBMIT_REVISI',
            'VERIFIKASI_DOKUMEN',
            'SETUJUI_DAN_JADWALKAN',
            'SIMPAN_PENILAIAN',
            'SIMPAN_PENILAIAN',
            'SIMPAN_PENILAIAN',
            'SIMPAN_NOTULEN',
            'FINALISASI_BERITA_ACARA',
            'PERBARUI_HASIL',
        ], $tindakanList);
    }

    private function completePelaksanaanSemproViaApi(int $semproId): void
    {
        $baseScore = [
            'a1_kualitas_topik'           => 85,
            'a2_kedalaman_materi'         => 85,
            'a3_metodologi'               => 85,
            'a4_teknik_penulisan'         => 85,
            'a5_bahasa'                   => 85,
            'a6_kualitas_referensi'       => 85,
            'b1_penguasaan_materi'        => 85,
            'b2_penyajian'                => 85,
            'b3_kemampuan_mempertahankan' => 85,
            'b4_sikap'                    => 85,
        ];

        Sanctum::actingAs($this->penguji1->user);
        $this->putJson("/api/dosen/sempro/{$semproId}/penilaian", $baseScore)->assertOk();

        Sanctum::actingAs($this->penguji2->user);
        $this->putJson("/api/dosen/sempro/{$semproId}/penilaian", $baseScore)->assertOk();

        Sanctum::actingAs($this->pembimbing1->user);
        $this->putJson("/api/dosen/sempro/{$semproId}/penilaian", array_merge($baseScore, [
            'c1_proses_pembimbingan' => 90,
        ]))->assertOk();

        Sanctum::actingAs($this->penguji1->user);
        $this->putJson("/api/dosen/sempro/{$semproId}/notulen", [
            'notulen_penguji_1' => 'Perjelas rumusan masalah pada BAB I.',
            'notulen_penguji_2' => 'Lengkapi referensi jurnal 5 tahun terakhir.',
        ])->assertOk();

        $this->postJson("/api/dosen/sempro/{$semproId}/berita-acara/finalisasi", [
            'lokasi_sidang' => 'Ruang Sidang 2',
        ])->assertOk();

        Sanctum::actingAs($this->adminUser);
    }

    // =========================================================================
    // 4. VALIDASI KONFLIK PEMBIMBING PROPOSAL VS PENGUJI (SEMPRO-12)
    // =========================================================================

    private function createVerifiedSemproReadyForScheduling(): int
    {
        Sanctum::actingAs($this->mhsUser);
        $resSubmit = $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertCreated();
        $semproId = (int) $resSubmit->json('data.id_sempro');

        Sanctum::actingAs($this->adminUser);
        $verifyItems = array_map(
            fn (string $slot) => [
                'slot_kode'      => $slot,
                'status_dokumen' => SemproDokumen::STATUS_TERVERIFIKASI,
            ],
            SemproDokumen::requiredSlotKeys()
        );

        $this->patchJson("/api/admin/sempro/{$semproId}/verifikasi-dokumen", ['items' => $verifyItems])
            ->assertOk();

        return $semproId;
    }

    public function test_07_admin_tidak_dapat_menetapkan_pembimbing_proposal_aktif_sebagai_penguji_1_atau_2(): void
    {
        $semproId = $this->createVerifiedSemproReadyForScheduling();

        // 1. Pembimbing proposal aktif sebagai Penguji 1 -> ditolak 422
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->pembimbing1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertStatus(422);

        $this->assertSame(0, PengujiSempro::where('id_sempro', $semproId)->count());
        $this->assertSame(Sempro::STATUS_MENUNGGU_VERIFIKASI, Sempro::findOrFail($semproId)->status_pendaftaran);

        // 2. Pembimbing proposal aktif sebagai Penguji 2 -> ditolak 422
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->pembimbing1->id_dosen,
        ])->assertStatus(422);

        $this->assertSame(0, PengujiSempro::where('id_sempro', $semproId)->count());

        // 3. Penguji 1 dan Penguji 2 sama -> ditolak 422
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji1->id_dosen,
        ])->assertStatus(422)->assertJsonValidationErrors(['penguji_2_id']);

        // 4. Dua penguji berbeda yang bukan pembimbing proposal aktif -> diterima 200
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_TERJADWAL);

        $this->assertSame(2, PengujiSempro::where('id_sempro', $semproId)->count());
    }

    public function test_08_penjadwalan_gagal_aman_bila_data_pembimbing_aktif_tidak_dapat_diverifikasi(): void
    {
        $semproId = $this->createVerifiedSemproReadyForScheduling();

        // Simulasikan relasi dosen pada penugasan pembimbing AKTIF rusak / orphan (tidak ada record dosen)
        PenugasanPembimbing::where('id', $this->penugasanProposal->id)
            ->update(['dosen_id' => 999999]);

        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertStatus(422);

        $this->assertSame(0, PengujiSempro::where('id_sempro', $semproId)->count());
        $this->assertSame(Sempro::STATUS_MENUNGGU_VERIFIKASI, Sempro::findOrFail($semproId)->status_pendaftaran);
    }

    public function test_09_validasi_hanya_menggunakan_pembimbing_proposal_berstatus_aktif(): void
    {
        $semproId = $this->createVerifiedSemproReadyForScheduling();
        $newPembimbing = $this->createDosen('DSN004', 'Dr. Pembimbing Baru Aktif');

        // Skenario A: Seluruh pembimbing proposal tidak aktif -> penjadwalan ditolak oleh assertAcademicEligibility
        $this->penugasanProposal->update([
            'status_penugasan' => 'DIGANTI',
            'tanggal_selesai'  => now()->toDateString(),
        ]);

        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertStatus(422);

        // Skenario B: Pembimbing lama DIGANTI, pembimbing baru AKTIF -> pembimbing baru ditolak sebagai penguji,
        // sedangkan dosen yang sudah DIGANTI diperbolehkan menjadi penguji bersama dosen independen lain.
        $newPenugasan = PenugasanPembimbing::create([
            'skripsi_id'       => $this->skripsi->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $newPembimbing->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);

        // Detail Admin hanya mengembalikan pembimbing AKTIF
        $this->getJson("/api/admin/sempro/{$semproId}")
            ->assertOk()
            ->assertJsonCount(1, 'data.pembimbing_proposal')
            ->assertJsonPath('data.pembimbing_proposal.0.dosen_id', $newPembimbing->id_dosen);

        // Pembimbing baru AKTIF ditolak sebagai Penguji 1
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $newPembimbing->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertStatus(422);

        // Eks pembimbing (DIGANTI) + Penguji 2 berbeda dari pembimbing baru AKTIF -> diterima 200
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => now()->addDays(7)->toDateString(),
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->pembimbing1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_TERJADWAL);

        $this->assertNotNull($newPenugasan->id);
    }

    // =========================================================================
    // 5. KOREKSI JADWAL & PENGUJI PADA STATUS TERJADWAL (SEMPRO-13)
    // =========================================================================

    public function test_10_admin_dapat_mengoreksi_penguji_terjadwal_dengan_menjaga_jadwal_dokumen_bchat_dan_audit_log(): void
    {
        $semproId = $this->createVerifiedSemproReadyForScheduling();
        $penguji3 = $this->createDosen('DSN005', 'Dr. Penguji Tiga');
        $jadwalTanggal = now()->addDays(7)->toDateString();

        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => $jadwalTanggal,
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang Awal',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertOk();

        $docHashesBefore = SemproDokumen::where('sempro_id', $semproId)
            ->orderBy('id')
            ->pluck('file_hash_sha256')
            ->all();

        // Koreksi hanya penguji (tanpa mengirim ulang tanggal/waktu/ruangan) -> jadwal lama harus dipertahankan
        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'penguji_1_id'  => $this->penguji2->id_dosen,
            'penguji_2_id'  => $penguji3->id_dosen,
            'catatan_admin' => 'Rotasi penguji karena jadwal bentrok.',
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_TERJADWAL)
            ->assertJsonPath('data.tanggal_sempro', $jadwalTanggal)
            ->assertJsonPath('data.waktu_sempro', '09:00')
            ->assertJsonPath('data.ruangan', 'Ruang Sidang Awal');

        $examinersAfter = PengujiSempro::where('id_sempro', $semproId)
            ->orderBy('peran')
            ->pluck('id_dosen', 'peran')
            ->all();
        $this->assertSame([
            'penguji 1' => $this->penguji2->id_dosen,
            'penguji 2' => $penguji3->id_dosen,
        ], $examinersAfter);

        // Dokumen, B-CHAT room, dan hasil Sempro tetap utuh
        $this->assertSame($docHashesBefore, SemproDokumen::where('sempro_id', $semproId)->orderBy('id')->pluck('file_hash_sha256')->all());
        $this->assertSame(9, SemproDokumen::where('sempro_id', $semproId)->where('is_terkini', true)->count());
        $this->assertSame('ACTIVE', $this->proposalRoom->fresh()->status);
        $this->assertNull(Sempro::findOrFail($semproId)->selesai_at);

        // Audit log PERBARUI_JADWAL_DAN_PENGUJI tercatat beserta nilai sebelum/sesudah
        $log = SemproLog::where('sempro_id', $semproId)
            ->where('tindakan', 'PERBARUI_JADWAL_DAN_PENGUJI')
            ->latest('id')
            ->firstOrFail();
        $this->assertSame(Sempro::STATUS_TERJADWAL, $log->status_sebelum);
        $this->assertSame(Sempro::STATUS_TERJADWAL, $log->status_sesudah);
        $this->assertSame($this->penguji1->id_dosen, $log->metadata['sebelum']['penguji_1_id'] ?? null);
        $this->assertSame($penguji3->id_dosen, $log->metadata['sesudah']['penguji_2_id'] ?? null);
    }

    public function test_11_koreksi_jadwal_dan_penguji_menolak_konflik_penguji_non_admin_dan_status_selesai(): void
    {
        $semproId = $this->createVerifiedSemproReadyForScheduling();
        $jadwalTanggal = now()->addDays(7)->toDateString();

        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => $jadwalTanggal,
            'waktu_sempro'   => '09:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertOk();

        // 1. Pengguna non-Admin (mahasiswa & dosen) ditolak 403 dan data tidak berubah
        Sanctum::actingAs($this->mhsUser);
        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'penguji_1_id' => $this->penguji2->id_dosen,
            'penguji_2_id' => $this->penguji1->id_dosen,
        ])->assertForbidden();

        // 2. Pembimbing aktif sebagai Penguji 1 -> ditolak 422, penguji tidak berubah
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'penguji_1_id' => $this->pembimbing1->id_dosen,
            'penguji_2_id' => $this->penguji2->id_dosen,
        ])->assertStatus(422);

        // 3. Pembimbing aktif sebagai Penguji 2 -> ditolak 422
        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'penguji_1_id' => $this->penguji1->id_dosen,
            'penguji_2_id' => $this->pembimbing1->id_dosen,
        ])->assertStatus(422);

        // 4. Penguji 1 dan Penguji 2 sama -> ditolak 422
        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'penguji_1_id' => $this->penguji1->id_dosen,
            'penguji_2_id' => $this->penguji1->id_dosen,
        ])->assertStatus(422)->assertJsonValidationErrors(['penguji_2_id']);

        // Pastikan penguji & log koreksi tetap tidak berubah setelah seluruh kegagalan validasi di atas
        $this->assertSame([
            'penguji 1' => $this->penguji1->id_dosen,
            'penguji 2' => $this->penguji2->id_dosen,
        ], PengujiSempro::where('id_sempro', $semproId)->orderBy('peran')->pluck('id_dosen', 'peran')->all());
        $this->assertSame(0, SemproLog::where('sempro_id', $semproId)->where('tindakan', 'PERBARUI_JADWAL_DAN_PENGUJI')->count());

        // 5. Setelah status menjadi SELESAI, koreksi jadwal & penguji wajib ditolak 409
        $this->completePelaksanaanSemproViaApi($semproId);

        $this->patchJson("/api/admin/sempro/{$semproId}/hasil", [
            'status_sempro' => 'lulus',
            'catatan_admin' => 'Selesai ujian.',
        ])->assertOk()->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_SELESAI);

        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'penguji_1_id' => $this->penguji2->id_dosen,
            'penguji_2_id' => $this->penguji1->id_dosen,
        ])->assertStatus(409);
    }

    public function test_13_minta_revisi_menyimpan_status_dokumen_dan_menolak_jika_belum_ada_dokumen_revisi(): void
    {
        Sanctum::actingAs($this->mhsUser);
        $created = $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertCreated();
        $semproId = (int) $created->json('data.id_sempro');

        // 1. MINTA_REVISI tanpa ada dokumen PERLU_PERBAIKAN / DITOLAK harus ditolak 422
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'          => 'MINTA_REVISI',
            'catatan_admin' => 'Catatan revisi tanpa menandai dokumen.',
        ])->assertStatus(422);

        // 2. MINTA_REVISI sekaligus mengirim items pemeriksaan per dokumen -> seluruh status & catatan dokumen tersimpan atomik
        $mixedItems = [];
        foreach (SemproDokumen::requiredSlotKeys() as $slot) {
            if ($slot === SemproDokumen::SLOT_PROPOSAL) {
                $mixedItems[] = [
                    'slot_kode'      => $slot,
                    'status_dokumen' => SemproDokumen::STATUS_PERLU_PERBAIKAN,
                    'catatan_admin'  => 'Bab 1 perlu dirapikan.',
                ];
            } elseif ($slot === SemproDokumen::SLOT_KRS) {
                $mixedItems[] = [
                    'slot_kode'      => $slot,
                    'status_dokumen' => SemproDokumen::STATUS_DITOLAK,
                    'catatan_admin'  => 'KRS bukan semester berjalan.',
                ];
            } else {
                $mixedItems[] = [
                    'slot_kode'      => $slot,
                    'status_dokumen' => SemproDokumen::STATUS_TERVERIFIKASI,
                    'catatan_admin'  => null,
                ];
            }
        }

        $res = $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'          => 'MINTA_REVISI',
            'catatan_admin' => 'Perbaiki proposal dan unggah KRS terbaru.',
            'items'         => $mixedItems,
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_REVISI_BERKAS);

        $docs = collect($res->json('data.dokumen_terkini'))->keyBy('slot_kode');
        $this->assertSame(SemproDokumen::STATUS_PERLU_PERBAIKAN, $docs[SemproDokumen::SLOT_PROPOSAL]['status_dokumen']);
        $this->assertSame('Bab 1 perlu dirapikan.', $docs[SemproDokumen::SLOT_PROPOSAL]['catatan_admin']);
        $this->assertSame(SemproDokumen::STATUS_DITOLAK, $docs[SemproDokumen::SLOT_KRS]['status_dokumen']);
        $this->assertSame('KRS bukan semester berjalan.', $docs[SemproDokumen::SLOT_KRS]['catatan_admin']);
        $this->assertSame(SemproDokumen::STATUS_TERVERIFIKASI, $docs[SemproDokumen::SLOT_TRANSKRIP]['status_dokumen']);
    }

    public function test_14_pratinjau_docx_proposal_berhasil_untuk_pemilik_dan_admin_serta_terisolasi(): void
    {
        if (!class_exists(\ZipArchive::class)) {
            $this->markTestSkipped('Ekstensi ZipArchive tidak tersedia.');
        }

        $tmpDocx = tempnam(sys_get_temp_dir(), 'sempro_docx_');
        $zip = new \ZipArchive();
        $this->assertTrue($zip->open($tmpDocx, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) === true);
        $zip->addFromString('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
        $zip->addFromString('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
        $zip->addFromString('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>BAB I PENDAHULUAN</w:t></w:r></w:p><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Latar Belakang Masalah</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Kolom 1</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>');
        $zip->close();

        $docxUpload = new UploadedFile(
            $tmpDocx,
            'naskah_proposal.docx',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            null,
            true
        );

        $payload = $this->buildValidNineDocumentsPayload();
        unset($payload['jenis_ukbi_nheat'], $payload['jenis_opdik_orientasi_pkkmb']);
        $payload['file_proposal'] = $docxUpload;

        Sanctum::actingAs($this->mhsUser);
        $created = $this->postJson('/api/mahasiswa/sempro', $payload)->assertCreated();
        @unlink($tmpDocx);

        $semproId = (int) $created->json('data.id_sempro');
        $docs = collect($created->json('data.dokumen_terkini'))->keyBy('slot_kode');
        $proposalDocId = (int) $docs[SemproDokumen::SLOT_PROPOSAL]['id'];
        $transkripDocId = (int) $docs[SemproDokumen::SLOT_TRANSKRIP]['id'];

        // 1. Mahasiswa pemilik bisa pratinjau DOCX Proposal
        $this->getJson("/api/mahasiswa/sempro/{$semproId}/dokumen/{$proposalDocId}/preview")
            ->assertOk()
            ->assertJsonPath('data.file_ext', 'docx')
            ->assertJsonPath('data.blocks.0.type', 'heading')
            ->assertJsonPath('data.blocks.0.runs.0.text', 'BAB I PENDAHULUAN')
            ->assertJsonPath('data.blocks.1.runs.0.bold', true)
            ->assertJsonPath('data.blocks.2.type', 'table');

        // 2. Preview endpoint terstruktur menolak slot non-DOCX (PDF menggunakan inline=1)
        $this->getJson("/api/mahasiswa/sempro/{$semproId}/dokumen/{$transkripDocId}/preview")
            ->assertStatus(422);

        // 3. Mahasiswa lain dilarang akses pratinjau DOCX milik mahasiswa pertama
        Sanctum::actingAs($this->otherMhsUser);
        $this->getJson("/api/mahasiswa/sempro/{$semproId}/dokumen/{$proposalDocId}/preview")
            ->assertForbidden();

        // 4. Admin berwenang bisa pratinjau DOCX Proposal
        Sanctum::actingAs($this->adminUser);
        $this->getJson("/api/admin/sempro/{$semproId}/dokumen/{$proposalDocId}/preview")
            ->assertOk()
            ->assertJsonPath('data.blocks.0.runs.0.text', 'BAB I PENDAHULUAN');
    }

    public function test_15_admin_dapat_mencari_dan_memfilter_antrean_sempro_berdasarkan_prodi_dan_fakultas(): void
    {
        // Mahasiswa 1 (Fakultas Sains dan Teknologi / Informatika)
        Sanctum::actingAs($this->mhsUser);
        $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())->assertCreated();

        // Mahasiswa 2 (Fakultas Agama Islam / Pendidikan Agama Islam)
        $this->otherMhs->update([
            'prodi'    => 'Pendidikan Agama Islam',
            'fakultas' => 'Fakultas Agama Islam',
        ]);
        $skripsiFai = Skripsi::create([
            'id_mahasiswa' => $this->otherMhs->id_mahasiswa,
            'judul'        => 'Skripsi Pendidikan Agama Islam',
            'status_judul' => 'disetujui',
        ]);
        PenugasanPembimbing::create([
            'skripsi_id'       => $skripsiFai->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $this->pembimbing1->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);
        Sanctum::actingAs($this->otherMhsUser);
        $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())->assertCreated();

        Sanctum::actingAs($this->adminUser);

        // Filter fakultas
        $resFak = $this->getJson('/api/admin/sempro?fakultas=' . urlencode('Fakultas Agama Islam'))
            ->assertOk();
        $this->assertCount(1, $resFak->json('data.items'));
        $this->assertSame('Pendidikan Agama Islam', $resFak->json('data.items.0.skripsi.mahasiswa.prodi'));
        $this->assertIsArray($resFak->json('data.fakultas_prodi_options.Fakultas Sains dan Teknologi'));

        // Filter prodi
        $resProdi = $this->getJson('/api/admin/sempro?prodi=' . urlencode('Informatika'))
            ->assertOk();
        $this->assertCount(1, $resProdi->json('data.items'));
        $this->assertSame('Informatika', $resProdi->json('data.items.0.skripsi.mahasiswa.prodi'));

        // Pencarian bebas kata kunci prodi / fakultas
        $resSearch = $this->getJson('/api/admin/sempro?search=Agama')
            ->assertOk();
        $this->assertCount(1, $resSearch->json('data.items'));
        $this->assertSame('Fakultas Agama Islam', $resSearch->json('data.items.0.skripsi.mahasiswa.fakultas'));
    }

    public function test_16_admin_dapat_menyetujui_berkas_terpisah_lalu_menjadwalkan_nanti(): void
    {
        Sanctum::actingAs($this->mhsUser);
        $created = $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertCreated();
        $semproId = (int) $created->json('data.id_sempro');

        // 1. SETUJUI_BERKAS ditolak (422) jika ada dokumen yang belum terverifikasi
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi' => 'SETUJUI_BERKAS',
        ])->assertStatus(422);

        // 2. Verifikasi seluruh 9 dokumen dan setujui berkas tanpa mengisi jadwal maupun penguji
        $verifyItems = array_map(
            fn (string $slot) => [
                'slot_kode'      => $slot,
                'status_dokumen' => SemproDokumen::STATUS_TERVERIFIKASI,
            ],
            SemproDokumen::requiredSlotKeys()
        );

        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'          => 'SETUJUI_BERKAS',
            'catatan_admin' => 'Seluruh 9 dokumen lengkap. Siap dijadwalkan.',
            'items'         => $verifyItems,
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', 'BERKAS_DISETUJUI');

        // 3. Mahasiswa tidak boleh mengajukan pendaftaran duplikat saat status BERKAS_DISETUJUI
        Sanctum::actingAs($this->mhsUser);
        $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertStatus(409);

        // 4. Penjadwalan terpisah gagal (422) jika jadwal/ruang belum lengkap atau memilih pembimbing aktif
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'penguji_1_id' => $this->penguji1->id_dosen,
            'penguji_2_id' => $this->penguji2->id_dosen,
        ])->assertStatus(422);

        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'tanggal_sempro' => '2027-01-15',
            'waktu_sempro'   => '10:00',
            'ruangan'        => 'Ruang Sidang B',
            'penguji_1_id'   => $this->pembimbing1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertStatus(422);

        // 5. Penjadwalan terpisah berhasil (BERKAS_DISETUJUI -> TERJADWAL) dengan 2 penguji independen
        $scheduled = $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'tanggal_sempro' => '2027-01-15',
            'waktu_sempro'   => '10:00',
            'ruangan'        => 'Ruang Sidang B',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
            'catatan_admin'  => 'Dijadwalkan terpisah setelah verifikasi berkas.',
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', 'TERJADWAL')
            ->assertJsonPath('data.ruangan', 'Ruang Sidang B');

        $this->assertCount(2, $scheduled->json('data.penguji_sempro'));
        $this->assertDatabaseHas('sempro_logs', [
            'sempro_id'      => $semproId,
            'tindakan'       => 'SETUJUI_BERKAS',
            'status_sebelum' => 'MENUNGGU_VERIFIKASI',
            'status_sesudah' => 'BERKAS_DISETUJUI',
        ]);
        $this->assertDatabaseHas('sempro_logs', [
            'sempro_id'      => $semproId,
            'tindakan'       => 'JADWALKAN_SEMPRO',
            'status_sebelum' => 'BERKAS_DISETUJUI',
            'status_sesudah' => 'TERJADWAL',
        ]);

        // 6. Tidak dapat menjalankan SETUJUI_BERKAS lagi setelah berstatus TERJADWAL (409)
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi' => 'SETUJUI_BERKAS',
        ])->assertStatus(409);
    }

    public function test_17_revisi_menghapus_catatan_admin_lama_dan_seluruh_alur_sempro_memicu_notifikasi(): void
    {
        // 1. Mahasiswa submit pendaftaran awal -> Admin mendapat notifikasi sistem & broadcast
        Sanctum::actingAs($this->mhsUser);
        $created = $this->postJson('/api/mahasiswa/sempro', $this->buildValidNineDocumentsPayload())
            ->assertCreated();
        $semproId = (int) $created->json('data.id_sempro');

        $adminNotifSubmit = $this->adminUser->fresh()->notifications()->get();
        $this->assertCount(1, $adminNotifSubmit);
        $this->assertSame('sempro', $adminNotifSubmit->first()->data['event_type']);
        $this->assertSame('/dashboardadmin/manajemen_sempro', $adminNotifSubmit->first()->data['url']);

        // 2. Admin minta revisi dengan catatan -> Mahasiswa mendapat notifikasi sistem
        Sanctum::actingAs($this->adminUser);
        $items = array_map(
            fn (string $slot) => [
                'slot_kode'      => $slot,
                'status_dokumen' => $slot === SemproDokumen::SLOT_KRS
                    ? SemproDokumen::STATUS_DITOLAK
                    : SemproDokumen::STATUS_TERVERIFIKASI,
                'catatan_admin'  => $slot === SemproDokumen::SLOT_KRS ? 'Unggah ulang KRS terbaru.' : null,
            ],
            SemproDokumen::requiredSlotKeys()
        );
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'          => 'MINTA_REVISI',
            'catatan_admin' => 'revisi ulang',
            'items'         => $items,
        ])
            ->assertOk()
            ->assertJsonPath('data.catatan_admin', 'revisi ulang');

        $mhsNotifRevisi = $this->mhsUser->fresh()->notifications()->latest('created_at')->first();
        $this->assertNotNull($mhsNotifRevisi);
        $this->assertSame('Berkas Sempro Perlu Revisi', $mhsNotifRevisi->data['title']);
        $this->assertSame('/dashboardmahasiswa/sempro', $mhsNotifRevisi->data['url']);

        // 3. Mahasiswa submit berkas revisi -> catatan_admin revisi sebelumnya terhapus (null) & Admin dinotifikasi
        Sanctum::actingAs($this->mhsUser);
        $afterRevision = $this->postJson("/api/mahasiswa/sempro/{$semproId}/revisi", [
            'file_krs_terakhir' => $this->fakePdf('krs_perbaikan.pdf'),
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_MENUNGGU_VERIFIKASI);

        $this->assertNull($afterRevision->json('data.catatan_admin'));
        $this->assertSame(2, $this->adminUser->fresh()->notifications()->count());

        // 4. Admin verifikasi ulang & setujui berkas tanpa catatan -> catatan_admin tetap null & Mahasiswa dinotifikasi
        Sanctum::actingAs($this->adminUser);
        $verifyAll = array_map(
            fn (string $slot) => [
                'slot_kode'      => $slot,
                'status_dokumen' => SemproDokumen::STATUS_TERVERIFIKASI,
            ],
            SemproDokumen::requiredSlotKeys()
        );
        $approvedDocs = $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'  => 'SETUJUI_BERKAS',
            'items' => $verifyAll,
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_BERKAS_DISETUJUI);
        $this->assertNull($approvedDocs->json('data.catatan_admin'));

        $this->assertTrue(
            $this->mhsUser->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['title'] ?? '') === 'Berkas Sempro Disetujui')
        );

        // 5. Admin jadwalkan & tetapkan Penguji 1 + Penguji 2 -> Mahasiswa, Penguji 1, Penguji 2, dan Pembimbing Proposal dinotifikasi
        $scheduled = $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'tanggal_sempro' => '2026-12-25',
            'waktu_sempro'   => '13:00',
            'ruangan'        => 'Ruang Sidang 1',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])
            ->assertOk()
            ->assertJsonPath('data.status_pendaftaran', Sempro::STATUS_TERJADWAL);

        $this->assertNull($scheduled->json('data.catatan_admin'));

        $this->assertTrue(
            $this->mhsUser->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['title'] ?? '') === 'Jadwal Seminar Proposal Ditetapkan')
        );
        $this->assertTrue(
            $this->penguji1->user->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['url'] ?? '') === '/dashboarddosen/penguji'
                    && ($n->data['title'] ?? '') === 'Penugasan Penguji Seminar Proposal')
        );
        $this->assertTrue(
            $this->penguji2->user->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['url'] ?? '') === '/dashboarddosen/penguji'
                    && ($n->data['title'] ?? '') === 'Penugasan Penguji Seminar Proposal')
        );
        $this->assertTrue(
            $this->pembimbing1->user->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['url'] ?? '') === '/dashboarddosen/pembimbing_skripsi'
                    && ($n->data['title'] ?? '') === 'Jadwal Sempro Mahasiswa Bimbingan')
        );

        // 6. Admin perbarui jadwal & hasil akhir -> seluruh notifikasi broadcast juga terkirim
        $this->patchJson("/api/admin/sempro/{$semproId}/jadwal-penguji", [
            'tanggal_sempro' => '2026-12-26',
            'waktu_sempro'   => '14:00',
            'ruangan'        => 'Ruang Sidang 2',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertOk();

        $this->completePelaksanaanSemproViaApi($semproId);

        $this->patchJson("/api/admin/sempro/{$semproId}/hasil", [
            'status_sempro' => 'lulus',
            'catatan_admin' => 'Lulus Sempro.',
        ])->assertOk();

        $this->assertTrue(
            $this->mhsUser->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['title'] ?? '') === 'Lulus Seminar Proposal')
        );
        $this->assertTrue(
            $this->pembimbing1->user->fresh()->notifications()->get()
                ->contains(fn ($n) => ($n->data['title'] ?? '') === 'Hasil Sempro Mahasiswa Bimbingan')
        );

        Event::assertDispatched(AcademicNotificationBroadcasted::class);
        $this->assertGreaterThan(0, DatabaseNotification::count());
    }

    public function test_18_dosen_penguji_dan_pembimbing_dapat_melihat_jadwal_dan_akses_proposal_terotorisasi(): void
    {
        $semproId = $this->createVerifiedSemproReadyForScheduling();
        $dosenLain = $this->createDosen('DSN999', 'Dr. Dosen Tidak Terkait');

        // Mahasiswa tidak diizinkan mengakses endpoint jadwal dosen (403)
        Sanctum::actingAs($this->mhsUser);
        $this->getJson('/api/dosen/jadwal-sidang')->assertStatus(403);

        // Sebelum dijadwalkan (status MENUNGGU_VERIFIKASI), Penguji belum punya agenda & tidak boleh akses proposal (403)
        Sanctum::actingAs($this->penguji1->user);
        $this->getJson('/api/dosen/sempro/' . $semproId . '/proposal/download')->assertStatus(403);

        // Jadwalkan & tetapkan Penguji 1 + Penguji 2
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sempro/{$semproId}/keputusan", [
            'aksi'           => 'SETUJUI_DAN_JADWALKAN',
            'tanggal_sempro' => '2027-01-20',
            'waktu_sempro'   => '10:00',
            'ruangan'        => 'Ruang Sidang A',
            'penguji_1_id'   => $this->penguji1->id_dosen,
            'penguji_2_id'   => $this->penguji2->id_dosen,
        ])->assertOk();

        // 1. Penguji 1 melihat sempro di sempro_penguji dan dapat mengunduh proposal (200)
        Sanctum::actingAs($this->penguji1->user);
        $resPenguji = $this->getJson('/api/dosen/jadwal-sidang')->assertOk();
        $this->assertCount(1, $resPenguji->json('data.sempro_penguji'));
        $this->assertSame('Penguji 1', $resPenguji->json('data.sempro_penguji.0.peran_saya'));
        $this->assertSame('Ruang Sidang A', $resPenguji->json('data.sempro_penguji.0.ruangan'));
        $this->assertCount(0, $resPenguji->json('data.sempro_bimbingan'));
        $this->get("/api/dosen/sempro/{$semproId}/proposal/download?inline=1")->assertOk();

        // 2. Pembimbing Proposal aktif melihat jadwal di sempro_bimbingan & daftar bimbingan_aktif + akses proposal
        Sanctum::actingAs($this->pembimbing1->user);
        $resPembimbing = $this->getJson('/api/dosen/jadwal-sidang')->assertOk();
        $this->assertCount(0, $resPembimbing->json('data.sempro_penguji'));
        $this->assertCount(1, $resPembimbing->json('data.sempro_bimbingan'));
        $this->assertSame('Pembimbing 1 (Proposal)', $resPembimbing->json('data.sempro_bimbingan.0.peran_saya'));
        $this->assertCount(1, $resPembimbing->json('data.bimbingan_aktif'));
        $this->get("/api/dosen/sempro/{$semproId}/proposal/download")->assertOk();

        // Endpoint resource /api/sempro untuk pembimbing aktif juga mengenali penugasanPembimbingAktif
        $resLegacySempro = $this->getJson('/api/sempro')->assertOk();
        $this->assertCount(1, $resLegacySempro->json());

        // 3. Dosen tidak terkait tidak melihat jadwal dan ditolak akses proposalnya (403)
        Sanctum::actingAs($dosenLain->user);
        $resOther = $this->getJson('/api/dosen/jadwal-sidang')->assertOk();
        $this->assertCount(0, $resOther->json('data.sempro_penguji'));
        $this->assertCount(0, $resOther->json('data.sempro_bimbingan'));
        $this->getJson("/api/dosen/sempro/{$semproId}/proposal/download")->assertStatus(403);
        $this->getJson("/api/dosen/sempro/{$semproId}/proposal/preview")->assertStatus(403);
    }
}

