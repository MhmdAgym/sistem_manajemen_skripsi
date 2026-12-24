<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Constants\AcademicConstant;
use App\Models\Admin;
use App\Models\BchatRoom;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Sempro;
use App\Models\Skripsi;
use App\Models\SkSkripsiDokumen;
use App\Models\UjianSkripsi;
use App\Models\User;
use App\Services\BchatRoomLifecycleService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Mockery;
use RuntimeException;
use Tests\TestCase;

/**
 * Pengujian terfokus integrasi BchatRoomLifecycleService pada SemproController dan UjianSkripsiController.
 */
class BchatAcademicMilestoneLifecycleFeatureTest extends TestCase
{
    use DatabaseTransactions;

    protected function setUp(): void
    {
        parent::setUp();

        $activeDb = DB::connection()->getDatabaseName();
        $this->assertEquals(
            'manajemen_skripsi_test',
            $activeDb,
            "GUARD GAGAL: Test hanya boleh berjalan di database disposable 'manajemen_skripsi_test', bukan [{$activeDb}]."
        );
    }

    private function buatAdmin(): User
    {
        $user = User::factory()->create([
            'role'        => 'admin',
            'nomor_induk' => 'ADM_' . uniqid(),
            'name'        => 'Admin Lifecycle Test',
        ]);

        Admin::create([
            'users_id'   => $user->id,
            'nama_admin' => 'Admin Lifecycle Test',
        ]);

        return $user;
    }

    private function buatMahasiswa(string $prodi = 'Informatika'): Mahasiswa
    {
        $nim = (string) random_int(2000000000, 2999999999);
        $user = User::factory()->create([
            'role'        => 'mahasiswa',
            'nomor_induk' => $nim,
            'name'        => 'Mahasiswa ' . $nim,
        ]);

        return Mahasiswa::create([
            'user_id'        => $user->id,
            'NIM'            => $nim,
            'nama_mahasiswa' => 'Mahasiswa ' . $nim,
            'prodi'          => $prodi,
            'fakultas'       => AcademicConstant::getFakultasForProdi($prodi) ?? 'Fakultas Sains dan Teknologi',
        ]);
    }

    private function buatDosen(): Dosen
    {
        $nidn = (string) random_int(1000000000, 1999999999);
        $user = User::factory()->create([
            'role'        => 'dosen',
            'nomor_induk' => $nidn,
            'name'        => 'Dosen ' . $nidn,
        ]);

        return Dosen::create([
            'user_id'    => $user->id,
            'NIDN'       => $nidn,
            'nama_dosen' => 'Dosen ' . $nidn,
        ]);
    }

