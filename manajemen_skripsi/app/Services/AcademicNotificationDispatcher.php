<?php

namespace App\Services;

use App\Models\Dosen;
use App\Models\PengajuanDospem;
use App\Models\PengajuanDospemLog;
use App\Models\PengajuanJudul;
use App\Models\PengajuanJudulLog;
use App\Models\PenugasanKaprodi;
use App\Models\PenugasanPembimbing;
use App\Models\Sempro;
use App\Models\SemproLog;
use App\Models\SkSkripsiDokumen;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

class AcademicNotificationDispatcher
{
    public function __construct(
        protected NotificationService $notificationService
    ) {}

    /**
     * EVT-01: Mahasiswa mengirim pengajuan judul baru.
     * Penerima: Dosen PA terkait.
     */
    public function dispatchEvt01PengajuanJudulBaru(PengajuanJudul $pengajuan, PengajuanJudulLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                if (!$pengajuan->dosen_pa_id) {
                    Log::warning("EVT-01 dilewati: dosen_pa_id kosong pada pengajuan [{$pengajuan->id}].");
                    return;
                }

                $dosenPaUser = User::find($pengajuan->dosen_pa_id);
                if (!$dosenPaUser) {
                    Log::warning("EVT-01 dilewati: Akun Dosen PA [ID: {$pengajuan->dosen_pa_id}] tidak ditemukan.");
                    return;
                }

                $mahasiswaNama = $pengajuan->mahasiswa?->nama_mahasiswa ?? $log->aktor_nama;
                $mahasiswaNim  = $pengajuan->mahasiswa?->NIM ?? $log->aktor_nomor_induk;

                $this->notificationService->send(
                    $dosenPaUser,
                    'pengajuan_judul',
                    "pengajuan_judul:{$pengajuan->id}:submit:log_{$log->id}",
                    [
                        'title'    => 'Pengajuan Judul Baru',
                        'message'  => "Mahasiswa {$mahasiswaNama} ({$mahasiswaNim}) mengajukan judul skripsi baru: \"{$pengajuan->judul}\".",
                        'url'      => '/dashboarddosen/pembimbing_akademik',
                        'metadata' => [
                            'pengajuan_id' => $pengajuan->id,
                            'log_id'       => $log->id,
                            'event_code'   => 'EVT-01',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-01 untuk pengajuan [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-02: Mahasiswa mengirim ulang judul setelah revisi.
     * Penerima: Dosen PA terkait.
     */
    public function dispatchEvt02PengajuanJudulRevisi(PengajuanJudul $pengajuan, PengajuanJudulLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                if (!$pengajuan->dosen_pa_id) {
                    Log::warning("EVT-02 dilewati: dosen_pa_id kosong pada pengajuan [{$pengajuan->id}].");
                    return;
                }

                $dosenPaUser = User::find($pengajuan->dosen_pa_id);
                if (!$dosenPaUser) {
                    Log::warning("EVT-02 dilewati: Akun Dosen PA [ID: {$pengajuan->dosen_pa_id}] tidak ditemukan.");
                    return;
                }

                $mahasiswaNama = $pengajuan->mahasiswa?->nama_mahasiswa ?? $log->aktor_nama;
                $mahasiswaNim  = $pengajuan->mahasiswa?->NIM ?? $log->aktor_nomor_induk;

                $this->notificationService->send(
                    $dosenPaUser,
                    'pengajuan_judul',
                    "pengajuan_judul:{$pengajuan->id}:resubmit:log_{$log->id}",
                    [
                        'title'    => 'Perbaikan Pengajuan Judul',
                        'message'  => "Mahasiswa {$mahasiswaNama} ({$mahasiswaNim}) telah mengirimkan perbaikan judul skripsi: \"{$pengajuan->judul}\".",
                        'url'      => '/dashboarddosen/pembimbing_akademik',
                        'metadata' => [
                            'pengajuan_id' => $pengajuan->id,
                            'log_id'       => $log->id,
                            'event_code'   => 'EVT-02',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-02 untuk pengajuan [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-03: Dosen PA menyetujui judul.
     * Penerima: Mahasiswa dan Kaprodi aktif program studi mahasiswa.
     * Keputusan Bisnis 2: Jika Kaprodi aktif tidak ada, transaksi & notif mahasiswa tetap jalan, notif Kaprodi diskip dan catat warning.
     */
    public function dispatchEvt03DosenPaSetujui(PengajuanJudul $pengajuan, PengajuanJudulLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                $mahasiswaUser = $pengajuan->mahasiswa?->user;
                $mahasiswaNama = $pengajuan->mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $mahasiswaNim  = $pengajuan->mahasiswa?->NIM ?? '-';
                $prodi         = $pengajuan->mahasiswa?->prodi;

                // 1. Notifikasi ke Mahasiswa
                if ($mahasiswaUser) {
                    $this->notificationService->send(
                        $mahasiswaUser,
                        'pengajuan_judul',
                        "pengajuan_judul:{$pengajuan->id}:setujui_dosen_pa:log_{$log->id}",
                        [
                            'title'    => 'Judul Disetujui Dosen PA',
                            'message'  => "Pengajuan judul Anda (\"{$pengajuan->judul}\") telah disetujui oleh Dosen PA dan diteruskan ke Kaprodi.",
                            'url'      => '/dashboardmahasiswa/pengajuan_judul',
                            'metadata' => [
                                'pengajuan_id' => $pengajuan->id,
                                'log_id'       => $log->id,
                                'event_code'   => 'EVT-03',
                            ],
                        ]
                    );
                } else {
                    Log::warning("EVT-03: Akun user mahasiswa tidak ditemukan untuk pengajuan [{$pengajuan->id}].");
                }

                // 2. Notifikasi ke Kaprodi Aktif
                $kaprodiUser = $this->resolveActiveKaprodiUser($prodi);

                if (!$kaprodiUser) {
                    // Keputusan Bisnis 2: Catat warning informatif, jangan buat fiktif, jangan blokir
                    Log::warning("EVT-03: Tidak ditemukan penugasan Kaprodi aktif untuk program studi [{$prodi}] pada pengajuan judul [{$pengajuan->id}]. Notifikasi Kaprodi dilewati.");
                    return;
                }

                $this->notificationService->send(
                    $kaprodiUser,
                    'pengajuan_judul',
                    "pengajuan_judul:{$pengajuan->id}:setujui_dosen_pa:log_{$log->id}",
                    [
                        'title'    => 'Menunggu Persetujuan Judul',
                        'message'  => "Terdapat pengajuan judul baru mahasiswa {$mahasiswaNama} ({$mahasiswaNim}) yang telah disetujui Dosen PA dan menunggu persetujuan Anda.",
                        'url'      => '/dashboarddosen/persetujuan_kaprodi',
                        'metadata' => [
                            'pengajuan_id' => $pengajuan->id,
                            'log_id'       => $log->id,
                            'prodi'        => $prodi,
                            'event_code'   => 'EVT-03',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-03 untuk pengajuan [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-04: Dosen PA meminta revisi judul.
     * Penerima: Mahasiswa.
     */
    public function dispatchEvt04DosenPaRevisi(PengajuanJudul $pengajuan, PengajuanJudulLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                $mahasiswaUser = $pengajuan->mahasiswa?->user;
                if (!$mahasiswaUser) {
                    Log::warning("EVT-04: Akun user mahasiswa tidak ditemukan untuk pengajuan [{$pengajuan->id}].");
                    return;
                }

                $catatan = $log->catatan ? ": \"{$log->catatan}\"" : '.';

                $this->notificationService->send(
                    $mahasiswaUser,
                    'pengajuan_judul',
                    "pengajuan_judul:{$pengajuan->id}:revisi_dosen_pa:log_{$log->id}",
                    [
                        'title'    => 'Revisi Pengajuan Judul',
                        'message'  => "Dosen PA meminta revisi untuk judul skripsi Anda (\"{$pengajuan->judul}\"){$catatan}",
                        'url'      => '/dashboardmahasiswa/pengajuan_judul',
                        'metadata' => [
                            'pengajuan_id' => $pengajuan->id,
                            'log_id'       => $log->id,
                            'event_code'   => 'EVT-04',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-04 untuk pengajuan [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-05: Dosen PA menolak judul.
     * Penerima: Mahasiswa.
     */
    public function dispatchEvt05DosenPaTolak(PengajuanJudul $pengajuan, PengajuanJudulLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                $mahasiswaUser = $pengajuan->mahasiswa?->user;
                if (!$mahasiswaUser) {
                    Log::warning("EVT-05: Akun user mahasiswa tidak ditemukan untuk pengajuan [{$pengajuan->id}].");
                    return;
                }

                $catatan = $log->catatan ? ": \"{$log->catatan}\"" : '.';

                $this->notificationService->send(
                    $mahasiswaUser,
                    'pengajuan_judul',
                    "pengajuan_judul:{$pengajuan->id}:tolak_dosen_pa:log_{$log->id}",
                    [
                        'title'    => 'Pengajuan Judul Ditolak',
                        'message'  => "Pengajuan judul Anda (\"{$pengajuan->judul}\") ditolak oleh Dosen PA{$catatan}",
                        'url'      => '/dashboardmahasiswa/pengajuan_judul',
                        'metadata' => [
                            'pengajuan_id' => $pengajuan->id,
                            'log_id'       => $log->id,
                            'event_code'   => 'EVT-05',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-05 untuk pengajuan [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-06: Kaprodi menyetujui judul.
     * Penerima: Mahasiswa dan Dosen PA.
     * Keputusan Bisnis 1: Jika Dosen PA merangkap Kaprodi, TETAP kirim notifikasi ke Dosen PA.
     */
    public function dispatchEvt06KaprodiSetujui(PengajuanJudul $pengajuan, PengajuanJudulLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                $mahasiswaUser = $pengajuan->mahasiswa?->user;
                $mahasiswaNama = $pengajuan->mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $dosenPaUser   = $pengajuan->dosen_pa_id ? User::find($pengajuan->dosen_pa_id) : null;

                // 1. Notifikasi Mahasiswa
                if ($mahasiswaUser) {
                    $this->notificationService->send(
                        $mahasiswaUser,
                        'pengajuan_judul',
                        "pengajuan_judul:{$pengajuan->id}:setujui_kaprodi:log_{$log->id}",
                        [
                            'title'    => 'Judul Resmi Disetujui Kaprodi',
                            'message'  => "Selamat! Judul skripsi Anda (\"{$pengajuan->judul}\") telah disetujui resmi oleh Kaprodi.",
                            'url'      => '/dashboardmahasiswa/pengajuan_judul',
                            'metadata' => [
                                'pengajuan_id' => $pengajuan->id,
                                'log_id'       => $log->id,
                                'event_code'   => 'EVT-06',
                            ],
                        ]
                    );
                }

                // 2. Notifikasi Dosen PA (Wajib dikirim sesuai Keputusan Bisnis 1)
                if ($dosenPaUser) {
                    $this->notificationService->send(
                        $dosenPaUser,
                        'pengajuan_judul',
                        "pengajuan_judul:{$pengajuan->id}:setujui_kaprodi:log_{$log->id}",
                        [
                            'title'    => 'Persetujuan Judul oleh Kaprodi',
                            'message'  => "Judul skripsi mahasiswa bimbingan Anda {$mahasiswaNama} (\"{$pengajuan->judul}\") telah disetujui resmi oleh Kaprodi.",
                            'url'      => '/dashboarddosen/pembimbing_akademik',
                            'metadata' => [
                                'pengajuan_id' => $pengajuan->id,
                                'log_id'       => $log->id,
                                'event_code'   => 'EVT-06',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-06 untuk pengajuan [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-07: Kaprodi meminta revisi judul.
     * Penerima: Mahasiswa dan Dosen PA.
     * Keputusan Bisnis 1: Jika Dosen PA merangkap Kaprodi, TETAP kirim notifikasi ke Dosen PA.
     */
    public function dispatchEvt07KaprodiRevisi(PengajuanJudul $pengajuan, PengajuanJudulLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                $mahasiswaUser = $pengajuan->mahasiswa?->user;
                $mahasiswaNama = $pengajuan->mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $dosenPaUser   = $pengajuan->dosen_pa_id ? User::find($pengajuan->dosen_pa_id) : null;
                $catatan       = $log->catatan ? ": \"{$log->catatan}\"" : '.';

                // 1. Notifikasi Mahasiswa
                if ($mahasiswaUser) {
                    $this->notificationService->send(
                        $mahasiswaUser,
                        'pengajuan_judul',
                        "pengajuan_judul:{$pengajuan->id}:revisi_kaprodi:log_{$log->id}",
                        [
                            'title'    => 'Revisi Judul dari Kaprodi',
                            'message'  => "Kaprodi meminta revisi untuk judul skripsi Anda (\"{$pengajuan->judul}\"){$catatan}",
                            'url'      => '/dashboardmahasiswa/pengajuan_judul',
                            'metadata' => [
                                'pengajuan_id' => $pengajuan->id,
                                'log_id'       => $log->id,
                                'event_code'   => 'EVT-07',
                            ],
                        ]
                    );
                }

                // 2. Notifikasi Dosen PA (CC/info, wajib dikirim sesuai Keputusan Bisnis 1)
                if ($dosenPaUser) {
                    $this->notificationService->send(
                        $dosenPaUser,
                        'pengajuan_judul',
                        "pengajuan_judul:{$pengajuan->id}:revisi_kaprodi:log_{$log->id}",
                        [
                            'title'    => 'Kaprodi Meminta Revisi Judul Mahasiswa',
                            'message'  => "Kaprodi meminta revisi untuk judul skripsi mahasiswa bimbingan Anda {$mahasiswaNama} (\"{$pengajuan->judul}\"){$catatan}",
                            'url'      => '/dashboarddosen/pembimbing_akademik',
                            'metadata' => [
                                'pengajuan_id' => $pengajuan->id,
                                'log_id'       => $log->id,
                                'event_code'   => 'EVT-07',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-07 untuk pengajuan [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-08: Kaprodi menolak judul.
     * Penerima: Mahasiswa dan Dosen PA.
     * Keputusan Bisnis 1: Jika Dosen PA merangkap Kaprodi, TETAP kirim notifikasi ke Dosen PA.
     */
    public function dispatchEvt08KaprodiTolak(PengajuanJudul $pengajuan, PengajuanJudulLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                $mahasiswaUser = $pengajuan->mahasiswa?->user;
                $mahasiswaNama = $pengajuan->mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $dosenPaUser   = $pengajuan->dosen_pa_id ? User::find($pengajuan->dosen_pa_id) : null;
                $catatan       = $log->catatan ? ": \"{$log->catatan}\"" : '.';

                // 1. Notifikasi Mahasiswa
                if ($mahasiswaUser) {
                    $this->notificationService->send(
                        $mahasiswaUser,
                        'pengajuan_judul',
                        "pengajuan_judul:{$pengajuan->id}:tolak_kaprodi:log_{$log->id}",
                        [
                            'title'    => 'Judul Ditolak oleh Kaprodi',
                            'message'  => "Pengajuan judul Anda (\"{$pengajuan->judul}\") ditolak oleh Kaprodi{$catatan}",
                            'url'      => '/dashboardmahasiswa/pengajuan_judul',
                            'metadata' => [
                                'pengajuan_id' => $pengajuan->id,
                                'log_id'       => $log->id,
                                'event_code'   => 'EVT-08',
                            ],
                        ]
                    );
                }

                // 2. Notifikasi Dosen PA (CC/info, wajib dikirim sesuai Keputusan Bisnis 1)
                if ($dosenPaUser) {
                    $this->notificationService->send(
                        $dosenPaUser,
                        'pengajuan_judul',
                        "pengajuan_judul:{$pengajuan->id}:tolak_kaprodi:log_{$log->id}",
                        [
                            'title'    => 'Kaprodi Menolak Judul Mahasiswa',
                            'message'  => "Pengajuan judul mahasiswa bimbingan Anda {$mahasiswaNama} (\"{$pengajuan->judul}\") ditolak oleh Kaprodi{$catatan}",
                            'url'      => '/dashboarddosen/pembimbing_akademik',
                            'metadata' => [
                                'pengajuan_id' => $pengajuan->id,
                                'log_id'       => $log->id,
                                'event_code'   => 'EVT-08',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-08 untuk pengajuan [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-09: Mahasiswa mengirim pengajuan Dospem Proposal.
     * Penerima: Semua akun admin yang valid sesuai aturan aplikasi.
     */
    public function dispatchEvt09PengajuanDospemProposal(PengajuanDospem $pengajuan, PengajuanDospemLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                $mahasiswaNama = $pengajuan->mahasiswa?->nama_mahasiswa ?? $log->aktor_nama;
                $mahasiswaNim  = $pengajuan->mahasiswa?->NIM ?? $log->aktor_nomor_induk;

                $admins = User::where('role', 'admin')->whereHas('admin')->get();
                if ($admins->isEmpty()) {
                    $admins = User::where('role', 'admin')->get();
                }

                if ($admins->isEmpty()) {
                    Log::warning("EVT-09: Tidak ditemukan akun Admin aktif pada sistem.");
                    return;
                }

                $this->notificationService->sendToMany(
                    $admins,
                    'pengajuan_dospem',
                    "pengajuan_dospem:{$pengajuan->id}:submit:log_{$log->id}",
                    [
                        'title'    => 'Pengajuan Pembimbing Proposal Baru',
                        'message'  => "Mahasiswa {$mahasiswaNama} ({$mahasiswaNim}) mengajukan penetapan Dosen Pembimbing Proposal.",
                        'url'      => '/dashboardadmin/penetapan_dospem',
                        'metadata' => [
                            'pengajuan_dospem_id' => $pengajuan->id,
                            'log_id'              => $log->id,
                            'skripsi_id'          => $pengajuan->skripsi_id,
                            'event_code'          => 'EVT-09',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-09 untuk pengajuan dospem [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-10: Admin menetapkan Dospem Proposal.
     * Penerima: Mahasiswa dan Dosen yang ditetapkan.
     */
    public function dispatchEvt10AdminTetapkanDospem(PengajuanDospem $pengajuan, PengajuanDospemLog $log, Dosen $dosen): void
    {
        DB::afterCommit(function () use ($pengajuan, $log, $dosen) {
            try {
                $mahasiswaUser = $pengajuan->mahasiswa?->user;
                $mahasiswaNama = $pengajuan->mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $mahasiswaNim  = $pengajuan->mahasiswa?->NIM ?? '-';

                // 1. Notifikasi Mahasiswa
                if ($mahasiswaUser) {
                    $this->notificationService->send(
                        $mahasiswaUser,
                        'pengajuan_dospem',
                        "pengajuan_dospem:{$pengajuan->id}:tetapkan:log_{$log->id}",
                        [
                            'title'    => 'Dosen Pembimbing Proposal Ditetapkan',
                            'message'  => "Dosen Pembimbing Proposal Anda telah ditetapkan: {$dosen->nama_dosen}.",
                            'url'      => '/dashboardmahasiswa/pengajuan_dospem',
                            'metadata' => [
                                'pengajuan_dospem_id' => $pengajuan->id,
                                'dosen_id'            => $dosen->id_dosen,
                                'log_id'              => $log->id,
                                'event_code'          => 'EVT-10',
                            ],
                        ]
                    );
                }

                // 2. Notifikasi Dosen yang ditetapkan
                $dosenUser = $dosen->user;
                if ($dosenUser) {
                    $this->notificationService->send(
                        $dosenUser,
                        'pengajuan_dospem',
                        "pengajuan_dospem:{$pengajuan->id}:tetapkan:log_{$log->id}",
                        [
                            'title'    => 'Penetapan Bimbingan Proposal Baru',
                            'message'  => "Anda telah ditetapkan oleh Administrator sebagai Dosen Pembimbing Proposal untuk mahasiswa {$mahasiswaNama} ({$mahasiswaNim}).",
                            'url'      => '/dashboarddosen/pembimbing_skripsi',
                            'metadata' => [
                                'pengajuan_dospem_id' => $pengajuan->id,
                                'skripsi_id'          => $pengajuan->skripsi_id,
                                'log_id'              => $log->id,
                                'event_code'          => 'EVT-10',
                            ],
                        ]
                    );
                } else {
                    Log::warning("EVT-10: Akun user untuk dosen [ID: {$dosen->id_dosen}] tidak ditemukan.");
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-10 untuk pengajuan dospem [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-11: Admin menolak pengajuan Dospem Proposal.
     * Penerima: Mahasiswa.
     */
    public function dispatchEvt11AdminTolakDospem(PengajuanDospem $pengajuan, PengajuanDospemLog $log): void
    {
        DB::afterCommit(function () use ($pengajuan, $log) {
            try {
                $mahasiswaUser = $pengajuan->mahasiswa?->user;
                if (!$mahasiswaUser) {
                    Log::warning("EVT-11: Akun user mahasiswa tidak ditemukan untuk pengajuan dospem [{$pengajuan->id}].");
                    return;
                }

                $catatan = $log->catatan ? ": \"{$log->catatan}\"" : '.';

                $this->notificationService->send(
                    $mahasiswaUser,
                    'pengajuan_dospem',
                    "pengajuan_dospem:{$pengajuan->id}:tolak:log_{$log->id}",
                    [
                        'title'    => 'Pengajuan Pembimbing Proposal Ditolak',
                        'message'  => "Pengajuan Dosen Pembimbing Proposal Anda ditolak oleh Administrator{$catatan}",
                        'url'      => '/dashboardmahasiswa/pengajuan_dospem',
                        'metadata' => [
                            'pengajuan_dospem_id' => $pengajuan->id,
                            'log_id'              => $log->id,
                            'event_code'          => 'EVT-11',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-11 untuk pengajuan dospem [{$pengajuan->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * Helper privat untuk me-resolve user Kaprodi aktif berdasarkan program studi.
     */
    protected function resolveActiveKaprodiUser(?string $prodi): ?User
    {
        if (empty($prodi)) {
            return null;
        }

        $today = now()->toDateString();

        $penugasan = PenugasanKaprodi::with('dosen.user')
            ->where('prodi', $prodi)
            ->where('is_aktif', true)
            ->where('tanggal_mulai', '<=', $today)
            ->where(function ($q) use ($today) {
                $q->whereNull('tanggal_selesai')
                  ->orWhere('tanggal_selesai', '>=', $today);
            })
            ->first();

        return $penugasan?->dosen?->user;
    }

    /**
     * EVT-SEMPRO-01: Mahasiswa mengajukan pendaftaran Seminar Proposal baru.
     * Penerima: Semua akun Admin aktif.
     */
    public function dispatchEvtSemproSubmitBaru(Sempro $sempro, SemproLog $log): void
    {
        DB::afterCommit(function () use ($sempro, $log) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa'])->find($sempro->id_sempro) ?? $sempro;
                $admins = $this->resolveActiveAdminUsers();
                if ($admins->isEmpty()) {
                    Log::warning("SEMPRO-01 dilewati: Tidak ditemukan akun Admin aktif.");
                    return;
                }

                $mahasiswaNama = $fresh->skripsi?->mahasiswa?->nama_mahasiswa ?? $log->aktor_nama;
                $mahasiswaNim  = $fresh->skripsi?->mahasiswa?->NIM ?? '-';

                $this->notificationService->sendToMany(
                    $admins,
                    'sempro',
                    "sempro:{$fresh->id_sempro}:submit:log_{$log->id}",
                    [
                        'title'    => 'Pendaftaran Sempro Baru',
                        'message'  => "Mahasiswa {$mahasiswaNama} ({$mahasiswaNim}) mengajukan pendaftaran Seminar Proposal beserta 9 berkas persyaratan.",
                        'url'      => '/dashboardadmin/manajemen_sempro',
                        'metadata' => [
                            'sempro_id'  => $fresh->id_sempro,
                            'skripsi_id' => $fresh->id_skripsi,
                            'log_id'     => $log->id,
                            'event_code' => 'EVT-SEMPRO-01',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-01 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-02: Mahasiswa mengirim ulang berkas revisi Sempro.
     * Penerima: Semua akun Admin aktif.
     */
    public function dispatchEvtSemproSubmitRevisi(Sempro $sempro, SemproLog $log): void
    {
        DB::afterCommit(function () use ($sempro, $log) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa'])->find($sempro->id_sempro) ?? $sempro;
                $admins = $this->resolveActiveAdminUsers();
                if ($admins->isEmpty()) {
                    Log::warning("SEMPRO-02 dilewati: Tidak ditemukan akun Admin aktif.");
                    return;
                }

                $mahasiswaNama = $fresh->skripsi?->mahasiswa?->nama_mahasiswa ?? $log->aktor_nama;
                $mahasiswaNim  = $fresh->skripsi?->mahasiswa?->NIM ?? '-';

                $this->notificationService->sendToMany(
                    $admins,
                    'sempro',
                    "sempro:{$fresh->id_sempro}:resubmit:log_{$log->id}",
                    [
                        'title'    => 'Revisi Berkas Sempro Dikirim',
                        'message'  => "Mahasiswa {$mahasiswaNama} ({$mahasiswaNim}) mengirimkan perbaikan berkas Seminar Proposal untuk diverifikasi ulang.",
                        'url'      => '/dashboardadmin/manajemen_sempro',
                        'metadata' => [
                            'sempro_id'  => $fresh->id_sempro,
                            'skripsi_id' => $fresh->id_skripsi,
                            'log_id'     => $log->id,
                            'event_code' => 'EVT-SEMPRO-02',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-02 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-03: Admin mengembalikan pendaftaran Sempro untuk revisi berkas.
     * Penerima: Mahasiswa.
     */
    public function dispatchEvtSemproMintaRevisi(Sempro $sempro, SemproLog $log): void
    {
        DB::afterCommit(function () use ($sempro, $log) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa.user'])->find($sempro->id_sempro) ?? $sempro;
                $mahasiswaUser = $fresh->skripsi?->mahasiswa?->user;
                if (!$mahasiswaUser) {
                    Log::warning("SEMPRO-03: Akun user mahasiswa tidak ditemukan untuk sempro [{$sempro->id_sempro}].");
                    return;
                }

                $catatan = $log->catatan ? ": \"{$log->catatan}\"" : '.';

                $this->notificationService->send(
                    $mahasiswaUser,
                    'sempro',
                    "sempro:{$fresh->id_sempro}:minta_revisi:log_{$log->id}",
                    [
                        'title'    => 'Berkas Sempro Perlu Revisi',
                        'message'  => "Pendaftaran Seminar Proposal Anda dikembalikan untuk perbaikan berkas{$catatan}",
                        'url'      => '/dashboardmahasiswa/sempro',
                        'metadata' => [
                            'sempro_id'  => $fresh->id_sempro,
                            'log_id'     => $log->id,
                            'event_code' => 'EVT-SEMPRO-03',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-03 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-04: Admin menolak pendaftaran Sempro.
     * Penerima: Mahasiswa.
     */
    public function dispatchEvtSemproTolak(Sempro $sempro, SemproLog $log): void
    {
        DB::afterCommit(function () use ($sempro, $log) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa.user'])->find($sempro->id_sempro) ?? $sempro;
                $mahasiswaUser = $fresh->skripsi?->mahasiswa?->user;
                if (!$mahasiswaUser) {
                    Log::warning("SEMPRO-04: Akun user mahasiswa tidak ditemukan untuk sempro [{$sempro->id_sempro}].");
                    return;
                }

                $catatan = $log->catatan ? ": \"{$log->catatan}\"" : '.';

                $this->notificationService->send(
                    $mahasiswaUser,
                    'sempro',
                    "sempro:{$fresh->id_sempro}:tolak:log_{$log->id}",
                    [
                        'title'    => 'Pendaftaran Sempro Ditolak',
                        'message'  => "Pendaftaran Seminar Proposal Anda ditolak oleh Administrator{$catatan}",
                        'url'      => '/dashboardmahasiswa/sempro',
                        'metadata' => [
                            'sempro_id'  => $fresh->id_sempro,
                            'log_id'     => $log->id,
                            'event_code' => 'EVT-SEMPRO-04',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-04 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-05: Admin menyetujui 9 berkas Sempro (menunggu penjadwalan terpisah).
     * Penerima: Mahasiswa.
     */
    public function dispatchEvtSemproSetujuiBerkas(Sempro $sempro, SemproLog $log): void
    {
        DB::afterCommit(function () use ($sempro, $log) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa.user'])->find($sempro->id_sempro) ?? $sempro;
                $mahasiswaUser = $fresh->skripsi?->mahasiswa?->user;
                if (!$mahasiswaUser) {
                    Log::warning("SEMPRO-05: Akun user mahasiswa tidak ditemukan untuk sempro [{$sempro->id_sempro}].");
                    return;
                }

                $this->notificationService->send(
                    $mahasiswaUser,
                    'sempro',
                    "sempro:{$fresh->id_sempro}:setujui_berkas:log_{$log->id}",
                    [
                        'title'    => 'Berkas Sempro Disetujui',
                        'message'  => 'Seluruh 9 berkas persyaratan Seminar Proposal Anda telah diverifikasi dan disetujui. Saat ini menunggu penetapan jadwal dan dosen penguji.',
                        'url'      => '/dashboardmahasiswa/sempro',
                        'metadata' => [
                            'sempro_id'  => $fresh->id_sempro,
                            'log_id'     => $log->id,
                            'event_code' => 'EVT-SEMPRO-05',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-05 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-06: Admin menetapkan jadwal & 2 dosen penguji Sempro.
     * Penerima: Mahasiswa, Penguji 1, Penguji 2, dan Dosen Pembimbing Proposal aktif.
     */
    public function dispatchEvtSemproTerjadwal(Sempro $sempro, SemproLog $log): void
    {
        DB::afterCommit(function () use ($sempro, $log) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa.user', 'pengujiSempro.dosen.user'])->find($sempro->id_sempro) ?? $sempro;
                $mahasiswa = $fresh->skripsi?->mahasiswa;
                $mahasiswaNama = $mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $mahasiswaNim = $mahasiswa?->NIM ?? '-';
                $jadwalRingkas = $this->formatSemproScheduleSummary($fresh);
                $examinerNames = $fresh->pengujiSempro
                    ->sortBy('peran')
                    ->map(fn ($p) => $p->dosen?->nama_dosen)
                    ->filter()
                    ->values()
                    ->all();
                $examinerText = !empty($examinerNames) ? ' Penguji: ' . implode(' & ', $examinerNames) . '.' : '';
                $identity = "sempro:{$fresh->id_sempro}:terjadwal:log_{$log->id}";

                if ($mahasiswa?->user) {
                    $this->notificationService->send(
                        $mahasiswa->user,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Jadwal Seminar Proposal Ditetapkan',
                            'message'  => "Seminar Proposal Anda dijadwalkan pada {$jadwalRingkas}.{$examinerText}",
                            'url'      => '/dashboardmahasiswa/sempro',
                            'metadata' => [
                                'sempro_id'  => $fresh->id_sempro,
                                'log_id'     => $log->id,
                                'event_code' => 'EVT-SEMPRO-06',
                            ],
                        ]
                    );
                }

                foreach ($fresh->pengujiSempro as $penguji) {
                    $dosenUser = $penguji->dosen?->user;
                    if (!$dosenUser) {
                        continue;
                    }
                    $peranLabel = $penguji->peran === 'penguji 1' ? 'Penguji 1' : 'Penguji 2';
                    $this->notificationService->send(
                        $dosenUser,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Penugasan Penguji Seminar Proposal',
                            'message'  => "Anda ditetapkan sebagai {$peranLabel} Seminar Proposal untuk {$mahasiswaNama} ({$mahasiswaNim}) pada {$jadwalRingkas}.",
                            'url'      => '/dashboarddosen/penguji',
                            'metadata' => [
                                'sempro_id'  => $fresh->id_sempro,
                                'peran'      => $penguji->peran,
                                'log_id'     => $log->id,
                                'event_code' => 'EVT-SEMPRO-06',
                            ],
                        ]
                    );
                }

                foreach ($this->resolveActiveProposalAdvisorUsers((int) $fresh->id_skripsi) as $advisorUser) {
                    $this->notificationService->send(
                        $advisorUser,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Jadwal Sempro Mahasiswa Bimbingan',
                            'message'  => "Mahasiswa bimbingan Anda, {$mahasiswaNama} ({$mahasiswaNim}), dijadwalkan Seminar Proposal pada {$jadwalRingkas}.{$examinerText}",
                            'url'      => '/dashboarddosen/pembimbing_skripsi',
                            'metadata' => [
                                'sempro_id'  => $fresh->id_sempro,
                                'log_id'     => $log->id,
                                'event_code' => 'EVT-SEMPRO-06',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-06 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-07: Admin memperbarui jadwal dan/atau penguji pada pendaftaran TERJADWAL.
     * Penerima: Mahasiswa, Penguji 1/2 aktif, Penguji lama yang digantikan, dan Pembimbing Proposal aktif.
     *
     * @param  array<int, int>  $previousExaminerIds
     */
    public function dispatchEvtSemproPerbaruiJadwal(Sempro $sempro, SemproLog $log, array $previousExaminerIds = []): void
    {
        DB::afterCommit(function () use ($sempro, $log, $previousExaminerIds) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa.user', 'pengujiSempro.dosen.user'])->find($sempro->id_sempro) ?? $sempro;
                $mahasiswa = $fresh->skripsi?->mahasiswa;
                $mahasiswaNama = $mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $mahasiswaNim = $mahasiswa?->NIM ?? '-';
                $jadwalRingkas = $this->formatSemproScheduleSummary($fresh);
                $examinerNames = $fresh->pengujiSempro
                    ->sortBy('peran')
                    ->map(fn ($p) => $p->dosen?->nama_dosen)
                    ->filter()
                    ->values()
                    ->all();
                $examinerText = !empty($examinerNames) ? ' Penguji: ' . implode(' & ', $examinerNames) . '.' : '';
                $identity = "sempro:{$fresh->id_sempro}:perbarui_jadwal:log_{$log->id}";

                if ($mahasiswa?->user) {
                    $this->notificationService->send(
                        $mahasiswa->user,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Pembaruan Jadwal / Penguji Sempro',
                            'message'  => "Jadwal atau penguji Seminar Proposal Anda diperbarui menjadi {$jadwalRingkas}.{$examinerText}",
                            'url'      => '/dashboardmahasiswa/sempro',
                            'metadata' => [
                                'sempro_id'  => $fresh->id_sempro,
                                'log_id'     => $log->id,
                                'event_code' => 'EVT-SEMPRO-07',
                            ],
                        ]
                    );
                }

                $currentExaminerDosenIds = [];
                foreach ($fresh->pengujiSempro as $penguji) {
                    $currentExaminerDosenIds[] = (int) $penguji->id_dosen;
                    $dosenUser = $penguji->dosen?->user;
                    if (!$dosenUser) {
                        continue;
                    }
                    $peranLabel = $penguji->peran === 'penguji 1' ? 'Penguji 1' : 'Penguji 2';
                    $this->notificationService->send(
                        $dosenUser,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Pembaruan Jadwal Penguji Sempro',
                            'message'  => "Tugas {$peranLabel} Seminar Proposal {$mahasiswaNama} ({$mahasiswaNim}) diperbarui: {$jadwalRingkas}.",
                            'url'      => '/dashboarddosen/penguji',
                            'metadata' => [
                                'sempro_id'  => $fresh->id_sempro,
                                'peran'      => $penguji->peran,
                                'log_id'     => $log->id,
                                'event_code' => 'EVT-SEMPRO-07',
                            ],
                        ]
                    );
                }

                $replacedDosenIds = array_values(array_diff(
                    array_map('intval', $previousExaminerIds),
                    $currentExaminerDosenIds
                ));
                if (!empty($replacedDosenIds)) {
                    $replacedUsers = Dosen::with('user')
                        ->whereIn('id_dosen', $replacedDosenIds)
                        ->get()
                        ->pluck('user')
                        ->filter();

                    foreach ($replacedUsers as $oldExaminerUser) {
                        $this->notificationService->send(
                            $oldExaminerUser,
                            'sempro',
                            $identity,
                            [
                                'title'    => 'Pengalihan Tugas Penguji Sempro',
                                'message'  => "Penugasan Anda sebagai penguji Seminar Proposal {$mahasiswaNama} ({$mahasiswaNim}) telah dialihkan kepada dosen lain oleh Administrator.",
                                'url'      => '/dashboarddosen/penguji',
                                'metadata' => [
                                    'sempro_id'  => $fresh->id_sempro,
                                    'log_id'     => $log->id,
                                    'event_code' => 'EVT-SEMPRO-07',
                                ],
                            ]
                        );
                    }
                }

                foreach ($this->resolveActiveProposalAdvisorUsers((int) $fresh->id_skripsi) as $advisorUser) {
                    $this->notificationService->send(
                        $advisorUser,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Perubahan Jadwal Sempro Bimbingan',
                            'message'  => "Jadwal Seminar Proposal {$mahasiswaNama} ({$mahasiswaNim}) diperbarui menjadi {$jadwalRingkas}.{$examinerText}",
                            'url'      => '/dashboarddosen/pembimbing_skripsi',
                            'metadata' => [
                                'sempro_id'  => $fresh->id_sempro,
                                'log_id'     => $log->id,
                                'event_code' => 'EVT-SEMPRO-07',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-07 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-08: Admin menetapkan hasil akhir Seminar Proposal ('lulus' / 'tidak lulus').
     * Penerima: Mahasiswa dan Dosen Pembimbing Proposal aktif.
     */
    public function dispatchEvtSemproHasil(Sempro $sempro, SemproLog $log, string $statusHasil): void
    {
        DB::afterCommit(function () use ($sempro, $log, $statusHasil) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa.user', 'pengujiSempro.dosen.user'])->find($sempro->id_sempro) ?? $sempro;
                $mahasiswa = $fresh->skripsi?->mahasiswa;
                $mahasiswaNama = $mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $mahasiswaNim = $mahasiswa?->NIM ?? '-';
                $isLulus = $statusHasil === 'lulus';
                $hasilLabel = $isLulus ? 'LULUS' : 'TIDAK LULUS';
                $catatan = $log->catatan ? " Catatan: \"{$log->catatan}\"" : '';
                $identity = "sempro:{$fresh->id_sempro}:hasil:log_{$log->id}";

                if ($mahasiswa?->user) {
                    $this->notificationService->send(
                        $mahasiswa->user,
                        'sempro',
                        $identity,
                        [
                            'title'    => $isLulus ? 'Lulus Seminar Proposal' : 'Hasil Seminar Proposal: Tidak Lulus',
                            'message'  => $isLulus
                                ? "Selamat! Anda dinyatakan LULUS Seminar Proposal.{$catatan}"
                                : "Hasil Seminar Proposal Anda dinyatakan TIDAK LULUS. Anda dapat mengajukan pendaftaran ulang setelah melengkapi perbaikan.{$catatan}",
                            'url'      => '/dashboardmahasiswa/sempro',
                            'metadata' => [
                                'sempro_id'    => $fresh->id_sempro,
                                'status_sempro'=> $statusHasil,
                                'log_id'       => $log->id,
                                'event_code'   => 'EVT-SEMPRO-08',
                            ],
                        ]
                    );
                }

                foreach ($this->resolveActiveProposalAdvisorUsers((int) $fresh->id_skripsi) as $advisorUser) {
                    $this->notificationService->send(
                        $advisorUser,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Hasil Sempro Mahasiswa Bimbingan',
                            'message'  => "Mahasiswa bimbingan Anda, {$mahasiswaNama} ({$mahasiswaNim}), dinyatakan {$hasilLabel} pada Seminar Proposal.{$catatan}",
                            'url'      => '/dashboarddosen/pembimbing_skripsi',
                            'metadata' => [
                                'sempro_id'     => $fresh->id_sempro,
                                'status_sempro' => $statusHasil,
                                'log_id'        => $log->id,
                                'event_code'    => 'EVT-SEMPRO-08',
                            ],
                        ]
                    );
                }

                foreach ($fresh->pengujiSempro as $penguji) {
                    $pengujiUser = $penguji->dosen?->user;
                    if (!$pengujiUser) {
                        continue;
                    }
                    $this->notificationService->send(
                        $pengujiUser,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Hasil Sempro Disahkan Admin',
                            'message'  => "Hasil Seminar Proposal {$mahasiswaNama} ({$mahasiswaNim}) telah disahkan Admin dengan keputusan {$hasilLabel}.{$catatan}",
                            'url'      => '/dashboarddosen/penguji',
                            'metadata' => [
                                'sempro_id'     => $fresh->id_sempro,
                                'status_sempro' => $statusHasil,
                                'log_id'        => $log->id,
                                'event_code'    => 'EVT-SEMPRO-08',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-08 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-09: Seluruh penilai wajib (Penguji 1, Penguji 2, Pembimbing) telah mengirim nilai.
     * Penerima: Penguji 1 (Ketua Tim Penguji) untuk menyusun/memfinalisasi Berita Acara.
     */
    public function dispatchEvtSemproPenilaianLengkap(Sempro $sempro, SemproLog $log): void
    {
        DB::afterCommit(function () use ($sempro, $log) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa', 'pengujiSempro.dosen.user'])->find($sempro->id_sempro) ?? $sempro;
                $mhs = $fresh->skripsi?->mahasiswa;
                $mahasiswaNama = $mhs?->nama_mahasiswa ?? 'Mahasiswa';
                $mahasiswaNim = $mhs?->NIM ?? '-';

                $penguji1 = $fresh->pengujiSempro->firstWhere('peran', 'penguji 1');
                $penguji1User = $penguji1?->dosen?->user;
                if (!$penguji1User) {
                    return;
                }

                $this->notificationService->send(
                    $penguji1User,
                    'sempro',
                    "sempro:{$fresh->id_sempro}:penilaian_lengkap:log_{$log->id}",
                    [
                        'title'    => 'Penilaian Sempro Telah Lengkap',
                        'message'  => "Seluruh penilai Seminar Proposal {$mahasiswaNama} ({$mahasiswaNim}) telah mengirim nilai. Silakan lengkapi notulen dan finalisasi Berita Acara Ujian.",
                        'url'      => '/dashboarddosen/penguji',
                        'metadata' => [
                            'sempro_id'  => $fresh->id_sempro,
                            'log_id'     => $log->id,
                            'event_code' => 'EVT-SEMPRO-09',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-09 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SEMPRO-10: Penguji 1 memfinalisasi Berita Acara Ujian Sempro.
     * Penerima: Seluruh Admin aktif di /dashboardadmin/berita_acara.
     */
    public function dispatchEvtSemproBeritaAcaraFinal(Sempro $sempro, SemproLog $log): void
    {
        DB::afterCommit(function () use ($sempro, $log) {
            try {
                $fresh = Sempro::with(['skripsi.mahasiswa', 'beritaAcara'])->find($sempro->id_sempro) ?? $sempro;
                $mhs = $fresh->skripsi?->mahasiswa;
                $mahasiswaNama = $mhs?->nama_mahasiswa ?? 'Mahasiswa';
                $mahasiswaNim = $mhs?->NIM ?? '-';
                $ba = $fresh->beritaAcara;
                $nilaiStr = $ba ? number_format((float) $ba->nilai_akhir, 2, ',', '.') . " ({$ba->nilai_huruf})" : '-';
                $identity = "sempro:{$fresh->id_sempro}:ba_final:log_{$log->id}";

                foreach ($this->resolveActiveAdminUsers() as $adminUser) {
                    $this->notificationService->send(
                        $adminUser,
                        'sempro',
                        $identity,
                        [
                            'title'    => 'Berita Acara Sempro Siap Disahkan',
                            'message'  => "Berita Acara Seminar Proposal {$mahasiswaNama} ({$mahasiswaNim}) telah difinalisasi Ketua Penguji dengan nilai {$nilaiStr} dan menunggu pengesahan akhir Anda.",
                            'url'      => '/dashboardadmin/berita_acara',
                            'metadata' => [
                                'sempro_id'  => $fresh->id_sempro,
                                'log_id'     => $log->id,
                                'event_code' => 'EVT-SEMPRO-10',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SEMPRO-10 untuk sempro [{$sempro->id_sempro}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * Helper privat mengambil seluruh akun User Admin aktif.
     */
    protected function resolveActiveAdminUsers(): Collection
    {
        $admins = collect();
        if (Schema::hasTable('admin')) {
            $admins = User::where('role', 'admin')->whereHas('admin')->get();
        }
        if ($admins->isEmpty()) {
            $admins = User::where('role', 'admin')->get();
        }

        return $admins;
    }

    /**
     * Helper privat mengambil user Dosen Pembimbing Proposal aktif untuk suatu skripsi.
     */
    protected function resolveActiveProposalAdvisorUsers(int $skripsiId): Collection
    {
        return PenugasanPembimbing::with('dosen.user')
            ->where('skripsi_id', $skripsiId)
            ->where('tahap', 'proposal')
            ->where('status_penugasan', 'AKTIF')
            ->get()
            ->map(fn ($p) => $p->dosen?->user)
            ->filter()
            ->unique('id')
            ->values();
    }

    protected function formatSemproScheduleSummary(Sempro $sempro): string
    {
        $tanggal = $sempro->tanggal_sempro
            ? Carbon::parse($sempro->tanggal_sempro)->locale('id')->translatedFormat('d M Y')
            : '-';
        $waktu = $sempro->waktu_sempro ? "{$sempro->waktu_sempro} WIB" : '-';
        $ruangan = $sempro->ruangan ?: '-';

        return "{$tanggal} pukul {$waktu} di {$ruangan}";
    }

    /**
     * EVT-SK-01: Mahasiswa mengunggah dokumen SK Pembimbing Skripsi (baru atau revisi).
     * Penerima: Seluruh Admin aktif.
     */
    public function dispatchEvtSkDokumenDiupload(SkSkripsiDokumen $dokumen, bool $isRevision = false): void
    {
        DB::afterCommit(function () use ($dokumen, $isRevision) {
            try {
                $fresh = SkSkripsiDokumen::with(['mahasiswa', 'dosen1Usulan', 'dosen2Usulan'])->find($dokumen->id) ?? $dokumen;
                $mhsNama = $fresh->mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $mhsNim = $fresh->mahasiswa?->NIM ?? '-';
                $labelAction = $isRevision ? "Revisi SK Pembimbing Skripsi (v{$fresh->versi_ke})" : 'Pengajuan SK Pembimbing Skripsi Baru';
                $msgPrefix = $isRevision
                    ? "Mahasiswa {$mhsNama} ({$mhsNim}) mengunggah revisi v{$fresh->versi_ke} SK Pembimbing Skripsi"
                    : "Mahasiswa {$mhsNama} ({$mhsNim}) mengunggah SK Pembimbing Skripsi baru";

                $identity = "sk_dokumen:{$fresh->id}:upload:v{$fresh->versi_ke}";
                foreach ($this->resolveActiveAdminUsers() as $adminUser) {
                    $this->notificationService->send(
                        $adminUser,
                        'pengajuan_dospem_skripsi',
                        $identity,
                        [
                            'title'    => $labelAction,
                            'message'  => "{$msgPrefix} (No. {$fresh->nomor_sk}) dan menunggu verifikasi Administrator.",
                            'url'      => '/dashboardadmin/penetapan_dospem',
                            'metadata' => [
                                'sk_dokumen_id' => $fresh->id,
                                'skripsi_id'    => $fresh->skripsi_id,
                                'versi_ke'      => $fresh->versi_ke,
                                'is_revision'   => $isRevision,
                                'event_code'    => 'EVT-SK-01',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SK-01 untuk sk_dokumen [{$dokumen->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SK-02: Admin mengembalikan (PERLU_PERBAIKAN) atau menolak (DITOLAK) dokumen SK Pembimbing Skripsi.
     * Penerima: Mahasiswa pemilik SK.
     */
    public function dispatchEvtSkDokumenDikembalikan(SkSkripsiDokumen $dokumen): void
    {
        DB::afterCommit(function () use ($dokumen) {
            try {
                $fresh = SkSkripsiDokumen::with(['mahasiswa.user'])->find($dokumen->id) ?? $dokumen;
                $mahasiswaUser = $fresh->mahasiswa?->user;
                if (!$mahasiswaUser) {
                    return;
                }

                $isRejected = $fresh->status_dokumen === 'DITOLAK';
                $title = $isRejected
                    ? 'Dokumen SK Pembimbing Skripsi Ditolak'
                    : 'Dokumen SK Pembimbing Skripsi Perlu Perbaikan';
                $catatan = $fresh->catatan_admin ? " Catatan Admin: {$fresh->catatan_admin}" : '';
                $message = $isRejected
                    ? "Dokumen SK nomor {$fresh->nomor_sk} ditolak oleh Administrator.{$catatan}"
                    : "Dokumen SK nomor {$fresh->nomor_sk} dikembalikan untuk perbaikan. Silakan unggah ulang revisi SK sesuai catatan Administrator.{$catatan}";

                $this->notificationService->send(
                    $mahasiswaUser,
                    'pengajuan_dospem_skripsi',
                    "sk_dokumen:{$fresh->id}:status:{$fresh->status_dokumen}:v{$fresh->versi_ke}",
                    [
                        'title'    => $title,
                        'message'  => $message,
                        'url'      => '/dashboardmahasiswa/pengajuan_dospem',
                        'metadata' => [
                            'sk_dokumen_id'  => $fresh->id,
                            'skripsi_id'     => $fresh->skripsi_id,
                            'status_dokumen' => $fresh->status_dokumen,
                            'event_code'     => 'EVT-SK-02',
                        ],
                    ]
                );
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SK-02 untuk sk_dokumen [{$dokumen->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }

    /**
     * EVT-SK-03: Admin mengesahkan SK Pembimbing Skripsi & menetapkan Dospem 1 dan Dospem 2 secara atomik.
     * Penerima: Mahasiswa, Dosen Pembimbing 1, dan Dosen Pembimbing 2.
     */
    public function dispatchEvtDospemSkripsiDitetapkan(
        SkSkripsiDokumen $dokumen,
        PenugasanPembimbing $pembimbing1,
        PenugasanPembimbing $pembimbing2
    ): void {
        DB::afterCommit(function () use ($dokumen, $pembimbing1, $pembimbing2) {
            try {
                $fresh = SkSkripsiDokumen::with(['mahasiswa.user'])->find($dokumen->id) ?? $dokumen;
                $p1 = PenugasanPembimbing::with('dosen.user')->find($pembimbing1->id) ?? $pembimbing1;
                $p2 = PenugasanPembimbing::with('dosen.user')->find($pembimbing2->id) ?? $pembimbing2;

                $mhsNama = $fresh->mahasiswa?->nama_mahasiswa ?? 'Mahasiswa';
                $mhsNim = $fresh->mahasiswa?->NIM ?? '-';
                $d1Nama = $p1->dosen?->nama_dosen ?? 'Pembimbing 1';
                $d2Nama = $p2->dosen?->nama_dosen ?? 'Pembimbing 2';

                $mhsUser = $fresh->mahasiswa?->user;
                if ($mhsUser) {
                    $this->notificationService->send(
                        $mhsUser,
                        'pengajuan_dospem_skripsi',
                        "sk_dokumen:{$fresh->id}:verified:mhs",
                        [
                            'title'    => 'Dosen Pembimbing Skripsi Ditetapkan',
                            'message'  => "SK No. {$fresh->nomor_sk} telah disahkan. Pembimbing Skripsi Anda: 1) {$d1Nama}, 2) {$d2Nama}. Ruang B-CHAT Skripsi kini tersedia untuk bimbingan.",
                            'url'      => '/dashboardmahasiswa/bimbingan',
                            'metadata' => [
                                'sk_dokumen_id'   => $fresh->id,
                                'skripsi_id'      => $fresh->skripsi_id,
                                'pembimbing_1_id' => $p1->dosen_id,
                                'pembimbing_2_id' => $p2->dosen_id,
                                'event_code'      => 'EVT-SK-03',
                            ],
                        ]
                    );
                }

                foreach ([1 => $p1, 2 => $p2] as $ke => $assignment) {
                    $dosenUser = $assignment->dosen?->user;
                    if (!$dosenUser) {
                        continue;
                    }

                    $peranLabel = $ke === 1 ? 'Dosen Pembimbing 1 (Utama)' : 'Dosen Pembimbing 2 (Pendamping)';
                    $this->notificationService->send(
                        $dosenUser,
                        'pengajuan_dospem_skripsi',
                        "sk_dokumen:{$fresh->id}:verified:dosen_ke_{$ke}",
                        [
                            'title'    => "Penetapan {$peranLabel} Skripsi",
                            'message'  => "Anda telah ditetapkan sebagai {$peranLabel} untuk mahasiswa {$mhsNama} ({$mhsNim}) berdasarkan SK No. {$fresh->nomor_sk}. Ruang bimbingan E2EE telah aktif.",
                            'url'      => '/dashboarddosen/pembimbing_skripsi',
                            'metadata' => [
                                'sk_dokumen_id' => $fresh->id,
                                'skripsi_id'    => $fresh->skripsi_id,
                                'pembimbing_ke' => $ke,
                                'penugasan_id'  => $assignment->id,
                                'event_code'    => 'EVT-SK-03',
                            ],
                        ]
                    );
                }
            } catch (\Throwable $e) {
                Log::error("Gagal mengirim notifikasi EVT-SK-03 untuk sk_dokumen [{$dokumen->id}]: " . $e->getMessage(), [
                    'exception' => $e,
                ]);
            }
        });
    }
}
