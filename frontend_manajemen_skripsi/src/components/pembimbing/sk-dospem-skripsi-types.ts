export type SkDokumenStatus =
  | "MENUNGGU_PEMERIKSAAN"
  | "PERLU_PERBAIKAN"
  | "DITOLAK"
  | "TERVERIFIKASI"
  | "DIBATALKAN";

export interface SkDosenRingkas {
  id_dosen: number;
  nama_dosen: string;
  NIDN: string;
  is_pembimbing_proposal?: boolean;
}

export interface SkPenugasanAktifItem {
  id: number;
  skripsi_id?: number;
  tahap?: "proposal" | "skripsi";
  pembimbing_ke: 1 | 2;
  dosen_id: number;
  status_penugasan: "AKTIF" | "DIGANTI" | "DIBATALKAN";
  tanggal_mulai?: string | null;
  sk_dokumen_id?: number | null;
  nama_dosen?: string | null;
  NIDN?: string | null;
  bchat_room_uuid?: string | null;
  bchat_room_status?: string | null;
  dosen?: SkDosenRingkas | null;
  bchat_room?: {
    room_uuid?: string | null;
    status?: string | null;
  } | null;
}

export interface SkDokumenItem {
  id: number;
  skripsi_id: number;
  mahasiswa_id: number;
  versi_ke: number;
  is_terkini: boolean;
  induk_dokumen_id?: number | null;
  nomor_sk: string;
  tanggal_sk: string;
  file_size_bytes: number;
  status_dokumen: SkDokumenStatus;
  admin_id?: number | null;
  diperiksa_at?: string | null;
  catatan_admin?: string | null;
  dosen_1_usulan_id: number;
  dosen_2_usulan_id?: number | null;
  created_at: string;
  updated_at?: string;
  mahasiswa?: {
    id_mahasiswa: number;
    NIM: string;
    nama_mahasiswa: string;
    prodi?: string | null;
    fakultas?: string | null;
  } | null;
  skripsi?: {
    id_skripsi: number;
    judul: string;
    status_judul: string;
    penugasan_pembimbing_aktif?: SkPenugasanAktifItem[];
    penugasan_pembimbing?: SkPenugasanAktifItem[];
  } | null;
  dosen1_usulan?: SkDosenRingkas | null;
  dosen2_usulan?: SkDosenRingkas | null;
  admin?: {
    id: number;
    name: string;
  } | null;
  induk_dokumen?: SkDokumenItem | null;
  penugasan_pembimbing?: SkPenugasanAktifItem[];
}

export interface SkTemplateMeta {
  jenis: "permohonan" | "sk";
  label: string;
  description: string;
  filename: string;
  available: boolean;
}

export interface SkKelayakanData {
  layak_mengajukan: boolean;
  dapat_unduh_template?: boolean;
  alasan_ketidaklayakan?: string | null;
  checklist: {
    judul_disetujui: boolean;
    sempro_lulus: boolean;
    belum_punya_sk_aktif: boolean;
    belum_punya_penugasan_skripsi: boolean;
  };
  skripsi?: {
    id_skripsi: number;
    judul: string;
    status_judul: string;
  } | null;
  sempro_terbaru?: {
    id_sempro: number;
    status_pendaftaran: string;
    status_sempro?: string | null;
    tanggal_sempro?: string | null;
    selesai_at?: string | null;
  } | null;
  pembimbing_proposal?: {
    id: number;
    dosen_id: number;
    status_penugasan: string;
    nama_dosen?: string | null;
    NIDN?: string | null;
  } | null;
  pembimbing_skripsi: SkPenugasanAktifItem[];
  dokumen_terkini?: SkDokumenItem | null;
  template_tersedia: SkTemplateMeta[];
}

export const MAX_SK_FILE_BYTES = 1_000_000;

export const SK_STATUS_META: Record<
  SkDokumenStatus,
  { label: string; badgeClass: string }
> = {
  MENUNGGU_PEMERIKSAAN: {
    label: "Menunggu Verifikasi",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  PERLU_PERBAIKAN: {
    label: "Perlu Perbaikan",
    badgeClass: "bg-orange-50 text-orange-800 border-orange-200",
  },
  TERVERIFIKASI: {
    label: "Terverifikasi & Ditetapkan",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  DITOLAK: {
    label: "Ditolak",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
  },
  DIBATALKAN: {
    label: "Dibatalkan",
    badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
  },
};

export function formatSkFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatSkTanggal(dateStr?: string | null): string {
  if (!dateStr) return "-";
  try {
    return new Date(dateStr).toLocaleDateString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

export function extractSkApiError(err: unknown, fallback: string): string {
  if (typeof err === "object" && err !== null && "response" in err) {
    const resp = (err as { response?: { data?: unknown } }).response;
    const data = resp?.data as
      | { message?: string; errors?: Record<string, string[]> }
      | undefined;
    if (data?.errors) {
      const firstKey = Object.keys(data.errors)[0];
      if (firstKey && Array.isArray(data.errors[firstKey]) && data.errors[firstKey][0]) {
        return data.errors[firstKey][0];
      }
    }
    if (typeof data?.message === "string" && data.message.trim().length > 0) {
      return data.message;
    }
  }
  return fallback;
}
