'use client';

/**
 * B-CHAT E2EE — Antarmuka Chat Bimbingan Proposal (I-05A)
 *
 * Komponen UI interaktif untuk ruang obrolan privat 1:1 antara Mahasiswa Proposal
 * dan Dosen Pembimbing Proposal dengan perlindungan End-to-End Encryption (E2EE) MLS:
 * - Header identitas mitra (nama, avatar, judul skripsi, status koneksi real-time).
 * - Daftar pesan kronologis dengan bubble terpisah (mahasiswa di kanan, dosen di kiri),
 *   indikator status transmisi (Terkirim, Diterima, Gagal), dan stempel waktu.
 * - Input pesan teks dengan penanganan pintasan Enter / Shift+Enter dan indikator loading.
 * - Persistensi riwayat lokal terenkripsi (AES-256-GCM via KEK) yang bertahan terhadap
 *   navigasi, reload (F5), dan login ulang pada perangkat yang sama.
 * - Bebas dari kebocoran plaintext ke localStorage, sessionStorage, atau backend.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Send,
  Lock,
  ShieldCheck,
  Check,
  CheckCheck,
  AlertCircle,
  Loader2,
  RefreshCw,
  User,
  ArrowDown,
  ArrowRight,
  Info,
  Clock,
  ShieldAlert,
  AlertTriangle,
  Paperclip,
  FileText,
  Download,
  FileCheck,
  FileX,
  X,
  Smartphone,
  History,
} from 'lucide-react';
import { useAuth } from '@/hooks/auth';
import {
  fetchRooms,
  fetchRoomDetail,
  getDeviceStatus,
  fetchPendingCommits,
  BchatApiError,
} from '@/lib/bchat/api/bchat-api-client';
import type {
  BchatRoomSummary,
  BchatRoomDetail,
} from '@/lib/bchat/api/bchat-api-types';
import {
  createBchatWorkerClient,
  type BchatWorkerClient,
  type FencingRpcInput,
} from '@/lib/bchat/bchat-poc-rpc';
import {
  resolveActiveLocalDeviceForUser,
} from '@/lib/bchat/device/bchat-device-registration';
import {
  publishWelcomeHandshakeFlow,
  fetchChallengeAndAckHandshakeFlow,
  initiateNextSessionHandshakeFlow,
  completePendingSessionHandshakeFlow,
  evaluateActiveRoomFoundState,
  shouldPollIncomingHistoryTransfers,
  checkAndInitiateMultiDeviceCommitRelayFlow,
  initiateRemoveDeviceCommitRelayFlow,
  processPendingCommitRelayFlow,
  recoverActiveWelcomeFlow,
  syncSubsequentCommitsFlow,
  BchatHandshakeCoordinatorError,
} from '@/lib/bchat/handshake/bchat-handshake-coordinator';
import type {
  GetRoomOutboxPayload,
  GetRoomOutboxResult,
  OutboxItemSummary,
} from '@/lib/bchat/bchat-poc-types';
import {
  sendApplicationMessageFlow,
  getGroupStateCursor,
  updateGroupStateCursor,
  loadEncryptedHistory,
  resolveActiveSessionCursor,
  isHistoryTombstonePlaintext,
  type DecryptedMessageItem,
  type UnresolvedSequenceDetail,
} from '@/lib/bchat/message/bchat-message-coordinator';
import {
  BchatRealtimeSubscriber,
  mapSubscriptionStateToConnectionStatus,
  shouldRunMessageSyncFallback,
  MESSAGE_SYNC_FALLBACK_INTERVAL_MS,
  type SubscriptionState,
  type BchatRecoveryState,
} from '@/lib/bchat/message/bchat-realtime-listener';
import {
  idbGet,
  idbPut,
} from '@/lib/bchat/storage/bchat-idb-core';
import {
  saveEncryptedHistoryItem,
} from '@/lib/bchat/storage/bchat-encrypted-history';
import {
  BCAT_STORES,
  type TabLeaseRecord,
} from '@/lib/bchat/storage/bchat-idb-schema';
import { BchatDeviceOnboarding } from '@/components/bchat/BchatDeviceOnboarding';
import { BchatDeviceManagementModal } from '@/components/bchat/BchatDeviceManagementModal';
import { BchatDevicePairingGate } from '@/components/bchat/BchatDevicePairingGate';
import { BchatHistoryTransferModal } from '@/components/bchat/BchatHistoryTransferModal';
import {
  fetchPendingHistoryTransfers,
  type BchatHistoryTransferData,
} from '@/lib/bchat/history/bchat-history-transfer-client';
import {
  ATTACHMENT_CANONICAL,
  BchatAttachmentCoordinator,
  parseAttachmentManifest,
  formatAttachmentSize,
  type BchatAttachmentItemManifest,
  type BchatAttachmentManifest,
} from '@/lib/bchat/attachment';

// -----------------------------------------------------------------------------
// ONBOARDING GATE TYPE
// -----------------------------------------------------------------------------

type OnboardingGate = 'PENDING' | 'ONBOARDING' | 'PAIRING' | 'PASSED';

// -----------------------------------------------------------------------------
// KONSTANTA & REGEX
// -----------------------------------------------------------------------------

const CANONICAL_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// -----------------------------------------------------------------------------
// FORMATTER WAKTU
// -----------------------------------------------------------------------------

function formatMessageTime(dateStr?: string | null): string {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

// -----------------------------------------------------------------------------
// KOMPONEN UTAMA BCHAT PROPOSAL CHAT
// -----------------------------------------------------------------------------

export interface BchatProposalChatProps {
  initialRoomUuid?: string;
  onBack?: () => void;
  embeddedInInbox?: boolean;
  preloadedRooms?: BchatRoomSummary[];
  preloadedDeviceUuid?: string | null;
  hideSwitchRoomButton?: boolean;
}

export function BchatProposalChat({
  initialRoomUuid,
  onBack,
  embeddedInInbox = false,
  preloadedRooms,
  preloadedDeviceUuid = null,
  hideSwitchRoomButton = false,
}: BchatProposalChatProps) {
  const router = useRouter();
  const { user } = useAuth({ middleware: 'auth' });
  const userRef = useRef(user);
  userRef.current = user;
  const embeddedInInboxRef = useRef(embeddedInInbox);
  embeddedInInboxRef.current = embeddedInInbox;
  const preloadedRoomsRef = useRef(preloadedRooms);
  preloadedRoomsRef.current = preloadedRooms;
  const preloadedDeviceUuidRef = useRef(preloadedDeviceUuid);
  preloadedDeviceUuidRef.current = preloadedDeviceUuid;

  // Onboarding Gate (jika sudah lulus di Inbox parent, langsung PASSED)
  const [onboardingGate, setOnboardingGate] = useState<OnboardingGate>(
    embeddedInInbox && preloadedDeviceUuid ? 'PASSED' : 'ONBOARDING'
  );

  // State Multi-Room Selection (Proposal & Skripsi)
  const [selectedRoomUuid, setSelectedRoomUuid] = useState<string | null>(initialRoomUuid || null);
  const [availableProposalRooms, setAvailableProposalRooms] = useState<BchatRoomSummary[]>([]);
  const [isSelectingAdvisee, setIsSelectingAdvisee] = useState<boolean>(false);
  const manualRoomSelectRef = useRef<boolean>(false);

  // State Room & Kredensial
  const [deviceUuid, setDeviceUuid] = useState<string | null>(preloadedDeviceUuid || null);
  const [isDeviceModalOpen, setIsDeviceModalOpen] = useState<boolean>(false);
  const [roomSummary, setRoomSummary] = useState<BchatRoomSummary | null>(null);
  const [roomDetail, setRoomDetail] = useState<BchatRoomDetail | null>(null);
  const activeRoomUuidRef = useRef<string | null>(null);
  activeRoomUuidRef.current = roomSummary?.room_uuid ? roomSummary.room_uuid.toLowerCase() : null;

  // State History Transfer E2EE (Tahap 2B)
  const [isHistoryTransferModalOpen, setIsHistoryTransferModalOpen] = useState<boolean>(false);
  const [incomingTransferRequest, setIncomingTransferRequest] = useState<BchatHistoryTransferData | null>(null);

  // State Pesan & Input
  const [messages, setMessages] = useState<DecryptedMessageItem[]>([]);
  const [inputText, setInputText] = useState('');
  const [sendingSessionMap, setSendingSessionMap] = useState<Record<number, boolean>>({});
  const [sendError, setSendError] = useState<string | null>(null);

  // State Lampiran E2EE (Stage 4)
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{
    currentFileIndex: number;
    totalFiles: number;
    percent: number;
    status: string;
  } | null>(null);
  const [downloadStateMap, setDownloadStateMap] = useState<
    Record<
      string,
      {
        status: 'IDLE' | 'DOWNLOADING' | 'VERIFYING' | 'READY' | 'ERROR';
        percent?: number;
        blobUrl?: string;
        error?: string;
      }
    >
  >({});
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);

  // State Koneksi & Status Real-Time
  const [connectionStatus, setConnectionStatus] = useState<
    'INITIALIZING' | 'CONNECTED' | 'RECONNECTING' | 'OFFLINE' | 'ERROR'
  >('INITIALIZING');
  const [statusDetail, setStatusDetail] = useState<string>('Menyiapkan sesi E2EE...');
  const [initError, setInitError] = useState<string | null>(null);
  const [recoveryState, setRecoveryState] = useState<BchatRecoveryState | null>(null);
  const [isRetryingRecovery, setIsRetryingRecovery] = useState<boolean>(false);

  // State Handshake & Polling Otomatis
  const [waitingState, setWaitingState] = useState<{
    type: 'AWAIT_PARTNER_ACK' | 'AWAIT_PARTNER_WELCOME' | 'AWAIT_PARTNER_DEVICE';
    title: string;
    message: string;
  } | null>(null);
  const [isUnrecoverableActiveRoom, setIsUnrecoverableActiveRoom] = useState<boolean>(false);
  const [unrecoverableMode, setUnrecoverableMode] = useState<
    'NONE' | 'HAS_TRANSFER_SOURCE' | 'FIRST_DEVICE_INIT_MAHASISWA' | 'PENDING_WELCOME_RECOVERY'
  >('NONE');
  const [pendingWelcomeRecoveryInfo, setPendingWelcomeRecoveryInfo] = useState<{
    sessionUuid: string;
    generationNumber: number;
    outboxStatus: string;
  } | null>(null);
  const [hasLocalGroupState, setHasLocalGroupState] = useState<boolean>(false);
  const hasLocalGroupStateRef = useRef<boolean>(false);
  const [isRemovedFromGroup, setIsRemovedFromGroup] = useState<boolean>(false);
  const isRemovedFromGroupRef = useRef<boolean>(false);
  const [isTransitioningEpoch, setIsTransitioningEpoch] = useState<boolean>(false);
  const [sessionDivergenceInfo, setSessionDivergenceInfo] = useState<{
    reason: string;
    canInitiateNewSession: boolean;
  } | null>(null);
  const isTransitioningEpochRef = useRef<boolean>(false);
  const commitRelayInProgressRef = useRef<boolean>(false);
  const hasAttemptedRecoveryRef = useRef<boolean>(false);
  const [hasTransferSourceDevices, setHasTransferSourceDevices] = useState<boolean>(false);
  const [isInitiatingSession, setIsInitiatingSession] = useState<boolean>(false);
  const [sessionInitError, setSessionInitError] = useState<string | null>(null);
  const [showNewSessionConfirm, setShowNewSessionConfirm] = useState<boolean>(false);
  const handshakeInProgressRef = useRef<boolean>(false);
  const pollingTimerRef = useRef<NodeJS.Timeout | null>(null);
  const historyTransferPollingTimerRef = useRef<NodeJS.Timeout | null>(null);
  const historyTransferInFlightRef = useRef<boolean>(false);
  const messageSyncFallbackTimerRef = useRef<NodeJS.Timeout | null>(null);
  const messageSyncFallbackInFlightRef = useRef<boolean>(false);

  // Referensi Lifecycle & Scroll
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const workerClientRef = useRef<BchatWorkerClient | null>(null);
  const subscriberRef = useRef<BchatRealtimeSubscriber | null>(null);
  const fencingRef = useRef<FencingRpcInput | null>(null);
  const sessionIdRef = useRef(0);
  const [activeSessionId, setActiveSessionId] = useState(0);
  const isMountedRef = useRef(true);
  const isSending = Boolean(sendingSessionMap[activeSessionId]);

  const scrollToBottom = useCallback((smooth = true) => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({
        behavior: smooth ? 'smooth' : 'auto',
        block: 'end',
      });
    }
  }, []);

  // Deteksi posisi scroll untuk menampilkan tombol floating scroll-down
  const handleScroll = () => {
    if (!scrollContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollContainerRef.current;
    const isNearBottom = scrollHeight - scrollTop - clientHeight < 120;
    setShowScrollBottom(!isNearBottom);
  };

  // Sinkronkan ref status MLS GroupState lokal untuk mencegah stale closure pada subscriber
  useEffect(() => {
    hasLocalGroupStateRef.current = hasLocalGroupState;
  }, [hasLocalGroupState]);

  // Sinkronkan ref status transisi epoch multi-device
  useEffect(() => {
    isTransitioningEpochRef.current = isTransitioningEpoch;
  }, [isTransitioningEpoch]);

  // Test Harness Hook untuk pengujian otomatis (dev / test port 3001)
  useEffect(() => {
    if (typeof window !== 'undefined' && (process.env.NEXT_PUBLIC_IS_TEST_HARNESS === 'true' || window.location.port === '3001')) {
      (window as unknown as Record<string, unknown>).__bchatHarness = {
        saveEncryptedHistoryItem,
        loadEncryptedHistory,
        setMessages,
        getMessages: () => messages,
        deviceUuid,
        roomSummary,
        connectionStatus,
        isUnrecoverableActiveRoom,
        initError,
        openTransferModal: () => setIsHistoryTransferModalOpen(true),
        workerClient: workerClientRef.current,
      };
    }
  }, [messages, deviceUuid, roomSummary, connectionStatus, isUnrecoverableActiveRoom, initError]);

  // ---------------------------------------------------------------------------
  // RESET STATE PRESENTASI PER-ROOM & INISIALISASI PROTOKOL
  // ---------------------------------------------------------------------------

  const revokeComponentBlobUrls = useCallback(() => {
    if (activeBlobUrlsRef.current.size === 0) return;
    const urlsToRevoke = Array.from(activeBlobUrlsRef.current);
    activeBlobUrlsRef.current.clear();
    urlsToRevoke.forEach((url) => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Abaikan error revoke bila URL sudah dilepas oleh browser
      }
    });
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revokeComponentBlobUrls();
    };
  }, [revokeComponentBlobUrls]);

  const resetRoomPresentationState = useCallback(() => {
    setMessages([]);
    setInputText('');
    setSendError(null);
    setPendingFiles([]);
    setAttachmentError(null);
    setUploadProgress(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    revokeComponentBlobUrls();
    setDownloadStateMap({});
    setIsHistoryTransferModalOpen(false);
    setIncomingTransferRequest(null);
    setInitError(null);
    setRecoveryState(null);
    setIsRetryingRecovery(false);
    setWaitingState(null);
    setIsUnrecoverableActiveRoom(false);
    setUnrecoverableMode('NONE');
    setPendingWelcomeRecoveryInfo(null);
    setHasLocalGroupState(false);
    hasLocalGroupStateRef.current = false;
    setIsRemovedFromGroup(false);
    isRemovedFromGroupRef.current = false;
    setIsTransitioningEpoch(false);
    isTransitioningEpochRef.current = false;
    setSessionDivergenceInfo(null);
    setIsInitiatingSession(false);
    setSessionInitError(null);
    setShowNewSessionConfirm(false);
    setShowScrollBottom(false);
    hasAttemptedRecoveryRef.current = false;
    commitRelayInProgressRef.current = false;
    handshakeInProgressRef.current = false;
  }, [revokeComponentBlobUrls]);

  const initializeChatSession = useCallback(async () => {
    const currentUser = userRef.current;
    if (!currentUser) return;

    sessionIdRef.current += 1;
    const currentSessionId = sessionIdRef.current;
    setActiveSessionId(currentSessionId);

    // Bersihkan timer polling & saluran room sebelumnya sebelum memulai sesi baru
    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
    if (messageSyncFallbackTimerRef.current) {
      clearInterval(messageSyncFallbackTimerRef.current);
      messageSyncFallbackTimerRef.current = null;
    }
    if (subscriberRef.current) {
      subscriberRef.current.unsubscribe();
      subscriberRef.current = null;
    }
    if (workerClientRef.current) {
      workerClientRef.current.terminate();
      workerClientRef.current = null;
    }

    setConnectionStatus('INITIALIZING');
    setStatusDetail('Mendeteksi perangkat aktif...');
    resetRoomPresentationState();
    setRoomSummary(null);
    setRoomDetail(null);

    try {
      // Dalam mode embedded Inbox dengan preloadedDeviceUuid yang sudah terverifikasi,
      // hentikan lebih awal bila belum ada room terpilih agar tidak memanggil API/Worker.
      const effectivePreSelectedUuid = selectedRoomUuid?.trim();
      if (embeddedInInboxRef.current && !effectivePreSelectedUuid) {
        if (preloadedDeviceUuidRef.current) {
          setDeviceUuid(preloadedDeviceUuidRef.current);
          setOnboardingGate('PASSED');
        }
        setIsSelectingAdvisee(false);
        setConnectionStatus('CONNECTED');
        setStatusDetail('Pilih ruang bimbingan mahasiswa.');
        return;
      }

      // 1. Ambil status perangkat akun login dari backend & resolusi perangkat lokal terikat user_id
      let activeDevUuid = preloadedDeviceUuidRef.current?.trim() || null;
      let activeList: import('@/lib/bchat/api/bchat-api-types').BchatActiveDeviceInfo[] = [];
      let eligibleSources: import('@/lib/bchat/api/bchat-api-types').BchatActiveDeviceInfo[] = [];

      if (activeDevUuid && embeddedInInboxRef.current) {
        setDeviceUuid(activeDevUuid);
        setOnboardingGate('PASSED');
        try {
          const devStatusRes = await getDeviceStatus();
          if (sessionIdRef.current !== currentSessionId) return;
          activeList =
            devStatusRes.data.active_devices ??
            (devStatusRes.data.active_device ? [devStatusRes.data.active_device] : []);
          eligibleSources = activeList.filter(
            (d) =>
              d.device_uuid.toLowerCase() !== activeDevUuid!.toLowerCase() &&
              d.status === 'ACTIVE' &&
              d.is_trusted === true
          );
          setHasTransferSourceDevices(eligibleSources.length > 0);
        } catch {
          // Non-fatal: history transfer source check bersifat sekunder saat device sudah terverifikasi Inbox
        }
      } else {
        let backendStatusAvailable = false;
        try {
          const devStatusRes = await getDeviceStatus();
          if (sessionIdRef.current !== currentSessionId) return;
          activeList =
            devStatusRes.data.active_devices ??
            (devStatusRes.data.active_device ? [devStatusRes.data.active_device] : []);
          backendStatusAvailable = true;
        } catch {
          // Jika backend tidak terjangkau sementara, gunakan fallback resolusi lokal berbasis user_id
        }

        const localDevice = await resolveActiveLocalDeviceForUser({
          userId: currentUser.id,
          backendActiveDeviceUuids: backendStatusAvailable
            ? activeList.map((d) => d.device_uuid)
            : undefined,
        });
        if (sessionIdRef.current !== currentSessionId) return;

        if (!localDevice) {
          // Perangkat belum terdaftar untuk akun ini — alihkan ke onboarding gate
          setOnboardingGate('ONBOARDING');
          return;
        }
        activeDevUuid = localDevice.deviceUuid;
        setDeviceUuid(activeDevUuid);

        // 1b. Verifikasi kecocokan eksak & status kepercayaan perangkat aktif di backend (tanpa fallback UUID lain)
        if (backendStatusAvailable) {
          const matched = activeList.find(
            (d) => d.device_uuid.toLowerCase() === activeDevUuid!.toLowerCase()
          );

          if (!matched) {
            setOnboardingGate('ONBOARDING');
            return;
          }

          if (matched.is_trusted === false) {
            setOnboardingGate('PAIRING');
            return;
          }
        }

        eligibleSources = activeList.filter(
          (d) =>
            d.device_uuid.toLowerCase() !== activeDevUuid!.toLowerCase() &&
            d.status === 'ACTIVE' &&
            d.is_trusted === true
        );
        setHasTransferSourceDevices(eligibleSources.length > 0);

        setOnboardingGate('PASSED');
      }

      // 2. Ambil Daftar Room B-CHAT dari cache Inbox atau REST API
      let allRooms: BchatRoomSummary[];
      const cachedRooms = preloadedRoomsRef.current;
      if (embeddedInInboxRef.current && Array.isArray(cachedRooms) && cachedRooms.length > 0) {
        allRooms = cachedRooms;
      } else {
        setStatusDetail('Mengambil data ruang bimbingan...');
        const roomsRes = await fetchRooms(activeDevUuid);
        if (sessionIdRef.current !== currentSessionId) return;
        allRooms = roomsRes.data || [];
      }
      const supportedRooms = allRooms.filter((r) => {
        const normalizedStage = (r.tahap || '').trim().toLowerCase();
        return normalizedStage === 'proposal' || normalizedStage === 'skripsi';
      });
      setAvailableProposalRooms(supportedRooms);

      // Resolusi target room berdasarkan state sinkronisasi (?room=) atau seleksi aman
      const effectiveRoomUuid = selectedRoomUuid?.trim();
      let targetRoom: BchatRoomSummary | undefined;

      if (effectiveRoomUuid) {
        manualRoomSelectRef.current = false;

        // Validasi format UUID kanonis
        if (!CANONICAL_UUID_REGEX.test(effectiveRoomUuid.toLowerCase())) {
          setConnectionStatus('ERROR');
          setInitError('Format ID ruang obrolan tidak valid. Akses ditolak.');
          return;
        }

        // Cari room dengan UUID yang sama secara case-insensitive pada daftar supportedRooms milik user
        targetRoom = supportedRooms.find(
          (r) => r.room_uuid.toLowerCase() === effectiveRoomUuid.toLowerCase()
        );

        if (!targetRoom) {
          // FAIL-CLOSED: JANGAN PERNAH fallback otomatis ke Proposal Room atau room lain!
          setConnectionStatus('ERROR');
          setInitError(
            'Ruang obrolan tidak ditemukan atau Anda tidak memiliki akses ke ruang bimbingan ini.'
          );
          return;
        }
      } else if (embeddedInInboxRef.current) {
        setIsSelectingAdvisee(false);
        setConnectionStatus('CONNECTED');
        return;
      } else if (manualRoomSelectRef.current) {
        if (supportedRooms.length > 0) {
          setIsSelectingAdvisee(true);
          setConnectionStatus('CONNECTED');
          return;
        }
        manualRoomSelectRef.current = false;
        setConnectionStatus('ERROR');
        setInitError(
          'Tidak ditemukan ruang obrolan bimbingan yang aktif. Pastikan penugasan pembimbing Anda telah disetujui.'
        );
        return;
      } else {
        // initialRoomUuid & selectedRoomUuid tidak tersedia
        const proposalRooms = supportedRooms.filter(
          (r) => (r.tahap || '').trim().toLowerCase() === 'proposal'
        );

        if (currentUser.role === 'dosen') {
          // Untuk dosen tanpa ?room=, JANGAN auto-open satu Proposal Room bila ada banyak room;
          // hanya auto-open jika memang hanya ada tepat 1 room total.
          if (supportedRooms.length === 1) {
            targetRoom = supportedRooms[0];
          } else if (supportedRooms.length > 1) {
            setIsSelectingAdvisee(true);
            setConnectionStatus('CONNECTED');
            return;
          } else {
            setConnectionStatus('ERROR');
            setInitError(
              'Tidak ditemukan ruang obrolan bimbingan yang aktif. Pastikan penugasan pembimbing Anda telah disetujui.'
            );
            return;
          }
        } else if (proposalRooms.length === 1) {
          // Backward compatibility halaman mahasiswa: tetap buka Proposal Room tunggal secara default
          targetRoom = proposalRooms[0];
        } else if (proposalRooms.length === 0 && supportedRooms.length === 1) {
          // Mahasiswa hanya memiliki 1 ruang Skripsi aktif
          targetRoom = supportedRooms[0];
        } else if (supportedRooms.length > 1) {
          // Terdapat lebih dari satu room tanpa pilihan eksplisit -> tampilkan selector
          setIsSelectingAdvisee(true);
          setConnectionStatus('CONNECTED');
          return;
        } else {
          // Tidak ada room Proposal/Skripsi yang aktif
          setConnectionStatus('ERROR');
          setInitError(
            'Tidak ditemukan ruang obrolan bimbingan yang aktif. Pastikan penugasan pembimbing Anda telah disetujui.'
          );
          return;
        }
      }

      setRoomSummary(targetRoom);
      const roomUuid = targetRoom.room_uuid;

      // 3. Ambil Detail Room Aktual dari REST API
      setStatusDetail('Mengambil status ruang obrolan...');
      let detailRes;
      try {
        detailRes = await fetchRoomDetail(roomUuid, activeDevUuid);
      } catch (apiErr: any) {
        if (sessionIdRef.current !== currentSessionId) return;
        setConnectionStatus('ERROR');
        if (apiErr?.status === 403 || apiErr?.errorCode === 'FORBIDDEN' || apiErr?.message?.includes('403')) {
          setInitError('Akses ditolak. Anda tidak memiliki otorisasi untuk mengakses ruang bimbingan mahasiswa ini.');
        } else if (apiErr?.status === 404 || apiErr?.errorCode === 'NOT_FOUND' || apiErr?.message?.includes('404')) {
          setInitError('Ruang obrolan tidak ditemukan atau telah ditutup.');
        } else {
          setInitError(apiErr?.message || 'Gagal memuat status ruang obrolan.');
        }
        return;
      }
      if (sessionIdRef.current !== currentSessionId) return;
      let currentDetail = detailRes.data;
      setRoomDetail(currentDetail);

      // 4. Peroleh Tab Lease Fencing
      setStatusDetail('Mengamankan tab lease...');
      const existingLease = await idbGet<TabLeaseRecord>(BCAT_STORES.TAB_LEASES, activeDevUuid);
      if (sessionIdRef.current !== currentSessionId) return;

      const nextGen = existingLease?.generation
        ? String(BigInt(existingLease.generation) + BigInt(1))
        : '1';
      const ownerToken = `tab_${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now()}`;

      const leaseRecord: TabLeaseRecord = {
        device_uuid: activeDevUuid,
        owner_token: ownerToken,
        generation: nextGen,
        acquired_at: Date.now(),
        expires_at: Date.now() + 3600000,
      };
      await idbPut(BCAT_STORES.TAB_LEASES, leaseRecord);
      if (sessionIdRef.current !== currentSessionId) return;

      const fencing: FencingRpcInput = {
        ownerToken,
        generation: nextGen,
      };
      fencingRef.current = fencing;

      // Bersihkan worker / subscriber sebelumnya jika sesi diinisialisasi ulang
      if (workerClientRef.current) {
        workerClientRef.current.terminate();
        workerClientRef.current = null;
      }
      if (subscriberRef.current) {
        subscriberRef.current.unsubscribe();
        subscriberRef.current = null;
      }

      // 5. Instansiasi Dedicated MLS Worker
      setStatusDetail('Memulai worker MLS RFC 9420...');
      const workerClient = createBchatWorkerClient();
      if (sessionIdRef.current !== currentSessionId) {
        workerClient.terminate();
        return;
      }
      workerClientRef.current = workerClient;

      await workerClient.sendRequest('INIT_PEER', {
        role: currentUser.role || 'mahasiswa',
        identity: currentUser.email,
        deviceUuid: activeDevUuid,
        fencing,
      });
      if (sessionIdRef.current !== currentSessionId) return;

      // Helper untuk polling otomatis saat menunggu status/rekan chat (TIDAK PERNAH membuat sesi baru)
      const startWaitingPolling = (
        waitingType:
          | 'AWAIT_PARTNER_ACK'
          | 'AWAIT_PARTNER_WELCOME'
          | 'AWAIT_PARTNER_DEVICE'
          | 'AWAIT_SESSION_ACK'
          | 'AWAIT_SESSION_WELCOME'
          | 'AWAIT_SESSION_PARTNER_DEVICE',
        watchedPendingSessionUuid?: string | null
      ) => {
        if (pollingTimerRef.current) {
          clearInterval(pollingTimerRef.current);
          pollingTimerRef.current = null;
        }
        pollingTimerRef.current = setInterval(async () => {
          if (sessionIdRef.current !== currentSessionId) {
            if (pollingTimerRef.current) clearInterval(pollingTimerRef.current);
            return;
          }
          try {
            const checkRes = await fetchRoomDetail(roomUuid, activeDevUuid);
            if (sessionIdRef.current !== currentSessionId) return;
            const updated = checkRes.data;

            const shouldReinitialize =
              (waitingType === 'AWAIT_PARTNER_ACK' && updated.status === 'ACTIVE') ||
              (waitingType === 'AWAIT_PARTNER_WELCOME' &&
                (updated.status === 'ACTIVE' ||
                  (updated.action_hint?.action_required === true &&
                    updated.action_hint?.action_type !== 'NONE'))) ||
              (waitingType === 'AWAIT_PARTNER_DEVICE' &&
                updated.partner?.has_active_device === true &&
                updated.partner?.has_key_package !== false) ||
              (waitingType === 'AWAIT_SESSION_ACK' &&
                (updated.pending_session === null ||
                  (watchedPendingSessionUuid &&
                    updated.active_session?.session_uuid === watchedPendingSessionUuid))) ||
              (waitingType === 'AWAIT_SESSION_WELCOME' &&
                updated.pending_session?.action_type === 'FETCH_SESSION_CHALLENGE_AND_ACK' &&
                updated.pending_session?.has_active_challenge === true) ||
              (waitingType === 'AWAIT_SESSION_PARTNER_DEVICE' &&
                updated.partner?.has_active_device === true &&
                updated.partner?.has_key_package === true);

            if (shouldReinitialize) {
              if (pollingTimerRef.current) {
                clearInterval(pollingTimerRef.current);
                pollingTimerRef.current = null;
              }
              initializeChatSession();
            }
          } catch {
            // Abaikan kegagalan jaringan saat polling background
          }
        }, 5000);
      };

      // 6. Evaluasi Status Room & Orkestrasi Handshake Otomatis
      if (currentDetail.status === 'PENDING_WELCOME_ACK') {
        const actionHint = currentDetail.action_hint;
        const hasActiveChallenge = currentDetail.handshake_context?.has_active_challenge === true;
        const canHandshake = currentDetail.capabilities?.can_handshake === true;

        // KASUS A: Mahasiswa inisiator mempublikasikan Welcome (PUBLISH_WELCOME)
        if (
          actionHint?.action_type === 'PUBLISH_WELCOME' &&
          actionHint?.action_required === true &&
          canHandshake
        ) {
          // Periksa apakah dosen pembimbing sudah memiliki perangkat aktif tepercaya + KeyPackage
          if (
            currentDetail.partner?.has_active_device === false ||
            currentDetail.partner?.has_key_package === false
          ) {
            setWaitingState({
              type: 'AWAIT_PARTNER_DEVICE',
              title: 'Menunggu Perangkat Dosen',
              message:
                'Dosen pembimbing belum mengaktifkan perangkat aman B-CHAT beserta paket kuncinya. Ruang percakapan akan otomatis disiapkan setelah dosen membuka aplikasi dan mengaktifkan perangkat.',
            });
            startWaitingPolling('AWAIT_PARTNER_DEVICE');
            return;
          }

          if (handshakeInProgressRef.current) return;
          handshakeInProgressRef.current = true;

          try {
            setStatusDetail('Membuat ruang percakapan aman (MLS Welcome)...');
            await publishWelcomeHandshakeFlow(
              workerClient,
              roomUuid,
              activeDevUuid,
              { fencing }
            );
            if (sessionIdRef.current !== currentSessionId) return;

            // Refresh status room setelah publikasi Welcome
            const refreshedDetail = await fetchRoomDetail(roomUuid, activeDevUuid);
            if (sessionIdRef.current !== currentSessionId) return;
            currentDetail = refreshedDetail.data;
            setRoomDetail(currentDetail);

            if (currentDetail.status !== 'ACTIVE') {
              // Sukses publikasi, sekarang menunggu konfirmasi dosen (AWAIT_PARTNER_ACK)
              setWaitingState({
                type: 'AWAIT_PARTNER_ACK',
                title: 'Menunggu Konfirmasi Pembimbing',
                message:
                  'Kunci percakapan aman (Welcome message) telah berhasil dikirim ke server. Ruang obrolan akan aktif segera setelah dosen pembimbing mengonfirmasi dari perangkatnya.',
              });
              startWaitingPolling('AWAIT_PARTNER_ACK');
              return;
            }
          } catch (pubErr: any) {
            if (sessionIdRef.current !== currentSessionId) return;
            let errMsg = 'Gagal mempublikasikan jabat tangan aman.';
            if (pubErr instanceof BchatHandshakeCoordinatorError) {
              if (pubErr.errorCode === 'FETCH_PARTNER_KEY_PACKAGE_FAILED') {
                errMsg =
                  'Dosen pembimbing belum memiliki paket kunci aktif di server. Menunggu dosen mengunggah paket kunci.';
              } else if (pubErr.errorCode === 'WELCOME_PUBLISH_IN_TRANSIT') {
                errMsg =
                  'Publikasi jabat tangan sedang dalam pengiriman. Silakan periksa kembali beberapa saat lagi.';
              } else {
                errMsg = pubErr.message;
              }
            } else if (pubErr?.message) {
              errMsg = pubErr.message;
            }
            setConnectionStatus('ERROR');
            setInitError(errMsg);
            return;
          } finally {
            handshakeInProgressRef.current = false;
          }
        }
        // KASUS B: Dosen penerima mengambil challenge dan mengirim Welcome ACK (FETCH_CHALLENGE_AND_ACK)
        else if (
          actionHint?.action_type === 'FETCH_CHALLENGE_AND_ACK' &&
          actionHint?.action_required === true &&
          hasActiveChallenge &&
          canHandshake
        ) {
          if (handshakeInProgressRef.current) return;
          handshakeInProgressRef.current = true;

          try {
            setStatusDetail('Bergabung ke ruang percakapan aman (MLS Join & ACK)...');
            await fetchChallengeAndAckHandshakeFlow(
              workerClient,
              roomUuid,
              activeDevUuid,
              {
                fencing,
                userId: currentUser.id,
              }
            );
            if (sessionIdRef.current !== currentSessionId) return;

            // Refresh status room setelah ACK terkirim
            const refreshedDetail = await fetchRoomDetail(roomUuid, activeDevUuid);
            if (sessionIdRef.current !== currentSessionId) return;
            currentDetail = refreshedDetail.data;
            setRoomDetail(currentDetail);

            if (currentDetail.status !== 'ACTIVE') {
              throw new Error('Aktivasi ruang obrolan belum tuntas di server.');
            }
          } catch (ackErr: any) {
            if (sessionIdRef.current !== currentSessionId) return;
            let errMsg = 'Gagal memproses konfirmasi jabat tangan aman.';
            if (ackErr instanceof BchatHandshakeCoordinatorError) {
              errMsg = ackErr.message;
            } else if (ackErr?.message) {
              errMsg = ackErr.message;
            }
            setConnectionStatus('ERROR');
            setInitError(errMsg);
            return;
          } finally {
            handshakeInProgressRef.current = false;
          }
        }
        // KASUS C: Mahasiswa menunggu konfirmasi dosen (AWAIT_PARTNER_ACK)
        else if (
          actionHint?.action_type === 'AWAIT_PARTNER_ACK' &&
          actionHint?.action_required === false
        ) {
          setWaitingState({
            type: 'AWAIT_PARTNER_ACK',
            title: 'Menunggu Konfirmasi Pembimbing',
            message:
              'Kunci percakapan aman telah dikirim. Menunggu dosen pembimbing mengonfirmasi ruang bimbingan dari perangkatnya.',
          });
          startWaitingPolling('AWAIT_PARTNER_ACK');
          return;
        }
        // KASUS D: Dosen menunggu inisiasi mahasiswa (AWAIT_PARTNER_WELCOME)
        else if (
          actionHint?.action_type === 'AWAIT_PARTNER_WELCOME' &&
          actionHint?.action_required === false
        ) {
          setWaitingState({
            type: 'AWAIT_PARTNER_WELCOME',
            title: 'Menunggu Inisiasi Mahasiswa',
            message:
              'Mahasiswa bimbingan belum menginisiasi ruang obrolan aman ini. Ruang obrolan akan otomatis disiapkan setelah mahasiswa memulai inisiasi dari perangkatnya.',
          });
          startWaitingPolling('AWAIT_PARTNER_WELCOME');
          return;
        }
        // KASUS E: Status PENDING_WELCOME_ACK namun kombinasi action hint tidak valid atau izin ditolak
        else {
          setConnectionStatus('ERROR');
          if (!canHandshake) {
            setInitError(
              'Anda tidak memiliki izin (capability) untuk melakukan jabat tangan aman pada ruang ini.'
            );
          } else {
            setInitError(
              `Kondisi jabat tangan tidak sesuai (action_type: ${actionHint?.action_type || 'NONE'}, action_required: ${String(actionHint?.action_required)}).`
            );
          }
          return;
        }
      } else if (currentDetail.status !== 'ACTIVE') {
        // Status room di luar ACTIVE dan PENDING_WELCOME_ACK (misal ARCHIVED, SUSPENDED)
        setConnectionStatus('ERROR');
        setInitError(
          `Ruang obrolan berstatus ${currentDetail.status}. Percakapan tidak dapat diakses saat ini.`
        );
        return;
      }

      // 6.5 Muat Riwayat Pesan Terenkripsi dari IndexedDB Lokal (jika ada)
      setStatusDetail('Memeriksa riwayat pesan lokal...');
      const localHistoryItems = await loadEncryptedHistory(activeDevUuid, roomUuid).catch(() => []);
      if (sessionIdRef.current !== currentSessionId) return;
      if (localHistoryItems.length > 0) {
        setMessages(localHistoryItems);
      }

      // 7. Restore GroupState MLS (Room berstatus ACTIVE)
      setStatusDetail('Memulihkan status kriptografi room...');
      let restoreRes = await workerClient.restoreGroupState({
        deviceUuid: activeDevUuid,
        roomUuid,
        fencing,
      });
      if (sessionIdRef.current !== currentSessionId) return;

      const pendingSession = currentDetail.pending_session ?? null;

      // KONDISI A: GroupState FOUND -> Lindungi perangkat operasional aktif (mis. Device3/Device4)
      // sekaligus blokir partial state inisiator ketika pending_session belum selesai dipublikasikan
      // atau masih menunggu ACK dosen.
      if (restoreRes.status === 'FOUND') {
        let outboxMessages: OutboxItemSummary[] | undefined;
        // Selalu periksa GET_ROOM_OUTBOX ketika ada pending_session berstatus PENDING pada peran mahasiswa
        // (termasuk saat lastProcessedSequence > 0 atau riwayat lokal sudah tersedia) agar Welcome
        // tertunda yang belum dipublikasikan/di-ACK tidak terlewatkan.
        if (
          pendingSession !== null &&
          pendingSession.status === 'PENDING' &&
          currentDetail.my_membership?.role === 'mahasiswa' &&
          ((pendingSession.action_type === 'PUBLISH_SESSION_WELCOME' &&
            pendingSession.has_active_challenge === false) ||
            (pendingSession.action_type === 'AWAIT_PARTNER_SESSION_ACK' &&
              pendingSession.has_active_challenge === true))
        ) {
          try {
            const outboxRes = await workerClient.sendRequest<
              GetRoomOutboxPayload,
              GetRoomOutboxResult
            >('GET_ROOM_OUTBOX', { roomUuid });
            if (sessionIdRef.current !== currentSessionId) return;
            outboxMessages = outboxRes?.messages ?? [];
          } catch {
            outboxMessages = [];
          }
        }

        const foundDecision = evaluateActiveRoomFoundState({
          roomUuid,
          myRole: currentDetail.my_membership?.role,
          pendingSession,
          restoreRes,
          localHistoryCount: localHistoryItems.length,
          outboxMessages,
        });

        if (foundDecision.action === 'COMPLETE_PENDING_SESSION_WELCOME_ACK') {
          setStatusDetail(`Memproses Welcome sesi baru Generasi #${foundDecision.generationNumber}...`);
          try {
            await completePendingSessionHandshakeFlow(
              workerClient,
              roomUuid,
              activeDevUuid,
              {
                fencing,
                userId: Number(currentUser.id),
                expectedSessionUuid: foundDecision.sessionUuid,
              }
            );
            const refreshedDetailRes = await fetchRoomDetail(roomUuid, activeDevUuid);
            if (sessionIdRef.current !== currentSessionId) return;
            currentDetail = refreshedDetailRes.data;
            setRoomDetail(currentDetail);
            restoreRes = await workerClient.restoreGroupState({
              roomUuid,
              deviceUuid: activeDevUuid,
              fencing,
            });
            if (sessionIdRef.current !== currentSessionId) return;

            const activeUuidAfterAck = currentDetail.active_session?.session_uuid?.toLowerCase() ?? null;
            const restoredUuidAfterAck = restoreRes.sessionUuid?.toLowerCase() ?? null;
            if (
              restoreRes.status !== 'FOUND' ||
              String(restoreRes.epoch) !== '1' ||
              (restoredUuidAfterAck && activeUuidAfterAck && restoredUuidAfterAck !== activeUuidAfterAck)
            ) {
              setHasLocalGroupState(false);
              hasLocalGroupStateRef.current = false;
              setSessionDivergenceInfo({
                reason: 'Sinkronisasi GroupState sesi baru belum konsisten setelah Welcome ACK.',
                canInitiateNewSession: currentDetail.my_membership?.role === 'mahasiswa',
              });
              return;
            }
          } catch (ackErr: any) {
            setHasLocalGroupState(false);
            hasLocalGroupStateRef.current = false;
            setSessionDivergenceInfo({
              reason: ackErr?.message || 'Gagal menyelesaikan Welcome ACK sesi baru.',
              canInitiateNewSession: currentDetail.my_membership?.role === 'mahasiswa',
            });
            return;
          }
        } else if (foundDecision.action === 'AWAIT_PARTNER_SESSION_ACK') {
          setHasLocalGroupState(false);
          setWaitingState({
            type: 'AWAIT_PARTNER_ACK',
            title: 'Menunggu Konfirmasi Pembimbing',
            message:
              'Sesi aman E2EE baru telah diinisiasi dan dikirim ke server. Ruang obrolan akan aktif segera setelah dosen pembimbing mengonfirmasi dari perangkatnya.',
          });
          startWaitingPolling('AWAIT_SESSION_ACK', foundDecision.sessionUuid);
          return;
        }

        if (foundDecision.action === 'RECOVER_PENDING_SESSION_WELCOME') {
          setHasLocalGroupState(false);
          setIsUnrecoverableActiveRoom(true);
          setUnrecoverableMode('PENDING_WELCOME_RECOVERY');
          setPendingWelcomeRecoveryInfo({
            sessionUuid: foundDecision.sessionUuid,
            generationNumber: foundDecision.generationNumber,
            outboxStatus: foundDecision.welcomeItem.status,
          });
          setInitError(null);
          setConnectionStatus('CONNECTED');
          return;
        }

        if (foundDecision.action === 'FAIL_CLOSED_MISSING_PENDING_WELCOME') {
          setHasLocalGroupState(false);
          setIsUnrecoverableActiveRoom(false);
          setUnrecoverableMode('NONE');
          setPendingWelcomeRecoveryInfo(null);
          setConnectionStatus('ERROR');
          setInitError(
            `${foundDecision.reason} Akses ruang obrolan diblokir secara aman (fail-closed) dan sistem tidak membuat sesi pengganti otomatis.`
          );
          return;
        }

        let localEpoch = parseInt(String(restoreRes.epoch), 10);
        const serverEpoch = parseInt(String(currentDetail.current_epoch), 10);
        let activeSessionUuid = currentDetail.active_session?.session_uuid?.toLowerCase() ?? null;
        let restoredSessionUuid = restoreRes.sessionUuid?.toLowerCase() ?? null;
        const hasSessionMismatch = Boolean(
          restoredSessionUuid && activeSessionUuid && restoredSessionUuid !== activeSessionUuid
        );

        // Bila GroupState sesi aktif saat ini sudah berstatus removedFromGroup, hentikan pengiriman & handshake
        // tetapi pertahankan pemuatan riwayat lokal terenkripsi (Read-Only).
        if (restoreRes.groupActiveStateKind === 'removedFromGroup' && !hasSessionMismatch) {
          setIsRemovedFromGroup(true);
          isRemovedFromGroupRef.current = true;
          setHasLocalGroupState(false);
          hasLocalGroupStateRef.current = false;
          setIsTransitioningEpoch(false);
          setSessionDivergenceInfo(null);
          setStatusDetail('Perangkat ini telah dicabut dari sesi B-CHAT aktif');
        } else {
          setIsRemovedFromGroup(false);
          isRemovedFromGroupRef.current = false;

        // Jika terjadi ketidakcocokan sesi atau epoch, periksa terlebih dahulu apakah ada Welcome
        // Commit Relay (PENDING_ACKS atau ACTIVE) yang menargetkan perangkat ini agar dapat bergabung.
        let isDiverged = false;
        let divergenceReason = '';

        if (hasSessionMismatch || (!isNaN(localEpoch) && !isNaN(serverEpoch) && localEpoch !== serverEpoch)) {
          try {
            const commitCheckRes = await fetchPendingCommits(roomUuid, activeDevUuid, undefined, true);
            const allRoomCommits = commitCheckRes.data || [];
            const pendingRelayForMe = allRoomCommits.find(
              (c) =>
                c.status === 'PENDING_ACKS' &&
                c.added_device_uuid?.toLowerCase() === activeDevUuid.toLowerCase()
            );
            const activeRelayForMe = allRoomCommits.find(
              (c) =>
                c.status === 'ACTIVE' &&
                c.added_device_uuid?.toLowerCase() === activeDevUuid.toLowerCase() &&
                !!(c as any).welcome_wire_base64
            );

            if (pendingRelayForMe) {
              setStatusDetail('Memproses Welcome Commit Relay untuk sinkronisasi sesi aktif...');
              const relayRes = await processPendingCommitRelayFlow(
                workerClient,
                roomUuid,
                activeDevUuid,
                { fencing, activeSessionUuid: currentDetail.active_session?.session_uuid, userId: Number(currentUser.id) }
              );
              if (relayRes.processed) {
                const refreshed = await fetchRoomDetail(roomUuid, activeDevUuid).catch(() => null);
                if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                  currentDetail = refreshed.data;
                  setRoomDetail(currentDetail);
                  activeSessionUuid = currentDetail.active_session?.session_uuid?.toLowerCase() ?? null;
                }
                restoreRes = await workerClient.restoreGroupState({
                  roomUuid,
                  deviceUuid: activeDevUuid,
                  fencing,
                });
                localEpoch = restoreRes.status === 'FOUND' ? parseInt(String(restoreRes.epoch), 10) : NaN;
                restoredSessionUuid = restoreRes.status === 'FOUND' ? (restoreRes.sessionUuid?.toLowerCase() ?? null) : null;
              }
            } else if (activeRelayForMe && (hasSessionMismatch || !restoredSessionUuid)) {
              const recRes = await recoverActiveWelcomeFlow(
                workerClient,
                roomUuid,
                activeDevUuid,
                {
                  fencing,
                  activeSessionUuid: currentDetail.active_session?.session_uuid,
                  expectedEpoch: parseInt(String(currentDetail.current_epoch), 10),
                }
              );
              if (recRes.recovered) {
                const refreshed = await fetchRoomDetail(roomUuid, activeDevUuid).catch(() => null);
                if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                  currentDetail = refreshed.data;
                  setRoomDetail(currentDetail);
                  activeSessionUuid = currentDetail.active_session?.session_uuid?.toLowerCase() ?? null;
                }
                restoreRes = await workerClient.restoreGroupState({
                  roomUuid,
                  deviceUuid: activeDevUuid,
                  fencing,
                });
                localEpoch = restoreRes.status === 'FOUND' ? parseInt(String(restoreRes.epoch), 10) : NaN;
                restoredSessionUuid = restoreRes.status === 'FOUND' ? (restoreRes.sessionUuid?.toLowerCase() ?? null) : null;
              }
            }
          } catch (relayCheckErr: any) {
            console.warn('[B-CHAT] Pemeriksaan Welcome Commit Relay lintas sesi:', relayCheckErr?.message);
          }
        }

        const updatedServerEpoch = parseInt(String(currentDetail.current_epoch), 10);
        const stillHasSessionMismatch = Boolean(
          restoredSessionUuid && activeSessionUuid && restoredSessionUuid !== activeSessionUuid
        );

        if (stillHasSessionMismatch) {
          isDiverged = true;
          divergenceReason =
            'Perangkat ini masih menyimpan GroupState dari generasi sesi sebelumnya. Diperlukan sinkronisasi atau rotasi sesi aman generasi baru.';
        } else if (!isNaN(localEpoch) && !isNaN(updatedServerEpoch) && updatedServerEpoch > localEpoch) {
          // 1. Periksa apakah Worker GroupState lokal tertinggal di belakang epoch aktif server
          setIsTransitioningEpoch(true);
          setStatusDetail(`Menyelaraskan epoch MLS (${localEpoch} -> ${updatedServerEpoch})...`);
          try {
            const syncRes = await syncSubsequentCommitsFlow(
              workerClient,
              roomUuid,
              activeDevUuid,
              localEpoch,
              {
                fencing,
                activeSessionUuid: currentDetail.active_session?.session_uuid,
                targetEpoch: updatedServerEpoch,
              }
            );
            if (syncRes.synced && syncRes.finalEpoch === updatedServerEpoch) {
              localEpoch = syncRes.finalEpoch;
              const refreshed = await fetchRoomDetail(roomUuid, activeDevUuid).catch(() => null);
              if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                currentDetail = refreshed.data;
                setRoomDetail(currentDetail);
              }
              restoreRes = await workerClient.restoreGroupState({
                roomUuid,
                deviceUuid: activeDevUuid,
                fencing,
              });
              localEpoch = restoreRes.status === 'FOUND' ? parseInt(String(restoreRes.epoch), 10) : NaN;
            } else if (syncRes.selfRemoved) {
              setIsRemovedFromGroup(true);
              isRemovedFromGroupRef.current = true;
              setHasLocalGroupState(false);
              hasLocalGroupStateRef.current = false;
              setStatusDetail('Perangkat ini telah dicabut dari sesi B-CHAT aktif');
            } else {
              isDiverged = true;
              divergenceReason =
                syncRes.reason ||
                `Gagal menyelaraskan epoch lokal [${localEpoch}] ke epoch server [${updatedServerEpoch}].`;
            }
          } catch (syncErr: any) {
            isDiverged = true;
            divergenceReason = syncErr?.message || 'Gagal menyelaraskan epoch MLS dengan server.';
          } finally {
            setIsTransitioningEpoch(false);
          }
        } else if (!isNaN(localEpoch) && !isNaN(updatedServerEpoch) && localEpoch > updatedServerEpoch) {
          isDiverged = true;
          divergenceReason = `Epoch MLS lokal [${localEpoch}] melebihi epoch aktif server [${updatedServerEpoch}] (kemungkinan commit sebelumnya dibatalkan). Diperlukan sesi aman generasi baru.`;
        }

        if (isRemovedFromGroupRef.current) {
          setHasLocalGroupState(false);
          hasLocalGroupStateRef.current = false;
        } else if (isDiverged) {
          setHasLocalGroupState(false);
          hasLocalGroupStateRef.current = false;
          setIsTransitioningEpoch(false);
          setSessionDivergenceInfo({
            reason: divergenceReason,
            canInitiateNewSession: currentDetail.my_membership?.role === 'mahasiswa',
          });
        } else {
          setHasLocalGroupState(true);
          hasLocalGroupStateRef.current = true;
          setSessionDivergenceInfo(null);

          // 2. Periksa apakah terdapat transisi Commit Relay Opsi B atau eviksi perangkat tertunda
          try {
            const pendingCommitsRes = await fetchPendingCommits(roomUuid, activeDevUuid);
            const pendingCommits = pendingCommitsRes.data || [];
            const activeTransition = pendingCommits.find((c) => c.status === 'PENDING_ACKS');
            if (activeTransition) {
              setIsTransitioningEpoch(true);
              const procRes = await processPendingCommitRelayFlow(
                workerClient,
                roomUuid,
                activeDevUuid,
                { fencing, activeSessionUuid: currentDetail.active_session?.session_uuid, userId: Number(currentUser.id) }
              );
              if (procRes.selfRemoved) {
                setIsRemovedFromGroup(true);
                isRemovedFromGroupRef.current = true;
                setHasLocalGroupState(false);
                hasLocalGroupStateRef.current = false;
                setIsTransitioningEpoch(false);
                setStatusDetail('Perangkat ini telah dicabut dari sesi B-CHAT aktif');
              } else if (procRes.isComplete || procRes.status === 'ACTIVE') {
                setIsTransitioningEpoch(false);
              } else if (!procRes.processed) {
                setIsTransitioningEpoch(false);
                if (procRes.reason?.startsWith('LOCAL_EPOCH_MISMATCH')) {
                  setHasLocalGroupState(false);
                  hasLocalGroupStateRef.current = false;
                  setSessionDivergenceInfo({
                    reason: `State MLS lokal tidak cocok dengan transisi commit aktif (${procRes.reason}).`,
                    canInitiateNewSession: currentDetail.my_membership?.role === 'mahasiswa',
                  });
                }
              }
            } else {
              const pendingRemoveEviction = (currentDetail.pending_evictions ?? []).find(
                (ev) => ev.resolution_mode === 'PENDING_REMOVE_COMMIT'
              );
              if (pendingRemoveEviction && !commitRelayInProgressRef.current) {
                commitRelayInProgressRef.current = true;
                initiateRemoveDeviceCommitRelayFlow(
                  workerClient,
                  roomUuid,
                  activeDevUuid,
                  pendingRemoveEviction,
                  { fencing }
                )
                  .then(async (removeRes) => {
                    if (removeRes.selfRemoved) {
                      setIsRemovedFromGroup(true);
                      isRemovedFromGroupRef.current = true;
                      setHasLocalGroupState(false);
                      hasLocalGroupStateRef.current = false;
                    } else if (removeRes.initiated) {
                      setIsTransitioningEpoch(true);
                      setStatusDetail('Mengeluarkan perangkat yang dicabut (MLS Remove Commit)...');
                    } else if (removeRes.requiresFallback) {
                      const refreshed = await fetchRoomDetail(roomUuid, activeDevUuid).catch(() => null);
                      if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                        setRoomDetail(refreshed.data);
                      }
                    }
                  })
                  .catch(() => {})
                  .finally(() => {
                    commitRelayInProgressRef.current = false;
                  });
              } else if (!currentDetail.eviction_gate?.has_blocking_eviction && !commitRelayInProgressRef.current) {
                // Jika tidak ada transisi berjalan & tidak ada eviksi memblokir, cek penambahan perangkat multi-device
                commitRelayInProgressRef.current = true;
                checkAndInitiateMultiDeviceCommitRelayFlow(
                  workerClient,
                  roomUuid,
                  activeDevUuid,
                  { fencing, userId: Number(currentUser.id) }
                ).then((initResult) => {
                  if (initResult.initiated) {
                    setIsTransitioningEpoch(true);
                    setStatusDetail('Menerbitkan transisi penambahan perangkat multi-device (MLS Commit)...');
                  }
                }).catch((_initErr) => {
                  // Abaikan kesalahan inisiasi jika prasyarat belum terpenuhi
                }).finally(() => {
                  commitRelayInProgressRef.current = false;
                });
              }
            }
          } catch {
            // Abaikan kegagalan jaringan awal
          }
        }
        }
      } else if (restoreRes.status === 'NOT_FOUND') {
        // Periksa apakah terdapat Welcome dari Commit Relay Opsi B yang menargetkan perangkat ini
        let joinedViaCommitRelay = false;
        try {
          const commitRelayRes = await processPendingCommitRelayFlow(
            workerClient,
            roomUuid,
            activeDevUuid,
            { fencing, activeSessionUuid: currentDetail.active_session?.session_uuid, userId: Number(currentUser.id) }
          );
          if (commitRelayRes.processed && commitRelayRes.type === 'WELCOME_ACK') {
            joinedViaCommitRelay = true;
            if (commitRelayRes.isComplete || commitRelayRes.status === 'ACTIVE') {
              setHasLocalGroupState(true);
              hasLocalGroupStateRef.current = true;
              setIsTransitioningEpoch(false);
              setStatusDetail('Bergabung ke sesi aman E2EE via MLS Commit Relay');
            } else {
              setIsTransitioningEpoch(true);
              setStatusDetail('Menunggu konfirmasi ACK perangkat lain (Two-Phase Gate)...');
            }
          }
        } catch (_relayErr) {
          console.warn(
            '[B-CHAT] Pemrosesan Welcome Commit Relay belum dapat diselesaikan:',
            (_relayErr as Error)?.message || 'Operasi Welcome belum tersedia.'
          );
        }

        // Welcome Recovery: Pemulihan untuk perangkat yang sudah terdaftar tetapi kehilangan GroupState lokal
        if (!joinedViaCommitRelay && !hasAttemptedRecoveryRef.current) {
          hasAttemptedRecoveryRef.current = true;
          try {
            setStatusDetail('Memeriksa ketersediaan pemulihan sesi aman (Welcome Recovery)...');
            const recoveryRes = await recoverActiveWelcomeFlow(
              workerClient,
              roomUuid,
              activeDevUuid,
              {
                fencing,
                activeSessionUuid: currentDetail.active_session?.session_uuid,
                expectedEpoch: currentDetail.current_epoch ? parseInt(String(currentDetail.current_epoch), 10) : undefined,
              }
            );

            if (recoveryRes.recovered) {
              // Verifikasi kesiapan GroupState sebelum menonaktifkan mode read-only
              const verifyRestore = await workerClient.restoreGroupState({
                deviceUuid: activeDevUuid,
                roomUuid,
                fencing,
              });

              if (verifyRestore.status === 'FOUND') {
                joinedViaCommitRelay = true;
                setHasLocalGroupState(true);
                hasLocalGroupStateRef.current = true;
                setIsTransitioningEpoch(false);
                setStatusDetail('Sesi aman E2EE berhasil dipulihkan (Welcome Recovery)');
              } else {
                console.warn('[B-CHAT] Verifikasi GroupState pasca pemulihan belum siap, tetap dalam Read-Only.');
              }
            }
          } catch (recErr: any) {
            console.warn('[B-CHAT] Welcome Recovery tidak dapat diselesaikan:', recErr?.message);
          }
        }

        if (joinedViaCommitRelay) {
          // Berhasil bergabung via Welcome: lanjutkan ke pemuatan riwayat pesan & subscriber
        } else if (localHistoryItems.length > 0) {
          // Jika sudah ada riwayat lokal yang diimpor, tampilkan riwayat dan aktifkan mode baca (Read-Only History)
          setConnectionStatus('CONNECTED');
          setHasLocalGroupState(false);
          hasLocalGroupStateRef.current = false;
          setStatusDetail('Riwayat obrolan aman dimuat dari penyimpanan lokal (Read-Only History)');
          // Tetap lanjutkan inisialisasi subscriber agar multi-device realtime sync bekerja
        } else {
          // 7a. Jika ada pending_session untuk perangkat dosen (FETCH_SESSION_CHALLENGE_AND_ACK):
          // jalankan penerimaan Welcome, JOIN_WELCOME, persistensi GroupState, tanda tangan & publikasi ACK.
          if (
            pendingSession &&
            pendingSession.has_active_challenge === true &&
            pendingSession.action_type === 'FETCH_SESSION_CHALLENGE_AND_ACK' &&
            (!pendingSession.recipient_device_uuid ||
              pendingSession.recipient_device_uuid.toLowerCase() === activeDevUuid.toLowerCase())
          ) {
            if (handshakeInProgressRef.current) return;
            handshakeInProgressRef.current = true;
            try {
              setStatusDetail('Bergabung ke sesi aman baru (MLS Join & ACK)...');
              await completePendingSessionHandshakeFlow(
                workerClient,
                roomUuid,
                activeDevUuid,
                {
                  fencing,
                  userId: currentUser.id,
                  expectedSessionUuid: pendingSession.session_uuid,
                }
              );
              if (sessionIdRef.current !== currentSessionId) return;

              // Refresh detail room dan restore GroupState yang baru dipersistensikan
              const refreshed = await fetchRoomDetail(roomUuid, activeDevUuid);
              if (sessionIdRef.current !== currentSessionId) return;
              currentDetail = refreshed.data;
              setRoomDetail(currentDetail);

              restoreRes = await workerClient.restoreGroupState({
                deviceUuid: activeDevUuid,
                roomUuid,
                fencing,
              });
              if (sessionIdRef.current !== currentSessionId) return;
              if (restoreRes.status !== 'FOUND') {
                throw new Error(
                  `GroupState sesi baru tidak ditemukan setelah ACK berhasil (${restoreRes.status}).`
                );
              }
              setHasLocalGroupState(true);
              hasLocalGroupStateRef.current = true;
            } catch (sessionAckErr: any) {
              if (sessionIdRef.current !== currentSessionId) return;
              setConnectionStatus('ERROR');
              setInitError(
                sessionAckErr?.message || 'Gagal mengonfirmasi sesi aman baru dari mahasiswa.'
              );
              return;
            } finally {
              handshakeInProgressRef.current = false;
            }
          }
          // 7b. Mahasiswa sudah mempublikasikan Welcome sesi baru dan menunggu ACK dosen
          else if (
            pendingSession &&
            pendingSession.has_active_challenge === true &&
            pendingSession.action_type === 'AWAIT_PARTNER_SESSION_ACK'
          ) {
            setWaitingState({
              type: 'AWAIT_PARTNER_ACK',
              title: 'Menunggu Konfirmasi Pembimbing',
              message:
                'Sesi aman E2EE baru telah dikirim ke server. Menunggu dosen pembimbing mengonfirmasi dari perangkatnya.',
            });
            startWaitingPolling('AWAIT_SESSION_ACK', pendingSession.session_uuid);
            return;
          }
          // 7c. KONDISI B: GroupState NOT_FOUND + perangkat sumber ACTIVE/TRUSTED tersedia
          else if (eligibleSources.length > 0) {
            setIsUnrecoverableActiveRoom(true);
            setUnrecoverableMode('HAS_TRANSFER_SOURCE');
            setInitError(
              'Ruang obrolan ini sudah aktif pada perangkat tepercaya Anda yang lain, namun kunci sesi lokal (GroupState) tidak ditemukan pada browser ini. Anda dapat menyinkronkan riwayat dari perangkat tepercaya tersebut.'
            );
            setConnectionStatus('ERROR');
            return;
          }
          // 7d. KONDISI C: GroupState NOT_FOUND + TIDAK ada perangkat sumber History Transfer
          else {
            const myRole = currentDetail.my_membership?.role;

            if (myRole === 'mahasiswa') {
              // Pastikan dosen sudah memiliki perangkat tepercaya dan KeyPackage sebelum inisiasi sesi baru
              if (
                currentDetail.partner?.has_active_device === false ||
                currentDetail.partner?.has_key_package === false
              ) {
                setWaitingState({
                  type: 'AWAIT_PARTNER_DEVICE',
                  title: 'Menunggu Perangkat Dosen',
                  message:
                    'Dosen pembimbing belum mengaktifkan perangkat aman B-CHAT beserta paket kuncinya. Tombol inisiasi sesi aman baru akan tersedia otomatis setelah perangkat dosen siap.',
                });
                startWaitingPolling('AWAIT_SESSION_PARTNER_DEVICE');
                return;
              }

              // Tampilkan layar aksi eksplisit 'Inisiasi Sesi Aman Baru' (BUKAN History Transfer)
              setIsUnrecoverableActiveRoom(true);
              setUnrecoverableMode('FIRST_DEVICE_INIT_MAHASISWA');
              setInitError(null);
              setConnectionStatus('CONNECTED');
              return;
            }

            // Peran dosen: tampilkan status 'Menunggu Inisiasi Sesi Aman Mahasiswa' & poll terkendali
            setWaitingState({
              type: 'AWAIT_PARTNER_WELCOME',
              title: 'Menunggu Inisiasi Sesi Aman Mahasiswa',
              message:
                'Perangkat ini belum memiliki sesi kriptografi lokal untuk ruang bimbingan ini. Menunggu mahasiswa menginisiasi sesi aman baru dari perangkatnya. Ruang obrolan akan terhubung otomatis setelah mahasiswa memulai inisiasi.',
            });
            startWaitingPolling('AWAIT_SESSION_WELCOME');
            return;
          }
        }
      } else {
        // Fail-closed untuk status abnormal lainnya (QUARANTINED, FENCING_STALE, RESTORE_ERROR)
        throw new Error(
          `Sesi GroupState tidak dapat dipulihkan (${restoreRes.status}: ${restoreRes.message || 'Kegagalan keystore lokal'}).`
        );
      }

      // 8. Muat Riwayat Pesan Terenkripsi dari IndexedDB (AES-256-GCM via KEK)
      setStatusDetail('Mendekripsi riwayat pesan lokal...');
      const historyItems = localHistoryItems.length > 0 ? localHistoryItems : await loadEncryptedHistory(activeDevUuid, roomUuid);
      if (sessionIdRef.current !== currentSessionId) return;

      setMessages(historyItems);

      // Pisahkan riwayat valid (bukan tombstone) dari pesan gagal/tombstone untuk menjaga
      // Contiguous Verified Cursor agar tidak pernah melompati celah atau pesan yang gagal didekripsi.
      const validHistorySeqs = historyItems
        .filter((item) => !isHistoryTombstonePlaintext(item.plaintext))
        .map((item) => item.server_sequence);
      const tombstoneUnresolved: UnresolvedSequenceDetail[] = historyItems
        .filter((item) => isHistoryTombstonePlaintext(item.plaintext))
        .map((item) => ({
          server_sequence: item.server_sequence,
          message_uuid: item.message_uuid,
          errorCategory:
            item.plaintext === '[Integritas Gagal]' || item.plaintext === '[Format Corrupt]'
              ? 'PAYLOAD_INTEGRITY_ERROR'
              : 'MLS_CRYPTO_ERROR',
          error:
            item.error ||
            `Pesan urutan #${item.server_sequence} belum dapat didekripsi pada perangkat ini.`,
          requiresRecovery: true,
        }));

      // Ambil kursor persisten dari GroupState jika ada dan hitung kursor awal secara konsisten
      // terhadap batas bawah sesi aktif (`sessionFloor = Math.max(0, (active_session.start_sequence ?? 1) - 1)`).
      // Sequence milik sesi ARCHIVED (<= sessionFloor) tidak pernah dianggap gap pada sesi aktif.
      const persistentCursor = await getGroupStateCursor(activeDevUuid, roomUuid);
      const activeSessionUuid = currentDetail.active_session?.session_uuid ?? null;
      const cursorResolution = resolveActiveSessionCursor({
        activeSessionStartSequence: currentDetail.active_session?.start_sequence,
        persistentCursor,
        validHistorySequences: validHistorySeqs,
        unresolvedSequences: tombstoneUnresolved.map((t) => t.server_sequence),
      });
      const { sessionFloor, contiguousHistorySeq, startingCursor } = cursorResolution;
      const activeSessionTombstones = tombstoneUnresolved.filter(
        (t) => t.server_sequence > sessionFloor
      );

      // Sinkronkan kursor GroupState ke disk HANYA jika contiguousHistorySeq yang terverifikasi
      // pada sesi aktif lebih tinggi dari persistentCursor maupun sessionFloor.
      if (contiguousHistorySeq > Math.max(persistentCursor, sessionFloor)) {
        await updateGroupStateCursor({
          deviceUuid: activeDevUuid,
          roomUuid,
          sequence: contiguousHistorySeq,
          fencing,
        }).catch(() => {});
      }
      if (sessionIdRef.current !== currentSessionId) return;

      // 9. Siapkan Reverb WebSocket Real-Time Subscriber
      setStatusDetail('Menghubungkan saluran Reverb real-time...');
      const subscriber = new BchatRealtimeSubscriber({
        roomUuid,
        currentUserId: Number(currentUser.id),
        deviceUuid: activeDevUuid,
        workerRpc: workerClient,
        fencing,
        initialSequence: startingCursor,
        sessionFloor,
        sessionUuid: activeSessionUuid,
        knownProcessedSequences: validHistorySeqs,
        knownUnresolvedSequences: activeSessionTombstones,
        onSubscriptionStatusChange: (status: SubscriptionState, detail?: string) => {
          if (sessionIdRef.current !== currentSessionId) return;
          setConnectionStatus(mapSubscriptionStateToConnectionStatus(status));
          if (status === 'SUBSCRIBED') {
            if (!subscriberRef.current?.getIsRecoveryRequired()) {
              setStatusDetail(
                hasLocalGroupStateRef.current
                  ? 'Terhubung aman via E2EE'
                  : 'Riwayat obrolan aman dimuat dari penyimpanan lokal (Read-Only History)'
              );
            }
          } else if (status === 'CONNECTING') {
            setStatusDetail(detail || 'Menghubungkan saluran real-time...');
          } else if (status === 'RECONNECTING') {
            setStatusDetail(detail || 'Menghubungkan kembali ke saluran real-time...');
          } else if (status === 'ERROR') {
            setStatusDetail(detail || 'Gangguan saluran WebSocket');
          } else {
            setStatusDetail(detail || 'Saluran real-time terputus');
          }
        },
        onCommitPublished: async (_signal) => {
          if (sessionIdRef.current !== currentSessionId) return;
          if (isRemovedFromGroupRef.current) return;
          setIsTransitioningEpoch(true);
          try {
            const relayRes = await processPendingCommitRelayFlow(
              workerClient,
              roomUuid,
              activeDevUuid,
              { fencing, activeSessionUuid, userId: Number(currentUser.id) }
            );
            if (relayRes.selfRemoved) {
              setIsRemovedFromGroup(true);
              isRemovedFromGroupRef.current = true;
              setHasLocalGroupState(false);
              hasLocalGroupStateRef.current = false;
              setIsTransitioningEpoch(false);
              setSessionDivergenceInfo(null);
              setStatusDetail('Perangkat ini telah dikeluarkan dari grup melalui Remove Commit');
              subscriberRef.current?.unsubscribe();
              return;
            }
            if (relayRes.processed) {
              if (relayRes.isComplete || relayRes.status === 'ACTIVE') {
                setIsTransitioningEpoch(false);
                setHasLocalGroupState(true);
                hasLocalGroupStateRef.current = true;
                setSessionDivergenceInfo(null);
                const refreshed = await fetchRoomDetail(roomUuid, activeDevUuid).catch(() => null);
                if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                  setRoomDetail(refreshed.data);
                }
                if (relayRes.type === 'WELCOME_ACK') {
                  initializeChatSession();
                }
              }
            } else {
              setIsTransitioningEpoch(false);
              if (relayRes.reason?.startsWith('LOCAL_EPOCH_MISMATCH')) {
                setHasLocalGroupState(false);
                hasLocalGroupStateRef.current = false;
                setSessionDivergenceInfo({
                  reason: `Perangkat menerima commit baru namun state lokal tidak selaras (${relayRes.reason}).`,
                  canInitiateNewSession: currentDetail.my_membership?.role === 'mahasiswa',
                });
              }
            }
          } catch (_err: any) {
            setIsTransitioningEpoch(false);
          }
        },
        onMessageDecrypted: (newMsg: DecryptedMessageItem) => {
          if (sessionIdRef.current !== currentSessionId) return;
          setMessages((prev) => {
            const existingIdx = prev.findIndex(
              (m) => m.server_sequence === newMsg.server_sequence
            );
            if (existingIdx !== -1) {
              const existing = prev[existingIdx];
              const existingIsTombstone =
                !!existing.error || isHistoryTombstonePlaintext(existing.plaintext);
              const incomingIsValid =
                !newMsg.error && !isHistoryTombstonePlaintext(newMsg.plaintext);
              // Hanya timpa jika pesan sebelumnya berupa tombstone dan kini pulih menjadi plaintext sah
              if (existingIsTombstone && incomingIsValid) {
                const next = [...prev];
                next[existingIdx] = newMsg;
                return next;
              }
              return prev;
            }
            const updated = [...prev, newMsg].sort(
              (a, b) => a.server_sequence - b.server_sequence
            );
            return updated;
          });
          setTimeout(() => scrollToBottom(true), 100);
        },
        onError: (err: Error) => {
          if (sessionIdRef.current !== currentSessionId) return;
          setStatusDetail(`Error: ${err.message}`);
        },
        onRecoveryRequired: (failedSeq: number) => {
          if (sessionIdRef.current !== currentSessionId) return;
          setStatusDetail(
            `Pemulihan dibutuhkan untuk pesan urutan #${failedSeq}. Pesan baru tetap dapat diproses.`
          );
        },
        onRecoveryStateChange: (state: BchatRecoveryState) => {
          if (sessionIdRef.current !== currentSessionId) return;
          setRecoveryState(state);
        },
      });

      if (sessionIdRef.current !== currentSessionId) {
        subscriber.unsubscribe();
        return;
      }
      subscriberRef.current = subscriber;

      // Inisialisasi kursor subscriber dari IndexedDB GroupState
      await subscriber.initializeFromPersistence();
      if (sessionIdRef.current !== currentSessionId) return;

      // Berlangganan ke private channel Reverb (status CONNECTED baru muncul setelah channel.subscribed())
      subscriber.subscribe();

      // Rekonsiliasi pesan dari REST API via subscriber (Single Source of Truth) untuk menutup celah saat offline
      await subscriber.reconcileFromRest();
      if (sessionIdRef.current !== currentSessionId) return;

      const currentRecState = subscriber.getRecoveryState();
      setRecoveryState(currentRecState);
      const currentSubState = subscriber.getSubscriptionState();
      setConnectionStatus(mapSubscriptionStateToConnectionStatus(currentSubState));
      if (currentRecState.isRecoveryRequired && currentRecState.failedSequence) {
        setStatusDetail(
          `Pemulihan dibutuhkan untuk pesan urutan #${currentRecState.failedSequence}. Pesan baru tetap dapat diproses.`
        );
      } else if (currentSubState === 'SUBSCRIBED') {
        setStatusDetail(
          hasLocalGroupStateRef.current
            ? 'Terhubung aman via E2EE'
            : 'Riwayat obrolan aman dimuat dari penyimpanan lokal (Read-Only History)'
        );
      } else if (currentSubState === 'CONNECTING' || currentSubState === 'RECONNECTING') {
        setStatusDetail('Menghubungkan saluran real-time E2EE...');
      } else if (currentSubState === 'DISCONNECTED') {
        setStatusDetail('Saluran real-time terputus. Menunggu sambungan kembali...');
      }
      setTimeout(() => scrollToBottom(false), 200);
    } catch (err: any) {
      if (sessionIdRef.current !== currentSessionId) return;
      setConnectionStatus('ERROR');
      setInitError(err?.message || 'Gagal menyiapkan sesi obrolan E2EE.');
    }
  }, [selectedRoomUuid, scrollToBottom, resetRoomPresentationState]);

  const teardownActiveRoomTransport = useCallback(() => {
    sessionIdRef.current += 1;
    if (isMountedRef.current) {
      setActiveSessionId(sessionIdRef.current);
    }
    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
    if (messageSyncFallbackTimerRef.current) {
      clearInterval(messageSyncFallbackTimerRef.current);
      messageSyncFallbackTimerRef.current = null;
    }
    if (subscriberRef.current) {
      subscriberRef.current.unsubscribe();
      subscriberRef.current = null;
    }
    if (workerClientRef.current) {
      workerClientRef.current.terminate();
      workerClientRef.current = null;
    }
  }, []);

  // Handler Pemilihan Ruang Bimbingan (Proposal & Skripsi)
  const handleSelectAdvisee = (chosenRoomUuid: string) => {
    const normalizedUuid = chosenRoomUuid.trim();
    manualRoomSelectRef.current = false;
    teardownActiveRoomTransport();
    setIsSelectingAdvisee(false);
    resetRoomPresentationState();
    setRoomSummary(null);
    setRoomDetail(null);
    setSelectedRoomUuid(normalizedUuid);
    router.push(`?room=${encodeURIComponent(normalizedUuid)}`);
  };

  const handleSwitchAdvisee = () => {
    manualRoomSelectRef.current = true;
    teardownActiveRoomTransport();
    setIsSelectingAdvisee(true);
    resetRoomPresentationState();
    setSelectedRoomUuid(null);
    setRoomSummary(null);
    setRoomDetail(null);
    router.push('?');
  };

  const handleHistoryTransferSuccess = useCallback(
    async (
      expectedRoomUuid: string,
      expectedSessionId: number,
      currentDevUuid: string,
      includeSubscriberSync: boolean
    ) => {
      const normalizedExpectedRoom = expectedRoomUuid.toLowerCase();
      const isSameActiveRoom = () =>
        isMountedRef.current &&
        sessionIdRef.current === expectedSessionId &&
        activeRoomUuidRef.current === normalizedExpectedRoom;

      try {
        const freshHistory = await loadEncryptedHistory(currentDevUuid, expectedRoomUuid);
        if (!isSameActiveRoom()) return;

        setMessages(freshHistory);
        if (includeSubscriberSync && subscriberRef.current) {
          await subscriberRef.current.syncFromLocalHistory(freshHistory);
          if (!isSameActiveRoom()) return;
          setRecoveryState(subscriberRef.current.getRecoveryState());
        }
        setIsUnrecoverableActiveRoom(false);
        if (!includeSubscriberSync) {
          setUnrecoverableMode('NONE');
        }
        setConnectionStatus('CONNECTED');
        setTimeout(() => {
          if (isSameActiveRoom()) {
            scrollToBottom(true);
          }
        }, 100);
        if (isSameActiveRoom()) {
          initializeChatSession();
        }
      } catch (_e) {
        // Abaikan jika pemuatan riwayat pasca transfer tertunda
      }
    },
    [initializeChatSession, scrollToBottom]
  );

  // Sinkronkan preloadedDeviceUuid saat Inbox induk menyelesaikan onboarding gate
  useEffect(() => {
    if (embeddedInInbox && preloadedDeviceUuid) {
      setDeviceUuid(preloadedDeviceUuid);
      setOnboardingGate('PASSED');
    }
  }, [embeddedInInbox, preloadedDeviceUuid]);

  // Sinkronkan selectedRoomUuid jika initialRoomUuid berubah dari luar (URL query param / Inbox).
  // Teardown & reset ditangani secara otomatis oleh cleanup/awal initializeChatSession saat
  // selectedRoomUuid berubah, agar tidak membatalkan sesi yang baru dimulai oleh handleSelectAdvisee.
  useEffect(() => {
    const normalizedNext = initialRoomUuid?.trim() || null;
    if (normalizedNext) {
      manualRoomSelectRef.current = false;
      setIsSelectingAdvisee(false);
      setSelectedRoomUuid((prev) => ((prev?.trim() || null) === normalizedNext ? prev : normalizedNext));
      return;
    }

    // Jika initialRoomUuid berubah menjadi null/undefined akibat aksi manual "Ganti Ruang"
    // (handleSwitchAdvisee), pertahankan flag & selector sampai user memilih room baru.
    if (manualRoomSelectRef.current) {
      return;
    }

    if (embeddedInInboxRef.current) {
      setIsSelectingAdvisee(false);
    }
    setSelectedRoomUuid((prev) => (prev === null ? prev : null));
  }, [initialRoomUuid]);

  // Jalankan inisialisasi pada mount saat user.id siap (hanya 1x per mount, kebal terhadap SWR revalidation)
  useEffect(() => {
    if (!user?.id || onboardingGate !== 'PASSED') return;
    initializeChatSession();

    // Cleanup saat unmount atau pergantian sesi
    return () => {
      teardownActiveRoomTransport();
      handshakeInProgressRef.current = false;
    };
  }, [user?.id, onboardingGate, initializeChatSession, teardownActiveRoomTransport]);

  // Polling penyelesaian transisi commit relay jika sedang PENDING_ACKS (Two-Phase Gate Opsi B)
  useEffect(() => {
    if (!isTransitioningEpoch || !roomSummary || !deviceUuid) return;

    let isMounted = true;
    const intervalId = setInterval(async () => {
      try {
        const res = await fetchPendingCommits(roomSummary.room_uuid, deviceUuid);
        const commits = res.data || [];
        const hasPending = commits.some((c) => c.status === 'PENDING_ACKS');
        if (!hasPending) {
          if (!isMounted) return;
          setIsTransitioningEpoch(false);
          const detailRes = await fetchRoomDetail(roomSummary.room_uuid, deviceUuid);
          if (detailRes?.data && isMounted) {
            setRoomDetail(detailRes.data);
          }
          if (workerClientRef.current && fencingRef.current) {
            const restoreRes = await workerClientRef.current.restoreGroupState({
              deviceUuid,
              roomUuid: roomSummary.room_uuid,
              fencing: fencingRef.current,
            });
            if (!isMounted) return;
            const serverEp = parseInt(String(detailRes?.data?.current_epoch ?? ''), 10);
            const localEp = restoreRes.status === 'FOUND' ? parseInt(String(restoreRes.epoch), 10) : NaN;
            const activeSess = detailRes?.data?.active_session?.session_uuid?.toLowerCase() ?? null;
            const restoredSess = restoreRes.sessionUuid?.toLowerCase() ?? null;
            const sessionMatches = !restoredSess || !activeSess || restoredSess === activeSess;

            if (restoreRes.groupActiveStateKind === 'removedFromGroup') {
              setIsRemovedFromGroup(true);
              isRemovedFromGroupRef.current = true;
              setHasLocalGroupState(false);
              hasLocalGroupStateRef.current = false;
              setSessionDivergenceInfo(null);
              setStatusDetail('Perangkat ini telah dicabut dari sesi B-CHAT aktif');
            } else if (restoreRes.status === 'FOUND' && sessionMatches && !isNaN(serverEp) && localEp === serverEp) {
              setHasLocalGroupState(true);
              hasLocalGroupStateRef.current = true;
              setSessionDivergenceInfo(null);
              setStatusDetail('Terhubung aman via E2EE');
            } else {
              setHasLocalGroupState(false);
              hasLocalGroupStateRef.current = false;
              setSessionDivergenceInfo({
                reason: `Transisi commit selesai pada server (Epoch ${detailRes?.data?.current_epoch ?? '?'}), namun GroupState lokal berada pada Epoch ${restoreRes.status === 'FOUND' ? restoreRes.epoch : 'NONE'}.`,
                canInitiateNewSession: detailRes?.data?.my_membership?.role === 'mahasiswa',
              });
            }
          }
        }
      } catch {
        // Abaikan kegagalan jaringan transien
      }
    }, 3000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
    };
  }, [isTransitioningEpoch, roomSummary, deviceUuid]);

  // Watcher otomatis ketika room mengalami divergensi atau menunggu sesi baru/Commit Relay Welcome
  useEffect(() => {
    const activeFloor = roomDetail?.active_session
      ? Math.max(0, (roomDetail.active_session.start_sequence ?? 1) - 1)
      : 0;
    const hasActiveSessionCryptoFailure = Boolean(
      recoveryState?.isRecoveryRequired &&
        recoveryState.unresolvedSequences?.some(
          (u) => u.server_sequence > activeFloor
        )
    );
    const shouldWatch =
      !isRemovedFromGroup &&
      (Boolean(sessionDivergenceInfo) ||
        hasActiveSessionCryptoFailure ||
        (!hasLocalGroupState && roomDetail?.status === 'ACTIVE'));

    if (!shouldWatch || !roomSummary || !deviceUuid || waitingState || isInitiatingSession) {
      return;
    }

    let cancelled = false;
    const initialActiveUuid = roomDetail?.active_session?.session_uuid?.toLowerCase() ?? null;
    const pollTimer = setInterval(async () => {
      if (cancelled || handshakeInProgressRef.current) return;
      try {
        const detailRes = await fetchRoomDetail(roomSummary.room_uuid, deviceUuid);
        if (cancelled) return;
        const latest = detailRes?.data;
        if (!latest) return;

        const nextPending = latest.pending_session;
        const nextActiveUuid = latest.active_session?.session_uuid?.toLowerCase() ?? null;
        if (nextPending?.status === 'PENDING' && nextPending.action_type === 'FETCH_SESSION_CHALLENGE_AND_ACK') {
          initializeChatSession();
          return;
        }
        if (nextActiveUuid && initialActiveUuid && nextActiveUuid !== initialActiveUuid) {
          initializeChatSession();
          return;
        }

        const commitsRes = await fetchPendingCommits(roomSummary.room_uuid, deviceUuid, undefined, true);
        if (cancelled) return;
        const hasRelayForMe = (commitsRes.data || []).some(
          (c) =>
            c.added_device_uuid?.toLowerCase() === deviceUuid.toLowerCase() &&
            (c.status === 'PENDING_ACKS' || (c.status === 'ACTIVE' && !!(c as any).welcome_wire_base64))
        );
        if (hasRelayForMe && !hasLocalGroupStateRef.current) {
          initializeChatSession();
        }
      } catch {
        // Abaikan error polling jaringan sementara
      }
    }, 4000);

    return () => {
      cancelled = true;
      clearInterval(pollTimer);
    };
  }, [
    sessionDivergenceInfo,
    recoveryState,
    hasLocalGroupState,
    roomDetail?.status,
    roomDetail?.active_session?.session_uuid,
    roomDetail?.active_session?.start_sequence,
    roomSummary,
    deviceUuid,
    waitingState,
    isInitiatingSession,
    initializeChatSession,
  ]);

  // Perbarui deteksi perangkat sumber tepercaya setelah proses pairing atau perubahan perangkat
  const refreshTransferSourceDevices = useCallback(async () => {
    if (!deviceUuid) return;
    try {
      const devStatusRes = await getDeviceStatus();
      const activeList =
        devStatusRes.data.active_devices ??
        (devStatusRes.data.active_device ? [devStatusRes.data.active_device] : []);
      const eligibleSources = activeList.filter(
        (d) =>
          d.device_uuid.toLowerCase() !== deviceUuid.toLowerCase() &&
          d.status === 'ACTIVE' &&
          d.is_trusted === true
      );
      setHasTransferSourceDevices(eligibleSources.length > 0);
    } catch {
      // Abaikan kegagalan sementara saat memuat status perangkat
    }
  }, [deviceUuid]);

  // Polling deteksi transfer riwayat masuk untuk perangkat sumber yang eligible (Tahap 2B)
  // HANYA berjalan bila perangkat sudah lulus onboarding, terhubung dengan GroupState lokal valid,
  // tidak berada pada alur First Device Initialization / recovery / waiting, dan memiliki peer tepercaya lain.
  useEffect(() => {
    if (historyTransferPollingTimerRef.current) {
      clearInterval(historyTransferPollingTimerRef.current);
      historyTransferPollingTimerRef.current = null;
    }

    const capturedRoomUuid = roomSummary?.room_uuid ? roomSummary.room_uuid.toLowerCase() : null;

    const canPoll = shouldPollIncomingHistoryTransfers({
      deviceUuid,
      userId: user?.id ? Number(user.id) : null,
      onboardingGate,
      connectionStatus,
      hasTransferSourceDevices,
      hasLocalGroupState,
      isUnrecoverableActiveRoom,
      hasWaitingState: Boolean(waitingState),
      isHistoryTransferModalOpen,
      hasIncomingTransferRequest: Boolean(incomingTransferRequest),
    });

    if (!canPoll || !deviceUuid || !capturedRoomUuid || isSelectingAdvisee) {
      return;
    }

    let isMounted = true;
    const activePollDeviceUuid = deviceUuid;
    const capturedSessionId = sessionIdRef.current;

    const checkIncomingTransfers = async () => {
      if (!isMounted || !isMountedRef.current || historyTransferInFlightRef.current) return;
      if (
        sessionIdRef.current !== capturedSessionId ||
        activeRoomUuidRef.current !== capturedRoomUuid
      ) {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

      historyTransferInFlightRef.current = true;
      try {
        const res = await fetchPendingHistoryTransfers(activePollDeviceUuid);
        if (
          !isMounted ||
          !isMountedRef.current ||
          sessionIdRef.current !== capturedSessionId ||
          activeRoomUuidRef.current !== capturedRoomUuid
        ) {
          return;
        }
        const pending = res.data || [];
        if (pending.length > 0) {
          const activePending = pending.find(
            (t) =>
              t.status === 'REQUESTED' &&
              (!t.room_uuid || t.room_uuid.toLowerCase() === capturedRoomUuid)
          );
          if (activePending) {
            setIncomingTransferRequest(activePending);
          }
        }
      } catch (_e) {
        // Abaikan kegagalan jaringan berkala saat polling
      } finally {
        historyTransferInFlightRef.current = false;
      }
    };

    checkIncomingTransfers();
    historyTransferPollingTimerRef.current = setInterval(checkIncomingTransfers, 10000);

    return () => {
      isMounted = false;
      if (historyTransferPollingTimerRef.current) {
        clearInterval(historyTransferPollingTimerRef.current);
        historyTransferPollingTimerRef.current = null;
      }
    };
  }, [
    deviceUuid,
    roomSummary?.room_uuid,
    isSelectingAdvisee,
    user?.id,
    onboardingGate,
    connectionStatus,
    hasTransferSourceDevices,
    hasLocalGroupState,
    isUnrecoverableActiveRoom,
    waitingState,
    isHistoryTransferModalOpen,
    incomingTransferRequest,
  ]);

  // Fallback rekonsiliasi REST berkala (12 detik) + saat tab kembali visible / jaringan kembali online.
  // Hanya berjalan saat room ACTIVE dengan GroupState lokal valid, tidak tumpang tindih dengan
  // rekonsiliasi yang sedang berjalan, menggunakan cursor & session_uuid aktif, dan berhenti saat unmount/keluar room.
  useEffect(() => {
    if (messageSyncFallbackTimerRef.current) {
      clearInterval(messageSyncFallbackTimerRef.current);
      messageSyncFallbackTimerRef.current = null;
    }

    const isRoomActive = roomDetail?.status === 'ACTIVE' && Boolean(roomSummary?.room_uuid);
    const canAttachFallback =
      isRoomActive &&
      onboardingGate === 'PASSED' &&
      hasLocalGroupState &&
      !isUnrecoverableActiveRoom &&
      !waitingState;

    if (!canAttachFallback) {
      return;
    }

    let isMounted = true;

    const triggerFallbackReconcile = async () => {
      if (!isMounted) return;
      const activeSubscriber = subscriberRef.current;
      const isDocumentVisible =
        typeof document === 'undefined' ? true : document.visibilityState === 'visible';
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

      const allowed = shouldRunMessageSyncFallback({
        isRoomActive,
        onboardingGate,
        hasLocalGroupState,
        isUnrecoverableActiveRoom,
        hasWaitingState: Boolean(waitingState),
        isDocumentVisible,
        isOnline,
        hasActiveSubscriber: Boolean(activeSubscriber),
        isSubscriberUnsubscribed:
          !activeSubscriber || activeSubscriber.getSubscriptionState() === 'UNSUBSCRIBED',
        isReconciling: Boolean(activeSubscriber?.getIsReconciling()),
        isFallbackInFlight: messageSyncFallbackInFlightRef.current,
      });

      if (!allowed || !activeSubscriber) {
        return;
      }

      messageSyncFallbackInFlightRef.current = true;
      try {
        await activeSubscriber.reconcileFromRest({ retryUnresolved: false });
      } catch (_err) {
        // Error ditangani secara terpusat melalui callback onError subscriber
      } finally {
        messageSyncFallbackInFlightRef.current = false;
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void triggerFallbackReconcile();
      }
    };

    const handleOnline = () => {
      void triggerFallbackReconcile();
    };

    messageSyncFallbackTimerRef.current = setInterval(() => {
      void triggerFallbackReconcile();
    }, MESSAGE_SYNC_FALLBACK_INTERVAL_MS);

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
    }

    return () => {
      isMounted = false;
      if (messageSyncFallbackTimerRef.current) {
        clearInterval(messageSyncFallbackTimerRef.current);
        messageSyncFallbackTimerRef.current = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
      }
    };
  }, [
    roomSummary?.room_uuid,
    roomDetail?.status,
    roomDetail?.active_session?.session_uuid,
    onboardingGate,
    hasLocalGroupState,
    isUnrecoverableActiveRoom,
    waitingState,
  ]);

  // ---------------------------------------------------------------------------
  // MANAJEMEN LAMPIRAN E2EE (STAGE 4)
  // ---------------------------------------------------------------------------

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(e.target.files || []);
    if (selectedFiles.length === 0) return;

    setAttachmentError(null);

    // Validasi jumlah berkas total
    const combinedCount = pendingFiles.length + selectedFiles.length;
    if (combinedCount > ATTACHMENT_CANONICAL.MAX_ATTACHMENT_COUNT) {
      setAttachmentError(
        `Maksimal ${ATTACHMENT_CANONICAL.MAX_ATTACHMENT_COUNT} berkas per pesan (saat ini ${pendingFiles.length}, dipilih ${selectedFiles.length}).`
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    // Validasi tiap berkas individual
    for (const file of selectedFiles) {
      if (file.size === 0) {
        setAttachmentError(`Berkas "${file.name}" berukuran 0 byte. Berkas kosong ditolak mutlak.`);
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
      if (file.size > ATTACHMENT_CANONICAL.MAX_FILE_SIZE_BYTES) {
        setAttachmentError(
          `Berkas "${file.name}" (${formatAttachmentSize(file.size)}) melebihi batas maksimal 10 MB per berkas.`
        );
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
    }

    // Validasi ukuran total gabungan
    const currentTotalSize = pendingFiles.reduce((acc, f) => acc + f.size, 0);
    const newTotalSize = selectedFiles.reduce((acc, f) => acc + f.size, 0);
    if (currentTotalSize + newTotalSize > ATTACHMENT_CANONICAL.MAX_TOTAL_SIZE_BYTES) {
      setAttachmentError(
        `Total ukuran berkas (${formatAttachmentSize(currentTotalSize + newTotalSize)}) melebihi kuota 25 MB per pesan.`
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setPendingFiles((prev) => [...prev, ...selectedFiles]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleRemovePendingFile = (indexToRemove: number) => {
    setPendingFiles((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    setAttachmentError(null);
  };

  const handleDownloadAttachment = async (
    msg: DecryptedMessageItem,
    att: BchatAttachmentItemManifest
  ) => {
    if (!roomSummary) return;
    if (!att.cekBase64 && !workerClientRef.current) return;

    const downloadSessionId = sessionIdRef.current;
    const downloadRoomUuid = roomSummary.room_uuid.toLowerCase();
    const isCurrentDownloadSession = () =>
      isMountedRef.current &&
      sessionIdRef.current === downloadSessionId &&
      activeRoomUuidRef.current === downloadRoomUuid;

    const key = `${msg.message_uuid}_${att.attachmentUuid}`;

    // Jika sudah ready dengan blobUrl yang masih dimiliki sesi ini, buka / simpan langsung
    const currentStatus = downloadStateMap[key];
    if (
      currentStatus?.status === 'READY' &&
      currentStatus.blobUrl &&
      activeBlobUrlsRef.current.has(currentStatus.blobUrl)
    ) {
      const link = document.createElement('a');
      link.href = currentStatus.blobUrl;
      link.download = att.fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    setDownloadStateMap((prev) => ({
      ...prev,
      [key]: { status: 'DOWNLOADING', percent: 0 },
    }));

    try {
      const preDerivedCekBytes = att.cekBase64
        ? Uint8Array.from(atob(att.cekBase64), (c) => c.charCodeAt(0))
        : undefined;

      const assembledBytes = await BchatAttachmentCoordinator.downloadAttachment({
        roomUuid: roomSummary.room_uuid,
        messageUuid: msg.message_uuid,
        attachmentUuid: att.attachmentUuid,
        uploadSessionId: att.uploadSessionId,
        totalChunks: att.totalChunks,
        expectedTotalSize: att.fileSizeBytes,
        expectedFileSha256: att.fileHashSha256,
        deviceUuid: deviceUuid ?? undefined,
        workerClient: workerClientRef.current,
        preDerivedCekBytes,
        onProgress: (p) => {
          if (!isCurrentDownloadSession()) return;
          setDownloadStateMap((prev) => ({
            ...prev,
            [key]: {
              status: p.percent === 100 ? 'VERIFYING' : 'DOWNLOADING',
              percent: p.percent,
            },
          }));
        },
      });

      if (!isCurrentDownloadSession()) return;

      setDownloadStateMap((prev) => ({
        ...prev,
        [key]: { status: 'VERIFYING', percent: 100 },
      }));

      const blob = new Blob([assembledBytes as unknown as BlobPart], {
        type: att.mimeType || 'application/octet-stream',
      });
      const blobUrl = URL.createObjectURL(blob);

      if (!isCurrentDownloadSession()) {
        URL.revokeObjectURL(blobUrl);
        return;
      }

      activeBlobUrlsRef.current.add(blobUrl);

      setDownloadStateMap((prev) => ({
        ...prev,
        [key]: { status: 'READY', blobUrl },
      }));

      // Otomatis picu download
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = att.fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err: any) {
      if (!isCurrentDownloadSession()) return;
      setDownloadStateMap((prev) => ({
        ...prev,
        [key]: {
          status: 'ERROR',
          error: err?.message || 'Gagal mengunduh atau memverifikasi berkas.',
        },
      }));
    }
  };

  // ---------------------------------------------------------------------------
  // PENGIRIMAN PESAN
  // ---------------------------------------------------------------------------

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    const text = inputText.trim();
    const hasPendingFiles = pendingFiles.length > 0;

    if (!text && !hasPendingFiles) {
      return;
    }

    if (
      isSending ||
      isTransitioningEpoch ||
      !roomSummary ||
      !deviceUuid ||
      !workerClientRef.current ||
      !fencingRef.current ||
      roomDetail?.status !== 'ACTIVE' ||
      connectionStatus !== 'CONNECTED'
    ) {
      return;
    }

    if (isTransitioningEpoch) {
      setSendError(
        'Ruang obrolan sedang menyinkronkan transisi kunci multi-device (MLS Commit Relay). Pengiriman pesan ditahan sementara.'
      );
      return;
    }

    if (isRemovedFromGroup) {
      setSendError(
        'Perangkat ini telah dikeluarkan dari grup enkripsi E2EE (Remove Commit). Pengiriman pesan dihentikan; riwayat pesan sebelumnya tetap dapat dibaca.'
      );
      return;
    }

    if (roomDetail?.eviction_gate?.has_blocking_eviction) {
      setSendError(
        'Pengiriman pesan ditahan karena masih ada pencabutan perangkat yang menunggu pengeluaran kriptografis (Remove Commit / rotasi sesi).'
      );
      return;
    }

    if (!hasLocalGroupState) {
      setSendError(
        'Perangkat ini berada dalam status Read-Only History dan belum memiliki MLS GroupState aktif untuk mengirim pesan.'
      );
      return;
    }

    const sendSessionId = sessionIdRef.current;
    const sendRoomUuid = roomSummary.room_uuid;
    const sendNormalizedRoomUuid = sendRoomUuid.toLowerCase();
    const sendDeviceUuid = deviceUuid;
    const sendWorkerClient = workerClientRef.current;
    const sendFencing = fencingRef.current;
    const sendRole = roomDetail?.my_membership?.role;
    const filesToSend = [...pendingFiles];

    const isCurrentSendSession = () =>
      isMountedRef.current &&
      sessionIdRef.current === sendSessionId &&
      activeRoomUuidRef.current === sendNormalizedRoomUuid;

    setSendingSessionMap((prev) => ({
      ...prev,
      [sendSessionId]: true,
    }));
    setSendError(null);
    setAttachmentError(null);

    try {
      const clientMessageUuid =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : 'msg_' + Date.now();

      let messageContentType: 1 | 2 = 1;
      let finalPlaintext = text;
      let attachmentUuids: string[] = [];

      if (filesToSend.length > 0) {
        messageContentType = 2; // ATTACHMENT_MANIFEST
        const manifestAttachments: BchatAttachmentItemManifest[] = [];

        for (let i = 0; i < filesToSend.length; i++) {
          const file = filesToSend[i];
          const attachmentUuid =
            typeof crypto !== 'undefined' && crypto.randomUUID
              ? crypto.randomUUID()
              : 'att_' + Date.now() + '_' + i;

          if (isCurrentSendSession()) {
            setUploadProgress({
              currentFileIndex: i + 1,
              totalFiles: filesToSend.length,
              percent: 0,
              status: `Mengunggah berkas ${i + 1} dari ${filesToSend.length} (${file.name})...`,
            });
          }

          const fileBytes = new Uint8Array(await file.arrayBuffer());

          const uploadRes = await BchatAttachmentCoordinator.uploadAttachment({
            roomUuid: sendRoomUuid,
            messageUuid: clientMessageUuid,
            attachmentUuid,
            fileBytes,
            fileName: file.name,
            deviceUuid: sendDeviceUuid,
            workerClient: sendWorkerClient,
            onProgress: (p) => {
              if (!isCurrentSendSession()) return;
              setUploadProgress({
                currentFileIndex: i + 1,
                totalFiles: filesToSend.length,
                percent: p.percent,
                status: `Mengunggah berkas ${i + 1} dari ${filesToSend.length} (${p.percent}%)...`,
              });
            },
          });

          let cekBase64: string | undefined;
          if (uploadRes.cekBytes && uploadRes.cekBytes.length === ATTACHMENT_CANONICAL.CEK_LENGTH_BYTES) {
            let bin = '';
            for (let b = 0; b < uploadRes.cekBytes.length; b++) {
              bin += String.fromCharCode(uploadRes.cekBytes[b]);
            }
            cekBase64 = btoa(bin);
          }

          manifestAttachments.push({
            attachmentUuid: uploadRes.attachmentUuid,
            uploadSessionId: uploadRes.sessionUuid,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            fileSizeBytes: uploadRes.plaintextBytes,
            totalChunks: uploadRes.totalChunks,
            fileHashSha256: uploadRes.fileHashSha256,
            ...(cekBase64 ? { cekBase64 } : {}),
          });
        }

        attachmentUuids = manifestAttachments.map((a) => a.attachmentUuid);

        const manifest: BchatAttachmentManifest = {
          version: '1.0.0',
          type: 'ATTACHMENT_MANIFEST',
          text: text || undefined,
          attachments: manifestAttachments,
        };

        finalPlaintext = JSON.stringify(manifest);
      }

      const sendResult = await sendApplicationMessageFlow({
        roomUuid: sendRoomUuid,
        plaintext: finalPlaintext,
        deviceUuid: sendDeviceUuid,
        workerRpc: sendWorkerClient,
        fencing: sendFencing,
        clientMessageUuid,
        contentType: messageContentType,
        ...(messageContentType === 2 ? { attachmentUuids } : {}),
      });

      if (!isCurrentSendSession()) {
        return;
      }

      const newMsgItem: DecryptedMessageItem = {
        server_sequence: sendResult.messageData.server_sequence,
        message_uuid: sendResult.clientMessageUuid,
        sender_id: Number(user?.id),
        epoch: parseInt(sendResult.epoch, 10),
        generation: 0,
        content_type: messageContentType,
        is_self: true,
        plaintext: finalPlaintext,
        client_sent_at: sendResult.messageData.client_sent_at,
        created_at: sendResult.messageData.created_at,
      };

      setMessages((prev) => {
        if (prev.some((m) => m.server_sequence === newMsgItem.server_sequence)) {
          return prev;
        }
        return [...prev, newMsgItem].sort(
          (a, b) => a.server_sequence - b.server_sequence
        );
      });

      if (subscriberRef.current) {
        subscriberRef.current.markSequenceProcessed(newMsgItem.server_sequence);
      }

      setInputText('');
      setPendingFiles([]);
      setUploadProgress(null);
      setTimeout(() => {
        if (isCurrentSendSession()) {
          scrollToBottom(true);
        }
      }, 50);
    } catch (err: any) {
      if (!isCurrentSendSession()) {
        return;
      }
      if (
        err?.errorCode === 'EPOCH_MISMATCH' ||
        (err?.statusCode === 422 &&
          typeof err?.message === 'string' &&
          err.message.toLowerCase().includes('epoch'))
      ) {
        setHasLocalGroupState(false);
        hasLocalGroupStateRef.current = false;
        setSessionDivergenceInfo({
          reason:
            err?.message ||
            'Epoch GroupState lokal tidak sinkron dengan server (422 EPOCH_MISMATCH). Pengiriman dinonaktifkan untuk melindungi konsistensi grup.',
          canInitiateNewSession: sendRole === 'mahasiswa',
        });
      } else if (
        err instanceof BchatApiError &&
        (err.errorCode === 'ROOM_TRANSITIONING_EVICTION' ||
          err.errorCode === 'ROOM_REQUIRES_SESSION_ROTATION' ||
          err.errorCode === 'ROOM_REQUIRES_DEVICE_ONBOARDING' ||
          err.errorCode === 'ROOM_TRANSITIONING_EPOCH')
      ) {
        fetchRoomDetail(sendRoomUuid, sendDeviceUuid)
          .then((res) => {
            if (res?.data && isCurrentSendSession()) {
              setRoomDetail(res.data);
            }
          })
          .catch(() => {});
      }
      setSendError(err?.message || 'Pesan gagal dikirim. Periksa koneksi Anda.');
    } finally {
      if (isMountedRef.current) {
        setSendingSessionMap((prev) => {
          if (!prev[sendSessionId]) return prev;
          const next = { ...prev };
          delete next[sendSessionId];
          return next;
        });
        if (isCurrentSendSession()) {
          setUploadProgress(null);
        }
      }
    }
  };

  // Handler eksplisit pengguna untuk menginisiasi sesi aman generasi baru (Multi-Generation Session)
  const handleInitiateNewSession = async () => {
    if (
      isInitiatingSession ||
      handshakeInProgressRef.current ||
      !workerClientRef.current ||
      !fencingRef.current ||
      !deviceUuid ||
      !roomSummary
    ) {
      return;
    }

    setIsInitiatingSession(true);
    setSessionInitError(null);
    handshakeInProgressRef.current = true;

    try {
      await initiateNextSessionHandshakeFlow(
        workerClientRef.current,
        roomSummary.room_uuid,
        deviceUuid,
        { fencing: fencingRef.current, allowSessionRotation: true }
      );

      setIsUnrecoverableActiveRoom(false);
      setUnrecoverableMode('NONE');
      setPendingWelcomeRecoveryInfo(null);
      setSessionDivergenceInfo(null);
      setShowNewSessionConfirm(false);
      initializeChatSession();
    } catch (err: any) {
      let msg = 'Gagal menginisiasi sesi aman baru.';
      if (err instanceof BchatHandshakeCoordinatorError) {
        if (err.errorCode === 'FETCH_PARTNER_KEY_PACKAGE_FAILED') {
          msg =
            'Dosen pembimbing belum memiliki paket kunci aktif di server. Pastikan dosen sudah membuka halaman B-CHAT dan mengaktifkan perangkatnya.';
        } else if (err.errorCode === 'SESSION_WELCOME_RATE_LIMITED') {
          msg = err.message;
        } else if (err.errorCode === 'PENDING_WELCOME_OUTBOX_MISSING') {
          msg = err.message;
        } else {
          msg = err.message;
        }
      } else if (err?.message) {
        msg = err.message;
      }
      setSessionInitError(msg);
    } finally {
      setIsInitiatingSession(false);
      handshakeInProgressRef.current = false;
    }
  };

  const handleRetryRecovery = async () => {
    if (!subscriberRef.current || isRetryingRecovery) return;
    setIsRetryingRecovery(true);
    try {
      await subscriberRef.current.retryRecovery();
      const updatedState = subscriberRef.current.getRecoveryState();
      setRecoveryState(updatedState);
      if (!updatedState.isRecoveryRequired) {
        setStatusDetail(
          hasLocalGroupStateRef.current
            ? 'Terhubung aman via E2EE'
            : 'Riwayat obrolan aman dimuat dari penyimpanan lokal (Read-Only History)'
        );
      }
    } finally {
      setIsRetryingRecovery(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  // ---------------------------------------------------------------------------
  // RENDER: ERROR / LOADING AWAL
  // ---------------------------------------------------------------------------

  // Gate: Tampilkan onboarding jika perangkat belum terdaftar / perlu registrasi
  if (onboardingGate === 'PENDING' || onboardingGate === 'ONBOARDING') {
    return (
      <BchatDeviceOnboarding
        currentUser={user ? { id: user.id, email: user.email, role: user.role } : null}
        onDeviceReady={(devUuid) => {
          setDeviceUuid(devUuid);
          setOnboardingGate('PASSED');
        }}
        onCancel={onBack}
        workerRpc={workerClientRef.current}
      />
    );
  }

  // Gate: Tampilkan pairing jika perangkat aktif namun belum tepercaya (Tahap 2A)
  if (onboardingGate === 'PAIRING' && deviceUuid) {
    return (
      <BchatDevicePairingGate
        deviceUuid={deviceUuid}
        onPairingApproved={() => {
          // Kembali ke ONBOARDING agar KeyPackage langsung dipublikasikan setelah perangkat tepercaya
          setOnboardingGate('ONBOARDING');
        }}
        onCancel={onBack}
      />
    );
  }

  // Layar Pemilih Ruang Bimbingan (Proposal & Skripsi)
  if (isSelectingAdvisee && !roomSummary) {
    return (
      <div className="p-6 sm:p-8 bg-white rounded-3xl border border-slate-200/80 shadow-sm max-w-2xl mx-auto my-8 font-sans space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 shadow-2xs">
              <User className="w-6 h-6 text-emerald-600" />
            </div>
            <div>
              <h2 className="font-bold text-base text-slate-900">Pilih Ruang Bimbingan</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Pilih ruang bimbingan Proposal atau Skripsi yang ingin dibuka:
              </p>
            </div>
          </div>
          {onBack && (
            <button
              onClick={onBack}
              className="px-3 py-1.5 border border-slate-200 text-slate-600 hover:bg-slate-50 rounded-xl text-xs font-semibold transition cursor-pointer"
            >
              Kembali
            </button>
          )}
        </div>

        <div className="divide-y divide-slate-100 border border-slate-100 rounded-2xl overflow-hidden">
          {availableProposalRooms.map((room) => {
            const partnerName = room.partner?.name || 'Mitra Bimbingan';
            const judul = room.assignment?.judul_skripsi || 'Bimbingan Tugas Akhir';
            const isActive = room.status === 'ACTIVE';
            const normalizedStage = (room.tahap || '').trim().toLowerCase();
            const stageLabel =
              normalizedStage === 'skripsi'
                ? 'Skripsi'
                : normalizedStage === 'proposal'
                ? 'Proposal'
                : room.tahap || 'Bimbingan';
            const advisorOrderLabel =
              typeof room.pembimbing_ke === 'number' && room.pembimbing_ke > 0
                ? ` • Pembimbing ${room.pembimbing_ke}`
                : '';
            const stageBadgeText = `${stageLabel}${advisorOrderLabel}`;

            return (
              <button
                key={room.room_uuid}
                onClick={() => handleSelectAdvisee(room.room_uuid)}
                className="w-full text-left p-4 hover:bg-emerald-50/50 transition flex items-center justify-between gap-4 group cursor-pointer"
              >
                <div className="min-w-0 flex items-center gap-3.5">
                  <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-2xs">
                    {partnerName.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-bold text-xs text-slate-900 group-hover:text-emerald-700 transition truncate">
                        {partnerName}
                      </p>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          normalizedStage === 'skripsi'
                            ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                            : 'bg-sky-50 text-sky-700 border border-sky-200'
                        }`}
                      >
                        {stageBadgeText}
                      </span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          isActive
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-amber-50 text-amber-700 border border-amber-200'
                        }`}
                      >
                        {isActive ? 'Aktif' : 'Menunggu Jabat Tangan'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5" title={judul}>
                      {judul}
                    </p>
                  </div>
                </div>

                <div className="shrink-0 flex items-center gap-1.5 text-xs font-bold text-emerald-600 group-hover:translate-x-1 transition">
                  <span>Buka Chat</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Layar Tunggu (Mahasiswa menunggu konfirmasi dosen, Dosen menunggu inisiasi mahasiswa, dsb.)
  // Wajib memblokir masuk ruang chat normal meskipun riwayat lokal sudah tersedia (mis. saat menunggu ACK Gen 3).
  if (waitingState) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[500px] p-8 text-center bg-white rounded-3xl border border-slate-100 shadow-sm space-y-4 max-w-lg mx-auto my-12 font-sans">
        <div className="relative">
          <div className="w-16 h-16 rounded-3xl bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-600 shadow-sm">
            <Clock className="w-8 h-8 text-amber-600 animate-pulse" />
          </div>
          <div className="absolute -bottom-1 -right-1 p-1 bg-white rounded-full shadow">
            <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
          </div>
        </div>
        <div>
          <h3 className="font-bold text-slate-800 text-base">{waitingState.title}</h3>
          <p className="text-xs text-slate-500 mt-2 leading-relaxed max-w-md mx-auto">{waitingState.message}</p>
        </div>
        <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-50 border border-slate-200/80 rounded-full text-[11px] text-slate-500">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
          <span>Memeriksa status secara otomatis setiap 5 detik...</span>
        </div>
        <div className="pt-2 flex justify-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="px-4 py-2 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-50 transition"
            >
              Kembali
            </button>
          )}
          <button
            onClick={initializeChatSession}
            className="px-4 py-2 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-700 transition flex items-center gap-1.5 shadow-sm"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Periksa Status Sekarang
          </button>
        </div>
      </div>
    );
  }

  // Layar Pemulihan Partial State: Room ACTIVE + GroupState lokal FOUND + Pending Session (PUBLISH_SESSION_WELCOME)
  // Memblokir masuk ke ruang chat normal hingga publikasi Welcome sesi tertunda selesai dan dikonfirmasi dosen,
  // termasuk bila lastProcessedSequence > 0 atau riwayat lokal sudah tersedia.
  if (
    isUnrecoverableActiveRoom &&
    unrecoverableMode === 'PENDING_WELCOME_RECOVERY'
  ) {
    const targetGen =
      pendingWelcomeRecoveryInfo?.generationNumber ??
      roomDetail?.pending_session?.generation_number;
    const targetSessionUuid =
      pendingWelcomeRecoveryInfo?.sessionUuid ??
      roomDetail?.pending_session?.session_uuid ??
      '';

    return (
      <div className="p-8 text-center bg-white rounded-3xl border border-amber-200 shadow-sm space-y-5 max-w-lg mx-auto my-12 font-sans">
        <div className="w-14 h-14 mx-auto rounded-3xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
          <ShieldAlert className="w-7 h-7" />
        </div>
        <div>
          <h3 className="font-bold text-slate-800 text-base">
            Pemulihan Publikasi Welcome Sesi Tertunda
          </h3>
          <p className="text-xs text-slate-600 mt-2 leading-relaxed">
            Sesi aman E2EE{targetGen ? ` Generasi #${targetGen}` : ''} sudah terbentuk secara lokal
            pada perangkat ini, namun publikasi pesan Welcome ke server belum selesai (misalnya
            akibat pembatasan sementara server). Ruang obrolan belum dapat digunakan hingga
            publikasi Welcome selesai dan dikonfirmasi oleh dosen pembimbing.
          </p>
          <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-xl text-left text-[11px] text-slate-600 space-y-1">
            <p className="font-semibold text-slate-700 flex items-center gap-1">
              <Lock className="w-3.5 h-3.5 text-amber-600" /> Pemulihan Idempoten &amp; Aman:
            </p>
            <p>
              Sistem akan menggunakan kembali sesi tertunda yang sama beserta payload Welcome asli
              dari outbox lokal tanpa membuat generasi sesi baru dan tanpa meregenerasi GroupState
              maupun kunci enkripsi.
            </p>
            {targetSessionUuid && (
              <p className="text-[10px] text-slate-500 font-mono break-all pt-1">
                Sesi tertunda: {targetSessionUuid}
              </p>
            )}
          </div>
        </div>

        {sessionInitError && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 text-left flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{sessionInitError}</span>
          </div>
        )}

        <div className="pt-1 flex flex-col sm:flex-row justify-center gap-3">
          <button
            type="button"
            onClick={handleInitiateNewSession}
            disabled={isInitiatingSession}
            className="px-5 py-2.5 bg-amber-600 text-white text-xs font-bold rounded-xl hover:bg-amber-700 disabled:opacity-60 transition shadow-sm flex items-center justify-center gap-2 cursor-pointer"
          >
            {isInitiatingSession ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Mempublikasikan Ulang Welcome...</span>
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Publikasikan Ulang Welcome Sesi</span>
              </>
            )}
          </button>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              disabled={isInitiatingSession}
              className="px-5 py-2.5 bg-slate-100 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-200 transition shadow-sm"
            >
              Kembali ke Menu Bimbingan
            </button>
          )}
        </div>
      </div>
    );
  }

  // Layar Kondisi C (Mahasiswa perangkat pertama tanpa perangkat sumber): Inisiasi Sesi Aman Baru
  if (
    isUnrecoverableActiveRoom &&
    unrecoverableMode === 'FIRST_DEVICE_INIT_MAHASISWA' &&
    messages.length === 0
  ) {
    const hasPendingWithoutChallenge =
      roomDetail?.pending_session?.action_type === 'PUBLISH_SESSION_WELCOME';

    return (
      <div className="p-8 text-center bg-white rounded-3xl border border-emerald-200 shadow-sm space-y-5 max-w-lg mx-auto my-12 font-sans">
        <div className="w-14 h-14 mx-auto rounded-3xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600">
          <ShieldCheck className="w-7 h-7" />
        </div>
        <div>
          <h3 className="font-bold text-slate-800 text-base">
            Inisiasi Sesi Kriptografi Perangkat Pertama
          </h3>
          <p className="text-xs text-slate-600 mt-2 leading-relaxed">
            Browser ini adalah perangkat aktif pertama Anda dan belum memiliki sesi kriptografi
            lokal (GroupState) untuk ruang bimbingan ini. Mulai sesi E2EE baru agar Anda dan dosen
            pembimbing dapat langsung berkomunikasi secara aman.
          </p>
          <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-xl text-left text-[11px] text-slate-600 space-y-1">
            <p className="font-semibold text-slate-700 flex items-center gap-1">
              <Lock className="w-3.5 h-3.5 text-emerald-600" /> Perlindungan Forward Secrecy MLS:
            </p>
            <p>
              Sistem akan membentuk generasi sesi enkripsi MLS baru yang diverifikasi oleh perangkat
              dosen pembimbing melalui Welcome ACK kriptografis, tanpa menyalin atau membuka kunci
              sesi lama.
            </p>
          </div>
        </div>

        {sessionInitError && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 text-left flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{sessionInitError}</span>
          </div>
        )}

        <div className="pt-1 flex flex-col sm:flex-row justify-center gap-3">
          <button
            type="button"
            onClick={handleInitiateNewSession}
            disabled={isInitiatingSession}
            className="px-5 py-2.5 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition shadow-sm flex items-center justify-center gap-2 cursor-pointer"
          >
            {isInitiatingSession ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Menginisiasi Sesi Aman...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>
                  {hasPendingWithoutChallenge
                    ? 'Lanjutkan Inisiasi Sesi Aman'
                    : 'Inisiasi Sesi Aman Baru'}
                </span>
              </>
            )}
          </button>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              disabled={isInitiatingSession}
              className="px-5 py-2.5 bg-slate-100 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-200 transition shadow-sm"
            >
              Kembali ke Menu Bimbingan
            </button>
          )}
        </div>
      </div>
    );
  }

  // Layar Kondisi B: Room ACTIVE namun GroupState NOT_FOUND + perangkat sumber ACTIVE/TRUSTED tersedia
  if (isUnrecoverableActiveRoom && messages.length === 0) {
    const canExplicitlyInitiateNewSession =
      roomDetail?.my_membership?.role === 'mahasiswa' &&
      roomDetail?.partner?.has_active_device !== false &&
      roomDetail?.partner?.has_key_package !== false;

    return (
      <div className="p-8 text-center bg-white rounded-3xl border border-amber-200 shadow-sm space-y-4 max-w-lg mx-auto my-12 font-sans">
        <div className="w-14 h-14 mx-auto rounded-3xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
          <AlertTriangle className="w-7 h-7" />
        </div>
        <div>
          <h3 className="font-bold text-slate-800 text-base">Sesi Kriptografi Tidak Ditemukan</h3>
          <p className="text-xs text-slate-600 mt-2 leading-relaxed">
            {initError || 'Ruang obrolan ini sudah aktif pada perangkat lain, namun kunci sesi lokal (GroupState) tidak ditemukan pada browser ini.'}
          </p>
          <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-xl text-left text-[11px] text-slate-600 space-y-1">
            <p className="font-semibold text-slate-700 flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-600" /> Perlindungan Forward Secrecy MLS:
            </p>
            <p>
              Untuk mencegah penyadapan, protokol enkripsi E2EE tidak menyalin kunci sesi aktif
              antarperangkat. Anda dapat memindahkan riwayat obrolan aman dari perangkat tepercaya
              Anda yang lain tanpa mengarsipkan sesi yang sedang aktif.
            </p>
          </div>
        </div>

        {sessionInitError && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 text-left flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{sessionInitError}</span>
          </div>
        )}

        <div className="pt-2 flex flex-col sm:flex-row justify-center gap-3">
          {hasTransferSourceDevices && roomSummary && deviceUuid && user && (
            <button
              type="button"
              onClick={() => setIsHistoryTransferModalOpen(true)}
              className="px-5 py-2.5 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-700 transition shadow-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              Sinkronkan Riwayat Chat
            </button>
          )}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="px-5 py-2.5 bg-slate-100 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-200 transition shadow-sm"
            >
              Kembali ke Menu Bimbingan
            </button>
          )}
        </div>

        {/* Opsi eksplisit (dengan peringatan konsekuensi) bila pengguna benar-benar butuh sesi baru */}
        {canExplicitlyInitiateNewSession && (
          <div className="pt-3 border-t border-slate-100 space-y-2.5">
            {!showNewSessionConfirm ? (
              <button
                type="button"
                onClick={() => setShowNewSessionConfirm(true)}
                className="text-[11px] font-semibold text-amber-700 hover:text-amber-800 underline cursor-pointer"
              >
                Perangkat lama tidak dapat diakses? Mulai sesi aman generasi baru
              </button>
            ) : (
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-left space-y-2.5">
                <p className="text-[11px] font-bold text-amber-900">
                  Konfirmasi Pembuatan Sesi Generasi Baru
                </p>
                <p className="text-[11px] text-amber-800 leading-relaxed">
                  Setelah dosen pembimbing menyetujui sesi baru ini, sesi aktif pada perangkat lama
                  akan <strong>diarsipkan (ARCHIVED)</strong>. Pesan lama tetap tersimpan aman dan
                  tidak dihapus, namun percakapan baru akan berjalan pada sesi baru ini.
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewSessionConfirm(false)}
                    disabled={isInitiatingSession}
                    className="px-3 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-white rounded-lg border border-slate-200 transition cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    onClick={handleInitiateNewSession}
                    disabled={isInitiatingSession}
                    className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold rounded-lg transition flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                  >
                    {isInitiatingSession ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Memulai Sesi...</span>
                      </>
                    ) : (
                      <span>Ya, Inisiasi Sesi Aman Baru</span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Modal Transfer Riwayat saat di layar Sesi Kriptografi Tidak Ditemukan */}
        {roomSummary && deviceUuid && user && (() => {
          const modalRoomUuid = roomSummary.room_uuid;
          const modalDeviceUuid = deviceUuid;
          const modalSessionId = activeSessionId;
          return (
            <BchatHistoryTransferModal
              key={modalRoomUuid}
              isOpen={isHistoryTransferModalOpen || Boolean(incomingTransferRequest)}
              onClose={() => {
                setIsHistoryTransferModalOpen(false);
                setIncomingTransferRequest(null);
              }}
              roomUuid={modalRoomUuid}
              currentDeviceUuid={modalDeviceUuid}
              userId={Number(user.id)}
              incomingTransfer={incomingTransferRequest}
              onIncomingHandled={() => setIncomingTransferRequest(null)}
              onTransferSuccess={() =>
                handleHistoryTransferSuccess(modalRoomUuid, modalSessionId, modalDeviceUuid, false)
              }
            />
          );
        })()}
      </div>
    );
  }

  if (connectionStatus === 'INITIALIZING' && messages.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[500px] p-8 text-center bg-white rounded-3xl border border-slate-100 shadow-sm space-y-4 font-sans">
        <div className="relative">
          <div className="w-16 h-16 rounded-3xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 shadow-sm">
            <Lock className="w-8 h-8 animate-pulse text-emerald-600" />
          </div>
          <div className="absolute -bottom-1 -right-1 p-1 bg-white rounded-full shadow">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
          </div>
        </div>
        <div>
          <h3 className="font-bold text-slate-800 text-base">Menyiapkan Ruang Bimbingan E2EE</h3>
          <p className="text-xs text-slate-500 mt-1 max-w-sm">{statusDetail}</p>
        </div>
      </div>
    );
  }

  if (initError && messages.length === 0) {
    return (
      <div className="p-8 text-center bg-white rounded-3xl border border-rose-100 shadow-sm space-y-4 max-w-lg mx-auto my-12 font-sans">
        <div className="w-14 h-14 mx-auto rounded-3xl bg-rose-50 border border-rose-100 flex items-center justify-center text-rose-600">
          <AlertCircle className="w-7 h-7" />
        </div>
        <div>
          <h3 className="font-bold text-slate-800 text-base">Tidak Dapat Membuka Ruang Chat</h3>
          <p className="text-xs text-slate-600 mt-2 leading-relaxed">{initError}</p>
        </div>
        <div className="pt-2 flex justify-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="px-4 py-2 border border-slate-200 text-slate-700 text-xs font-bold rounded-xl hover:bg-slate-50 transition"
            >
              Kembali
            </button>
          )}
          <button
            onClick={initializeChatSession}
            className="px-4 py-2 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-700 transition flex items-center gap-1.5 shadow-sm"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Coba Lagi
          </button>
        </div>
      </div>
    );
  }

  // Identitas Partner & Konteks Tahap Dinamis (Proposal / Skripsi, Dosen / Mahasiswa)
  const effectiveMyRole =
    roomDetail?.my_membership?.role ||
    roomSummary?.my_role ||
    (user?.role === 'dosen' ? 'dosen_pembimbing' : 'mahasiswa');
  const isLecturerViewer = effectiveMyRole === 'dosen_pembimbing';
  const effectiveStageRaw = (roomDetail?.tahap || roomSummary?.tahap || '').trim().toLowerCase();
  const effectiveStageLabel =
    effectiveStageRaw === 'skripsi'
      ? 'Skripsi'
      : effectiveStageRaw === 'proposal'
      ? 'Proposal'
      : 'Bimbingan';
  const effectivePembimbingKe = roomDetail?.pembimbing_ke ?? roomSummary?.pembimbing_ke;
  const effectiveAdvisorOrderLabel =
    typeof effectivePembimbingKe === 'number' && effectivePembimbingKe > 0
      ? ` • Pembimbing ${effectivePembimbingKe}`
      : '';
  const partnerNim = roomSummary?.partner?.nim?.trim() || '';
  const partnerProdi = roomSummary?.partner?.prodi?.trim() || '';
  const partnerName =
    roomDetail?.partner?.name ||
    roomSummary?.partner?.name ||
    (isLecturerViewer ? 'Mahasiswa Bimbingan' : `Dosen Pembimbing ${effectiveStageLabel}`);
  const partnerRole = isLecturerViewer
    ? `Mahasiswa${partnerNim ? ` (${partnerNim})` : ''}${partnerProdi ? ` • ${partnerProdi}` : ''} • ${effectiveStageLabel}${effectiveAdvisorOrderLabel}`
    : `Dosen Pembimbing ${effectiveStageLabel}${effectiveAdvisorOrderLabel}`;
  const judulSkripsi =
    roomDetail?.assignment?.judul_skripsi ||
    roomSummary?.assignment?.judul_skripsi ||
    `Bimbingan ${effectiveStageLabel}`;
  const isArchivedRoomDetail =
    roomDetail?.status === 'ARCHIVED_READONLY' || roomSummary?.status === 'ARCHIVED_READONLY';

  return (
    <div className="flex flex-col h-[calc(90vh-4rem)] max-h-[850px] bg-slate-50/50 rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden font-sans">
      {/* --------------------------------------------------------------------- */}
      {/* HEADER IDENTITAS & STATUS KONEKSI */}
      {/* --------------------------------------------------------------------- */}
      <div className="bg-white px-5 py-3.5 border-b border-slate-100 flex items-center justify-between shrink-0 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          {/* Avatar Dosen */}
          <div className="relative shrink-0">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white font-bold text-sm flex items-center justify-center shadow-sm">
              {partnerName.charAt(0).toUpperCase()}
            </div>
            {/* Status Indicator Dot */}
            <span
              className={`absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full border-2 border-white ${
                connectionStatus === 'CONNECTED'
                  ? 'bg-emerald-500'
                  : connectionStatus === 'RECONNECTING'
                  ? 'bg-amber-500 animate-pulse'
                  : 'bg-rose-500'
              }`}
            />
          </div>

          {/* Nama & Context */}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-sm text-slate-900 truncate leading-tight">
                {partnerName}
              </h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/60 shrink-0">
                <ShieldCheck className="w-3 h-3 text-emerald-600" /> E2EE MLS
              </span>
            </div>
            <p className="text-[11px] text-slate-500 truncate mt-0.5" title={judulSkripsi}>
              {partnerRole} • <span className="text-slate-400">{judulSkripsi}</span>
            </p>
          </div>
        </div>

        {/* Status Pill & Aksi Header */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Tombol Sinkronisasi Riwayat Chat (Tahap 2B) */}
          <button
            onClick={() => setIsHistoryTransferModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1 bg-teal-50 hover:bg-teal-100 text-teal-700 text-[11px] font-bold rounded-full transition cursor-pointer border border-teal-200 shadow-2xs"
            title="Sinkronkan Riwayat Chat dari Perangkat Tepercaya Lain"
          >
            <History className="w-3.5 h-3.5 text-teal-600" />
            <span className="hidden sm:inline">Sinkronkan Riwayat</span>
          </button>

          {/* Tombol Manajemen Perangkat */}
          <button
            onClick={() => setIsDeviceModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold rounded-full transition cursor-pointer"
            title="Kelola Perangkat B-CHAT"
          >
            <Smartphone className="w-3.5 h-3.5 text-slate-500" />
            <span className="hidden sm:inline">Perangkat</span>
          </button>

          {/* Tombol Ganti Ruang (jika pengguna memiliki > 1 ruang bimbingan Proposal/Skripsi dan bukan mode Inbox sidebar) */}
          {!hideSwitchRoomButton && availableProposalRooms.length > 1 && (
            <button
              onClick={handleSwitchAdvisee}
              className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold rounded-full transition cursor-pointer"
              title="Pilih Ruang Bimbingan Lain"
            >
              <User className="w-3.5 h-3.5 text-slate-500" />
              <span className="hidden sm:inline">Ganti Ruang</span>
            </button>
          )}

          {/* Connection Status Pill */}
          <div
            className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold border transition ${
              connectionStatus === 'CONNECTED' && !hasLocalGroupState
                ? 'bg-amber-50 text-amber-700 border-amber-200'
                : connectionStatus === 'CONNECTED'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : connectionStatus === 'RECONNECTING'
                ? 'bg-amber-50 text-amber-700 border-amber-200 animate-pulse'
                : 'bg-rose-50 text-rose-700 border-rose-200'
            }`}
            title={
              connectionStatus === 'CONNECTED' && !hasLocalGroupState
                ? 'Perangkat dalam mode Read-Only History (belum memiliki MLS GroupState aktif)'
                : statusDetail
            }
          >
            <span
              className={`w-2 h-2 rounded-full ${
                connectionStatus === 'CONNECTED' && !hasLocalGroupState
                  ? 'bg-amber-500'
                  : connectionStatus === 'CONNECTED'
                  ? 'bg-emerald-500'
                  : connectionStatus === 'RECONNECTING'
                  ? 'bg-amber-500'
                  : 'bg-rose-500'
              }`}
            />
            <span className="inline">
              {connectionStatus === 'CONNECTED' && !hasLocalGroupState
                ? 'Read-Only History'
                : connectionStatus === 'CONNECTED'
                ? 'Terhubung'
                : connectionStatus === 'RECONNECTING'
                ? 'Menghubungkan...'
                : 'Terputus'}
            </span>
          </div>

          {onBack && (
            <button
              onClick={onBack}
              className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition text-xs font-semibold"
              title="Kembali ke Riwayat"
            >
              Tutup
            </button>
          )}
        </div>
      </div>

      {/* --------------------------------------------------------------------- */}
      {/* DAFTAR PESAN (MESSAGE CONTAINER) */}
      {/* --------------------------------------------------------------------- */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 p-4 sm:p-6 overflow-y-auto space-y-3 relative bg-slate-50/60"
      >
        {/* Banner Kriptografi E2EE */}
        <div className="text-center py-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-white/90 border border-slate-200/80 rounded-full text-[11px] text-slate-500 shadow-2xs">
            <Lock className="w-3 h-3 text-emerald-600" />
            <span>
              {isLecturerViewer
                ? `Pesan dalam obrolan ${effectiveStageLabel} ini terenkripsi end-to-end (RFC 9420 MLS). Hanya Anda dan Mahasiswa Bimbingan yang dapat membacanya.`
                : `Pesan dalam obrolan ${effectiveStageLabel} ini terenkripsi end-to-end (RFC 9420 MLS). Hanya Anda dan Dosen Pembimbing ${effectiveStageLabel} yang dapat membacanya.`}
            </span>
          </div>
        </div>

        {/* Banner Perangkat Dicabut dari Grup via MLS Remove Commit */}
        {isRemovedFromGroup && (
          <div
            data-bchat-removed-from-group-banner="true"
            className="mx-auto max-w-2xl rounded-2xl border border-rose-300 bg-rose-50/95 px-4 py-3 text-xs text-rose-900 shadow-2xs"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold text-rose-950">
                  Perangkat Ini Telah Dicabut dari Grup E2EE (Remove Commit)
                </p>
                <p className="text-[11px] text-rose-800 leading-relaxed">
                  Akses kriptografis perangkat ini telah dikeluarkan dari sesi MLS aktif sehingga tidak dapat mengirim pesan baru, mengunggah lampiran, atau menyetujui handshake lanjutan. Riwayat lokal terenkripsi tetap dipertahankan.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Banner Gate Eviksi Perangkat / Fallback Rotasi Session */}
        {!isRemovedFromGroup && roomDetail?.eviction_gate?.has_blocking_eviction && (
          <div
            data-bchat-eviction-gate-banner="true"
            className="mx-auto max-w-2xl rounded-2xl border border-amber-300 bg-amber-50/95 px-4 py-3 text-xs text-amber-950 shadow-2xs"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-2">
                <p className="font-semibold">
                  {roomDetail.eviction_gate.requires_device_onboarding
                    ? 'Diperlukan Penautan Perangkat Baru Sebelum Melanjutkan'
                    : roomDetail.eviction_gate.fallback_required
                      ? 'Diperlukan Rotasi Sesi Aman Baru (Fallback Eviksi)'
                      : 'Menyelesaikan Pengeluaran Perangkat yang Dicabut (MLS Remove Commit)'}
                </p>
                <p className="text-[11px] text-amber-900 leading-relaxed">
                  {roomDetail.eviction_gate.requires_device_onboarding
                    ? 'Perangkat tepercaya terakhir salah satu anggota telah dicabut. Pengiriman pesan ditahan hingga anggota tersebut menautkan perangkat baru dan sesi aman generasi baru dimulai.'
                    : roomDetail.eviction_gate.fallback_required
                      ? 'Pemetaan kriptografis leaf untuk Remove Commit tidak tersedia pada sesi lama. Mulai rotasi sesi generasi baru untuk mengarsipkan sesi lama dan memutus akses perangkat yang dicabut.'
                      : 'Terdapat perangkat dicabut yang sedang diproses pengeluarannya dari grup enkripsi E2EE.'}
                </p>
                {(roomDetail.eviction_gate.fallback_required ||
                  roomDetail.eviction_gate.requires_device_onboarding) &&
                  roomDetail.my_membership?.role === 'mahasiswa' && (
                    <button
                      type="button"
                      disabled={isInitiatingSession}
                      onClick={handleInitiateNewSession}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold rounded-lg transition disabled:opacity-50 cursor-pointer"
                    >
                      {isInitiatingSession ? 'Memulai Sesi Baru...' : 'Mulai Sesi Aman Generasi Baru'}
                    </button>
                  )}
              </div>
            </div>
          </div>
        )}

        {/* Banner Divergensi Sesi / Fail-Closed Sync + Aksi Rotasi Generasi Baru */}
        {!isRemovedFromGroup && (sessionDivergenceInfo ||
          (recoveryState?.isRecoveryRequired &&
            recoveryState.unresolvedSequences.some(
              (u) =>
                u.server_sequence >
                (roomDetail?.active_session
                  ? Math.max(0, (roomDetail.active_session.start_sequence ?? 1) - 1)
                  : 0)
            ))) && (
          <div
            data-bchat-divergence-banner="true"
            className="mx-auto max-w-2xl rounded-2xl border border-rose-300 bg-rose-50/95 px-4 py-3 text-xs text-rose-900 shadow-2xs"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-2">
                <p className="font-semibold text-rose-950">
                  {sessionDivergenceInfo
                    ? 'Sinkronisasi Kunci E2EE Terputus (Mode Baca-Saja)'
                    : 'Ketidakselarasan Kunci MLS pada Sesi Aktif'}
                </p>
                <p className="text-[11px] text-rose-800 leading-relaxed">
                  {sessionDivergenceInfo?.reason ||
                    'Sebagian pesan pada sesi aktif gagal didekripsi akibat perbedaan state MLS antar-perangkat. Pesan baru diblokir atau menunggu sinkronisasi ke generasi sesi aman baru.'}
                </p>
                {sessionDivergenceInfo?.canInitiateNewSession ||
                roomDetail?.my_membership?.role === 'mahasiswa' ? (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {!showNewSessionConfirm ? (
                      <button
                        type="button"
                        disabled={isInitiatingSession}
                        onClick={() => setShowNewSessionConfirm(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold rounded-lg transition disabled:opacity-50 cursor-pointer"
                      >
                        <span>Mulai Sesi Aman Generasi Baru</span>
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-medium text-rose-950">
                          Arsipkan sesi lama &amp; buat kunci generasi baru?
                        </span>
                        <button
                          type="button"
                          disabled={isInitiatingSession}
                          onClick={handleInitiateNewSession}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-semibold rounded-lg transition disabled:opacity-50 cursor-pointer"
                        >
                          {isInitiatingSession ? 'Menginisiasi...' : 'Ya, Mulai Sesi Baru'}
                        </button>
                        <button
                          type="button"
                          disabled={isInitiatingSession}
                          onClick={() => setShowNewSessionConfirm(false)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white hover:bg-rose-100 border border-rose-300 text-rose-900 text-[11px] font-medium rounded-lg transition cursor-pointer"
                        >
                          Batal
                        </button>
                      </div>
                    )}
                    {sessionInitError && (
                      <p className="w-full text-[11px] font-medium text-rose-800">
                        {sessionInitError}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <span className="text-[11px] text-rose-800">
                      Menunggu mahasiswa memulai sesi aman generasi baru atau proses sinkronisasi Commit Relay.
                    </span>
                    <button
                      type="button"
                      onClick={() => initializeChatSession()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white hover:bg-rose-100 border border-rose-300 text-rose-900 text-[11px] font-semibold rounded-lg transition cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Periksa Sinkronisasi</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Banner Status Recovery Sequence (Eksplisit & Actionable — Tidak Terkunci Diam-Diam) */}
        {recoveryState?.isRecoveryRequired && recoveryState.unresolvedSequences.length > 0 && (
          <div
            data-bchat-recovery-banner="true"
            className="mx-auto max-w-2xl rounded-2xl border border-amber-300 bg-amber-50/95 px-4 py-3 text-xs text-amber-900 shadow-2xs"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-1.5">
                <p className="font-semibold text-amber-900">
                  Pemulihan Diperlukan pada Pesan Urutan{' '}
                  {recoveryState.unresolvedSequences
                    .map((u) => `#${u.server_sequence}`)
                    .join(', ')}
                </p>
                <p className="text-[11px] text-amber-800 leading-relaxed">
                  Kunci ratchet lokal atau verifikasi kriptografis untuk pesan tersebut tidak tersedia di perangkat ini (Forward Secrecy RFC 9420). Pesan baru tetap diterima secara real-time tanpa melompati urutan yang belum pulih.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleRetryRecovery}
                    disabled={isRetryingRecovery}
                    className="inline-flex items-center gap-1.5 px-3 py-1 bg-white hover:bg-amber-100/60 border border-amber-300 text-amber-900 text-[11px] font-semibold rounded-lg transition disabled:opacity-50 cursor-pointer"
                  >
                    {isRetryingRecovery ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>Coba Rekonsiliasi Ulang</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsHistoryTransferModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold rounded-lg transition cursor-pointer"
                  >
                    <History className="w-3 h-3" />
                    <span>Sinkronkan Riwayat dari Perangkat Lain</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* State Kosong */}
        {messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-48 text-center text-slate-400 space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-white border border-slate-200/70 flex items-center justify-center text-slate-400 shadow-2xs">
              <User className="w-6 h-6" />
            </div>
            <p className="text-xs font-medium">Belum ada pesan dalam ruang konsultasi ini.</p>
            <p className="text-[11px] text-slate-400 max-w-xs">
              Mulai komunikasi mengenai revisi proposal, rumusan masalah, atau jadwal bimbingan.
            </p>
            <button
              onClick={() => setIsHistoryTransferModalOpen(true)}
              className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-teal-700 hover:text-teal-800 text-xs font-semibold rounded-xl shadow-2xs transition cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-teal-600" />
              <span>Sinkronkan Riwayat dari Perangkat Lain</span>
            </button>
          </div>
        )}

        {/* Daftar Bubble Pesan */}
        {messages.map((msg) => {
          const isSelf = msg.is_self;
          const timeStr = formatMessageTime(msg.created_at || msg.client_sent_at);
          const hasError = !!msg.error || isHistoryTombstonePlaintext(msg.plaintext);

          // Klasifikasi status pesan kriptografis (termasuk tombstone yang dimuat ulang dari IndexedDB)
          const isIntegrityError =
            msg.plaintext === '[Integritas Gagal]' ||
            msg.plaintext === '[Format Corrupt]' ||
            (!!msg.error && /integritas|sha-256|hash|base64|tamper/i.test(msg.error));

          const isReadOnlyHistoryUnavailable =
            !isIntegrityError &&
            ((!!msg.error && /state grup belum aktif|read-only|read_only/i.test(msg.error)) ||
              (!hasLocalGroupState && (msg.plaintext === '[Dekripsi Gagal]' || !!msg.error)));

          const currentSessionFloor = Math.max(0, (roomDetail?.active_session?.start_sequence ?? 1) - 1);
          const isFromPastSession = msg.server_sequence <= currentSessionFloor;

          const isPastRatchetUnavailable =
            !isIntegrityError &&
            !isReadOnlyHistoryUnavailable &&
            isFromPastSession &&
            (msg.plaintext === '[Dekripsi Gagal]' ||
              (!!msg.error &&
                /past|generation|ratchet|expired|kunci|dekripsi mls gagal/i.test(msg.error)));

          // Kasus 1: Peringatan Integritas Kriptografis (Fail-Closed)
          if (isIntegrityError) {
            return (
              <div
                key={`${msg.server_sequence}_${msg.message_uuid}`}
                data-bchat-message-bubble="true"
                data-bchat-sequence={msg.server_sequence}
                data-bchat-status="integrity-error"
                className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
              >
                <div className="max-w-[85%] sm:max-w-[70%] px-4 py-2.5 rounded-2xl text-xs leading-relaxed transition-all shadow-xs bg-rose-50 border border-rose-300 text-rose-800 rounded-bl-xs">
                  <div className="flex items-center gap-1.5 text-rose-700 font-semibold mb-1 text-[11px]">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>Peringatan Integritas Kriptografis (Fail-Closed)</span>
                  </div>
                  <p data-bchat-message-text="true" className="whitespace-pre-wrap break-words text-rose-700">
                    Payload pesan #{msg.server_sequence} tidak valid atau verifikasi SHA-256 gagal. Pesan diblokir demi keamanan.
                  </p>
                  {msg.error && (
                    <p className="text-[10px] text-rose-500 font-mono mt-1 break-all">
                      Detail: {msg.error}
                    </p>
                  )}
                  <div className="flex items-center justify-between mt-1 pt-1 border-t border-rose-200/60 text-[10px] text-rose-400">
                    <span>Sequence #{msg.server_sequence}</span>
                    <span>{timeStr}</span>
                  </div>
                </div>
              </div>
            );
          }

          // Kasus 1B: Pesan Tidak Dapat Didekripsi karena Perangkat Read-Only History
          if (isReadOnlyHistoryUnavailable) {
            return (
              <div
                key={`${msg.server_sequence}_${msg.message_uuid}`}
                data-bchat-message-bubble="true"
                data-bchat-sequence={msg.server_sequence}
                data-bchat-status="readonly-history-unavailable"
                className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
              >
                <div className="max-w-[85%] sm:max-w-[70%] px-4 py-2.5 rounded-2xl text-xs leading-relaxed transition-all shadow-xs bg-slate-50 border border-dashed border-amber-300 text-slate-700 rounded-bl-xs">
                  <div className="flex items-center gap-1.5 text-amber-800 font-semibold mb-1 text-[11px]">
                    <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>Pesan Terenkripsi (Perangkat Read-Only History)</span>
                  </div>
                  <p data-bchat-message-text="true" className="whitespace-pre-wrap break-words text-slate-600 italic">
                    Perangkat ini berada dalam status Read-Only History dan belum memiliki MLS GroupState aktif untuk mendekripsi pesan baru.
                  </p>
                  <div className="flex items-center justify-between mt-1 pt-1 border-t border-slate-200 text-[10px] text-slate-400">
                    <span>Sequence #{msg.server_sequence} • Epoch {msg.epoch}</span>
                    <span>{timeStr}</span>
                  </div>
                </div>
              </div>
            );
          }

          // Kasus 2: Pesan Sesi Lampau (Kunci Ratchet Forward Secrecy Tidak Tersedia)
          if (isPastRatchetUnavailable) {
            return (
              <div
                key={`${msg.server_sequence}_${msg.message_uuid}`}
                data-bchat-message-bubble="true"
                data-bchat-sequence={msg.server_sequence}
                data-bchat-status="unrecoverable-ratchet"
                className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
              >
                <div className="max-w-[85%] sm:max-w-[70%] px-4 py-2.5 rounded-2xl text-xs leading-relaxed transition-all shadow-xs bg-slate-50 border border-dashed border-amber-300 text-slate-700 rounded-bl-xs">
                  <div className="flex items-center gap-1.5 text-amber-800 font-semibold mb-1 text-[11px]">
                    <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>Pesan Terenkripsi Sesi Sebelumnya</span>
                  </div>
                  <p data-bchat-message-text="true" className="whitespace-pre-wrap break-words text-slate-600 italic">
                    Kunci ratchet lokal tidak tersedia pada perangkat ini (Forward Secrecy RFC 9420). Pesan lampau ini hanya dapat dibaca pada perangkat yang memprosesnya saat transmisi asli.
                  </p>
                  <div className="flex items-center justify-between mt-1 pt-1 border-t border-slate-200 text-[10px] text-slate-400">
                    <span>Sequence #{msg.server_sequence} • Epoch {msg.epoch}</span>
                    <span>{timeStr}</span>
                  </div>
                </div>
              </div>
            );
          }

          // Kasus 3: Pesan Terdekripsi (Teks atau Lampiran Manifest)
          const isManifestCandidate =
            msg.content_type === 2 ||
            (typeof msg.plaintext === 'string' &&
              msg.plaintext.trim().startsWith('{') &&
              msg.plaintext.includes('"ATTACHMENT_MANIFEST"'));
          const manifest = isManifestCandidate ? parseAttachmentManifest(msg.plaintext) : null;
          const isCorruptManifest = isManifestCandidate && !manifest && !hasError;

          return (
            <div
              key={`${msg.server_sequence}_${msg.message_uuid}`}
              data-bchat-message-bubble="true"
              data-bchat-sequence={msg.server_sequence}
              data-bchat-status={hasError || isCorruptManifest ? 'error' : manifest ? 'attachment' : 'normal'}
              className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[85%] sm:max-w-[70%] px-4 py-2.5 rounded-2xl text-xs leading-relaxed transition-all shadow-xs ${
                  isSelf
                    ? 'bg-emerald-600 text-white rounded-br-xs'
                    : 'bg-white text-slate-800 border border-slate-200/80 rounded-bl-xs'
                } ${hasError || isCorruptManifest ? 'border-rose-400 bg-rose-50 text-rose-800' : ''}`}
              >
                {/* Sender Tag untuk Pengirim Peer */}
                {!isSelf && (
                  <p className="text-[10px] font-bold text-emerald-700 mb-1">
                    {partnerName}
                  </p>
                )}

                {/* Kasus 3A: Manifest Rusak */}
                {isCorruptManifest && (
                  <div className="space-y-1">
                    <p className="text-rose-700 font-semibold flex items-center gap-1 text-[11px]">
                      <AlertCircle className="w-3.5 h-3.5" />
                      <span>Manifest Lampiran Rusak</span>
                    </p>
                    <p className="text-[11px] text-rose-600">
                      Struktur manifest lampiran terenkripsi tidak valid atau tidak sesuai spesifikasi kanonikal.
                    </p>
                  </div>
                )}

                {/* Kasus 3B: Manifest Lampiran Valid */}
                {manifest && (
                  <div className="space-y-2">
                    {/* Teks Pesan / Keterangan Pendamping Jika Ada */}
                    {manifest.text && (
                      <p data-bchat-message-text="true" className="whitespace-pre-wrap break-words">
                        {manifest.text}
                      </p>
                    )}

                    {/* Kartu Daftar Lampiran Terenkripsi */}
                    <div className="space-y-1.5 pt-1">
                      {manifest.attachments.map((att) => {
                        const key = `${msg.message_uuid}_${att.attachmentUuid}`;
                        const dl = downloadStateMap[key] || { status: 'IDLE' };

                        return (
                          <div
                            key={att.attachmentUuid}
                            data-bchat-attachment-item={att.attachmentUuid}
                            className={`p-2.5 rounded-xl border flex items-center justify-between gap-3 transition ${
                              isSelf
                                ? 'bg-emerald-700/60 border-emerald-500/50 text-white'
                                : 'bg-slate-50 border-slate-200/90 text-slate-800'
                            }`}
                          >
                            <div className="min-w-0 flex items-center gap-2.5">
                              <div
                                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                                  isSelf
                                    ? 'bg-emerald-800/80 text-emerald-200'
                                    : 'bg-white border border-slate-200 text-emerald-600'
                                }`}
                              >
                                <FileText className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <p
                                  className="font-semibold text-xs truncate max-w-[180px] sm:max-w-[260px]"
                                  title={att.fileName}
                                >
                                  {att.fileName}
                                </p>
                                <p
                                  className={`text-[10px] mt-0.5 ${
                                    isSelf ? 'text-emerald-200' : 'text-slate-400'
                                  }`}
                                >
                                  {formatAttachmentSize(att.fileSizeBytes)} • {att.totalChunks} chunk
                                </p>
                              </div>
                            </div>

                            <div className="shrink-0 flex items-center gap-1.5">
                              {dl.status === 'IDLE' && (
                                <button
                                  type="button"
                                  onClick={() => handleDownloadAttachment(msg, att)}
                                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer shadow-xs ${
                                    isSelf
                                      ? 'bg-white/20 hover:bg-white/30 text-white'
                                      : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                  }`}
                                  title="Unduh & Verifikasi Integritas E2EE"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">Unduh</span>
                                </button>
                              )}

                              {dl.status === 'DOWNLOADING' && (
                                <div className="flex items-center gap-1.5 text-xs font-medium px-2 py-1">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-300" />
                                  <span className="text-[11px]">{dl.percent ?? 0}%</span>
                                </div>
                              )}

                              {dl.status === 'VERIFYING' && (
                                <div className="flex items-center gap-1.5 text-xs font-medium px-2 py-1">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-300" />
                                  <span className="text-[11px]">Verifikasi...</span>
                                </div>
                              )}

                              {dl.status === 'READY' && (
                                <button
                                  type="button"
                                  onClick={() => handleDownloadAttachment(msg, att)}
                                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-100 hover:bg-emerald-200 text-emerald-800 flex items-center gap-1.5 transition cursor-pointer shadow-xs"
                                  title="Buka / Simpan Kembali Berkas"
                                >
                                  <FileCheck className="w-3.5 h-3.5 text-emerald-700" />
                                  <span className="hidden sm:inline">Buka</span>
                                </button>
                              )}

                              {dl.status === 'ERROR' && (
                                <button
                                  type="button"
                                  onClick={() => handleDownloadAttachment(msg, att)}
                                  className="px-2 py-1 rounded-lg text-[11px] font-semibold bg-rose-100 hover:bg-rose-200 text-rose-800 flex items-center gap-1 transition cursor-pointer"
                                  title={dl.error || 'Gagal verifikasi. Klik untuk coba lagi.'}
                                >
                                  <FileX className="w-3.5 h-3.5 text-rose-600" />
                                  <span>Ulangi</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Kasus 3C: Pesan Teks Normal */}
                {!isManifestCandidate && (
                  <p data-bchat-message-text="true" className="whitespace-pre-wrap break-words">
                    {msg.plaintext}
                    {hasError ? ` [Detail: ${msg.error}]` : ''}
                  </p>
                )}

                {/* Metadata Bawah (Waktu & Indikator Transmisi) */}
                <div
                  className={`flex items-center justify-end gap-1 mt-1 text-[10px] ${
                    isSelf ? 'text-emerald-100/90' : 'text-slate-400'
                  }`}
                >
                  <span>{timeStr}</span>
                  {isSelf && (
                    <span title="Pesan terkirim via MLS">
                      <CheckCheck className="w-3.5 h-3.5 text-emerald-200" />
                    </span>
                  )}
                  {hasError && (
                    <span title={msg.error} className="text-rose-600 font-bold">
                      <AlertCircle className="w-3 h-3 inline" />
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        <div ref={messagesEndRef} />

        {/* Floating Scroll to Bottom Button */}
        {showScrollBottom && (
          <button
            onClick={() => scrollToBottom(true)}
            className="fixed bottom-24 right-8 p-2.5 bg-white text-slate-700 border border-slate-200 rounded-full shadow-lg hover:bg-slate-50 transition z-20 flex items-center justify-center"
            title="Scroll ke pesan terbaru"
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* --------------------------------------------------------------------- */}
      {/* AREA INPUT PESAN */}
      {/* --------------------------------------------------------------------- */}
      <div className="bg-white p-3 sm:p-4 border-t border-slate-100 shrink-0">
        {sendError && (
          <div className="mb-2 p-2 px-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs flex items-center justify-between">
            <span className="truncate">{sendError}</span>
            <button
              type="button"
              onClick={() => setSendError(null)}
              className="text-rose-500 hover:text-rose-700 font-bold ml-2 text-xs cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {attachmentError && (
          <div className="mb-2 p-2 px-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs flex items-center justify-between">
            <span className="truncate">{attachmentError}</span>
            <button
              type="button"
              onClick={() => setAttachmentError(null)}
              className="text-rose-500 hover:text-rose-700 font-bold ml-2 text-xs cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Progress Bar Unggah Ciphertext Chunk */}
        {uploadProgress && (
          <div className="mb-2.5 p-2.5 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs space-y-1.5 text-emerald-800">
            <div className="flex items-center justify-between font-semibold">
              <span className="flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                {uploadProgress.status}
              </span>
              <span>{uploadProgress.percent}%</span>
            </div>
            <div className="w-full bg-emerald-200/60 rounded-full h-1.5 overflow-hidden">
              <div
                className="bg-emerald-600 h-1.5 transition-all duration-200"
                style={{ width: `${uploadProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Preview Berkas Lampiran Sebelum Dikirim */}
        {pendingFiles.length > 0 && (
          <div className="mb-2.5 p-2.5 bg-slate-50 border border-slate-200/90 rounded-2xl space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-600 px-1">
              <span className="font-semibold text-slate-700">
                Lampiran ({pendingFiles.length}/{ATTACHMENT_CANONICAL.MAX_ATTACHMENT_COUNT})
              </span>
              <span className="text-[11px] text-slate-500 font-medium">
                Total: {formatAttachmentSize(pendingFiles.reduce((acc, f) => acc + f.size, 0))} / 25 MB
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {pendingFiles.map((file, idx) => (
                <div
                  key={`${file.name}_${idx}`}
                  className="inline-flex items-center gap-2 px-2.5 py-1.5 bg-white border border-slate-200/90 rounded-xl text-xs shadow-2xs group"
                >
                  <FileText className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className="truncate max-w-[130px] sm:max-w-[180px] font-medium text-slate-800" title={file.name}>
                    {file.name}
                  </span>
                  <span className="text-[10px] text-slate-400">({formatAttachmentSize(file.size)})</span>
                  <button
                    type="button"
                    disabled={isSending}
                    onClick={() => handleRemovePendingFile(idx)}
                    className="text-slate-400 hover:text-rose-600 transition ml-0.5 cursor-pointer disabled:opacity-40"
                    title="Hapus berkas"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Banner Transisi Epoch Multi-Device (Opsi B) */}
        {isTransitioningEpoch && (
          <div
            data-bchat-transitioning-banner="true"
            className="mb-2.5 p-3 bg-blue-50/90 border border-blue-200 rounded-2xl text-xs space-y-1 text-blue-900"
          >
            <div className="flex items-center gap-1.5 font-semibold text-blue-800">
              <RefreshCw className="w-3.5 h-3.5 text-blue-600 shrink-0 animate-spin" />
              <span>Sinkronisasi Transisi Kunci (MLS Commit Relay)</span>
            </div>
            <p className="text-[11px] text-blue-700 leading-relaxed">
              Ruang obrolan sedang menyinkronkan penambahan perangkat baru secara aman. Pengiriman pesan ditahan sementara hingga seluruh perangkat mengonfirmasi transisi epoch.
            </p>
          </div>
        )}

        {/* Banner Khusus Perangkat Read-Only History */}
        {!isRemovedFromGroup && !hasLocalGroupState && !isTransitioningEpoch && connectionStatus === 'CONNECTED' && roomDetail?.status === 'ACTIVE' && (
          <div
            data-bchat-readonly-banner="true"
            className="mb-2.5 p-3 bg-amber-50/90 border border-amber-200 rounded-2xl text-xs space-y-1 text-amber-900"
          >
            <div className="flex items-center gap-1.5 font-semibold text-amber-800">
              <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>Mode Baca Riwayat (Read-Only History)</span>
            </div>
            <p className="text-[11px] text-amber-700 leading-relaxed">
              Perangkat ini hanya dapat membaca riwayat obrolan yang telah disinkronkan. Pengiriman dan dekripsi pesan baru dinonaktifkan karena perangkat belum terdaftar dalam sesi MLS aktif.
            </p>
          </div>
        )}

        <form onSubmit={handleSendMessage} className="flex items-end gap-2">
          {/* Hidden Native File Input */}
          <input
            type="file"
            multiple
            ref={fileInputRef}
            onChange={handleFileSelect}
            className="hidden"
          />

          {/* Tombol Lampiran Berkas (Paperclip) */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={
              isSending ||
              isTransitioningEpoch ||
              isRemovedFromGroup ||
              Boolean(roomDetail?.eviction_gate?.has_blocking_eviction) ||
              connectionStatus !== 'CONNECTED' ||
              roomDetail?.status !== 'ACTIVE' ||
              !hasLocalGroupState ||
              pendingFiles.length >= ATTACHMENT_CANONICAL.MAX_ATTACHMENT_COUNT
            }
            className="p-3 text-slate-500 hover:text-emerald-600 hover:bg-slate-100 rounded-2xl transition disabled:opacity-40 disabled:cursor-not-allowed shrink-0 flex items-center justify-center cursor-pointer"
            title={
              isRemovedFromGroup
                ? 'Perangkat ini telah dicabut dari grup enkripsi E2EE'
                : roomDetail?.eviction_gate?.has_blocking_eviction
                ? 'Pengiriman lampiran ditahan selama proses eviksi perangkat'
                : isTransitioningEpoch
                ? 'Pengiriman lampiran ditahan selama transisi multi-device'
                : !hasLocalGroupState
                ? 'Pengiriman lampiran dinonaktifkan pada perangkat Read-Only History'
                : 'Pilih Lampiran Berkas (Maks. 5 berkas, 10 MB per berkas, total 25 MB)'
            }
          >
            <Paperclip className="w-4 h-4" />
          </button>

          <div className="flex-1 relative">
            <textarea
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={
                isSending ||
                isTransitioningEpoch ||
                isRemovedFromGroup ||
                Boolean(roomDetail?.eviction_gate?.has_blocking_eviction) ||
                connectionStatus !== 'CONNECTED' ||
                roomDetail?.status !== 'ACTIVE' ||
                !hasLocalGroupState
              }
              placeholder={
                isRemovedFromGroup
                  ? 'Perangkat ini telah dicabut dari sesi E2EE (hanya dapat melihat riwayat lokal)...'
                  : roomDetail?.eviction_gate?.has_blocking_eviction
                  ? 'Menyelesaikan pengeluaran perangkat dicabut / rotasi sesi aman...'
                  : isTransitioningEpoch
                  ? 'Menyinkronkan transisi kunci perangkat baru (pengiriman ditahan sementara)...'
                  : connectionStatus === 'OFFLINE'
                  ? 'Koneksi terputus. Menunggu jaringan...'
                  : isArchivedRoomDetail
                  ? 'Ruang obrolan berstatus arsip (hanya-baca)...'
                  : roomDetail?.status !== 'ACTIVE'
                  ? 'Ruang obrolan belum aktif...'
                  : !hasLocalGroupState
                  ? 'Perangkat dalam mode baca riwayat (belum memiliki sesi MLS aktif)...'
                  : pendingFiles.length > 0
                  ? 'Tambahkan pesan pendamping lampiran (opsional)...'
                  : `Ketik pesan konsultasi ${effectiveStageLabel.toLowerCase()}... (Enter untuk kirim, Shift+Enter untuk baris baru)`
              }
              rows={1}
              className="w-full px-4 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-2xl resize-none focus:outline-hidden focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 transition disabled:opacity-60 disabled:cursor-not-allowed max-h-24 overflow-y-auto"
            />
          </div>

          <button
            type="submit"
            disabled={
              (!inputText.trim() && pendingFiles.length === 0) ||
              isSending ||
              isTransitioningEpoch ||
              isRemovedFromGroup ||
              Boolean(roomDetail?.eviction_gate?.has_blocking_eviction) ||
              connectionStatus !== 'CONNECTED' ||
              roomDetail?.status !== 'ACTIVE' ||
              !hasLocalGroupState
            }
            className="p-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl shadow-sm transition disabled:opacity-40 disabled:cursor-not-allowed shrink-0 flex items-center justify-center cursor-pointer"
            title={
              isTransitioningEpoch
                ? 'Pengiriman ditahan selama sinkronisasi transisi multi-device'
                : !hasLocalGroupState
                ? 'Pengiriman dinonaktifkan pada perangkat Read-Only History'
                : pendingFiles.length > 0
                ? 'Kirim Lampiran E2EE'
                : 'Kirim Pesan E2EE'
            }
          >
            {isSending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
          </button>
        </form>
      </div>

      {/* MODAL MANAJEMEN PERANGKAT (TAHAP 1B) */}
      <BchatDeviceManagementModal
        isOpen={isDeviceModalOpen}
        onClose={() => {
          setIsDeviceModalOpen(false);
          refreshTransferSourceDevices();
        }}
        onDeviceRevoked={async (_revokedUuid, evictions) => {
          refreshTransferSourceDevices();
          if (!roomSummary || !deviceUuid) return;
          const refreshed = await fetchRoomDetail(roomSummary.room_uuid, deviceUuid).catch(() => null);
          const nextDetail = refreshed?.data;
          if (nextDetail) {
            setRoomDetail(nextDetail);
          }
          const pendingRemove = (nextDetail?.pending_evictions ?? evictions ?? []).find(
            (ev) => ev.resolution_mode === 'PENDING_REMOVE_COMMIT'
          );
          if (
            pendingRemove &&
            workerClientRef.current &&
            fencingRef.current &&
            !isRemovedFromGroupRef.current &&
            !commitRelayInProgressRef.current
          ) {
            commitRelayInProgressRef.current = true;
            try {
              const res = await initiateRemoveDeviceCommitRelayFlow(
                workerClientRef.current,
                roomSummary.room_uuid,
                deviceUuid,
                {
                  eviction_uuid: pendingRemove.eviction_uuid,
                  target_device_uuid: pendingRemove.target_device_uuid,
                  resolution_mode: pendingRemove.resolution_mode,
                },
                { fencing: fencingRef.current }
              );
              if (res.initiated) {
                setIsTransitioningEpoch(true);
                setStatusDetail('Mengeluarkan perangkat yang dicabut (MLS Remove Commit)...');
              } else if (res.requiresFallback) {
                const updated = await fetchRoomDetail(roomSummary.room_uuid, deviceUuid).catch(() => null);
                if (updated?.data) setRoomDetail(updated.data);
              }
            } catch {
              // Abaikan bila ditangani di siklus inisialisasi berikutnya
            } finally {
              commitRelayInProgressRef.current = false;
            }
          }
        }}
        onDevicesChanged={refreshTransferSourceDevices}
        currentDeviceUuid={deviceUuid}
        onRequestHistoryTransfer={() => {
          setIsDeviceModalOpen(false);
          setIsHistoryTransferModalOpen(true);
        }}
      />

      {/* MODAL TRANSFER RIWAYAT CHAT E2EE (TAHAP 2B) */}
      {roomSummary && deviceUuid && user && (() => {
        const modalRoomUuid = roomSummary.room_uuid;
        const modalDeviceUuid = deviceUuid;
        const modalSessionId = activeSessionId;
        return (
          <BchatHistoryTransferModal
            key={modalRoomUuid}
            isOpen={isHistoryTransferModalOpen || Boolean(incomingTransferRequest)}
            onClose={() => {
              setIsHistoryTransferModalOpen(false);
              setIncomingTransferRequest(null);
            }}
            roomUuid={modalRoomUuid}
            currentDeviceUuid={modalDeviceUuid}
            userId={Number(user.id)}
            incomingTransfer={incomingTransferRequest}
            onIncomingHandled={() => setIncomingTransferRequest(null)}
            onTransferSuccess={() =>
              handleHistoryTransferSuccess(modalRoomUuid, modalSessionId, modalDeviceUuid, true)
            }
          />
        );
      })()}
    </div>
  );
}

export default BchatProposalChat;
