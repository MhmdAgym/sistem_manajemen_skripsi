"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileCheck2,
  FileText,
  Info,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  UploadCloud,
  UserCheck,
  X,
} from "lucide-react";
import axios from "@/lib/axios";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import {
  MAX_SK_FILE_BYTES,
  SK_STATUS_META,
  extractSkApiError,
  formatSkFileSize,
  formatSkTanggal,
  type SkDokumenItem,
  type SkDosenRingkas,
  type SkKelayakanData,
} from "./sk-dospem-skripsi-types";

export function SkDospemSkripsiMahasiswaSection() {
  const router = useRouter();

  const [kelayakan, setKelayakan] = useState<SkKelayakanData | null>(null);
  const [riwayatSk, setRiwayatSk] = useState<SkDokumenItem[]>([]);
  const [dosenList, setDosenList] = useState<SkDosenRingkas[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // State form upload / revisi SK
  const [nomorSk, setNomorSk] = useState<string>("");
  const [tanggalSk, setTanggalSk] = useState<string>("");
  const [dosen1Id, setDosen1Id] = useState<string>("");
  const [dosen2Id, setDosen2Id] = useState<string>("");
  const [fileSk, setFileSk] = useState<File | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // State unduhan / pratinjau
  const [downloadingTpl, setDownloadingTpl] = useState<string | null>(null);
  const [loadingFileId, setLoadingFileId] = useState<number | null>(null);

  const loadAll = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const [kelRes, skRes, dosenRes] = await Promise.all([
        axios.get("/api/mahasiswa/sk-dokumen/status-kelayakan"),
        axios.get("/api/mahasiswa/sk-dokumen"),
        axios.get("/api/mahasiswa/sk-dokumen/dosen-options"),
      ]);

      const kelData = (kelRes.data?.data ?? null) as SkKelayakanData | null;
      const skData = (skRes.data?.data ?? []) as SkDokumenItem[];
      const dosenData = (dosenRes.data?.data ?? []) as SkDosenRingkas[];

      setKelayakan(kelData);
      setRiwayatSk(skData);
      setDosenList(dosenData);

      // Isi awal form saat status PERLU_PERBAIKAN agar mahasiswa tinggal memperbaiki
      const terkini = kelData?.dokumen_terkini;
      if (terkini && terkini.status_dokumen === "PERLU_PERBAIKAN") {
        setNomorSk(terkini.nomor_sk || "");
        setTanggalSk(terkini.tanggal_sk ? terkini.tanggal_sk.slice(0, 10) : "");
        setDosen1Id(terkini.dosen_1_usulan_id ? String(terkini.dosen_1_usulan_id) : "");
        setDosen2Id(terkini.dosen_2_usulan_id ? String(terkini.dosen_2_usulan_id) : "");
      }
    } catch (err) {
      setErrorMsg(extractSkApiError(err, "Gagal memuat data Pengajuan Dospem Skripsi."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleDownloadTemplate = async (jenis: "permohonan" | "sk", filename: string) => {
    try {
      setDownloadingTpl(jenis);
      setErrorMsg(null);
      const res = await axios.get(`/api/mahasiswa/sk-dokumen/template/${jenis}`, {
        responseType: "blob",
      });
      const blob = new Blob([res.data], {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      setErrorMsg(extractSkApiError(err, "Gagal mengunduh berkas template resmi."));
    } finally {
      setDownloadingTpl(null);
    }
  };

  const handleOpenPdf = async (dokumenId: number, mode: "preview" | "download", nomor: string) => {
    try {
      setLoadingFileId(dokumenId);
      setErrorMsg(null);
      const res = await axios.get(`/api/mahasiswa/sk-dokumen/${dokumenId}/${mode}`, {
        responseType: "blob",
      });
      const blob = new Blob([res.data], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      if (mode === "preview") {
        window.open(url, "_blank", "noopener,noreferrer");
      } else {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `SK_Pembimbing_${nomor.replace(/[^A-Za-z0-9_-]/g, "_")}.pdf`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      setErrorMsg(extractSkApiError(err, "Gagal membuka berkas PDF SK."));
    } finally {
      setLoadingFileId(null);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0] ?? null;
    setFormError(null);
    if (!selected) {
      setFileSk(null);
      return;
    }

    const isPdf =
      selected.type === "application/pdf" ||
      selected.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      setFormError("Format berkas scan SK wajib berupa dokumen PDF (.pdf).");
      e.target.value = "";
      setFileSk(null);
      return;
    }

    if (selected.size > MAX_SK_FILE_BYTES) {
      setFormError("Ukuran berkas scan SK melebihi batas maksimal 1 MB (1.000.000 byte).");
      e.target.value = "";
      setFileSk(null);
      return;
    }

    setFileSk(selected);
  };

  const validateBeforeConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSuccessMsg(null);

    if (!nomorSk.trim()) {
      setFormError("Nomor SK resmi wajib diisi.");
      return;
    }
    if (!tanggalSk) {
      setFormError("Tanggal penetapan SK wajib diisi.");
      return;
    }
    if (!dosen1Id) {
      setFormError("Dosen Pembimbing 1 wajib dipilih.");
      return;
    }
    if (!dosen2Id) {
      setFormError("Dosen Pembimbing 2 wajib dipilih.");
      return;
    }
    if (dosen1Id === dosen2Id) {
      setFormError("Dosen Pembimbing 2 tidak boleh sama dengan Dosen Pembimbing 1.");
      return;
    }
    if (!fileSk) {
      setFormError("Berkas scan PDF SK bertanda tangan (maks. 1 MB) wajib dipilih.");
      return;
    }

    setConfirmOpen(true);
  };

  const submitForm = async () => {
    if (!fileSk) return;
    const terkini = kelayakan?.dokumen_terkini;
    const isRevision = terkini?.status_dokumen === "PERLU_PERBAIKAN";

    const formData = new FormData();
    formData.append("file_sk", fileSk);
    formData.append("nomor_sk", nomorSk.trim());
    formData.append("tanggal_sk", tanggalSk);
    formData.append("dosen_1_usulan_id", dosen1Id);
    formData.append("dosen_2_usulan_id", dosen2Id);

    try {
      setSubmitting(true);
      setFormError(null);
      const endpoint = isRevision && terkini
        ? `/api/mahasiswa/sk-dokumen/${terkini.id}/revisi`
        : "/api/mahasiswa/sk-dokumen";

      const res = await axios.post(endpoint, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      setConfirmOpen(false);
      setFileSk(null);
      if (!isRevision) {
        setNomorSk("");
        setTanggalSk("");
        setDosen1Id("");
        setDosen2Id("");
      }
      setSuccessMsg(
        res.data?.message ||
          "Dokumen SK Pembimbing Skripsi berhasil dikirim dan menunggu verifikasi Administrator."
      );
      await loadAll();
    } catch (err) {
      setConfirmOpen(false);
      setFormError(extractSkApiError(err, "Gagal mengirim dokumen SK Pembimbing Skripsi."));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white p-10 rounded-3xl border border-slate-100 shadow-sm flex items-center justify-center gap-3 text-slate-500 text-xs">
        <Loader2 className="w-5 h-5 animate-spin text-[#15803D]" />
        <span>Memuat persyaratan &amp; status Pengajuan Dospem Skripsi...</span>
      </div>
    );
  }

  const terkini = kelayakan?.dokumen_terkini ?? null;
  const isRevisionMode = terkini?.status_dokumen === "PERLU_PERBAIKAN";
  const showUploadForm = Boolean(kelayakan?.layak_mengajukan || isRevisionMode);
  const selectedDosen1 = dosenList.find((d) => String(d.id_dosen) === dosen1Id);
  const selectedDosen2 = dosenList.find((d) => String(d.id_dosen) === dosen2Id);

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-400 hover:text-rose-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-800 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-emerald-400 hover:text-emerald-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 1. CHECKLIST KELAYAKAN & PEMBIMBING SKRIPSI AKTIF */}
      <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-emerald-50 border border-emerald-100">
              <FileCheck2 className="w-5 h-5 text-[#15803D]" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Pengajuan Dosen Pembimbing Skripsi (Pasca-Sempro)
              </h2>
              <p className="text-xs text-slate-500">
                Syarat kelayakan, unduhan template surat resmi kampus, dan unggah scan SK Dekan/Kaprodi.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition self-start sm:self-auto"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Segarkan
          </button>
        </div>

        {/* Checklist 3 Prasyarat */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div
            className={`p-3.5 rounded-2xl border text-xs flex items-center gap-2.5 ${
              kelayakan?.checklist.judul_disetujui
                ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                : "bg-slate-50 border-slate-200 text-slate-600"
            }`}
          >
            {kelayakan?.checklist.judul_disetujui ? (
              <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" />
            ) : (
              <Clock className="w-4 h-4 text-slate-400 shrink-0" />
            )}
            <div>
              <p className="font-bold">1. Judul Disetujui</p>
              <p className="text-[11px] opacity-80">
                {kelayakan?.checklist.judul_disetujui ? "Terpenuhi" : "Belum disetujui Kaprodi"}
              </p>
            </div>
          </div>

          <div
            className={`p-3.5 rounded-2xl border text-xs flex items-center gap-2.5 ${
              kelayakan?.checklist.sempro_lulus
                ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                : "bg-amber-50/70 border-amber-200 text-amber-900"
            }`}
          >
            {kelayakan?.checklist.sempro_lulus ? (
              <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" />
            ) : (
              <Lock className="w-4 h-4 text-amber-600 shrink-0" />
            )}
            <div>
              <p className="font-bold">2. Lulus Seminar Proposal</p>
              <p className="text-[11px] opacity-80">
                {kelayakan?.checklist.sempro_lulus
                  ? "Disahkan Lulus"
                  : kelayakan?.sempro_terbaru?.status_pendaftaran === "SELESAI" &&
                      kelayakan?.sempro_terbaru?.status_sempro === "tidak lulus"
                    ? "Status: Tidak Lulus (daftar ulang Sempro)"
                    : kelayakan?.sempro_terbaru
                      ? `Status: ${kelayakan.sempro_terbaru.status_pendaftaran}`
                      : "Belum selesai / belum lulus Sempro"}
              </p>
            </div>
          </div>

          <div
            className={`p-3.5 rounded-2xl border text-xs flex items-center gap-2.5 ${
              (kelayakan?.pembimbing_skripsi?.length ?? 0) > 0
                ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                : "bg-slate-50 border-slate-200 text-slate-700"
            }`}
          >
            {(kelayakan?.pembimbing_skripsi?.length ?? 0) > 0 ? (
              <UserCheck className="w-4 h-4 text-[#15803D] shrink-0" />
            ) : (
              <FileText className="w-4 h-4 text-slate-500 shrink-0" />
            )}
            <div>
              <p className="font-bold">3. Status Penetapan Dospem</p>
              <p className="text-[11px] opacity-80">
                {(kelayakan?.pembimbing_skripsi?.length ?? 0) > 0
                  ? "Dospem 1 & 2 Aktif"
                  : terkini
                    ? SK_STATUS_META[terkini.status_dokumen]?.label ?? terkini.status_dokumen
                    : "Belum mengunggah SK"}
              </p>
            </div>
          </div>
        </div>

        {/* Referensi Pembimbing Proposal sebelumnya */}
        {kelayakan?.pembimbing_proposal && (
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-slate-500">Pembimbing Proposal Anda: </span>
              <span className="font-bold text-slate-800">
                {kelayakan.pembimbing_proposal.nama_dosen}
              </span>{" "}
              <span className="text-slate-500 font-mono text-[11px]">
                (NIDN: {kelayakan.pembimbing_proposal.NIDN || "-"})
              </span>
            </div>
            <span className="text-[11px] text-slate-500">
              * Pembimbing Skripsi 1 &amp; 2 dapat sama ataupun berbeda sesuai SK resmi.
            </span>
          </div>
        )}

        {!kelayakan?.dapat_unduh_template && (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Pengajuan Pembimbing Skripsi Belum Terbuka</p>
              <p className="mt-0.5 leading-relaxed">
                {kelayakan?.alasan_ketidaklayakan ||
                  "Selesaikan Seminar Proposal hingga berstatus Lulus dan disahkan Admin terlebih dahulu."}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* 2. KARTU PEMBIMBING SKRIPSI AKTIF (BILA SUDAH DITETAPKAN) */}
      {(kelayakan?.pembimbing_skripsi?.length ?? 0) > 0 && (
        <div className="bg-gradient-to-br from-emerald-50 to-teal-50/60 p-6 rounded-3xl border border-emerald-200 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-2xl bg-[#15803D] text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-emerald-950">
                  Dosen Pembimbing Skripsi Aktif (Dospem 1 &amp; Dospem 2)
                </h3>
                <p className="text-xs text-emerald-800/80">
                  Ruang konsultasi online E2EE B-CHAT Skripsi sudah siap digunakan.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => router.push("/dashboardmahasiswa/bimbingan")}
              className="px-4 py-2 bg-[#15803D] hover:bg-emerald-800 text-white text-xs font-bold rounded-xl shadow-xs transition inline-flex items-center gap-1.5 self-start sm:self-auto"
            >
              Ke Halaman Bimbingan <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {kelayakan?.pembimbing_skripsi.map((p) => (
              <div
                key={p.id}
                className="p-4 bg-white rounded-2xl border border-emerald-200 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">
                      Pembimbing {p.pembimbing_ke}
                    </span>
                    <span className="text-[11px] font-semibold text-emerald-700">
                      {p.status_penugasan}
                    </span>
                  </div>
                  <p className="font-bold text-sm text-slate-900 mt-2">{p.nama_dosen}</p>
                  <p className="text-[11px] text-slate-500 font-mono">NIDN: {p.NIDN || "-"}</p>
                </div>

                {p.bchat_room_uuid ? (
                  <button
                    type="button"
                    onClick={() =>
                      router.push(`/dashboardmahasiswa/bimbingan/chat?room=${p.bchat_room_uuid}`)
                    }
                    className="w-full py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition flex items-center justify-center gap-1.5"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    Buka Chat E2EE Pembimbing {p.pembimbing_ke}
                  </button>
                ) : (
                  <div className="text-[11px] text-slate-500 italic">
                    Menunggu sinkronisasi ruang E2EE...
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. PANEL UNDUH TEMPLATE RESMI KAMPUS (POLOS) */}
      {kelayakan?.dapat_unduh_template && (
        <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-slate-900">
              Langkah 1 — Unduh Template Resmi &amp; Proses Offline SK
            </h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              Unduh kedua dokumen resmi kampus di bawah ini apa adanya, cetak, lalu ajukan penunjukan Pembimbing 1 &amp; 2 ke Kaprodi serta nomor SK ke staf kemahasiswaan hingga SK ditandatangani Dekan/Kaprodi.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(kelayakan.template_tersedia ?? []).map((tpl) => (
              <div
                key={tpl.jenis}
                className="p-4 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-[#15803D] shrink-0" />
                    <p className="text-xs font-bold text-slate-900">{tpl.label}</p>
                  </div>
                  <p className="text-[11px] text-slate-600 leading-relaxed">{tpl.description}</p>
                </div>

                <button
                  type="button"
                  disabled={!tpl.available || downloadingTpl === tpl.jenis}
                  onClick={() => void handleDownloadTemplate(tpl.jenis, tpl.filename)}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-white hover:bg-emerald-50 border border-emerald-200 text-[#15803D] text-xs font-bold transition disabled:opacity-50"
                >
                  {downloadingTpl === tpl.jenis ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  Unduh DOCX Polos
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. BANNER STATUS / CATATAN REVISI ADMIN JIKA ADA DOKUMEN */}
      {terkini && terkini.status_dokumen === "PERLU_PERBAIKAN" && (
        <div className="p-4 rounded-2xl bg-orange-50 border border-orange-200 text-xs text-orange-950 space-y-1.5">
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="w-4 h-4 text-orange-600" />
            <span>Berkas SK (Versi {terkini.versi_ke}) Dikembalikan untuk Perbaikan</span>
          </div>
          {terkini.catatan_admin && (
            <p className="pl-6 leading-relaxed">
              <span className="font-semibold">Catatan Admin:</span> {terkini.catatan_admin}
            </p>
          )}
          <p className="pl-6 text-[11px] text-orange-800">
            Silakan unggah ulang file PDF SK yang benar dan pastikan Nomor SK, Tanggal SK, serta Pembimbing 1 &amp; 2 sesuai dengan berkas fisik bertanda tangan.
          </p>
        </div>
      )}

      {terkini && terkini.status_dokumen === "DITOLAK" && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1">
          <div className="flex items-center gap-2 font-bold">
            <AlertCircle className="w-4 h-4 text-rose-600" />
            <span>Berkas SK Sebelumnya Ditolak (Versi {terkini.versi_ke})</span>
          </div>
          {terkini.catatan_admin && (
            <p className="pl-6 leading-relaxed">Catatan Admin: {terkini.catatan_admin}</p>
          )}
        </div>
      )}

      {/* 5. FORM UNGGAH ATAU REVISI SCAN SK */}
      {showUploadForm && (
        <form
          onSubmit={validateBeforeConfirm}
          className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-5"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-slate-900">
              {isRevisionMode
                ? `Unggah Revisi SK Pembimbing Skripsi (Menjadi Versi ${terkini!.versi_ke + 1})`
                : "Langkah 2 — Unggah Scan SK Bertanda Tangan & Pilih Dospem 1 & 2"}
            </h3>
            <p className="text-xs text-slate-500">
              Pastikan pilihan Dosen Pembimbing 1 dan Pembimbing 2, Nomor SK, dan Tanggal SK sama persis dengan yang tercantum di scan PDF SK bertanda tangan Dekan/Kaprodi.
            </p>
          </div>

          {formError && (
            <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Nomor Resmi SK <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={nomorSk}
                onChange={(e) => setNomorSk(e.target.value)}
                maxLength={100}
                placeholder="Contoh: 045/UNUHA.2/TU.00.00/XII/2026"
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-[#15803D]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Tanggal Penetapan SK <span className="text-rose-500">*</span>
              </label>
              <input
                type="date"
                value={tanggalSk}
                onChange={(e) => setTanggalSk(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-[#15803D]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Dosen Pembimbing 1 (Utama) <span className="text-rose-500">*</span>
              </label>
              <select
                value={dosen1Id}
                onChange={(e) => setDosen1Id(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-[#15803D]"
              >
                <option value="">-- Pilih Dosen Pembimbing 1 --</option>
                {dosenList.map((d) => (
                  <option
                    key={d.id_dosen}
                    value={String(d.id_dosen)}
                    disabled={String(d.id_dosen) === dosen2Id}
                  >
                    {d.nama_dosen} (NIDN: {d.NIDN})
                    {d.is_pembimbing_proposal ? " ★ Pembimbing Proposal" : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Dosen Pembimbing 2 (Pendamping) <span className="text-rose-500">*</span>
              </label>
              <select
                value={dosen2Id}
                onChange={(e) => setDosen2Id(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-[#15803D]"
              >
                <option value="">-- Pilih Dosen Pembimbing 2 --</option>
                {dosenList.map((d) => (
                  <option
                    key={d.id_dosen}
                    value={String(d.id_dosen)}
                    disabled={String(d.id_dosen) === dosen1Id}
                  >
                    {d.nama_dosen} (NIDN: {d.NIDN})
                    {d.is_pembimbing_proposal ? " ★ Pembimbing Proposal" : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Scan Berkas SK Bertanda Tangan (PDF, Maks. 1 MB) <span className="text-rose-500">*</span>
            </label>
            <div className="p-4 rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 space-y-2">
              <input
                type="file"
                accept=".pdf,application/pdf"
                onChange={handleFileChange}
                className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-emerald-100 file:text-emerald-800 hover:file:bg-emerald-200"
              />
              <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                Hanya format <strong>.pdf</strong> dengan ukuran maksimal <strong>1 MB</strong>.
                {fileSk && (
                  <span className="text-emerald-700 font-semibold">
                    Dipilih: {fileSk.name} ({formatSkFileSize(fileSk.size)})
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 rounded-xl bg-[#15803D] hover:bg-emerald-800 text-white text-xs font-bold shadow-sm transition inline-flex items-center gap-2 disabled:opacity-50"
            >
              <UploadCloud className="w-4 h-4" />
              {isRevisionMode ? "Kirim Revisi SK Pembimbing" : "Kirim Pengajuan SK Pembimbing"}
            </button>
          </div>
        </form>
      )}

      {/* 6. RIWAYAT DOKUMEN SK */}
      <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
        <h3 className="text-sm font-bold text-slate-900">
          Riwayat Pengajuan Dokumen SK ({riwayatSk.length})
        </h3>

        {riwayatSk.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-2xl bg-slate-50/40">
            Belum ada dokumen SK Pembimbing Skripsi yang diunggah.
          </div>
        ) : (
          <div className="space-y-3">
            {riwayatSk.map((item) => {
              const meta = SK_STATUS_META[item.status_dokumen];
              return (
                <div
                  key={item.id}
                  className={`p-4 rounded-2xl border space-y-3 ${
                    item.is_terkini
                      ? "bg-white border-slate-200 shadow-2xs"
                      : "bg-slate-50/60 border-slate-200/80 opacity-85"
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-lg bg-slate-900 text-white text-[10px] font-bold">
                        Versi {item.versi_ke}
                      </span>
                      {item.is_terkini && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                          Terkini
                        </span>
                      )}
                      <span className="text-xs font-bold text-slate-900">{item.nomor_sk}</span>
                      <span className="text-[11px] text-slate-500">
                        • Tgl SK: {formatSkTanggal(item.tanggal_sk)} • {formatSkFileSize(item.file_size_bytes)}
                      </span>
                    </div>

                    <span
                      className={`px-2.5 py-1 rounded-full border text-[11px] font-bold self-start sm:self-auto ${meta.badgeClass}`}
                    >
                      {meta.label}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/70">
                      <p className="text-[10px] text-slate-500 font-semibold uppercase">
                        Pembimbing 1 Usulan
                      </p>
                      <p className="font-bold text-slate-800 mt-0.5">
                        {item.dosen1_usulan?.nama_dosen ?? "-"}
                      </p>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/70">
                      <p className="text-[10px] text-slate-500 font-semibold uppercase">
                        Pembimbing 2 Usulan
                      </p>
                      <p className="font-bold text-slate-800 mt-0.5">
                        {item.dosen2_usulan?.nama_dosen ?? "-"}
                      </p>
                    </div>
                  </div>

                  {item.catatan_admin && (
                    <div className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200 text-xs text-amber-900">
                      <span className="font-bold">Catatan Admin:</span> {item.catatan_admin}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={loadingFileId === item.id}
                      onClick={() => void handleOpenPdf(item.id, "preview", item.nomor_sk)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition"
                    >
                      <ExternalLink className="w-3.5 h-3.5" /> Pratinjau PDF
                    </button>
                    <button
                      type="button"
                      disabled={loadingFileId === item.id}
                      onClick={() => void handleOpenPdf(item.id, "download", item.nomor_sk)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition"
                    >
                      <Download className="w-3.5 h-3.5" /> Unduh PDF
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmActionModal
        open={confirmOpen}
        title={isRevisionMode ? "Konfirmasi Kirim Revisi SK?" : "Konfirmasi Kirim Pengajuan SK?"}
        description={
          <div className="space-y-1.5">
            <p>Pastikan seluruh data berikut sama persis dengan lembar fisik SK bertanda tangan:</p>
            <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-slate-700">
              <li>
                <strong>Nomor SK:</strong> {nomorSk}
              </li>
              <li>
                <strong>Tanggal SK:</strong> {formatSkTanggal(tanggalSk)}
              </li>
              <li>
                <strong>Pembimbing 1:</strong> {selectedDosen1?.nama_dosen ?? "-"}
              </li>
              <li>
                <strong>Pembimbing 2:</strong> {selectedDosen2?.nama_dosen ?? "-"}
              </li>
            </ul>
          </div>
        }
        warningText="Jika terdapat ketidaksesuaian dengan berkas fisik PDF SK, Administrator akan mengembalikan pengajuan Anda untuk diperbaiki."
        confirmLabel={isRevisionMode ? "Ya, Kirim Revisi" : "Ya, Kirim Pengajuan"}
        loading={submitting}
        onConfirm={() => void submitForm()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
