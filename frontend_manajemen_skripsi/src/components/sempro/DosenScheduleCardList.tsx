"use client";

import React, { useState } from "react";
import {
  AlertCircle,
  Calendar,
  ClipboardCheck,
  Download,
  ExternalLink,
  FileText,
  MapPin,
  Users,
  X,
} from "lucide-react";
import axios from "@/lib/axios";
import {
  BERITA_ACARA_STATUS_META,
  PENDAFTARAN_STATUS_META,
  extractSemproApiErrorMessage,
  formatFileSize,
  formatTanggalIndonesia,
  type DosenScheduleItem,
} from "./sempro-types";
import { DocxPreviewModal, type DocxPreviewPayload } from "./DocxPreviewModal";
import { SemproPelaksanaanModal } from "./SemproPelaksanaanModal";

interface DosenScheduleCardListProps {
  items: DosenScheduleItem[];
  emptyMessage: string;
  onPelaksanaanUpdated?: () => void;
}

export function DosenScheduleCardList({
  items,
  emptyMessage,
  onPelaksanaanUpdated,
}: DosenScheduleCardListProps) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [docxOpen, setDocxOpen] = useState<boolean>(false);
  const [docxLoading, setDocxLoading] = useState<boolean>(false);
  const [docxError, setDocxError] = useState<string | null>(null);
  const [docxTitle, setDocxTitle] = useState<string>("Naskah Proposal");
  const [docxData, setDocxData] = useState<DocxPreviewPayload | null>(null);
  const [activeSemproId, setActiveSemproId] = useState<number | null>(null);
  const [pelaksanaanSemproId, setPelaksanaanSemproId] = useState<number | null>(null);

  const handleDownloadProposal = async (item: DosenScheduleItem, inline = false) => {
    if (!item.id_sempro || !item.proposal_dokumen) return;
    try {
      setActionError(null);
      const res = await axios.get(`/api/dosen/sempro/${item.id_sempro}/proposal/download`, {
        params: inline ? { inline: 1 } : undefined,
        responseType: "blob",
      });
      const contentType =
        res.headers["content-type"] ||
        (item.proposal_dokumen.file_ext === "pdf"
          ? "application/pdf"
          : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      const blob = new Blob([res.data], { type: contentType });
      const blobUrl = URL.createObjectURL(blob);

      if (inline) {
        window.open(blobUrl, "_blank", "noopener,noreferrer");
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
        return;
      }

      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = `Proposal_Sempro_${item.id_sempro}_v${item.proposal_dokumen.versi_ke}.${item.proposal_dokumen.file_ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      setActionError(extractSemproApiErrorMessage(err, "Gagal mengunduh naskah proposal."));
    }
  };

  const handlePreviewProposal = async (item: DosenScheduleItem) => {
    if (!item.id_sempro || !item.proposal_dokumen) return;
    if (item.proposal_dokumen.file_ext === "pdf") {
      await handleDownloadProposal(item, true);
      return;
    }

    if (item.proposal_dokumen.file_ext !== "docx") {
      await handleDownloadProposal(item, false);
      return;
    }

    setActionError(null);
    setActiveSemproId(item.id_sempro);
    setDocxTitle(`Naskah Proposal — ${item.mahasiswa?.nama_mahasiswa ?? "Mahasiswa"}`);
    setDocxOpen(true);
    setDocxLoading(true);
    setDocxError(null);
    setDocxData(null);

    try {
      const res = await axios.get(`/api/dosen/sempro/${item.id_sempro}/proposal/preview`);
      if (res.data?.status === "success" && res.data?.data) {
        setDocxData(res.data.data as DocxPreviewPayload);
      } else {
        setDocxError("Konten pratinjau naskah proposal tidak tersedia.");
      }
    } catch (err) {
      setDocxError(extractSemproApiErrorMessage(err, "Gagal memuat pratinjau DOCX proposal."));
    } finally {
      setDocxLoading(false);
    }
  };

  if (items.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-2xl bg-slate-50/50">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {actionError && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button type="button" onClick={() => setActionError(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {items.map((item, idx) => {
          const isSempro = item.jenis === "SEMPRO";
          const statusMeta =
            isSempro && item.status_pendaftaran
              ? PENDAFTARAN_STATUS_META[item.status_pendaftaran]
              : null;
          const hasilLabel = isSempro
            ? item.status_pendaftaran === "SELESAI"
              ? item.status_sempro?.toUpperCase()
              : null
            : item.status_ujian?.toUpperCase();

          return (
            <div
              key={`${item.jenis}-${item.id_sempro ?? item.id_ujian_skripsi ?? idx}-${item.peran_saya}`}
              className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-2xl space-y-3 hover:border-emerald-200 transition"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                      isSempro
                        ? "bg-teal-50 text-teal-800 border-teal-200"
                        : "bg-indigo-50 text-indigo-800 border-indigo-200"
                    }`}
                  >
                    {isSempro ? "Seminar Proposal" : "Ujian Skripsi"}
                  </span>
                  <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                    {item.peran_saya}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  {statusMeta && (
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${statusMeta.badgeClass}`}
                    >
                      {statusMeta.label}
                    </span>
                  )}
                  {hasilLabel && (
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        hasilLabel === "LULUS"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-rose-100 text-rose-800"
                      }`}
                    >
                      {hasilLabel}
                    </span>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <p className="font-bold text-xs text-slate-900">
                  {item.mahasiswa?.nama_mahasiswa ?? "Mahasiswa"}{" "}
                  <span className="font-normal text-slate-500">
                    ({item.mahasiswa?.NIM ?? "-"})
                  </span>
                </p>
                {(item.mahasiswa?.prodi || item.mahasiswa?.fakultas) && (
                  <p className="text-[11px] text-slate-500">
                    {[item.mahasiswa?.prodi, item.mahasiswa?.fakultas].filter(Boolean).join(" • ")}
                  </p>
                )}
                {item.judul_skripsi && (
                  <p className="text-xs text-slate-700 font-medium line-clamp-2">
                    &ldquo;{item.judul_skripsi}&rdquo;
                  </p>
                )}
              </div>

              <div className="p-3 rounded-xl bg-white border border-slate-100 space-y-1.5 text-[11px] text-slate-700">
                <div className="flex items-center gap-2 font-semibold text-slate-800">
                  <Calendar className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>
                    {item.tanggal
                      ? `${formatTanggalIndonesia(item.tanggal)}${item.waktu ? ` • Pukul ${item.waktu}` : ""}`
                      : "Jadwal belum ditetapkan"}
                  </span>
                </div>
                {item.ruangan && (
                  <div className="flex items-center gap-2 text-slate-600">
                    <MapPin className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                    <span>Ruangan: {item.ruangan}</span>
                  </div>
                )}
                {item.penguji.length > 0 && (
                  <div className="flex items-start gap-2 text-slate-600 pt-0.5">
                    <Users className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span>
                      Penguji:{" "}
                      {item.penguji
                        .map(
                          (p) =>
                            `${p.peran === "penguji 1" ? "P1" : p.peran === "penguji 2" ? "P2" : p.peran}: ${p.nama_dosen ?? "-"}`
                        )
                        .join(" • ")}
                    </span>
                  </div>
                )}
                {item.pembimbing.length > 0 && (
                  <div className="text-[11px] text-slate-500 pl-5">
                    Pembimbing:{" "}
                    {item.pembimbing
                      .map((p) => `${p.nama_dosen ?? "-"}`)
                      .join(", ")}
                  </div>
                )}
              </div>

              {isSempro && item.proposal_dokumen && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
                    <FileText className="w-3.5 h-3.5 text-emerald-600" />
                    Proposal ({item.proposal_dokumen.file_ext.toUpperCase()} •{" "}
                    {formatFileSize(item.proposal_dokumen.file_size_bytes)})
                  </span>
                  <div className="flex items-center gap-1.5">
                    {(item.proposal_dokumen.file_ext === "pdf" ||
                      item.proposal_dokumen.file_ext === "docx") && (
                      <button
                        type="button"
                        onClick={() => handlePreviewProposal(item)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-slate-200 bg-white text-[11px] font-semibold hover:bg-slate-100"
                      >
                        <ExternalLink className="w-3 h-3" /> Pratinjau
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDownloadProposal(item, false)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-slate-200 bg-white text-[11px] font-semibold hover:bg-slate-100"
                    >
                      <Download className="w-3 h-3" /> Unduh
                    </button>
                  </div>
                </div>
              )}

              {isSempro &&
                item.id_sempro &&
                item.status_pendaftaran &&
                ["TERJADWAL", "SELESAI"].includes(item.status_pendaftaran) && (
                  <div className="pt-2 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      {item.pelaksanaan_status && (
                        <>
                          <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 font-semibold text-slate-700">
                            Nilai: {item.pelaksanaan_status.penilai_submitted}/{item.pelaksanaan_status.penilai_total}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full border font-semibold ${
                              item.pelaksanaan_status.notulen_terisi
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : "bg-amber-50 text-amber-700 border-amber-200"
                            }`}
                          >
                            Notulen: {item.pelaksanaan_status.notulen_terisi ? "Terisi" : "Belum"}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full border font-semibold ${
                              BERITA_ACARA_STATUS_META[item.pelaksanaan_status.status_berita_acara].badgeClass
                            }`}
                          >
                            {BERITA_ACARA_STATUS_META[item.pelaksanaan_status.status_berita_acara].label}
                          </span>
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setPelaksanaanSemproId(item.id_sempro ?? null)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shadow-sm transition"
                    >
                      <ClipboardCheck className="w-3.5 h-3.5" />
                      {item.status_pendaftaran === "SELESAI"
                        ? "Lihat Hasil Pelaksanaan"
                        : "Pelaksanaan & Penilaian"}
                    </button>
                  </div>
                )}
            </div>
          );
        })}
      </div>

      <SemproPelaksanaanModal
        open={pelaksanaanSemproId !== null}
        semproId={pelaksanaanSemproId}
        onClose={() => setPelaksanaanSemproId(null)}
        onSaved={onPelaksanaanUpdated}
      />

      <DocxPreviewModal
        open={docxOpen}
        onClose={() => setDocxOpen(false)}
        title={docxTitle}
        loading={docxLoading}
        error={docxError}
        data={docxData}
        onDownloadOriginal={
          activeSemproId
            ? () => {
                const target = items.find((it) => it.id_sempro === activeSemproId);
                if (target) {
                  void handleDownloadProposal(target, false);
                }
              }
            : undefined
        }
      />
    </div>
  );
}
