'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileText,
  History,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  Upload,
  UserCheck,
} from 'lucide-react';
import axios from '@/lib/axios';
import {
  PERMOHONAN_STATUS_META,
  extractAxiosErrorMessage,
  formatTanggalIndonesia,
  type DosenSummary,
  type PenugasanSummary,
  type PermohonanPenggantianItem,
  type SkDokumenSummary,
} from './penggantian-pembimbing-types';

interface MahasiswaPenggantianState {
  skripsi: { id_skripsi: number; judul: string; status_judul: string } | null;
  layak_mengajukan: boolean;
  alasan_ketidaklayakan: string | null;
  penugasan_aktif: PenugasanSummary[];
  sk_aktif: SkDokumenSummary | null;
  sk_terkini: SkDokumenSummary | null;
  permohonan_aktif: PermohonanPenggantianItem | null;
  riwayat_permohonan: PermohonanPenggantianItem[];
  riwayat_penugasan: PenugasanSummary[];
  dosen_options: DosenSummary[];
}

export function PenggantianPembimbingMahasiswaSection() {
  const [data, setData] = useState<MahasiswaPenggantianState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Form permohonan baru
  const [alasan, setAlasan] = useState<string>('');
  const [submittingRequest, setSubmittingRequest] = useState<boolean>(false);

  // Form unggah SK pengganti
  const [nomorSk, setNomorSk] = useState<string>('');
  const [tanggalSk, setTanggalSk] = useState<string>('');
  const [dosen1Id, setDosen1Id] = useState<string>('');
  const [dosen2Id, setDosen2Id] = useState<string>('');
  const [fileSk, setFileSk] = useState<File | null>(null);
  const [submittingUpload, setSubmittingUpload] = useState<boolean>(false);

  // Feedback
  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const res = await axios.get('/api/mahasiswa/penggantian-pembimbing');
      if (res.data?.status === 'success' && res.data?.data) {
        setData(res.data.data);
      }
    } catch (err) {
      setLoadError(extractAxiosErrorMessage(err, 'Gagal memuat informasi penggantian pembimbing.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleSubmitPermohonan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (alasan.trim().length < 10) {
      setFeedbackError('Alasan permohonan minimal 10 karakter.');
      return;
    }

    try {
      setSubmittingRequest(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const res = await axios.post('/api/mahasiswa/penggantian-pembimbing', {
        alasan_mahasiswa: alasan.trim(),
      });

      setFeedbackSuccess(res.data?.message || 'Permohonan penggantian pembimbing berhasil diajukan.');
      setAlasan('');
      await fetchData();
    } catch (err) {
      setFeedbackError(extractAxiosErrorMessage(err, 'Gagal mengajukan permohonan penggantian pembimbing.'));
    } finally {
      setSubmittingRequest(false);
    }
  };

  const handleSubmitUploadSk = async (e: React.FormEvent, permohonanId: number) => {
    e.preventDefault();
    if (!fileSk) {
      setFeedbackError('Berkas PDF SK pengganti wajib dipilih.');
      return;
    }
    if (!nomorSk.trim() || !tanggalSk || !dosen1Id || !dosen2Id) {
      setFeedbackError('Lengkapi nomor SK, tanggal SK, Pembimbing 1, dan Pembimbing 2.');
      return;
    }
    if (dosen1Id === dosen2Id) {
      setFeedbackError('Pembimbing 1 dan Pembimbing 2 pada SK pengganti harus berbeda.');
      return;
    }

    try {
      setSubmittingUpload(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const formData = new FormData();
      formData.append('file_sk', fileSk);
      formData.append('nomor_sk', nomorSk.trim());
      formData.append('tanggal_sk', tanggalSk);
      formData.append('dosen_1_usulan_id', dosen1Id);
      formData.append('dosen_2_usulan_id', dosen2Id);

      const res = await axios.post(
        `/api/mahasiswa/penggantian-pembimbing/${permohonanId}/unggah-sk`,
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } }
      );

      setFeedbackSuccess(res.data?.message || 'SK pengganti berhasil diunggah.');
      setNomorSk('');
      setTanggalSk('');
      setDosen1Id('');
      setDosen2Id('');
      setFileSk(null);
      await fetchData();
    } catch (err) {
      setFeedbackError(extractAxiosErrorMessage(err, 'Gagal mengunggah SK pengganti.'));
    } finally {
      setSubmittingUpload(false);
    }
  };

  const activePermohonan = data?.permohonan_aktif ?? null;
  const activeStatusMeta = activePermohonan
    ? PERMOHONAN_STATUS_META[activePermohonan.status]
    : null;

  return (
    <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-2xl bg-emerald-50 text-[#15803D] border border-emerald-100">
            <UserCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-bold text-slate-900 text-sm">
              Penggantian Dosen Pembimbing Skripsi
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Ajukan permohonan penggantian pembimbing dan unggah SK pengganti resmi setelah disetujui Administrator.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={fetchData}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition disabled:opacity-50 self-start sm:self-center"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Segarkan
        </button>
      </div>

      {feedbackSuccess && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2 font-medium">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{feedbackSuccess}</span>
        </div>
      )}

      {(feedbackError || loadError) && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2 font-medium">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{feedbackError || loadError}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
          Memuat data pembimbing skripsi...
        </div>
      ) : data ? (
        <div className="space-y-5">
          {/* Pembimbing Skripsi Aktif & SK Dasar Hukum Aktif */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[1, 2].map((slot) => {
              const penugasan = data.penugasan_aktif.find((p) => p.pembimbing_ke === slot);
              return (
                <div
                  key={slot}
                  className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Pembimbing {slot} Aktif
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        penugasan
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-slate-100 text-slate-500 border-slate-200'
                      }`}
                    >
                      {penugasan ? 'AKTIF' : 'Belum Ditetapkan'}
                    </span>
                  </div>
                  <p className="text-sm font-bold text-slate-900">
                    {penugasan?.dosen?.nama_dosen || '-'}
                  </p>
                  {penugasan?.sk_dokumen && (
                    <p className="text-[11px] text-slate-500">
                      Dasar SK Aktif: <span className="font-semibold text-slate-700">{penugasan.sk_dokumen.nomor_sk}</span>
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {/* Info pemisahan SK aktif vs SK terbaru jika SK pengganti sedang diproses */}
          {data.sk_aktif && data.sk_terkini && data.sk_aktif.id !== data.sk_terkini.id && (
            <div className="p-3.5 rounded-2xl bg-blue-50/70 border border-blue-200 text-xs text-blue-900 flex items-start gap-2.5">
              <FileText className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-bold">Dokumen SK Pengganti Sedang Menunggu Validasi</p>
                <p className="text-[11px] text-blue-800">
                  SK terbaru yang diunggah: <strong>{data.sk_terkini.nomor_sk}</strong> ({data.sk_terkini.status_dokumen}). Dasar hukum pembimbing yang masih berlaku saat ini tetap merujuk pada SK <strong>{data.sk_aktif.nomor_sk}</strong> hingga penggantian diproses Administrator.
                </p>
              </div>
            </div>
          )}

          {/* Status Permohonan Aktif */}
          {activePermohonan && activeStatusMeta && (
            <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-slate-800">
                    Permohonan Penggantian #{activePermohonan.id}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Diajukan pada {formatTanggalIndonesia(activePermohonan.created_at)}
                  </p>
                </div>
                <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${activeStatusMeta.badgeClass}`}>
                  {activeStatusMeta.label}
                </span>
              </div>

              <div className="text-xs text-slate-700 bg-white p-3 rounded-xl border border-slate-200/80 space-y-1">
                <p className="font-semibold text-slate-500 text-[11px]">Alasan Permohonan:</p>
                <p>{activePermohonan.alasan_mahasiswa}</p>
                {activePermohonan.catatan_admin && (
                  <p className="pt-1.5 text-[11px] text-indigo-700">
                    <strong>Catatan Admin:</strong> {activePermohonan.catatan_admin}
                  </p>
                )}
              </div>

              {activePermohonan.status === 'MENUNGGU_PERSETUJUAN' && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2">
                  <Lock className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    Unggah SK pengganti terkunci sampai Administrator menyetujui permohonan ini dan membuka akses unggah.
                  </span>
                </div>
              )}

              {activePermohonan.status === 'MENUNGGU_VALIDASI_SK' && (
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-800 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span>
                    SK pengganti <strong>{activePermohonan.sk_dokumen_pengganti?.nomor_sk || ''}</strong> telah diunggah dan sedang menunggu validasi serta pemrosesan penggantian oleh Administrator.
                  </span>
                </div>
              )}

              {/* Form Unggah SK Pengganti — hanya aktif saat DISETUJUI_UNGGAH_SK */}
              {activePermohonan.status === 'DISETUJUI_UNGGAH_SK' && (
                <form
                  onSubmit={(e) => handleSubmitUploadSk(e, activePermohonan.id)}
                  className="p-4 rounded-2xl bg-white border border-blue-200 space-y-3"
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-blue-900">
                    <Upload className="w-4 h-4 text-blue-600" />
                    <span>Unggah SK Pengganti Resmi (Wajib Mencantumkan Kedua Pembimbing)</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Nomor SK Pengganti *
                      </label>
                      <input
                        type="text"
                        value={nomorSk}
                        onChange={(e) => setNomorSk(e.target.value)}
                        placeholder="Contoh: 120/SK-FK/2026"
                        required
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Tanggal SK *
                      </label>
                      <input
                        type="date"
                        value={tanggalSk}
                        onChange={(e) => setTanggalSk(e.target.value)}
                        required
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Dosen Pembimbing 1 (Sesuai SK) *
                      </label>
                      <select
                        value={dosen1Id}
                        onChange={(e) => setDosen1Id(e.target.value)}
                        required
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white"
                      >
                        <option value="">Pilih Pembimbing 1</option>
                        {data.dosen_options.map((d) => (
                          <option key={d.id_dosen} value={String(d.id_dosen)}>
                            {d.nama_dosen} ({d.NIDN})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Dosen Pembimbing 2 (Sesuai SK) *
                      </label>
                      <select
                        value={dosen2Id}
                        onChange={(e) => setDosen2Id(e.target.value)}
                        required
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white"
                      >
                        <option value="">Pilih Pembimbing 2</option>
                        {data.dosen_options.map((d) => (
                          <option key={d.id_dosen} value={String(d.id_dosen)}>
                            {d.nama_dosen} ({d.NIDN})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Berkas Scan PDF SK Pengganti (Maks. 10 MB) *
                    </label>
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      onChange={(e) => setFileSk(e.target.files?.[0] ?? null)}
                      required
                      className="w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submittingUpload}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-[#15803D] hover:bg-emerald-800 text-white text-xs font-bold rounded-xl transition disabled:opacity-50"
                  >
                    {submittingUpload ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    Kirim SK Pengganti untuk Validasi Admin
                  </button>
                </form>
              )}
            </div>
          )}

          {/* Form Pengajuan Permohonan Baru */}
          {data.layak_mengajukan ? (
            <form
              onSubmit={handleSubmitPermohonan}
              className="p-4 rounded-2xl bg-emerald-50/40 border border-emerald-200/80 space-y-3"
            >
              <label className="block text-xs font-bold text-slate-800">
                Ajukan Permohonan Penggantian Pembimbing
              </label>
              <textarea
                rows={3}
                value={alasan}
                onChange={(e) => setAlasan(e.target.value)}
                placeholder="Jelaskan alasan pengajuan penggantian pembimbing skripsi (minimal 10 karakter)..."
                maxLength={1000}
                required
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">{alasan.length}/1000 karakter</span>
                <button
                  type="submit"
                  disabled={submittingRequest}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#15803D] hover:bg-emerald-800 text-white text-xs font-bold rounded-xl transition disabled:opacity-50"
                >
                  {submittingRequest ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  Ajukan Permohonan
                </button>
              </div>
            </form>
          ) : (
            !activePermohonan && data.alasan_ketidaklayakan && (
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                {data.alasan_ketidaklayakan}
              </div>
            )
          )}

          {/* Riwayat Permohonan & Penugasan */}
          {(data.riwayat_permohonan.length > 0 || data.riwayat_penugasan.length > 0) && (
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <h3 className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                <History className="w-4 h-4 text-slate-500" />
                Riwayat Permohonan & Penugasan Pembimbing
              </h3>

              {data.riwayat_permohonan.length > 0 && (
                <div className="space-y-2">
                  {data.riwayat_permohonan.map((item) => {
                    const meta = PERMOHONAN_STATUS_META[item.status];
                    return (
                      <div
                        key={item.id}
                        className="p-3 rounded-xl border border-slate-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div className="space-y-0.5">
                          <p className="font-semibold text-slate-800">
                            Permohonan #{item.id} — {formatTanggalIndonesia(item.created_at)}
                          </p>
                          <p className="text-[11px] text-slate-500">{item.alasan_mahasiswa}</p>
                          {item.sk_dokumen_pengganti && (
                            <p className="text-[11px] text-slate-600">
                              SK Pengganti: <strong>{item.sk_dokumen_pengganti.nomor_sk}</strong>
                            </p>
                          )}
                          {item.catatan_admin && (
                            <p className="text-[11px] text-slate-600 italic">Catatan: {item.catatan_admin}</p>
                          )}
                        </div>
                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold border self-start sm:self-center ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {data.riwayat_penugasan.length > 0 && (
                <div className="space-y-1.5">
                  {data.riwayat_penugasan.map((p) => (
                    <div
                      key={p.id}
                      className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200/80 text-[11px] flex flex-wrap items-center justify-between gap-2"
                    >
                      <span>
                        <strong>Pembimbing {p.pembimbing_ke}:</strong> {p.dosen?.nama_dosen || '-'} · SK:{' '}
                        <strong>{p.sk_dokumen?.nomor_sk || '-'}</strong>
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full font-bold border text-[10px] ${
                          p.status_penugasan === 'AKTIF'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-200 text-slate-700 border-slate-300'
                        }`}
                      >
                        {p.status_penugasan}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

