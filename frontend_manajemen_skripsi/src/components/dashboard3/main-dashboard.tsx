"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import {
  GraduationCap,
  Clock,
  CheckCircle2,
  BookOpen,
  UserCheck,
  Loader2,
  ShieldCheck,
  RotateCcw,
  XCircle,
  Calendar,
  MapPin,
  ArrowUpRight,
} from "lucide-react";
import axios from "@/lib/axios";
import { AxiosError } from "axios";
import {
  formatTanggalIndonesia,
  type MahasiswaSemproStatusData,
  type SemproItem,
} from "@/components/sempro/sempro-types";

interface DosenPAInfo {
  id_dosen?: number;
  nama_dosen?: string;
  NIDN?: string;
  user_id?: number;
}

interface StatusConfig {
  label: string;
  badgeClass: string;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
  desc: string;
}

function getStatusJudulConfig(status: string, loading: boolean): StatusConfig {
  if (loading) {
    return {
      label: "Memuat...",
      badgeClass: "bg-slate-100 text-slate-500 border border-slate-200",
      icon: Loader2,
      color: "bg-slate-50 text-slate-500 border border-slate-200",
      desc: "Memeriksa status usulan...",
    };
  }

  switch (status) {
    // Persetujuan Final
    case "Disetujui Kaprodi":
      return {
        label: "Disetujui Final",
        badgeClass: "bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold",
        icon: ShieldCheck,
        color: "bg-emerald-50 text-emerald-600 border border-emerald-200",
        desc: "Disahkan Final oleh Kaprodi",
      };

    // Antrean Kaprodi
    case "Menunggu Persetujuan Kaprodi":
      return {
        label: "Menunggu Kaprodi",
        badgeClass: "bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold",
        icon: Clock,
        color: "bg-indigo-50 text-indigo-600 border border-indigo-200",
        desc: "Lolos PA, antrean Kaprodi",
      };

    // Antrean Dosen PA
    case "Menunggu Verifikasi Dosen PA":
      return {
        label: "Menunggu Dosen PA",
        badgeClass: "bg-sky-100 text-sky-800 border border-sky-200 font-medium",
        icon: Clock,
        color: "bg-sky-50 text-sky-600 border border-sky-200",
        desc: "Menunggu verifikasi Dosen PA",
      };

    // Revisi
    case "Revisi Dosen PA":
      return {
        label: "Perlu Revisi (PA)",
        badgeClass: "bg-amber-100 text-amber-800 border border-amber-200 font-medium",
        icon: RotateCcw,
        color: "bg-amber-50 text-amber-600 border border-amber-200",
        desc: "Catatan perbaikan Dosen PA",
      };
    case "Revisi Kaprodi":
      return {
        label: "Perlu Revisi (Kaprodi)",
        badgeClass: "bg-amber-100 text-amber-800 border border-amber-200 font-medium",
        icon: RotateCcw,
        color: "bg-amber-50 text-amber-600 border border-amber-200",
        desc: "Catatan perbaikan Kaprodi",
      };
    case "Revisi": // legacy
      return {
        label: "Perlu Revisi (Legacy)",
        badgeClass: "bg-amber-100/80 text-amber-800 border border-amber-200/60 font-medium",
        icon: RotateCcw,
        color: "bg-amber-50 text-amber-600 border border-amber-200",
        desc: "Perlu perbaikan berkas",
      };

    // Penolakan
    case "Ditolak Dosen PA":
      return {
        label: "Ditolak Dosen PA",
        badgeClass: "bg-rose-100 text-rose-800 border border-rose-200 font-medium",
        icon: XCircle,
        color: "bg-rose-50 text-rose-600 border border-rose-200",
        desc: "Usulan ditolak oleh Dosen PA",
      };
    case "Ditolak Kaprodi":
      return {
        label: "Ditolak Kaprodi",
        badgeClass: "bg-rose-100 text-rose-800 border border-rose-200 font-medium",
        icon: XCircle,
        color: "bg-rose-50 text-rose-600 border border-rose-200",
        desc: "Usulan ditolak oleh Kaprodi",
      };
    case "Ditolak": // legacy
      return {
        label: "Ditolak (Legacy)",
        badgeClass: "bg-rose-100/80 text-rose-800 border border-rose-200/60 font-medium",
        icon: XCircle,
        color: "bg-rose-50 text-rose-600 border border-rose-200",
        desc: "Usulan ditolak",
      };

    // Status Legacy PA — Dosen PA setuju tapi belum final Kaprodi
    case "Disetujui Dosen PA":
      return {
        label: "Disetujui PA (Legacy)",
        badgeClass: "bg-teal-100 text-teal-800 border border-teal-200 font-medium",
        icon: CheckCircle2,
        color: "bg-teal-50 text-teal-600 border border-teal-200",
        desc: "Diverifikasi PA, belum final Kaprodi",
      };

    // Belum mengajukan
    case "Belum Mengajukan":
      return {
        label: "Belum Mengajukan",
        badgeClass: "bg-slate-100 text-slate-600 border border-slate-200 font-medium",
        icon: BookOpen,
        color: "bg-slate-50 text-slate-500 border border-slate-200",
        desc: "Belum ada usulan judul",
      };

    // Fallback status tidak dikenal
    default:
      return {
        label: status || "Belum Mengajukan",
        badgeClass: "bg-slate-100 text-slate-700 border border-slate-200 font-medium",
        icon: BookOpen,
        color: "bg-slate-50 text-slate-600 border border-slate-200",
        desc: "Status pengajuan judul",
      };
  }
}

