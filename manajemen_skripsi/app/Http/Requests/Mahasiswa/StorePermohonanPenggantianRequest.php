<?php

namespace App\Http\Requests\Mahasiswa;

use Illuminate\Foundation\Http\FormRequest;

class StorePermohonanPenggantianRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->role === 'mahasiswa';
    }

    /**
     * @return array<string, \Illuminate\Contracts\Validation\ValidationRule|array<mixed>|string>
     */
    public function rules(): array
    {
        return [
            'alasan_mahasiswa' => ['required', 'string', 'min:10', 'max:1000'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'alasan_mahasiswa.required' => 'Alasan permohonan penggantian pembimbing wajib diisi.',
            'alasan_mahasiswa.min'      => 'Alasan permohonan minimal 10 karakter agar dapat ditinjau oleh Administrator.',
            'alasan_mahasiswa.max'      => 'Alasan permohonan maksimal 1000 karakter.',
        ];
    }
}

