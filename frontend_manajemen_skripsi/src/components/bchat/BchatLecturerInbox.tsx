'use client';

/**
 * Student-Centric Lecturer Chat Inbox (Gate 2B-8F-1B)
 *
 * Menampilkan daftar mahasiswa sebagai kelompok utama dengan subruang Proposal/Skripsi
 * di bawah masing-masing mahasiswa. Seluruh pengelompokan, pemisahan Aktif vs Arsip,
 * search, filter, dan sorting berasal dari pure utility `bchat-student-inbox.ts`.
 *
 * Invarian Keamanan E2EE:
 * - Daftar inbox sepenuhnya pasif berbasis metadata (tanpa worker, tanpa subscription Reverb,
 *   tanpa baca GroupState, tanpa plaintext snippet, dan tanpa unread badge).
 * - Hanya SATU instance <BchatProposalChat /> yang ter-mount (tanpa key={roomUuid});
 *   perpindahan room hanya memperbarui initialRoomUuid dan URL ?room=.
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search,
  RefreshCw,
  Archive,
  MessageSquare,
  ArrowLeft,
  Clock,
  AlertCircle,
  Loader2,
  ShieldCheck,
  UserCheck,
  Filter,
  ArrowUpDown,
} from 'lucide-react';
import { useAuth } from '@/hooks/auth';
import {
  fetchRooms,
  getDeviceStatus,
} from '@/lib/bchat/api/bchat-api-client';
import type {
  BchatRoomSummary,
  BchatActiveDeviceInfo,
} from '@/lib/bchat/api/bchat-api-types';
import { resolveActiveLocalDeviceForUser } from '@/lib/bchat/device/bchat-device-registration';
import {
  buildStudentInboxView,
  isArchivedRoom,
  splitRoomsByArchiveStatus,
  type BchatInboxSortOrder,
  type BchatInboxStageFilter,
  type BchatInboxStatusFilter,
  type BchatInboxTab,
} from '@/lib/bchat/inbox/bchat-student-inbox';
import { BchatDeviceOnboarding } from '@/components/bchat/BchatDeviceOnboarding';
import { BchatDevicePairingGate } from '@/components/bchat/BchatDevicePairingGate';
import { BchatProposalChat } from '@/components/bchat/BchatProposalChat';

export interface BchatLecturerInboxProps {
  initialRoomUuid?: string;
  onBack?: () => void;
}

type InboxOnboardingGate = 'CHECKING' | 'ONBOARDING' | 'PAIRING' | 'PASSED';

function formatActivityLabel(room: BchatRoomSummary): string {
  const raw = room.last_message_at;
  if (!raw) return 'Belum ada pesan';
  try {
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return 'Aktivitas tercatat';
    const now = new Date();
    const isSameDay =
      parsed.getFullYear() === now.getFullYear() &&
      parsed.getMonth() === now.getMonth() &&
      parsed.getDate() === now.getDate();
    if (isSameDay) {
      return parsed.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    }
    return parsed.toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
    });
  } catch {
    return 'Aktivitas tercatat';
  }
}

function getRoomStatusLabel(room: BchatRoomSummary): {
  text: string;
  badgeClass: string;
} {
  if (room.status === 'ARCHIVED_READONLY') {
    return {
      text: 'Arsip (Read-Only)',
      badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
    };
  }
  if (room.status === 'ACTIVE') {
    return {
      text: 'Aktif',
      badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    };
  }
  if (room.status === 'PENDING_WELCOME_ACK') {
    return {
      text: 'Menunggu Handshake',
      badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    };
  }
  return {
    text: room.status,
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
  };
}

export function BchatLecturerInbox({ initialRoomUuid, onBack }: BchatLecturerInboxProps) {
  const router = useRouter();
  const { user } = useAuth({ middleware: 'auth' });

  const normalizedInitialRoom = initialRoomUuid?.trim() || null;

  const [onboardingGate, setOnboardingGate] = useState<InboxOnboardingGate>('CHECKING');
  const [deviceUuid, setDeviceUuid] = useState<string | null>(null);
  const [rooms, setRooms] = useState<BchatRoomSummary[]>([]);
  const [isLoadingRooms, setIsLoadingRooms] = useState<boolean>(true);
  const [roomsError, setRoomsError] = useState<string | null>(null);

  const [selectedRoomUuid, setSelectedRoomUuid] = useState<string | null>(normalizedInitialRoom);
  const [activeTab, setActiveTab] = useState<BchatInboxTab>('ACTIVE');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [stageFilter, setStageFilter] = useState<BchatInboxStageFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<BchatInboxStatusFilter>('ALL');
  const [sortBy, setSortBy] = useState<BchatInboxSortOrder>('LATEST_ACTIVITY');

  // Sinkronkan perubahan ?room= dari router/browser history tanpa remount chat
  useEffect(() => {
    setSelectedRoomUuid(normalizedInitialRoom);
  }, [normalizedInitialRoom]);

  // Jika ?room= merujuk room ARCHIVED_READONLY, arahkan tab sidebar ke Arsip agar konsisten
  useEffect(() => {
    if (!selectedRoomUuid || rooms.length === 0) return;
    const matched = rooms.find(
      (r) => r.room_uuid.toLowerCase() === selectedRoomUuid.toLowerCase()
    );
    if (matched) {
      setActiveTab(isArchivedRoom(matched) ? 'ARCHIVED' : 'ACTIVE');
    }
  }, [selectedRoomUuid, rooms]);

  const loadRoomsMetadata = useCallback(async (activeDevUuid: string) => {
    setIsLoadingRooms(true);
    setRoomsError(null);
    try {
      const res = await fetchRooms(activeDevUuid);
      const supported = (res.data || []).filter((r) => {
        const stage = (r.tahap || '').trim().toLowerCase();
        return stage === 'proposal' || stage === 'skripsi';
      });
      setRooms(supported);
    } catch (err: any) {
      setRoomsError(err?.message || 'Gagal memuat daftar ruang bimbingan.');
    } finally {
      setIsLoadingRooms(false);
    }
  }, []);

  // Lakukan verifikasi perangkat + fetch daftar room tepat 1x setelah user siap
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;

    (async () => {
      setOnboardingGate('CHECKING');
      let activeList: BchatActiveDeviceInfo[] = [];
      let backendAvailable = false;

      try {
        const statusRes = await getDeviceStatus();
        if (cancelled) return;
        activeList =
          statusRes.data.active_devices ??
          (statusRes.data.active_device ? [statusRes.data.active_device] : []);
        backendAvailable = true;
      } catch {
        // Fallback resolusi lokal jika status perangkat sementara tidak terjangkau
      }

      const localDevice = await resolveActiveLocalDeviceForUser({
        userId: user.id,
        backendActiveDeviceUuids: backendAvailable
          ? activeList.map((d) => d.device_uuid)
          : undefined,
      });
      if (cancelled) return;

      if (!localDevice) {
        setOnboardingGate('ONBOARDING');
        setIsLoadingRooms(false);
        return;
      }

      if (backendAvailable) {
        const matched = activeList.find(
          (d) => d.device_uuid.toLowerCase() === localDevice.deviceUuid.toLowerCase()
        );
        if (!matched) {
          setOnboardingGate('ONBOARDING');
          setIsLoadingRooms(false);
          return;
        }
        if (matched.is_trusted === false) {
          setDeviceUuid(localDevice.deviceUuid);
          setOnboardingGate('PAIRING');
          setIsLoadingRooms(false);
          return;
        }
      }

      setDeviceUuid(localDevice.deviceUuid);
      setOnboardingGate('PASSED');
      await loadRoomsMetadata(localDevice.deviceUuid);
    })();

    return () => {
      cancelled = true;
    };
  }, [user?.id, loadRoomsMetadata]);

  const handleSelectRoom = useCallback(
    (roomUuid: string | null) => {
      const normalized = roomUuid?.trim() || null;
      setSelectedRoomUuid(normalized);
      if (normalized) {
        router.push(`/dashboarddosen/pembimbing_skripsi/chat?room=${encodeURIComponent(normalized)}`);
      } else {
        router.push('/dashboarddosen/pembimbing_skripsi/chat');
      }
    },
    [router]
  );

  const archiveSplit = useMemo(() => splitRoomsByArchiveStatus(rooms), [rooms]);

  const studentGroups = useMemo(
    () =>
      buildStudentInboxView(rooms, {
        tab: activeTab,
        stage: stageFilter,
        status: activeTab === 'ARCHIVED' && statusFilter === 'ACTIVE' ? 'ALL' : statusFilter,
        searchQuery,
        sortBy,
      }),
    [rooms, activeTab, stageFilter, statusFilter, searchQuery, sortBy]
  );

  if (onboardingGate === 'CHECKING') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[460px] bg-white rounded-3xl border border-slate-200/80 shadow-xs p-8 text-slate-500 gap-2.5">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
        <p className="text-xs font-medium">Memeriksa kesiapan perangkat E2EE dosen...</p>
      </div>
    );
  }

  if (onboardingGate === 'ONBOARDING') {
    return (
      <BchatDeviceOnboarding
        currentUser={user ? { id: user.id, email: user.email, role: user.role } : null}
        onDeviceReady={(readyDevUuid) => {
          setDeviceUuid(readyDevUuid);
          setOnboardingGate('PASSED');
          loadRoomsMetadata(readyDevUuid);
        }}
        onCancel={onBack}
      />
    );
  }

  if (onboardingGate === 'PAIRING' && deviceUuid) {
    return (
      <BchatDevicePairingGate
        deviceUuid={deviceUuid}
        onPairingApproved={() => {
          setOnboardingGate('PASSED');
          loadRoomsMetadata(deviceUuid);
        }}
        onCancel={onBack}
      />
    );
  }

  const hasAnySelectedRoom = Boolean(selectedRoomUuid);

  return (
    <div className="flex flex-col lg:flex-row gap-4 font-sans text-slate-800">
      {/* PANEL KIRI: STUDENT-CENTRIC INBOX (Desktop selalu tampil; Mobile tampil saat belum memilih room) */}
      <aside
        aria-label="Daftar Mahasiswa Bimbingan"
        className={`${
          hasAnySelectedRoom ? 'hidden lg:flex' : 'flex'
        } flex-col w-full lg:w-[360px] xl:w-[390px] shrink-0 bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden lg:h-[calc(90vh-4rem)] lg:max-h-[850px]`}
      >
        {/* Header Inbox & Tab Aktif / Arsip */}
        <div className="p-4 border-b border-slate-100 space-y-3 shrink-0 bg-slate-50/40">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h1 className="text-sm font-bold text-slate-900">Inbox Bimbingan E2EE</h1>
              <p className="text-[11px] text-slate-500">
                Dikelompokkan per mahasiswa • Proposal & Skripsi
              </p>
            </div>
            <button
              type="button"
              onClick={() => deviceUuid && loadRoomsMetadata(deviceUuid)}
              disabled={isLoadingRooms || !deviceUuid}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50"
              title="Muat ulang daftar ruang bimbingan"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingRooms ? 'animate-spin text-emerald-600' : ''}`} />
              <span className="hidden sm:inline">Segarkan</span>
            </button>
          </div>

          {/* Tabs: Aktif vs Arsip */}
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-2xl">
            <button
              type="button"
              onClick={() => setActiveTab('ACTIVE')}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xl text-xs font-bold transition cursor-pointer ${
                activeTab === 'ACTIVE'
                  ? 'bg-white text-emerald-700 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Aktif</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-slate-100 text-slate-700">
                {archiveSplit.activeRooms.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('ARCHIVED');
                if (statusFilter === 'ACTIVE') {
                  setStatusFilter('ALL');
                }
              }}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xl text-xs font-bold transition cursor-pointer ${
                activeTab === 'ARCHIVED'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Arsip</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-slate-100 text-slate-700">
                {archiveSplit.archivedRooms.length}
              </span>
            </button>
          </div>

          {/* Search Nama / NIM / Judul */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama, NIM, atau judul skripsi..."
              aria-label="Cari nama, NIM, atau judul skripsi"
              className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600 transition"
            />
          </div>

          {/* Filter Tahap, Status & Sort */}
          <div className="grid grid-cols-3 gap-1.5">
            <div className="relative">
              <Filter className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                aria-label="Filter tahap bimbingan"
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value as BchatInboxStageFilter)}
                className="w-full pl-7 pr-2 py-1.5 text-[11px] font-medium bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:border-emerald-600"
              >
                <option value="ALL">Semua Tahap</option>
                <option value="proposal">Proposal</option>
                <option value="skripsi">Skripsi</option>
              </select>
            </div>

            <select
              aria-label="Filter status ruang"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as BchatInboxStatusFilter)}
              className="w-full px-2 py-1.5 text-[11px] font-medium bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:border-emerald-600"
            >
              <option value="ALL">Semua Status</option>
              <option value="ACTION_REQUIRED">Perlu Tindakan</option>
              {activeTab === 'ACTIVE' && <option value="ACTIVE">Aktif</option>}
              <option value="WAITING_HANDSHAKE">Menunggu Handshake</option>
            </select>

            <div className="relative">
              <ArrowUpDown className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                aria-label="Urutkan mahasiswa"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as BchatInboxSortOrder)}
                className="w-full pl-6 pr-2 py-1.5 text-[11px] font-medium bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:border-emerald-600"
              >
                <option value="LATEST_ACTIVITY">Aktivitas Terbaru</option>
                <option value="NAME_ASC">Nama A–Z</option>
              </select>
            </div>
          </div>
        </div>

        {/* Daftar Kelompok Mahasiswa + Subruang */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 min-h-[280px]">
          {isLoadingRooms && rooms.length === 0 ? (
            <div className="p-8 text-center text-slate-400 flex flex-col items-center gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
              <span className="text-xs">Memuat daftar mahasiswa bimbingan...</span>
            </div>
          ) : roomsError ? (
            <div className="p-5 m-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs space-y-2">
              <div className="flex items-center gap-1.5 font-bold">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>Gagal Memuat Daftar Ruang</span>
              </div>
              <p className="text-[11px] leading-relaxed">{roomsError}</p>
              <button
                type="button"
                onClick={() => deviceUuid && loadRoomsMetadata(deviceUuid)}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[11px] font-bold transition cursor-pointer"
              >
                Coba Lagi
              </button>
            </div>
          ) : studentGroups.length === 0 ? (
            <div className="p-8 text-center text-slate-400 space-y-1.5">
              <UserCheck className="w-7 h-7 mx-auto text-slate-300" />
              <p className="text-xs font-semibold text-slate-600">
                {activeTab === 'ARCHIVED'
                  ? 'Tidak ada ruang arsip yang cocok'
                  : 'Tidak ada mahasiswa bimbingan yang cocok'}
              </p>
              <p className="text-[11px] text-slate-400">
                {searchQuery.trim()
                  ? 'Coba ubah kata kunci pencarian atau filter tahap/status.'
                  : activeTab === 'ARCHIVED'
                  ? 'Ruang bimbingan dengan status ARCHIVED_READONLY akan muncul di sini.'
                  : 'Ruang konsultasi aktif akan tampil setelah penugasan disetujui.'}
              </p>
            </div>
          ) : (
            studentGroups.map((group) => (
              <div key={group.studentKey} className="p-3.5 space-y-2.5">
                {/* Header Mahasiswa */}
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-2xs">
                      {group.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="font-bold text-xs text-slate-900 truncate" title={group.name}>
                        {group.name}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-slate-500 mt-0.5">
                        <span>NIM: {group.nim || '-'}</span>
                        {group.prodi && (
                          <>
                            <span>•</span>
                            <span className="truncate max-w-[160px]" title={group.prodi}>
                              {group.prodi}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {group.hasActionRequired && (
                    <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200 shrink-0">
                      Perlu Tindakan
                    </span>
                  )}
                </div>

                {/* Daftar Subruang Proposal / Skripsi Mahasiswa */}
                <div className="space-y-1.5 pl-2 border-l-2 border-slate-100 ml-4">
                  {group.rooms.map((room) => {
                    const isSelected =
                      selectedRoomUuid !== null &&
                      room.room_uuid.toLowerCase() === selectedRoomUuid.toLowerCase();
                    const normalizedStage = (room.tahap || '').trim().toLowerCase();
                    const stageLabel =
                      normalizedStage === 'skripsi'
                        ? 'Skripsi'
                        : normalizedStage === 'proposal'
                        ? 'Proposal'
                        : room.tahap;
                    const statusBadge = getRoomStatusLabel(room);
                    const activityLabel = formatActivityLabel(room);

                    return (
                      <button
                        key={room.room_uuid}
                        type="button"
                        onClick={() => handleSelectRoom(room.room_uuid)}
                        className={`w-full text-left p-2.5 rounded-2xl border transition cursor-pointer space-y-1 ${
                          isSelected
                            ? 'bg-emerald-50/90 border-emerald-300 shadow-2xs'
                            : 'bg-slate-50/60 hover:bg-slate-100/80 border-slate-200/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                normalizedStage === 'skripsi'
                                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                  : 'bg-sky-50 text-sky-700 border-sky-200'
                              }`}
                            >
                              {stageLabel} • P{room.pembimbing_ke}
                            </span>
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${statusBadge.badgeClass}`}
                            >
                              {statusBadge.text}
                            </span>
                            {room.action_hint?.action_required && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                Aksi
                              </span>
                            )}
                          </div>

                          <span className="inline-flex items-center gap-1 text-[10px] text-slate-400 shrink-0">
                            <Clock className="w-2.5 h-2.5" />
                            {activityLabel}
                          </span>
                        </div>

                        <p
                          className="text-[11px] text-slate-600 truncate"
                          title={room.assignment?.judul_skripsi || 'Bimbingan Tugas Akhir'}
                        >
                          {room.assignment?.judul_skripsi || 'Bimbingan Tugas Akhir'}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* PANEL KANAN: SATU INSTANCE CHAT AKTIF (Desktop selalu tampil; Mobile tampil saat room dipilih) */}
      <section
        aria-label="Ruang Konsultasi Aktif"
        className={`${
          hasAnySelectedRoom ? 'flex' : 'hidden lg:flex'
        } flex-1 min-w-0 flex-col space-y-2`}
      >
        {/* Tombol kembali mobile ke daftar mahasiswa */}
        {hasAnySelectedRoom && (
          <div className="lg:hidden flex items-center justify-between">
            <button
              type="button"
              onClick={() => handleSelectRoom(null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold rounded-xl shadow-2xs transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Daftar Mahasiswa
            </button>
            <span className="text-[11px] text-slate-400 font-medium">E2EE MLS</span>
          </div>
        )}

        {/* Empty state desktop bila belum ada ?room= terpilih */}
        {!hasAnySelectedRoom && (
          <div className="flex flex-col items-center justify-center h-[calc(90vh-4rem)] max-h-[850px] bg-white rounded-3xl border border-slate-200/80 shadow-xs p-8 text-center space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600">
              <ShieldCheck className="w-7 h-7" />
            </div>
            <div className="space-y-1 max-w-sm">
              <h2 className="font-bold text-sm text-slate-900">
                Pilih Ruang Bimbingan Mahasiswa
              </h2>
              <p className="text-xs text-slate-500 leading-relaxed">
                Pilih salah satu ruang Proposal atau Skripsi mahasiswa pada panel kiri untuk memulai atau membaca konsultasi terenkripsi E2EE.
              </p>
            </div>
          </div>
        )}

        {/* SATU INSTANCE BchatProposalChat (TANPA key={roomUuid}!) */}
        <div className={hasAnySelectedRoom ? 'flex-1 min-w-0' : 'hidden'}>
          <BchatProposalChat
            initialRoomUuid={selectedRoomUuid ?? undefined}
            embeddedInInbox
            preloadedDeviceUuid={deviceUuid}
            preloadedRooms={rooms}
            hideSwitchRoomButton
            onBack={() => handleSelectRoom(null)}
          />
        </div>
      </section>
    </div>
  );
}

export default BchatLecturerInbox;

