"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  Users,
  FileCheck,
  Calendar,
  ArrowUpRight,
  Award,
  Loader2,
} from "lucide-react";
import axios from "@/lib/axios";
import {
  PENDAFTARAN_STATUS_META,
  formatTanggalIndonesia,
  type DosenJadwalSidangData,
} from "@/components/sempro/sempro-types";

export function MainDashboard() {
  const [data, setData] = useState<DosenJadwalSidangData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    axios
      .get("/api/dosen/jadwal-sidang")
      .then((res) => {
        if (active && res.data?.status === "success" && res.data?.data) {
          setData(res.data.data as DosenJadwalSidangData);
        }
      })
      .catch(() => {
        if (active) setData(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const stats = [
    {
      title: "Bimbingan Aktif",
      count: String(data?.ringkasan?.bimbingan_aktif_count ?? 0),
      desc: "Mahasiswa Bimbingan",
      icon: Users,
      color: "bg-emerald-50 text-emerald-600 border border-emerald-100",
    },
    {
      title: "Sempro Diuji",
      count: String(data?.ringkasan?.sempro_penguji_terjadwal ?? 0),
      desc: "Sempro Terjadwal",
      icon: Calendar,
      color: "bg-teal-50 text-teal-600 border border-teal-100",
    },
    {
      title: "Sidang Diuji",
      count: String(data?.ringkasan?.ujian_penguji_total ?? 0),
      desc: "Ujian Skripsi Akhir",
      icon: FileCheck,
      color: "bg-green-50 text-green-600 border border-green-100",
    },
    {
      title: "Sempro Bimbingan",
      count: String(data?.ringkasan?.sempro_bimbingan_terjadwal ?? 0),
      desc: "Bimbingan Terjadwal",
      icon: Award,
      color: "bg-emerald-100/70 text-emerald-700 border border-emerald-200",
    },
  ];

  const mahasiswaBimbingan = (data?.bimbingan_aktif ?? []).slice(0, 5);
  const jadwalPenguji = [
    ...(data?.sempro_penguji ?? []),
    ...(data?.ujian_penguji ?? []),
  ].slice(0, 4);

  return (
    <div className="space-y-6 font-sans text-slate-800">
      {/* WELCOME BANNER DOSEN */}
      <div className="p-6 bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 rounded-3xl text-white shadow-lg shadow-emerald-900/10 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <span className="px-3 py-1 bg-white/25 backdrop-blur-md rounded-full text-[11px] font-semibold uppercase tracking-wider text-emerald-50 border border-white/10">
            Dashboard Dosen
          </span>
          <h1 className="text-2xl font-bold mt-2 tracking-tight">
            Selamat Datang{data?.dosen?.nama_dosen ? `, ${data.dosen.nama_dosen}` : ", Dosen Pembimbing / Penguji"}
          </h1>
          <p className="text-xs text-emerald-100 mt-1 max-w-xl leading-relaxed">
            Pantau daftar mahasiswa bimbingan aktif serta agenda Seminar Proposal dan Ujian Skripsi Anda sebagai pembimbing maupun penguji.
          </p>
        </div>
      </div>

      {/* CARDS STATISTIK DOSEN */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((item, idx) => {
          const Icon = item.icon;
          return (
            <div key={idx} className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm hover:border-emerald-200 transition duration-200 flex items-center justify-between">
              <div>
                <p className="text-xs text-slate-400 font-medium">{item.title}</p>
                <h3 className="text-xl font-bold text-slate-800 mt-1">
                  {loading ? "-" : item.count}
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">{item.desc}</p>
              </div>
              <div className={`p-3 rounded-2xl ${item.color}`}>
                <Icon className="w-6 h-6" />
              </div>
            </div>
          );
        })}
      </div>

      {/* GRID UTAMA DOSEN */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* DAFTAR MAHASISWA BIMBINGAN */}
        <div className="lg:col-span-2 bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="font-bold text-slate-800 text-sm">Daftar Mahasiswa Bimbingan Aktif</h2>
              <p className="text-xs text-slate-400">Status pembimbingan dan jadwal Sempro mahasiswa bimbingan</p>
            </div>
            <Link
              href="/dashboarddosen/pembimbing_skripsi"
              className="text-xs text-emerald-600 hover:text-emerald-700 font-semibold flex items-center gap-0.5 transition"
            >
              Lihat Semua <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {loading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Memuat daftar bimbingan...
            </div>
          ) : mahasiswaBimbingan.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              Belum ada mahasiswa bimbingan aktif yang ditugaskan.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {mahasiswaBimbingan.map((item) => {
                const semproMeta = item.sempro_terbaru
                  ? PENDAFTARAN_STATUS_META[item.sempro_terbaru.status_pendaftaran]
                  : null;
                return (
                  <div key={item.penugasan_id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-emerald-50/30 rounded-xl px-2 transition">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-xs text-slate-800">
                          {item.mahasiswa?.nama_mahasiswa ?? "Mahasiswa"}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          NIM: {item.mahasiswa?.NIM ?? "-"}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 line-clamp-1">{item.judul ?? "-"}</p>
                    </div>
                    <div className="flex items-center justify-between sm:justify-end gap-2 min-w-max">
                      {semproMeta ? (
                        <span className={`px-2.5 py-0.5 rounded-full font-semibold border text-[10px] ${semproMeta.badgeClass}`}>
                          {semproMeta.label}
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 font-semibold border border-emerald-200/50 rounded-full text-[10px]">
                          Pembimbing {item.pembimbing_ke} ({item.tahap})
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* JADWAL TUGAS PENGUJI TERDEKAT */}
        <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="font-bold text-slate-800 text-sm">Jadwal Tugas Penguji</h2>
              <p className="text-xs text-slate-400">Agenda seminar & sidang terdekat</p>
            </div>
            <Link
              href="/dashboarddosen/penguji"
              className="text-xs text-emerald-600 hover:text-emerald-700 font-semibold flex items-center gap-0.5 transition"
            >
              Semua <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {loading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Memuat agenda penguji...
            </div>
          ) : jadwalPenguji.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              Belum ada agenda tugas penguji terdekat.
            </div>
          ) : (
            <div className="space-y-3">
              {jadwalPenguji.map((item, idx) => (
                <Link
                  key={`${item.jenis}-${item.id_sempro ?? item.id_ujian_skripsi ?? idx}`}
                  href="/dashboarddosen/penguji"
                  className="block p-3 bg-slate-50/80 rounded-2xl border border-slate-100 hover:border-emerald-200 space-y-1.5 transition"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold px-2 py-0.5 bg-teal-100 text-teal-800 rounded-md">
                      {item.jenis === "SEMPRO" ? "Sempro" : "Sidang Skripsi"} • {item.peran_saya}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {formatTanggalIndonesia(item.tanggal)}
                    </span>
                  </div>
                  <h4 className="font-semibold text-xs text-slate-800">
                    {item.mahasiswa?.nama_mahasiswa ?? "Mahasiswa"} ({item.mahasiswa?.NIM ?? "-"})
                  </h4>
                  <p className="text-[10px] text-slate-500">
                    {item.ruangan ?? "Ruangan menyusul"}
                    {item.waktu ? ` • Pukul ${item.waktu}` : ""}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}