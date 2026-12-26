"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, Calendar, CheckCircle2, FileCheck, Loader2, RefreshCw, Search } from "lucide-react";
import axios from "@/lib/axios";
import {
  extractSemproApiErrorMessage,
  type DosenJadwalSidangData,
  type DosenScheduleItem,
} from "@/components/sempro/sempro-types";
import { DosenScheduleCardList } from "@/components/sempro/DosenScheduleCardList";

export default function PengujiPage() {
  const [data, setData] = useState<DosenJadwalSidangData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [filterJenis, setFilterJenis] = useState<"ALL" | "SEMPRO" | "UJIAN_SKRIPSI">("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const fetchSchedules = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await axios.get("/api/dosen/jadwal-sidang");
      if (res.data?.status === "success" && res.data?.data) {
        setData(res.data.data as DosenJadwalSidangData);
      } else {
        setData(null);
      }
    } catch (err) {
      setError(extractSemproApiErrorMessage(err, "Gagal memuat jadwal tugas penguji."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSchedules();
  }, [fetchSchedules]);

  const combinedExaminerSchedules = useMemo<DosenScheduleItem[]>(() => {
    if (!data) return [];
    const sempro = data.sempro_penguji ?? [];
    const ujian = data.ujian_penguji ?? [];
    const base =
      filterJenis === "SEMPRO"
        ? sempro
        : filterJenis === "UJIAN_SKRIPSI"
        ? ujian
        : [...sempro, ...ujian];

    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;

    return base.filter((item) => {
      const mhsName = (item.mahasiswa?.nama_mahasiswa ?? "").toLowerCase();
      const mhsNim = (item.mahasiswa?.NIM ?? "").toLowerCase();
      const judul = (item.judul_skripsi ?? "").toLowerCase();
      const ruang = (item.ruangan ?? "").toLowerCase();
      return (
        mhsName.includes(q) ||
        mhsNim.includes(q) ||
        judul.includes(q) ||
        ruang.includes(q)
      );
    });
  }, [data, filterJenis, searchQuery]);

  const totalAgenda =
    (data?.sempro_penguji?.length ?? 0) + (data?.ujian_penguji?.length ?? 0);

  return (
    <div className="space-y-6 font-sans text-slate-800">
      <div className="p-6 bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 rounded-3xl text-white shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Jadwal & Tugas Penguji</h1>
          <p className="text-xs text-emerald-100 mt-1">
            Daftar penjadwalan Seminar Proposal dan Ujian Skripsi di mana Anda ditetapkan sebagai Dosen Penguji.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchSchedules()}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-white/15 hover:bg-white/25 text-xs font-semibold text-white transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Segarkan Jadwal
        </button>
      </div>

      {error && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
          <span className="font-medium">{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-[11px] text-slate-400 font-medium">Total Tugas Penguji</p>
            <p className="text-xl font-bold text-slate-800 mt-0.5">{totalAgenda}</p>
          </div>
          <div className="p-2.5 rounded-xl bg-emerald-50 text-emerald-600">
            <Calendar className="w-5 h-5" />
          </div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-[11px] text-slate-400 font-medium">Sempro Terjadwal</p>
            <p className="text-xl font-bold text-slate-800 mt-0.5">
              {data?.ringkasan?.sempro_penguji_terjadwal ?? 0}
            </p>
          </div>
          <div className="p-2.5 rounded-xl bg-teal-50 text-teal-600">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-[11px] text-slate-400 font-medium">Ujian Skripsi</p>
            <p className="text-xl font-bold text-slate-800 mt-0.5">
              {data?.ringkasan?.ujian_penguji_total ?? 0}
            </p>
          </div>
          <div className="p-2.5 rounded-xl bg-indigo-50 text-indigo-600">
            <FileCheck className="w-5 h-5" />
          </div>
        </div>
      </div>

      <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
            <Calendar className="w-4 h-4 text-emerald-600" /> Agenda Penugasan Penguji
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari mahasiswa, NIM, judul, ruang..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <select
              value={filterJenis}
              onChange={(e) => setFilterJenis(e.target.value as "ALL" | "SEMPRO" | "UJIAN_SKRIPSI")}
              className="px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="ALL">Semua Jenis Ujian</option>
              <option value="SEMPRO">Seminar Proposal</option>
              <option value="UJIAN_SKRIPSI">Ujian Skripsi</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Memuat jadwal penugasan penguji...
          </div>
        ) : (
          <DosenScheduleCardList
            items={combinedExaminerSchedules}
            emptyMessage="Belum ada jadwal Seminar Proposal atau Ujian Skripsi dengan Anda sebagai Dosen Penguji."
            onPelaksanaanUpdated={() => void fetchSchedules()}
          />
        )}
      </div>
    </div>
  );
}