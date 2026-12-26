<?php

namespace App\Http\Requests\Dosen;

use Illuminate\Foundation\Http\FormRequest;

class StoreSemproNotulenRequest extends FormRequest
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
            'notulen_penguji_1'  => ['required', 'string', 'max:5000'],
            'notulen_penguji_2'  => ['required', 'string', 'max:5000'],
            'catatan_pembimbing' => ['nullable', 'string', 'max:3000'],
            'tenggat_revisi'     => ['nullable', 'date'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'notulen_penguji_1.required' => 'Hasil Notulen Penguji 1 wajib diisi.',
            'notulen_penguji_2.required' => 'Hasil Notulen Penguji 2 wajib diisi.',
            'tenggat_revisi.date'        => 'Format tanggal tenggat revisi tidak valid.',
        ];
    }
}

