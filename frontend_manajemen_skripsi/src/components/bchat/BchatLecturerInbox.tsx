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

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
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
import { getDraftRoomMapForUser } from '@/lib/bchat/storage/bchat-local-drafts';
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
import {
  resolveOnDeviceReadyDecision,
  resolveOnPairingApprovedDecision,
  resolveParentEmbeddedInvalidation,
  runGuardedRoomDiscovery,
  runInitialGateCheckFlow,
  runVerifiedInboxRefresh,
  type BchatDeviceReadyMeta,
  type BchatGateDecision,
  type BchatOnboardingGateState,
} from '@/lib/bchat/device/bchat-onboarding-gate';
import {
  reconcileDeviceKeyPackages,
  type DeviceKeyPackageReconciliationSummary,
} from '@/lib/bchat/keypackage/bchat-keypackage-service';

export interface BchatLecturerInboxProps {
  initialRoomUuid?: string;
  onBack?: () => void;
}

type InboxOnboardingGate = BchatOnboardingGateState;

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
  const [gateError, setGateError] = useState<string | null>(null);
  const [deviceUuid, setDeviceUuid] = useState<string | null>(null);
  const [rooms, setRooms] = useState<BchatRoomSummary[]>([]);
  const [isLoadingRooms, setIsLoadingRooms] = useState<boolean>(true);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const isInboxMountedRef = useRef<boolean>(true);
  const onboardingGateRef = useRef<InboxOnboardingGate>(onboardingGate);
  onboardingGateRef.current = onboardingGate;
  const deviceUuidRef = useRef<string | null>(deviceUuid);
  deviceUuidRef.current = deviceUuid;
  const isRefreshInFlightRef = useRef<boolean>(false);
  const gateCheckSeqRef = useRef<number>(0);
  const processedReadyDeviceRef = useRef<string | null>(null);
  const isVerifyingDeviceReadyRef = useRef<boolean>(false);
  const pairingLoopCountRef = useRef<number>(0);
  const pairingApprovedCountRef = useRef<number>(0);
  const keyPackageLoopCountRef = useRef<number>(0);

  useEffect(() => {
    isInboxMountedRef.current = true;
    return () => {
      isInboxMountedRef.current = false;
    };
  }, []);

  const [selectedRoomUuid, setSelectedRoomUuid] = useState<string | null>(normalizedInitialRoom);
  const [activeTab, setActiveTab] = useState<BchatInboxTab>('ACTIVE');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [stageFilter, setStageFilter] = useState<BchatInboxStageFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<BchatInboxStatusFilter>('ALL');
  const [sortBy, setSortBy] = useState<BchatInboxSortOrder>('LATEST_ACTIVITY');
  const [draftRoomMap, setDraftRoomMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!user?.id) return;
    const syncDrafts = () => setDraftRoomMap(getDraftRoomMapForUser(Number(user.id)));
    syncDrafts();
    window.addEventListener('storage', syncDrafts);
    window.addEventListener('bchat-drafts-changed', syncDrafts);
    return () => {
      window.removeEventListener('storage', syncDrafts);
      window.removeEventListener('bchat-drafts-changed', syncDrafts);
    };
  }, [user?.id]);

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

  const loadRoomsMetadata = useCallback(async (gateDecision: BchatGateDecision, checkSeq: number) => {
    setIsLoadingRooms(true);
    setRoomsError(null);
    const discovery = await runGuardedRoomDiscovery({
      gateDecision,
      fetchRooms,
      isStale: () => checkSeq !== gateCheckSeqRef.current,
    });
    if (discovery.status === 'STALE') {
      return;
    }
    if (discovery.status === 'FAILED') {
      // Fail-closed: batalkan readiness PASSED jika room discovery ditolak atau status perangkat berubah
      setRooms([]);
      setDeviceUuid(discovery.failureDecision.deviceUuid);
      setGateError(discovery.failureDecision.errorMessage);
      setOnboardingGate(discovery.failureDecision.gate);
      setRoomsError(discovery.failureDecision.errorMessage || 'Gagal memuat daftar ruang bimbingan.');
      setIsLoadingRooms(false);
      return;
    }

    const supported = (discovery.data.data || []).filter((r) => {
      const stage = (r.tahap || '').trim().toLowerCase();
      return stage === 'proposal' || stage === 'skripsi';
    });
    setRooms(supported);
    setIsLoadingRooms(false);
  }, []);

  // Segarkan / Coba Lagi daftar ruang sambil memverifikasi ulang readiness perangkat + KeyPackage (F-0305-04)
  const handleRefreshRoomsVerified = useCallback(async () => {
    if (
      !user?.id ||
      isRefreshInFlightRef.current ||
      isVerifyingDeviceReadyRef.current
    ) {
      return;
    }

    isRefreshInFlightRef.current = true;
    const checkSeq = ++gateCheckSeqRef.current;
    setIsLoadingRooms(true);
    setRoomsError(null);

    try {
      const refreshResult = await runVerifiedInboxRefresh({
        getActiveDevices: async () => {
          const statusRes = await getDeviceStatus();
          return (
            statusRes.data.active_devices ??
            (statusRes.data.active_device ? [statusRes.data.active_device] : [])
          );
        },
        resolveLocalDeviceUuid: async (backendActiveDeviceUuids) => {
          const localDevice = await resolveActiveLocalDeviceForUser({
            userId: user.id,
            backendActiveDeviceUuids,
          });
          return localDevice?.deviceUuid ?? null;
        },
        reconcileKeyPackages: (devUuid) => reconcileDeviceKeyPackages(devUuid),
        fetchRooms,
        isStale: () =>
          !isInboxMountedRef.current || checkSeq !== gateCheckSeqRef.current,
      });

      if (refreshResult.status === 'STALE') {
        return;
      }

      if (refreshResult.status === 'GATE_FAILED') {
        const failed = refreshResult.gateDecision;
        processedReadyDeviceRef.current = null;
        setRooms([]);
        setSelectedRoomUuid(null);
        setDeviceUuid(
          failed.gate === 'PAIRING' || failed.gate === 'KEY_PACKAGE_REQUIRED'
            ? failed.deviceUuid
            : null
        );
        setGateError(failed.errorMessage);
        setRoomsError(
          failed.errorMessage || 'Verifikasi ulang perangkat E2EE gagal.'
        );
        setOnboardingGate(failed.gate);
        setIsLoadingRooms(false);
        return;
      }

      const supported = (refreshResult.data.data || []).filter((r) => {
        const stage = (r.tahap || '').trim().toLowerCase();
        return stage === 'proposal' || stage === 'skripsi';
      });
      setDeviceUuid(refreshResult.gateDecision.deviceUuid);
      setGateError(null);
      setOnboardingGate('PASSED');
      setRooms(supported);
      setIsLoadingRooms(false);
    } finally {
      isRefreshInFlightRef.current = false;
    }
  }, [user?.id]);

  // Propagasi invalidasi gate dari BchatProposalChat embedded saat device/trust/readiness ditolak backend (F-0305-02)
  const handleEmbeddedGateInvalidated = useCallback(
    (decision: BchatGateDecision, invalidatedFromDeviceUuid?: string | null) => {
      const outcome = resolveParentEmbeddedInvalidation({
        isParentMounted: isInboxMountedRef.current,
        isVerifyingReady: isVerifyingDeviceReadyRef.current,
        currentParentGate: onboardingGateRef.current,
        currentParentDeviceUuid: deviceUuidRef.current,
        invalidatedFromDeviceUuid,
        failureDecision: decision,
      });
      if (!outcome.applied) {
        return;
      }

      gateCheckSeqRef.current += 1;
      processedReadyDeviceRef.current = null;
      setRooms([]);
      setSelectedRoomUuid(null);
      setDeviceUuid(outcome.nextDeviceUuid);
      setGateError(outcome.nextErrorMessage);
      setIsLoadingRooms(false);
      setOnboardingGate(outcome.nextGate);
    },
    []
  );

  // Lakukan verifikasi perangkat + rekonsiliasi KeyPackage + fetch daftar room tepat 1x (fail-closed)
  const runInitialGateCheck = useCallback(async () => {
    if (!user?.id) return;
    const checkSeq = ++gateCheckSeqRef.current;
    setOnboardingGate('CHECKING');
    setGateError(null);
    setRoomsError(null);

    const decision = await runInitialGateCheckFlow({
      getActiveDevices: async () => {
        const statusRes = await getDeviceStatus();
        return (
          statusRes.data.active_devices ??
          (statusRes.data.active_device ? [statusRes.data.active_device] : [])
        );
      },
      resolveLocalDeviceUuid: async (backendActiveDeviceUuids) => {
        const localDevice = await resolveActiveLocalDeviceForUser({
          userId: user.id,
          backendActiveDeviceUuids,
        });
        return localDevice?.deviceUuid ?? null;
      },
      reconcileKeyPackages: (devUuid) => reconcileDeviceKeyPackages(devUuid),
      isStale: () => checkSeq !== gateCheckSeqRef.current,
    });
    if (!decision) return;

    if (decision.gate === 'ERROR') {
      setRooms([]);
      setDeviceUuid(null);
      setGateError(decision.errorMessage);
      setOnboardingGate('ERROR');
      setIsLoadingRooms(false);
      return;
    }

    if (decision.gate === 'ONBOARDING' || decision.gate === 'KEY_PACKAGE_REQUIRED') {
      processedReadyDeviceRef.current = null;
      setRooms([]);
      setDeviceUuid(decision.gate === 'KEY_PACKAGE_REQUIRED' ? decision.deviceUuid : null);
      setGateError(decision.errorMessage);
      setOnboardingGate(decision.gate);
      setIsLoadingRooms(false);
      return;
    }

    if (decision.gate === 'PAIRING') {
      setRooms([]);
      setDeviceUuid(decision.deviceUuid);
      setOnboardingGate('PAIRING');
      setIsLoadingRooms(false);
      return;
    }

    if (decision.gate === 'PASSED' && decision.canLoadRoomsMetadata && decision.deviceUuid) {
      setDeviceUuid(decision.deviceUuid);
      setOnboardingGate('PASSED');
      await loadRoomsMetadata(decision, checkSeq);
    }
  }, [user?.id, loadRoomsMetadata]);

  useEffect(() => {
    void runInitialGateCheck();
    return () => {
      gateCheckSeqRef.current += 1;
    };
  }, [runInitialGateCheck]);

  const handleRetryGateCheck = useCallback(() => {
    pairingLoopCountRef.current = 0;
    pairingApprovedCountRef.current = 0;
    keyPackageLoopCountRef.current = 0;
    processedReadyDeviceRef.current = null;
    void runInitialGateCheck();
  }, [runInitialGateCheck]);

  const handleOnboardingDeviceReady = useCallback(
    async (readyDevUuid: string, meta?: BchatDeviceReadyMeta) => {
      if (isVerifyingDeviceReadyRef.current) {
        return;
      }
      const normalizedReady = readyDevUuid.trim().toLowerCase();
      if (normalizedReady && processedReadyDeviceRef.current === normalizedReady) {
        return;
      }

      isVerifyingDeviceReadyRef.current = true;
      const checkSeq = ++gateCheckSeqRef.current;
      setOnboardingGate('CHECKING');
      setGateError(null);

      try {
        let activeList: BchatActiveDeviceInfo[] = [];
        let backendAvailable = false;
        try {
          const statusRes = await getDeviceStatus();
          if (checkSeq !== gateCheckSeqRef.current) return;
          activeList =
            statusRes.data.active_devices ??
            (statusRes.data.active_device ? [statusRes.data.active_device] : []);
          backendAvailable = true;
        } catch {
          backendAvailable = false;
        }

        let reconciliation: DeviceKeyPackageReconciliationSummary | null = null;
        let reconciliationError: string | null = null;
        let localStorageAvailable = true;
        const matchedActive = activeList.find(
          (d) =>
            d.device_uuid.trim().toLowerCase() === normalizedReady &&
            typeof d.status === 'string' &&
            d.status.trim().toUpperCase() === 'ACTIVE'
        );

        if (backendAvailable && matchedActive?.is_trusted === true && meta?.isTrusted === true) {
          try {
            reconciliation = await reconcileDeviceKeyPackages(matchedActive.device_uuid.trim() || readyDevUuid);
          } catch (err) {
            localStorageAvailable = false;
            reconciliationError =
              err instanceof Error
                ? `Gagal memverifikasi kesiapan KeyPackage perangkat: ${err.message}`
                : 'Gagal memverifikasi kesiapan KeyPackage perangkat.';
          }
          if (checkSeq !== gateCheckSeqRef.current) return;
        }

        const decision = resolveOnDeviceReadyDecision({
          backendAvailable,
          readyDeviceUuid: readyDevUuid,
          meta,
          activeDevices: activeList,
          localStorageAvailable,
          keyPackageReconciliation: reconciliation,
          keyPackageReconciliationError: reconciliationError,
          requireKeyPackageReady: true,
          alreadyProcessedDeviceUuid: processedReadyDeviceRef.current,
          pairingLoopCount: pairingLoopCountRef.current,
          keyPackageLoopCount: keyPackageLoopCountRef.current,
        });

        if (decision.ignored) {
          return;
        }
        if (decision.shouldIncrementPairingLoop) {
          pairingLoopCountRef.current += 1;
        }
        if (decision.shouldIncrementKeyPackageLoop) {
          keyPackageLoopCountRef.current += 1;
        }

        if (decision.gate === 'ERROR') {
          processedReadyDeviceRef.current = null;
          setRooms([]);
          setDeviceUuid(null);
          setGateError(decision.errorMessage);
          setOnboardingGate('ERROR');
          setIsLoadingRooms(false);
          return;
        }

        if (decision.gate === 'ONBOARDING' || decision.gate === 'KEY_PACKAGE_REQUIRED') {
          processedReadyDeviceRef.current = null;
          setRooms([]);
          setDeviceUuid(decision.gate === 'KEY_PACKAGE_REQUIRED' ? decision.deviceUuid : null);
          setGateError(decision.errorMessage);
          setOnboardingGate(decision.gate);
          setIsLoadingRooms(false);
          return;
        }

        if (decision.gate === 'PAIRING') {
          processedReadyDeviceRef.current = normalizedReady || null;
          setRooms([]);
          setDeviceUuid(decision.deviceUuid);
          setOnboardingGate('PAIRING');
          setIsLoadingRooms(false);
          return;
        }

        if (decision.gate === 'PASSED' && decision.canLoadRoomsMetadata && decision.deviceUuid) {
          processedReadyDeviceRef.current = normalizedReady || null;
          setDeviceUuid(decision.deviceUuid);
          setOnboardingGate('PASSED');
          await loadRoomsMetadata(decision, checkSeq);
        }
      } finally {
        isVerifyingDeviceReadyRef.current = false;
      }
    },
    [loadRoomsMetadata]
  );

  const handlePairingApproved = useCallback(() => {
    const decision = resolveOnPairingApprovedDecision({
      deviceUuid,
      pairingApprovedCount: pairingApprovedCountRef.current,
    });
    if (decision.gate === 'ERROR') {
      setGateError(decision.errorMessage);
      setOnboardingGate('ERROR');
      setIsLoadingRooms(false);
      return;
    }
    pairingApprovedCountRef.current += 1;
    processedReadyDeviceRef.current = null;
    setGateError(null);
    setOnboardingGate(decision.gate);
  }, [deviceUuid]);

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

  if (onboardingGate === 'ERROR') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[460px] bg-white rounded-3xl border border-rose-200/80 shadow-xs p-8 text-center gap-4">
        <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-100 flex items-center justify-center text-rose-600">
          <AlertCircle className="w-6 h-6" />
        </div>
        <div className="space-y-1 max-w-md">
          <h3 className="text-sm font-bold text-slate-800">Verifikasi Perangkat E2EE Tertahan</h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            {gateError || 'Gagal memverifikasi kepercayaan perangkat dosen dengan server.'}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {onBack && (
            <button
              onClick={onBack}
              className="px-4 py-2 border border-slate-200 text-slate-700 hover:bg-slate-50 rounded-xl text-xs font-semibold transition cursor-pointer"
            >
              Kembali
            </button>
          )}
          <button
            onClick={handleRetryGateCheck}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Coba Lagi
          </button>
        </div>
      </div>
    );
  }

  if (onboardingGate === 'ONBOARDING' || onboardingGate === 'KEY_PACKAGE_REQUIRED') {
    return (
      <BchatDeviceOnboarding
        currentUser={user ? { id: user.id, email: user.email, role: user.role } : null}
        initialPurpose={onboardingGate === 'KEY_PACKAGE_REQUIRED' ? 'keypackage' : 'onboarding'}
        onDeviceReady={(readyDevUuid, meta) => {
          void handleOnboardingDeviceReady(readyDevUuid, meta);
        }}
        onCancel={onBack}
      />
    );
  }

  if (onboardingGate === 'PAIRING' && deviceUuid) {
    return (
      <BchatDevicePairingGate
        deviceUuid={deviceUuid}
        onPairingApproved={handlePairingApproved}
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
              onClick={() => void handleRefreshRoomsVerified()}
              disabled={isLoadingRooms}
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
                onClick={() => void handleRefreshRoomsVerified()}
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
                    const hasDraft = Boolean(draftRoomMap[room.room_uuid.toLowerCase()]);
                    const unreadCount = typeof room.unread_count === 'number' ? room.unread_count : 0;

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
                            {hasDraft && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                Draf
                              </span>
                            )}
                            {unreadCount > 0 && !isSelected && (
                              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold bg-emerald-600 text-white">
                                {unreadCount > 99 ? '99+' : unreadCount}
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
            preloadedDeviceUuid={onboardingGate === 'PASSED' ? deviceUuid : null}
            preloadedRooms={onboardingGate === 'PASSED' ? rooms : []}
            hideSwitchRoomButton
            onEmbeddedGateInvalidated={handleEmbeddedGateInvalidated}
            onBack={() => handleSelectRoom(null)}
          />
        </div>
      </section>
    </div>
  );
}

export default BchatLecturerInbox;

