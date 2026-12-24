<?php

namespace App\Http\Requests\Admin;

use Illuminate\Foundation\Http\FormRequest;

class UpdateHasilSemproRequest extends FormRequest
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
            'status_sempro' => ['required', 'in:lulus,tidak lulus'],
            'catatan_admin' => ['nullable', 'string', 'max:1000'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'status_sempro.required' => 'Status hasil akhir Sempro wajib dipilih.',
            'status_sempro.in'       => 'Hasil Sempro hanya boleh bernilai lulus atau tidak lulus.',
        ];
    }
}

