"use client";

import React from "react";
import { Download, FileText, Loader2, X } from "lucide-react";

export interface DocxPreviewRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export type DocxPreviewBlock =
  | {
      type: "heading" | "paragraph" | "list_item";
      level?: number;
      runs: DocxPreviewRun[];
    }
  | {
      type: "table";
      rows: DocxPreviewRun[][][];
    };

export interface DocxPreviewPayload {
  slot_kode: string;
  versi_ke: number;
  file_ext: string;
  blocks: DocxPreviewBlock[];
  truncated?: boolean;
}

interface DocxPreviewModalProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  title: string;
  data: DocxPreviewPayload | null;
  onClose: () => void;
  onDownloadOriginal?: () => void;
}

export function DocxPreviewModal({
  open,
  loading,
  error,
  title,
  data,
  onClose,
  onDownloadOriginal,
}: DocxPreviewModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[88vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileText className="w-5 h-5 text-emerald-600 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-800 truncate">{title}</h3>
              <p className="text-[11px] text-slate-500">
                Pratinjau Dokumen DOCX{data ? ` • Versi ${data.versi_ke}` : ""}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onDownloadOriginal && (
              <button
                type="button"
                onClick={onDownloadOriginal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700"
              >
                <Download className="w-3.5 h-3.5" /> Unduh Asli
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl hover:bg-slate-200 text-slate-600"
              aria-label="Tutup pratinjau"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto bg-slate-100/70 p-6">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
              <span>Memuat pratinjau naskah DOCX...</span>
            </div>
          ) : error ? (
            <div className="bg-white rounded-2xl border border-rose-200 p-6 text-center space-y-3">
              <p className="text-xs font-semibold text-rose-700">{error}</p>
              {onDownloadOriginal && (
                <button
                  type="button"
                  onClick={onDownloadOriginal}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                >
                  <Download className="w-3.5 h-3.5" /> Unduh Berkas DOCX
                </button>
              )}
            </div>
          ) : !data || data.blocks.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-xs text-slate-500">
              Dokumen tidak memiliki konten teks yang dapat ditampilkan di pratinjau. Silakan unduh berkas asli.
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-3 text-slate-800">
              {data.blocks.map((block, idx) => {
                if (block.type === "table") {
                  return (
                    <div key={idx} className="overflow-x-auto my-3">
                      <table className="min-w-full border border-slate-300 text-xs">
                        <tbody>
                          {block.rows.map((row, rIdx) => (
                            <tr key={rIdx} className={rIdx === 0 ? "bg-slate-50 font-semibold" : ""}>
                              {row.map((cellRuns, cIdx) => (
                                <td key={cIdx} className="border border-slate-300 px-2.5 py-1.5 align-top">
                                  {cellRuns.map((r, runIdx) => (
                                    <span
                                      key={runIdx}
                                      className={`${r.bold ? "font-bold" : ""} ${r.italic ? "italic" : ""}`}
                                    >
                                      {r.text}
                                    </span>
                                  ))}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                }

                const content = block.runs.map((r, runIdx) => (
                  <span
                    key={runIdx}
                    className={`${r.bold ? "font-bold" : ""} ${r.italic ? "italic" : ""}`}
                  >
                    {r.text}
                  </span>
                ));

                if (block.type === "heading") {
                  const sizeClass =
                    block.level === 1
                      ? "text-base font-bold pt-2 text-slate-900"
                      : block.level === 2
                        ? "text-sm font-bold pt-1.5 text-slate-900"
                        : "text-xs font-bold pt-1 text-slate-800";
                  return (
                    <p key={idx} className={sizeClass}>
                      {content}
                    </p>
                  );
                }

                if (block.type === "list_item") {
                  return (
                    <div key={idx} className="flex items-start gap-2 pl-3 text-xs leading-relaxed">
                      <span className="text-slate-500">•</span>
                      <p className="flex-1">{content}</p>
                    </div>
                  );
                }

                return (
                  <p key={idx} className="text-xs leading-relaxed">
                    {content}
                  </p>
                );
              })}

              {data.truncated && (
                <div className="pt-3 border-t border-slate-200 text-[11px] text-amber-700 font-medium">
                  Sebagian halaman akhir dipersingkat pada pratinjau. Gunakan tombol Unduh Asli untuk membaca dokumen lengkap.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
