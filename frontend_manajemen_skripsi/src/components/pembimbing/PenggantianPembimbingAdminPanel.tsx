'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import axios from '@/lib/axios';
import {
  PERMOHONAN_STATUS_META,
  extractAxiosErrorMessage,
  formatTanggalIndonesia,
  type DosenSummary,
  type PenugasanSummary,
  type PermohonanPenggantianItem,
} from './penggantian-pembimbing-types';

export function PenggantianPembimbingAdminPanel() {
  const [items, setItems] = useState<PermohonanPenggantianItem[]>([]);
  const [dosenOptions, setDosenOptions] = useState<DosenSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  // Modal Tinjau (Setujui / Tolak tahap awal)
  const [reviewTarget, setReviewTarget] = useState<PermohonanPenggantianItem | null>(null);
  const [reviewCatatan, setReviewCatatan] = useState<string>('');
  const [reviewBusy, setReviewBusy] = useState<boolean>(false);

  // Modal Validasi & Proses Penggantian
  const [processTarget, setProcessTarget] = useState<PermohonanPenggantianItem | null>(null);
  const [dosen1Id, setDosen1Id] = useState<string>('');
  const [dosen2Id, setDosen2Id] = useState<string>('');
  const [processCatatan, setProcessCatatan] = useState<string>('');
  const [processBusy, setProcessBusy] = useState<boolean>(false);

  // Modal Detail & Riwayat Penugasan
  const [detailData, setDetailData] = useState<{
    permohonan: PermohonanPenggantianItem;
    riwayat_penugasan: PenugasanSummary[];
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);

  const fetchItems = useCallback(async () => {
    try {
      setLoading(true);
      setFeedbackError(null);
      const params: Record<string, string> = {};
      if (filterStatus !== 'all') params.status = filterStatus;
      if (searchQuery.trim()) params.search = searchQuery.trim();

      const res = await axios.get('/api/admin/penggantian-pembimbing', { params });
      if (res.data?.status === 'success' && Array.isArray(res.data?.data)) {
        setItems(res.data.data);
      } else {
        setItems([]);
      }
    } catch (err) {
      setFeedbackError(extractAxiosErrorMessage(err, 'Gagal memuat daftar permohonan penggantian pembimbing.'));
    } finally {
      setLoading(false);
    }
  }, [filterStatus, searchQuery]);

  const fetchDosenOptions = useCallback(async () => {
    try {
      const res = await axios.get('/api/admin/pengajuan-dospem/dosen-options');
      if (res.data?.status === 'success' && Array.isArray(res.data?.data)) {
        setDosenOptions(res.data.data);
      }
    } catch {
      // Gunakan fallback dosen dari SK bila opsi gagal dimuat
    }
  }, []);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  useEffect(() => {
    fetchDosenOptions();
  }, [fetchDosenOptions]);

  const handleOpenDetail = async (id: number) => {
    try {
      setDetailLoading(true);
      setFeedbackError(null);
      const res = await axios.get(`/api/admin/penggantian-pembimbing/${id}`);
      if (res.data?.status === 'success' && res.data?.data) {
        setDetailData(res.data.data);
      }
    } catch (err) {
      setFeedbackError(extractAxiosErrorMessage(err, 'Gagal memuat detail permohonan.'));
    } finally {
      setDetailLoading(false);
    }
  };

  const handleReviewSubmit = async (keputusan: 'SETUJUI' | 'TOLAK') => {
    if (!reviewTarget) return;
    if (keputusan === 'TOLAK' && !reviewCatatan.trim()) {
      setFeedbackError('Alasan penolakan wajib diisi.');
      return;
    }

    try {
      setReviewBusy(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const res = await axios.patch(`/api/admin/penggantian-pembimbing/${reviewTarget.id}/tinjau`, {
        keputusan,
        catatan_admin: reviewCatatan.trim() || null,
      });

      setFeedbackSuccess(res.data?.message || 'Keputusan peninjauan berhasil disimpan.');
      setReviewTarget(null);
      setReviewCatatan('');
      await fetchItems();
    } catch (err) {
      setFeedbackError(extractAxiosErrorMessage(err, 'Gagal menyimpan keputusan peninjauan.'));
    } finally {
      setReviewBusy(false);
    }
  };

  const openProcessModal = (item: PermohonanPenggantianItem) => {
    setProcessTarget(item);
    setDosen1Id(
      item.sk_dokumen_pengganti?.dosen_1_usulan_id
        ? String(item.sk_dokumen_pengganti.dosen_1_usulan_id)
        : ''
    );
    setDosen2Id(
      item.sk_dokumen_pengganti?.dosen_2_usulan_id
        ? String(item.sk_dokumen_pengganti.dosen_2_usulan_id)
        : ''
    );
    setProcessCatatan('');
    setFeedbackError(null);
  };

  const handleProcessSubmit = async (
    aksi: 'PROSES' | 'PERLU_PERBAIKAN_SK' | 'TOLAK_PERMOHONAN'
  ) => {
    if (!processTarget) return;

    if ((aksi === 'PERLU_PERBAIKAN_SK' || aksi === 'TOLAK_PERMOHONAN') && !processCatatan.trim()) {
      setFeedbackError('Catatan wajib diisi untuk meminta perbaikan SK atau menolak permohonan.');
      return;
    }

    if (aksi === 'PROSES') {
      if (!dosen1Id || !dosen2Id) {
        setFeedbackError('Kedua posisi pembimbing (Pembimbing 1 dan 2) wajib divalidasi.');
        return;
      }
      if (dosen1Id === dosen2Id) {
        setFeedbackError('Pembimbing 1 dan Pembimbing 2 harus berbeda.');
        return;
      }
    }

    try {
      setProcessBusy(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);

      const payload: Record<string, unknown> = {
        aksi,
        catatan_admin: processCatatan.trim() || null,
      };
      if (aksi === 'PROSES') {
        payload.dosen_1_id = Number(dosen1Id);
        payload.dosen_2_id = Number(dosen2Id);
      }

      const res = await axios.post(`/api/admin/penggantian-pembimbing/${processTarget.id}/proses`, payload);
      setFeedbackSuccess(res.data?.message || 'Penggantian pembimbing berhasil diproses.');
      setProcessTarget(null);
      setProcessCatatan('');
      await fetchItems();
    } catch (err) {
      setFeedbackError(extractAxiosErrorMessage(err, 'Gagal memproses penggantian pembimbing.'));
    } finally {
      setProcessBusy(false);
    }
  };

  const handleDownloadSk = async (item: PermohonanPenggantianItem) => {
    try {
      const res = await axios.get(`/api/admin/penggantian-pembimbing/${item.id}/download-sk`, {
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `SK_Pengganti_${item.sk_dokumen_pengganti?.nomor_sk || item.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setFeedbackError(extractAxiosErrorMessage(err, 'Gagal mengunduh berkas SK pengganti.'));
    }
  };

  return (
    <div className="space-y-5">
      {feedbackSuccess && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-semibold">{feedbackSuccess}</span>
          </div>
          <button type="button" onClick={() => setFeedbackSuccess(null)}>
            <X className="w-4 h-4 text-emerald-700" />
          </button>
        </div>
      )}

      {feedbackError && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="font-semibold">{feedbackError}</span>
          </div>
          <button type="button" onClick={() => setFeedbackError(null)}>
            <X className="w-4 h-4 text-rose-700" />
          </button>
        </div>
      )}

      <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row gap-3 justify-between">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama mahasiswa, NIM, atau judul skripsi..."
              className="w-full pl-10 pr-4 py-2 text-xs border border-slate-200 rounded-2xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          <div className="flex items-center gap-2">
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-2xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">Semua Status</option>
              <option value="MENUNGGU_PERSETUJUAN">Menunggu Persetujuan</option>
              <option value="DISETUJUI_UNGGAH_SK">Diizinkan Unggah SK</option>
              <option value="MENUNGGU_VALIDASI_SK">Menunggu Validasi SK</option>
              <option value="SELESAI">Selesai</option>
              <option value="DITOLAK">Ditolak</option>
            </select>
            <button
              type="button"
              onClick={fetchItems}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-2xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Segarkan
            </button>
          </div>
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
            Memuat permohonan penggantian pembimbing...
          </div>
        ) : items.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            Belum ada permohonan penggantian pembimbing pada filter saat ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-3 px-3">Mahasiswa</th>
                  <th className="py-3 px-3">Judul & Alasan</th>
                  <th className="py-3 px-3">SK Pengganti</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => {
                  const meta = PERMOHONAN_STATUS_META[item.status];
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-3 align-top">
                        <p className="font-bold text-slate-800">{item.mahasiswa?.nama_mahasiswa || '-'}</p>
                        <p className="text-[11px] text-slate-500 font-mono">{item.mahasiswa?.NIM || '-'}</p>
                      </td>
                      <td className="py-3 px-3 align-top max-w-xs">
                        <p className="font-semibold text-slate-700 line-clamp-1">{item.skripsi?.judul || '-'}</p>
                        <p className="text-[11px] text-slate-500 line-clamp-2 mt-0.5">{item.alasan_mahasiswa}</p>
                      </td>
                      <td className="py-3 px-3 align-top">
                        {item.sk_dokumen_pengganti ? (
                          <div className="space-y-0.5">
                            <p className="font-semibold text-slate-800">
                              {item.sk_dokumen_pengganti.nomor_sk}
                            </p>
                            <p className="text-[10px] text-slate-500">
                              P1: {item.sk_dokumen_pengganti.dosen1_usulan?.nama_dosen || '-'}
                            </p>
                            <p className="text-[10px] text-slate-500">
                              P2: {item.sk_dokumen_pengganti.dosen2_usulan?.nama_dosen || '-'}
                            </p>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400 italic">Belum diunggah</span>
                        )}
                      </td>
                      <td className="py-3 px-3 align-top">
                        <span className={`inline-block px-2.5 py-1 rounded-full text-[10px] font-bold border ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-top text-right">
                        <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                          <button
                            type="button"
                            onClick={() => handleOpenDetail(item.id)}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1"
                          >
                            <Eye className="w-3 h-3" /> Detail
                          </button>

                          {item.sk_dokumen_pengganti && (
                            <button
                              type="button"
                              onClick={() => handleDownloadSk(item)}
                              className="px-2.5 py-1 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1"
                            >
                              <Download className="w-3 h-3" /> Unduh SK
                            </button>
                          )}

                          {item.status === 'MENUNGGU_PERSETUJUAN' && (
                            <button
                              type="button"
                              onClick={() => {
                                setReviewTarget(item);
                                setReviewCatatan('');
                                setFeedbackError(null);
                              }}
                              className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold"
                            >
                              Tinjau Permohonan
                            </button>
                          )}

                          {item.status === 'MENUNGGU_VALIDASI_SK' && (
                            <button
                              type="button"
                              onClick={() => openProcessModal(item)}
                              className="px-3 py-1 rounded-lg bg-[#15803D] hover:bg-emerald-800 text-white text-[11px] font-bold inline-flex items-center gap-1"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" /> Validasi & Proses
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

      {/* Modal Tinjau Permohonan (Langkah 2 & 3) */}
      {reviewTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-xl border border-slate-100">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Tinjau Permohonan Penggantian #{reviewTarget.id}
              </h3>
              <button type="button" onClick={() => setReviewTarget(null)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-1">
              <p><strong>Mahasiswa:</strong> {reviewTarget.mahasiswa?.nama_mahasiswa} ({reviewTarget.mahasiswa?.NIM})</p>
              <p><strong>Alasan:</strong> {reviewTarget.alasan_mahasiswa}</p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Catatan Admin (wajib jika menolak permohonan)
              </label>
              <textarea
                rows={3}
                value={reviewCatatan}
                onChange={(e) => setReviewCatatan(e.target.value)}
                placeholder="Catatan persetujuan atau alasan penolakan..."
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={reviewBusy}
                onClick={() => handleReviewSubmit('TOLAK')}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5" /> Tolak Permohonan
              </button>
              <button
                type="button"
                disabled={reviewBusy}
                onClick={() => handleReviewSubmit('SETUJUI')}
                className="px-4 py-2 rounded-xl bg-[#15803D] hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {reviewBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Setujui & Buka Akses Unggah SK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Validasi & Proses Penggantian (Langkah 5) */}
      {processTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 space-y-4 shadow-xl border border-slate-100">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Validasi & Proses Penggantian #{processTarget.id}
              </h3>
              <button type="button" onClick={() => setProcessTarget(null)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
              <p>
                <strong>SK Pengganti:</strong>{' '}
                {processTarget.sk_dokumen_pengganti?.nomor_sk || '-'} (Tanggal:{' '}
                {formatTanggalIndonesia(processTarget.sk_dokumen_pengganti?.tanggal_sk)})
              </p>
              <p>
                <strong>SK Lama (Dasar Penugasan Aktif Saat Ini):</strong>{' '}
                {processTarget.sk_dokumen_lama?.nomor_sk || '-'}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Validasi Pembimbing 1 (Sesuai SK) *
                </label>
                <select
                  value={dosen1Id}
                  onChange={(e) => setDosen1Id(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                >
                  <option value="">Pilih Pembimbing 1</option>
                  {dosenOptions.map((d) => (
                    <option key={d.id_dosen} value={String(d.id_dosen)}>
                      {d.nama_dosen} ({d.NIDN})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Validasi Pembimbing 2 (Sesuai SK) *
                </label>
                <select
                  value={dosen2Id}
                  onChange={(e) => setDosen2Id(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                >
                  <option value="">Pilih Pembimbing 2</option>
                  {dosenOptions.map((d) => (
                    <option key={d.id_dosen} value={String(d.id_dosen)}>
                      {d.nama_dosen} ({d.NIDN})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Catatan Admin (wajib jika meminta perbaikan atau menolak)
              </label>
              <textarea
                rows={2}
                value={processCatatan}
                onChange={(e) => setProcessCatatan(e.target.value)}
                placeholder="Catatan validasi SK pengganti..."
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={processBusy}
                onClick={() => handleProcessSubmit('PERLU_PERBAIKAN_SK')}
                className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold disabled:opacity-50"
              >
                Minta Perbaikan SK
              </button>
              <button
                type="button"
                disabled={processBusy}
                onClick={() => handleProcessSubmit('TOLAK_PERMOHONAN')}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
              >
                Tolak
              </button>
              <button
                type="button"
                disabled={processBusy}
                onClick={() => handleProcessSubmit('PROSES')}
                className="px-4 py-2 rounded-xl bg-[#15803D] hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {processBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                Validasi & Proses Penggantian
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Detail & Riwayat Silsilah */}
      {(detailData || detailLoading) && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 space-y-4 shadow-xl border border-slate-100 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Detail Permohonan & Silsilah Penugasan
              </h3>
              <button type="button" onClick={() => setDetailData(null)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            {detailLoading ? (
              <div className="py-8 flex justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
              </div>
            ) : detailData ? (
              <div className="space-y-4 text-xs">
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                  <p><strong>Mahasiswa:</strong> {detailData.permohonan.mahasiswa?.nama_mahasiswa}</p>
                  <p><strong>Skripsi:</strong> {detailData.permohonan.skripsi?.judul}</p>
                  <p><strong>SK Lama:</strong> {detailData.permohonan.sk_dokumen_lama?.nomor_sk || '-'}</p>
                  <p><strong>SK Pengganti:</strong> {detailData.permohonan.sk_dokumen_pengganti?.nomor_sk || '-'}</p>
                </div>

                <div className="space-y-2">
                  <p className="font-bold text-slate-700">Riwayat Penugasan Pembimbing Skripsi:</p>
                  {detailData.riwayat_penugasan.map((p) => (
                    <div key={p.id} className="p-3 rounded-xl border border-slate-200 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold">
                          #{p.id} · Pembimbing {p.pembimbing_ke}: {p.dosen?.nama_dosen || '-'}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                          {p.status_penugasan}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        SK Rujukan: {p.sk_dokumen?.nomor_sk || '-'}
                        {p.digantikan_oleh_id ? ` · Digantikan oleh Penugasan #${p.digantikan_oleh_id}` : ''}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

