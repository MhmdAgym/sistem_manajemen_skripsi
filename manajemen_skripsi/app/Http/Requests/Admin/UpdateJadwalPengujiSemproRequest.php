<?php

namespace App\Http\Requests\Admin;

use Illuminate\Foundation\Http\FormRequest;

class UpdateJadwalPengujiSemproRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->role === 'admin';
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'tanggal_sempro' => ['sometimes', 'nullable', 'date'],
            'waktu_sempro'   => ['sometimes', 'nullable', 'string', 'max:20'],
            'ruangan'        => ['sometimes', 'nullable', 'string', 'max:120'],
            'catatan_admin'  => ['nullable', 'string', 'max:1000'],
            'penguji_1_id'   => ['required', 'integer', 'exists:dosen,id_dosen'],
            'penguji_2_id'   => [
                'required',
                'integer',
                'exists:dosen,id_dosen',
                'different:penguji_1_id',
            ],
        ];
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'tanggal_sempro.date'   => 'Format tanggal Sempro tidak valid.',
            'penguji_1_id.required' => 'Dosen Penguji 1 wajib ditetapkan.',
            'penguji_1_id.exists'   => 'Dosen Penguji 1 tidak ditemukan.',
            'penguji_2_id.required' => 'Dosen Penguji 2 wajib ditetapkan.',
            'penguji_2_id.exists'   => 'Dosen Penguji 2 tidak ditemukan.',
            'penguji_2_id.different'=> 'Dosen Penguji 1 dan Penguji 2 harus berbeda.',
        ];
    }
}

