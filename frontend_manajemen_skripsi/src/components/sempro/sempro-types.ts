import { sanitizePublicApiErrorMessage } from '../../lib/api-error-sanitizer';

export type SemproPendaftaranStatus =
  | 'MENUNGGU_VERIFIKASI'
  | 'REVISI_BERKAS'
  | 'BERKAS_DISETUJUI'
  | 'TERJADWAL'
  | 'DITOLAK'
  | 'SELESAI';

export type SemproDokumenStatus =
  | 'MENUNGGU_PEMERIKSAAN'
  | 'TERVERIFIKASI'
  | 'PERLU_PERBAIKAN'
  | 'DITOLAK';

export interface SemproAlternatifOption {
  kode: string;
  label: string;
}

export interface SemproSlotDefinition {
  kode: string;
  urutan: number;
  nama: string;
  aturan: string;
  mimes: string[];
  max_size_bytes?: number;
  alternatif: SemproAlternatifOption[] | null;
}

export interface SemproDokumenItem {
  id: number;
  sempro_id: number;
  slot_kode: string;
  jenis_alternatif?: string | null;
  versi_ke: number;
  is_terkini: boolean;
  file_mime: string;
  file_ext: string;
  file_size_bytes: number;
  status_dokumen: SemproDokumenStatus;
  catatan_admin?: string | null;
  diperiksa_at?: string | null;
  created_at?: string | null;
}

export interface SemproLogItem {
  id: number;
  sempro_id: number;
  aktor_nama: string;
  aktor_role: string;
  tindakan: string;
  status_sebelum?: string | null;
  status_sesudah: string;
  catatan?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string | null;
}

export interface SemproDosenSummary {
  id_dosen: number;
  nama_dosen: string;
  NIDN: string;
}

export interface SemproPengujiItem {
  id_penguji_sempro: number;
  id_dosen: number;
  id_sempro: number;
  peran: 'penguji 1' | 'penguji 2';
  dosen?: SemproDosenSummary | null;
}

export interface SemproPembimbingItem {
  id: number;
  pembimbing_ke: 1 | 2;
  tahap: string;
  status_penugasan: string;
  dosen_id?: number;
  dosen?: SemproDosenSummary | null;
}

export interface SemproHasilPelaksanaanMahasiswa {
  nilai_akhir?: number | null;
  nilai_huruf?: string | null;
  angka_mutu?: number | null;
  keputusan_akhir?: 'lulus' | 'tidak lulus' | null;
  tanggal_pelaksanaan?: string | null;
  lokasi_sidang?: string | null;
  nomor_berita_acara?: string | null;
  notulen_penguji_1?: string | null;
  notulen_penguji_2?: string | null;
  catatan_pembimbing?: string | null;
  tenggat_revisi?: string | null;
}

export interface SemproPenilaianItem {
  id: number;
  dosen_id: number;
  peran_penilai: 'penguji_1' | 'penguji_2' | 'pembimbing_1' | 'pembimbing_2';
  a1_kualitas_topik: number;
  a2_kedalaman_materi: number;
  a3_metodologi: number;
  a4_teknik_penulisan: number;
  a5_bahasa: number;
  a6_kualitas_referensi: number;
  rerata_a: number;
  b1_penguasaan_materi: number;
  b2_penyajian: number;
  b3_kemampuan_mempertahankan: number;
  b4_sikap: number;
  rerata_b: number;
  c1_proses_pembimbingan?: number | null;
  skor_akhir: number;
  catatan_penilai?: string | null;
  submitted_at?: string | null;
  locked_at?: string | null;
}

export interface SemproPenilaiEntry {
  dosen_id: number;
  peran_penilai: 'penguji_1' | 'penguji_2' | 'pembimbing_1' | 'pembimbing_2';
  peran_label: string;
  nama_dosen: string;
  NIDN: string;
  is_saya: boolean;
  sudah_submit: boolean;
  submitted_at?: string | null;
  penilaian?: SemproPenilaianItem | null;
}

export interface SemproRekapNilai {
  rerata_sapj: number;
  rerata_sapb: number;
  nilai_akhir: number;
  nilai_huruf: string;
  angka_mutu: number;
  rekomendasi_hasil: 'lulus' | 'tidak lulus';
}

export interface SemproNotulenItem {
  id?: number;
  notulen_penguji_1: string;
  notulen_penguji_2: string;
  catatan_pembimbing?: string | null;
  tenggat_revisi?: string | null;
  peran_pengisi?: string | null;
  locked_at?: string | null;
  updated_at?: string | null;
}

