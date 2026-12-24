<?php

namespace App\Http\Requests\Mahasiswa;

use Closure;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Http\UploadedFile;

class UploadSkPenggantiRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null && $this->user()->role === 'mahasiswa';
    }

    /**
     * Aturan validasi unggah SK pengganti: wajib PDF (maks 10 MB) dan wajib mencantumkan
     * kedua posisi dosen pembimbing (Pembimbing 1 dan Pembimbing 2) yang berbeda.
     *
     * @return array<string, \Illuminate\Contracts\Validation\ValidationRule|array<mixed>|string>
     */
    public function rules(): array
    {
        return [
            'file_sk' => [
                'required',
                'file',
                'mimes:pdf',
                function (string $attribute, mixed $value, Closure $fail): void {
                    if ($value instanceof UploadedFile && $value->isValid() && $value->getSize() > 10_000_000) {
                        $fail('Ukuran berkas SK pengganti tidak boleh melebihi 10.000.000 byte (10 MB).');
                    }
                },
            ],
            'nomor_sk'          => ['required', 'string', 'max:100'],
            'tanggal_sk'        => ['required', 'date'],
            'dosen_1_usulan_id' => ['required', 'integer', 'exists:dosen,id_dosen'],
            'dosen_2_usulan_id' => ['required', 'integer', 'exists:dosen,id_dosen', 'different:dosen_1_usulan_id'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'file_sk.required'            => 'Berkas scan PDF SK pengganti wajib diunggah.',
            'file_sk.file'                => 'Berkas yang diunggah harus berupa file yang valid.',
            'file_sk.mimes'               => 'Format berkas SK pengganti harus berupa dokumen PDF (.pdf).',
            'nomor_sk.required'           => 'Nomor resmi SK pengganti wajib diisi.',
            'nomor_sk.max'                => 'Nomor resmi SK pengganti maksimal 100 karakter.',
            'tanggal_sk.required'         => 'Tanggal penetapan SK pengganti wajib diisi.',
            'tanggal_sk.date'             => 'Format tanggal penetapan SK pengganti tidak valid.',
            'dosen_1_usulan_id.required'  => 'SK pengganti wajib mencantumkan Dosen Pembimbing 1.',
            'dosen_1_usulan_id.exists'    => 'Dosen Pembimbing 1 tidak terdaftar pada sistem.',
            'dosen_2_usulan_id.required'  => 'SK pengganti harus lengkap mencantumkan Dosen Pembimbing 2.',
            'dosen_2_usulan_id.exists'    => 'Dosen Pembimbing 2 tidak terdaftar pada sistem.',
            'dosen_2_usulan_id.different' => 'Dosen Pembimbing 1 dan Pembimbing 2 pada SK pengganti harus berbeda.',
        ];
    }
}

