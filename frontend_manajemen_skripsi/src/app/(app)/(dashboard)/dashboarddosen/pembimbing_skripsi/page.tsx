"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  ClipboardList,
  Loader2,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import axios from "@/lib/axios";
import { fetchRooms, getDeviceStatus } from "@/lib/bchat/api/bchat-api-client";
import { resolveActiveLocalDeviceForUser } from "@/lib/bchat/device/bchat-device-registration";
import {
  runGuardedRoomDiscovery,
  runInitialGateCheckFlow,
} from "@/lib/bchat/device/bchat-onboarding-gate";
import { reconcileDeviceKeyPackages } from "@/lib/bchat/keypackage/bchat-keypackage-service";
import type { BchatRoomSummary } from "@/lib/bchat/api/bchat-api-types";
import {
  PENDAFTARAN_STATUS_META,
  extractSemproApiErrorMessage,
  formatTanggalIndonesia,
  type DosenJadwalSidangData,
} from "@/components/sempro/sempro-types";
import { DosenScheduleCardList } from "@/components/sempro/DosenScheduleCardList";

type PartnerWithStudentIdentity = BchatRoomSummary["partner"] & {
  user_id?: number | null;
  mahasiswa_id?: number | null;
  nim?: string | null;
};

export type ProposalRoomSummary = Omit<BchatRoomSummary, "partner"> & {
  partner: PartnerWithStudentIdentity;
};

export interface StudentIdentityTarget {
  user_id?: number | null;
  id_mahasiswa?: number | null;
  mahasiswa_id?: number | null;
  nim?: string | null;
  NIM?: string | null;
}

function matchProposalRoomForStudent(
  rooms: ProposalRoomSummary[],
  student: StudentIdentityTarget | null | undefined,
  targetTahap?: string | null
): ProposalRoomSummary | undefined {
  if (!student || rooms.length === 0) return undefined;

  const normalizedTahap =
    typeof targetTahap === "string" && targetTahap.trim().length > 0
      ? targetTahap.trim().toLowerCase()
      : null;

  const matchesForStudent = rooms.filter((room) => {
    const partner = room.partner;
    if (!partner || partner.role !== "mahasiswa") {
      return false;
    }

    const targetUserId =
      typeof student.user_id === "number" && Number.isInteger(student.user_id) && student.user_id > 0
        ? student.user_id
        : null;
    const rawMahasiswaId = student.id_mahasiswa ?? student.mahasiswa_id;
    const targetMahasiswaId =
      typeof rawMahasiswaId === "number" && Number.isInteger(rawMahasiswaId) && rawMahasiswaId > 0
        ? rawMahasiswaId
        : null;
    const rawNim = student.nim ?? student.NIM;
    const targetNim = typeof rawNim === "string" && rawNim.trim().length > 0 ? rawNim.trim() : null;

    if (targetUserId === null && targetMahasiswaId === null && targetNim === null) {
      return false;
    }

    const partnerUserId =
      typeof partner.user_id === "number" && Number.isInteger(partner.user_id) && partner.user_id > 0
        ? partner.user_id
        : null;
    const partnerMahasiswaId =
      typeof partner.mahasiswa_id === "number" && Number.isInteger(partner.mahasiswa_id) && partner.mahasiswa_id > 0
        ? partner.mahasiswa_id
        : null;
    const partnerNim =
      typeof partner.nim === "string" && partner.nim.trim().length > 0 ? partner.nim.trim() : null;

    if (targetUserId !== null && partnerUserId !== targetUserId) return false;
    if (targetMahasiswaId !== null && partnerMahasiswaId !== targetMahasiswaId) return false;
    if (targetNim !== null && partnerNim !== targetNim) return false;

    return (
      (targetUserId !== null && partnerUserId === targetUserId) ||
      (targetMahasiswaId !== null && partnerMahasiswaId === targetMahasiswaId) ||
      (targetNim !== null && partnerNim === targetNim)
    );
  });

  if (matchesForStudent.length === 0) return undefined;

  if (normalizedTahap) {
    const exactStage = matchesForStudent.find(
      (r) => (r.tahap || "").trim().toLowerCase() === normalizedTahap
    );
    if (exactStage) return exactStage;
  }

  return (
    matchesForStudent.find((r) => (r.status || "").toUpperCase() !== "ARCHIVED") ??
    matchesForStudent[0]
  );
}