export type SemproBeritaAcaraStatus =
  | 'BELUM_DISUSUN'
  | 'DRAFT'
  | 'DIFINALISASI_PENGUJI'
  | 'DISAHKAN_ADMIN';

export interface SemproBeritaAcaraItem {
  id?: number;
  nomor_berita_acara?: string | null;
  tanggal_pelaksanaan: string;
  waktu_mulai?: string | null;
  waktu_selesai?: string | null;
  lokasi_sidang: string;
  nilai_akhir: number;
  nilai_huruf: string;
  angka_mutu: number;
  rekomendasi_hasil: 'lulus' | 'tidak lulus';
  keputusan_akhir?: 'lulus' | 'tidak lulus' | null;
  status_berita_acara: Exclude<SemproBeritaAcaraStatus, 'BELUM_DISUSUN'>;
  ketua_penguji?: string | null;
  penguji_2?: string | null;
  kaprodi_nama?: string | null;
  kaprodi_nidn?: string | null;
  catatan_berita_acara?: string | null;
  difinalisasi_penguji_at?: string | null;
  disahkan_admin_at?: string | null;
}

export interface SemproPelaksanaanData {
  sempro: {
    id_sempro: number;
    id_skripsi: number;
    status_pendaftaran: SemproPendaftaranStatus;
    status_sempro: 'lulus' | 'tidak lulus';
    tanggal_sempro?: string | null;
    waktu_sempro?: string | null;
    ruangan?: string | null;
    judul_skripsi?: string | null;
    mahasiswa?: {
      id_mahasiswa: number;
      NIM: string;
      nama_mahasiswa: string;
      prodi?: string | null;
      fakultas?: string | null;
    } | null;
    kaprodi?: {
      nama_dosen: string;
      NIDN: string;
    } | null;
  };
  peran_saya?: {
    dosen_id: number;
    peran_penilai: 'penguji_1' | 'penguji_2' | 'pembimbing_1' | 'pembimbing_2';
    peran_label: string;
    nama_dosen: string;
    NIDN: string;
  } | null;
  progress: {
    submitted_count: number;
    total_required: number;
    semua_submit: boolean;
    blind_terbuka: boolean;
    notulen_terisi: boolean;
    siap_finalisasi: boolean;
  };
  penilaian_saya: SemproPenilaianItem | null;
  daftar_penilai: SemproPenilaiEntry[];
  rekap_nilai: SemproRekapNilai | null;
  notulen: SemproNotulenItem | null;
  berita_acara: SemproBeritaAcaraItem | null;
  hak_akses: {
    boleh_menilai: boolean;
    boleh_notulen: boolean;
    boleh_finalisasi_berita_acara: boolean;
    boleh_sahkan_admin: boolean;
    boleh_cetak_dan_docx: boolean;
  };
}

export interface AdminBeritaAcaraSummaryItem {
  id_sempro: number;
  id_skripsi: number;
  status_pendaftaran: SemproPendaftaranStatus;
  status_sempro: 'lulus' | 'tidak lulus';
  tanggal_sempro?: string | null;
  waktu_sempro?: string | null;
  ruangan?: string | null;
  mahasiswa?: {
    id_mahasiswa: number;
    NIM: string;
    nama_mahasiswa: string;
    prodi?: string | null;
    fakultas?: string | null;
  } | null;
  judul_skripsi?: string | null;
  penguji: Array<{
    id_dosen: number;
    peran: string;
    nama_dosen?: string | null;
    NIDN?: string | null;
  }>;
  penilai_submitted: number;
  penilai_total: number;
  notulen_terisi: boolean;
  status_berita_acara: SemproBeritaAcaraStatus;
  berita_acara?: SemproBeritaAcaraItem | null;
}

export interface AdminBeritaAcaraListResponse {
  items: AdminBeritaAcaraSummaryItem[];
  ringkasan: {
    total: number;
    menunggu_pelaksanaan: number;
    siap_disahkan: number;
    sudah_disahkan: number;
  };
  fakultas_prodi_options: Record<string, string[]>;
}

export interface SemproSchedulePelaksanaanStatus {
  penilai_submitted: number;
  penilai_total: number;
  saya_sudah_menilai: boolean;
  notulen_terisi: boolean;
  status_berita_acara: SemproBeritaAcaraStatus;
}

