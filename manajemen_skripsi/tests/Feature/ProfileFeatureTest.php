<?php

namespace Tests\Feature;

use App\Models\Admin;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\User;
use Illuminate\Auth\Notifications\VerifyEmail;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class ProfileFeatureTest extends TestCase
{
    use DatabaseTransactions;

    public function test_guest_cannot_access_profile_endpoints(): void
    {
        $this->getJson('/api/profile')->assertStatus(401);
        $this->patchJson('/api/profile', [])->assertStatus(401);
        $this->patchJson('/api/profile/password', [])->assertStatus(401);
    }

    public function test_mahasiswa_dosen_and_admin_can_view_and_update_own_profile(): void
    {
        // 1. Mahasiswa
        $mhsUser = User::factory()->create([
            'name'        => 'Mhs Profil Lama',
            'email'       => 'mhs_profil@unuha.ac.id',
            'nomor_induk' => '24010011',
            'role'        => 'mahasiswa',
        ]);
        $mhs = Mahasiswa::create([
            'user_id'        => $mhsUser->id,
            'NIM'            => '24010011',
            'nama_mahasiswa' => 'Mhs Profil Lama',
            'prodi'          => 'Informatika',
            'fakultas'       => 'Fakultas Sains dan Teknologi',
            'no_handphone'   => '0811111111',
            'jenis_kelamin'  => 'Laki-laki',
        ]);

        Sanctum::actingAs($mhsUser);
        $this->getJson('/api/profile')
            ->assertOk()
            ->assertJsonPath('data.role', 'mahasiswa')
            ->assertJsonPath('data.profil_akademik.NIM', '24010011')
            ->assertJsonPath('data.profil_akademik.prodi', 'Informatika');

        // Percobaan manipulasi role harus ditolak
        $this->patchJson('/api/profile', [
            'name'  => 'Hack Role',
            'email' => 'mhs_profil@unuha.ac.id',
            'role'  => 'admin',
        ])->assertStatus(422);

        // Update nama & kontak serta percobaan menyisipkan NIM/prodi berbeda harus diabaikan pada field terkunci
        $this->patchJson('/api/profile', [
            'name'          => 'Mhs Profil Baru',
            'email'         => 'mhs_profil@unuha.ac.id',
            'no_handphone'  => '081234567890',
            'jenis_kelamin' => 'Perempuan',
            'NIM'           => '99999999',
            'prodi'         => 'Matematika',
        ])
            ->assertOk()
            ->assertJsonPath('data.name', 'Mhs Profil Baru')
            ->assertJsonPath('data.profil_akademik.no_handphone', '081234567890')
            ->assertJsonPath('data.profil_akademik.NIM', '24010011')
            ->assertJsonPath('data.profil_akademik.prodi', 'Informatika');

        $this->assertDatabaseHas('mahasiswa', [
            'id_mahasiswa'   => $mhs->id_mahasiswa,
            'nama_mahasiswa' => 'Mhs Profil Baru',
            'NIM'            => '24010011',
            'prodi'          => 'Informatika',
            'no_handphone'   => '081234567890',
            'jenis_kelamin'  => 'Perempuan',
        ]);

        // 2. Dosen
        $dosenUser = User::factory()->create([
            'name'        => 'Dosen Lama',
            'email'       => 'dsn_profil@unuha.ac.id',
            'nomor_induk' => '00998877',
            'role'        => 'dosen',
        ]);
        $dosen = Dosen::create([
            'user_id'    => $dosenUser->id,
            'NIDN'       => '00998877',
            'nama_dosen' => 'Dosen Lama',
        ]);

        Sanctum::actingAs($dosenUser);
        $this->patchJson('/api/profile', [
            'name'          => 'Dr. Dosen Baru',
            'email'         => 'dsn_profil@unuha.ac.id',
            'no_handphone'  => '082233445566',
            'jenis_kelamin' => 'Laki-laki',
        ])
            ->assertOk()
            ->assertJsonPath('data.profil_akademik.nama_dosen', 'Dr. Dosen Baru');

        $this->assertDatabaseHas('dosen', [
            'id_dosen'     => $dosen->id_dosen,
            'nama_dosen'   => 'Dr. Dosen Baru',
            'no_handphone' => '082233445566',
        ]);

        // 3. Admin
        $adminUser = User::factory()->create([
            'name' => 'Admin Lama',
            'role' => 'admin',
        ]);
        $admin = Admin::create([
            'users_id'   => $adminUser->id,
            'nama_admin' => 'Admin Lama',
        ]);

        Sanctum::actingAs($adminUser);
        $this->patchJson('/api/profile', [
            'name'  => 'Admin Baru',
            'email' => $adminUser->email,
        ])
            ->assertOk()
            ->assertJsonPath('data.profil_akademik.nama_admin', 'Admin Baru');

        $this->assertDatabaseHas('admin', [
            'id_admin'   => $admin->id_admin,
            'nama_admin' => 'Admin Baru',
        ]);
    }

    public function test_email_change_requires_current_password_and_resets_verification(): void
    {
        Notification::fake();

        $user = User::factory()->create([
            'name'              => 'User Email Test',
            'email'             => 'awal@unuha.ac.id',
            'password'          => Hash::make('PasswordLama123!'),
            'email_verified_at' => now(),
            'role'              => 'mahasiswa',
        ]);

        Sanctum::actingAs($user);

        // Tanpa current_password ditolak 422
        $this->patchJson('/api/profile', [
            'name'  => 'User Email Test',
            'email' => 'baru@unuha.ac.id',
        ])->assertStatus(422)->assertJsonValidationErrors(['current_password']);

        // Dengan current_password salah ditolak 422
        $this->patchJson('/api/profile', [
            'name'             => 'User Email Test',
            'email'            => 'baru@unuha.ac.id',
            'current_password' => 'SalahPassword!',
        ])->assertStatus(422)->assertJsonValidationErrors(['current_password']);

        // Dengan current_password benar berhasil, lowercase, reset verifikasi, dan kirim notif verifikasi
        $this->patchJson('/api/profile', [
            'name'             => 'User Email Test',
            'email'            => 'BARU@unuha.ac.id',
            'current_password' => 'PasswordLama123!',
        ])
            ->assertOk()
            ->assertJsonPath('data.email', 'baru@unuha.ac.id')
            ->assertJsonPath('data.email_verified_at', null);

        Notification::assertSentTo($user->fresh(), VerifyEmail::class);
    }

    public function test_user_can_update_password_with_current_password_verification(): void
    {
        $user = User::factory()->create([
            'password' => Hash::make('PasswordLama123!'),
        ]);

        Sanctum::actingAs($user);

        // Password saat ini salah -> 422
        $this->patchJson('/api/profile/password', [
            'current_password'      => 'Salah123!',
            'password'              => 'PasswordBaru123!',
            'password_confirmation' => 'PasswordBaru123!',
        ])->assertStatus(422)->assertJsonValidationErrors(['current_password']);

        // Password baru sama dengan lama -> 422
        $this->patchJson('/api/profile/password', [
            'current_password'      => 'PasswordLama123!',
            'password'              => 'PasswordLama123!',
            'password_confirmation' => 'PasswordLama123!',
        ])->assertStatus(422)->assertJsonValidationErrors(['password']);

        // Sukses ganti password
        $this->patchJson('/api/profile/password', [
            'current_password'      => 'PasswordLama123!',
            'password'              => 'PasswordBaru123!',
            'password_confirmation' => 'PasswordBaru123!',
        ])->assertOk();

        $this->assertTrue(Hash::check('PasswordBaru123!', (string) $user->fresh()->password));
    }
}

