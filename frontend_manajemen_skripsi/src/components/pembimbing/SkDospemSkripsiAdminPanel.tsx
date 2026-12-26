"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  Loader2,
  RefreshCw,
  Search,
  X,
  XCircle,
} from "lucide-react";
import axios from "@/lib/axios";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import {
  SK_STATUS_META,
  extractSkApiError,
  formatSkFileSize,
  formatSkTanggal,
  type SkDokumenItem,
  type SkDokumenStatus,
} from "./sk-dospem-skripsi-types";

type AdminVerifyDecision = "TERVERIFIKASI" | "PERLU_PERBAIKAN" | "DITOLAK";

export function SkDospemSkripsiAdminPanel() {
  const [items, setItems] = useState<SkDokumenItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // Modal pemeriksaan SK
  const [selectedItem, setSelectedItem] = useState<SkDokumenItem | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [catatanAdmin, setCatatanAdmin] = useState<string>("");
  const [tanggalMulai, setTanggalMulai] = useState<string>("");
  const [modalError, setModalError] = useState<string | null>(null);

  // Konfirmasi aksi
  const [pendingDecision, setPendingDecision] = useState<AdminVerifyDecision | null>(null);
  const [submittingDecision, setSubmittingDecision] = useState<boolean>(false);

  const fetchList = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const params: Record<string, string> = {};
      if (statusFilter !== "ALL") {
        params.status = statusFilter;
      }
      if (searchQuery.trim().length > 0) {
        params.search = searchQuery.trim();
      }
      const res = await axios.get("/api/admin/sk-dokumen", { params });
      setItems((res.data?.data ?? []) as SkDokumenItem[]);
    } catch (err) {
      setErrorMsg(extractSkApiError(err, "Gagal memuat antrean SK Pembimbing Skripsi."));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchQuery]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  useEffect(() => {
    return () => {
      if (pdfPreviewUrl) {
        URL.revokeObjectURL(pdfPreviewUrl);
      }
    };
  }, [pdfPreviewUrl]);

  const closeModal = () => {
    if (pdfPreviewUrl) {
      URL.revokeObjectURL(pdfPreviewUrl);
    }
    setPdfPreviewUrl(null);
    setSelectedItem(null);
    setCatatanAdmin("");
    setTanggalMulai("");
    setModalError(null);
    setPendingDecision(null);
  };

  const openInspectionModal = async (dokumen: SkDokumenItem) => {
    if (pdfPreviewUrl) {
      URL.revokeObjectURL(pdfPreviewUrl);
      setPdfPreviewUrl(null);
    }
    setSelectedItem(dokumen);
    setCatatanAdmin(dokumen.catatan_admin ?? "");
    setTanggalMulai(dokumen.tanggal_sk ? dokumen.tanggal_sk.slice(0, 10) : "");
    setModalError(null);
    setLoadingDetail(true);
    setLoadingPreview(true);

    try {
      const [detailRes, previewRes] = await Promise.all([
        axios.get(`/api/admin/sk-dokumen/${dokumen.id}`),
        axios.get(`/api/admin/sk-dokumen/${dokumen.id}/preview`, { responseType: "blob" }),
      ]);

      if (detailRes.data?.data) {
        setSelectedItem(detailRes.data.data as SkDokumenItem);
      }

      const blob = new Blob([previewRes.data], { type: "application/pdf" });
      setPdfPreviewUrl(URL.createObjectURL(blob));
    } catch (err) {
      setModalError(extractSkApiError(err, "Gagal memuat pratinjau dokumen PDF SK."));
    } finally {
      setLoadingDetail(false);
      setLoadingPreview(false);
    }
  };

  const handleDownloadPdf = async (dokumen: SkDokumenItem) => {
    try {
      const res = await axios.get(`/api/admin/sk-dokumen/${dokumen.id}/download`, {
        responseType: "blob",
      });
      const blob = new Blob([res.data], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `SK_Pembimbing_${dokumen.nomor_sk.replace(/[^A-Za-z0-9_-]/g, "_")}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      setModalError(extractSkApiError(err, "Gagal mengunduh file PDF SK."));
    }
  };

  const requestDecision = (decision: AdminVerifyDecision) => {
    setModalError(null);
    if (decision !== "TERVERIFIKASI" && !catatanAdmin.trim()) {
      setModalError(
        "Catatan Administrator wajib diisi ketika mengembalikan dokumen untuk perbaikan atau menolak SK."
      );
      return;
    }
    setPendingDecision(decision);
  };

  const executeDecision = async () => {
    if (!selectedItem || !pendingDecision) return;

    try {
      setSubmittingDecision(true);
      setModalError(null);

      const payload: Record<string, string | null> = {
        status_dokumen: pendingDecision,
        catatan_admin: catatanAdmin.trim() || null,
      };
      if (pendingDecision === "TERVERIFIKASI" && tanggalMulai) {
        payload.tanggal_mulai = tanggalMulai;
      }

      const res = await axios.patch(`/api/admin/sk-dokumen/${selectedItem.id}/verifikasi`, payload);

      setPendingDecision(null);
      closeModal();
      setSuccessMsg(res.data?.message || "Keputusan verifikasi SK berhasil disimpan.");
      await fetchList();
    } catch (err) {
      setPendingDecision(null);
      setModalError(extractSkApiError(err, "Gagal menyimpan keputusan verifikasi SK."));
    } finally {
      setSubmittingDecision(false);
    }
  };

  const renderBadge = (status: SkDokumenStatus) => {
    const meta = SK_STATUS_META[status] ?? {
      label: status,
      badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    };
    return (
      <span className={`px-2.5 py-1 rounded-full border text-[11px] font-bold ${meta.badgeClass}`}>
        {meta.label}
      </span>
    );
  };

  const canVerifySelected =
    selectedItem &&
    selectedItem.is_terkini &&
    (selectedItem.status_dokumen === "MENUNGGU_PEMERIKSAAN" ||
      selectedItem.status_dokumen === "PERLU_PERBAIKAN");

  const proposalAdvisor = selectedItem?.skripsi?.penugasan_pembimbing?.find(
    (p) => p.tahap === "proposal" && p.status_penugasan === "AKTIF"
  );

  return (
    <div className="space-y-5">
      {errorMsg && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)}>
            <X className="w-4 h-4 text-rose-400" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button type="button" onClick={() => setSuccessMsg(null)}>
            <X className="w-4 h-4 text-emerald-400" />
          </button>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="bg-white p-5 rounded-3xl border border-slate-100 shadow-sm flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari nama mahasiswa, NIM, atau nomor SK..."
            className="w-full pl-10 pr-4 py-2.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-[#15803D]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3.5 py-2.5 text-xs rounded-xl border border-slate-200 bg-white font-medium text-slate-700"
          >
            <option value="ALL">Semua Status</option>
            <option value="MENUNGGU_PEMERIKSAAN">Menunggu Verifikasi</option>
            <option value="PERLU_PERBAIKAN">Perlu Perbaikan</option>
            <option value="TERVERIFIKASI">Terverifikasi</option>
            <option value="DITOLAK">Ditolak</option>
          </select>

          <button
            type="button"
            onClick={() => void fetchList()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Segarkan
          </button>
        </div>
      </div>

      {/* Tabel Antrean SK */}
      <div className="bg-white rounded-3xl border border-slate-100 shadow-sm overflow-hidden">
        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-[#15803D]" /> Memuat daftar SK Pembimbing Skripsi...
          </div>
        ) : items.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            Belum ada dokumen SK Pembimbing Skripsi pada filter saat ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-100 text-[11px] text-slate-500 uppercase tracking-wider">
                  <th className="py-3.5 px-4 font-semibold">Mahasiswa</th>
                  <th className="py-3.5 px-4 font-semibold">Nomor &amp; Tgl SK</th>
                  <th className="py-3.5 px-4 font-semibold">Dospem 1 &amp; 2 Usulan</th>
                  <th className="py-3.5 px-4 font-semibold">Status</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/50 transition">
                    <td className="py-3.5 px-4 align-top">
                      <p className="font-bold text-slate-900">
                        {item.mahasiswa?.nama_mahasiswa ?? "Mahasiswa"}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        {item.mahasiswa?.NIM ?? "-"} • {item.mahasiswa?.prodi ?? "-"}
                      </p>
                      {item.skripsi?.judul && (
                        <p className="text-[11px] text-slate-600 mt-1 line-clamp-1 max-w-xs">
                          {item.skripsi.judul}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 align-top">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-slate-800">{item.nomor_sk}</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-bold text-slate-600">
                          v{item.versi_ke}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Tgl: {formatSkTanggal(item.tanggal_sk)} • {formatSkFileSize(item.file_size_bytes)}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 align-top space-y-1">
                      <p className="text-[11px]">
                        <span className="font-semibold text-slate-500">P1:</span>{" "}
                        <span className="font-bold text-slate-800">
                          {item.dosen1_usulan?.nama_dosen ?? "-"}
                        </span>
                      </p>
                      <p className="text-[11px]">
                        <span className="font-semibold text-slate-500">P2:</span>{" "}
                        <span className="font-bold text-slate-800">
                          {item.dosen2_usulan?.nama_dosen ?? "-"}
                        </span>
                      </p>
                    </td>
                    <td className="py-3.5 px-4 align-top">
                      {renderBadge(item.status_dokumen)}
                      {!item.is_terkini && (
                        <p className="text-[10px] text-slate-400 mt-1">Arsip versi lama</p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 align-top text-right">
                      <button
                        type="button"
                        onClick={() => void openInspectionModal(item)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-[#15803D] border border-emerald-200 font-bold text-xs transition"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Periksa SK
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal Pemeriksaan SK */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-3xl max-w-5xl w-full max-h-[92vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
            {/* Header */}
            <div className="p-5 border-b border-slate-100 flex items-center justify-between gap-3 bg-slate-50/70">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-emerald-100 text-[#15803D]">
                  <FileCheck2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Pemeriksaan SK Pembimbing Skripsi — {selectedItem.mahasiswa?.nama_mahasiswa}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    No. SK: {selectedItem.nomor_sk} • Versi {selectedItem.versi_ke}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Kolom Kiri: Metadata & Form Aksi */}
              <div className="space-y-4 text-xs">
                {modalError && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{modalError}</span>
                  </div>
                )}

                {loadingDetail && (
                  <div className="flex items-center gap-2 text-slate-500 text-xs">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Memuat detail lengkap...
                  </div>
                )}

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">Data Akademik Mahasiswa</span>
                    {renderBadge(selectedItem.status_dokumen)}
                  </div>
                  <p>
                    <span className="text-slate-500">Nama / NIM:</span>{" "}
                    <strong>{selectedItem.mahasiswa?.nama_mahasiswa}</strong> ({selectedItem.mahasiswa?.NIM})
                  </p>
                  <p>
                    <span className="text-slate-500">Prodi / Fakultas:</span>{" "}
                    {selectedItem.mahasiswa?.prodi || "-"} / {selectedItem.mahasiswa?.fakultas || "-"}
                  </p>
                  <p>
                    <span className="text-slate-500">Judul Skripsi:</span>{" "}
                    {selectedItem.skripsi?.judul || "-"}
                  </p>
                  {proposalAdvisor && (
                    <p>
                      <span className="text-slate-500">Pembimbing Proposal Sebelumnya:</span>{" "}
                      <strong>{proposalAdvisor.dosen?.nama_dosen ?? "-"}</strong>
                    </p>
                  )}
                </div>

                <div className="p-4 rounded-2xl bg-emerald-50/50 border border-emerald-200 space-y-2">
                  <p className="font-bold text-emerald-950">Data Input Mahasiswa pada Form SK</p>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-[11px] text-slate-500">Nomor SK:</span>
                      <p className="font-bold text-slate-900">{selectedItem.nomor_sk}</p>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500">Tanggal SK:</span>
                      <p className="font-bold text-slate-900">
                        {formatSkTanggal(selectedItem.tanggal_sk)}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500">Pembimbing 1 Usulan:</span>
                      <p className="font-bold text-slate-900">
                        {selectedItem.dosen1_usulan?.nama_dosen ?? "-"}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-slate-500">Pembimbing 2 Usulan:</span>
                      <p className="font-bold text-slate-900">
                        {selectedItem.dosen2_usulan?.nama_dosen ?? "-"}
                      </p>
                    </div>
                  </div>
                </div>

                {canVerifySelected ? (
                  <div className="p-4 rounded-2xl border border-slate-200 space-y-3">
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        Periksa kecocokan Nomor SK, Tanggal SK, nama Pembimbing 1 &amp; 2, serta tanda tangan pada PDF di sebelah kanan. Jika tidak cocok, wajib pilih <strong>Minta Perbaikan</strong>.
                      </span>
                    </div>

                    <div className="space-y-1">
                      <label className="block font-semibold text-slate-700">
                        Tanggal Mulai Penugasan (opsional, default tanggal SK)
                      </label>
                      <input
                        type="date"
                        value={tanggalMulai}
                        onChange={(e) => setTanggalMulai(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="block font-semibold text-slate-700">
                        Catatan Verifikasi Admin (wajib jika Minta Perbaikan / Tolak)
                      </label>
                      <textarea
                        rows={3}
                        value={catatanAdmin}
                        onChange={(e) => setCatatanAdmin(e.target.value)}
                        maxLength={1000}
                        placeholder="Tuliskan catatan pemeriksaan atau alasan perbaikan..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                      />
                    </div>

                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => requestDecision("TERVERIFIKASI")}
                        className="px-4 py-2 rounded-xl bg-[#15803D] hover:bg-emerald-800 text-white font-bold inline-flex items-center gap-1.5 transition"
                      >
                        <CheckCircle2 className="w-4 h-4" /> Sahkan SK &amp; Tetapkan Dospem 1 &amp; 2
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDecision("PERLU_PERBAIKAN")}
                        className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold inline-flex items-center gap-1.5 transition"
                      >
                        <AlertTriangle className="w-4 h-4" /> Minta Perbaikan
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDecision("DITOLAK")}
                        className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold inline-flex items-center gap-1.5 transition"
                      >
                        <XCircle className="w-4 h-4" /> Tolak
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                    <p className="font-bold text-slate-800">Hasil Pemeriksaan &amp; Penugasan</p>
                    {selectedItem.catatan_admin && (
                      <p className="text-slate-600">
                        <span className="font-semibold">Catatan:</span> {selectedItem.catatan_admin}
                      </p>
                    )}
                    {selectedItem.penugasan_pembimbing && selectedItem.penugasan_pembimbing.length > 0 && (
                      <div className="space-y-1 pt-1">
                        {selectedItem.penugasan_pembimbing.map((p) => (
                          <div
                            key={p.id}
                            className="p-2 bg-white rounded-xl border border-slate-200 flex items-center justify-between"
                          >
                            <span>
                              <strong>Pembimbing {p.pembimbing_ke}:</strong> {p.dosen?.nama_dosen ?? "-"}
                            </span>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              {p.status_penugasan} {p.bchat_room?.room_uuid ? "• B-CHAT Aktif" : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Kolom Kanan: Pratinjau PDF SK */}
              <div className="flex flex-col space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800">Pratinjau Scan PDF SK</span>
                  <div className="flex items-center gap-2">
                    {pdfPreviewUrl && (
                      <a
                        href={pdfPreviewUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <ExternalLink className="w-3 h-3" /> Buka Tab Baru
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDownloadPdf(selectedItem)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="w-3 h-3" /> Unduh
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-[420px] rounded-2xl border border-slate-200 bg-slate-100 overflow-hidden flex items-center justify-center">
                  {loadingPreview ? (
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin text-[#15803D]" /> Memuat pratinjau PDF...
                    </div>
                  ) : pdfPreviewUrl ? (
                    <iframe
                      src={pdfPreviewUrl}
                      title="Pratinjau SK Pembimbing Skripsi"
                      className="w-full h-[460px] border-0"
                    />
                  ) : (
                    <div className="text-xs text-slate-500 p-4 text-center">
                      Pratinjau PDF tidak tersedia. Gunakan tombol Unduh.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={pendingDecision !== null}
        title={
          pendingDecision === "TERVERIFIKASI"
            ? "Sahkan SK & Tetapkan Dospem 1 & 2?"
            : pendingDecision === "PERLU_PERBAIKAN"
              ? "Kembalikan SK untuk Perbaikan?"
              : "Tolak Dokumen SK Ini?"
        }
        description={
          pendingDecision === "TERVERIFIKASI" ? (
            <p>
              Sistem akan mengesahkan SK <strong>{selectedItem?.nomor_sk}</strong>, menetapkan{" "}
              <strong>{selectedItem?.dosen1_usulan?.nama_dosen}</strong> (Pembimbing 1) dan{" "}
              <strong>{selectedItem?.dosen2_usulan?.nama_dosen}</strong> (Pembimbing 2) sebagai pembimbing skripsi aktif, serta langsung mengaktifkan 2 ruang chat E2EE B-CHAT Skripsi.
            </p>
          ) : (
            <p>
              Dokumen SK akan dikembalikan ke mahasiswa dengan status{" "}
              <strong>{pendingDecision}</strong> beserta catatan Anda.
            </p>
          )
        }
        warningText={
          pendingDecision === "TERVERIFIKASI"
            ? "Tindakan ini mengaktifkan penugasan pembimbing skripsi dan membuka akses B-CHAT Skripsi secara langsung."
            : undefined
        }
        confirmLabel="Ya, Proses Keputusan"
        loading={submittingDecision}
        onConfirm={() => void executeDecision()}
        onCancel={() => setPendingDecision(null)}
      />
    </div>
  );
}
