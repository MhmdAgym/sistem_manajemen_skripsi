import { sanitizePublicApiErrorMessage } from '../../lib/api-error-sanitizer';

export interface DosenSummary {
  id_dosen: number;
  nama_dosen: string;
  NIDN: string;
}

export interface SkDokumenSummary {
  id: number;
  skripsi_id: number;
  versi_ke: number;
  is_terkini: boolean;
  nomor_sk: string;
  tanggal_sk: string;
  status_dokumen: string;
  catatan_admin?: string | null;
  dosen_1_usulan_id?: number | null;
  dosen_2_usulan_id?: number | null;
  dosen1_usulan?: DosenSummary | null;
  dosen2_usulan?: DosenSummary | null;
}

export interface PenugasanLogSummary {
  id: number;
  tindakan: string;
  status_sebelum?: string | null;
  status_sesudah: string;
  catatan?: string | null;
  created_at?: string | null;
  aktor_nama?: string;
}

export interface PenugasanSummary {
  id: number;
  skripsi_id: number;
  tahap: 'proposal' | 'skripsi';
  pembimbing_ke: 1 | 2;
  dosen_id: number;
  sk_dokumen_id?: number | null;
  status_penugasan: 'AKTIF' | 'DIGANTI' | 'DIBATALKAN';
  tanggal_mulai: string;
  tanggal_selesai?: string | null;
  digantikan_oleh_id?: number | null;
  dosen?: DosenSummary | null;
  sk_dokumen?: SkDokumenSummary | null;
  digantikan_oleh?: PenugasanSummary | null;
  logs?: PenugasanLogSummary[];
}

export type PermohonanPenggantianStatus =
  | 'MENUNGGU_PERSETUJUAN'
  | 'DISETUJUI_UNGGAH_SK'
  | 'MENUNGGU_VALIDASI_SK'
  | 'SELESAI'
  | 'DITOLAK'
  | 'DIBATALKAN';

export interface PermohonanPenggantianItem {
  id: number;
  skripsi_id: number;
  mahasiswa_id: number;
  status: PermohonanPenggantianStatus;
  alasan_mahasiswa: string;
  catatan_admin?: string | null;
  ditinjau_at?: string | null;
  disetujui_unggah_at?: string | null;
  sk_diunggah_at?: string | null;
  diproses_at?: string | null;
  created_at?: string | null;
  mahasiswa?: {
    id_mahasiswa: number;
    NIM: string;
    nama_mahasiswa: string;
    prodi?: string | null;
  } | null;
  skripsi?: {
    id_skripsi: number;
    judul: string;
    status_judul: string;
  } | null;
  sk_dokumen_lama?: SkDokumenSummary | null;
  sk_dokumen_pengganti?: SkDokumenSummary | null;
  penugasan_lama1?: PenugasanSummary | null;
  penugasan_lama2?: PenugasanSummary | null;
  penugasan_baru1?: PenugasanSummary | null;
  penugasan_baru2?: PenugasanSummary | null;
}

export const PERMOHONAN_STATUS_META: Record<
  PermohonanPenggantianStatus,
  { label: string; badgeClass: string }
> = {
  MENUNGGU_PERSETUJUAN: {
    label: 'Menunggu Persetujuan Admin',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  DISETUJUI_UNGGAH_SK: {
    label: 'Diizinkan Unggah SK Pengganti',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  MENUNGGU_VALIDASI_SK: {
    label: 'Menunggu Validasi & Proses SK',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  SELESAI: {
    label: 'Penggantian Selesai',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  DITOLAK: {
    label: 'Ditolak',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  DIBATALKAN: {
    label: 'Dibatalkan',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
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

export function extractAxiosErrorMessage(err: unknown, fallback: string): string {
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

