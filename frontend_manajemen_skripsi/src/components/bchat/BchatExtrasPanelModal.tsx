'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Settings,
  Download,
  ShieldAlert,
  X,
  Loader2,
  Calendar,
  Paperclip,
  VolumeX,
  Check,
  FileText,
} from 'lucide-react';
import type { RenderedTimelineMessage } from '@/lib/bchat/message/bchat-message-payload';
import {
  searchLocalMessages,
  type AttachmentSearchFilter,
} from '@/lib/bchat/storage/bchat-local-search';
import {
  buildExportPdfFilename,
  generateChatHistoryPdfBytes,
} from '@/lib/bchat/export/bchat-pdf-export';
import {
  fetchSecurityLogs,
  parseBchatApiError,
  recordRoomExportLog,
  updateRoomMutePreference,
} from '@/lib/bchat/api/bchat-api-client';
import type { BchatSecurityLogItem } from '@/lib/bchat/api/bchat-api-types';
import {
  type BchatNotificationSettings,
  type BchatTextSizeOption,
  isRoomCurrentlyMuted,
} from '@/lib/bchat/preferences/bchat-ui-preferences';
import { BchatDeviceModeSelector } from './BchatDeviceModeSelector';

export type ExtrasTabId = 'search' | 'preferences' | 'export' | 'security';

interface BchatExtrasPanelModalProps {
  isOpen: boolean;
  initialTab: ExtrasTabId;
  onClose: () => void;
  roomUuid: string;
  deviceUuid: string | null;
  tahapLabel: string;
  pembimbingKe?: number | null;
  dosenName: string;
  mahasiswaName: string;
  partnerName: string;
  judulSkripsi: string;
  messages: RenderedTimelineMessage[];
  onJumpToMessage: (messageUuid: string) => void;
  uiPrefs: BchatNotificationSettings;
  onUpdateUiPrefs: (next: BchatNotificationSettings) => void;
  roomMuteState: { is_permanent?: boolean; muted_until?: string | null } | null | undefined;
  onRoomMuteChanged: (next: { is_permanent: boolean; muted_until: string | null } | null) => void;
}

