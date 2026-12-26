"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Award,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileText,
  Loader2,
  Lock,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import axios from "@/lib/axios";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import {
  BERITA_ACARA_STATUS_META,
  convertNilaiAkhirUnuha,
  extractSemproApiErrorMessage,
  formatTanggalIndonesia,
  type SemproPelaksanaanData,
} from "./sempro-types";

interface SemproPelaksanaanModalProps {
  open: boolean;
  semproId: number | null;
  onClose: () => void;
  onSaved?: () => void;
}

type ScoreFormState = {
  a1_kualitas_topik: string;
  a2_kedalaman_materi: string;
  a3_metodologi: string;
  a4_teknik_penulisan: string;
  a5_bahasa: string;
  a6_kualitas_referensi: string;
  b1_penguasaan_materi: string;
  b2_penyajian: string;
  b3_kemampuan_mempertahankan: string;
  b4_sikap: string;
  c1_proses_pembimbingan: string;
  catatan_penilai: string;
};

const EMPTY_SCORE_FORM: ScoreFormState = {
  a1_kualitas_topik: "",
  a2_kedalaman_materi: "",
  a3_metodologi: "",
  a4_teknik_penulisan: "",
  a5_bahasa: "",
  a6_kualitas_referensi: "",
  b1_penguasaan_materi: "",
  b2_penyajian: "",
  b3_kemampuan_mempertahankan: "",
  b4_sikap: "",
  c1_proses_pembimbingan: "",
  catatan_penilai: "",
};

const KRITERIA_A: Array<{ key: keyof ScoreFormState; label: string }> = [
  { key: "a1_kualitas_topik", label: "1. Kualitas topik" },
  { key: "a2_kedalaman_materi", label: "2. Kedalaman materi" },
  { key: "a3_metodologi", label: "3. Metodologi" },
  { key: "a4_teknik_penulisan", label: "4. Teknik penulisan" },
  { key: "a5_bahasa", label: "5. Bahasa" },
  { key: "a6_kualitas_referensi", label: "6. Kualitas referensi" },
];

const KRITERIA_B: Array<{ key: keyof ScoreFormState; label: string }> = [
  { key: "b1_penguasaan_materi", label: "1. Penguasaan materi" },
  { key: "b2_penyajian", label: "2. Penyajian" },
  { key: "b3_kemampuan_mempertahankan", label: "3. Kemampuan mempertahankan" },
  { key: "b4_sikap", label: "4. Sikap" },
];