export interface SemproItem {
  id_sempro: number;
  id_skripsi: number;
  tanggal_sempro?: string | null;
  waktu_sempro?: string | null;
  ruangan?: string | null;
  status_sempro: 'lulus' | 'tidak lulus';
  status_pendaftaran: SemproPendaftaranStatus;
  catatan_mahasiswa?: string | null;
  catatan_admin?: string | null;
  diajukan_at?: string | null;
  revisi_dikirim_at?: string | null;
  diverifikasi_at?: string | null;
  dijadwalkan_at?: string | null;
  selesai_at?: string | null;
  created_at?: string | null;
  skripsi?: {
    id_skripsi: number;
    judul: string;
    status_judul: string;
    mahasiswa?: {
      id_mahasiswa: number;
      NIM: string;
      nama_mahasiswa: string;
      prodi?: string | null;
      fakultas?: string | null;
    } | null;
  } | null;
  dokumen_terkini?: SemproDokumenItem[];
  dokumen?: SemproDokumenItem[];
  penguji_sempro?: SemproPengujiItem[];
  logs?: SemproLogItem[];
  pembimbing_proposal?: SemproPembimbingItem[];
  notulen?: SemproNotulenItem | null;
  berita_acara?: SemproBeritaAcaraItem | null;
  hasil_pelaksanaan?: SemproHasilPelaksanaanMahasiswa | null;
}

export interface MahasiswaSemproStatusData {
  skripsi: {
    id_skripsi: number;
    judul: string;
    status_judul: string;
  } | null;
  layak_mendaftar: boolean;
  alasan_ketidaklayakan: string | null;
  checklist_kelayakan: {
    judul_disetujui: boolean;
    pembimbing_proposal_aktif: boolean;
    tidak_sedang_terdaftar: boolean;
  };
  pembimbing_proposal: SemproPembimbingItem[];
  sempro_aktif: SemproItem | null;
  riwayat_sempro: SemproItem[];
  slot_dokumen_definisi: SemproSlotDefinition[];
}

export interface AdminSemproDetailData {
  sempro: SemproItem;
  pembimbing_proposal: SemproPembimbingItem[];
  kelayakan_akademik: {
    judul_disetujui: boolean;
    pembimbing_proposal_aktif: boolean;
    layak: boolean;
  };
  slot_dokumen_definisi: SemproSlotDefinition[];
}

export const PENDAFTARAN_STATUS_META: Record<
  SemproPendaftaranStatus,
  { label: string; badgeClass: string }