export function BchatExtrasPanelModal({
  isOpen,
  initialTab,
  onClose,
  roomUuid,
  deviceUuid,
  tahapLabel,
  pembimbingKe,
  dosenName,
  mahasiswaName,
  partnerName,
  judulSkripsi,
  messages,
  onJumpToMessage,
  uiPrefs,
  onUpdateUiPrefs,
  roomMuteState,
  onRoomMuteChanged,
}: BchatExtrasPanelModalProps) {
  const [activeTab, setActiveTab] = useState<ExtrasTabId>(initialTab);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [attFilter, setAttFilter] = useState<AttachmentSearchFilter>('ALL');

  const [muteBusy, setMuteBusy] = useState(false);
  const [muteStatusMsg, setMuteStatusMsg] = useState<string | null>(null);

  const [exportProgress, setExportProgress] = useState<{ pct: number; label: string } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const [securityLogs, setSecurityLogs] = useState<BchatSecurityLogItem[]>([]);
  const [secLoading, setSecLoading] = useState(false);
  const [secError, setSecError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setMuteStatusMsg(null);
      setExportError(null);
    }
  }, [isOpen, initialTab]);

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

  useEffect(() => {
    if (!isOpen || activeTab !== 'security') return;
    let active = true;
    setSecLoading(true);
    setSecError(null);
    fetchSecurityLogs(50)
      .then((res) => {
        if (active) setSecurityLogs(res.data || []);
      })
      .catch((err: unknown) => {
        if (active) {
          const parsed = parseBchatApiError(err);
          setSecError(parsed.message || 'Gagal memuat riwayat aktivitas keamanan.');
        }
      })
      .finally(() => {
        if (active) setSecLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, activeTab]);

  const searchHits = useMemo(() => {
    if (!isOpen || activeTab !== 'search') return [];
    return searchLocalMessages(messages, {
      query: searchQuery,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      attachmentFilter: attFilter,
    });
  }, [isOpen, activeTab, messages, searchQuery, dateFrom, dateTo, attFilter]);

  const handleMuteSelect = async (duration: 'off' | '1h' | '8h' | '1w' | 'forever') => {
    setMuteBusy(true);
    setMuteStatusMsg(null);
    try {
      const res = await updateRoomMutePreference(roomUuid, duration);
      if (duration === 'off') {
        onRoomMuteChanged(null);
        setMuteStatusMsg('Notifikasi ruang ini diaktifkan kembali.');
      } else {
        onRoomMuteChanged({
          is_permanent: res.data.is_permanent,
          muted_until: res.data.muted_until,
        });
        setMuteStatusMsg('Pengaturan bisukan ruang tersimpan.');
      }
    } catch (err: any) {
      setMuteStatusMsg(err?.message || 'Gagal menyimpan preferensi bisukan ruang.');
    } finally {
      setMuteBusy(false);
    }
  };

  const handleStartPdfExport = async () => {
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportError(null);
    setExportProgress({ pct: 5, label: 'Memulai pembuatan PDF lokal...' });

    try {
      const pdfBytes = await generateChatHistoryPdfBytes({
        tahap: tahapLabel,
        pembimbingKe,
        dosenName,
        mahasiswaName,
        judulSkripsi,
        messages,
        signal: controller.signal,
        onProgress: (pct, label) => setExportProgress({ pct, label }),
      });

      const arrayBuf = new ArrayBuffer(pdfBytes.byteLength);
      new Uint8Array(arrayBuf).set(pdfBytes);
      const blob = new Blob([arrayBuf], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = buildExportPdfFilename(tahapLabel, partnerName);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);

      if (deviceUuid) {
        await recordRoomExportLog(roomUuid, messages.length, deviceUuid).catch(() => {});
      }
      setExportProgress({ pct: 100, label: 'Riwayat obrolan berhasil diekspor ke PDF lokal.' });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setExportError('Pembuatan PDF dibatalkan oleh pengguna.');
      } else {
        setExportError(err?.message || 'Gagal membuat berkas PDF lokal.');
      }
      setExportProgress(null);
    } finally {
      exportAbortRef.current = null;
    }
  };

  if (!isOpen) return null;

  const isMuted = isRoomCurrentlyMuted(roomMuteState);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Fitur Lokal dan Preferensi B-CHAT"
    >
      <div className="w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header & Tabs */}
        <div className="px-5 pt-4 pb-3 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'search' as const, label: 'Cari Lokal', icon: Search },
              { id: 'preferences' as const, label: 'Preferensi', icon: Settings },
              { id: 'export' as const, label: 'Ekspor PDF', icon: Download },
              { id: 'security' as const, label: 'Keamanan', icon: ShieldAlert },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                    active
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 rounded-xl cursor-pointer"
            title="Tutup (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4 text-xs">
          {activeTab === 'search' && (
            <div className="space-y-3">
              <p className="text-[11px] text-slate-500">
                Pencarian berlangsung 100% secara lokal di memori peramban Anda (server tidak menerima kata kunci).
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari kata/frasa pesan atau nama file..."
                  autoFocus
                  className="sm:col-span-2 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/30"
                />
                <label className="flex items-center gap-2 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-[11px] text-slate-500">Dari:</span>
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="bg-transparent text-xs flex-1 outline-hidden"
                  />
                </label>
                <label className="flex items-center gap-2 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-[11px] text-slate-500">Sampai:</span>
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="bg-transparent text-xs flex-1 outline-hidden"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-slate-400" />
                {(['ALL', 'HAS_ATTACHMENT', 'PDF', 'DOCX'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setAttFilter(f)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                      attFilter === f
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {f === 'ALL' ? 'Semua' : f === 'HAS_ATTACHMENT' ? 'Berlampiran' : f}
                  </button>
                ))}
              </div>

              <div className="border-t border-slate-100 pt-3 space-y-2 max-h-[42vh] overflow-y-auto">
                {searchHits.length === 0 ? (
                  <p className="text-center text-slate-400 py-6">
                    Tidak ada pesan yang cocok dengan kriteria pencarian lokal.
                  </p>
                ) : (
                  searchHits.map((hit) => (
                    <button
                      key={hit.messageUuid}
                      type="button"
                      onClick={() => {
                        onJumpToMessage(hit.messageUuid);
                        onClose();
                      }}
                      className="w-full text-left p-3 rounded-xl border border-slate-200 hover:border-emerald-300 hover:bg-emerald-50/40 transition cursor-pointer space-y-1"
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span>Urutan #{hit.serverSequence}</span>
                        <span>{hit.createdAt ? new Date(hit.createdAt).toLocaleString('id-ID') : '-'}</span>
                      </div>
                      <p className="text-xs text-slate-800 line-clamp-2">{hit.snippet}</p>
                      {hit.matchedAttachmentNames.length > 0 && (
                        <p className="text-[11px] text-emerald-700 font-medium">
                          Lampiran: {hit.matchedAttachmentNames.join(', ')}
                        </p>
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {activeTab === 'preferences' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800 flex items-center gap-1.5">
                    <VolumeX className="w-4 h-4 text-slate-600" /> Bisukan Notifikasi Ruang Ini
                  </span>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${isMuted ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                    {isMuted ? 'Sedang Dibisukan' : 'Aktif'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'off' as const, label: 'Aktifkan Notifikasi' },
                    { id: '1h' as const, label: '1 Jam' },
                    { id: '8h' as const, label: '8 Jam' },
                    { id: '1w' as const, label: '1 Minggu' },
                    { id: 'forever' as const, label: 'Selamanya' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={muteBusy}
                      onClick={() => handleMuteSelect(opt.id)}
                      className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-emerald-400 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {muteStatusMsg && <p className="text-[11px] text-emerald-700 font-medium">{muteStatusMsg}</p>}
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                <p className="font-bold text-slate-800">Ukuran Teks Obrolan</p>
                <div className="grid grid-cols-3 gap-2">
                  {([
                    { id: 'SMALL', label: 'Kecil' },
                    { id: 'NORMAL', label: 'Normal' },
                    { id: 'LARGE', label: 'Besar' },
                  ] as Array<{ id: BchatTextSizeOption; label: string }>).map((sz) => (
                    <button
                      key={sz.id}
                      type="button"
                      onClick={() => onUpdateUiPrefs({ ...uiPrefs, textSize: sz.id })}
                      className={`py-2 rounded-xl font-bold border transition cursor-pointer ${
                        uiPrefs.textSize === sz.id
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                <p className="font-bold text-slate-800">Notifikasi Global & Privasi</p>
                {[
                  { key: 'inAppToast' as const, label: 'Tampilkan notifikasi in-app (generik tanpa isi pesan)' },
                  { key: 'browserNotification' as const, label: 'Aktifkan notifikasi peramban (Browser Notification)' },
                  { key: 'soundEnabled' as const, label: 'Putar suara peringatan ringan' },
                  { key: 'vibrationEnabled' as const, label: 'Getar pada perangkat seluler' },
                ].map((toggle) => (
                  <label key={toggle.key} className="flex items-center justify-between gap-2 py-1 cursor-pointer">
                    <span className="text-slate-700">{toggle.label}</span>
                    <input
                      type="checkbox"
                      checked={uiPrefs[toggle.key]}
                      onChange={async (e) => {
                        const nextVal = e.target.checked;
                        if (toggle.key === 'browserNotification' && nextVal && typeof Notification !== 'undefined' && Notification.permission === 'default') {
                          await Notification.requestPermission().catch(() => {});
                        }
                        onUpdateUiPrefs({ ...uiPrefs, [toggle.key]: nextVal });
                      }}
                      className="rounded border-slate-300 text-emerald-600"
                    />
                  </label>
                ))}
              </div>

              <BchatDeviceModeSelector syncTrigger={isOpen} className="rounded-2xl p-3.5" />
            </div>
          )}

          {activeTab === 'export' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-2">
                <div className="flex items-center gap-2 font-bold text-emerald-900">
                  <FileText className="w-4 h-4 text-emerald-700" />
                  <span>Ekspor Riwayat Bimbingan ke PDF Lokal</span>
                </div>
                <p className="text-[11px] text-emerald-800 leading-relaxed">
                  Seluruh pembuatan PDF diproses langsung di peramban Anda dengan watermark privasi UNUHA. Server hanya mencatat bahwa Anda pernah melakukan ekspor (tanpa isi pesan). Lampiran tidak disertakan isinya, hanya nama dan ukurannya.
                </p>
                <p className="text-[11px] font-semibold text-emerald-900">
                  Total pesan pada riwayat lokal ini: {messages.length} pesan
                </p>
              </div>

              {exportError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                  {exportError}
                </div>
              )}

              {exportProgress && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="flex justify-between font-semibold text-slate-700">
                    <span>{exportProgress.label}</span>
                    <span>{exportProgress.pct}%</span>
                  </div>
                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-2 bg-emerald-600 transition-all"
                      style={{ width: `${exportProgress.pct}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(exportAbortRef.current)}
                  onClick={handleStartPdfExport}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-xs cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-4 h-4" />
                  <span>Unduh PDF Riwayat ({tahapLabel})</span>
                </button>
                {exportAbortRef.current && (
                  <button
                    type="button"
                    onClick={() => exportAbortRef.current?.abort()}
                    className="px-3.5 py-2.5 bg-rose-100 hover:bg-rose-200 text-rose-700 font-bold rounded-xl cursor-pointer"
                  >
                    Batalkan
                  </button>
                )}
              </div>
            </div>
          )}

          {activeTab === 'security' && (
            <div className="space-y-3">
              <p className="text-[11px] text-slate-500">
                Jejak aktivitas perangkat E2EE akun Anda (tanpa menyimpan konten percakapan maupun kunci rahasia).
              </p>
              {secLoading ? (
                <div className="flex items-center justify-center py-8 gap-2 text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                  <span>Memuat catatan aktivitas keamanan...</span>
                </div>
              ) : secError ? (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700">
                  {secError}
                </div>
              ) : securityLogs.length === 0 ? (
                <p className="text-center text-slate-400 py-8">Belum ada aktivitas keamanan tercatat.</p>
              ) : (
                <div className="space-y-2 max-h-[48vh] overflow-y-auto">
                  {securityLogs.map((log, i) => (
                    <div
                      key={`${log.event_type}_${log.occurred_at}_${i}`}
                      className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 flex items-start justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span className="font-bold text-slate-800">{log.summary}</span>
                        </div>
                        {log.device_uuid && (
                          <p className="text-[10px] font-mono text-slate-500">
                            Device: {log.device_uuid}
                          </p>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-400 shrink-0">
                        {log.occurred_at ? new Date(log.occurred_at).toLocaleString('id-ID') : '-'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