export function SemproPelaksanaanModal({
  open,
  semproId,
  onClose,
  onSaved,
}: SemproPelaksanaanModalProps) {
  const [activeTab, setActiveTab] = useState<"penilaian" | "notulen" | "berita_acara">("penilaian");
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [data, setData] = useState<SemproPelaksanaanData | null>(null);

  const [scoreForm, setScoreForm] = useState<ScoreFormState>(EMPTY_SCORE_FORM);
  const [notulen1, setNotulen1] = useState<string>("");
  const [notulen2, setNotulen2] = useState<string>("");
  const [catatanPembimbing, setCatatanPembimbing] = useState<string>("");
  const [tenggatRevisi, setTenggatRevisi] = useState<string>("");

  const [baNomor, setBaNomor] = useState<string>("");
  const [baTanggal, setBaTanggal] = useState<string>("");
  const [baWaktuMulai, setBaWaktuMulai] = useState<string>("");
  const [baWaktuSelesai, setBaWaktuSelesai] = useState<string>("");
  const [baLokasi, setBaLokasi] = useState<string>("");
  const [baCatatan, setBaCatatan] = useState<string>("");

  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [confirmMode, setConfirmMode] = useState<"penilaian" | "notulen" | "finalisasi" | null>(null);

  const hydrate = useCallback((payload: SemproPelaksanaanData) => {
    setData(payload);
    const mine = payload.penilaian_saya;
    if (mine) {
      setScoreForm({
        a1_kualitas_topik: String(mine.a1_kualitas_topik ?? ""),
        a2_kedalaman_materi: String(mine.a2_kedalaman_materi ?? ""),
        a3_metodologi: String(mine.a3_metodologi ?? ""),
        a4_teknik_penulisan: String(mine.a4_teknik_penulisan ?? ""),
        a5_bahasa: String(mine.a5_bahasa ?? ""),
        a6_kualitas_referensi: String(mine.a6_kualitas_referensi ?? ""),
        b1_penguasaan_materi: String(mine.b1_penguasaan_materi ?? ""),
        b2_penyajian: String(mine.b2_penyajian ?? ""),
        b3_kemampuan_mempertahankan: String(mine.b3_kemampuan_mempertahankan ?? ""),
        b4_sikap: String(mine.b4_sikap ?? ""),
        c1_proses_pembimbingan:
          mine.c1_proses_pembimbingan !== null && mine.c1_proses_pembimbingan !== undefined
            ? String(mine.c1_proses_pembimbingan)
            : "",
        catatan_penilai: mine.catatan_penilai ?? "",
      });
    } else {
      setScoreForm(EMPTY_SCORE_FORM);
    }

    setNotulen1(payload.notulen?.notulen_penguji_1 ?? "");
    setNotulen2(payload.notulen?.notulen_penguji_2 ?? "");
    setCatatanPembimbing(payload.notulen?.catatan_pembimbing ?? "");
    setTenggatRevisi(payload.notulen?.tenggat_revisi ?? "");

    setBaNomor(
      payload.berita_acara?.nomor_berita_acara ??
        `BA-SEMPRO/${new Date().getFullYear()}/${String(payload.sempro.id_sempro).padStart(4, "0")}`
    );
    setBaTanggal(
      (payload.berita_acara?.tanggal_pelaksanaan ?? payload.sempro.tanggal_sempro ?? "").slice(0, 10)
    );
    setBaWaktuMulai(payload.berita_acara?.waktu_mulai ?? payload.sempro.waktu_sempro ?? "");
    setBaWaktuSelesai(payload.berita_acara?.waktu_selesai ?? "");
    setBaLokasi(
      payload.berita_acara?.lokasi_sidang ??
        payload.sempro.ruangan ??
        "Kampus C Universitas Nurul Huda Tanah Merah"
    );
    setBaCatatan(payload.berita_acara?.catatan_berita_acara ?? "");
  }, []);

  const fetchDetail = useCallback(async () => {
    if (!semproId) return;
    try {
      setLoading(true);
      setLoadError(null);
      const res = await axios.get(`/api/dosen/sempro/${semproId}/pelaksanaan`);
      if (res.data?.status === "success" && res.data?.data) {
        hydrate(res.data.data as SemproPelaksanaanData);
      }
    } catch (err) {
      setLoadError(extractSemproApiErrorMessage(err, "Gagal memuat data pelaksanaan Sempro."));
    } finally {
      setLoading(false);
    }
  }, [semproId, hydrate]);

  useEffect(() => {
    if (open && semproId) {
      setFeedbackError(null);
      setFeedbackSuccess(null);
      setActiveTab("penilaian");
      void fetchDetail();
    }
  }, [open, semproId, fetchDetail]);

  const isPengujiRole = useMemo(() => {
    const peran = data?.peran_saya?.peran_penilai;
    return peran === "penguji_1" || peran === "penguji_2";
  }, [data]);

  const localScorePreview = useMemo(() => {
    const parseNum = (val: string): number | null => {
      if (val.trim() === "") return null;
      const n = Number(val);
      return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
    };

    const aVals = KRITERIA_A.map((k) => parseNum(scoreForm[k.key]));
    const bVals = KRITERIA_B.map((k) => parseNum(scoreForm[k.key]));
    const cVal = parseNum(scoreForm.c1_proses_pembimbingan);

    const aComplete = aVals.every((v) => v !== null);
    const bComplete = bVals.every((v) => v !== null);
    const rerataA = aComplete
      ? Math.round(((aVals as number[]).reduce((acc, x) => acc + x, 0) / 6) * 100) / 100
      : null;
    const rerataB = bComplete
      ? Math.round(((bVals as number[]).reduce((acc, x) => acc + x, 0) / 4) * 100) / 100
      : null;

    let skorAkhir: number | null = null;
    if (rerataA !== null && rerataB !== null) {
      if (isPengujiRole) {
        skorAkhir = Math.round(((6 * rerataA + 4 * rerataB) / 10) * 100) / 100;
      } else if (cVal !== null) {
        skorAkhir = Math.round(((5 * rerataA + 3 * rerataB + 2 * cVal) / 10) * 100) / 100;
      }
    }

    return { rerataA, rerataB, cVal, skorAkhir };
  }, [scoreForm, isPengujiRole]);

  const handleOpenConfirmPenilaian = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedbackError(null);
    setFeedbackSuccess(null);

    const allRequiredKeys = [...KRITERIA_A.map((k) => k.key), ...KRITERIA_B.map((k) => k.key)];
    if (!isPengujiRole) {
      allRequiredKeys.push("c1_proses_pembimbingan");
    }

    for (const k of allRequiredKeys) {
      const raw = scoreForm[k].trim();
      if (raw === "") {
        setFeedbackError("Lengkapi seluruh butir penilaian (rentang 0–100) terlebih dahulu.");
        return;
      }
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        setFeedbackError("Setiap nilai komponen harus berupa angka antara 0 sampai 100.");
        return;
      }
    }

    setConfirmMode("penilaian");
  };

  const handleOpenConfirmNotulen = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedbackError(null);
    setFeedbackSuccess(null);

    if (!notulen1.trim() || !notulen2.trim()) {
      setFeedbackError("Hasil Notulen Penguji 1 dan Hasil Notulen Penguji 2 wajib diisi.");
      return;
    }

    setConfirmMode("notulen");
  };

  const handleExecuteConfirmedAction = async () => {
    if (!semproId || !confirmMode) return;
    try {
      setSubmitting(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      if (confirmMode === "penilaian") {
        const payload: Record<string, unknown> = {
          a1_kualitas_topik: Number(scoreForm.a1_kualitas_topik),
          a2_kedalaman_materi: Number(scoreForm.a2_kedalaman_materi),
          a3_metodologi: Number(scoreForm.a3_metodologi),
          a4_teknik_penulisan: Number(scoreForm.a4_teknik_penulisan),
          a5_bahasa: Number(scoreForm.a5_bahasa),
          a6_kualitas_referensi: Number(scoreForm.a6_kualitas_referensi),
          b1_penguasaan_materi: Number(scoreForm.b1_penguasaan_materi),
          b2_penyajian: Number(scoreForm.b2_penyajian),
          b3_kemampuan_mempertahankan: Number(scoreForm.b3_kemampuan_mempertahankan),
          b4_sikap: Number(scoreForm.b4_sikap),
          catatan_penilai: scoreForm.catatan_penilai.trim() || null,
        };
        if (!isPengujiRole) {
          payload.c1_proses_pembimbingan = Number(scoreForm.c1_proses_pembimbingan);
        }
        const res = await axios.put(`/api/dosen/sempro/${semproId}/penilaian`, payload);
        if (res.data?.data) {
          hydrate(res.data.data as SemproPelaksanaanData);
        }
        setFeedbackSuccess(res.data?.message || "Lembar Penilaian berhasil disimpan.");
      } else if (confirmMode === "notulen") {
        const res = await axios.put(`/api/dosen/sempro/${semproId}/notulen`, {
          notulen_penguji_1: notulen1.trim(),
          notulen_penguji_2: notulen2.trim(),
          catatan_pembimbing: catatanPembimbing.trim() || null,
          tenggat_revisi: tenggatRevisi || null,
        });
        if (res.data?.data) {
          hydrate(res.data.data as SemproPelaksanaanData);
        }
        setFeedbackSuccess(res.data?.message || "Hasil Notulen Ujian berhasil disimpan.");
      } else if (confirmMode === "finalisasi") {
        const res = await axios.post(`/api/dosen/sempro/${semproId}/berita-acara/finalisasi`, {
          nomor_berita_acara: baNomor.trim() || null,
          tanggal_pelaksanaan: baTanggal || null,
          waktu_mulai: baWaktuMulai.trim() || null,
          waktu_selesai: baWaktuSelesai.trim() || null,
          lokasi_sidang: baLokasi.trim() || null,
          catatan_berita_acara: baCatatan.trim() || null,
        });
        if (res.data?.data) {
          hydrate(res.data.data as SemproPelaksanaanData);
        }
        setFeedbackSuccess(res.data?.message || "Berita Acara Ujian berhasil difinalisasi.");
      }

      onSaved?.();
    } catch (err) {
      setFeedbackError(extractSemproApiErrorMessage(err, "Gagal menyimpan data pelaksanaan Sempro."));
    } finally {
      setSubmitting(false);
      setConfirmMode(null);
    }
  };

  if (!open || !semproId) return null;

  const baMeta = data?.berita_acara
    ? BERITA_ACARA_STATUS_META[data.berita_acara.status_berita_acara]
    : BERITA_ACARA_STATUS_META.BELUM_DISUSUN;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full max-h-[92vh] overflow-y-auto border border-slate-100">
        {/* Header */}
        <div className="sticky top-0 z-10 bg-white/95 backdrop-blur border-b border-slate-100 px-6 py-4 flex items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900">
                Pelaksanaan Seminar Proposal (#{semproId})
              </h2>
              {data?.peran_saya && (
                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                  {data.peran_saya.peran_label}
                </span>
              )}
              <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${baMeta.badgeClass}`}>
                BA: {baMeta.label}
              </span>
            </div>
            {data?.sempro?.mahasiswa && (
              <p className="text-xs text-slate-500 mt-1">
                {data.sempro.mahasiswa.nama_mahasiswa} ({data.sempro.mahasiswa.NIM}) •{" "}
                {data.sempro.mahasiswa.prodi ?? "-"}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            aria-label="Tutup modal pelaksanaan"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {loading ? (
            <div className="py-14 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
              Memuat lembar pelaksanaan Sempro...
            </div>
          ) : loadError ? (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{loadError}</span>
            </div>
          ) : data ? (
            <>
              {feedbackSuccess && (
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                  <span>{feedbackSuccess}</span>
                </div>
              )}
              {feedbackError && (
                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900 flex items-center gap-2 font-medium">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>{feedbackError}</span>
                </div>
              )}

              {/* Ringkasan Progress & Judul */}
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 space-y-3">
                <p className="text-xs font-semibold text-slate-800">
                  &ldquo;{data.sempro.judul_skripsi ?? "-"}&rdquo;
                </p>
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  {data.daftar_penilai.map((p) => (
                    <span
                      key={p.dosen_id}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border font-semibold ${
                        p.sudah_submit
                          ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                          : "bg-amber-50 text-amber-800 border-amber-200"
                      }`}
                    >
                      {p.sudah_submit ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <Clock className="w-3.5 h-3.5" />
                      )}
                      {p.peran_label}: {p.nama_dosen} ({p.sudah_submit ? "Sudah Nilai" : "Belum"})
                    </span>
                  ))}
                </div>
                {!data.progress.blind_terbuka && (
                  <p className="text-[11px] text-amber-800 flex items-center gap-1.5 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-xl">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    Mode Blind Grading aktif: nilai penilai lain tetap dirahasiakan hingga seluruh{" "}
                    {data.progress.total_required} penilai wajib mengirim Lembar Penilaian.
                  </p>
                )}
              </div>

              {/* Tab Navigasi */}
              <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
                <button
                  type="button"
                  onClick={() => setActiveTab("penilaian")}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl text-xs font-bold transition ${
                    activeTab === "penilaian"
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <Award className="w-4 h-4" /> 1. Lembar Penilaian
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("notulen")}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl text-xs font-bold transition ${
                    activeTab === "notulen"
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <FileText className="w-4 h-4" /> 2. Hasil Notulen
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("berita_acara")}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl text-xs font-bold transition ${
                    activeTab === "berita_acara"
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <ClipboardCheck className="w-4 h-4" /> 3. Berita Acara Ujian
                </button>
              </div>

              {/* TAB 1: LEMBAR PENILAIAN */}
              {activeTab === "penilaian" && (
                <div className="space-y-5">
                  <form onSubmit={handleOpenConfirmPenilaian} className="space-y-4">
                    <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-100 text-slate-700">
                          <tr>
                            <th className="text-left px-4 py-2.5 font-bold">Komponen Penilaian UNUHA (0–100)</th>
                            <th className="text-center px-3 py-2.5 font-bold w-36">
                              {isPengujiRole ? "Nilai Penguji" : "Nilai Pembimbing"}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          <tr className="bg-emerald-50/50">
                            <td colSpan={2} className="px-4 py-2 font-bold text-emerald-900">
                              A. Karya Tulis
                            </td>
                          </tr>
                          {KRITERIA_A.map((item) => (
                            <tr key={item.key}>
                              <td className="px-4 py-2 text-slate-700">{item.label}</td>
                              <td className="px-3 py-1.5">
                                <input
                                  type="number"
                                  step="0.01"
                                  min={0}
                                  max={100}
                                  disabled={!data.hak_akses.boleh_menilai}
                                  value={scoreForm[item.key]}
                                  onChange={(e) =>
                                    setScoreForm((prev) => ({ ...prev, [item.key]: e.target.value }))
                                  }
                                  className="w-full px-2.5 py-1.5 text-center border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                                  placeholder="0-100"
                                />
                              </td>
                            </tr>
                          ))}
                          <tr className="bg-slate-50 font-bold">
                            <td className="px-4 py-2 text-slate-800">Rerata A</td>
                            <td className="px-3 py-2 text-center text-emerald-800">
                              {localScorePreview.rerataA !== null
                                ? localScorePreview.rerataA.toFixed(2)
                                : "-"}
                            </td>
                          </tr>

                          <tr className="bg-emerald-50/50">
                            <td colSpan={2} className="px-4 py-2 font-bold text-emerald-900">
                              B. Presentasi
                            </td>
                          </tr>
                          {KRITERIA_B.map((item) => (
                            <tr key={item.key}>
                              <td className="px-4 py-2 text-slate-700">{item.label}</td>
                              <td className="px-3 py-1.5">
                                <input
                                  type="number"
                                  step="0.01"
                                  min={0}
                                  max={100}
                                  disabled={!data.hak_akses.boleh_menilai}
                                  value={scoreForm[item.key]}
                                  onChange={(e) =>
                                    setScoreForm((prev) => ({ ...prev, [item.key]: e.target.value }))
                                  }
                                  className="w-full px-2.5 py-1.5 text-center border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                                  placeholder="0-100"
                                />
                              </td>
                            </tr>
                          ))}
                          <tr className="bg-slate-50 font-bold">
                            <td className="px-4 py-2 text-slate-800">Rerata B</td>
                            <td className="px-3 py-2 text-center text-emerald-800">
                              {localScorePreview.rerataB !== null
                                ? localScorePreview.rerataB.toFixed(2)
                                : "-"}
                            </td>
                          </tr>

                          <tr className="bg-emerald-50/50">
                            <td colSpan={2} className="px-4 py-2 font-bold text-emerald-900">
                              C. Proses
                            </td>
                          </tr>
                          <tr>
                            <td className="px-4 py-2 text-slate-700">
                              1. Proses pembimbingan (C){" "}
                              {isPengujiRole && (
                                <span className="text-[11px] text-slate-400">
                                  — Khusus Dosen Pembimbing
                                </span>
                              )}
                            </td>
                            <td
                              className={`px-3 py-1.5 ${
                                isPengujiRole ? "bg-slate-900 text-slate-300 text-center" : ""
                              }`}
                            >
                              {isPengujiRole ? (
                                <span className="text-[10px] font-semibold">Tidak Diisi Penguji</span>
                              ) : (
                                <input
                                  type="number"
                                  step="0.01"
                                  min={0}
                                  max={100}
                                  disabled={!data.hak_akses.boleh_menilai}
                                  value={scoreForm.c1_proses_pembimbingan}
                                  onChange={(e) =>
                                    setScoreForm((prev) => ({
                                      ...prev,
                                      c1_proses_pembimbingan: e.target.value,
                                    }))
                                  }
                                  className="w-full px-2.5 py-1.5 text-center border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                                  placeholder="0-100"
                                />
                              )}
                            </td>
                          </tr>
                          <tr className="bg-emerald-50 font-bold text-emerald-950">
                            <td className="px-4 py-2.5">
                              {isPengujiRole
                                ? "Skor Akhir Penguji (SAPj) = (6A + 4B) / 10"
                                : "Skor Akhir Pembimbing (SAPb) = (5A + 3B + 2C) / 10"}
                            </td>
                            <td className="px-3 py-2.5 text-center text-sm">
                              {localScorePreview.skorAkhir !== null
                                ? localScorePreview.skorAkhir.toFixed(2)
                                : "-"}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Catatan Evaluasi Penilai (Opsional)
                      </label>
                      <textarea
                        rows={2}
                        disabled={!data.hak_akses.boleh_menilai}
                        value={scoreForm.catatan_penilai}
                        onChange={(e) =>
                          setScoreForm((prev) => ({ ...prev, catatan_penilai: e.target.value }))
                        }
                        placeholder="Catatan khusus dari penilaian Anda..."
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                      />
                    </div>

                    {data.hak_akses.boleh_menilai && (
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={submitting}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                        >
                          <Save className="w-4 h-4" />
                          {data.penilaian_saya ? "Perbarui Lembar Penilaian" : "Simpan Lembar Penilaian"}
                        </button>
                      </div>
                    )}
                  </form>

                  {/* Rekap Terbuka setelah 100% submit */}
                  {data.progress.blind_terbuka && data.rekap_nilai && (
                    <div className="p-4 rounded-2xl bg-indigo-50/70 border border-indigo-200 space-y-3">
                      <h3 className="text-xs font-bold text-indigo-950 uppercase tracking-wide">
                        Rekap Nilai Gabungan UNUHA (Blind Grading Terbuka)
                      </h3>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div className="p-3 rounded-xl bg-white border border-indigo-100">
                          <p className="text-[11px] text-slate-500">Rerata Penguji (SAPj)</p>
                          <p className="font-bold text-slate-900 mt-0.5">
                            {data.rekap_nilai.rerata_sapj.toFixed(2)}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-white border border-indigo-100">
                          <p className="text-[11px] text-slate-500">Rerata Pembimbing (SAPb)</p>
                          <p className="font-bold text-slate-900 mt-0.5">
                            {data.rekap_nilai.rerata_sapb.toFixed(2)}
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-white border border-indigo-100">
                          <p className="text-[11px] text-slate-500">Nilai Akhir (NA)</p>
                          <p className="font-bold text-emerald-700 text-sm mt-0.5">
                            {data.rekap_nilai.nilai_akhir.toFixed(2)} ({data.rekap_nilai.nilai_huruf} /{" "}
                            {data.rekap_nilai.angka_mutu.toFixed(2)})
                          </p>
                        </div>
                        <div className="p-3 rounded-xl bg-white border border-indigo-100">
                          <p className="text-[11px] text-slate-500">Usulan (NA ≥ 55)</p>
                          <p
                            className={`font-bold uppercase mt-0.5 ${
                              data.rekap_nilai.rekomendasi_hasil === "lulus"
                                ? "text-emerald-700"
                                : "text-rose-700"
                            }`}
                          >
                            {data.rekap_nilai.rekomendasi_hasil}
                          </p>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                        {data.daftar_penilai.map((p) => (
                          <div
                            key={p.dosen_id}
                            className="p-2.5 rounded-xl bg-white border border-indigo-100 flex items-center justify-between"
                          >
                            <span className="font-semibold text-slate-700">
                              {p.peran_label}: {p.nama_dosen}
                            </span>
                            <span className="font-bold text-indigo-800">
                              Skor: {p.penilaian?.skor_akhir?.toFixed(2) ?? "-"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: HASIL NOTULEN UJIAN */}
              {activeTab === "notulen" && (
                <form onSubmit={handleOpenConfirmNotulen} className="space-y-4">
                  {!data.hak_akses.boleh_notulen && (
                    <div className="p-3 rounded-2xl bg-slate-100 border border-slate-200 text-xs text-slate-700">
                      Notulen Ujian hanya dapat diisi/diubah oleh Penguji 1 (Ketua Sidang) atau Dosen Pembimbing Proposal aktif sebelum Berita Acara difinalisasi.
                    </div>
                  )}

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-800 mb-1">
                        Hasil Notulen Penguji 1 *
                      </label>
                      <textarea
                        rows={4}
                        disabled={!data.hak_akses.boleh_notulen}
                        value={notulen1}
                        onChange={(e) => setNotulen1(e.target.value)}
                        placeholder="Tuliskan catatan, pertanyaan, dan poin revisi dari Penguji 1..."
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-800 mb-1">
                        Hasil Notulen Penguji 2 *
                      </label>
                      <textarea
                        rows={4}
                        disabled={!data.hak_akses.boleh_notulen}
                        value={notulen2}
                        onChange={(e) => setNotulen2(e.target.value)}
                        placeholder="Tuliskan catatan, pertanyaan, dan poin revisi dari Penguji 2..."
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Catatan Tambahan Pembimbing (Opsional)
                        </label>
                        <textarea
                          rows={2}
                          disabled={!data.hak_akses.boleh_notulen}
                          value={catatanPembimbing}
                          onChange={(e) => setCatatanPembimbing(e.target.value)}
                          placeholder="Arahan lanjutan untuk penyusunan revisi..."
                          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Tenggat Revisi Proposal (Opsional)
                        </label>
                        <input
                          type="date"
                          disabled={!data.hak_akses.boleh_notulen}
                          value={tenggatRevisi}
                          onChange={(e) => setTenggatRevisi(e.target.value)}
                          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                        />
                      </div>
                    </div>
                  </div>

                  {data.hak_akses.boleh_notulen && (
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={submitting}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                      >
                        <Save className="w-4 h-4" /> Simpan Hasil Notulen
                      </button>
                    </div>
                  )}
                </form>
              )}

              {/* TAB 3: BERITA ACARA UJIAN */}
              {activeTab === "berita_acara" && (
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                    <p className="font-bold text-slate-800">Checklist Syarat Finalisasi Berita Acara:</p>
                    <div className="flex flex-wrap gap-3">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          data.progress.semua_submit ? "text-emerald-700" : "text-rose-700"
                        }`}
                      >
                        {data.progress.semua_submit ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : (
                          <Clock className="w-4 h-4" />
                        )}
                        1. Penilaian lengkap ({data.progress.submitted_count}/{data.progress.total_required})
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          data.progress.notulen_terisi ? "text-emerald-700" : "text-rose-700"
                        }`}
                      >
                        {data.progress.notulen_terisi ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : (
                          <Clock className="w-4 h-4" />
                        )}
                        2. Notulen Penguji 1 & 2 terisi
                      </span>
                    </div>
                  </div>

                  {data.berita_acara ? (
                    <div className="p-5 rounded-2xl border border-emerald-200 bg-emerald-50/40 space-y-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-bold text-emerald-950 flex items-center gap-2">
                          <ShieldCheck className="w-4 h-4 text-emerald-700" />
                          Berita Acara Resmi ({data.berita_acara.nomor_berita_acara || "-"})
                        </h3>
                        <span className={`px-2.5 py-0.5 rounded-full border font-bold text-[11px] ${baMeta.badgeClass}`}>
                          {baMeta.label}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <p className="text-[11px] text-slate-500">Pelaksanaan</p>
                          <p className="font-semibold text-slate-800">
                            {formatTanggalIndonesia(data.berita_acara.tanggal_pelaksanaan)} •{" "}
                            {data.berita_acara.lokasi_sidang}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500">Nilai Akhir & Huruf Mutu</p>
                          <p className="font-bold text-emerald-800">
                            {Number(data.berita_acara.nilai_akhir).toFixed(2)} ({data.berita_acara.nilai_huruf} /{" "}
                            {Number(data.berita_acara.angka_mutu).toFixed(2)})
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500">Keputusan</p>
                          <p className="font-bold uppercase text-slate-900">
                            {data.berita_acara.keputusan_akhir ?? `${data.berita_acara.rekomendasi_hasil} (Menunggu Pengesahan Admin)`}
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {!data.hak_akses.boleh_finalisasi_berita_acara && (
                        <div className="p-3 rounded-2xl bg-slate-100 border border-slate-200 text-xs text-slate-700">
                          Berita Acara Ujian disusun dan difinalisasi oleh <strong>Penguji 1 (Ketua Tim Penguji)</strong> setelah seluruh penilai mengirim nilai dan Notulen Ujian terisi.
                        </div>
                      )}

                      {data.peran_saya?.peran_penilai === "penguji_1" && (
                        <div className="space-y-3 p-4 rounded-2xl border border-slate-200 bg-white">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-xs font-semibold text-slate-700 mb-1">
                                Nomor Berita Acara
                              </label>
                              <input
                                type="text"
                                disabled={!data.hak_akses.boleh_finalisasi_berita_acara}
                                value={baNomor}
                                onChange={(e) => setBaNomor(e.target.value)}
                                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-slate-700 mb-1">
                                Tanggal Pelaksanaan
                              </label>
                              <input
                                type="date"
                                disabled={!data.hak_akses.boleh_finalisasi_berita_acara}
                                value={baTanggal}
                                onChange={(e) => setBaTanggal(e.target.value)}
                                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-slate-700 mb-1">
                                Waktu Mulai – Selesai
                              </label>
                              <div className="grid grid-cols-2 gap-2">
                                <input
                                  type="text"
                                  disabled={!data.hak_akses.boleh_finalisasi_berita_acara}
                                  value={baWaktuMulai}
                                  onChange={(e) => setBaWaktuMulai(e.target.value)}
                                  placeholder="09:00 WIB"
                                  className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                                />
                                <input
                                  type="text"
                                  disabled={!data.hak_akses.boleh_finalisasi_berita_acara}
                                  value={baWaktuSelesai}
                                  onChange={(e) => setBaWaktuSelesai(e.target.value)}
                                  placeholder="10:30 WIB"
                                  className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                                />
                              </div>
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-slate-700 mb-1">
                                Lokasi / Ruangan Sidang
                              </label>
                              <input
                                type="text"
                                disabled={!data.hak_akses.boleh_finalisasi_berita_acara}
                                value={baLokasi}
                                onChange={(e) => setBaLokasi(e.target.value)}
                                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                              />
                            </div>
                          </div>

                          <div>
                            <label className="block text-xs font-semibold text-slate-700 mb-1">
                              Catatan Berita Acara (Opsional)
                            </label>
                            <textarea
                              rows={2}
                              disabled={!data.hak_akses.boleh_finalisasi_berita_acara}
                              value={baCatatan}
                              onChange={(e) => setBaCatatan(e.target.value)}
                              placeholder="Catatan resmi pelaksanaan sidang..."
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                            />
                          </div>

                          {data.rekap_nilai && (
                            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                              Nilai Akhir terhitung:{" "}
                              <strong>
                                {data.rekap_nilai.nilai_akhir.toFixed(2)} ({data.rekap_nilai.nilai_huruf})
                              </strong>{" "}
                              → Usulan otomatis:{" "}
                              <strong className="uppercase">{data.rekap_nilai.rekomendasi_hasil}</strong>
                            </div>
                          )}

                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={!data.progress.siap_finalisasi || submitting}
                              onClick={() => setConfirmMode("finalisasi")}
                              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
                            >
                              <ClipboardCheck className="w-4 h-4" /> Finalisasi Berita Acara Ujian
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>

      <ConfirmActionModal
        open={confirmMode !== null}
        title={
          confirmMode === "penilaian"
            ? "Konfirmasi Simpan Lembar Penilaian"
            : confirmMode === "notulen"
            ? "Konfirmasi Simpan Hasil Notulen Ujian"
            : "Konfirmasi Finalisasi Berita Acara Ujian"
        }
        description={
          confirmMode === "penilaian"
            ? `Apakah Anda yakin ingin mengirim Lembar Penilaian dengan skor akhir ${
                localScorePreview.skorAkhir !== null ? localScorePreview.skorAkhir.toFixed(2) : "-"
              }?`
            : confirmMode === "notulen"
            ? "Apakah Anda yakin Hasil Notulen Penguji 1 dan Penguji 2 sudah lengkap dan benar?"
            : `Setelah Berita Acara difinalisasi oleh Ketua Tim Penguji (Nilai Akhir ${
                data?.rekap_nilai ? data.rekap_nilai.nilai_akhir.toFixed(2) : "-"
              } / ${
                data?.rekap_nilai
                  ? convertNilaiAkhirUnuha(data.rekap_nilai.nilai_akhir).nilai_huruf
                  : "-"
              }), seluruh nilai dan notulen akan dikunci dan dikirim ke Admin untuk pengesahan akhir.`
        }
        warningText={
          confirmMode === "finalisasi"
            ? "Aksi ini mengunci seluruh penilaian dan notulen agar tidak dapat diubah kembali oleh dosen."
            : undefined
        }
        confirmLabel={
          confirmMode === "finalisasi" ? "Ya, Finalisasi Berita Acara" : "Ya, Simpan Data"
        }
        loading={submitting}
        onConfirm={handleExecuteConfirmedAction}
        onCancel={() => setConfirmMode(null)}
      />
    </div>
  );
}

