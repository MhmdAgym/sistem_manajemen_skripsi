<?php

namespace App\Http\Requests\Dosen;

use Illuminate\Foundation\Http\FormRequest;

class FinalisasiBeritaAcaraSemproRequest extends FormRequest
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
            'nomor_berita_acara'   => ['nullable', 'string', 'max:80'],
            'tanggal_pelaksanaan'  => ['nullable', 'date'],
            'waktu_mulai'          => ['nullable', 'string', 'max:20'],
            'waktu_selesai'        => ['nullable', 'string', 'max:20'],
            'lokasi_sidang'        => ['nullable', 'string', 'max:255'],
            'catatan_berita_acara' => ['nullable', 'string', 'max:2000'],
        ];
    }
}

