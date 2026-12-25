<?php

namespace Tests\Feature\Auth;

use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Tests\TestCase;

class AuthenticationTest extends TestCase
{
    use DatabaseTransactions;

    public function test_users_can_authenticate_using_the_login_screen(): void
    {
        $user = User::factory()->create();

        $response = $this->post('/login', [
            'email' => $user->email,
            'password' => 'password',
        ]);

        $this->assertAuthenticated();
        $response->assertNoContent();
    }

    public function test_users_can_not_authenticate_with_invalid_password(): void
    {
        $user = User::factory()->create();

        $this->post('/login', [
            'email' => $user->email,
            'password' => 'wrong-password',
        ])->assertSessionHasErrors([
            'email' => 'Email / NIM / NIDN atau kata sandi yang Anda masukkan salah.',
        ]);

        $this->assertGuest();
    }

    public function test_users_can_authenticate_using_nomor_induk(): void
    {
        $user = User::factory()->create([
            'nomor_induk' => '2301019999',
        ]);

        $response = $this->post('/login', [
            'email' => '2301019999',
            'password' => 'password',
        ]);

        $this->assertAuthenticatedAs($user);
        $response->assertNoContent();
    }

    public function test_users_can_not_authenticate_with_invalid_nomor_induk(): void
    {
        User::factory()->create([
            'nomor_induk' => '2301019998',
        ]);

        $this->post('/login', [
            'email' => '9999999999',
            'password' => 'password',
        ])->assertSessionHasErrors('email');

        $this->assertGuest();
    }

    public function test_users_can_logout(): void
    {
        $user = User::factory()->create();

        $response = $this->actingAs($user)->post('/logout');

        $this->assertGuest();
        $response->assertNoContent();
    }
}
