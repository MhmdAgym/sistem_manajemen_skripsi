<?php

namespace App\Http\Requests\Dosen;

use Illuminate\Foundation\Http\FormRequest;

class StoreSemproPenilaianRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->role === 'dosen';
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'a1_kualitas_topik'           => ['required', 'numeric', 'min:0', 'max:100'],
            'a2_kedalaman_materi'         => ['required', 'numeric', 'min:0', 'max:100'],
            'a3_metodologi'               => ['required', 'numeric', 'min:0', 'max:100'],
            'a4_teknik_penulisan'         => ['required', 'numeric', 'min:0', 'max:100'],
            'a5_bahasa'                   => ['required', 'numeric', 'min:0', 'max:100'],
            'a6_kualitas_referensi'       => ['required', 'numeric', 'min:0', 'max:100'],
            'b1_penguasaan_materi'        => ['required', 'numeric', 'min:0', 'max:100'],
            'b2_penyajian'                => ['required', 'numeric', 'min:0', 'max:100'],
            'b3_kemampuan_mempertahankan' => ['required', 'numeric', 'min:0', 'max:100'],
            'b4_sikap'                    => ['required', 'numeric', 'min:0', 'max:100'],
            'c1_proses_pembimbingan'      => ['nullable', 'numeric', 'min:0', 'max:100'],
            'catatan_penilai'             => ['nullable', 'string', 'max:2000'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            '*.required' => 'Seluruh butir komponen penilaian wajib diisi.',
            '*.numeric'  => 'Nilai komponen harus berupa angka.',
            '*.min'      => 'Nilai komponen minimal 0.',
            '*.max'      => 'Nilai komponen maksimal 100.',
        ];
    }
}

