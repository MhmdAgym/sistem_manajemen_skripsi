<?php

namespace App\Policies;

use App\Models\PermohonanPenggantianPembimbing;
use App\Models\User;

class PermohonanPenggantianPembimbingPolicy
{
    public function viewAny(User $user): bool
    {
        return in_array($user->role, ['admin', 'mahasiswa'], true);
    }

    public function view(User $user, PermohonanPenggantianPembimbing $permohonan): bool
    {
        if ($user->role === 'admin') {
            return true;
        }

        if ($user->role === 'mahasiswa') {
            $mahasiswa = $user->mahasiswa;
            return $mahasiswa !== null && (int) $permohonan->mahasiswa_id === (int) $mahasiswa->id_mahasiswa;
        }

        return false;
    }

    public function create(User $user): bool
    {
        return $user->role === 'mahasiswa' && $user->mahasiswa !== null;
    }

    public function uploadSk(User $user, PermohonanPenggantianPembimbing $permohonan): bool
    {
        if ($user->role !== 'mahasiswa' || $user->mahasiswa === null) {
            return false;
        }

        return (int) $permohonan->mahasiswa_id === (int) $user->mahasiswa->id_mahasiswa
            && $permohonan->status === PermohonanPenggantianPembimbing::STATUS_DISETUJUI_UNGGAH_SK;
    }

    public function review(User $user, PermohonanPenggantianPembimbing $permohonan): bool
    {
        return $user->role === 'admin'
            && $permohonan->status === PermohonanPenggantianPembimbing::STATUS_MENUNGGU_PERSETUJUAN;
    }

    public function process(User $user, PermohonanPenggantianPembimbing $permohonan): bool
    {
        return $user->role === 'admin'
            && $permohonan->status === PermohonanPenggantianPembimbing::STATUS_MENUNGGU_VALIDASI_SK;
    }
}

