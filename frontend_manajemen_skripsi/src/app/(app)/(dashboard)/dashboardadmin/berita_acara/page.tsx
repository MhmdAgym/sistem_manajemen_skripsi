"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  Eye,
  FileText,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import axios from "@/lib/axios";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import {
  BERITA_ACARA_STATUS_META,
  extractSemproApiErrorMessage,
  formatTanggalIndonesia,
  type AdminBeritaAcaraListResponse,
  type AdminBeritaAcaraSummaryItem,
  type SemproPelaksanaanData,
} from "@/components/sempro/sempro-types";
import {
  SemproPrintDocuments,
  type SemproPrintDocScope,
} from "@/components/sempro/SemproPrintDocuments";

export default function BeritaAcaraPage() {
  const [listData, setListData] = useState<AdminBeritaAcaraListResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [fakultasFilter, setFakultasFilter] = useState<string>("");
  const [prodiFilter, setProdiFilter] = useState<string>("");

  const [selectedDetail, setSelectedDetail] = useState<SemproPelaksanaanData | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailMode, setDetailMode] = useState<"detail" | "print">("detail");
  const [printScope, setPrintScope] = useState<SemproPrintDocScope>("paket-lengkap");

  const [keputusanAdmin, setKeputusanAdmin] = useState<"lulus" | "tidak lulus">("lulus");
  const [catatanAdmin, setCatatanAdmin] = useState<string>("");
  const [confirmSahkanOpen, setConfirmSahkanOpen] = useState<boolean>(false);
  const [submittingSahkan, setSubmittingSahkan] = useState<boolean>(false);
  const [downloadingDocx, setDownloadingDocx] = useState<string | null>(null);

  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  const fetchList = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const params: Record<string, string> = {};
      if (statusFilter !== "ALL") params.status_berita_acara = statusFilter;
      if (fakultasFilter) params.fakultas = fakultasFilter;
      if (prodiFilter) params.prodi = prodiFilter;
      if (search.trim()) params.search = search.trim();

      const res = await axios.get("/api/admin/berita-acara", { params });
      if (res.data?.status === "success" && res.data?.data) {
        setListData(res.data.data as AdminBeritaAcaraListResponse);
      }
    } catch (err) {
      setError(extractSemproApiErrorMessage(err, "Gagal memuat daftar Berita Acara Sempro."));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, fakultasFilter, prodiFilter, search]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  const fakultasOptions = useMemo(
    () => Object.keys(listData?.fakultas_prodi_options ?? {}),
    [listData]
  );

  const prodiOptions = useMemo(() => {
    const mapping = listData?.fakultas_prodi_options ?? {};
    if (fakultasFilter && mapping[fakultasFilter]) {
      return mapping[fakultasFilter];
    }
    return Object.values(mapping).flat();
  }, [listData, fakultasFilter]);

  const handleOpenDetail = async (idSempro: number, mode: "detail" | "print" = "detail") => {
    try {
      setDetailLoading(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);
      const res = await axios.get(`/api/admin/sempro/${idSempro}/pelaksanaan`);
      if (res.data?.status === "success" && res.data?.data) {
        const payload = res.data.data as SemproPelaksanaanData;
        setSelectedDetail(payload);
        setDetailMode(mode);
        setKeputusanAdmin(
          payload.berita_acara?.keputusan_akhir ??
            payload.berita_acara?.rekomendasi_hasil ??
            (payload.sempro.status_sempro === "lulus" ? "lulus" : "tidak lulus")
        );
        setCatatanAdmin("");
      }
    } catch (err) {
      setFeedbackError(
        extractSemproApiErrorMessage(err, "Gagal memuat detail pelaksanaan Berita Acara.")
      );
    } finally {
      setDetailLoading(false);
    }
  };

  const handleDownloadDocx = async (idSempro: number, jenis: SemproPrintDocScope) => {
    try {
      setDownloadingDocx(jenis);
      setFeedbackError(null);
      const res = await axios.get(`/api/admin/sempro/${idSempro}/dokumen-pelaksanaan/${jenis}/docx`, {
        responseType: "blob",
      });
      const blob = new Blob([res.data], {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const nim = selectedDetail?.sempro.mahasiswa?.NIM || String(idSempro);
      link.download = `UNUHA_SEMPRO_${jenis.toUpperCase().replace("-", "_")}_${nim}.docx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal mengunduh template DOCX resmi."));
    } finally {
      setDownloadingDocx(null);
    }
  };

  const handleSahkanHasil = async () => {
    if (!selectedDetail) return;
    try {
      setSubmittingSahkan(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);
      const res = await axios.patch(
        `/api/admin/sempro/${selectedDetail.sempro.id_sempro}/hasil`,
        {
          status_sempro: keputusanAdmin,
          catatan_admin: catatanAdmin.trim() || null,
        }
      );
      setFeedbackSuccess(
        res.data?.message || "Hasil akhir Sempro dan Berita Acara berhasil disahkan."
      );
      setConfirmSahkanOpen(false);
      await fetchList();
      await handleOpenDetail(selectedDetail.sempro.id_sempro, detailMode);
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal mengesahkan hasil akhir Sempro."));
      setConfirmSahkanOpen(false);
    } finally {
      setSubmittingSahkan(false);
    }
  };

  const items: AdminBeritaAcaraSummaryItem[] = listData?.items ?? [];

  return (
    <div className="space-y-6 font-sans text-slate-800">
      {/* Mode Pratinjau Cetak Full Page Khusus Admin */}
      {selectedDetail && detailMode === "print" ? (
        <div className="space-y-4">
          <div className="print:hidden bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-800 mr-2">
                Mode Cetak Resmi UNUHA — {selectedDetail.sempro.mahasiswa?.nama_mahasiswa}
              </span>
              {(
                [
                  ["paket-lengkap", "Paket Lengkap (Semua)"],
                  ["penilaian", "Lembar Penilaian"],
                  ["notulen", "Hasil Notulen"],
                  ["berita-acara", "Berita Acara"],
                ] as Array<[SemproPrintDocScope, string]>
              ).map(([scopeKey, label]) => (
                <button
                  key={scopeKey}
                  type="button"
                  onClick={() => setPrintScope(scopeKey)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                    printScope === scopeKey
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                <Printer className="w-4 h-4" /> Cetak / Simpan PDF
              </button>
              <button
                type="button"
                disabled={downloadingDocx !== null}
                onClick={() => void handleDownloadDocx(selectedDetail.sempro.id_sempro, printScope)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                {downloadingDocx ? "Menyiapkan DOCX..." : "Unduh DOCX (Template Kampus)"}
              </button>
              <button
                type="button"
                onClick={() => setDetailMode("detail")}
                className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold hover:bg-slate-100"
              >
                Kembali ke Daftar
              </button>
            </div>
          </div>

          {feedbackError && (
            <div className="print:hidden p-3 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{feedbackError}</span>
            </div>
          )}

          <SemproPrintDocuments data={selectedDetail} scope={printScope} />
        </div>
      ) : (
        <>
          {/* Header Banner */}
          <div className="p-6 bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 rounded-3xl text-white shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">
                Berita Acara & Pelaksanaan Sempro
              </h1>
              <p className="text-xs text-emerald-100 mt-1">
                Pantau penilaian tim penguji & pembimbing, tinjau notulen, sahkan hasil akhir Sempro, serta cetak / unduh dokumen resmi UNUHA (khusus Admin).
              </p>
            </div>
            <button
              type="button"
              onClick={() => void fetchList()}
              disabled={loading}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-white/15 hover:bg-white/25 text-xs font-semibold text-white transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Segarkan Data
            </button>
          </div>

          {feedbackSuccess && (
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-900 flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{feedbackSuccess}</span>
            </div>
          )}
          {(feedbackError || error) && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900 flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{feedbackError || error}</span>
            </div>
          )}

          {/* Ringkasan Statistik */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm">
              <p className="text-[11px] text-slate-400 font-medium">Total Sempro Terjadwal/Selesai</p>
              <p className="text-2xl font-bold text-slate-800 mt-1">{listData?.ringkasan.total ?? 0}</p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm">
              <p className="text-[11px] text-slate-400 font-medium">Menunggu Pelaksanaan</p>
              <p className="text-2xl font-bold text-amber-600 mt-1">
                {listData?.ringkasan.menunggu_pelaksanaan ?? 0}
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm">
              <p className="text-[11px] text-slate-400 font-medium">Siap Disahkan Admin</p>
              <p className="text-2xl font-bold text-indigo-600 mt-1">
                {listData?.ringkasan.siap_disahkan ?? 0}
              </p>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm">
              <p className="text-[11px] text-slate-400 font-medium">Sah & Selesai</p>
              <p className="text-2xl font-bold text-emerald-600 mt-1">
                {listData?.ringkasan.sudah_disahkan ?? 0}
              </p>
            </div>
          </div>

          {/* Filter & Tabel */}
          <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                <FileText className="w-4 h-4 text-emerald-600" /> Antrean & Arsip Berita Acara
              </h2>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Cari nama, NIM, judul..."
                    className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white"
                  />
                </div>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white"
                >
                  <option value="ALL">Semua Status Berita Acara</option>
                  <option value="BELUM_DISUSUN">Belum Disusun</option>
                  <option value="DIFINALISASI_PENGUJI">Siap Disahkan Admin</option>
                  <option value="DISAHKAN_ADMIN">Sah & Selesai</option>
                </select>
                <select
                  value={fakultasFilter}
                  onChange={(e) => {
                    setFakultasFilter(e.target.value);
                    setProdiFilter("");
                  }}
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white"
                >
                  <option value="">Semua Fakultas</option>
                  {fakultasOptions.map((fak) => (
                    <option key={fak} value={fak}>
                      {fak}
                    </option>
                  ))}
                </select>
                <select
                  value={prodiFilter}
                  onChange={(e) => setProdiFilter(e.target.value)}
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white"
                >
                  <option value="">Semua Prodi</option>
                  {prodiOptions.map((prodi) => (
                    <option key={prodi} value={prodi}>
                      {prodi}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {loading ? (
              <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Memuat daftar Berita Acara...
              </div>
            ) : items.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-2xl">
                Belum ada data pelaksanaan atau Berita Acara Sempro untuk filter saat ini.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 text-left">
                      <th className="py-3 px-3">Mahasiswa & Judul</th>
                      <th className="py-3 px-3">Jadwal & Penguji</th>
                      <th className="py-3 px-3">Progres Pelaksanaan</th>
                      <th className="py-3 px-3">Nilai Akhir</th>
                      <th className="py-3 px-3">Status Berita Acara</th>
                      <th className="py-3 px-3 text-right">Aksi Admin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((row) => {
                      const baMeta = BERITA_ACARA_STATUS_META[row.status_berita_acara];
                      const canPrintOrDocx =
                        row.status_berita_acara === "DIFINALISASI_PENGUJI" ||
                        row.status_berita_acara === "DISAHKAN_ADMIN";

                      return (
                        <tr key={row.id_sempro} className="hover:bg-slate-50/70">
                          <td className="py-3 px-3 max-w-xs">
                            <p className="font-bold text-slate-900">
                              {row.mahasiswa?.nama_mahasiswa ?? "-"}{" "}
                              <span className="font-normal text-slate-500">
                                ({row.mahasiswa?.NIM ?? "-"})
                              </span>
                            </p>
                            <p className="text-[11px] text-slate-500">{row.mahasiswa?.prodi ?? "-"}</p>
                            <p className="text-[11px] text-slate-700 line-clamp-2 mt-0.5">
                              &ldquo;{row.judul_skripsi ?? "-"}&rdquo;
                            </p>
                          </td>
                          <td className="py-3 px-3">
                            <p className="font-semibold text-slate-800">
                              {formatTanggalIndonesia(row.tanggal_sempro)} • {row.waktu_sempro || "-"}
                            </p>
                            <p className="text-[11px] text-slate-500">{row.ruangan || "-"}</p>
                            <p className="text-[11px] text-slate-600 mt-0.5">
                              {row.penguji.map((p) => p.nama_dosen).filter(Boolean).join(" • ")}
                            </p>
                          </td>
                          <td className="py-3 px-3 space-y-1">
                            <p className="font-semibold text-slate-700">
                              Nilai: {row.penilai_submitted}/{row.penilai_total} penilai
                            </p>
                            <p
                              className={`text-[11px] font-semibold ${
                                row.notulen_terisi ? "text-emerald-700" : "text-amber-700"
                              }`}
                            >
                              Notulen: {row.notulen_terisi ? "Sudah Terisi" : "Belum Lengkap"}
                            </p>
                          </td>
                          <td className="py-3 px-3">
                            {row.berita_acara ? (
                              <div>
                                <p className="font-bold text-emerald-800">
                                  {Number(row.berita_acara.nilai_akhir).toFixed(2)} (
                                  {row.berita_acara.nilai_huruf})
                                </p>
                                <p className="text-[11px] uppercase font-bold text-slate-600">
                                  {row.berita_acara.keputusan_akhir ??
                                    row.berita_acara.rekomendasi_hasil}
                                </p>
                              </div>
                            ) : (
                              <span className="text-slate-400">-</span>
                            )}
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`inline-block px-2.5 py-1 rounded-full border text-[10px] font-bold ${baMeta.badgeClass}`}
                            >
                              {baMeta.label}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleOpenDetail(row.id_sempro, "detail")}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-[11px]"
                              >
                                <Eye className="w-3.5 h-3.5" /> Detail
                              </button>
                              {canPrintOrDocx && (
                                <button
                                  type="button"
                                  onClick={() => void handleOpenDetail(row.id_sempro, "print")}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px]"
                                >
                                  <Printer className="w-3.5 h-3.5" /> Cetak / DOCX
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Modal Detail Pelaksanaan & Pengesahan Admin */}
          {(detailLoading || (selectedDetail && detailMode === "detail")) && (
            <div
              className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
              role="dialog"
              aria-modal="true"
            >
              <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto border border-slate-100">
                <div className="sticky top-0 z-10 bg-white/95 backdrop-blur border-b border-slate-100 px-6 py-4 flex items-center justify-between gap-4">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Detail Pelaksanaan & Berita Acara Sempro
                    </h3>
                    {selectedDetail?.sempro.mahasiswa && (
                      <p className="text-xs text-slate-500">
                        {selectedDetail.sempro.mahasiswa.nama_mahasiswa} (
                        {selectedDetail.sempro.mahasiswa.NIM}) •{" "}
                        {selectedDetail.sempro.mahasiswa.prodi}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedDetail(null)}
                    className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {detailLoading || !selectedDetail ? (
                  <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                    Memuat detail pelaksanaan Sempro...
                  </div>
                ) : (
                  <div className="p-6 space-y-5 text-xs">
                    {/* Aksi Dokumen Resmi Khusus Admin */}
                    {(selectedDetail.berita_acara || selectedDetail.progress.semua_submit) && (
                      <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <p className="font-bold text-emerald-950">
                            Cetak & Unduh Dokumen Resmi UNUHA (Khusus Admin)
                          </p>
                          <p className="text-[11px] text-emerald-800">
                            Lembar Penilaian, Hasil Notulen, dan Berita Acara terisi otomatis dengan area tanda tangan kosong.
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setDetailMode("print")}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                          >
                            <Printer className="w-4 h-4" /> Pratinjau & Cetak PDF
                          </button>
                          {selectedDetail.berita_acara && (
                            <button
                              type="button"
                              disabled={downloadingDocx !== null}
                              onClick={() =>
                                void handleDownloadDocx(selectedDetail.sempro.id_sempro, "paket-lengkap")
                              }
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold disabled:opacity-50"
                            >
                              <Download className="w-4 h-4" />
                              {downloadingDocx === "paket-lengkap"
                                ? "Mengunduh..."
                                : "Unduh Paket DOCX"}
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Rekap Penilaian per Penilai */}
                    <div className="space-y-2">
                      <h4 className="font-bold text-slate-800 uppercase tracking-wide">
                        Rekap Penilaian ({selectedDetail.progress.submitted_count}/
                        {selectedDetail.progress.total_required})
                      </h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {selectedDetail.daftar_penilai.map((p) => (
                          <div
                            key={p.dosen_id}
                            className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                          >
                            <div>
                              <p className="font-bold text-slate-800">{p.peran_label}</p>
                              <p className="text-slate-600">{p.nama_dosen}</p>
                            </div>
                            {p.sudah_submit && p.penilaian ? (
                              <div className="text-right">
                                <p className="font-bold text-emerald-700 text-sm">
                                  {p.penilaian.skor_akhir.toFixed(2)}
                                </p>
                                <p className="text-[10px] text-slate-500">
                                  A: {p.penilaian.rerata_a.toFixed(2)} • B:{" "}
                                  {p.penilaian.rerata_b.toFixed(2)}
                                </p>
                              </div>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">
                                Belum Submit
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                      {selectedDetail.rekap_nilai && (
                        <div className="p-3.5 rounded-2xl bg-indigo-50 border border-indigo-200 flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <span className="text-indigo-900 font-semibold">Nilai Akhir (NA): </span>
                            <strong className="text-indigo-950 text-sm">
                              {selectedDetail.rekap_nilai.nilai_akhir.toFixed(2)} (
                              {selectedDetail.rekap_nilai.nilai_huruf} /{" "}
                              {selectedDetail.rekap_nilai.angka_mutu.toFixed(2)})
                            </strong>
                          </div>
                          <div>
                            <span className="text-indigo-900 font-semibold">Usulan: </span>
                            <strong className="uppercase text-emerald-800">
                              {selectedDetail.rekap_nilai.rekomendasi_hasil}
                            </strong>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Ringkasan Notulen */}
                    <div className="space-y-2">
                      <h4 className="font-bold text-slate-800 uppercase tracking-wide">
                        Hasil Notulen Ujian
                      </h4>
                      {selectedDetail.notulen ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                            <p className="font-bold text-slate-700">Hasil Notulen Penguji 1</p>
                            <p className="whitespace-pre-line text-slate-700">
                              {selectedDetail.notulen.notulen_penguji_1}
                            </p>
                          </div>
                          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                            <p className="font-bold text-slate-700">Hasil Notulen Penguji 2</p>
                            <p className="whitespace-pre-line text-slate-700">
                              {selectedDetail.notulen.notulen_penguji_2}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <p className="text-slate-500">Notulen Ujian belum diisi.</p>
                      )}
                    </div>

                    {/* Pengesahan Akhir Admin */}
                    {selectedDetail.hak_akses.boleh_sahkan_admin ? (
                      <div className="p-5 rounded-2xl border border-blue-200 bg-blue-50/40 space-y-3">
                        <h4 className="font-bold text-blue-950 flex items-center gap-2">
                          <ClipboardCheck className="w-4 h-4 text-blue-700" />
                          Pengesahan Hasil Akhir Seminar Proposal (Otomatis Arsip B-CHAT saat Lulus)
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <select
                            value={keputusanAdmin}
                            onChange={(e) =>
                              setKeputusanAdmin(e.target.value as "lulus" | "tidak lulus")
                            }
                            className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                          >
                            <option value="lulus">Lulus Seminar Proposal</option>
                            <option value="tidak lulus">Tidak Lulus Seminar Proposal</option>
                          </select>
                          <input
                            type="text"
                            value={catatanAdmin}
                            onChange={(e) => setCatatanAdmin(e.target.value)}
                            placeholder="Catatan pengesahan Admin (opsional)..."
                            className="sm:col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfirmSahkanOpen(true)}
                          disabled={submittingSahkan}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold disabled:opacity-50"
                        >
                          <ShieldCheck className="w-4 h-4" /> Sahkan Hasil Akhir & Terbitkan Berita Acara
                        </button>
                      </div>
                    ) : selectedDetail.sempro.status_pendaftaran === "SELESAI" ? (
                      <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                        Hasil Seminar Proposal telah disahkan Admin:{" "}
                        <span className="uppercase">{selectedDetail.sempro.status_sempro}</span>.
                      </div>
                    ) : (
                      <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2">
                        <Clock className="w-4 h-4 shrink-0" />
                        Pengesahan Admin terbuka setelah seluruh penilaian masuk, Notulen terisi, dan Berita Acara difinalisasi oleh Penguji 1.
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          <ConfirmActionModal
            open={confirmSahkanOpen}
            title="Konfirmasi Pengesahan Hasil Akhir Sempro"
            description={`Apakah Anda yakin mengesahkan hasil Seminar Proposal untuk ${
              selectedDetail?.sempro.mahasiswa?.nama_mahasiswa ?? "mahasiswa ini"
            } dengan keputusan "${keputusanAdmin.toUpperCase()}"?`}
            warningText={
              keputusanAdmin === "lulus"
                ? "Mengesahkan LULUS akan mengarsipkan ruang diskusi B-CHAT tahap Proposal secara otomatis."
                : "Keputusan TIDAK LULUS akan membuka kembali hak pendaftaran Sempro ulang bagi mahasiswa."
            }
            confirmLabel="Ya, Sahkan Hasil Akhir"
            loading={submittingSahkan}
            onConfirm={handleSahkanHasil}
            onCancel={() => setConfirmSahkanOpen(false)}
          />
        </>
      )}
    </div>
  );
}