export function MainDashboard() {
  const [dosenPA, setDosenPA] = useState<DosenPAInfo | null>(null);
  const [statusJudul, setStatusJudul] = useState<string>("Belum Mengajukan");
  const [semproState, setSemproState] = useState<MahasiswaSemproStatusData | null>(null);
  const [loading, setLoading] = useState(true);
  // null = belum selesai load | false = tidak ada PA | true = ada PA
  const [dosenPaStatus, setDosenPaStatus] = useState<"loading" | "found" | "not_found" | "error">("loading");

  useEffect(() => {
    const fetchDashboardData = async () => {
      try {
        setLoading(true);
        setDosenPaStatus("loading");

        const [judulResult, semproResult, profileResult] = await Promise.allSettled([
          axios.get("/api/mahasiswa/pengajuan-judul"),
          axios.get("/api/mahasiswa/sempro"),
          axios.get("/api/mahasiswa/profile"),
        ]);

        // 1. Status pengajuan judul
        if (judulResult.status === "fulfilled") {
          const pengajuanData = judulResult.value.data?.data;
          if (pengajuanData && pengajuanData.length > 0) {
            setStatusJudul(pengajuanData[0].status);
          }
        }

        // 2. Status & jadwal Sempro mahasiswa
        if (semproResult.status === "fulfilled" && semproResult.value.data?.status === "success") {
          setSemproState(semproResult.value.data.data as MahasiswaSemproStatusData);
        }

        // 3. Profil mahasiswa untuk mendapatkan Dosen PA dari relasi DB
        if (profileResult.status === "fulfilled") {
          const profileData = profileResult.value.data;
          const assignedDosen = profileData?.dosen_pa ?? null;

          if (assignedDosen && assignedDosen.nama_dosen) {
            setDosenPA(assignedDosen);
            setDosenPaStatus("found");
          } else {
            setDosenPA(null);
            setDosenPaStatus("not_found");
          }
        } else {
          const err = profileResult.reason as AxiosError;
          if (err?.response?.status !== 401 && err?.response?.status !== 403) {
            console.error("Gagal memuat data dashboard:", err);
          }
          setDosenPaStatus("error");
        }
      } finally {
        setLoading(false);
      }
    };

    fetchDashboardData();
  }, []);

  const statusConfig = getStatusJudulConfig(statusJudul, loading);
  const StatusJudulIcon = statusConfig.icon;

  const latestSempro: SemproItem | null =
    semproState?.sempro_aktif ?? semproState?.riwayat_sempro?.[0] ?? null;

  const getSemproStatCard = () => {
    if (loading) {
      return {
        title: "Jadwal Sempro",
        count: "Memuat...",
        desc: "Memeriksa status Sempro",
        icon: Loader2,
        color: "bg-slate-50 text-slate-500 border border-slate-200",
        href: "/dashboardmahasiswa/sempro",
      };
    }

    if (!latestSempro) {
      return {
        title: "Jadwal Sempro",
        count: semproState?.layak_mendaftar ? "Siap Daftar" : "Belum Daftar",
        desc: semproState?.layak_mendaftar
          ? "Unggah 9 berkas Sempro"
          : "Syarat Sempro belum lengkap",
        icon: Clock,
        color: "bg-teal-50 text-teal-600 border border-teal-100",
        href: "/dashboardmahasiswa/sempro",
      };
    }

    switch (latestSempro.status_pendaftaran) {
      case "TERJADWAL":
        return {
          title: "Jadwal Sempro",
          count: `${formatTanggalIndonesia(latestSempro.tanggal_sempro)}${
            latestSempro.waktu_sempro ? ` • ${latestSempro.waktu_sempro}` : ""
          }`,
          desc: latestSempro.ruangan || "Ruangan belum ditentukan",
          icon: Calendar,
          color: "bg-blue-50 text-blue-600 border border-blue-200",
          href: "/dashboardmahasiswa/sempro",
        };
      case "BERKAS_DISETUJUI":
        return {
          title: "Jadwal Sempro",
          count: "Siap Jadwal",
          desc: "Berkas disetujui, menunggu jadwal",
          icon: CheckCircle2,
          color: "bg-indigo-50 text-indigo-600 border border-indigo-200",
          href: "/dashboardmahasiswa/sempro",
        };
      case "REVISI_BERKAS":
        return {
          title: "Jadwal Sempro",
          count: "Perlu Revisi",
          desc: "Perbaiki berkas persyaratan",
          icon: RotateCcw,
          color: "bg-rose-50 text-rose-600 border border-rose-200",
          href: "/dashboardmahasiswa/sempro",
        };
      case "SELESAI":
        return {
          title: "Jadwal Sempro",
          count:
            latestSempro.status_sempro === "lulus"
              ? `Lulus (${formatTanggalIndonesia(latestSempro.tanggal_sempro)})`
              : "Tidak Lulus",
          desc:
            latestSempro.status_sempro === "lulus"
              ? latestSempro.ruangan || "Seminar Proposal Selesai"
              : "Ajukan pendaftaran ulang Sempro",
          icon: CheckCircle2,
          color:
            latestSempro.status_sempro === "lulus"
              ? "bg-emerald-50 text-emerald-600 border border-emerald-200"
              : "bg-rose-50 text-rose-600 border border-rose-200",
          href: "/dashboardmahasiswa/sempro",
        };
      case "DITOLAK":
        return {
          title: "Jadwal Sempro",
          count: "Ditolak",
          desc: "Lihat catatan Administrator",
          icon: XCircle,
          color: "bg-slate-100 text-slate-600 border border-slate-200",
          href: "/dashboardmahasiswa/sempro",
        };
      default:
        return {
          title: "Jadwal Sempro",
          count: "Menunggu",
          desc: "Verifikasi 9 berkas Sempro",
          icon: Clock,
          color: "bg-amber-50 text-amber-600 border border-amber-200",
          href: "/dashboardmahasiswa/sempro",
        };
    }
  };

  const hasPassedSempro = latestSempro?.status_sempro === "lulus";

  const otherStats = [
    getSemproStatCard(),
    {
      title: "Ujian Sidang",
      count: hasPassedSempro ? "Siap Daftar" : "Belum",
      desc: hasPassedSempro ? "Syarat Sempro Lulus Terpenuhi" : "Syarat Belum Terpenuhi",
      icon: GraduationCap,
      color: "bg-green-50 text-green-600 border border-green-100",
      href: "/dashboardmahasiswa/ujian_skripsi",
    },
    {
      title: "Bimbingan",
      count: "0 x",
      desc: "Total Konsultasi",
      icon: BookOpen,
      color: "bg-emerald-100/70 text-emerald-700 border border-emerald-200",
      href: "/dashboardmahasiswa/bimbingan",
    },
  ];

  const renderDosenPACard = () => {
    if (dosenPaStatus === "loading") {
      return (
        <div className="py-6 flex justify-center text-xs text-slate-400 gap-2 items-center">
          <Loader2 className="w-4 h-4 animate-spin" /> Memuat data dosen...
        </div>
      );
    }

    if (dosenPaStatus === "found" && dosenPA) {
      return (
        <div className="p-3.5 bg-emerald-50/70 rounded-2xl border border-emerald-200/80 space-y-2">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-emerald-600 text-white font-bold rounded-xl flex items-center justify-center text-xs shadow-sm">
              PA
            </div>
            <div>
              <h4 className="font-bold text-xs text-slate-800">
                {dosenPA.nama_dosen || "Dosen Pembimbing"}
              </h4>
              <p className="text-[10px] text-emerald-700 font-medium">
                NIDN: {dosenPA.NIDN || "—"}
              </p>
            </div>
          </div>
          <p className="text-[11px] text-emerald-800 font-medium pt-1 border-t border-emerald-200/60">
            Status: Terhubung &amp; Aktif
          </p>
        </div>
      );
    }

    if (dosenPaStatus === "not_found") {
      return (
        <div className="p-4 bg-amber-50 rounded-2xl border border-amber-200 text-amber-800 text-xs text-center leading-relaxed">
          ⚠️ Dosen Pembimbing Akademik (PA) Anda belum ditetapkan oleh Admin. Silakan hubungi bagian akademik.
        </div>
      );
    }

    // error state — jangan tampilkan pesan PA belum ditetapkan
    return (
      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-slate-500 text-xs text-center">
        Gagal memuat informasi Dosen PA. Coba muat ulang halaman.
      </div>
    );
  };

  return (
    <div className="space-y-6 font-sans text-slate-800">
      {/* WELCOME BANNER MAHASISWA */}
      <div className="p-6 bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 rounded-3xl text-white shadow-lg shadow-emerald-900/10 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <span className="px-3 py-1 bg-white/25 backdrop-blur-md rounded-full text-[11px] font-semibold uppercase tracking-wider text-emerald-50 border border-white/10">
            Dashboard Mahasiswa
          </span>
          <h1 className="text-2xl font-bold mt-2 tracking-tight">Selamat Datang, Mahasiswa</h1>
          <p className="text-xs text-emerald-100 mt-1 max-w-xl leading-relaxed">
            Pantau status pengajuan judul skripsi, jadwal seminar proposal (sempro), dan progres bimbingan Anda di sini.
          </p>
        </div>
      </div>

      {/* CARDS STATISTIK MAHASISWA */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Status Judul dengan Badge Terstandarisasi */}
        <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm hover:border-emerald-200 transition duration-200 flex items-center justify-between">
          <div className="space-y-1">
            <p className="text-xs text-slate-400 font-medium">Status Judul</p>
            <div>
              <span className={`inline-block px-2.5 py-1 text-xs rounded-lg ${statusConfig.badgeClass}`}>
                {statusConfig.label}
              </span>
            </div>
            <p className="text-[11px] text-slate-500">{statusConfig.desc}</p>
          </div>
          <div className={`p-3 rounded-2xl ${statusConfig.color}`}>
            <StatusJudulIcon className="w-6 h-6" />
          </div>
        </div>

        {/* Card 2, 3, 4 */}
        {otherStats.map((item, idx) => {
          const Icon = item.icon;
          return (
            <Link
              key={idx}
              href={item.href}
              className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm hover:border-emerald-200 transition duration-200 flex items-center justify-between"
            >
              <div>
                <p className="text-xs text-slate-400 font-medium">{item.title}</p>
                <h3 className="text-sm font-bold text-slate-800 mt-1 truncate max-w-[165px]">
                  {item.count}
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5 truncate max-w-[175px]">{item.desc}</p>
              </div>
              <div className={`p-3 rounded-2xl ${item.color}`}>
                <Icon className="w-6 h-6" />
              </div>
            </Link>
          );
        })}
      </div>

      {/* RINGKASAN JADWAL SEMINAR PROPOSAL TERJADWAL / SELESAI */}
      {latestSempro &&
        ["TERJADWAL", "SELESAI", "BERKAS_DISETUJUI"].includes(latestSempro.status_pendaftaran) && (
          <div className="bg-white p-5 rounded-3xl border border-emerald-100 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                  Seminar Proposal (#{latestSempro.id_sempro})
                </span>
                {latestSempro.status_pendaftaran === "SELESAI" && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                      latestSempro.status_sempro === "lulus"
                        ? "bg-emerald-600 text-white"
                        : "bg-rose-600 text-white"
                    }`}
                  >
                    {latestSempro.status_sempro.toUpperCase()}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 pt-0.5">
                {latestSempro.tanggal_sempro ? (
                  <span className="font-bold flex items-center gap-1.5 text-slate-900">
                    <Calendar className="w-4 h-4 text-emerald-600" />
                    {formatTanggalIndonesia(latestSempro.tanggal_sempro)} • {latestSempro.waktu_sempro || "-"}
                  </span>
                ) : (
                  <span className="font-medium text-indigo-700">
                    Seluruh berkas disetujui — menunggu penetapan jadwal dan dosen penguji.
                  </span>
                )}
                {latestSempro.ruangan && (
                  <span className="flex items-center gap-1.5 text-slate-600">
                    <MapPin className="w-4 h-4 text-teal-600" />
                    {latestSempro.ruangan}
                  </span>
                )}
              </div>
              {(latestSempro.penguji_sempro ?? []).length > 0 && (
                <p className="text-[11px] text-slate-500">
                  Penguji:{" "}
                  {latestSempro.penguji_sempro
                    ?.map(
                      (p) =>
                        `${p.peran === "penguji 1" ? "Penguji 1" : "Penguji 2"}: ${p.dosen?.nama_dosen ?? "-"}`
                    )
                    .join(" • ")}
                </p>
              )}
            </div>
            <Link
              href="/dashboardmahasiswa/sempro"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0 self-start md:self-center"
            >
              Detail Sempro <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}

      {/* GRID UTAMA MAHASISWA */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* RIWAYAT BIMBINGAN TERBARU */}
        <div className="lg:col-span-2 bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="font-bold text-slate-800 text-sm">Riwayat Bimbingan Skripsi</h2>
              <p className="text-xs text-slate-400">Catatan konsultasi bersama dosen pembimbing</p>
            </div>
          </div>
          <div className="py-8 text-center text-xs text-slate-400">
            Belum ada riwayat bimbingan tercatat.
          </div>
        </div>

        {/* INFORMASI DOSEN PEMBIMBING AKADEMIK (PA) */}
        <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="font-bold text-slate-800 text-sm flex items-center gap-1.5">
              <UserCheck className="w-4 h-4 text-emerald-600" /> Dosen Pembimbing Akademik (PA)
            </h2>
            <p className="text-xs text-slate-400">Dosen penanggung jawab verifikasi judul</p>
          </div>
          <div className="space-y-3">{renderDosenPACard()}</div>
        </div>
      </div>
    </div>
  );
}