export default function PembimbingSkripsiPage() {
  const router = useRouter();
  const [proposalRooms, setProposalRooms] = useState<ProposalRoomSummary[]>([]);
  const [jadwalData, setJadwalData] = useState<DosenJadwalSidangData | null>(null);
  const [loadingJadwal, setLoadingJadwal] = useState<boolean>(true);
  const [jadwalError, setJadwalError] = useState<string | null>(null);

  const fetchDosenBimbinganData = useCallback(async () => {
    try {
      setLoadingJadwal(true);
      setJadwalError(null);
      const res = await axios.get("/api/dosen/jadwal-sidang");
      if (res.data?.status === "success" && res.data?.data) {
        setJadwalData(res.data.data as DosenJadwalSidangData);
      } else {
        setJadwalData(null);
      }
    } catch (err) {
      setJadwalError(extractSemproApiErrorMessage(err, "Gagal memuat data mahasiswa bimbingan dan jadwal sidang."));
    } finally {
      setLoadingJadwal(false);
    }
  }, []);

  useEffect(() => {
    void fetchDosenBimbinganData();
  }, [fetchDosenBimbinganData]);

  useEffect(() => {
    let isMounted = true;
    (async () => {
      try {
        const userRes = await axios.get("/api/user").catch(() => null);
        if (!isMounted) return;
        const userId = userRes?.data?.id ?? null;
        if (!userId) {
          setProposalRooms([]);
          return;
        }

        const gateDecision = await runInitialGateCheckFlow({
          getActiveDevices: async () => {
            const statusRes = await getDeviceStatus();
            return Array.isArray(statusRes?.data?.active_devices)
              ? statusRes.data.active_devices
              : statusRes?.data?.active_device
                ? [statusRes.data.active_device]
                : [];
          },
          resolveLocalDeviceUuid: async (backendActiveDeviceUuids) => {
            const localDevice = await resolveActiveLocalDeviceForUser({
              userId,
              backendActiveDeviceUuids,
            });
            return localDevice?.deviceUuid ?? null;
          },
          reconcileKeyPackages: (devUuid) => reconcileDeviceKeyPackages(devUuid),
          isStale: () => !isMounted,
        });

        if (!isMounted || !gateDecision || gateDecision.gate !== "PASSED") {
          if (isMounted) setProposalRooms([]);
          return;
        }

        const discovery = await runGuardedRoomDiscovery({
          gateDecision,
          fetchRooms,
          isStale: () => !isMounted,
        });
        if (!isMounted) return;
        if (discovery.status !== "OK") {
          if (discovery.status === "FAILED") {
            setProposalRooms([]);
          }
          return;
        }

        const all = (discovery.data.data || []) as ProposalRoomSummary[];
        const filtered = all.filter((r) => {
          const stage = (r.tahap || "").trim().toLowerCase();
          return stage === "proposal" || stage === "skripsi";
        });
        setProposalRooms(filtered);
      } catch {
        // Fail-closed: jangan pertahankan daftar ruang basi jika pemeriksaan gagal
        if (isMounted) setProposalRooms([]);
      }
    })();

    return () => {
      isMounted = false;
    };
  }, []);

  const getRoomForStudent = (
    student: StudentIdentityTarget,
    targetTahap?: string | null
  ): ProposalRoomSummary | undefined => {
    return matchProposalRoomForStudent(proposalRooms, student, targetTahap);
  };

  const handleOpenGeneralChat = () => {
    if (proposalRooms.length === 1) {
      router.push(`/dashboarddosen/pembimbing_skripsi/chat?room=${proposalRooms[0].room_uuid}`);
    } else {
      router.push("/dashboarddosen/pembimbing_skripsi/chat");
    }
  };

  const combinedBimbinganSchedules = useMemo(() => {
    if (!jadwalData) return [];
    return [
      ...(jadwalData.sempro_bimbingan ?? []),
      ...(jadwalData.ujian_bimbingan ?? []),
    ];
  }, [jadwalData]);

  const bimbinganAktif = jadwalData?.bimbingan_aktif ?? [];

  return (
    <div className="space-y-6 font-sans text-slate-800">
      <div className="p-6 bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 rounded-3xl text-white shadow-lg flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Bimbingan & Jadwal Sidang Mahasiswa</h1>
          <p className="text-xs text-emerald-100 mt-1">
            Pantau mahasiswa bimbingan aktif, jadwal Seminar Proposal / Ujian Skripsi mereka, dan ruang konsultasi E2EE.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchDosenBimbinganData()}
            disabled={loadingJadwal}
            className="px-3.5 py-2 bg-white/15 hover:bg-white/25 text-white font-semibold text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingJadwal ? "animate-spin" : ""}`} /> Segarkan
          </button>
          <button
            onClick={handleOpenGeneralChat}
            className="px-4 py-2 bg-emerald-800/80 hover:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow-xs border border-emerald-500/40 transition flex items-center gap-2 cursor-pointer"
          >
            <MessageSquare className="w-4 h-4 text-emerald-300" /> Buka Chat Bimbingan E2EE
          </button>
        </div>
      </div>

      {jadwalError && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{jadwalError}</span>
        </div>
      )}

      {/* Card Akses Chat E2EE Dosen */}
      <div className="p-5 bg-gradient-to-br from-emerald-50/80 to-teal-50/50 rounded-3xl border border-emerald-100/80 shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-slate-900 text-sm">Ruang Konsultasi Proposal &amp; Skripsi Mahasiswa (E2EE)</h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                MLS RFC 9420
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-1 max-w-xl leading-relaxed">
              Konsultasi langsung dengan mahasiswa bimbingan proposal maupun skripsi secara privat menggunakan protokol enkripsi MLS end-to-end.
            </p>
          </div>
        </div>

        <button
          onClick={handleOpenGeneralChat}
          className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center gap-2 shrink-0 self-end md:self-center cursor-pointer"
        >
          Buka Ruang Konsultasi <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Jadwal Sempro & Sidang Skripsi Mahasiswa Bimbingan */}
      <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
        <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
          <Calendar className="w-4 h-4 text-emerald-600" /> Jadwal Sempro & Ujian Skripsi Mahasiswa Bimbingan
        </h2>

        {loadingJadwal ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Memuat jadwal sidang mahasiswa bimbingan...
          </div>
        ) : (
          <DosenScheduleCardList
            items={combinedBimbinganSchedules}
            emptyMessage="Belum ada jadwal Seminar Proposal atau Ujian Skripsi untuk mahasiswa bimbingan Anda."
            onPelaksanaanUpdated={() => void fetchDosenBimbinganData()}
          />
        )}
      </div>

      {/* Daftar Mahasiswa Bimbingan Aktif */}
      <div className="bg-white p-6 rounded-3xl border border-slate-100 shadow-sm space-y-4">
        <h2 className="font-bold text-slate-800 text-sm flex items-center gap-2">
          <ClipboardList className="w-4 h-4 text-emerald-600" /> Daftar Mahasiswa Bimbingan Aktif ({bimbinganAktif.length})
        </h2>

        {loadingJadwal ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Memuat daftar mahasiswa bimbingan...
          </div>
        ) : bimbinganAktif.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-2xl bg-slate-50/50">
            Anda belum memiliki mahasiswa bimbingan berstatus AKTIF saat ini.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {bimbinganAktif.map((item) => {
              const mhs = item.mahasiswa;
              const matchedRoom = mhs
                ? getRoomForStudent(
                    {
                      user_id: mhs.user_id,
                      id_mahasiswa: mhs.id_mahasiswa,
                      nim: mhs.NIM,
                    },
                    item.tahap
                  )
                : undefined;
              const semproLatest = item.sempro_terbaru;
              const semproMeta = semproLatest
                ? PENDAFTARAN_STATUS_META[semproLatest.status_pendaftaran]
                : null;

              return (
                <div
                  key={item.penugasan_id}
                  className="py-4 flex flex-col md:flex-row justify-between items-start md:items-center gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-xs text-slate-800">
                        {mhs?.nama_mahasiswa ?? "Mahasiswa"}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        ({mhs?.NIM ?? "NIM tidak tersedia"})
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        Pembimbing {item.pembimbing_ke} ({item.tahap.toUpperCase()})
                      </span>
                    </div>
                    {item.judul && (
                      <p className="text-xs text-slate-600 font-medium line-clamp-2">
                        &ldquo;{item.judul}&rdquo;
                      </p>
                    )}
                    {semproLatest && semproLatest.status_pendaftaran === "TERJADWAL" && (
                      <p className="text-[11px] text-emerald-700 font-semibold">
                        Jadwal Sempro: {formatTanggalIndonesia(semproLatest.tanggal_sempro)} •{" "}
                        {semproLatest.waktu_sempro ?? "-"} @ {semproLatest.ruangan ?? "-"}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {semproMeta && (
                      <span
                        className={`px-2.5 py-1 rounded-full border text-[10px] font-bold ${semproMeta.badgeClass}`}
                      >
                        Sempro: {semproMeta.label}
                      </span>
                    )}

                    {matchedRoom ? (
                      <button
                        onClick={() =>
                          router.push(`/dashboarddosen/pembimbing_skripsi/chat?room=${matchedRoom.room_uuid}`)
                        }
                        className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold rounded-xl transition flex items-center gap-1.5 shadow-2xs cursor-pointer"
                        title={`Buka Chat E2EE dengan ${mhs?.nama_mahasiswa ?? "Mahasiswa"}`}
                      >
                        <MessageSquare className="w-3.5 h-3.5" /> Chat E2EE
                      </button>
                    ) : (
                      <span
                        className="px-2.5 py-1.5 rounded-xl text-[10px] font-medium bg-slate-100 text-slate-500 border border-slate-200/80 cursor-default"
                        title="Ruang chat belum aktif atau belum tersinkronisasi untuk penugasan ini"
                      >
                        Chat Belum Aktif
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}