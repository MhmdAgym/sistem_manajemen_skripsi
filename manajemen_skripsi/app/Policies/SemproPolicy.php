<?php

namespace App\Policies;

use App\Models\Mahasiswa;
use App\Models\Sempro;
use App\Models\User;

class SemproPolicy
{
    public function viewAny(User $user): bool
    {
        return in_array($user->role, ['admin', 'mahasiswa'], true);
    }

    public function create(User $user): bool
    {
        return $user->role === 'mahasiswa';
    }

    public function view(User $user, Sempro $sempro): bool
    {
        if ($user->role === 'admin') {
            return true;
        }

        if ($user->role === 'mahasiswa') {
            $mahasiswa = Mahasiswa::where('user_id', $user->id)->first();
            return $mahasiswa !== null
                && (int) $sempro->skripsi?->id_mahasiswa === (int) $mahasiswa->id_mahasiswa;
        }

        return false;
    }

    public function submitRevisi(User $user, Sempro $sempro): bool
    {
        if ($user->role !== 'mahasiswa') {
            return false;
        }

        $mahasiswa = Mahasiswa::where('user_id', $user->id)->first();
        return $mahasiswa !== null
            && (int) $sempro->skripsi?->id_mahasiswa === (int) $mahasiswa->id_mahasiswa;
    }

    public function adminAction(User $user): bool
    {
        return $user->role === 'admin';
    }
}

