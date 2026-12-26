<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Models\Dosen;
use App\Models\Mahasiswa;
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

/**
 * Pengujian regresi otorisasi Gate/Policy pada endpoint Dokumen SK Mahasiswa & Admin.
 * Menggunakan DatabaseTransactions + Storage::fake('local') pada manajemen_skripsi_test (3307)
 * agar tidak mengubah data UAT maupun berkas penyimpanan lokal.
 */
class SkSkripsiDokumenAuthorizationFeatureTest extends TestCase
{
    use DatabaseTransactions;

    private User $adminUser;
    private User $dosen1User;
    private Dosen $dosen1;
    private User $dosen2User;
    private Dosen $dosen2;
    private User $mhsOwnerUser;
    private Mahasiswa $mhsOwner;
    private Skripsi $skripsiOwner;
    private User $mhsOtherUser;
    private Mahasiswa $mhsOther;

    protected function setUp(): void
    {
        parent::setUp();

        $activeDb = DB::connection()->getDatabaseName();
        $this->assertEquals(
            'manajemen_skripsi_test',
            $activeDb,
            'CRITICAL SECURITY: Suite SK hanya boleh berjalan pada manajemen_skripsi_test.'
        );

        Storage::fake('local');

        $suffix = Str::lower(Str::random(6));
        $pw = Hash::make('password123');

        $this->adminUser = User::create([
            'name'              => "Admin SK Test {$suffix}",
            'email'             => "admin_sk_{$suffix}@test.unuha.ac.id",
            'password'          => $pw,
            'role'              => 'admin',
            'nomor_induk'       => 'ADM-' . strtoupper($suffix),
            'email_verified_at' => now(),
        ]);

        $this->dosen1User = User::create([
            'name'              => "Dosen 1 SK {$suffix}",
            'email'             => "dosen1_sk_{$suffix}@test.unuha.ac.id",
            'password'          => $pw,
            'role'              => 'dosen',
            'nomor_induk'       => '8801' . substr(preg_replace('/\D/', '', md5($suffix . '1')) . '000000', 0, 6),
            'email_verified_at' => now(),
        ]);
        $this->dosen1 = Dosen::create([
            'user_id'    => $this->dosen1User->id,
            'NIDN'       => $this->dosen1User->nomor_induk,
            'nama_dosen' => $this->dosen1User->name,
        ]);

        $this->dosen2User = User::create([
            'name'              => "Dosen 2 SK {$suffix}",
            'email'             => "dosen2_sk_{$suffix}@test.unuha.ac.id",
            'password'          => $pw,
            'role'              => 'dosen',
            'nomor_induk'       => '8802' . substr(preg_replace('/\D/', '', md5($suffix . '2')) . '000000', 0, 6),
            'email_verified_at' => now(),
        ]);
        $this->dosen2 = Dosen::create([
            'user_id'    => $this->dosen2User->id,
            'NIDN'       => $this->dosen2User->nomor_induk,
            'nama_dosen' => $this->dosen2User->name,
        ]);

        $this->mhsOwnerUser = User::create([
            'name'              => "Mhs Owner SK {$suffix}",
            'email'             => "mhs1_sk_{$suffix}@test.unuha.ac.id",
            'password'          => $pw,
            'role'              => 'mahasiswa',
            'nomor_induk'       => '9901' . substr(preg_replace('/\D/', '', md5($suffix . '3')) . '000000', 0, 6),
            'email_verified_at' => now(),
        ]);
        $this->mhsOwner = Mahasiswa::create([
            'user_id'        => $this->mhsOwnerUser->id,
            'NIM'            => $this->mhsOwnerUser->nomor_induk,
            'nama_mahasiswa' => $this->mhsOwnerUser->name,
            'prodi'          => 'Informatika',
            'fakultas'       => 'Fakultas Sains dan Teknologi',
        ]);
        $this->skripsiOwner = Skripsi::create([
            'id_mahasiswa' => $this->mhsOwner->id_mahasiswa,
            'judul'        => "Skripsi SK Auth Test {$suffix}",
            'status_judul' => 'disetujui',
        ]);
        Sempro::create([
            'id_skripsi'         => $this->skripsiOwner->id_skripsi,
            'status_pendaftaran' => Sempro::STATUS_SELESAI,
            'status_sempro'      => 'lulus',
            'active_lock_key'    => Sempro::activeLockKeyForSkripsi((int) $this->skripsiOwner->id_skripsi),
        ]);

        $this->mhsOtherUser = User::create([
            'name'              => "Mhs Other SK {$suffix}",
            'email'             => "mhs2_sk_{$suffix}@test.unuha.ac.id",
            'password'          => $pw,
            'role'              => 'mahasiswa',
            'nomor_induk'       => '9902' . substr(preg_replace('/\D/', '', md5($suffix . '4')) . '000000', 0, 6),
            'email_verified_at' => now(),
        ]);
        $this->mhsOther = Mahasiswa::create([
            'user_id'        => $this->mhsOtherUser->id,
            'NIM'            => $this->mhsOtherUser->nomor_induk,
            'nama_mahasiswa' => $this->mhsOtherUser->name,
            'prodi'          => 'Informatika',
            'fakultas'       => 'Fakultas Sains dan Teknologi',
        ]);
    }

