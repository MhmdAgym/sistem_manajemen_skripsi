"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Award,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileText,
  History,
  Loader2,
  Lock,
  MapPin,
  RefreshCw,
  Send,
  Upload,
  UserCheck,
  XCircle,
} from "lucide-react";
import axios from "@/lib/axios";
import {
  DOKUMEN_STATUS_META,
  PENDAFTARAN_STATUS_META,
  extractSemproApiErrorMessage,
  formatFileSize,
  formatTanggalIndonesia,
  type MahasiswaSemproStatusData,
  type SemproDokumenItem,
  type SemproItem,
  type SemproSlotDefinition,
} from "@/components/sempro/sempro-types";

export default function SemproMahasiswaPage() {
  const [data, setData] = useState<MahasiswaSemproStatusData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedFiles, setSelectedFiles] = useState<Record<string, File | null>>({});
  const [jenisUkbiNheat, setJenisUkbiNheat] = useState<string>("ukbi");
  const [jenisOpdikOrientasiPkkmb, setJenisOpdikOrientasiPkkmb] = useState<string>("opdik");
  const [catatanMahasiswa, setCatatanMahasiswa] = useState<string>("");

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const res = await axios.get("/api/mahasiswa/sempro");
      if (res.data?.status === "success" && res.data?.data) {
        const nextData = res.data.data as MahasiswaSemproStatusData;
        setData(nextData);

        const active = nextData.sempro_aktif;
        if (active?.dokumen_terkini) {
          const ukbiDoc = active.dokumen_terkini.find((d) => d.slot_kode === "sertifikat_ukbi_nheat");
          if (ukbiDoc?.jenis_alternatif) {
            setJenisUkbiNheat(ukbiDoc.jenis_alternatif);
          }
          const opdikDoc = active.dokumen_terkini.find((d) => d.slot_kode === "sertifikat_opdik_orientasi_pkkmb");
          if (opdikDoc?.jenis_alternatif) {
            setJenisOpdikOrientasiPkkmb(opdikDoc.jenis_alternatif);
          }
        }
      }
    } catch (err) {
      setLoadError(extractSemproApiErrorMessage(err, "Gagal memuat informasi pendaftaran Seminar Proposal."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const slots = useMemo<SemproSlotDefinition[]>(
    () => data?.slot_dokumen_definisi ?? [],
    [data]
  );

  const activeSempro: SemproItem | null = data?.sempro_aktif ?? null;
  const isRevisionMode = activeSempro?.status_pendaftaran === "REVISI_BERKAS";

  const currentDocMap = useMemo(() => {
    const map: Record<string, SemproDokumenItem> = {};
    for (const doc of activeSempro?.dokumen_terkini ?? []) {
      map[doc.slot_kode] = doc;
    }
    return map;
  }, [activeSempro]);

  const slotsNeedingRevision = useMemo(() => {
    if (!isRevisionMode) return [] as SemproSlotDefinition[];
    return slots.filter((slot) => {
      const existing = currentDocMap[slot.kode];
      return !existing || existing.status_dokumen === "PERLU_PERBAIKAN" || existing.status_dokumen === "DITOLAK";
    });
  }, [isRevisionMode, slots, currentDocMap]);

  const uploadedInitialCount = useMemo(
    () => slots.filter((s) => Boolean(selectedFiles[s.kode])).length,
    [slots, selectedFiles]
  );

  const revisionReadyCount = useMemo(
    () => slotsNeedingRevision.filter((s) => Boolean(selectedFiles[s.kode])).length,
    [slotsNeedingRevision, selectedFiles]
  );

  const handleFileChange = (slotKode: string, file: File | null) => {
    setSelectedFiles((prev) => ({
      ...prev,
      [slotKode]: file,
    }));
  };

  const handleSubmitInitial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data?.layak_mendaftar) return;

    const missing = slots.filter((slot) => !selectedFiles[slot.kode]);
    if (missing.length > 0) {
      setFeedbackError(`Lengkapi seluruh 9 berkas wajib terlebih dahulu (${missing.map((m) => m.nama).join(", ")}).`);
      return;
    }

    try {
      setSubmitting(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const formData = new FormData();
      formData.append("jenis_ukbi_nheat", jenisUkbiNheat);
      formData.append("jenis_opdik_orientasi_pkkmb", jenisOpdikOrientasiPkkmb);
      if (catatanMahasiswa.trim()) {
        formData.append("catatan_mahasiswa", catatanMahasiswa.trim());
      }

      for (const slot of slots) {
        const file = selectedFiles[slot.kode];
        if (file) {
          formData.append(`file_${slot.kode}`, file);
        }
      }

      const res = await axios.post("/api/mahasiswa/sempro", formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      setFeedbackSuccess(res.data?.message || "Pendaftaran Seminar Proposal berhasil diajukan.");
      setSelectedFiles({});
      setCatatanMahasiswa("");
      await fetchStatus();
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal mengajukan pendaftaran Seminar Proposal."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSempro) return;

    const missingRevision = slotsNeedingRevision.filter((slot) => !selectedFiles[slot.kode]);
    if (missingRevision.length > 0) {
      setFeedbackError(
        `Unggah ulang berkas yang diminta revisi: ${missingRevision.map((m) => m.nama).join(", ")}.`
      );
      return;
    }

    const hasAnyFile = Object.values(selectedFiles).some(Boolean);
    if (!hasAnyFile) {
      setFeedbackError("Pilih minimal satu berkas untuk dikirim sebagai revisi.");
      return;
    }

    try {
      setSubmitting(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const formData = new FormData();
      formData.append("jenis_ukbi_nheat", jenisUkbiNheat);
      formData.append("jenis_opdik_orientasi_pkkmb", jenisOpdikOrientasiPkkmb);
      if (catatanMahasiswa.trim()) {
        formData.append("catatan_mahasiswa", catatanMahasiswa.trim());
      }

      for (const slot of slots) {
        const file = selectedFiles[slot.kode];
        if (file) {
          formData.append(`file_${slot.kode}`, file);
        }
      }

      const res = await axios.post(`/api/mahasiswa/sempro/${activeSempro.id_sempro}/revisi`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      setFeedbackSuccess(res.data?.message || "Revisi dokumen Sempro berhasil dikirim ulang.");
      setSelectedFiles({});
      setCatatanMahasiswa("");
      await fetchStatus();
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal mengirim ulang dokumen revisi."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadOwnDoc = async (semproId: number, doc: SemproDokumenItem, inline = false) => {
    try {
      const res = await axios.get(`/api/mahasiswa/sempro/${semproId}/dokumen/${doc.id}/download`, {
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
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal mengunduh berkas dokumen Sempro."));
    }
  };

  const activeStatusMeta = activeSempro
    ? PENDAFTARAN_STATUS_META[activeSempro.status_pendaftaran]
    : null;

  return (
    <div className="space-y-6 font-sans text-slate-800">
      <div className="p-6 bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 rounded-3xl text-white shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Seminar Proposal (Sempro)</h1>
          <p className="text-xs text-emerald-100 mt-1">
            Pendaftaran Seminar Proposal UNUHA, unggah 9 berkas persyaratan privat, pantau verifikasi Admin, dan jadwal ujian.
          </p>
        </div>
        <button
          type="button"
          onClick={fetchStatus}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-white/15 hover:bg-white/25 text-xs font-semibold text-white transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Segarkan Status
        </button>
      </div>

      {feedbackSuccess && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span className="font-semibold">{feedbackSuccess}</span>
        </div>
      )}

      {feedbackError && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span className="font-semibold">{feedbackError}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white p-10 rounded-3xl border border-slate-100 shadow-sm flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
          Memuat data kelayakan & pendaftaran Seminar Proposal...
        </div>
      ) : loadError ? (
        <div className="p-5 bg-rose-50 border border-rose-200 rounded-3xl text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{loadError}</span>
        </div>
      ) : (
        <>
          {/* Checklist Kelayakan Akademik + Pembimbing Proposal Aktif */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
              <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                <Award className="w-4 h-4 text-emerald-600" /> Checklist Kelayakan Akademik
              </h2>
              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 border border-slate-100">
                  <span>1. Judul skripsi berstatus disetujui</span>
                  {data?.checklist_kelayakan.judul_disetujui ? (
                    <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                      <CheckCircle2 className="w-4 h-4" /> Memenuhi
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-bold text-rose-600">
                      <XCircle className="w-4 h-4" /> Belum Memenuhi
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 border border-slate-100">
                  <span>2. Dosen Pembimbing Proposal berstatus AKTIF</span>
                  {data?.checklist_kelayakan.pembimbing_proposal_aktif ? (
                    <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                      <CheckCircle2 className="w-4 h-4" /> Memenuhi
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-bold text-rose-600">
                      <XCircle className="w-4 h-4" /> Belum Memenuhi
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 border border-slate-100">
                  <span>3. Status antrean pendaftaran</span>
                  {data?.checklist_kelayakan.tidak_sedang_terdaftar ? (
                    <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                      <CheckCircle2 className="w-4 h-4" /> Dapat Mengajukan
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-bold text-blue-700">
                      <Clock className="w-4 h-4" /> Sudah Ada Pengajuan Aktif / Lulus
                    </span>
                  )}
                </div>

                <p className="text-[11px] text-slate-500 pt-1">
                  * Sesuai ketentuan akademik, pendaftaran Sempro tidak mensyaratkan batas minimal jumlah log bimbingan.
                </p>

                {!data?.layak_mendaftar && data?.alasan_ketidaklayakan && !activeSempro && (
                  <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2">
                    <Lock className="w-4 h-4 shrink-0 text-amber-700" />
                    <span>{data.alasan_ketidaklayakan}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
              <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-teal-600" /> Pembimbing Proposal Aktif & Judul
              </h2>

              {data?.skripsi ? (
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100 space-y-1">
                  <p className="text-[11px] text-slate-500">Judul Skripsi ({data.skripsi.status_judul})</p>
                  <p className="text-xs font-semibold text-slate-800">{data.skripsi.judul}</p>
                </div>
              ) : (
                <p className="text-xs text-slate-500">Data skripsi belum tersedia.</p>
              )}

              <div className="space-y-2">
                {(data?.pembimbing_proposal ?? []).length === 0 ? (
                  <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-100 text-xs text-rose-700">
                    Belum ada Dosen Pembimbing Proposal aktif pada penugasan Anda.
                  </div>
                ) : (
                  (data?.pembimbing_proposal ?? []).map((p) => (
                    <div
                      key={p.id}
                      className="p-3.5 rounded-2xl bg-emerald-50/50 border border-emerald-100 flex items-center justify-between gap-3"
                    >
                      <div>
                        <p className="text-[11px] font-bold text-emerald-700">
                          Pembimbing {p.pembimbing_ke} Proposal
                        </p>
                        <p className="text-xs font-bold text-slate-800">
                          {p.dosen?.nama_dosen ?? "Dosen"}
                        </p>
                        <p className="text-[11px] text-slate-500">NIDN: {p.dosen?.NIDN ?? "-"}</p>
                      </div>
                      <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                        {p.status_penugasan}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Kartu Status Pendaftaran Aktif & Jadwal / Penguji */}
          {activeSempro && (
            <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-emerald-600" />
                    Status Pendaftaran & Jadwal Sempro Anda (#{activeSempro.id_sempro})
                  </h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Diajukan pada {formatTanggalIndonesia(activeSempro.diajukan_at ?? activeSempro.created_at)}
                  </p>
                </div>
                {activeStatusMeta && (
                  <span
                    className={`px-3 py-1 rounded-full border text-xs font-bold ${activeStatusMeta.badgeClass}`}
                  >
                    {activeStatusMeta.label}
                  </span>
                )}
              </div>

              {activeSempro.catatan_admin && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                  <p className="font-bold">Catatan Administrator:</p>
                  <p>{activeSempro.catatan_admin}</p>
                </div>
              )}

              {/* Jadwal & Penguji */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Jadwal Seminar Proposal
                  </p>
                  {activeSempro.status_pendaftaran === "TERJADWAL" ||
                  activeSempro.status_pendaftaran === "SELESAI" ? (
                    <div className="space-y-1.5 text-xs">
                      <p className="font-bold text-slate-800 flex items-center gap-2">
                        <Calendar className="w-4 h-4 text-emerald-600" />
                        {formatTanggalIndonesia(activeSempro.tanggal_sempro)} •{" "}
                        {activeSempro.waktu_sempro || "-"}
                      </p>
                      <p className="text-slate-600 flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-teal-600" />
                        Ruangan: {activeSempro.ruangan || "-"}
                      </p>
                      {activeSempro.status_pendaftaran === "SELESAI" && (
                        <p className="pt-1">
                          Hasil Akhir:{" "}
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold text-[11px] ${
                              activeSempro.status_sempro === "lulus"
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-rose-100 text-rose-800"
                            }`}
                          >
                            {activeSempro.status_sempro.toUpperCase()}
                          </span>
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">
                      Jadwal resmi akan ditetapkan oleh Administrator setelah seluruh 9 berkas dinyatakan terverifikasi.
                    </p>
                  )}
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Dosen Penguji Sempro
                  </p>
                  {(activeSempro.penguji_sempro ?? []).length === 0 ? (
                    <p className="text-xs text-slate-500">Belum ditetapkan Administrator.</p>
                  ) : (
                    <div className="space-y-1.5 text-xs">
                      {(activeSempro.penguji_sempro ?? []).map((p) => (
                        <div key={p.id_penguji_sempro} className="flex items-center justify-between">
                          <span className="capitalize font-semibold text-slate-700">{p.peran}:</span>
                          <span className="font-bold text-slate-800">{p.dosen?.nama_dosen ?? "-"}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Status 9 Dokumen yang Sudah Diunggah */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 flex items-center gap-2">
                  <FileText className="w-4 h-4 text-emerald-600" />
                  Status 9 Dokumen Persyaratan ({(activeSempro.dokumen_terkini ?? []).length} / 9 terunggah)
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {slots.map((slot) => {
                    const doc = currentDocMap[slot.kode];
                    const docMeta = doc ? DOKUMEN_STATUS_META[doc.status_dokumen] : null;
                    return (
                      <div
                        key={slot.kode}
                        className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-xs font-bold text-slate-800">
                              {slot.urutan}. {slot.nama}
                            </p>
                            {doc?.jenis_alternatif && (
                              <p className="text-[11px] text-slate-600">
                                Jenis dipilih: <span className="uppercase font-semibold">{doc.jenis_alternatif}</span>
                              </p>
                            )}
                            {doc && (
                              <p className="text-[11px] text-slate-500">
                                Versi {doc.versi_ke} • {doc.file_ext.toUpperCase()} •{" "}
                                {formatFileSize(doc.file_size_bytes)}
                              </p>
                            )}
                          </div>
                          {docMeta && (
                            <span
                              className={`px-2 py-0.5 rounded-full border text-[10px] font-bold shrink-0 ${docMeta.badgeClass}`}
                            >
                              {docMeta.label}
                            </span>
                          )}
                        </div>

                        {doc?.catatan_admin && (
                          <p className="text-[11px] text-rose-700 bg-rose-50 px-2.5 py-1.5 rounded-xl border border-rose-100">
                            Catatan: {doc.catatan_admin}
                          </p>
                        )}

                        {doc && (
                          <div className="flex items-center gap-2 pt-1">
                            {doc.file_ext === "pdf" && (
                              <button
                                type="button"
                                onClick={() => handleDownloadOwnDoc(activeSempro.id_sempro, doc, true)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                              >
                                <ExternalLink className="w-3 h-3" /> Pratinjau
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDownloadOwnDoc(activeSempro.id_sempro, doc, false)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                            >
                              <Download className="w-3 h-3" /> Unduh
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Form Pengajuan Baru ATAU Form Revisi Berkas */}
          {((!activeSempro && data?.layak_mendaftar) || isRevisionMode) && (
            <form
              onSubmit={isRevisionMode ? handleSubmitRevision : handleSubmitInitial}
              className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                    <Upload className="w-4 h-4 text-emerald-600" />
                    {isRevisionMode
                      ? "Kirim Ulang Dokumen Revisi Sempro"
                      : "Formulir Pendaftaran Sempro & Unggah 9 Berkas Wajib"}
                  </h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {isRevisionMode
                      ? `Unggah ulang seluruh berkas berstatus Perlu Perbaikan / Ditolak (${revisionReadyCount} / ${slotsNeedingRevision.length} berkas revisi siap).`
                      : `Seluruh berkas disimpan terisolasi di penyimpanan privat (${uploadedInitialCount} / ${slots.length} berkas siap).`}
                  </p>
                </div>
                <span
                  className={`px-3 py-1 rounded-full text-xs font-bold border ${
                    (isRevisionMode
                      ? revisionReadyCount >= slotsNeedingRevision.length && slotsNeedingRevision.length > 0
                      : uploadedInitialCount === slots.length)
                      ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                      : "bg-amber-50 text-amber-800 border-amber-200"
                  }`}
                >
                  {isRevisionMode
                    ? `${revisionReadyCount} / ${slotsNeedingRevision.length} Revisi Siap`
                    : `${uploadedInitialCount} / 9 Berkas Siap`}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {slots.map((slot) => {
                  const existing = currentDocMap[slot.kode];
                  const mustUploadRevision =
                    isRevisionMode &&
                    (!existing ||
                      existing.status_dokumen === "PERLU_PERBAIKAN" ||
                      existing.status_dokumen === "DITOLAK");
                  const chosenFile = selectedFiles[slot.kode];
                  const acceptExt = slot.mimes.map((m) => `.${m}`).join(",");

                  return (
                    <div
                      key={slot.kode}
                      className={`p-4 rounded-2xl border space-y-2.5 ${
                        mustUploadRevision
                          ? "border-rose-300 bg-rose-50/40"
                          : "border-slate-200 bg-slate-50/40"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <label className="block text-xs font-bold text-slate-800">
                            {slot.urutan}. {slot.nama}{" "}
                            {(!isRevisionMode || mustUploadRevision) && (
                              <span className="text-rose-600">*</span>
                            )}
                          </label>
                          <p className="text-[11px] text-slate-500 mt-0.5">{slot.aturan}</p>
                        </div>
                        {chosenFile ? (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
                            Siap
                          </span>
                        ) : mustUploadRevision ? (
                          <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-bold shrink-0">
                            Wajib Revisi
                          </span>
                        ) : isRevisionMode && existing?.status_dokumen === "TERVERIFIKASI" ? (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold shrink-0">
                            Sudah Terverifikasi
                          </span>
                        ) : null}
                      </div>

                      {slot.kode === "sertifikat_ukbi_nheat" && slot.alternatif && (
                        <div className="flex flex-wrap gap-2">
                          {slot.alternatif.map((opt) => (
                            <label
                              key={opt.kode}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-slate-200 bg-white text-[11px] cursor-pointer"
                            >
                              <input
                                type="radio"
                                name="jenis_ukbi_nheat"
                                value={opt.kode}
                                checked={jenisUkbiNheat === opt.kode}
                                onChange={(ev) => setJenisUkbiNheat(ev.target.value)}
                              />
                              <span>{opt.label}</span>
                            </label>
                          ))}
                        </div>
                      )}

                      {slot.kode === "sertifikat_opdik_orientasi_pkkmb" && slot.alternatif && (
                        <div className="flex flex-wrap gap-2">
                          {slot.alternatif.map((opt) => (
                            <label
                              key={opt.kode}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-slate-200 bg-white text-[11px] cursor-pointer"
                            >
                              <input
                                type="radio"
                                name="jenis_opdik_orientasi_pkkmb"
                                value={opt.kode}
                                checked={jenisOpdikOrientasiPkkmb === opt.kode}
                                onChange={(ev) => setJenisOpdikOrientasiPkkmb(ev.target.value)}
                              />
                              <span>{opt.label}</span>
                            </label>
                          ))}
                        </div>
                      )}

                      <input
                        type="file"
                        accept={acceptExt}
                        onChange={(ev) => handleFileChange(slot.kode, ev.target.files?.[0] ?? null)}
                        className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100"
                      />
                      {chosenFile && (
                        <p className="text-[11px] text-emerald-700 truncate">
                          Dipilih: {chosenFile.name} ({formatFileSize(chosenFile.size)})
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Catatan Tambahan untuk Administrator (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={catatanMahasiswa}
                  onChange={(e) => setCatatanMahasiswa(e.target.value)}
                  placeholder="Contoh: Seluruh dokumen telah ditandatangani dan siap diverifikasi..."
                  className="w-full p-3 text-xs border border-slate-200 rounded-2xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                {isRevisionMode ? "Kirim Ulang Dokumen Revisi" : "Ajukan Pendaftaran Sempro"}
              </button>
            </form>
          )}

          {/* Riwayat Proses Pendaftaran */}
          {(data?.riwayat_sempro ?? []).length > 0 && (
            <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
              <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                <History className="w-4 h-4 text-slate-600" /> Riwayat Proses Pendaftaran Sempro
              </h2>
              <div className="space-y-4">
                {(data?.riwayat_sempro ?? []).map((item) => {
                  const meta = PENDAFTARAN_STATUS_META[item.status_pendaftaran];
                  return (
                    <div
                      key={item.id_sempro}
                      className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-bold text-slate-800">
                          Pendaftaran #{item.id_sempro} — Diajukan{" "}
                          {formatTanggalIndonesia(item.diajukan_at ?? item.created_at)}
                        </div>
                        <span className={`px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                      </div>

                      {(item.logs ?? []).length > 0 && (
                        <div className="space-y-1.5 border-l-2 border-emerald-200 pl-3">
                          {(item.logs ?? []).map((log) => (
                            <div key={log.id} className="text-[11px] text-slate-600">
                              <span className="font-bold text-slate-800">{log.tindakan}</span> •{" "}
                              <span>{log.status_sesudah}</span> oleh{" "}
                              <span className="font-semibold">{log.aktor_nama}</span> (
                              {formatTanggalIndonesia(log.created_at)})
                              {log.catatan ? ` — "${log.catatan}"` : ""}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
