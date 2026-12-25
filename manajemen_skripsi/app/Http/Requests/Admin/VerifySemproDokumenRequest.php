<?php

namespace App\Http\Requests\Admin;

use App\Models\SemproDokumen;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class VerifySemproDokumenRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->role === 'admin';
    }

    /**
     * Aturan item verifikasi dokumen per slot yang dapat dipakai ulang antar Form Request Admin.
     *
     * @return array<string, array<int, mixed>>
     */
    public static function itemRules(bool $itemsRequired = true): array
    {
        return [
            'items'                  => [$itemsRequired ? 'required' : 'sometimes', $itemsRequired ? 'array' : 'nullable', 'array', 'min:1'],
            'items.*.slot_kode'      => ['required', 'string', Rule::in(SemproDokumen::requiredSlotKeys())],
            'items.*.status_dokumen' => [
                'required',
                'string',
                Rule::in([
                    SemproDokumen::STATUS_TERVERIFIKASI,
                    SemproDokumen::STATUS_PERLU_PERBAIKAN,
                    SemproDokumen::STATUS_DITOLAK,
                ]),
            ],
            'items.*.catatan_admin'  => ['nullable', 'string', 'max:1000'],
        ];
    }

    /**
     * Mendukung pembaruan status verifikasi untuk satu atau beberapa slot dokumen sekaligus.
     *
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return self::itemRules(true);
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'items.required'                  => 'Minimal satu item verifikasi dokumen wajib dikirimkan.',
            'items.*.slot_kode.in'            => 'Kode slot dokumen Sempro tidak dikenal.',
            'items.*.status_dokumen.in'       => 'Status verifikasi dokumen tidak valid.',
        ];
    }
}

