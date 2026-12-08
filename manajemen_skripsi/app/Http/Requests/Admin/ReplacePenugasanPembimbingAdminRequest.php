<?php

namespace App\Http\Requests\Admin;

use Illuminate\Foundation\Http\FormRequest;

class ReplacePenugasanPembimbingAdminRequest extends FormRequest
{
    /**
     * Tentukan apakah pengguna berwenang melakukan pergantian dosen pembimbing.
     */
    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->role === 'admin';
    }

    /**
     * Aturan validasi pergantian dosen pembimbing secara atomik oleh Administrator.
     *
     * @return array<string, \Illuminate\Contracts\Validation\ValidationRule|array<mixed>|string>
     */
    public function rules(): array
    {
        return [
            'dosen_id'        => ['required', 'integer', 'exists:dosen,id_dosen'],
            'sk_dokumen_id'   => ['nullable', 'integer', 'exists:sk_skripsi_dokumen,id'],
            'tanggal_mulai'   => ['nullable', 'date'],
            'tanggal_selesai' => ['nullable', 'date'],
            'alasan'          => ['nullable', 'string', 'max:1000'],
        ];
    }

    /**
     * Pesan kesalahan validasi terstruktur.
     *
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'dosen_id.required'    => 'Dosen pembimbing pengganti wajib dipilih.',
            'dosen_id.exists'      => 'Dosen pengganti yang dipilih tidak terdaftar pada sistem.',
            'sk_dokumen_id.exists' => 'Dokumen SK rujukan tidak ditemukan pada sistem.',
            'tanggal_mulai.date'   => 'Format tanggal mulai penugasan baru tidak valid.',
            'tanggal_selesai.date' => 'Format tanggal selesai penugasan lama tidak valid.',
            'alasan.max'           => 'Alasan pergantian pembimbing maksimal 1000 karakter.',
        ];
    }
}

