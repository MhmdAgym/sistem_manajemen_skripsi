<?php

namespace App\Http\Requests\Admin;

use Illuminate\Foundation\Http\FormRequest;

class ReviewSemproPendaftaranRequest extends FormRequest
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
        return array_merge(
            [
                'aksi'           => ['required', 'in:MINTA_REVISI,TOLAK,SETUJUI_BERKAS,SETUJUI_DAN_JADWALKAN'],
                'catatan_admin'  => ['nullable', 'required_if:aksi,MINTA_REVISI,TOLAK', 'string', 'max:1000'],
                'tanggal_sempro' => ['nullable', 'required_if:aksi,SETUJUI_DAN_JADWALKAN', 'date'],
                'waktu_sempro'   => ['nullable', 'required_if:aksi,SETUJUI_DAN_JADWALKAN', 'string', 'max:20'],
                'ruangan'        => ['nullable', 'required_if:aksi,SETUJUI_DAN_JADWALKAN', 'string', 'max:120'],
                'penguji_1_id'   => ['nullable', 'required_if:aksi,SETUJUI_DAN_JADWALKAN', 'integer', 'exists:dosen,id_dosen'],
                'penguji_2_id'   => [
                    'nullable',
                    'required_if:aksi,SETUJUI_DAN_JADWALKAN',
                    'integer',
                    'exists:dosen,id_dosen',
                    'different:penguji_1_id',
                ],
            ],
            VerifySemproDokumenRequest::itemRules(false)
        );
    }

    /**
     * @return array<string, string>
     */
    public function messages(): array
    {
        return [
            'aksi.in'                       => 'Aksi keputusan Admin tidak valid.',
            'catatan_admin.required_if'     => 'Catatan wajib diisi saat meminta revisi atau menolak pendaftaran.',
            'tanggal_sempro.required_if'    => 'Tanggal Sempro wajib ditentukan saat menyetujui dan menjadwalkan.',
            'waktu_sempro.required_if'      => 'Waktu Sempro wajib ditentukan saat menjadwalkan.',
            'ruangan.required_if'           => 'Ruangan Sempro wajib ditentukan saat menjadwalkan.',
            'penguji_1_id.required_if'      => 'Dosen Penguji 1 wajib ditetapkan.',
            'penguji_2_id.required_if'      => 'Dosen Penguji 2 wajib ditetapkan.',
            'penguji_2_id.different'        => 'Dosen Penguji 1 dan Penguji 2 harus berbeda.',
            'items.*.slot_kode.in'          => 'Kode slot dokumen Sempro tidak dikenal.',
            'items.*.status_dokumen.in'     => 'Status verifikasi dokumen tidak valid.',
        ];
    }
}

