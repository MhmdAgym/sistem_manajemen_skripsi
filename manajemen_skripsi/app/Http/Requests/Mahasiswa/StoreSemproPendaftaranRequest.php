<?php

namespace App\Http\Requests\Mahasiswa;

use App\Models\SemproDokumen;
use Illuminate\Foundation\Http\FormRequest;

class StoreSemproPendaftaranRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->role === 'mahasiswa';
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return array_merge(
            [
                'catatan_mahasiswa'              => ['nullable', 'string', 'max:1000'],
                'jenis_ukbi_nheat'               => ['sometimes', 'nullable', 'in:ukbi,nheat'],
                'jenis_opdik_orientasi_pkkmb'    => ['sometimes', 'nullable', 'in:opdik,orientasi,pkkmb'],
            ],
            SemproDokumen::fileValidationRules(true)
        );
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return array_merge(
            [
                'jenis_ukbi_nheat.in'                  => 'Pilihan sertifikat harus ukbi atau nheat.',
                'jenis_opdik_orientasi_pkkmb.in'       => 'Pilihan sertifikat harus opdik, orientasi, atau pkkmb.',
            ],
            SemproDokumen::fileValidationMessages()
        );
    }
}