    private function fakePdf(string $name = 'sk_test.pdf'): UploadedFile
    {
        return UploadedFile::fake()->createWithContent(
            $name,
            "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
        );
    }

    public function test_mahasiswa_authorized_sk_lifecycle_and_admin_verification_succeed_without_500(): void
    {
        Sanctum::actingAs($this->mhsOwnerUser);

        $this->getJson('/api/mahasiswa/sk-dokumen')->assertOk();

        $storeRes = $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-TEST-AUTH-001',
            'tanggal_sk'        => '2026-12-05',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ]);

        $storeRes->assertCreated()
            ->assertJsonPath('status', 'success')
            ->assertJsonPath('data.status_dokumen', 'MENUNGGU_PEMERIKSAAN');

        $dokumenId = (int) $storeRes->json('data.id');

        $this->getJson("/api/mahasiswa/sk-dokumen/{$dokumenId}")->assertOk();
        $this->get("/api/mahasiswa/sk-dokumen/{$dokumenId}/download")->assertOk();

        // Admin index, show, download & verify PERLU_PERBAIKAN -> TERVERIFIKASI
        Sanctum::actingAs($this->adminUser);
        $this->getJson('/api/admin/sk-dokumen')->assertOk();
        $this->getJson("/api/admin/sk-dokumen/{$dokumenId}")->assertOk();
        $this->get("/api/admin/sk-dokumen/{$dokumenId}/download")->assertOk();

        $this->patchJson("/api/admin/sk-dokumen/{$dokumenId}/verifikasi", [
            'status_dokumen' => 'PERLU_PERBAIKAN',
            'catatan_admin'  => 'Perbaiki nomor lampiran SK.',
        ])->assertOk()->assertJsonPath('data.status_dokumen', 'PERLU_PERBAIKAN');

        // Mahasiswa owner revises (update ability -> new version)
        Sanctum::actingAs($this->mhsOwnerUser);
        $revisiRes = $this->postJson("/api/mahasiswa/sk-dokumen/{$dokumenId}/revisi", [
            'file_sk'           => $this->fakePdf('sk_revisi.pdf'),
            'nomor_sk'          => 'SK-TEST-AUTH-001-REV1',
            'tanggal_sk'        => '2026-12-05',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ]);
        $revisiRes->assertOk()->assertJsonPath('data.versi_ke', 2);
        $revId = (int) $revisiRes->json('data.id');

        // Admin verifies revised version -> TERVERIFIKASI
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sk-dokumen/{$revId}/verifikasi", [
            'status_dokumen' => 'TERVERIFIKASI',
            'catatan_admin'  => 'Dokumen sah.',
        ])->assertOk()->assertJsonPath('data.status_dokumen', 'TERVERIFIKASI');

        // Policy verify must reject re-verifying an already TERVERIFIKASI document (403)
        $this->patchJson("/api/admin/sk-dokumen/{$revId}/verifikasi", [
            'status_dokumen' => 'DITOLAK',
            'catatan_admin'  => 'Re-verifikasi harus ditolak oleh policy.',
        ])->assertForbidden();
    }

    public function test_unauthorized_users_and_cross_owner_access_are_rejected_with_403(): void
    {
        Sanctum::actingAs($this->mhsOwnerUser);
        $storeRes = $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-TEST-AUTH-002',
            'tanggal_sk'        => '2026-12-05',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ])->assertCreated();
        $dokumenId = (int) $storeRes->json('data.id');

        // Mahasiswa without profile cannot pass SkSkripsiDokumenPolicy::create
        $orphanMhsUser = User::create([
            'name'              => 'Orphan Mahasiswa',
            'email'             => 'orphan_sk_' . Str::lower(Str::random(6)) . '@test.unuha.ac.id',
            'password'          => Hash::make('password123'),
            'role'              => 'mahasiswa',
            'nomor_induk'       => '9909' . random_int(100000, 999999),
            'email_verified_at' => now(),
        ]);
        Sanctum::actingAs($orphanMhsUser);
        $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-ORPHAN',
            'tanggal_sk'        => '2026-12-05',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ])->assertForbidden();

        // Another mahasiswa cannot view, download, or revise owner's SK
        Sanctum::actingAs($this->mhsOtherUser);
        $this->getJson("/api/mahasiswa/sk-dokumen/{$dokumenId}")->assertForbidden();
        $this->get("/api/mahasiswa/sk-dokumen/{$dokumenId}/download")->assertForbidden();
        $this->get("/api/mahasiswa/sk-dokumen/{$dokumenId}/preview")->assertForbidden();
        $this->postJson("/api/mahasiswa/sk-dokumen/{$dokumenId}/revisi", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-HIJACK',
            'tanggal_sk'        => '2026-12-05',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ])->assertForbidden();

        // Owner cannot revise once TERVERIFIKASI (Policy::update forbids non-editable status)
        Sanctum::actingAs($this->adminUser);
        $this->patchJson("/api/admin/sk-dokumen/{$dokumenId}/verifikasi", [
            'status_dokumen' => 'TERVERIFIKASI',
        ])->assertOk();

        Sanctum::actingAs($this->mhsOwnerUser);
        $this->postJson("/api/mahasiswa/sk-dokumen/{$dokumenId}/revisi", [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-POST-VERIFY',
            'tanggal_sk'        => '2026-12-05',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ])->assertForbidden();

        // Mahasiswa and Dosen are blocked from Admin SK endpoints (middleware admin -> 403)
        $this->getJson('/api/admin/sk-dokumen')->assertForbidden();
        $this->patchJson("/api/admin/sk-dokumen/{$dokumenId}/verifikasi", [
            'status_dokumen' => 'DITOLAK',
            'catatan_admin'  => 'Ditolak karena bukan admin.',
        ])->assertForbidden();

        Sanctum::actingAs($this->dosen1User);
        $this->getJson('/api/admin/sk-dokumen')->assertForbidden();
        $this->postJson('/api/mahasiswa/sk-dokumen', [
            'file_sk'           => $this->fakePdf(),
            'nomor_sk'          => 'SK-DOSEN-BLOCK',
            'tanggal_sk'        => '2026-12-05',
            'dosen_1_usulan_id' => $this->dosen1->id_dosen,
            'dosen_2_usulan_id' => $this->dosen2->id_dosen,
        ])->assertForbidden();
    }
}

