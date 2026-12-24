<?php

namespace App\Http\Requests\Admin;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class ProcessPermohonanPenggantianRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->role === 'admin';
    }

    /**
     * @return array<string, \Illuminate\Contracts\Validation\ValidationRule|array<mixed>|string>
     */
    public function rules(): array
    {
        return [
            'aksi'            => ['nullable', 'string', Rule::in(['PROSES', 'PERLU_PERBAIKAN_SK', 'TOLAK_PERMOHONAN'])],
            'dosen_1_id'      => ['required_unless:aksi,PERLU_PERBAIKAN_SK,TOLAK_PERMOHONAN', 'nullable', 'integer', 'exists:dosen,id_dosen'],
            'dosen_2_id'      => ['required_unless:aksi,PERLU_PERBAIKAN_SK,TOLAK_PERMOHONAN', 'nullable', 'integer', 'exists:dosen,id_dosen', 'different:dosen_1_id'],
            'tanggal_mulai'   => ['nullable', 'date'],
            'tanggal_selesai' => ['nullable', 'date'],
            'catatan_admin'   => ['required_if:aksi,PERLU_PERBAIKAN_SK,TOLAK_PERMOHONAN', 'nullable', 'string', 'max:1000'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'aksi.in'                       => 'Aksi pemrosesan tidak valid.',
            'dosen_1_id.required_unless'    => 'Validasi Dosen Pembimbing 1 wajib diisi sebelum memproses penggantian.',
            'dosen_1_id.exists'             => 'Dosen Pembimbing 1 tidak ditemukan.',
            'dosen_2_id.required_unless'    => 'Validasi Dosen Pembimbing 2 wajib diisi sebelum memproses penggantian.',
            'dosen_2_id.exists'             => 'Dosen Pembimbing 2 tidak ditemukan.',
            'dosen_2_id.different'          => 'Dosen Pembimbing 1 dan Pembimbing 2 harus berbeda.',
            'tanggal_mulai.date'            => 'Format tanggal mulai penugasan baru tidak valid.',
            'tanggal_selesai.date'          => 'Format tanggal selesai penugasan lama tidak valid.',
            'catatan_admin.required_if'     => 'Catatan wajib diisi saat meminta perbaikan SK atau menolak permohonan.',
            'catatan_admin.max'             => 'Catatan admin maksimal 1000 karakter.',
        ];
    }
}

