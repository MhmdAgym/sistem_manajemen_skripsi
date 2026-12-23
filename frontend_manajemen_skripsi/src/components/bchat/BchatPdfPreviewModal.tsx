'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Download,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  X,
  FileText,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  loadPdfPreviewState,
  savePdfPreviewState,
} from '@/lib/bchat/preferences/bchat-ui-preferences';

interface BchatPdfPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  attachmentUuid: string | null;
  fileName: string;
  blobUrl: string | null;
  onDownload: () => void;
}

export function BchatPdfPreviewModal({
  isOpen,
  onClose,
  attachmentUuid,
  fileName,
  blobUrl,
  onDownload,
}: BchatPdfPreviewModalProps) {
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    if (isOpen && attachmentUuid) {
      const saved = loadPdfPreviewState(attachmentUuid);
      setPage(saved.page);
      setZoom(saved.zoom);
    }
  }, [isOpen, attachmentUuid]);

  useEffect(() => {
    if (isOpen && attachmentUuid) {
      savePdfPreviewState(attachmentUuid, { page, zoom });
    }
  }, [isOpen, attachmentUuid, page, zoom]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const viewerSrc = useMemo(() => {
    if (!blobUrl) return '';
    return `${blobUrl}#page=${page}&zoom=${zoom}`;
  }, [blobUrl, page, zoom]);

  if (!isOpen || !blobUrl) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/75 backdrop-blur-xs p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Pratinjau PDF ${fileName}`}
    >
      <div
        className={`bg-white flex flex-col border border-slate-200 shadow-2xl overflow-hidden transition-all ${
          isFullscreen
            ? 'w-full h-full rounded-none'
            : 'w-full max-w-5xl h-[88vh] rounded-3xl'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-slate-50 border-b border-slate-200 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="text-xs font-bold text-slate-800 truncate max-w-[180px] sm:max-w-xs" title={fileName}>
              {fileName}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
              title="Halaman sebelumnya"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <div className="flex items-center gap-1 text-[11px] text-slate-600 px-1">
              <span>Hal</span>
              <input
                type="number"
                min={1}
                value={page}
                onChange={(e) => setPage(Math.max(1, Number(e.target.value) || 1))}
                className="w-12 px-1.5 py-0.5 text-center border border-slate-200 rounded-md text-xs bg-white"
                aria-label="Nomor halaman PDF"
              />
            </div>
            <button
              type="button"
              onClick={() => setPage((p) => p + 1)}
              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
              title="Halaman berikutnya"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            <span className="text-slate-300 mx-1">|</span>

            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(50, z - 25))}
              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
              title="Perkecil"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="text-[11px] font-semibold text-slate-700 min-w-[40px] text-center">
              {zoom}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(200, z + 25))}
              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
              title="Perbesar"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onDownload}
              className="ml-1 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Unduh</span>
            </button>

            <button
              type="button"
              onClick={() => setIsFullscreen((f) => !f)}
              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
              title={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-slate-200/70 hover:bg-slate-300 text-slate-700 cursor-pointer"
              title="Tutup (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sandboxed PDF Frame — zero scripts, zero same-origin DOM scripting */}
        <div className="flex-1 bg-slate-100 relative overflow-hidden">
          <iframe
            key={viewerSrc}
            src={viewerSrc}
            title={`Pratinjau ${fileName}`}
            sandbox=""
            className="w-full h-full border-0"
          />
        </div>
      </div>
    </div>
  );
}

