<?php

namespace App\Http\Controllers;

use App\Models\PenugasanKaprodi;
use App\Models\PenugasanPembimbing;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\Rules\Password;
use Illuminate\Validation\ValidationException;

class ProfileController extends Controller
{
    /**
     * [AUTHENTICATED] Mengambil profil lengkap akun yang sedang login beserta relasi akademik perannya.
     */
    public function show(Request $request): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();

        return response()->json([
            'status' => 'success',
            'data'   => $this->buildProfilePayload($user),
        ]);
    }

    /**
     * [AUTHENTICATED] Memperbarui data profil mandiri milik akun yang sedang login.
     * Perubahan email mewajibkan verifikasi kata sandi saat ini dan mereset status verifikasi email.
     * Field identitas akademik (role, nomor_induk/NIM/NIDN, prodi, fakultas) tetap dikunci.
     */
    public function update(Request $request): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();

        if ($request->has('role') && $request->input('role') !== $user->role) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Perubahan role akun tidak diizinkan.',
            ], 422);
        }

        if ($request->filled('email')) {
            $request->merge(['email' => Str::lower(trim((string) $request->input('email')))]);
        }

        $rules = [
            'name'             => ['required', 'string', 'max:255'],
            'email'            => ['required', 'string', 'email', 'max:255', Rule::unique('users', 'email')->ignore($user->id)],
            'current_password' => ['nullable', 'string'],
        ];

        if (in_array($user->role, ['mahasiswa', 'dosen'], true)) {
            $rules['no_handphone']  = ['nullable', 'string', 'regex:/^[0-9+\-\s]{8,20}$/'];
            $rules['jenis_kelamin'] = ['nullable', 'in:Laki-laki,Perempuan'];
        }

        $validated = $request->validate($rules, [
            'no_handphone.regex' => 'Nomor handphone harus berupa 8-20 digit angka (boleh memakai +, spasi, atau tanda hubung).',
            'jenis_kelamin.in'   => 'Jenis kelamin harus Laki-laki atau Perempuan.',
        ]);

        $newName = trim((string) $validated['name']);
        $newEmail = Str::lower(trim((string) $validated['email']));
        $emailChanged = $newEmail !== Str::lower((string) $user->email);

        if ($emailChanged) {
            $currentPassword = (string) ($validated['current_password'] ?? '');
            if ($currentPassword === '' || !Hash::check($currentPassword, (string) $user->password)) {
                throw ValidationException::withMessages([
                    'current_password' => ['Kata sandi saat ini wajib diisi dengan benar untuk mengubah alamat email.'],
                ]);
            }
        }

        DB::transaction(function () use ($user, $validated, $newName, $newEmail, $emailChanged) {
            $userUpdates = ['name' => $newName];
            if ($emailChanged) {
                $userUpdates['email'] = $newEmail;
                $userUpdates['email_verified_at'] = null;
            }
            $user->forceFill($userUpdates)->save();

            $noHp = array_key_exists('no_handphone', $validated)
                ? ($validated['no_handphone'] !== null && trim((string) $validated['no_handphone']) !== ''
                    ? trim((string) $validated['no_handphone'])
                    : null)
                : null;
            $jenisKelamin = array_key_exists('jenis_kelamin', $validated)
                ? ($validated['jenis_kelamin'] ?: null)
                : null;

            if ($user->role === 'mahasiswa' && $user->mahasiswa) {
                $mhsUpdates = ['nama_mahasiswa' => $newName];
                if (array_key_exists('no_handphone', $validated)) {
                    $mhsUpdates['no_handphone'] = $noHp;
                }
                if (array_key_exists('jenis_kelamin', $validated)) {
                    $mhsUpdates['jenis_kelamin'] = $jenisKelamin;
                }
                $user->mahasiswa->update($mhsUpdates);
            } elseif ($user->role === 'dosen' && $user->dosen) {
                $dosenUpdates = ['nama_dosen' => $newName];
                if (array_key_exists('no_handphone', $validated)) {
                    $dosenUpdates['no_handphone'] = $noHp;
                }
                if (array_key_exists('jenis_kelamin', $validated)) {
                    $dosenUpdates['jenis_kelamin'] = $jenisKelamin;
                }
                $user->dosen->update($dosenUpdates);
            } elseif ($user->role === 'admin' && $user->admin) {
                $user->admin->update(['nama_admin' => $newName]);
            }
        });

        $freshUser = $user->fresh();

        if ($emailChanged && $freshUser) {
            try {
                $freshUser->sendEmailVerificationNotification();
            } catch (\Throwable) {
                // Jangan menggagalkan pembaruan profil bila mailer tidak tersedia
            }
        }

        return response()->json([
            'status'  => 'success',
            'message' => $emailChanged
                ? 'Profil dan alamat email berhasil diperbarui. Tautan verifikasi baru telah dikirim ke email Anda.'
                : 'Profil akun berhasil diperbarui.',
            'data'    => $this->buildProfilePayload($freshUser),
        ]);
    }

    /**
     * [AUTHENTICATED] Mengganti kata sandi akun sendiri dengan verifikasi kata sandi saat ini.
     */
    public function updatePassword(Request $request): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();

        $validated = $request->validate([
            'current_password' => ['required', 'string'],
            'password'         => ['required', 'string', 'confirmed', Password::defaults()],
        ]);

        if (!Hash::check((string) $validated['current_password'], (string) $user->password)) {
            throw ValidationException::withMessages([
                'current_password' => ['Kata sandi saat ini tidak sesuai.'],
            ]);
        }

        if (Hash::check((string) $validated['password'], (string) $user->password)) {
            throw ValidationException::withMessages([
                'password' => ['Kata sandi baru tidak boleh sama dengan kata sandi saat ini.'],
            ]);
        }

        DB::transaction(function () use ($user, $validated) {
            $user->forceFill([
                'password'       => Hash::make((string) $validated['password']),
                'remember_token' => Str::random(60),
            ])->save();
        });

        return response()->json([
            'status'  => 'success',
            'message' => 'Kata sandi akun berhasil diperbarui.',
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function buildProfilePayload(User $user): array
    {
        $profilAkademik = null;

        if ($user->role === 'mahasiswa') {
            $relations = ['latestSkripsi'];
            if (Schema::hasTable('dosen_pa')) {
                $relations[] = 'latestSkripsi.dosenPA.dosen';
            }
            $mhs = $user->mahasiswa()->with($relations)->first();

            if ($mhs) {
                $latestSkripsi = $mhs->latestSkripsi;
                $dosenPa = $latestSkripsi?->dosenPA?->dosen;

                $pembimbingAktif = [];
                if ($latestSkripsi && Schema::hasTable('penugasan_pembimbing')) {
                    $pembimbingAktif = PenugasanPembimbing::with('dosen')
                        ->where('skripsi_id', $latestSkripsi->id_skripsi)
                        ->where('status_penugasan', 'AKTIF')
                        ->orderBy('tahap')
                        ->orderBy('pembimbing_ke')
                        ->get()
                        ->map(fn ($p) => [
                            'tahap'         => $p->tahap,
                            'pembimbing_ke' => $p->pembimbing_ke,
                            'nama_dosen'    => $p->dosen?->nama_dosen,
                            'NIDN'          => $p->dosen?->NIDN,
                        ])
                        ->values()
                        ->all();
                }

                $profilAkademik = [
                    'tipe'             => 'mahasiswa',
                    'id_mahasiswa'     => $mhs->id_mahasiswa,
                    'NIM'              => $mhs->NIM,
                    'nama_mahasiswa'   => $mhs->nama_mahasiswa,
                    'prodi'            => $mhs->prodi,
                    'fakultas'         => $mhs->fakultas,
                    'no_handphone'     => $mhs->no_handphone,
                    'jenis_kelamin'    => $mhs->jenis_kelamin,
                    'judul_skripsi'    => $latestSkripsi?->judul,
                    'status_judul'     => $latestSkripsi?->status_judul,
                    'dosen_pa'         => $dosenPa ? [
                        'nama_dosen' => $dosenPa->nama_dosen,
                        'NIDN'       => $dosenPa->NIDN,
                    ] : null,
                    'pembimbing_aktif' => $pembimbingAktif,
                ];
            }
        } elseif ($user->role === 'dosen') {
            $dosen = $user->dosen()->first();
            if ($dosen) {
                $kaprodiAktif = null;
                if (Schema::hasTable('penugasan_kaprodi')) {
                    $today = now()->toDateString();
                    $penugasanKaprodi = PenugasanKaprodi::where('dosen_id', $dosen->id_dosen)
                        ->where('is_aktif', true)
                        ->where('tanggal_mulai', '<=', $today)
                        ->where(function ($q) use ($today) {
                            $q->whereNull('tanggal_selesai')
                                ->orWhere('tanggal_selesai', '>=', $today);
                        })
                        ->first();
                    if ($penugasanKaprodi) {
                        $kaprodiAktif = [
                            'prodi'           => $penugasanKaprodi->prodi,
                            'tanggal_mulai'   => $penugasanKaprodi->tanggal_mulai,
                            'tanggal_selesai' => $penugasanKaprodi->tanggal_selesai,
                        ];
                    }
                }

                $profilAkademik = [
                    'tipe'          => 'dosen',
                    'id_dosen'      => $dosen->id_dosen,
                    'NIDN'          => $dosen->NIDN,
                    'nama_dosen'    => $dosen->nama_dosen,
                    'no_handphone'  => $dosen->no_handphone,
                    'jenis_kelamin' => $dosen->jenis_kelamin,
                    'kaprodi_aktif' => $kaprodiAktif,
                ];
            }
        } elseif ($user->role === 'admin') {
            $admin = $user->admin()->first();
            $profilAkademik = [
                'tipe'       => 'admin',
                'id_admin'   => $admin?->id_admin,
                'nama_admin' => $admin?->nama_admin ?? $user->name,
            ];
        }

        return [
            'id'                => $user->id,
            'name'              => $user->name,
            'email'             => $user->email,
            'nomor_induk'       => $user->nomor_induk,
            'role'              => $user->role,
            'email_verified_at' => $user->email_verified_at,
            'created_at'        => $user->created_at,
            'profil_akademik'   => $profilAkademik,
        ];
    }
}
