"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileText,
  History,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import axios from "@/lib/axios";
import {
  DOKUMEN_STATUS_META,
  PENDAFTARAN_STATUS_META,
  extractSemproApiErrorMessage,
  formatFileSize,
  formatTanggalIndonesia,
  type AdminSemproDetailData,
  type SemproDokumenItem,
  type SemproDokumenStatus,
  type SemproDosenSummary,
  type SemproItem,
} from "@/components/sempro/sempro-types";
import { DocxPreviewModal, type DocxPreviewPayload } from "@/components/sempro/DocxPreviewModal";

export default function ManajemenSemproPage() {
  const [items, setItems] = useState<SemproItem[]>([]);
  const [dosenOptions, setDosenOptions] = useState<SemproDosenSummary[]>([]);
  const [fakultasProdiMap, setFakultasProdiMap] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<"verifikasi" | "penjadwalan">("verifikasi");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [filterFakultas, setFilterFakultas] = useState<string>("all");
  const [filterProdi, setFilterProdi] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [docxPreviewOpen, setDocxPreviewOpen] = useState<boolean>(false);
  const [docxPreviewLoading, setDocxPreviewLoading] = useState<boolean>(false);
  const [docxPreviewError, setDocxPreviewError] = useState<string | null>(null);
  const [docxPreviewTitle, setDocxPreviewTitle] = useState<string>("");
  const [docxPreviewData, setDocxPreviewData] = useState<DocxPreviewPayload | null>(null);
  const [docxPreviewTarget, setDocxPreviewTarget] = useState<{ semproId: number; doc: SemproDokumenItem } | null>(null);

  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  // Modal detail / pemeriksaan
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detail, setDetail] = useState<AdminSemproDetailData | null>(null);

  // State pemeriksaan dokumen
  const [docChecks, setDocChecks] = useState<
    Record<string, { status_dokumen: SemproDokumenStatus; catatan_admin: string }>
  >({});
  const [savingChecks, setSavingChecks] = useState<boolean>(false);

  // State keputusan & jadwal
  const [catatanKeputusan, setCatatanKeputusan] = useState<string>("");
  const [tanggalSempro, setTanggalSempro] = useState<string>("");
  const [waktuSempro, setWaktuSempro] = useState<string>("09:00");
  const [ruangan, setRuangan] = useState<string>("");
  const [penguji1Id, setPenguji1Id] = useState<string>("");
  const [penguji2Id, setPenguji2Id] = useState<string>("");
  const [submittingDecision, setSubmittingDecision] = useState<boolean>(false);

  // State hasil akhir
  const [statusHasil, setStatusHasil] = useState<"lulus" | "tidak lulus">("lulus");
  const [catatanHasil, setCatatanHasil] = useState<string>("");
  const [submittingResult, setSubmittingResult] = useState<boolean>(false);

  const fetchQueue = useCallback(async () => {
    try {
      setLoading(true);
      setFeedbackError(null);
      const params: Record<string, string> = {};
      if (filterFakultas !== "all") params.fakultas = filterFakultas;
      if (filterProdi !== "all") params.prodi = filterProdi;
      if (searchQuery.trim()) params.search = searchQuery.trim();

      const res = await axios.get("/api/admin/sempro", { params });
      if (res.data?.status === "success" && res.data?.data) {
        setItems(Array.isArray(res.data.data.items) ? res.data.data.items : []);
        setDosenOptions(Array.isArray(res.data.data.dosen_options) ? res.data.data.dosen_options : []);
        if (
          res.data.data.fakultas_prodi_options &&
          typeof res.data.data.fakultas_prodi_options === "object"
        ) {
          setFakultasProdiMap(res.data.data.fakultas_prodi_options as Record<string, string[]>);
        }
      } else {
        setItems([]);
      }
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal memuat antrean pendaftaran Seminar Proposal."));
    } finally {
      setLoading(false);
    }
  }, [filterFakultas, filterProdi, searchQuery]);

  const verificationItems = useMemo(
    () =>
      items.filter((it) =>
        ["MENUNGGU_VERIFIKASI", "REVISI_BERKAS", "DITOLAK"].includes(it.status_pendaftaran)
      ),
    [items]
  );

  const schedulingItems = useMemo(
    () =>
      items.filter((it) =>
        ["BERKAS_DISETUJUI", "TERJADWAL", "SELESAI"].includes(it.status_pendaftaran)
      ),
    [items]
  );

  const readyToScheduleCount = useMemo(
    () => items.filter((it) => it.status_pendaftaran === "BERKAS_DISETUJUI").length,
    [items]
  );

  const displayedItems = useMemo(() => {
    const base = activeTab === "verifikasi" ? verificationItems : schedulingItems;
    if (filterStatus === "all") return base;
    return base.filter((it) => it.status_pendaftaran === filterStatus);
  }, [activeTab, filterStatus, verificationItems, schedulingItems]);

  const fakultasList = useMemo(() => Object.keys(fakultasProdiMap), [fakultasProdiMap]);

  const prodiList = useMemo(() => {
    if (filterFakultas !== "all") {
      return fakultasProdiMap[filterFakultas] ?? [];
    }
    return Object.values(fakultasProdiMap).flat();
  }, [fakultasProdiMap, filterFakultas]);

  useEffect(() => {
    fetchQueue();
  }, [fetchQueue]);

  const hydrateDetailState = (payload: AdminSemproDetailData) => {
    setDetail(payload);
    const nextChecks: Record<string, { status_dokumen: SemproDokumenStatus; catatan_admin: string }> = {};
    for (const doc of payload.sempro.dokumen_terkini ?? []) {
      nextChecks[doc.slot_kode] = {
        status_dokumen: doc.status_dokumen,
        catatan_admin: doc.catatan_admin ?? "",
      };
    }
    setDocChecks(nextChecks);
    setCatatanKeputusan("");
    setTanggalSempro((payload.sempro.tanggal_sempro ?? "").slice(0, 10));
    setWaktuSempro(payload.sempro.waktu_sempro ?? "09:00");
    setRuangan(payload.sempro.ruangan ?? "");

    const advisorIds = new Set<number>();
    for (const pembimbing of payload.pembimbing_proposal ?? []) {
      if (pembimbing.tahap === "proposal" && pembimbing.status_penugasan === "AKTIF") {
        const resolvedId = pembimbing.dosen?.id_dosen ?? pembimbing.dosen_id;
        if (typeof resolvedId === "number" && resolvedId > 0) {
          advisorIds.add(resolvedId);
        }
      }
    }

    const p1 = payload.sempro.penguji_sempro?.find((p) => p.peran === "penguji 1");
    const p2 = payload.sempro.penguji_sempro?.find((p) => p.peran === "penguji 2");
    setPenguji1Id(p1 && !advisorIds.has(p1.id_dosen) ? String(p1.id_dosen) : "");
    setPenguji2Id(p2 && !advisorIds.has(p2.id_dosen) ? String(p2.id_dosen) : "");
    setStatusHasil(payload.sempro.status_sempro === "lulus" ? "lulus" : "tidak lulus");
    setCatatanHasil("");
  };

  const handleOpenDetail = async (idSempro: number) => {
    try {
      setDetailLoading(true);
      setFeedbackError(null);
      const res = await axios.get(`/api/admin/sempro/${idSempro}`);
      if (res.data?.status === "success" && res.data?.data) {
        hydrateDetailState(res.data.data as AdminSemproDetailData);
      }
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal memuat detail pendaftaran Sempro."));
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSaveDocChecks = async (verifyAllQuick = false) => {
    if (!detail) return;

    const currentDocs = detail.sempro.dokumen_terkini ?? [];
    if (currentDocs.length === 0) return;

    const itemsPayload = currentDocs.map((doc) => ({
      slot_kode: doc.slot_kode,
      status_dokumen: verifyAllQuick
        ? "TERVERIFIKASI"
        : docChecks[doc.slot_kode]?.status_dokumen ?? "MENUNGGU_PEMERIKSAAN",
      catatan_admin: verifyAllQuick
        ? null
        : docChecks[doc.slot_kode]?.catatan_admin?.trim() || null,
    }));

    const hasPending = itemsPayload.some((it) => it.status_dokumen === "MENUNGGU_PEMERIKSAAN");
    if (hasPending) {
      setFeedbackError("Pilih hasil pemeriksaan (Terverifikasi / Ditolak) untuk setiap dokumen sebelum menyimpan.");
      return;
    }

    try {
      setSavingChecks(true);
      setFeedbackError(null);
      const res = await axios.patch(
        `/api/admin/sempro/${detail.sempro.id_sempro}/verifikasi-dokumen`,
        { items: itemsPayload }
      );
      setFeedbackSuccess(res.data?.message || "Hasil pemeriksaan dokumen berhasil disimpan.");
      await handleOpenDetail(detail.sempro.id_sempro);
      await fetchQueue();
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal menyimpan pemeriksaan dokumen."));
    } finally {
      setSavingChecks(false);
    }
  };

  const activeProposalAdvisorIds = useMemo(() => {
    const ids = new Set<number>();
    for (const p of detail?.pembimbing_proposal ?? []) {
      if (p.tahap === "proposal" && p.status_penugasan === "AKTIF") {
        const resolvedId = p.dosen?.id_dosen ?? p.dosen_id;
        if (typeof resolvedId === "number" && resolvedId > 0) {
          ids.add(resolvedId);
        }
      }
    }
    return ids;
  }, [detail]);

  const eligibleExaminerOptions = useMemo(
    () => dosenOptions.filter((d) => !activeProposalAdvisorIds.has(d.id_dosen)),
    [dosenOptions, activeProposalAdvisorIds]
  );

  const penguji1Options = useMemo(
    () => eligibleExaminerOptions.filter((d) => String(d.id_dosen) !== penguji2Id),
    [eligibleExaminerOptions, penguji2Id]
  );

  const penguji2Options = useMemo(
    () => eligibleExaminerOptions.filter((d) => String(d.id_dosen) !== penguji1Id),
    [eligibleExaminerOptions, penguji1Id]
  );

  const validateScheduleAndExaminersInput = (): boolean => {
    if (!tanggalSempro || !waktuSempro.trim() || !ruangan.trim() || !penguji1Id || !penguji2Id) {
      setFeedbackError("Lengkapi tanggal, jam, ruangan, Penguji 1, dan Penguji 2.");
      return false;
    }
    if (penguji1Id === penguji2Id) {
      setFeedbackError("Dosen Penguji 1 dan Penguji 2 harus berbeda.");
      return false;
    }
    if (
      activeProposalAdvisorIds.has(Number(penguji1Id)) ||
      activeProposalAdvisorIds.has(Number(penguji2Id))
    ) {
      setFeedbackError("Dosen Pembimbing Proposal aktif tidak boleh ditetapkan sebagai Dosen Penguji Sempro.");
      return false;
    }
    return true;
  };

  const collectCheckedDocumentItems = (): Array<{
    slot_kode: string;
    status_dokumen: SemproDokumenStatus;
    catatan_admin: string | null;
  }> => {
    if (!detail) return [];
    const items: Array<{
      slot_kode: string;
      status_dokumen: SemproDokumenStatus;
      catatan_admin: string | null;
    }> = [];
    for (const doc of detail.sempro.dokumen_terkini ?? []) {
      const state = docChecks[doc.slot_kode];
      const status = state?.status_dokumen ?? doc.status_dokumen;
      if (status !== "MENUNGGU_PEMERIKSAAN") {
        items.push({
          slot_kode: doc.slot_kode,
          status_dokumen: status,
          catatan_admin: state?.catatan_admin?.trim() || null,
        });
      }
    }
    return items;
  };

  const handleDecision = async (
    aksi: "MINTA_REVISI" | "TOLAK" | "SETUJUI_BERKAS" | "SETUJUI_DAN_JADWALKAN"
  ) => {
    if (!detail) return;

    if ((aksi === "MINTA_REVISI" || aksi === "TOLAK") && !catatanKeputusan.trim()) {
      setFeedbackError("Catatan wajib diisi untuk meminta revisi atau menolak pendaftaran.");
      return;
    }

    const checkedDocItems = collectCheckedDocumentItems();
    if (aksi === "MINTA_REVISI") {
      const hasRevisionOrRejected = checkedDocItems.some(
        (it) => it.status_dokumen === "PERLU_PERBAIKAN" || it.status_dokumen === "DITOLAK"
      );
      if (!hasRevisionOrRejected) {
        setFeedbackError(
          "Tandai minimal satu dokumen sebagai Ditolak beserta catatannya sebelum mengembalikan untuk revisi."
        );
        return;
      }
    }

    if (aksi === "SETUJUI_BERKAS") {
      const docs = detail.sempro.dokumen_terkini ?? [];
      const hasUnverified =
        docs.length < 9 ||
        docs.some(
          (doc) => (docChecks[doc.slot_kode]?.status_dokumen ?? doc.status_dokumen) !== "TERVERIFIKASI"
        );
      if (hasUnverified) {
        setFeedbackError(
          "Pastikan seluruh 9 dokumen persyaratan berstatus Terverifikasi sebelum menyetujui berkas."
        );
        return;
      }
    }

    if (aksi === "SETUJUI_DAN_JADWALKAN" && !validateScheduleAndExaminersInput()) {
      return;
    }

    try {
      setSubmittingDecision(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const payload: Record<string, unknown> = {
        aksi,
        catatan_admin: catatanKeputusan.trim() || null,
      };
      if (checkedDocItems.length > 0) {
        payload.items = checkedDocItems;
      }
      if (aksi === "SETUJUI_DAN_JADWALKAN") {
        payload.tanggal_sempro = tanggalSempro;
        payload.waktu_sempro = waktuSempro.trim();
        payload.ruangan = ruangan.trim();
        payload.penguji_1_id = Number(penguji1Id);
        payload.penguji_2_id = Number(penguji2Id);
      }

      const res = await axios.patch(
        `/api/admin/sempro/${detail.sempro.id_sempro}/keputusan`,
        payload
      );
      setFeedbackSuccess(res.data?.message || "Keputusan pendaftaran Sempro berhasil diproses.");
      await handleOpenDetail(detail.sempro.id_sempro);
      await fetchQueue();
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal memproses keputusan pendaftaran Sempro."));
    } finally {
      setSubmittingDecision(false);
    }
  };

  const handleUpdateScheduleAndExaminers = async () => {
    if (!detail) return;
    if (!validateScheduleAndExaminersInput()) {
      return;
    }

    try {
      setSubmittingDecision(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const res = await axios.patch(
        `/api/admin/sempro/${detail.sempro.id_sempro}/jadwal-penguji`,
        {
          tanggal_sempro: tanggalSempro,
          waktu_sempro: waktuSempro.trim(),
          ruangan: ruangan.trim(),
          penguji_1_id: Number(penguji1Id),
          penguji_2_id: Number(penguji2Id),
          catatan_admin: catatanKeputusan.trim() || null,
        }
      );
      setFeedbackSuccess(res.data?.message || "Jadwal dan Dosen Penguji Sempro berhasil diperbarui.");
      await handleOpenDetail(detail.sempro.id_sempro);
      await fetchQueue();
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal memperbarui jadwal dan penguji Sempro."));
    } finally {
      setSubmittingDecision(false);
    }
  };

  const handleUpdateResult = async () => {
    if (!detail) return;
    try {
      setSubmittingResult(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const res = await axios.patch(`/api/admin/sempro/${detail.sempro.id_sempro}/hasil`, {
        status_sempro: statusHasil,
        catatan_admin: catatanHasil.trim() || null,
      });

      setFeedbackSuccess(res.data?.message || "Hasil akhir Sempro berhasil diperbarui.");
      await handleOpenDetail(detail.sempro.id_sempro);
      await fetchQueue();
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal memperbarui hasil akhir Sempro."));
    } finally {
      setSubmittingResult(false);
    }
  };

  const handleDownloadAdminDoc = async (semproId: number, doc: SemproDokumenItem, inline = false) => {
    try {
      const res = await axios.get(`/api/admin/sempro/${semproId}/dokumen/${doc.id}/download`, {
        params: inline ? { inline: 1 } : undefined,
        responseType: "blob",
      });
      const mimeType = doc.file_mime || "application/pdf";
      const url = window.URL.createObjectURL(new Blob([res.data], { type: mimeType }));
      if (inline && doc.file_ext === "pdf") {
        window.open(url, "_blank", "noopener,noreferrer");
      } else {
        const a = document.createElement("a");
        a.href = url;
        a.download = `Sempro_${doc.slot_kode}_v${doc.versi_ke}.${doc.file_ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      setTimeout(() => window.URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal mengakses berkas dokumen mahasiswa."));
    }
  };

  const handlePreviewAdminDoc = async (semproId: number, slotName: string, doc: SemproDokumenItem) => {
    if (doc.file_ext === "pdf") {
      await handleDownloadAdminDoc(semproId, doc, true);
      return;
    }

    if (doc.file_ext !== "docx") return;

    setDocxPreviewOpen(true);
    setDocxPreviewLoading(true);
    setDocxPreviewError(null);
    setDocxPreviewData(null);
    setDocxPreviewTitle(slotName);
    setDocxPreviewTarget({ semproId, doc });

    try {
      const res = await axios.get(`/api/admin/sempro/${semproId}/dokumen/${doc.id}/preview`);
      if (res.data?.status === "success" && res.data?.data) {
        setDocxPreviewData(res.data.data as DocxPreviewPayload);
      } else {
        setDocxPreviewError("Pratinjau DOCX tidak tersedia.");
      }
    } catch (err) {
      setDocxPreviewError(
        extractSemproApiErrorMessage(err, "Gagal memuat pratinjau dokumen DOCX. Silakan unduh berkas asli.")
      );
    } finally {
      setDocxPreviewLoading(false);
    }
  };

  const renderScheduleAndExaminersFields = () => (
    <>
      <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Tanggal Sempro
          </label>
          <input
            type="date"
            value={tanggalSempro}
            onChange={(e) => setTanggalSempro(e.target.value)}
            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Jam / Waktu
          </label>
          <input
            type="text"
            value={waktuSempro}
            onChange={(e) => setWaktuSempro(e.target.value)}
            placeholder="09:00 WIB"
            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Ruangan
          </label>
          <input
            type="text"
            value={ruangan}
            onChange={(e) => setRuangan(e.target.value)}
            placeholder="Ruang Sidang 1"
            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Dosen Penguji 1
          </label>
          <select
            value={penguji1Id}
            onChange={(e) => setPenguji1Id(e.target.value)}
            className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-xl bg-white"
          >
            <option value="">-- Pilih Penguji 1 --</option>
            {penguji1Options.map((d) => (
              <option key={d.id_dosen} value={String(d.id_dosen)}>
                {d.nama_dosen}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Dosen Penguji 2
          </label>
          <select
            value={penguji2Id}
            onChange={(e) => setPenguji2Id(e.target.value)}
            className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-xl bg-white"
          >
            <option value="">-- Pilih Penguji 2 --</option>
            {penguji2Options.map((d) => (
              <option key={d.id_dosen} value={String(d.id_dosen)}>
                {d.nama_dosen}
              </option>
            ))}
          </select>
        </div>
      </div>

      <p className="text-[11px] text-slate-600">
        Dosen Pembimbing Proposal aktif dikecualikan otomatis dari pilihan penguji, dan Penguji 1 serta Penguji 2 harus berbeda.
        {eligibleExaminerOptions.length < 2 && (
          <span className="text-rose-700 font-semibold ml-1">
            Minimal 2 dosen penguji independen dibutuhkan untuk penjadwalan.
          </span>
        )}
      </p>
    </>
  );

  return (
    <div className="space-y-6 font-sans text-slate-800">
      <div className="p-6 bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 rounded-3xl text-white shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Manajemen Seminar Proposal</h1>
          <p className="text-xs text-emerald-100 mt-1">
            Antrean verifikasi 9 berkas persyaratan Sempro, penjadwalan tanggal/jam/ruang, penetapan Penguji 1 & 2, dan hasil kelulusan.
          </p>
        </div>
        <button
          type="button"
          onClick={fetchQueue}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-white/15 hover:bg-white/25 text-xs font-semibold text-white transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Segarkan Antrean
        </button>
      </div>

      {feedbackSuccess && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-semibold">{feedbackSuccess}</span>
          </div>
          <button type="button" onClick={() => setFeedbackSuccess(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {feedbackError && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="font-semibold">{feedbackError}</span>
          </div>
          <button type="button" onClick={() => setFeedbackError(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 pb-4">
          <button
            type="button"
            onClick={() => {
              setActiveTab("verifikasi");
              setFilterStatus("all");
            }}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-bold transition ${
              activeTab === "verifikasi"
                ? "bg-emerald-600 text-white shadow-sm"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            <FileText className="w-4 h-4" />
            <span>Verifikasi Berkas Persyaratan</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                activeTab === "verifikasi"
                  ? "bg-white/20 text-white"
                  : "bg-white text-slate-700"
              }`}
            >
              {verificationItems.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("penjadwalan");
              setFilterStatus("all");
            }}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-bold transition ${
              activeTab === "penjadwalan"
                ? "bg-emerald-600 text-white shadow-sm"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            <Calendar className="w-4 h-4" />
            <span>Penjadwalan & Penetapan Penguji</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                activeTab === "penjadwalan"
                  ? "bg-white/20 text-white"
                  : "bg-white text-slate-700"
              }`}
            >
              {schedulingItems.length}
            </span>
            {readyToScheduleCount > 0 && (
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  activeTab === "penjadwalan"
                    ? "bg-amber-300 text-slate-900"
                    : "bg-indigo-100 text-indigo-800"
                }`}
              >
                {readyToScheduleCount} Siap Dijadwalkan
              </span>
            )}
          </button>
        </div>

        <p className="text-[11px] text-slate-500">
          {activeTab === "verifikasi"
            ? "Fokus pemeriksaan 9 dokumen persyaratan Sempro. Setelah seluruh dokumen terverifikasi, setujui berkas agar pendaftaran masuk ke halaman Penjadwalan & Penetapan Penguji."
            : "Halaman terpisah untuk menjadwalkan tanggal, waktu, ruangan, menetapkan 2 dosen penguji independen, mengoreksi jadwal, dan mencatat hasil akhir Sempro."}
        </p>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="relative md:col-span-5">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama, NIM, judul skripsi, prodi, atau fakultas..."
              className="w-full pl-10 pr-4 py-2 text-xs border border-slate-200 rounded-2xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          <select
            value={filterFakultas}
            onChange={(e) => {
              const nextFak = e.target.value;
              setFilterFakultas(nextFak);
              if (nextFak !== "all") {
                const allowed = fakultasProdiMap[nextFak] ?? [];
                if (filterProdi !== "all" && !allowed.includes(filterProdi)) {
                  setFilterProdi("all");
                }
              }
            }}
            className="md:col-span-3 px-3 py-2 text-xs border border-slate-200 rounded-2xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="all">Semua Fakultas</option>
            {fakultasList.map((fak) => (
              <option key={fak} value={fak}>
                {fak}
              </option>
            ))}
          </select>
          <select
            value={filterProdi}
            onChange={(e) => setFilterProdi(e.target.value)}
            className="md:col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-2xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="all">Semua Prodi</option>
            {prodiList.map((prodi) => (
              <option key={prodi} value={prodi}>
                {prodi}
              </option>
            ))}
          </select>
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="md:col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-2xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            {activeTab === "verifikasi" ? (
              <>
                <option value="all">Semua Status Verifikasi</option>
                <option value="MENUNGGU_VERIFIKASI">Menunggu Verifikasi</option>
                <option value="REVISI_BERKAS">Perlu Revisi Berkas</option>
                <option value="DITOLAK">Ditolak</option>
              </>
            ) : (
              <>
                <option value="all">Semua Status Penjadwalan</option>
                <option value="BERKAS_DISETUJUI">Berkas Disetujui (Menunggu Jadwal)</option>
                <option value="TERJADWAL">Disetujui & Terjadwal</option>
                <option value="SELESAI">Selesai</option>
              </>
            )}
          </select>
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Memuat antrean Sempro...
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            {activeTab === "verifikasi"
              ? "Tidak ada pendaftaran pada antrean verifikasi berkas yang cocok dengan filter saat ini."
              : "Tidak ada pendaftaran pada antrean penjadwalan & penguji yang cocok dengan filter saat ini."}
          </div>
        ) : (
          <div className="space-y-3">
            {displayedItems.map((item) => {
              const meta = PENDAFTARAN_STATUS_META[item.status_pendaftaran];
              const mhs = item.skripsi?.mahasiswa;
              const docsCount = item.dokumen_terkini?.length ?? 0;
              const verifiedCount = (item.dokumen_terkini ?? []).filter(
                (d) => d.status_dokumen === "TERVERIFIKASI"
              ).length;

              return (
                <div
                  key={item.id_sempro}
                  className="p-4 rounded-2xl border border-slate-200 hover:border-emerald-200 bg-slate-50/50 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-800">
                        {mhs?.nama_mahasiswa ?? "Mahasiswa"} ({mhs?.NIM ?? "-"})
                      </span>
                      <span className={`px-2.5 py-0.5 rounded-full border text-[10px] font-bold ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-200/70 text-slate-700 text-[10px] font-semibold">
                        Berkas: {verifiedCount}/{docsCount} Terverifikasi
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">{item.skripsi?.judul ?? "-"}</p>
                    {(mhs?.prodi || mhs?.fakultas) && (
                      <p className="text-[11px] text-slate-500">
                        {[mhs?.prodi, mhs?.fakultas].filter(Boolean).join(" • ")}
                      </p>
                    )}
                    <p className="text-[11px] text-slate-500">
                      Diajukan {formatTanggalIndonesia(item.diajukan_at ?? item.created_at)}
                      {item.tanggal_sempro
                        ? ` • Jadwal: ${formatTanggalIndonesia(item.tanggal_sempro)} (${item.waktu_sempro ?? "-"}) @ ${item.ruangan ?? "-"}`
                        : ""}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleOpenDetail(item.id_sempro)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0"
                  >
                    <Eye className="w-3.5 h-3.5" />{" "}
                    {item.status_pendaftaran === "BERKAS_DISETUJUI"
                      ? "Jadwalkan & Tetapkan Penguji"
                      : activeTab === "penjadwalan"
                      ? "Detail, Koreksi & Hasil"
                      : "Periksa Berkas & Verifikasi"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Modal Detail & Verifikasi Admin */}
      {(detail || detailLoading) && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <h2 className="font-bold text-sm text-slate-800">
                  Pemeriksaan & Penjadwalan Seminar Proposal
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDetail(null)}
                className="p-1.5 rounded-xl hover:bg-slate-200 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {detailLoading || !detail ? (
              <div className="p-12 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Memuat detail pendaftaran...
              </div>
            ) : (
              <div className="p-6 overflow-y-auto space-y-6">
                {/* Ringkasan Mahasiswa, Kelayakan, & Pembimbing */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
                    <p className="font-bold text-slate-800">
                      {detail.sempro.skripsi?.mahasiswa?.nama_mahasiswa} (
                      {detail.sempro.skripsi?.mahasiswa?.NIM})
                    </p>
                    <p className="text-slate-600">{detail.sempro.skripsi?.judul}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          detail.kelayakan_akademik.judul_disetujui
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        Judul: {detail.sempro.skripsi?.status_judul}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          detail.kelayakan_akademik.pembimbing_proposal_aktif
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        Pembimbing Proposal Aktif:{" "}
                        {detail.kelayakan_akademik.pembimbing_proposal_aktif ? "Ya" : "Tidak"}
                      </span>
                    </div>
                  </div>

                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
                    <p className="font-bold text-slate-700">Pembimbing Proposal Aktif</p>
                    {detail.pembimbing_proposal.length === 0 ? (
                      <p className="text-rose-600">Tidak ada pembimbing proposal aktif.</p>
                    ) : (
                      detail.pembimbing_proposal.map((p) => (
                        <p key={p.id} className="text-slate-700">
                          Pembimbing {p.pembimbing_ke}:{" "}
                          <span className="font-bold">{p.dosen?.nama_dosen ?? "-"}</span> (
                          {p.dosen?.NIDN ?? "-"})
                        </p>
                      ))
                    )}
                    {detail.sempro.catatan_mahasiswa && (
                      <p className="text-[11px] text-slate-600 pt-1">
                        Catatan mahasiswa: &ldquo;{detail.sempro.catatan_mahasiswa}&rdquo;
                      </p>
                    )}
                  </div>
                </div>

                {/* Pemeriksaan 9 Dokumen */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-2">
                      <FileText className="w-4 h-4 text-emerald-600" /> Pemeriksaan 9 Dokumen Persyaratan
                    </h3>
                    {["MENUNGGU_VERIFIKASI", "REVISI_BERKAS"].includes(detail.sempro.status_pendaftaran) && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleSaveDocChecks(true)}
                          disabled={savingChecks}
                          className="px-3 py-1.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-800 text-[11px] font-bold"
                        >
                          Verifikasi Semua (9 Berkas)
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveDocChecks(false)}
                          disabled={savingChecks}
                          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-bold"
                        >
                          {savingChecks ? "Menyimpan..." : "Simpan Pemeriksaan Dokumen"}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    {detail.slot_dokumen_definisi.map((slot) => {
                      const doc = (detail.sempro.dokumen_terkini ?? []).find(
                        (d) => d.slot_kode === slot.kode
                      );
                      const docState = docChecks[slot.kode];
                      const badge = doc ? DOKUMEN_STATUS_META[doc.status_dokumen] : null;

                      return (
                        <div
                          key={slot.kode}
                          className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-bold text-slate-800">
                                {slot.urutan}. {slot.nama}
                                {doc?.jenis_alternatif ? ` (${doc.jenis_alternatif.toUpperCase()})` : ""}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {doc
                                  ? `Versi ${doc.versi_ke} • ${doc.file_ext.toUpperCase()} • ${formatFileSize(
                                      doc.file_size_bytes
                                    )}`
                                  : "Berkas belum tersedia"}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              {badge && (
                                <span
                                  className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${badge.badgeClass}`}
                                >
                                  {badge.label}
                                </span>
                              )}
                              {doc && (doc.file_ext === "pdf" || doc.file_ext === "docx") && (
                                <button
                                  type="button"
                                  onClick={() => handlePreviewAdminDoc(detail.sempro.id_sempro, slot.nama, doc)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-slate-200 bg-white text-[11px] font-semibold hover:bg-slate-100"
                                >
                                  <ExternalLink className="w-3 h-3" /> Pratinjau
                                </button>
                              )}
                              {doc && (
                                <button
                                  type="button"
                                  onClick={() => handleDownloadAdminDoc(detail.sempro.id_sempro, doc, false)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-slate-200 bg-white text-[11px] font-semibold hover:bg-slate-100"
                                >
                                  <Download className="w-3 h-3" /> Unduh
                                </button>
                              )}
                            </div>
                          </div>

                          {doc &&
                            ["MENUNGGU_VERIFIKASI", "REVISI_BERKAS"].includes(
                              detail.sempro.status_pendaftaran
                            ) && (
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1">
                                <select
                                  value={docState?.status_dokumen ?? doc.status_dokumen}
                                  onChange={(e) =>
                                    setDocChecks((prev) => ({
                                      ...prev,
                                      [slot.kode]: {
                                        status_dokumen: e.target.value as SemproDokumenStatus,
                                        catatan_admin: prev[slot.kode]?.catatan_admin ?? "",
                                      },
                                    }))
                                  }
                                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white"
                                >
                                  {(docState?.status_dokumen ?? doc.status_dokumen) === "MENUNGGU_PEMERIKSAAN" && (
                                    <option value="MENUNGGU_PEMERIKSAAN" disabled>
                                      -- Pilih Status --
                                    </option>
                                  )}
                                  {(docState?.status_dokumen ?? doc.status_dokumen) === "PERLU_PERBAIKAN" && (
                                    <option value="PERLU_PERBAIKAN" disabled>
                                      Perlu Perbaikan (Lama)
                                    </option>
                                  )}
                                  <option value="TERVERIFIKASI">Terverifikasi</option>
                                  <option value="DITOLAK">Ditolak</option>
                                </select>
                                <input
                                  type="text"
                                  value={docState?.catatan_admin ?? ""}
                                  onChange={(e) =>
                                    setDocChecks((prev) => ({
                                      ...prev,
                                      [slot.kode]: {
                                        status_dokumen: prev[slot.kode]?.status_dokumen ?? doc.status_dokumen,
                                        catatan_admin: e.target.value,
                                      },
                                    }))
                                  }
                                  placeholder="Catatan pemeriksaan untuk dokumen ini (opsional)..."
                                  className="md:col-span-2 px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white"
                                />
                              </div>
                            )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Keputusan Verifikasi Berkas Persyaratan (Terpisah dari Penjadwalan) */}
                {["MENUNGGU_VERIFIKASI", "REVISI_BERKAS"].includes(detail.sempro.status_pendaftaran) && (
                  <div className="p-5 rounded-2xl border border-emerald-200 bg-emerald-50/30 space-y-4">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-emerald-800 flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4" /> Keputusan Verifikasi Berkas Persyaratan
                    </h3>

                    <p className="text-[11px] text-slate-600">
                      Jika seluruh 9 dokumen persyaratan sudah terverifikasi, setujui berkas terlebih dahulu. Penjadwalan tanggal, waktu, ruangan, dan dosen penguji dilakukan secara terpisah di halaman <span className="font-semibold">Penjadwalan &amp; Penetapan Penguji</span>.
                    </p>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Catatan Keputusan Admin (Wajib untuk Revisi/Tolak, Opsional saat Setujui Berkas)
                      </label>
                      <textarea
                        rows={2}
                        value={catatanKeputusan}
                        onChange={(e) => setCatatanKeputusan(e.target.value)}
                        placeholder="Tuliskan alasan perbaikan, penolakan, atau catatan persetujuan berkas..."
                        className="w-full p-2.5 text-xs border border-slate-200 rounded-xl bg-white"
                      />
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleDecision("SETUJUI_BERKAS")}
                        disabled={submittingDecision}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                      >
                        Setujui Berkas (Lanjut ke Penjadwalan)
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecision("MINTA_REVISI")}
                        disabled={submittingDecision}
                        className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-50"
                      >
                        Kembalikan untuk Revisi
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecision("TOLAK")}
                        disabled={submittingDecision}
                        className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
                      >
                        Tolak Pendaftaran
                      </button>
                    </div>
                  </div>
                )}

                {/* Penjadwalan & Penetapan Penguji (untuk BERKAS_DISETUJUI) */}
                {detail.sempro.status_pendaftaran === "BERKAS_DISETUJUI" && (
                  <div className="p-5 rounded-2xl border border-indigo-200 bg-indigo-50/40 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wide text-indigo-900 flex items-center gap-2">
                        <Calendar className="w-4 h-4" /> Penjadwalan & Penetapan Dosen Penguji
                      </h3>
                      <span className="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                        9 Berkas Terverifikasi & Disetujui
                      </span>
                    </div>

                    <p className="text-[11px] text-slate-600">
                      Berkas persyaratan sudah disetujui. Anda dapat menetapkan jadwal dan 2 dosen penguji sekarang, atau menutup jendela ini dan menjadwalkannya nanti melalui tab <span className="font-semibold">Penjadwalan &amp; Penetapan Penguji</span>.
                    </p>

                    {renderScheduleAndExaminersFields()}

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Catatan Penjadwalan (Opsional)
                      </label>
                      <input
                        type="text"
                        value={catatanKeputusan}
                        onChange={(e) => setCatatanKeputusan(e.target.value)}
                        placeholder="Tuliskan keterangan tambahan terkait jadwal atau ruang..."
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleUpdateScheduleAndExaminers}
                        disabled={submittingDecision}
                        className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
                      >
                        {submittingDecision ? "Menyimpan..." : "Tetapkan Jadwal & Penguji"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDetail(null);
                          setActiveTab("penjadwalan");
                          setFilterStatus("all");
                        }}
                        className="px-4 py-2 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-800 text-xs font-bold"
                      >
                        Jadwalkan Nanti (Pindah ke Halaman Penjadwalan)
                      </button>
                    </div>
                  </div>
                )}

                {/* Koreksi Jadwal & Penguji Khusus Status TERJADWAL */}
                {detail.sempro.status_pendaftaran === "TERJADWAL" && (
                  <div className="p-5 rounded-2xl border border-emerald-200 bg-emerald-50/30 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wide text-emerald-800 flex items-center gap-2">
                        <Calendar className="w-4 h-4" /> Koreksi Jadwal & Dosen Penguji (Status Terjadwal)
                      </h3>
                      <div className="flex flex-wrap gap-2 text-[11px]">
                        {(detail.sempro.penguji_sempro ?? []).map((p) => {
                          const hasAdvisorConflict = activeProposalAdvisorIds.has(p.id_dosen);
                          return (
                            <span
                              key={p.id_penguji_sempro}
                              className={`px-2 py-0.5 rounded-full border font-semibold ${
                                hasAdvisorConflict
                                  ? "bg-rose-50 text-rose-800 border-rose-200"
                                  : "bg-white text-slate-700 border-slate-200"
                              }`}
                            >
                              {p.peran === "penguji 1" ? "Penguji 1" : "Penguji 2"}:{" "}
                              {p.dosen?.nama_dosen ?? `Dosen #${p.id_dosen}`}
                              {hasAdvisorConflict ? " (Konflik Pembimbing)" : ""}
                            </span>
                          );
                        })}
                      </div>
                    </div>

                    {renderScheduleAndExaminersFields()}

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Catatan Koreksi Jadwal / Penguji (Opsional)
                      </label>
                      <input
                        type="text"
                        value={catatanKeputusan}
                        onChange={(e) => setCatatanKeputusan(e.target.value)}
                        placeholder="Tuliskan alasan koreksi jadwal atau penggantian penguji..."
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={handleUpdateScheduleAndExaminers}
                      disabled={submittingDecision}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                    >
                      {submittingDecision ? "Menyimpan..." : "Simpan Perubahan Jadwal & Penguji"}
                    </button>
                  </div>
                )}

                {/* Pembaruan Hasil Akhir Sempro */}
                {["TERJADWAL", "SELESAI"].includes(detail.sempro.status_pendaftaran) && (
                  <div className="p-5 rounded-2xl border border-blue-200 bg-blue-50/30 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wide text-blue-900">
                        Hasil Akhir Seminar Proposal (Otomatis Arsip Ruang B-CHAT Proposal saat Lulus)
                      </h3>
                      <a
                        href="/dashboardadmin/berita_acara"
                        className="text-[11px] font-bold text-emerald-700 hover:underline"
                      >
                        Buka Halaman Berita Acara & Cetak →
                      </a>
                    </div>
                    {detail.sempro.berita_acara ? (
                      <div className="p-3 rounded-xl bg-white border border-blue-100 text-xs flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Status Berita Acara:{" "}
                          <strong className="text-indigo-800">
                            {detail.sempro.berita_acara.status_berita_acara}
                          </strong>{" "}
                          • Nilai Akhir:{" "}
                          <strong className="text-emerald-700">
                            {Number(detail.sempro.berita_acara.nilai_akhir).toFixed(2)} (
                            {detail.sempro.berita_acara.nilai_huruf})
                          </strong>
                        </span>
                        <span className="uppercase font-bold text-slate-700">
                          Usulan: {detail.sempro.berita_acara.rekomendasi_hasil}
                        </span>
                      </div>
                    ) : (
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-xl">
                        Pengesahan hasil akhir mewajibkan Penguji 1, Penguji 2, dan Pembimbing mengisi Lembar Penilaian, Notulen terisi, serta Penguji 1 memfinalisasi Berita Acara Ujian.
                      </p>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <select
                        value={statusHasil}
                        onChange={(e) => setStatusHasil(e.target.value as "lulus" | "tidak lulus")}
                        className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                      >
                        <option value="lulus">Lulus Seminar Proposal</option>
                        <option value="tidak lulus">Tidak Lulus Seminar Proposal</option>
                      </select>
                      <input
                        type="text"
                        value={catatanHasil}
                        onChange={(e) => setCatatanHasil(e.target.value)}
                        placeholder="Catatan hasil ujian (opsional)..."
                        className="md:col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleUpdateResult}
                      disabled={
                        submittingResult ||
                        !detail.sempro.berita_acara ||
                        detail.sempro.berita_acara.status_berita_acara === "DRAFT"
                      }
                      className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50"
                    >
                      {submittingResult ? "Menyimpan..." : "Simpan Hasil Akhir Sempro"}
                    </button>
                  </div>
                )}

                {/* Riwayat Audit */}
                {(detail.sempro.logs ?? []).length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 flex items-center gap-2">
                      <History className="w-4 h-4" /> Riwayat Proses
                    </h3>
                    <div className="space-y-1.5 border-l-2 border-slate-200 pl-3">
                      {(detail.sempro.logs ?? []).map((log) => (
                        <div key={log.id} className="text-[11px] text-slate-600">
                          <span className="font-bold text-slate-800">{log.tindakan}</span> •{" "}
                          {log.status_sebelum ? `${log.status_sebelum} -> ` : ""}
                          <span className="font-semibold">{log.status_sesudah}</span> oleh{" "}
                          {log.aktor_nama} ({formatTanggalIndonesia(log.created_at)})
                          {log.catatan ? ` — "${log.catatan}"` : ""}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <DocxPreviewModal
        open={docxPreviewOpen}
        loading={docxPreviewLoading}
        error={docxPreviewError}
        title={docxPreviewTitle}
        data={docxPreviewData}
        onClose={() => setDocxPreviewOpen(false)}
        onDownloadOriginal={
          docxPreviewTarget
            ? () => handleDownloadAdminDoc(docxPreviewTarget.semproId, docxPreviewTarget.doc, false)
            : undefined
        }
      />
    </div>
  );
}