    private function buatSkripsiDenganRooms(array $tahapList = ['proposal', 'skripsi']): array
    {
        $mahasiswa = $this->buatMahasiswa();
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mahasiswa->id_mahasiswa,
            'judul'        => 'Sistem Bimbingan E2EE Lifecycle ' . Str::random(6),
            'status_judul' => 'disetujui',
        ]);

        $rooms = [];
        $penugasanList = [];

        foreach ($tahapList as $tahap) {
            $dosen = $this->buatDosen();
            $skDokumenId = null;

            if ($tahap === 'skripsi') {
                $skDokumen = SkSkripsiDokumen::create([
                    'skripsi_id'        => $skripsi->id_skripsi,
                    'mahasiswa_id'      => $mahasiswa->id_mahasiswa,
                    'versi_ke'          => 1,
                    'is_terkini'        => true,
                    'nomor_sk'          => 'SK/LC/' . Str::upper(Str::random(6)),
                    'tanggal_sk'        => now()->subDays(6)->toDateString(),
                    'file_path'         => 'sk_dokumen/' . Str::uuid() . '.pdf',
                    'file_hash_sha256'  => hash('sha256', Str::random(16)),
                    'file_size_bytes'   => 102400,
                    'status_dokumen'    => 'TERVERIFIKASI',
                    'diperiksa_at'      => now()->subDays(5),
                    'dosen_1_usulan_id' => $dosen->id_dosen,
                    'dosen_2_usulan_id' => null,
                ]);
                $skDokumenId = $skDokumen->id;
            }

            $penugasan = PenugasanPembimbing::create([
                'skripsi_id'       => $skripsi->id_skripsi,
                'tahap'            => $tahap,
                'pembimbing_ke'    => 1,
                'dosen_id'         => $dosen->id_dosen,
                'sk_dokumen_id'    => $skDokumenId,
                'status_penugasan' => 'AKTIF',
                'tanggal_mulai'    => now()->subDays(5)->toDateString(),
            ]);

            $room = BchatRoom::create([
                'room_uuid'               => (string) Str::uuid(),
                'penugasan_pembimbing_id' => $penugasan->id,
                'tahap'                   => $tahap,
                'pembimbing_ke'           => 1,
                'current_sequence'        => 1,
                'status'                  => 'ACTIVE',
                'current_epoch'           => 1,
                'group_id_hash'           => hash('sha256', (string) Str::uuid()),
            ]);

            $penugasanList[$tahap] = $penugasan;
            $rooms[$tahap] = $room;
        }

        return compact('mahasiswa', 'skripsi', 'penugasanList', 'rooms');
    }

    public function test_01_kelulusan_sempro_memicu_arsip_room_proposal_dengan_alasan_sempro_lulus(): void
    {
        $admin = $this->buatAdmin();
        $ctxStore = $this->buatSkripsiDenganRooms(['proposal', 'skripsi']);
        $ctxUpdate = $this->buatSkripsiDenganRooms(['proposal', 'skripsi']);

        $semproPending = Sempro::create([
            'id_skripsi'     => $ctxUpdate['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->toDateString(),
            'status_sempro'  => 'tidak lulus',
        ]);

        // Verifikasi argumen pemanggilan service melalui partial spy pada store & update
        $spy = Mockery::mock(BchatRoomLifecycleService::class)->makePartial();
        $spy->shouldReceive('archiveRoomsForAcademicMilestone')
            ->once()
            ->with($ctxStore['skripsi']->id_skripsi, 'proposal', 'SEMPRO_LULUS')
            ->passthru();
        $spy->shouldReceive('archiveRoomsForAcademicMilestone')
            ->once()
            ->with($ctxUpdate['skripsi']->id_skripsi, 'proposal', 'SEMPRO_LULUS')
            ->passthru();
        $this->app->instance(BchatRoomLifecycleService::class, $spy);

        Sanctum::actingAs($admin);

        // 1. Store Sempro langsung lulus
        $this->postJson('/api/sempro', [
            'id_skripsi'     => $ctxStore['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->toDateString(),
            'status_sempro'  => 'lulus',
        ])->assertCreated();

        // 2. Update Sempro menjadi lulus
        $this->putJson("/api/sempro/{$semproPending->id_sempro}", [
            'status_sempro' => 'lulus',
        ])->assertOk();

        // Room proposal terarsip, penugasan tetap AKTIF, dan room skripsi tidak ikut terarsip
        $this->assertSame('ARCHIVED_READONLY', $ctxStore['rooms']['proposal']->fresh()->status);
        $this->assertSame('ACTIVE', $ctxStore['rooms']['skripsi']->fresh()->status);
        $this->assertSame('AKTIF', $ctxStore['penugasanList']['proposal']->fresh()->status_penugasan);

        $this->assertSame('ARCHIVED_READONLY', $ctxUpdate['rooms']['proposal']->fresh()->status);
        $this->assertSame('ACTIVE', $ctxUpdate['rooms']['skripsi']->fresh()->status);
        $this->assertSame('AKTIF', $ctxUpdate['penugasanList']['proposal']->fresh()->status_penugasan);
    }

    public function test_02_sempro_selain_lulus_tidak_memicu_arsip_proposal_dan_tidak_membuka_ulang_arsip(): void
    {
        $admin = $this->buatAdmin();
        $ctxTidakLulus = $this->buatSkripsiDenganRooms(['proposal']);
        $ctxRevert = $this->buatSkripsiDenganRooms(['proposal']);

        $ctxRevert['rooms']['proposal']->update(['status' => 'ARCHIVED_READONLY']);
        $semproSudahLulus = Sempro::create([
            'id_skripsi'     => $ctxRevert['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->toDateString(),
            'status_sempro'  => 'lulus',
        ]);

        $spy = Mockery::mock(BchatRoomLifecycleService::class);
        $spy->shouldNotReceive('archiveRoomsForAcademicMilestone');
        $this->app->instance(BchatRoomLifecycleService::class, $spy);

        Sanctum::actingAs($admin);

        // 1. Store tidak lulus -> tidak mengarsipkan room ACTIVE
        $this->postJson('/api/sempro', [
            'id_skripsi'     => $ctxTidakLulus['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->toDateString(),
            'status_sempro'  => 'tidak lulus',
        ])->assertCreated();

        // 2. Update lulus -> tidak lulus -> tidak memanggil arsip dan tidak membuka kembali arsip lama
        $this->putJson("/api/sempro/{$semproSudahLulus->id_sempro}", [
            'status_sempro' => 'tidak lulus',
        ])->assertOk();

        $this->assertSame('ACTIVE', $ctxTidakLulus['rooms']['proposal']->fresh()->status);
        $this->assertSame('ARCHIVED_READONLY', $ctxRevert['rooms']['proposal']->fresh()->status);
    }

    public function test_03_kelulusan_ujian_skripsi_memicu_arsip_room_skripsi_dengan_alasan_ujian_skripsi_lulus(): void
    {
        $admin = $this->buatAdmin();
        $ctxStore = $this->buatSkripsiDenganRooms(['proposal', 'skripsi']);
        $ctxUpdate = $this->buatSkripsiDenganRooms(['proposal', 'skripsi']);

        $ctxStore['rooms']['proposal']->update(['status' => 'ARCHIVED_READONLY']);
        $ctxUpdate['rooms']['proposal']->update(['status' => 'ARCHIVED_READONLY']);

        $semproStore = Sempro::create([
            'id_skripsi'     => $ctxStore['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->subDays(14)->toDateString(),
            'status_sempro'  => 'lulus',
        ]);

        $semproUpdate = Sempro::create([
            'id_skripsi'     => $ctxUpdate['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->subDays(14)->toDateString(),
            'status_sempro'  => 'lulus',
        ]);

        $ujianPending = UjianSkripsi::create([
            'id_sempro'     => $semproUpdate->id_sempro,
            'tanggal_ujian' => now()->toDateString(),
            'status_ujian'  => 'tidak lulus',
        ]);

        $spy = Mockery::mock(BchatRoomLifecycleService::class)->makePartial();
        $spy->shouldReceive('archiveRoomsForAcademicMilestone')
            ->once()
            ->with($ctxStore['skripsi']->id_skripsi, 'skripsi', 'UJIAN_SKRIPSI_LULUS')
            ->passthru();
        $spy->shouldReceive('archiveRoomsForAcademicMilestone')
            ->once()
            ->with($ctxUpdate['skripsi']->id_skripsi, 'skripsi', 'UJIAN_SKRIPSI_LULUS')
            ->passthru();
        $this->app->instance(BchatRoomLifecycleService::class, $spy);

        Sanctum::actingAs($admin);

        // 1. Store Ujian Skripsi langsung lulus
        $this->postJson('/api/ujian-skripsi', [
            'id_sempro'     => $semproStore->id_sempro,
            'tanggal_ujian' => now()->toDateString(),
            'status_ujian'  => 'lulus',
        ])->assertCreated();

        // 2. Update Ujian Skripsi menjadi lulus
        $this->putJson("/api/ujian-skripsi/{$ujianPending->id_ujian_skripsi}", [
            'status_ujian' => 'lulus',
        ])->assertOk();

        $this->assertSame('ARCHIVED_READONLY', $ctxStore['rooms']['skripsi']->fresh()->status);
        $this->assertSame('AKTIF', $ctxStore['penugasanList']['skripsi']->fresh()->status_penugasan);

        $this->assertSame('ARCHIVED_READONLY', $ctxUpdate['rooms']['skripsi']->fresh()->status);
        $this->assertSame('AKTIF', $ctxUpdate['penugasanList']['skripsi']->fresh()->status_penugasan);
    }

    public function test_04_ujian_skripsi_selain_lulus_tidak_memicu_arsip_room_skripsi(): void
    {
        $admin = $this->buatAdmin();
        $ctxTidakLulus = $this->buatSkripsiDenganRooms(['skripsi']);
        $ctxRevert = $this->buatSkripsiDenganRooms(['skripsi']);

        $semproTidakLulus = Sempro::create([
            'id_skripsi'     => $ctxTidakLulus['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->subDays(10)->toDateString(),
            'status_sempro'  => 'lulus',
        ]);

        $ctxRevert['rooms']['skripsi']->update(['status' => 'ARCHIVED_READONLY']);
        $semproRevert = Sempro::create([
            'id_skripsi'     => $ctxRevert['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->subDays(10)->toDateString(),
            'status_sempro'  => 'lulus',
        ]);
        $ujianSudahLulus = UjianSkripsi::create([
            'id_sempro'     => $semproRevert->id_sempro,
            'tanggal_ujian' => now()->toDateString(),
            'status_ujian'  => 'lulus',
        ]);

        $spy = Mockery::mock(BchatRoomLifecycleService::class);
        $spy->shouldNotReceive('archiveRoomsForAcademicMilestone');
        $this->app->instance(BchatRoomLifecycleService::class, $spy);

        Sanctum::actingAs($admin);

        // 1. Store tidak lulus
        $this->postJson('/api/ujian-skripsi', [
            'id_sempro'     => $semproTidakLulus->id_sempro,
            'tanggal_ujian' => now()->toDateString(),
            'status_ujian'  => 'tidak lulus',
        ])->assertCreated();

        // 2. Update lulus -> tidak lulus
        $this->putJson("/api/ujian-skripsi/{$ujianSudahLulus->id_ujian_skripsi}", [
            'status_ujian' => 'tidak lulus',
        ])->assertOk();

        $this->assertSame('ACTIVE', $ctxTidakLulus['rooms']['skripsi']->fresh()->status);
        $this->assertSame('ARCHIVED_READONLY', $ctxRevert['rooms']['skripsi']->fresh()->status);
    }

    public function test_05_kegagalan_lifecycle_membatalkan_transaksi_sempro_dan_ujian_skripsi_secara_atomik(): void
    {
        $admin = $this->buatAdmin();

        $ctxSemproStore = $this->buatSkripsiDenganRooms(['proposal']);
        $ctxSemproUpdate = $this->buatSkripsiDenganRooms(['proposal']);
        $semproAwal = Sempro::create([
            'id_skripsi'     => $ctxSemproUpdate['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->toDateString(),
            'status_sempro'  => 'tidak lulus',
        ]);

        $ctxUjianStore = $this->buatSkripsiDenganRooms(['skripsi']);
        $semproUjianStore = Sempro::create([
            'id_skripsi'     => $ctxUjianStore['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->subDays(7)->toDateString(),
            'status_sempro'  => 'lulus',
        ]);

        $ctxUjianUpdate = $this->buatSkripsiDenganRooms(['skripsi']);
        $semproUjianUpdate = Sempro::create([
            'id_skripsi'     => $ctxUjianUpdate['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->subDays(7)->toDateString(),
            'status_sempro'  => 'lulus',
        ]);
        $ujianAwal = UjianSkripsi::create([
            'id_sempro'     => $semproUjianUpdate->id_sempro,
            'tanggal_ujian' => now()->toDateString(),
            'status_ujian'  => 'tidak lulus',
        ]);

        $failingLifecycle = Mockery::mock(BchatRoomLifecycleService::class);
        $failingLifecycle->shouldReceive('archiveRoomsForAcademicMilestone')
            ->times(4)
            ->andThrow(new RuntimeException('Simulasi kegagalan pengarsipan lifecycle B-CHAT.'));
        $this->app->instance(BchatRoomLifecycleService::class, $failingLifecycle);

        Sanctum::actingAs($admin);

        // 1. Store Sempro gagal lifecycle -> record tidak terbuat
        $this->postJson('/api/sempro', [
            'id_skripsi'     => $ctxSemproStore['skripsi']->id_skripsi,
            'tanggal_sempro' => now()->toDateString(),
            'status_sempro'  => 'lulus',
        ])->assertStatus(500);

        $this->assertDatabaseMissing('sempro', [
            'id_skripsi' => $ctxSemproStore['skripsi']->id_skripsi,
        ]);

        // 2. Update Sempro gagal lifecycle -> status tetap 'tidak lulus'
        $this->putJson("/api/sempro/{$semproAwal->id_sempro}", [
            'status_sempro' => 'lulus',
        ])->assertStatus(500);

        $this->assertSame('tidak lulus', $semproAwal->fresh()->status_sempro);
        $this->assertSame('ACTIVE', $ctxSemproUpdate['rooms']['proposal']->fresh()->status);

        // 3. Store Ujian Skripsi gagal lifecycle -> record tidak terbuat
        $this->postJson('/api/ujian-skripsi', [
            'id_sempro'     => $semproUjianStore->id_sempro,
            'tanggal_ujian' => now()->toDateString(),
            'status_ujian'  => 'lulus',
        ])->assertStatus(500);

        $this->assertDatabaseMissing('ujian_skripsi', [
            'id_sempro' => $semproUjianStore->id_sempro,
        ]);

        // 4. Update Ujian Skripsi gagal lifecycle -> status tetap 'tidak lulus'
        $this->putJson("/api/ujian-skripsi/{$ujianAwal->id_ujian_skripsi}", [
            'status_ujian' => 'lulus',
        ])->assertStatus(500);

        $this->assertSame('tidak lulus', $ujianAwal->fresh()->status_ujian);
        $this->assertSame('ACTIVE', $ctxUjianUpdate['rooms']['skripsi']->fresh()->status);
    }
}
