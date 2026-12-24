<?php

namespace App\Http\Requests\Admin;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class ReviewPermohonanPenggantianRequest extends FormRequest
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
            'keputusan'     => ['required', 'string', Rule::in(['SETUJUI', 'TOLAK'])],
            'catatan_admin' => ['required_if:keputusan,TOLAK', 'nullable', 'string', 'max:1000'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'keputusan.required'        => 'Keputusan peninjauan permohonan wajib dipilih.',
            'keputusan.in'              => 'Keputusan peninjauan harus SETUJUI atau TOLAK.',
            'catatan_admin.required_if' => 'Catatan alasan penolakan wajib diisi ketika menolak permohonan.',
            'catatan_admin.max'         => 'Catatan admin maksimal 1000 karakter.',
        ];
    }
}