> = {
  MENUNGGU_VERIFIKASI: {
    label: 'Menunggu Verifikasi Admin',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  REVISI_BERKAS: {
    label: 'Perlu Revisi Berkas',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  BERKAS_DISETUJUI: {
    label: 'Berkas Disetujui (Menunggu Jadwal)',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  TERJADWAL: {
    label: 'Disetujui & Terjadwal',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  DITOLAK: {
    label: 'Ditolak',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-300',
  },
  SELESAI: {
    label: 'Selesai',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
};

export const DOKUMEN_STATUS_META: Record<
  SemproDokumenStatus,
  { label: string; badgeClass: string }
> = {
  MENUNGGU_PEMERIKSAAN: {
    label: 'Menunggu Pemeriksaan',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  TERVERIFIKASI: {
    label: 'Terverifikasi',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  PERLU_PERBAIKAN: {
    label: 'Perlu Perbaikan',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  DITOLAK: {
    label: 'Ditolak',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
  },
};

export function formatTanggalIndonesia(dateStr?: string | null): string {
  if (!dateStr) return '-';
  try {
    return new Date(dateStr).toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

export function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '-';
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

export function extractSemproApiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'response' in err) {
    const resp = (
      err as {
        response?: {
          status?: number;
          data?: { message?: string; errors?: Record<string, string[]> };
        };
      }
    ).response;
    const httpStatus = typeof resp?.status === 'number' ? resp.status : 0;
    if (httpStatus >= 500) {
      return sanitizePublicApiErrorMessage(resp?.data?.message, httpStatus, fallback);
    }

    const errors = resp?.data?.errors;
    if (errors && typeof errors === 'object') {
      const firstKey = Object.keys(errors)[0];
      if (firstKey && Array.isArray(errors[firstKey]) && errors[firstKey][0]) {
        return sanitizePublicApiErrorMessage(errors[firstKey][0], httpStatus, fallback);
      }
    }

    if (resp?.data?.message) {
      return sanitizePublicApiErrorMessage(resp.data.message, httpStatus, fallback);
    }
  }

  if (err instanceof Error && err.message) {
    return sanitizePublicApiErrorMessage(err.message, 0, fallback);
  }

  return fallback;
}

export interface DosenScheduleItem {
  jenis: 'SEMPRO' | 'UJIAN_SKRIPSI';
  id_sempro?: number;
  id_ujian_skripsi?: number;
  id_skripsi?: number | null;
  peran_saya: string;
  status_pendaftaran?: SemproPendaftaranStatus;
  status_sempro?: 'lulus' | 'tidak lulus';
  status_ujian?: 'lulus' | 'tidak lulus';
  tanggal: string | null;
  waktu?: string | null;
  ruangan?: string | null;
  judul_skripsi?: string | null;
  mahasiswa?: {
    id_mahasiswa: number;
    user_id?: number | null;
    NIM?: string;
    nama_mahasiswa: string;
    prodi?: string | null;
    fakultas?: string | null;
  } | null;
  penguji: Array<{
    id_dosen: number;
    peran: string;
    nama_dosen?: string | null;
    NIDN?: string | null;
  }>;
  pembimbing: Array<{
    id_dosen: number;
    tahap?: string;
    pembimbing_ke?: number;
    nama_dosen?: string | null;
  }>;
  proposal_dokumen?: {
    id: number;
    file_ext: string;
    file_size_bytes: number;
    versi_ke: number;
  } | null;
  pelaksanaan_status?: SemproSchedulePelaksanaanStatus | null;
}

export const BERITA_ACARA_STATUS_META: Record<
  SemproBeritaAcaraStatus,
  { label: string; badgeClass: string }
> = {
  BELUM_DISUSUN: {
    label: 'Belum Disusun',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  DRAFT: {
    label: 'Draft',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  DIFINALISASI_PENGUJI: {
    label: 'Siap Disahkan Admin',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  DISAHKAN_ADMIN: {
    label: 'Sah & Selesai',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
};

export function convertNilaiAkhirUnuha(nilaiAkhir: number): {
  nilai_huruf: string;
  angka_mutu: number;
  rekomendasi_hasil: 'lulus' | 'tidak lulus';
} {
  const na = Math.round(nilaiAkhir * 100) / 100;
  let nilai_huruf = 'E';
  let angka_mutu = 0.0;

  if (na >= 85) {
    nilai_huruf = 'A';
    angka_mutu = 4.0;
  } else if (na >= 80) {
    nilai_huruf = 'A-';
    angka_mutu = 3.75;
  } else if (na >= 75) {
    nilai_huruf = 'B+';
    angka_mutu = 3.5;
  } else if (na >= 70) {
    nilai_huruf = 'B';
    angka_mutu = 3.0;
  } else if (na >= 65) {
    nilai_huruf = 'B-';
    angka_mutu = 2.75;
  } else if (na >= 60) {
    nilai_huruf = 'C+';
    angka_mutu = 2.5;
  } else if (na >= 55) {
    nilai_huruf = 'C';
    angka_mutu = 2.0;
  } else if (na >= 40) {
    nilai_huruf = 'D';
    angka_mutu = 1.0;
  }

  return {
    nilai_huruf,
    angka_mutu,
    rekomendasi_hasil: na >= 55 ? 'lulus' : 'tidak lulus',
  };
}

export interface DosenBimbinganAktifItem {
  penugasan_id: number;
  skripsi_id: number;
  tahap: string;
  pembimbing_ke: number;
  tanggal_mulai?: string | null;
  judul?: string | null;
  status_judul?: string | null;
  mahasiswa?: {
    id_mahasiswa: number;
    user_id?: number | null;
    NIM?: string;
    nama_mahasiswa: string;
    prodi?: string | null;
    fakultas?: string | null;
  } | null;
  sempro_terbaru?: {
    id_sempro: number;
    status_pendaftaran: SemproPendaftaranStatus;
    status_sempro: 'lulus' | 'tidak lulus';
    tanggal_sempro?: string | null;
    waktu_sempro?: string | null;
    ruangan?: string | null;
  } | null;
}

export interface DosenJadwalSidangData {
  dosen: {
    id_dosen: number;
    nama_dosen: string;
    NIDN: string;
  };
  sempro_penguji: DosenScheduleItem[];
  sempro_bimbingan: DosenScheduleItem[];
  ujian_penguji: DosenScheduleItem[];
  ujian_bimbingan: DosenScheduleItem[];
  bimbingan_aktif: DosenBimbinganAktifItem[];
  ringkasan: {
    bimbingan_aktif_count: number;
    sempro_penguji_terjadwal: number;
    sempro_penguji_total: number;
    ujian_penguji_total: number;
    sempro_bimbingan_terjadwal: number;
    ujian_bimbingan_total: number;
  };
}

