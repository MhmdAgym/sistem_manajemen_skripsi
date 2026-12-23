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
  Search,
  Settings,
  Reply,
  Pencil,
  Trash2,
  Copy,
  CheckSquare,
  ExternalLink,
  Eye,
  VolumeX,
} from 'lucide-react';
import { useAuth } from '@/hooks/auth';
import {
  fetchRooms,
  fetchRoomDetail,
  getDeviceStatus,
  fetchPendingCommits,
  abortPendingCommitRelay,
  markEvictionFallback,
  fetchMessages,
  reopenArchivedRoom,
  submitMessageReceipts,
  fetchBchatServiceStatus,
  BchatApiError,
} from '@/lib/bchat/api/bchat-api-client';
import type {
  BchatRoomSummary,
  BchatRoomDetail,
  BchatCommitItem,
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
  evaluateKeyPackageGateProof,
  isGateInvalidatingError,
  resolveEmbeddedGateState,
  resolveOnDeviceReadyDecision,
  resolveOnPairingApprovedDecision,
  resolveRoomDiscoveryFailureDecision,
  runGuardedRoomDiscovery,
  runInitialGateCheckFlow,
  type BchatDeviceReadyMeta,
  type BchatGateDecision,
  type BchatOnboardingGateState,
} from '@/lib/bchat/device/bchat-onboarding-gate';
import {
  reconcileDeviceKeyPackages,
  type DeviceKeyPackageReconciliationSummary,
} from '@/lib/bchat/keypackage/bchat-keypackage-service';
import {
  publishWelcomeHandshakeFlow,
  fetchChallengeAndAckHandshakeFlow,
  initiateNextSessionHandshakeFlow,
  completePendingSessionHandshakeFlow,
  evaluateActiveRoomFoundState,
  shouldPollIncomingHistoryTransfers,
  checkAndInitiateMultiDeviceCommitRelayFlow,
  fetchMultiDeviceReadOnlyDiagnostics,
  initiateRemoveDeviceCommitRelayFlow,
  processPendingCommitRelayFlow,
  recoverActiveWelcomeFlow,
  syncSubsequentCommitsFlow,
  BchatHandshakeCoordinatorError,
  type MultiDeviceReadOnlyDiagnostics,
} from '@/lib/bchat/handshake/bchat-handshake-coordinator';
import type {
  GetRoomOutboxPayload,
  GetRoomOutboxResult,
  OutboxItemSummary,
} from '@/lib/bchat/bchat-poc-types';
import {
  sendApplicationMessageFlow,
  runOutboxFlushBatch,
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
  shouldFlushOfflineOutbox,
  shouldRunMessageSyncFallback,
  MESSAGE_SYNC_FALLBACK_INTERVAL_MS,
  type SubscriptionState,
  type BchatRecoveryState,
  type BchatRealtimeGateFailure,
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
import { BchatPdfPreviewModal } from '@/components/bchat/BchatPdfPreviewModal';
import { BchatExtrasPanelModal, type ExtrasTabId } from '@/components/bchat/BchatExtrasPanelModal';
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
import { validateBchatAttachmentBinary } from '@/lib/bchat/attachment/bchat-file-validator';
import { runSequentialDownloadQueue } from '@/lib/bchat/attachment/bchat-download-queue';
import {
  applyMessageTimelineTransform,
  encodeChatInnerPayload,
  encodeEditControlPayload,
  encodeDeleteControlPayload,
  formatChatDateDivider,
  formatMultiSelectCopyText,
  formatWelcomeStageNotice,
  getCalendarDayKey,
  isWithinEditWindow,
  shouldGroupConsecutiveMessages,
  type BchatReplyRef,
  type RenderedTimelineMessage,
} from '@/lib/bchat/message/bchat-message-payload';
import {
  extractFirstSafeUrl,
  fetchClientLinkPreviewBestEffort,
  splitTextIntoSegments,
} from '@/lib/bchat/message/bchat-link-preview';
import {
  applyOutboxBatchTransition,
  applyOutboxFailure,
  buildOfflineOutboxStorageKey,
  computeOutboxAutoSchedulePlan,
  createOfflineOutboxEntry,
  createSerializedOutboxPersistenceExecutor,
  loadOfflineOutboxList,
  normalizeOutboxStatusForDurability,
  normalizeRestoredOutboxItems,
  pruneOutboxCooldownMap,
  reconstructOutboxCooldownMap,
  recordOutboxItemCooldown,
  selectAutoEligibleOutboxUuids,
  selectManualTargetOutboxUuids,
  shouldAcceptOutboxTimerFire,
  type OfflineOutboxItem,
} from '@/lib/bchat/message/bchat-offline-outbox';
import {
  loadEncryptedLocalDraft,
  removeEncryptedLocalDraft,
  saveEncryptedLocalDraft,
} from '@/lib/bchat/storage/bchat-local-drafts';
import {
  buildSafeGenericNotificationBody,
  getTextSizeCssClass,
  isRoomCurrentlyMuted,
  loadBchatUiPreferences,
  loadRoomScrollOffset,
  resolveIncomingMessageUiEffects,
  saveBchatUiPreferences,
  saveRoomScrollOffset,
  type BchatNotificationSettings,
} from '@/lib/bchat/preferences/bchat-ui-preferences';

// -----------------------------------------------------------------------------
// ONBOARDING GATE TYPE
// -----------------------------------------------------------------------------

type OnboardingGate = 'PENDING' | BchatOnboardingGateState;

// -----------------------------------------------------------------------------
// KONSTANTA & REGEX
// -----------------------------------------------------------------------------

const CANONICAL_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractGateFailureInput(err: unknown): {
  status?: number;
  errorCode?: string;
  message?: string;
} | null {
  if (!err || typeof err !== 'object') return null;

  const rootObj = err as {
    errorCode?: unknown;
    cause?: unknown;
    originalError?: unknown;
  };
  const outerErrorCode =
    typeof rootObj.errorCode === 'string' && rootObj.errorCode.trim()
      ? rootObj.errorCode.trim().toUpperCase()
      : undefined;

  const inspectCandidate = (
    candidate: unknown,
    isNestedFromPartnerKpFetch: boolean
  ): { status?: number; errorCode?: string; message?: string } | null => {
    if (!candidate || typeof candidate !== 'object') return null;
    const obj = candidate as {
      status?: unknown;
      httpStatus?: unknown;
      errorCode?: unknown;
      message?: unknown;
      response?: { status?: unknown; data?: { error_code?: unknown; message?: unknown } };
      data?: { error_code?: unknown; message?: unknown };
    };
    const status =
      typeof obj.status === 'number'
        ? obj.status
        : typeof obj.httpStatus === 'number'
          ? obj.httpStatus
          : typeof obj.response?.status === 'number'
            ? obj.response.status
            : undefined;
    const rawCode =
      typeof obj.errorCode === 'string'
        ? obj.errorCode
        : typeof obj.response?.data?.error_code === 'string'
          ? obj.response.data.error_code
          : typeof obj.data?.error_code === 'string'
            ? obj.data.error_code
            : undefined;
    const errorCode = rawCode && rawCode.trim() ? rawCode.trim().toUpperCase() : undefined;
    const message =
      typeof obj.message === 'string' && obj.message.trim()
        ? obj.message.trim()
        : typeof obj.response?.data?.message === 'string' && obj.response.data.message.trim()
          ? obj.response.data.message.trim()
          : typeof obj.data?.message === 'string' && obj.data.message.trim()
            ? obj.data.message.trim()
            : undefined;

    if (
      isNestedFromPartnerKpFetch &&
      (errorCode === 'KEY_PACKAGE_UNAVAILABLE' || errorCode === 'NO_KEY_PACKAGE_AVAILABLE')
    ) {
      return null;
    }

    if (isGateInvalidatingError({ status, errorCode, message })) {
      return { status, errorCode, message };
    }
    return null;
  };

  const isPartnerKpFetch = outerErrorCode === 'FETCH_PARTNER_KEY_PACKAGE_FAILED';
  return (
    inspectCandidate(err, false) ??
    inspectCandidate(rootObj.originalError, isPartnerKpFetch) ??
    inspectCandidate(rootObj.cause, isPartnerKpFetch)
  );
}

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
  onEmbeddedGateInvalidated?: (
    decision: BchatGateDecision,
    invalidatedDeviceUuid?: string | null
  ) => void;
}

export function BchatProposalChat({
  initialRoomUuid,
  onBack,
  embeddedInInbox = false,
  preloadedRooms,
  preloadedDeviceUuid = null,
  hideSwitchRoomButton = false,
  onEmbeddedGateInvalidated,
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
  const onEmbeddedGateInvalidatedRef = useRef(onEmbeddedGateInvalidated);
  onEmbeddedGateInvalidatedRef.current = onEmbeddedGateInvalidated;

  // Onboarding Gate (mode embedded bergantung pada parent Inbox; mode standalone fail-closed mulai CHECKING)
  const [onboardingGate, setOnboardingGate] = useState<OnboardingGate>(
    embeddedInInbox ? (preloadedDeviceUuid ? 'PASSED' : 'PENDING') : 'CHECKING'
  );
  const onboardingGateRef = useRef<OnboardingGate>(onboardingGate);
  onboardingGateRef.current = onboardingGate;
  const [gateError, setGateError] = useState<string | null>(null);
  const standaloneGateCheckSeqRef = useRef<number>(0);
  const standaloneProcessedReadyRef = useRef<string | null>(null);
  const standaloneIsVerifyingReadyRef = useRef<boolean>(false);
  const standalonePairingLoopCountRef = useRef<number>(0);
  const standalonePairingApprovedCountRef = useRef<number>(0);
  const standaloneKeyPackageLoopCountRef = useRef<number>(0);

  // State Multi-Room Selection (Proposal & Skripsi)
  const [selectedRoomUuid, setSelectedRoomUuid] = useState<string | null>(initialRoomUuid || null);
  const [availableProposalRooms, setAvailableProposalRooms] = useState<BchatRoomSummary[]>([]);
  const [isSelectingAdvisee, setIsSelectingAdvisee] = useState<boolean>(false);
  const manualRoomSelectRef = useRef<boolean>(false);

  // State Room & Kredensial
  const [deviceUuid, setDeviceUuid] = useState<string | null>(preloadedDeviceUuid || null);
  const deviceUuidRef = useRef<string | null>(deviceUuid);
  deviceUuidRef.current = deviceUuid;
  const [isDeviceModalOpen, setIsDeviceModalOpen] = useState<boolean>(false);
  const [roomSummary, setRoomSummary] = useState<BchatRoomSummary | null>(null);
  const [roomDetail, setRoomDetail] = useState<BchatRoomDetail | null>(null);
  const roomSummaryRef = useRef<BchatRoomSummary | null>(null);
  roomSummaryRef.current = roomSummary;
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

  // State UX Pesan: Draft, Offline Outbox, Reply, Edit, Delete, Multi-Select, Read/Typing, Search/PDF
  const [offlineOutbox, setOfflineOutbox] = useState<OfflineOutboxItem[]>([]);
  const offlineOutboxRef = useRef<OfflineOutboxItem[]>([]);
  const queueRevisionRef = useRef<number>(0);
  const uiQueueRevisionRef = useRef<number>(0);
  const offlineFlushingRef = useRef<boolean>(false);
  const outboxCooldownMapRef = useRef<Map<string, number>>(new Map());
  const outboxRetryTimerRef = useRef<NodeJS.Timeout | null>(null);
  const outboxTimerTokenRef = useRef<number>(0);
  const pendingManualRetryUuidsRef = useRef<Set<string>>(new Set());
  const outboxPersistExecutorRef = useRef(createSerializedOutboxPersistenceExecutor());
  const activeOutboxSessionContextRef = useRef<{
    sessionId: number;
    userId: number;
    deviceUuid: string;
    roomUuid: string;
    storageKey: string;
    keyGen: number;
  } | null>(null);
  const [outboxScheduleTick, setOutboxScheduleTick] = useState<number>(0);
  const [draftStatusText, setDraftStatusText] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<BchatReplyRef | null>(null);
  const [editingTarget, setEditingTarget] = useState<RenderedTimelineMessage | null>(null);
  const [deleteConfirmTarget, setDeleteConfirmTarget] = useState<RenderedTimelineMessage | null>(null);
  const [isMultiSelectMode, setIsMultiSelectMode] = useState<boolean>(false);
  const [selectedMsgUuids, setSelectedMsgUuids] = useState<Set<string>>(new Set());
  const [expandedLongMsgUuids, setExpandedLongMsgUuids] = useState<Set<string>>(new Set());
  const [partnerTyping, setPartnerTyping] = useState<boolean>(false);
  const partnerTypingTimerRef = useRef<NodeJS.Timeout | null>(null);
  const typingThrottleRef = useRef<number>(0);
  const [partnerOnline, setPartnerOnline] = useState<boolean>(false);
  const [unreadNewBelowCount, setUnreadNewBelowCount] = useState<number>(0);
  const [firstUnreadSeq, setFirstUnreadSeq] = useState<number | null>(null);
  const [isLoadingOlder, setIsLoadingOlder] = useState<boolean>(false);
  const [hasMoreOlder, setHasMoreOlder] = useState<boolean>(true);
  const [highlightedMsgUuid, setHighlightedMsgUuid] = useState<string | null>(null);
  const [externalLinkConfirmUrl, setExternalLinkConfirmUrl] = useState<string | null>(null);
  const [showReopenConfirm, setShowReopenConfirm] = useState<boolean>(false);
  const [isReopeningRoom, setIsReopeningRoom] = useState<boolean>(false);
  const [serviceStatusBanner, setServiceStatusBanner] = useState<'NORMAL' | 'MAINTENANCE' | 'DEGRADED'>('NORMAL');
  const [inAppToastMsg, setInAppToastMsg] = useState<{ title: string; body: string } | null>(null);
  const [uiPrefs, setUiPrefs] = useState<BchatNotificationSettings>(() => loadBchatUiPreferences());
  const [extrasModalOpen, setExtrasModalOpen] = useState<boolean>(false);
  const [extrasInitialTab, setExtrasInitialTab] = useState<ExtrasTabId>('search');
  const [roomMuteOverride, setRoomMuteOverride] = useState<{ is_permanent: boolean; muted_until: string | null } | null | undefined>(undefined);
  const [pdfPreviewState, setPdfPreviewState] = useState<{ attachmentUuid: string; fileName: string; blobUrl: string } | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [isVerifyingDownloadFile, setIsVerifyingDownloadFile] = useState<boolean>(false);
  const receiptMaxSentSeqRef = useRef<number>(0);
  const showScrollBottomRef = useRef<boolean>(false);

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
  const [isSubscriberReadyForFlush, setIsSubscriberReadyForFlush] = useState<boolean>(false);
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
  const [readOnlyDiagnostics, setReadOnlyDiagnostics] =
    useState<MultiDeviceReadOnlyDiagnostics | null>(null);
  const [isRemovedFromGroup, setIsRemovedFromGroup] = useState<boolean>(false);
  const isRemovedFromGroupRef = useRef<boolean>(false);
  const [isTransitioningEpoch, setIsTransitioningEpoch] = useState<boolean>(false);
  const [pendingTransitionCommit, setPendingTransitionCommit] = useState<BchatCommitItem | null>(null);
  const [isAbortingTransition, setIsAbortingTransition] = useState<boolean>(false);
  const [showAbortTransitionConfirm, setShowAbortTransitionConfirm] = useState<boolean>(false);
  const [abortTransitionError, setAbortTransitionError] = useState<string | null>(null);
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
  const multiDeviceRelayPollingTimerRef = useRef<NodeJS.Timeout | null>(null);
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

  // Deteksi posisi scroll untuk menampilkan tombol floating scroll-down & simpan posisi terakhir
  const handleScroll = () => {
    if (!scrollContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollContainerRef.current;
    const isNearBottom = scrollHeight - scrollTop - clientHeight < 120;
    showScrollBottomRef.current = !isNearBottom;
    setShowScrollBottom(!isNearBottom);
    if (isNearBottom) {
      setUnreadNewBelowCount(0);
    }
    if (userRef.current?.id && roomSummary?.room_uuid) {
      saveRoomScrollOffset(Number(userRef.current.id), roomSummary.room_uuid, scrollTop);
    }
    if (scrollTop < 48 && hasMoreOlder && !isLoadingOlder && messages.length > 0) {
      void handleLoadOlderMessages();
    }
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

  const clearOutboxRetryTimer = useCallback(() => {
    if (outboxRetryTimerRef.current) {
      clearTimeout(outboxRetryTimerRef.current);
      outboxRetryTimerRef.current = null;
    }
  }, []);

  const resetOutboxPresentationState = useCallback(
    (invalidateStorageWrites = true) => {
      outboxTimerTokenRef.current += 1;
      clearOutboxRetryTimer();
      outboxCooldownMapRef.current.clear();
      pendingManualRetryUuidsRef.current.clear();
      if (invalidateStorageWrites && activeOutboxSessionContextRef.current) {
        outboxPersistExecutorRef.current.invalidateKeyWrites(
          activeOutboxSessionContextRef.current.storageKey
        );
      }
      activeOutboxSessionContextRef.current = null;
      offlineOutboxRef.current = [];
      if (isMountedRef.current) {
        setOfflineOutbox([]);
      }
    },
    [clearOutboxRetryTimer]
  );

  const commitOfflineOutboxMutation = useCallback(
    (
      updater: (latestQueue: OfflineOutboxItem[]) => OfflineOutboxItem[],
      options: { durable?: boolean } = { durable: true }
    ): OfflineOutboxItem[] => {
      const next = updater(offlineOutboxRef.current);
      offlineOutboxRef.current = next;
      uiQueueRevisionRef.current += 1;
      if (options.durable !== false) {
        queueRevisionRef.current += 1;
      }
      pruneOutboxCooldownMap(next, outboxCooldownMapRef.current);
      if (isMountedRef.current) {
        setOfflineOutbox(next);
      }
      return next;
    },
    []
  );

  const scheduleOutboxPersistence = useCallback(() => {
    const ctx = activeOutboxSessionContextRef.current;
    if (!ctx) return;
    void outboxPersistExecutorRef.current.scheduleSave({
      userId: ctx.userId,
      deviceUuid: ctx.deviceUuid,
      roomUuid: ctx.roomUuid,
      capturedGeneration: ctx.keyGen,
      readLatestState: () => {
        const isAuthorized =
          isMountedRef.current &&
          sessionIdRef.current === ctx.sessionId &&
          activeRoomUuidRef.current === ctx.roomUuid.toLowerCase().trim() &&
          Number(userRef.current?.id) === ctx.userId &&
          onboardingGateRef.current !== 'ERROR' &&
          onboardingGateRef.current !== 'ONBOARDING';
        return {
          items: normalizeOutboxStatusForDurability(offlineOutboxRef.current),
          revision: queueRevisionRef.current,
          isAuthorized,
        };
      },
      onError: () => {
        if (isMountedRef.current && sessionIdRef.current === ctx.sessionId) {
          setSendError('Gagal menyimpan antrean pesan terenkripsi ke penyimpanan lokal.');
        }
      },
    });
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      resetOutboxPresentationState(true);
      revokeComponentBlobUrls();
    };
  }, [revokeComponentBlobUrls, resetOutboxPresentationState]);

  const resetRoomPresentationState = useCallback(() => {
    resetOutboxPresentationState(true);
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
    setIsSubscriberReadyForFlush(false);
    setIsRetryingRecovery(false);
    setWaitingState(null);
    setIsUnrecoverableActiveRoom(false);
    setUnrecoverableMode('NONE');
    setPendingWelcomeRecoveryInfo(null);
    setHasLocalGroupState(false);
    hasLocalGroupStateRef.current = false;
    setReadOnlyDiagnostics(null);
    setIsRemovedFromGroup(false);
    isRemovedFromGroupRef.current = false;
    setIsTransitioningEpoch(false);
    isTransitioningEpochRef.current = false;
    setPendingTransitionCommit(null);
    setIsAbortingTransition(false);
    setShowAbortTransitionConfirm(false);
    setAbortTransitionError(null);
    setSessionDivergenceInfo(null);
    setIsInitiatingSession(false);
    setSessionInitError(null);
    setShowNewSessionConfirm(false);
    setShowScrollBottom(false);
    showScrollBottomRef.current = false;
    setUnreadNewBelowCount(0);
    setFirstUnreadSeq(null);
    setHasMoreOlder(true);
    setReplyTarget(null);
    setEditingTarget(null);
    setDeleteConfirmTarget(null);
    setIsMultiSelectMode(false);
    setSelectedMsgUuids(new Set());
    setPartnerTyping(false);
    setPartnerOnline(false);
    setDraftStatusText(null);
    receiptMaxSentSeqRef.current = 0;
    hasAttemptedRecoveryRef.current = false;
    commitRelayInProgressRef.current = false;
    handshakeInProgressRef.current = false;
  }, [revokeComponentBlobUrls, resetOutboxPresentationState]);

  const teardownActiveRoomTransport = useCallback(() => {
    sessionIdRef.current += 1;
    resetOutboxPresentationState(true);
    if (isMountedRef.current) {
      setActiveSessionId(sessionIdRef.current);
    }
    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
    if (multiDeviceRelayPollingTimerRef.current) {
      clearInterval(multiDeviceRelayPollingTimerRef.current);
      multiDeviceRelayPollingTimerRef.current = null;
    }
    if (historyTransferPollingTimerRef.current) {
      clearInterval(historyTransferPollingTimerRef.current);
      historyTransferPollingTimerRef.current = null;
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
  }, [resetOutboxPresentationState]);

  // Jalur tunggal fail-closed saat perangkat/trust terinvalidasi secara deterministik selama sesi aktif/CONNECTED
  const handleLiveGateInvalidation = useCallback(
    (
      failureInput: { status?: number; errorCode?: string; message?: string },
      expectedSessionId?: number,
      invalidatedDevUuid?: string | null
    ) => {
      if (!isMountedRef.current) return;
      if (expectedSessionId !== undefined && sessionIdRef.current !== expectedSessionId) {
        return;
      }
      if (onboardingGateRef.current !== 'PASSED') {
        return;
      }

      const resolvedInvalidatedUuid = invalidatedDevUuid ?? deviceUuidRef.current;
      const failureDecision = resolveRoomDiscoveryFailureDecision(failureInput);
      const nextMsg =
        failureDecision.errorMessage ||
        'Kepercayaan atau status perangkat E2EE tidak lagi valid. Sesi dihentikan.';

      teardownActiveRoomTransport();
      handshakeInProgressRef.current = false;
      commitRelayInProgressRef.current = false;
      resetRoomPresentationState();

      setAvailableProposalRooms([]);
      setRoomSummary(null);
      setRoomDetail(null);
      setDeviceUuid(null);
      setGateError(nextMsg);
      setInitError(nextMsg);
      setStatusDetail(nextMsg);
      setConnectionStatus('ERROR');

      if (!embeddedInInboxRef.current) {
        onboardingGateRef.current = failureDecision.gate;
        setOnboardingGate(failureDecision.gate);
      } else {
        const nextEmbeddedGate: OnboardingGate =
          failureDecision.gate === 'ONBOARDING' ? 'PENDING' : 'ERROR';
        onboardingGateRef.current = nextEmbeddedGate;
        setOnboardingGate(nextEmbeddedGate);
        onEmbeddedGateInvalidatedRef.current?.(failureDecision, resolvedInvalidatedUuid);
      }
    },
    [teardownActiveRoomTransport, resetRoomPresentationState]
  );

  const fetchRoomDetailChecked = useCallback(
    async (
      targetRoomUuid: string,
      targetDevUuid: string,
      expectedSessionId?: number
    ) => {
      try {
        return await fetchRoomDetail(targetRoomUuid, targetDevUuid);
      } catch (err: unknown) {
        const gateErr = extractGateFailureInput(err);
        if (gateErr) {
          handleLiveGateInvalidation(gateErr, expectedSessionId, targetDevUuid);
        }
        return null;
      }
    },
    [handleLiveGateInvalidation]
  );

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
        const embeddedDecision = resolveEmbeddedGateState({
          embeddedInInbox: true,
          preloadedDeviceUuid: preloadedDeviceUuidRef.current,
        });
        if (embeddedDecision.gate !== 'PASSED' || !embeddedDecision.deviceUuid) {
          setDeviceUuid(null);
          setOnboardingGate('PENDING');
          setIsSelectingAdvisee(false);
          setConnectionStatus('INITIALIZING');
          setStatusDetail('Menunggu verifikasi perangkat dari Inbox...');
          return;
        }
        setDeviceUuid(embeddedDecision.deviceUuid);
        setOnboardingGate('PASSED');
        setIsSelectingAdvisee(false);
        setConnectionStatus('CONNECTED');
        setStatusDetail('Pilih ruang bimbingan mahasiswa.');
        return;
      }

      // 1. Ambil status perangkat akun login dari backend & resolusi perangkat lokal terikat user_id
      let activeDevUuid = preloadedDeviceUuidRef.current?.trim() || null;
      let activeList: import('@/lib/bchat/api/bchat-api-types').BchatActiveDeviceInfo[] = [];
      let eligibleSources: import('@/lib/bchat/api/bchat-api-types').BchatActiveDeviceInfo[] = [];
      let standaloneGateDecision: BchatGateDecision | null = null;

      if (embeddedInInboxRef.current) {
        const embeddedDecision = resolveEmbeddedGateState({
          embeddedInInbox: true,
          preloadedDeviceUuid: activeDevUuid,
        });
        if (embeddedDecision.gate !== 'PASSED' || !embeddedDecision.deviceUuid) {
          setDeviceUuid(null);
          setOnboardingGate('PENDING');
          setConnectionStatus('INITIALIZING');
          setStatusDetail('Menunggu verifikasi perangkat dari Inbox...');
          return;
        }
        activeDevUuid = embeddedDecision.deviceUuid;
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
        const gateDecision = await runInitialGateCheckFlow({
          getActiveDevices: async () => {
            const devStatusRes = await getDeviceStatus();
            activeList =
              devStatusRes.data.active_devices ??
              (devStatusRes.data.active_device ? [devStatusRes.data.active_device] : []);
            return activeList;
          },
          resolveLocalDeviceUuid: async (backendActiveDeviceUuids) => {
            const localDevice = await resolveActiveLocalDeviceForUser({
              userId: currentUser.id,
              backendActiveDeviceUuids,
            });
            return localDevice?.deviceUuid ?? null;
          },
          reconcileKeyPackages: (devUuid) => reconcileDeviceKeyPackages(devUuid),
          isStale: () => sessionIdRef.current !== currentSessionId,
        });
        if (!gateDecision) return;

        if (
          gateDecision.gate !== 'PASSED' ||
          !gateDecision.canLoadRoomsMetadata ||
          !gateDecision.deviceUuid
        ) {
          if (gateDecision.gate === 'ONBOARDING' || gateDecision.gate === 'KEY_PACKAGE_REQUIRED') {
            standaloneProcessedReadyRef.current = null;
          }
          setAvailableProposalRooms([]);
          setDeviceUuid(
            gateDecision.gate === 'PAIRING' || gateDecision.gate === 'KEY_PACKAGE_REQUIRED'
              ? gateDecision.deviceUuid
              : null
          );
          setGateError(gateDecision.errorMessage);
          setOnboardingGate(gateDecision.gate);
          if (gateDecision.gate === 'ERROR') {
            setInitError(gateDecision.errorMessage);
            setConnectionStatus('ERROR');
          }
          return;
        }

        standaloneGateDecision = gateDecision;
        activeDevUuid = gateDecision.deviceUuid;
        setDeviceUuid(activeDevUuid);

        eligibleSources = activeList.filter(
          (d) =>
            d.device_uuid.toLowerCase() !== activeDevUuid!.toLowerCase() &&
            d.status === 'ACTIVE' &&
            d.is_trusted === true
        );
        setHasTransferSourceDevices(eligibleSources.length > 0);

        setOnboardingGate('PASSED');
      }

      // 2. Ambil Daftar Room B-CHAT dari cache Inbox atau REST API (terlindungi gate PASSED)
      let allRooms: BchatRoomSummary[];
      const cachedRooms = preloadedRoomsRef.current;
      if (embeddedInInboxRef.current && Array.isArray(cachedRooms) && cachedRooms.length > 0) {
        allRooms = cachedRooms;
      } else {
        setStatusDetail('Mengambil data ruang bimbingan...');
        const effectiveGateDecision: BchatGateDecision = embeddedInInboxRef.current
          ? resolveEmbeddedGateState({
              embeddedInInbox: true,
              preloadedDeviceUuid: activeDevUuid,
            })
          : standaloneGateDecision ?? {
              gate: 'ERROR',
              deviceUuid: null,
              canLoadRoomsMetadata: false,
              errorMessage: 'Gate kesiapan perangkat tidak valid.',
            };

        const discovery = await runGuardedRoomDiscovery({
          gateDecision: effectiveGateDecision,
          fetchRooms,
          isStale: () => sessionIdRef.current !== currentSessionId,
        });
        if (discovery.status === 'STALE') {
          return;
        }
        if (discovery.status === 'FAILED') {
          setAvailableProposalRooms([]);
          if (!embeddedInInboxRef.current) {
            setDeviceUuid(discovery.failureDecision.deviceUuid);
            setGateError(discovery.failureDecision.errorMessage);
            setOnboardingGate(discovery.failureDecision.gate);
          } else {
            setDeviceUuid(null);
            setGateError(discovery.failureDecision.errorMessage);
            setOnboardingGate(
              discovery.failureDecision.gate === 'ONBOARDING' ? 'PENDING' : 'ERROR'
            );
            if (isMountedRef.current && sessionIdRef.current === currentSessionId) {
              onEmbeddedGateInvalidatedRef.current?.(
                discovery.failureDecision,
                activeDevUuid
              );
            }
          }
          setInitError(discovery.failureDecision.errorMessage || 'Gagal memuat daftar ruang bimbingan.');
          setConnectionStatus('ERROR');
          return;
        }
        allRooms = discovery.data.data || [];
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

      activeRoomUuidRef.current = targetRoom.room_uuid.toLowerCase();
      setRoomSummary(targetRoom);
      const roomUuid = targetRoom.room_uuid;

      // 3. Ambil Detail Room Aktual dari REST API
      setStatusDetail('Mengambil status ruang obrolan...');
      let detailRes;
      try {
        detailRes = await fetchRoomDetail(roomUuid, activeDevUuid);
      } catch (apiErr: any) {
        if (!isMountedRef.current || sessionIdRef.current !== currentSessionId) return;
        if (isGateInvalidatingError(apiErr)) {
          const failureDecision = resolveRoomDiscoveryFailureDecision(apiErr);
          setAvailableProposalRooms([]);
          setRoomSummary(null);
          setRoomDetail(null);
          setDeviceUuid(failureDecision.deviceUuid);
          setGateError(failureDecision.errorMessage);
          if (!embeddedInInboxRef.current) {
            setOnboardingGate(failureDecision.gate);
          } else {
            setOnboardingGate(
              failureDecision.gate === 'ONBOARDING' ? 'PENDING' : 'ERROR'
            );
            onEmbeddedGateInvalidatedRef.current?.(failureDecision, activeDevUuid);
          }
        }
        setConnectionStatus('ERROR');
        if (apiErr?.status === 403 || apiErr?.errorCode === 'FORBIDDEN' || apiErr?.message?.includes('403')) {
          setInitError(apiErr?.message || 'Akses ditolak. Anda tidak memiliki otorisasi untuk mengakses ruang bimbingan ini.');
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
          } catch (pollErr: unknown) {
            const gateErr = extractGateFailureInput(pollErr);
            if (gateErr) {
              handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
            }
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
            const gateErr = extractGateFailureInput(pubErr);
            if (gateErr) {
              handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
              return;
            }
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
            const gateErr = extractGateFailureInput(ackErr);
            if (gateErr) {
              handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
              return;
            }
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
      } else if (currentDetail.status !== 'ACTIVE' && currentDetail.status !== 'ARCHIVED_READONLY') {
        // Status room di luar ACTIVE, ARCHIVED_READONLY, dan PENDING_WELCOME_ACK (misal SUSPENDED/TERMINATED)
        setConnectionStatus('ERROR');
        setInitError(
          `Ruang obrolan berstatus ${currentDetail.status}. Percakapan tidak dapat diakses saat ini.`
        );
        return;
      }

      // 6.4 Muat draf lokal terenkripsi & antrean offline outbox untuk (userId, roomUuid)
      const outboxStorageKey = buildOfflineOutboxStorageKey(Number(currentUser.id), roomUuid);
      await outboxPersistExecutorRef.current.waitForKeyIdle(outboxStorageKey);
      if (sessionIdRef.current !== currentSessionId) return;
      const outboxKeyGen = outboxPersistExecutorRef.current.bumpGeneration(outboxStorageKey);
      outboxPersistExecutorRef.current.resetKeyTracking(outboxStorageKey);

      const [restoredDraft, restoredOutbox] = await Promise.all([
        loadEncryptedLocalDraft(Number(currentUser.id), activeDevUuid, roomUuid).catch(() => null),
        loadOfflineOutboxList(Number(currentUser.id), activeDevUuid, roomUuid).catch(() => []),
      ]);
      if (sessionIdRef.current !== currentSessionId) return;
      if (restoredDraft) {
        setInputText(restoredDraft.text);
        if (restoredDraft.replyTo) setReplyTarget(restoredDraft.replyTo);
        setDraftStatusText('Draf dipulihkan');
      } else {
        setInputText('');
      }
      const normalizedRestoredOutbox = normalizeRestoredOutboxItems(restoredOutbox);
      outboxCooldownMapRef.current = reconstructOutboxCooldownMap(
        normalizedRestoredOutbox,
        Date.now()
      );
      activeOutboxSessionContextRef.current = {
        sessionId: currentSessionId,
        userId: Number(currentUser.id),
        deviceUuid: activeDevUuid,
        roomUuid,
        storageKey: outboxStorageKey,
        keyGen: outboxKeyGen,
      };
      commitOfflineOutboxMutation(() => normalizedRestoredOutbox, { durable: false });

      // 6.4b Ambil status layanan B-CHAT non-blocking
      fetchBchatServiceStatus()
        .then((st) => {
          if (sessionIdRef.current === currentSessionId && st?.data?.service_status) {
            setServiceStatusBanner(st.data.service_status);
          }
        })
        .catch(() => {});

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
                const refreshed = await fetchRoomDetailChecked(roomUuid, activeDevUuid, currentSessionId);
                if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                  currentDetail = refreshed.data;
                  setRoomDetail(currentDetail);
                  activeSessionUuid = currentDetail.active_session?.session_uuid?.toLowerCase() ?? null;
                }
                if (sessionIdRef.current !== currentSessionId) return;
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
                const refreshed = await fetchRoomDetailChecked(roomUuid, activeDevUuid, currentSessionId);
                if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                  currentDetail = refreshed.data;
                  setRoomDetail(currentDetail);
                  activeSessionUuid = currentDetail.active_session?.session_uuid?.toLowerCase() ?? null;
                }
                if (sessionIdRef.current !== currentSessionId) return;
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
            const gateErr = extractGateFailureInput(relayCheckErr);
            if (gateErr) {
              handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
              return;
            }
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
              const refreshed = await fetchRoomDetailChecked(roomUuid, activeDevUuid, currentSessionId);
              if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                currentDetail = refreshed.data;
                setRoomDetail(currentDetail);
              }
              if (sessionIdRef.current !== currentSessionId) return;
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
          // Periksa terlebih dahulu apakah ada transisi Commit PENDING_ACKS menuju localEpoch
          // (misalnya saat perangkat pengirim Commit ADD atau penerima Welcome reload sebelum kuorum ACK lengkap).
          let hasActiveTransitionAtLocalEpoch = false;
          let addedSelfPending = false;
          try {
            const pendingCheck = await fetchPendingCommits(roomUuid, activeDevUuid, 0);
            const matchingPending = (pendingCheck.data || []).find(
              (c) => c.status === 'PENDING_ACKS' && parseInt(String(c.to_epoch), 10) === localEpoch
            );
            if (matchingPending) {
              hasActiveTransitionAtLocalEpoch = true;
              addedSelfPending =
                matchingPending.added_device_uuid?.toLowerCase() === activeDevUuid.toLowerCase();
            }
          } catch {
            // Biarkan fallback ke deteksi divergensi jika pemeriksaan commit gagal
          }

          if (hasActiveTransitionAtLocalEpoch) {
            setIsTransitioningEpoch(true);
            isTransitioningEpochRef.current = true;
            setStatusDetail(
              addedSelfPending
                ? 'Welcome diproses; menunggu konfirmasi ACK perangkat lain...'
                : 'Menunggu konfirmasi ACK perangkat lain untuk transisi epoch...'
            );
          } else {
            isDiverged = true;
            divergenceReason = `Epoch MLS lokal [${localEpoch}] melebihi epoch aktif server [${updatedServerEpoch}] (kemungkinan commit sebelumnya dibatalkan). Diperlukan sesi aman generasi baru.`;
          }
        }

        if (isRemovedFromGroupRef.current) {
          setHasLocalGroupState(false);
          hasLocalGroupStateRef.current = false;
        } else if (isDiverged) {
          setHasLocalGroupState(false);
          hasLocalGroupStateRef.current = false;
          setIsTransitioningEpoch(false);
          isTransitioningEpochRef.current = false;
          setPendingTransitionCommit(null);

          // Jika ada eviksi PENDING_REMOVE_COMMIT sementara state lokal sudah divergen (mis. pasca-abort commit),
          // alihkan eviksi ke FALLBACK_SESSION_REQUIRED agar mahasiswa dapat langsung memulai sesi aman baru.
          const pendingRemoveWhileDiverged = (currentDetail.pending_evictions ?? []).find(
            (ev) => ev.resolution_mode === 'PENDING_REMOVE_COMMIT'
          );
          if (pendingRemoveWhileDiverged) {
            try {
              await markEvictionFallback(roomUuid, pendingRemoveWhileDiverged.eviction_uuid, {
                device_uuid: activeDevUuid,
                reason: 'LOCAL_EPOCH_DIVERGED_AFTER_ABORTED_COMMIT',
              });
              const updated = await fetchRoomDetailChecked(roomUuid, activeDevUuid, currentSessionId);
              if (updated?.data && sessionIdRef.current === currentSessionId) {
                currentDetail = updated.data;
                setRoomDetail(updated.data);
              }
            } catch {
              // Abaikan jika gagal menandai fallback; pesan divergensi tetap ditampilkan
            }
          }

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
                      const refreshed = await fetchRoomDetailChecked(roomUuid, activeDevUuid, currentSessionId);
                      if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                        setRoomDetail(refreshed.data);
                      }
                    }
                  })
                  .catch((removeErr: unknown) => {
                    const gateErr = extractGateFailureInput(removeErr);
                    if (gateErr) {
                      handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
                    }
                  })
                  .finally(() => {
                    commitRelayInProgressRef.current = false;
                  });
              } else if (
                currentDetail.status === 'ACTIVE' &&
                !currentDetail.eviction_gate?.has_blocking_eviction &&
                !commitRelayInProgressRef.current
              ) {
                // Jika tidak ada transisi berjalan & tidak ada eviksi memblokir, cek penambahan perangkat multi-device
                commitRelayInProgressRef.current = true;
                checkAndInitiateMultiDeviceCommitRelayFlow(
                  workerClient,
                  roomUuid,
                  activeDevUuid,
                  { fencing, userId: Number(currentUser.id) }
                ).then((initResult) => {
                  if (sessionIdRef.current !== currentSessionId) return;
                  if (initResult.initiated) {
                    setIsTransitioningEpoch(true);
                    isTransitioningEpochRef.current = true;
                    setStatusDetail('Menerbitkan transisi penambahan perangkat multi-device (MLS Commit)...');
                  }
                }).catch((initErr: unknown) => {
                  const gateErr = extractGateFailureInput(initErr);
                  if (gateErr) {
                    handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
                  }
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
        } else if (currentDetail.status === 'ARCHIVED_READONLY') {
          // Ruang arsip read-only tanpa GroupState tetap dapat dibuka & membaca riwayat terenkripsi lokal
          setConnectionStatus('CONNECTED');
          setHasLocalGroupState(false);
          hasLocalGroupStateRef.current = false;
          setStatusDetail('Ruang arsip bimbingan (hanya-baca)');
        } else if (localHistoryItems.length > 0) {
          // Jika sudah ada riwayat lokal yang diimpor, tampilkan riwayat dan aktifkan mode baca (Read-Only History)
          setConnectionStatus('CONNECTED');
          setHasLocalGroupState(false);
          hasLocalGroupStateRef.current = false;
          setStatusDetail('Riwayat obrolan aman dimuat dari penyimpanan lokal (Read-Only History)');
          fetchMultiDeviceReadOnlyDiagnostics(roomUuid, activeDevUuid)
            .then((diag) => {
              if (sessionIdRef.current === currentSessionId && !hasLocalGroupStateRef.current) {
                setReadOnlyDiagnostics(diag);
              }
            })
            .catch(() => {});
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
              const gateErr = extractGateFailureInput(sessionAckErr);
              if (gateErr) {
                handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
                return;
              }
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
          const activeSub = subscriberRef.current;
          setConnectionStatus(mapSubscriptionStateToConnectionStatus(status));
          setIsSubscriberReadyForFlush(Boolean(activeSub?.isReadyForOutboundFlush()));
          if (status === 'SUBSCRIBED') {
            if (activeSub?.getIsRecoveryRequired()) {
              return;
            }
            if (activeSub && !activeSub.getHasCompletedInitialReconcile()) {
              setStatusDetail('Menyelaraskan pesan E2EE dari server...');
              return;
            }
            setStatusDetail(
              hasLocalGroupStateRef.current
                ? 'Terhubung aman via E2EE'
                : 'Riwayat obrolan aman dimuat dari penyimpanan lokal (Read-Only History)'
            );
          } else if (status === 'CONNECTING') {
            setStatusDetail(detail || 'Menghubungkan & menyelaraskan saluran real-time...');
          } else if (status === 'RECONNECTING') {
            setStatusDetail(detail || 'Menghubungkan kembali ke saluran real-time...');
          } else if (status === 'ERROR') {
            setStatusDetail(
              detail ||
                activeSub?.getLastReconcileErrorDetail() ||
                'Sinkronisasi pesan atau saluran WebSocket terganggu'
            );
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
                isTransitioningEpochRef.current = false;
                setHasLocalGroupState(true);
                hasLocalGroupStateRef.current = true;
                setReadOnlyDiagnostics(null);
                setSessionDivergenceInfo(null);
                const refreshed = await fetchRoomDetailChecked(roomUuid, activeDevUuid, currentSessionId);
                if (refreshed?.data && sessionIdRef.current === currentSessionId) {
                  setRoomDetail(refreshed.data);
                }
                if (relayRes.type === 'WELCOME_ACK' && sessionIdRef.current === currentSessionId) {
                  initializeChatSession();
                } else if (
                  sessionIdRef.current === currentSessionId &&
                  !commitRelayInProgressRef.current
                ) {
                  // Jika masih ada perangkat tepercaya baru lain yang perlu ditambahkan setelah transisi selesai
                  commitRelayInProgressRef.current = true;
                  checkAndInitiateMultiDeviceCommitRelayFlow(workerClient, roomUuid, activeDevUuid, {
                    fencing,
                    userId: Number(currentUser.id),
                  })
                    .then((nextInit) => {
                      if (sessionIdRef.current !== currentSessionId) return;
                      if (nextInit.initiated) {
                        setIsTransitioningEpoch(true);
                        isTransitioningEpochRef.current = true;
                        setStatusDetail(
                          'Menerbitkan transisi penambahan perangkat multi-device (MLS Commit)...'
                        );
                      }
                    })
                    .catch(() => {})
                    .finally(() => {
                      commitRelayInProgressRef.current = false;
                    });
                }
              }
            } else {
              // Pastikan pengirim commit tidak mematikan status transisi lebih awal selama server masih PENDING_ACKS
              let pendingCommitRow: BchatCommitItem | null = null;
              if (relayRes.reason === 'NO_PENDING_COMMITS') {
                try {
                  const allCommitsRes = await fetchPendingCommits(roomUuid, activeDevUuid, 0);
                  pendingCommitRow =
                    (allCommitsRes.data || []).find((c) => c.status === 'PENDING_ACKS') ?? null;
                } catch {
                  pendingCommitRow = null;
                }
              }
              if (pendingCommitRow) {
                setPendingTransitionCommit(pendingCommitRow);
              } else {
                setIsTransitioningEpoch(false);
                isTransitioningEpochRef.current = false;
                setPendingTransitionCommit(null);
              }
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
            const gateErr = extractGateFailureInput(_err);
            if (gateErr) {
              handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
            }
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
          const uiEffects = resolveIncomingMessageUiEffects({
            contentType: newMsg.content_type,
            isSelf: newMsg.is_self,
            isRoomMuted: isRoomCurrentlyMuted(roomSummary?.mute ?? null),
            showScrollBottom: showScrollBottomRef.current,
          });
          if (uiEffects.shouldSendDeliveredReceipt) {
            submitMessageReceipts(
              roomUuid,
              { status: 'DELIVERED', message_uuids: [newMsg.message_uuid] },
              activeDevUuid
            ).catch((rcptErr: unknown) => {
              const gateErr = extractGateFailureInput(rcptErr);
              if (gateErr) {
                handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
              }
            });
          }
          if (uiEffects.shouldTriggerNotification && typeof window !== 'undefined') {
            const notif = buildSafeGenericNotificationBody(
              currentDetail.partner?.name || 'Mitra Bimbingan',
              currentDetail.tahap?.toLowerCase() === 'skripsi' ? 'Skripsi' : 'Proposal'
            );
            if (uiPrefs.inAppToast && document.hidden === false) {
              setInAppToastMsg(notif);
              setTimeout(() => setInAppToastMsg(null), 4000);
            }
            if (
              uiPrefs.browserNotification &&
              typeof Notification !== 'undefined' &&
              Notification.permission === 'granted' &&
              document.hidden
            ) {
              try {
                new Notification(notif.title, { body: notif.body });
              } catch {
                // Abaikan
              }
            }
          }
          if (uiEffects.shouldIncrementUnreadCounter) {
            setUnreadNewBelowCount((c) => c + 1);
          } else if (uiEffects.shouldAutoScroll) {
            setTimeout(() => scrollToBottom(true), 100);
          }
        },
        onReceiptUpdated: (sig) => {
          if (sessionIdRef.current !== currentSessionId) return;
          if (sig.reader_user_id === Number(currentUser.id)) return;
          setMessages((prev) =>
            prev.map((m) => {
              if (!m.is_self || m.server_sequence > sig.up_to_sequence) return m;
              if (m.delivery_status === 'READ') return m;
              if (sig.status === 'READ') return { ...m, delivery_status: 'READ' };
              if (sig.status === 'DELIVERED' && !m.delivery_status) {
                return { ...m, delivery_status: 'DELIVERED' };
              }
              return m;
            })
          );
        },
        onRoomStatusUpdated: (sig) => {
          if (sessionIdRef.current !== currentSessionId) return;
          if (sig.status === 'ACTIVE' || sig.status === 'ARCHIVED_READONLY') {
            initializeChatSession();
          }
        },
        onPartnerTyping: (isTyping) => {
          if (sessionIdRef.current !== currentSessionId) return;
          setPartnerTyping(isTyping);
          if (partnerTypingTimerRef.current) {
            clearTimeout(partnerTypingTimerRef.current);
            partnerTypingTimerRef.current = null;
          }
          if (isTyping) {
            partnerTypingTimerRef.current = setTimeout(() => {
              setPartnerTyping(false);
            }, 3500);
          }
        },
        onPartnerPresence: (online) => {
          if (sessionIdRef.current !== currentSessionId) return;
          setPartnerOnline(online);
        },
        onError: (err: Error) => {
          if (sessionIdRef.current !== currentSessionId) return;
          const gateErr = extractGateFailureInput(err);
          if (gateErr) {
            handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
            return;
          }
          setIsSubscriberReadyForFlush(Boolean(subscriberRef.current?.isReadyForOutboundFlush()));
          setStatusDetail(`Error sinkronisasi: ${err.message}`);
        },
        onGateInvalidated: (failure: BchatRealtimeGateFailure) => {
          handleLiveGateInvalidation(failure, currentSessionId, activeDevUuid);
        },
        verifyAuthorityBeforeReconnect: async () => {
          if (
            !isMountedRef.current ||
            sessionIdRef.current !== currentSessionId ||
            onboardingGateRef.current !== 'PASSED'
          ) {
            return { valid: false, shouldInvalidateGate: false };
          }
          try {
            const devStatusRes = await getDeviceStatus();
            if (!isMountedRef.current || sessionIdRef.current !== currentSessionId) {
              return { valid: false, shouldInvalidateGate: false };
            }
            const latestList =
              devStatusRes.data.active_devices ??
              (devStatusRes.data.active_device ? [devStatusRes.data.active_device] : []);
            const matchedDev = latestList.find(
              (d) => d.device_uuid.trim().toLowerCase() === activeDevUuid.toLowerCase()
            );
            if (!matchedDev || matchedDev.status?.trim().toUpperCase() !== 'ACTIVE') {
              return {
                valid: false,
                shouldInvalidateGate: true,
                failure: {
                  status: 403,
                  errorCode: 'DEVICE_NOT_ACTIVE',
                  message: 'Perangkat tidak lagi terdaftar aktif di server.',
                },
              };
            }
            if (matchedDev.is_trusted !== true) {
              return {
                valid: false,
                shouldInvalidateGate: true,
                failure: {
                  status: 403,
                  errorCode: 'DEVICE_NOT_TRUSTED',
                  message: 'Kepercayaan perangkat E2EE telah dicabut.',
                },
              };
            }
            const reconSummary = await reconcileDeviceKeyPackages(activeDevUuid);
            if (!isMountedRef.current || sessionIdRef.current !== currentSessionId) {
              return { valid: false, shouldInvalidateGate: false };
            }
            const proof = evaluateKeyPackageGateProof({
              deviceUuid: activeDevUuid,
              localStorageAvailable: true,
              reconciliation: reconSummary,
            });
            if (proof.gate !== 'PASSED') {
              return {
                valid: false,
                shouldInvalidateGate: reconSummary.error
                  ? isGateInvalidatingError({
                      status: reconSummary.error.status,
                      errorCode: reconSummary.error.errorCode,
                      message: proof.errorMessage ?? undefined,
                    })
                  : false,
                failure: {
                  status: reconSummary.error?.status,
                  errorCode: reconSummary.error?.errorCode,
                  message:
                    proof.errorMessage ||
                    'Kesiapan KeyPackage perangkat gagal diverifikasi setelah reconnect.',
                },
              };
            }
            return { valid: true };
          } catch (verifyErr: unknown) {
            const gateErr = extractGateFailureInput(verifyErr);
            if (gateErr) {
              return {
                valid: false,
                shouldInvalidateGate: true,
                failure: {
                  status: gateErr.status,
                  errorCode: gateErr.errorCode,
                  message: gateErr.message || 'Otoritas perangkat E2EE ditolak saat reconnect.',
                },
              };
            }
            return {
              valid: false,
              shouldInvalidateGate: false,
              failure: {
                message: 'Gagal memverifikasi ulang otoritas perangkat setelah reconnect.',
              },
            };
          }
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
          setIsSubscriberReadyForFlush(Boolean(subscriberRef.current?.isReadyForOutboundFlush()));
        },
        onReconcileSettled: () => {
          if (sessionIdRef.current !== currentSessionId) return;
          const activeSub = subscriberRef.current;
          setIsSubscriberReadyForFlush(Boolean(activeSub?.isReadyForOutboundFlush()));
          if (activeSub?.isReadyForOutboundFlush()) {
            setStatusDetail(
              hasLocalGroupStateRef.current
                ? 'Terhubung aman via E2EE'
                : 'Riwayat obrolan aman dimuat dari penyimpanan lokal (Read-Only History)'
            );
          }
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

      // Berlangganan ke private channel Reverb (status SUBSCRIBED hanya dipancarkan sesudah initial REST reconcile sukses)
      subscriber.subscribe();

      // Rekonsiliasi pesan dari REST API via subscriber (Single Source of Truth) untuk menutup celah saat offline
      await subscriber.reconcileFromRest({ coalesceInFlight: true });
      await subscriber.waitForActiveSubscriptionTransition();
      if (sessionIdRef.current !== currentSessionId) return;

      // Tandai DELIVERED untuk pesan partner terbaru yang sudah disinkronkan
      const maxRemoteSeq = subscriber.getHighestObservedSequence();
      if (maxRemoteSeq > 0) {
        submitMessageReceipts(
          roomUuid,
          { status: 'DELIVERED', up_to_sequence: maxRemoteSeq },
          activeDevUuid
        ).catch((rcptErr: unknown) => {
          const gateErr = extractGateFailureInput(rcptErr);
          if (gateErr) {
            handleLiveGateInvalidation(gateErr, currentSessionId, activeDevUuid);
          }
        });
      }

      // Hitung pesan pertama yang belum dibaca oleh user saat ini berdasarkan unread_count ringkasan
      const unreadHint = roomSummaryRef?.current?.unread_count ?? 0;
      if (unreadHint > 0) {
        const partnerItems = (localHistoryItems.length > 0 ? localHistoryItems : [])
          .filter((m) => !m.is_self)
          .sort((a, b) => a.server_sequence - b.server_sequence);
        if (partnerItems.length >= unreadHint) {
          setFirstUnreadSeq(partnerItems[partnerItems.length - unreadHint].server_sequence);
        }
      }

      const currentRecState = subscriber.getRecoveryState();
      setRecoveryState(currentRecState);
      const currentSubState = subscriber.getSubscriptionState();
      setConnectionStatus(mapSubscriptionStateToConnectionStatus(currentSubState));
      setIsSubscriberReadyForFlush(subscriber.isReadyForOutboundFlush());
      const reconcileErrDetail = subscriber.getLastReconcileErrorDetail();
      if (currentRecState.isRecoveryRequired && currentRecState.failedSequence) {
        setStatusDetail(
          `Pemulihan dibutuhkan untuk pesan urutan #${currentRecState.failedSequence}. Pesan baru tetap dapat diproses.`
        );
      } else if (reconcileErrDetail || currentSubState === 'ERROR') {
        setStatusDetail(
          reconcileErrDetail ||
            'Sinkronisasi riwayat pesan awal dengan server gagal. Pengiriman antrean ditahan hingga sinkronisasi pulih.'
        );
      } else if (currentSubState === 'SUBSCRIBED' && subscriber.getHasCompletedInitialReconcile()) {
        setStatusDetail(
          hasLocalGroupStateRef.current
            ? 'Terhubung aman via E2EE'
            : currentDetail.status === 'ARCHIVED_READONLY'
            ? 'Ruang arsip bimbingan (hanya-baca)'
            : 'Riwayat obrolan aman dimuat dari penyimpanan lokal (Read-Only History)'
        );
      } else if (currentSubState === 'CONNECTING' || currentSubState === 'RECONNECTING') {
        setStatusDetail('Menghubungkan & menyelaraskan saluran real-time E2EE...');
      } else if (currentSubState === 'DISCONNECTED') {
        setStatusDetail('Saluran real-time terputus. Menunggu sambungan kembali...');
      }

      const savedScroll = loadRoomScrollOffset(Number(currentUser.id), roomUuid);
      setTimeout(() => {
        if (savedScroll !== null && scrollContainerRef.current && savedScroll > 0) {
          scrollContainerRef.current.scrollTop = savedScroll;
        } else {
          scrollToBottom(false);
        }
      }, 200);
    } catch (err: any) {
      if (sessionIdRef.current !== currentSessionId) return;
      const gateErr = extractGateFailureInput(err);
      if (gateErr) {
        handleLiveGateInvalidation(gateErr, currentSessionId, deviceUuidRef.current);
        return;
      }
      setConnectionStatus('ERROR');
      setInitError(err?.message || 'Gagal menyiapkan sesi obrolan E2EE.');
    }
  }, [selectedRoomUuid, scrollToBottom, resetRoomPresentationState, handleLiveGateInvalidation, fetchRoomDetailChecked]);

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

  // Sinkronkan preloadedDeviceUuid saat Inbox induk menyelesaikan onboarding gate (tanpa bypass diam-diam)
  useEffect(() => {
    if (!embeddedInInbox) return;
    const embeddedDecision = resolveEmbeddedGateState({
      embeddedInInbox: true,
      preloadedDeviceUuid,
    });
    if (embeddedDecision.gate === 'PASSED' && embeddedDecision.deviceUuid) {
      setDeviceUuid(embeddedDecision.deviceUuid);
      setGateError(null);
      setOnboardingGate('PASSED');
    } else {
      setDeviceUuid(null);
      setOnboardingGate('PENDING');
    }
  }, [embeddedInInbox, preloadedDeviceUuid]);

  const runStandaloneInitialGateCheck = useCallback(async () => {
    const activeUserId = userRef.current?.id;
    if (embeddedInInboxRef.current || !activeUserId) return;
    const checkSeq = ++standaloneGateCheckSeqRef.current;
    setGateError(null);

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
          userId: activeUserId,
          backendActiveDeviceUuids,
        });
        return localDevice?.deviceUuid ?? null;
      },
      reconcileKeyPackages: (devUuid) => reconcileDeviceKeyPackages(devUuid),
      isStale: () => checkSeq !== standaloneGateCheckSeqRef.current,
    });
    if (!decision) return;

    if (decision.gate === 'ONBOARDING' || decision.gate === 'KEY_PACKAGE_REQUIRED') {
      standaloneProcessedReadyRef.current = null;
    }
    setDeviceUuid(
      decision.gate === 'PAIRING' ||
        decision.gate === 'KEY_PACKAGE_REQUIRED' ||
        decision.gate === 'PASSED'
        ? decision.deviceUuid
        : null
    );
    setGateError(decision.errorMessage);
    setOnboardingGate(decision.gate);
  }, []);

  useEffect(() => {
    if (embeddedInInbox || !user?.id || onboardingGate !== 'CHECKING') return;
    void runStandaloneInitialGateCheck();
    return () => {
      standaloneGateCheckSeqRef.current += 1;
    };
  }, [embeddedInInbox, user?.id, onboardingGate, runStandaloneInitialGateCheck]);

  const handleRetryStandaloneGate = useCallback(() => {
    if (embeddedInInboxRef.current) return;
    standalonePairingLoopCountRef.current = 0;
    standalonePairingApprovedCountRef.current = 0;
    standaloneKeyPackageLoopCountRef.current = 0;
    standaloneProcessedReadyRef.current = null;
    setInitError(null);
    setGateError(null);
    setConnectionStatus('INITIALIZING');
    setOnboardingGate('CHECKING');
  }, []);

  const handleStandaloneDeviceReady = useCallback(
    async (readyDevUuid: string, meta?: BchatDeviceReadyMeta) => {
      if (embeddedInInboxRef.current || standaloneIsVerifyingReadyRef.current) {
        return;
      }
      const normalizedReady = readyDevUuid.trim().toLowerCase();
      if (normalizedReady && standaloneProcessedReadyRef.current === normalizedReady) {
        return;
      }

      standaloneIsVerifyingReadyRef.current = true;
      const checkSeq = ++standaloneGateCheckSeqRef.current;
      setGateError(null);

      try {
        let activeList: import('@/lib/bchat/api/bchat-api-types').BchatActiveDeviceInfo[] = [];
        let backendAvailable = false;
        try {
          const statusRes = await getDeviceStatus();
          if (checkSeq !== standaloneGateCheckSeqRef.current) return;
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
            reconciliation = await reconcileDeviceKeyPackages(
              matchedActive.device_uuid.trim() || readyDevUuid
            );
          } catch (err) {
            localStorageAvailable = false;
            reconciliationError =
              err instanceof Error
                ? `Gagal memverifikasi kesiapan KeyPackage perangkat: ${err.message}`
                : 'Gagal memverifikasi kesiapan KeyPackage perangkat.';
          }
          if (checkSeq !== standaloneGateCheckSeqRef.current) return;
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
          alreadyProcessedDeviceUuid: standaloneProcessedReadyRef.current,
          pairingLoopCount: standalonePairingLoopCountRef.current,
          keyPackageLoopCount: standaloneKeyPackageLoopCountRef.current,
        });

        if (decision.ignored) {
          return;
        }
        if (decision.shouldIncrementPairingLoop) {
          standalonePairingLoopCountRef.current += 1;
        }
        if (decision.shouldIncrementKeyPackageLoop) {
          standaloneKeyPackageLoopCountRef.current += 1;
        }

        if (decision.gate === 'ONBOARDING' || decision.gate === 'KEY_PACKAGE_REQUIRED' || decision.gate === 'ERROR') {
          standaloneProcessedReadyRef.current = null;
        } else if (decision.gate === 'PAIRING' || decision.gate === 'PASSED') {
          standaloneProcessedReadyRef.current = normalizedReady || null;
        }

        setDeviceUuid(
          decision.gate === 'PAIRING' ||
            decision.gate === 'KEY_PACKAGE_REQUIRED' ||
            decision.gate === 'PASSED'
            ? decision.deviceUuid
            : null
        );
        setGateError(decision.errorMessage);
        setOnboardingGate(decision.gate);
      } finally {
        standaloneIsVerifyingReadyRef.current = false;
      }
    },
    []
  );

  const handleStandalonePairingApproved = useCallback(() => {
    if (embeddedInInboxRef.current) return;
    const decision = resolveOnPairingApprovedDecision({
      deviceUuid,
      pairingApprovedCount: standalonePairingApprovedCountRef.current,
    });
    if (decision.gate === 'ERROR') {
      setGateError(decision.errorMessage);
      setOnboardingGate('ERROR');
      return;
    }
    standalonePairingApprovedCountRef.current += 1;
    standaloneProcessedReadyRef.current = null;
    setGateError(null);
    setOnboardingGate(decision.gate);
  }, [deviceUuid]);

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
    const capturedSessionId = sessionIdRef.current;
    const activeDev = deviceUuid;
    const activeRoom = roomSummary.room_uuid;
    const loadPendingCommitMeta = async () => {
      try {
        const res = await fetchPendingCommits(activeRoom, activeDev, 0);
        const commits = res.data || [];
        const activePending = commits.find((c) => c.status === 'PENDING_ACKS') ?? null;
        if (!isMounted || sessionIdRef.current !== capturedSessionId) return;
        setPendingTransitionCommit(activePending);
        if (!activePending) {
          setIsTransitioningEpoch(false);
          isTransitioningEpochRef.current = false;
          setShowAbortTransitionConfirm(false);
          setAbortTransitionError(null);
          const detailRes = await fetchRoomDetailChecked(activeRoom, activeDev, capturedSessionId);
          if (!detailRes || !isMounted || sessionIdRef.current !== capturedSessionId) return;
          if (detailRes?.data && isMounted) {
            setRoomDetail(detailRes.data);
          }
          if (workerClientRef.current && fencingRef.current) {
            const restoreRes = await workerClientRef.current.restoreGroupState({
              deviceUuid: activeDev,
              roomUuid: activeRoom,
              fencing: fencingRef.current,
            });
            if (!isMounted || sessionIdRef.current !== capturedSessionId) return;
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
              setReadOnlyDiagnostics(null);
              setSessionDivergenceInfo(null);
              setStatusDetail('Terhubung aman via E2EE');
            } else {
              setHasLocalGroupState(false);
              hasLocalGroupStateRef.current = false;
              const pendingEv = (detailRes?.data?.pending_evictions ?? []).find(
                (ev) => ev.resolution_mode === 'PENDING_REMOVE_COMMIT'
              );
              if (pendingEv) {
                try {
                  await markEvictionFallback(activeRoom, pendingEv.eviction_uuid, {
                    device_uuid: activeDev,
                    reason: 'LOCAL_EPOCH_DIVERGED_AFTER_ABORTED_COMMIT',
                  });
                  const updatedDetail = await fetchRoomDetailChecked(activeRoom, activeDev, capturedSessionId);
                  if (updatedDetail?.data && isMounted && sessionIdRef.current === capturedSessionId) {
                    setRoomDetail(updatedDetail.data);
                  }
                } catch {
                  // Best effort fallback
                }
              }
              setSessionDivergenceInfo({
                reason: `Transisi commit pada server belum disahkan (Epoch server ${detailRes?.data?.current_epoch ?? '?'}, lokal ${restoreRes.status === 'FOUND' ? restoreRes.epoch : 'NONE'}).`,
                canInitiateNewSession: detailRes?.data?.my_membership?.role === 'mahasiswa',
              });
            }
          }
        }
      } catch (pollErr: unknown) {
        const gateErr = extractGateFailureInput(pollErr);
        if (gateErr) {
          handleLiveGateInvalidation(gateErr, capturedSessionId, activeDev);
        }
      }
    };

    void loadPendingCommitMeta();
    const intervalId = setInterval(() => {
      void loadPendingCommitMeta();
    }, 3000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
    };
  }, [isTransitioningEpoch, roomSummary, deviceUuid, fetchRoomDetailChecked, handleLiveGateInvalidation]);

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
    const capturedSessionId = sessionIdRef.current;
    const activeDev = deviceUuid;
    const activeRoom = roomSummary.room_uuid;
    const initialActiveUuid = roomDetail?.active_session?.session_uuid?.toLowerCase() ?? null;
    const pollTimer = setInterval(async () => {
      if (cancelled || handshakeInProgressRef.current || sessionIdRef.current !== capturedSessionId) return;
      try {
        const detailRes = await fetchRoomDetailChecked(activeRoom, activeDev, capturedSessionId);
        if (cancelled || sessionIdRef.current !== capturedSessionId) return;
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

        const commitsRes = await fetchPendingCommits(activeRoom, activeDev, undefined, true);
        if (cancelled || sessionIdRef.current !== capturedSessionId) return;
        const hasRelayForMe = (commitsRes.data || []).some(
          (c) =>
            c.added_device_uuid?.toLowerCase() === activeDev.toLowerCase() &&
            (c.status === 'PENDING_ACKS' || (c.status === 'ACTIVE' && !!(c as any).welcome_wire_base64))
        );
        if (hasRelayForMe && !hasLocalGroupStateRef.current) {
          initializeChatSession();
          return;
        }
        if (!hasLocalGroupStateRef.current) {
          const diag = await fetchMultiDeviceReadOnlyDiagnostics(activeRoom, activeDev);
          if (!cancelled && sessionIdRef.current === capturedSessionId && !hasLocalGroupStateRef.current) {
            setReadOnlyDiagnostics(diag);
          }
        }
      } catch (watchErr: unknown) {
        const gateErr = extractGateFailureInput(watchErr);
        if (gateErr) {
          handleLiveGateInvalidation(gateErr, capturedSessionId, activeDev);
        }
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
    fetchRoomDetailChecked,
    handleLiveGateInvalidation,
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

  // Trigger inisiasi Commit ADD multi-device secara aman (dipanggil saat load, berkala, pasca-pairing/history-transfer)
  const triggerMultiDeviceCommitRelayCheck = useCallback(async () => {
    const targetRoomUuid = roomSummaryRef.current?.room_uuid;
    const activeDev = deviceUuidRef.current;
    const activeUserId = userRef.current?.id;
    const capturedSessionId = sessionIdRef.current;
    if (
      !isMountedRef.current ||
      !targetRoomUuid ||
      !activeDev ||
      !activeUserId ||
      !workerClientRef.current ||
      !fencingRef.current ||
      onboardingGateRef.current !== 'PASSED' ||
      !hasLocalGroupStateRef.current ||
      isRemovedFromGroupRef.current ||
      isTransitioningEpochRef.current ||
      commitRelayInProgressRef.current
    ) {
      return;
    }

    commitRelayInProgressRef.current = true;
    try {
      const initResult = await checkAndInitiateMultiDeviceCommitRelayFlow(
        workerClientRef.current,
        targetRoomUuid,
        activeDev,
        { fencing: fencingRef.current, userId: Number(activeUserId) }
      );
      if (!isMountedRef.current || sessionIdRef.current !== capturedSessionId) return;
      if (initResult.initiated) {
        setIsTransitioningEpoch(true);
        isTransitioningEpochRef.current = true;
        setStatusDetail('Menerbitkan transisi penambahan perangkat multi-device (MLS Commit)...');
      }
    } catch (relayErr: unknown) {
      const gateErr = extractGateFailureInput(relayErr);
      if (gateErr) {
        handleLiveGateInvalidation(gateErr, capturedSessionId, activeDev);
      }
    } finally {
      commitRelayInProgressRef.current = false;
    }
  }, [handleLiveGateInvalidation]);

  // Membatalkan transisi Commit PENDING_ACKS yang macet agar perangkat lama dapat dicabut / sesi dapat dirotasi
  const handleAbortPendingTransition = useCallback(
    async (explicitCommitUuid?: string) => {
      const targetRoomUuid = roomSummaryRef.current?.room_uuid;
      const activeDev = deviceUuidRef.current;
      const capturedSessionId = sessionIdRef.current;
      if (!targetRoomUuid || !activeDev || isAbortingTransition) return;

      setIsAbortingTransition(true);
      setAbortTransitionError(null);
      try {
        let targetUuid = explicitCommitUuid ?? pendingTransitionCommit?.commit_uuid;
        if (!targetUuid) {
          const commitsRes = await fetchPendingCommits(targetRoomUuid, activeDev, 0);
          targetUuid = (commitsRes.data || []).find((c) => c.status === 'PENDING_ACKS')?.commit_uuid;
        }
        if (!targetUuid) {
          setIsTransitioningEpoch(false);
          isTransitioningEpochRef.current = false;
          setPendingTransitionCommit(null);
          setShowAbortTransitionConfirm(false);
          return;
        }

        await abortPendingCommitRelay(targetRoomUuid, targetUuid, {
          device_uuid: activeDev,
          reason: 'Dibatalkan oleh pengguna melalui UI karena transisi PENDING_ACKS macet',
        });

        if (!isMountedRef.current || sessionIdRef.current !== capturedSessionId) return;
        setIsTransitioningEpoch(false);
        isTransitioningEpochRef.current = false;
        setPendingTransitionCommit(null);
        setShowAbortTransitionConfirm(false);
        setReadOnlyDiagnostics(null);
        initializeChatSession();
      } catch (abortErr: unknown) {
        const gateErr = extractGateFailureInput(abortErr);
        if (gateErr) {
          handleLiveGateInvalidation(gateErr, capturedSessionId, activeDev);
          return;
        }
        setAbortTransitionError(
          (abortErr as Error)?.message || 'Gagal membatalkan transisi Commit tertunda.'
        );
      } finally {
        if (isMountedRef.current) {
          setIsAbortingTransition(false);
        }
      }
    },
    [pendingTransitionCommit, isAbortingTransition, initializeChatSession, handleLiveGateInvalidation]
  );

  // Polling berkala + trigger fokus tab/online untuk mendeteksi perangkat baru yang siap menerima Commit ADD
  useEffect(() => {
    if (multiDeviceRelayPollingTimerRef.current) {
      clearInterval(multiDeviceRelayPollingTimerRef.current);
      multiDeviceRelayPollingTimerRef.current = null;
    }

    const canCheckRelay =
      onboardingGate === 'PASSED' &&
      hasLocalGroupState &&
      !isRemovedFromGroup &&
      !isTransitioningEpoch &&
      !isUnrecoverableActiveRoom &&
      !waitingState &&
      !isSelectingAdvisee &&
      roomDetail?.status === 'ACTIVE' &&
      !roomDetail?.eviction_gate?.has_blocking_eviction &&
      !roomDetail?.pending_session &&
      Boolean(roomSummary?.room_uuid) &&
      Boolean(deviceUuid);

    if (!canCheckRelay) {
      return;
    }

    const capturedSessionId = sessionIdRef.current;
    const capturedRoomUuid = roomSummary?.room_uuid?.toLowerCase() ?? null;

    const runCheckIfVisible = () => {
      if (
        !isMountedRef.current ||
        sessionIdRef.current !== capturedSessionId ||
        activeRoomUuidRef.current !== capturedRoomUuid
      ) {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void triggerMultiDeviceCommitRelayCheck();
    };

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        runCheckIfVisible();
      }
    };
    const handleOnline = () => runCheckIfVisible();

    multiDeviceRelayPollingTimerRef.current = setInterval(runCheckIfVisible, 10000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
    }

    return () => {
      if (multiDeviceRelayPollingTimerRef.current) {
        clearInterval(multiDeviceRelayPollingTimerRef.current);
        multiDeviceRelayPollingTimerRef.current = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
      }
    };
  }, [
    onboardingGate,
    hasLocalGroupState,
    isRemovedFromGroup,
    isTransitioningEpoch,
    isUnrecoverableActiveRoom,
    waitingState,
    isSelectingAdvisee,
    roomDetail?.status,
    roomDetail?.eviction_gate?.has_blocking_eviction,
    roomDetail?.pending_session,
    roomSummary?.room_uuid,
    deviceUuid,
    triggerMultiDeviceCommitRelayCheck,
  ]);

  // Polling deteksi transfer riwayat masuk untuk perangkat sumber yang eligible (Tahap 2B)
  // HANYA berjalan bila perangkat sudah lulus onboarding, terhubung dengan GroupState lokal valid,
  // tidak berada pada alur First Device Initialization / recovery / waiting, dan memiliki peer tepercaya lain.
  useEffect(() => {
    if (historyTransferPollingTimerRef.current) {
      clearInterval(historyTransferPollingTimerRef.current);
      historyTransferPollingTimerRef.current = null;
    }

    const capturedRoomUuid = roomSummary?.room_uuid ? roomSummary.room_uuid.toLowerCase() : null;

    const canPoll =
      onboardingGate === 'PASSED' &&
      shouldPollIncomingHistoryTransfers({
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
      } catch (_e: unknown) {
        const gateErr = extractGateFailureInput(_e);
        if (gateErr) {
          handleLiveGateInvalidation(gateErr, capturedSessionId, activePollDeviceUuid);
        }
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
  // DRAF LOKAL TERENKRIPSI, OUTBOX OFFLINE, KEHADIRAN, RECEIPTS & TIMELINE
  // ---------------------------------------------------------------------------

  // 1. Transformasi timeline untuk Reply, Edit (10 menit), Delete, dan Link Preview
  const transformedMessages = React.useMemo(
    () => applyMessageTimelineTransform(messages),
    [messages]
  );

  // 2. Autosave draf lokal terenkripsi per (user_id, room_uuid)
  useEffect(() => {
    if (!user?.id || !deviceUuid || !roomSummary?.room_uuid || editingTarget) return;
    if (roomDetail?.status === 'ARCHIVED_READONLY') return;

    const cleanRoom = roomSummary.room_uuid;
    const devUuid = deviceUuid;
    const uid = Number(user.id);

    if (!inputText.trim() && !replyTarget) {
      removeEncryptedLocalDraft(uid, cleanRoom);
      setDraftStatusText(null);
      window.dispatchEvent(new Event('bchat-drafts-changed'));
      return;
    }

    setDraftStatusText('Menyimpan draf...');
    const timer = setTimeout(() => {
      saveEncryptedLocalDraft(uid, devUuid, cleanRoom, {
        text: inputText,
        replyTo: replyTarget || undefined,
        updatedAt: new Date().toISOString(),
      })
        .then(() => {
          if (isMountedRef.current) {
            setDraftStatusText('Draf tersimpan');
            window.dispatchEvent(new Event('bchat-drafts-changed'));
          }
        })
        .catch(() => {
          if (isMountedRef.current) setDraftStatusText(null);
        });
    }, 450);

    return () => clearTimeout(timer);
  }, [inputText, replyTarget, editingTarget, user?.id, deviceUuid, roomSummary?.room_uuid, roomDetail?.status]);

  const handleDeleteLocalDraft = () => {
    if (!user?.id || !roomSummary?.room_uuid) return;
    if (typeof window !== 'undefined' && !window.confirm('Hapus draf lokal untuk ruang obrolan ini?')) {
      return;
    }
    removeEncryptedLocalDraft(Number(user.id), roomSummary.room_uuid);
    setInputText('');
    setReplyTarget(null);
    setDraftStatusText(null);
    window.dispatchEvent(new Event('bchat-drafts-changed'));
  };

  // 3. Peringatan keluar saat pesan masih pending/gagal terkirim (B-CHAT-01 §19.18)
  const hasUnsentOutbox = offlineOutbox.some((o) => o.status === 'QUEUED' || o.status === 'FAILED');
  useEffect(() => {
    if (!hasUnsentOutbox && !isSending) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsentOutbox, isSending]);

  const handleSafeBack = useCallback(() => {
    if (!onBack) return;
    if ((hasUnsentOutbox || isSending) && typeof window !== 'undefined') {
      const ok = window.confirm(
        'Masih ada pesan yang sedang menunggu atau gagal dikirim. Yakin ingin keluar dari ruang ini?'
      );
      if (!ok) return;
    }
    onBack();
  }, [onBack, hasUnsentOutbox, isSending]);

  // 4. Signal Typing Whisper & Presence Heartbeat
  useEffect(() => {
    if (connectionStatus !== 'CONNECTED' || !subscriberRef.current) return;
    subscriberRef.current.sendPresenceWhisper(true);
    const hb = setInterval(() => {
      subscriberRef.current?.sendPresenceWhisper(true);
    }, 20000);
    return () => {
      clearInterval(hb);
      subscriberRef.current?.sendPresenceWhisper(false);
    };
  }, [connectionStatus, roomSummary?.room_uuid]);

  // 5. Auto-flush & manual targeted flush offline outbox sesuai STRICT_FIFO + backoff + serialized persistence
  const flushOfflineOutboxQueue = useCallback(
    async (
      options: { mode: 'AUTO' | 'MANUAL'; targetUuids?: ReadonlySet<string> } = { mode: 'AUTO' }
    ) => {
      const activeSub = subscriberRef.current;
      const canFlush = shouldFlushOfflineOutbox({
        onboardingGate,
        onboardingGateRefCurrent: onboardingGateRef.current,
        roomStatus: roomDetail?.status,
        hasLocalGroupState,
        isTransitioningEpoch,
        hasWorkerClient: Boolean(workerClientRef.current),
        hasFencing: Boolean(fencingRef.current),
        isSubscriberReadyForFlush: Boolean(activeSub?.isReadyForOutboundFlush()),
        isOfflineFlushing: offlineFlushingRef.current,
      });

      const outboxCtx = activeOutboxSessionContextRef.current;
      if (
        !canFlush ||
        !user?.id ||
        !deviceUuid ||
        !roomSummary ||
        !outboxCtx ||
        connectionStatus !== 'CONNECTED'
      ) {
        return;
      }

      const queueSnapshot = offlineOutboxRef.current;
      const selectedTargetUuids =
        options.mode === 'MANUAL'
          ? selectManualTargetOutboxUuids(
              queueSnapshot,
              options.targetUuids ?? new Set<string>()
            )
          : selectAutoEligibleOutboxUuids(
              queueSnapshot,
              outboxCooldownMapRef.current,
              Date.now()
            );

      if (selectedTargetUuids.size === 0) return;

      clearOutboxRetryTimer();
      offlineFlushingRef.current = true;
      const uid = Number(user.id);
      const roomId = roomSummary.room_uuid;
      const devId = deviceUuid;
      const capturedSessionId = sessionIdRef.current;

      try {
        await runOutboxFlushBatch({
          queue: queueSnapshot,
          ...(options.mode === 'MANUAL' ? { manualTargetUuids: selectedTargetUuids } : {}),
          isItemEligible: (item) => selectedTargetUuids.has(item.clientMessageUuid),
          isAborted: () =>
            !isMountedRef.current ||
            sessionIdRef.current !== capturedSessionId ||
            onboardingGateRef.current !== 'PASSED' ||
            !subscriberRef.current?.isReadyForOutboundFlush(),
          onItemSending: (item) => {
            if (!isMountedRef.current || sessionIdRef.current !== capturedSessionId) return;
            const res = applyOutboxBatchTransition(offlineOutboxRef.current, {
              type: 'SENDING',
              clientMessageUuid: item.clientMessageUuid,
            });
            if (res.itemExisted) {
              // Perubahan status SENDING bersifat UI-only: tidak boleh menaikkan durable revision
              // maupun membatalkan persistensi enqueue/antrean lain yang masih berjalan.
              commitOfflineOutboxMutation(() => res.queue, { durable: false });
            }
          },
          sendItem: async (item) => {
            const workerClient = workerClientRef.current;
            const fencing = fencingRef.current;
            if (!workerClient || !fencing) {
              throw new Error('MLS Worker atau fencing tidak tersedia.');
            }
            const innerPayload = encodeChatInnerPayload({
              text: item.text,
              replyTo: item.replyTo,
            });
            const sendRes = await sendApplicationMessageFlow({
              roomUuid: roomId,
              plaintext: innerPayload,
              deviceUuid: devId,
              workerRpc: workerClient,
              fencing,
              clientMessageUuid: item.clientMessageUuid,
              contentType: 1,
              ...(item.replyTo ? { replyToMessageUuid: item.replyTo.messageUuid } : {}),
            });

            if (!isMountedRef.current || sessionIdRef.current !== capturedSessionId) return;
            const sentItem: DecryptedMessageItem = {
              server_sequence: sendRes.messageData.server_sequence,
              message_uuid: sendRes.clientMessageUuid,
              sender_id: uid,
              epoch: parseInt(sendRes.epoch, 10),
              generation: 0,
              content_type: 1,
              is_self: true,
              plaintext: innerPayload,
              client_sent_at: sendRes.messageData.client_sent_at,
              created_at: sendRes.messageData.created_at,
              delivery_status: 'SENT',
            };
            setMessages((prev) =>
              prev.some((m) => m.server_sequence === sentItem.server_sequence)
                ? prev
                : [...prev, sentItem].sort((a, b) => a.server_sequence - b.server_sequence)
            );
            subscriberRef.current?.markSequenceProcessed(sentItem.server_sequence);
          },
          onItemSent: async (item) => {
            if (!isMountedRef.current || sessionIdRef.current !== capturedSessionId) return;
            pendingManualRetryUuidsRef.current.delete(item.clientMessageUuid);
            const res = applyOutboxBatchTransition(offlineOutboxRef.current, {
              type: 'SENT',
              clientMessageUuid: item.clientMessageUuid,
            });
            if (res.itemExisted) {
              commitOfflineOutboxMutation(() => res.queue);
              scheduleOutboxPersistence();
            }
          },
          onItemFailed: async (_queueSnapshot, item, err: any) => {
            if (!isMountedRef.current || sessionIdRef.current !== capturedSessionId) {
              return offlineOutboxRef.current;
            }
            pendingManualRetryUuidsRef.current.delete(item.clientMessageUuid);
            const res = applyOutboxBatchTransition(offlineOutboxRef.current, {
              type: 'FAILED',
              clientMessageUuid: item.clientMessageUuid,
              errorMessage: err?.message || 'Gagal mengirim pesan dari antrean',
            });
            if (!res.itemExisted) {
              return res.queue;
            }
            recordOutboxItemCooldown(
              outboxCooldownMapRef.current,
              res.updatedItem,
              Date.now()
            );
            const nextQueue = commitOfflineOutboxMutation(() => res.queue);
            scheduleOutboxPersistence();
            return nextQueue;
          },
          onGateInvalidated: (err) => {
            const gateErr = extractGateFailureInput(err);
            if (gateErr) {
              handleLiveGateInvalidation(gateErr, capturedSessionId, devId);
            }
          },
        });
      } finally {
        offlineFlushingRef.current = false;
        if (
          isMountedRef.current &&
          sessionIdRef.current === capturedSessionId &&
          onboardingGateRef.current === 'PASSED'
        ) {
          setOutboxScheduleTick((t) => t + 1);
        }
      }
    },
    [
      onboardingGate,
      user?.id,
      deviceUuid,
      roomSummary,
      roomDetail?.status,
      connectionStatus,
      hasLocalGroupState,
      isTransitioningEpoch,
      handleLiveGateInvalidation,
      clearOutboxRetryTimer,
      commitOfflineOutboxMutation,
      scheduleOutboxPersistence,
    ]
  );

  const requestManualRetryItem = useCallback(
    (targetUuid: string) => {
      const outboxCtx = activeOutboxSessionContextRef.current;
      const activeSub = subscriberRef.current;
      const canAttemptNow = shouldFlushOfflineOutbox({
        onboardingGate,
        onboardingGateRefCurrent: onboardingGateRef.current,
        roomStatus: roomDetail?.status,
        hasLocalGroupState,
        isTransitioningEpoch,
        hasWorkerClient: Boolean(workerClientRef.current),
        hasFencing: Boolean(fencingRef.current),
        isSubscriberReadyForFlush: Boolean(
          isSubscriberReadyForFlush && activeSub?.isReadyForOutboundFlush()
        ),
        isOfflineFlushing: false,
      });
      if (
        !canAttemptNow ||
        !outboxCtx ||
        !user?.id ||
        !deviceUuid ||
        !roomSummary ||
        sessionIdRef.current !== outboxCtx.sessionId ||
        connectionStatus !== 'CONNECTED'
      ) {
        return;
      }

      const targetItem = offlineOutboxRef.current.find(
        (q) => q.clientMessageUuid === targetUuid
      );
      if (
        !targetItem ||
        (targetItem.status !== 'FAILED' && targetItem.status !== 'QUEUED')
      ) {
        return;
      }

      outboxCooldownMapRef.current.delete(targetUuid);
      if (offlineFlushingRef.current) {
        pendingManualRetryUuidsRef.current.add(targetUuid);
        return;
      }

      clearOutboxRetryTimer();
      void flushOfflineOutboxQueue({
        mode: 'MANUAL',
        targetUuids: new Set([targetUuid]),
      });
    },
    [
      onboardingGate,
      user?.id,
      deviceUuid,
      roomSummary,
      roomDetail?.status,
      hasLocalGroupState,
      isTransitioningEpoch,
      isSubscriberReadyForFlush,
      connectionStatus,
      clearOutboxRetryTimer,
      flushOfflineOutboxQueue,
    ]
  );

  useEffect(() => {
    clearOutboxRetryTimer();
    const activeSub = subscriberRef.current;
    const canScheduleFlush =
      connectionStatus === 'CONNECTED' &&
      shouldFlushOfflineOutbox({
        onboardingGate,
        onboardingGateRefCurrent: onboardingGateRef.current,
        roomStatus: roomDetail?.status,
        hasLocalGroupState,
        isTransitioningEpoch,
        hasWorkerClient: Boolean(workerClientRef.current),
        hasFencing: Boolean(fencingRef.current),
        isSubscriberReadyForFlush: Boolean(
          isSubscriberReadyForFlush && activeSub?.isReadyForOutboundFlush()
        ),
        isOfflineFlushing: offlineFlushingRef.current,
      });

    const plan = computeOutboxAutoSchedulePlan({
      canFlush: canScheduleFlush,
      queue: offlineOutbox,
      cooldownMap: outboxCooldownMapRef.current,
      pendingManualUuids: pendingManualRetryUuidsRef.current,
      nowMs: Date.now(),
    });

    if (plan.action === 'FLUSH_MANUAL_PENDING') {
      plan.targetUuids.forEach((uuid) => pendingManualRetryUuidsRef.current.delete(uuid));
      void flushOfflineOutboxQueue({ mode: 'MANUAL', targetUuids: plan.targetUuids });
    } else if (plan.action === 'FLUSH_AUTO_NOW') {
      void flushOfflineOutboxQueue({ mode: 'AUTO' });
    } else if (plan.action === 'WAIT_COOLDOWN') {
      const capturedSessionId = sessionIdRef.current;
      const capturedRoomUuid = activeRoomUuidRef.current;
      const capturedToken = ++outboxTimerTokenRef.current;
      outboxRetryTimerRef.current = setTimeout(() => {
        outboxRetryTimerRef.current = null;
        if (
          !shouldAcceptOutboxTimerFire({
            isMounted: isMountedRef.current,
            currentSessionId: sessionIdRef.current,
            capturedSessionId,
            currentRoomUuid: activeRoomUuidRef.current,
            capturedRoomUuid,
            currentToken: outboxTimerTokenRef.current,
            capturedToken,
            onboardingGate: onboardingGateRef.current,
          })
        ) {
          return;
        }
        setOutboxScheduleTick((t) => t + 1);
      }, plan.delayMs);
    }

    return () => {
      clearOutboxRetryTimer();
    };
  }, [
    onboardingGate,
    connectionStatus,
    isSubscriberReadyForFlush,
    roomDetail?.status,
    hasLocalGroupState,
    isTransitioningEpoch,
    offlineOutbox,
    outboxScheduleTick,
    clearOutboxRetryTimer,
    flushOfflineOutboxQueue,
  ]);

  const handleCancelQueuedMessage = (clientMessageUuid: string) => {
    if (!user?.id || !deviceUuid || !roomSummary) return;
    pendingManualRetryUuidsRef.current.delete(clientMessageUuid);
    outboxCooldownMapRef.current.delete(clientMessageUuid);
    commitOfflineOutboxMutation((latest) =>
      latest.filter((q) => q.clientMessageUuid !== clientMessageUuid)
    );
    scheduleOutboxPersistence();
  };

  // 6. Viewport Read Receipts via IntersectionObserver (B-CHAT-01 §6.3)
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (
      !container ||
      !deviceUuid ||
      !roomSummary?.room_uuid ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (typeof document !== 'undefined' && document.hidden) return;
        let maxVisiblePartnerSeq = 0;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          if (el.dataset.bchatIsSelf === 'true') continue;
          const seq = Number(el.dataset.bchatSequence || '0');
          if (Number.isInteger(seq) && seq > maxVisiblePartnerSeq) {
            maxVisiblePartnerSeq = seq;
          }
        }

        if (maxVisiblePartnerSeq > receiptMaxSentSeqRef.current) {
          receiptMaxSentSeqRef.current = maxVisiblePartnerSeq;
          submitMessageReceipts(
            roomSummary.room_uuid,
            { status: 'READ', up_to_sequence: maxVisiblePartnerSeq },
            deviceUuid
          ).catch(() => {});
        }
      },
      { root: container, threshold: 0.6 }
    );

    const bubbles = container.querySelectorAll('[data-bchat-message-bubble="true"]');
    bubbles.forEach((b) => observer.observe(b));
    return () => observer.disconnect();
  }, [transformedMessages, deviceUuid, roomSummary?.room_uuid]);

  // 7. Infinite Scroll ke Atas (cursor_before / before_sequence)
  const handleLoadOlderMessages = async () => {
    if (
      isLoadingOlder ||
      !hasMoreOlder ||
      !roomSummary ||
      !deviceUuid ||
      messages.length === 0
    ) {
      return;
    }
    const minSeq = Math.min(...messages.map((m) => m.server_sequence));
    if (minSeq <= 1) {
      setHasMoreOlder(false);
      return;
    }

    setIsLoadingOlder(true);
    const prevScrollHeight = scrollContainerRef.current?.scrollHeight ?? 0;
    try {
      const res = await fetchMessages(
        roomSummary.room_uuid,
        { before_sequence: minSeq, limit: 30 },
        deviceUuid
      );
      const olderRaw = res.data || [];
      if (olderRaw.length < 30) {
        setHasMoreOlder(false);
      }
      if (olderRaw.length === 0) return;

      // Periksa cache lokal terenkripsi untuk pesan lampau (menghormati Forward Secrecy MLS)
      const localHistoryList = await loadEncryptedHistory(deviceUuid, roomSummary.room_uuid).catch(
        (): DecryptedMessageItem[] => []
      );
      const localMap = new Map<number, DecryptedMessageItem>(
        localHistoryList.map((m): [number, DecryptedMessageItem] => [m.server_sequence, m])
      );
      const resolvedOlder: DecryptedMessageItem[] = olderRaw.map((raw) => {
        const cached = localMap.get(raw.server_sequence);
        if (cached) {
          return { ...cached, delivery_status: raw.delivery_status };
        }
        return {
          server_sequence: raw.server_sequence,
          message_uuid: raw.message_uuid,
          sender_id: raw.sender_id,
          epoch: raw.epoch,
          generation: raw.generation,
          content_type: raw.content_type,
          is_self: Number(raw.sender_id) === Number(user?.id),
          plaintext: '[Dekripsi Gagal]',
          client_sent_at: raw.client_sent_at,
          created_at: raw.created_at,
          delivery_status: raw.delivery_status,
          error: 'Kunci ratchet lokal pesan lampau tidak tersedia pada sesi ini.',
        };
      });

      setMessages((prev) => {
        const existingSeqs = new Set(prev.map((m) => m.server_sequence));
        const uniqueOlder = resolvedOlder.filter((m) => !existingSeqs.has(m.server_sequence));
        if (uniqueOlder.length === 0) return prev;
        return [...uniqueOlder, ...prev].sort((a, b) => a.server_sequence - b.server_sequence);
      });

      requestAnimationFrame(() => {
        if (scrollContainerRef.current) {
          const nextHeight = scrollContainerRef.current.scrollHeight;
          scrollContainerRef.current.scrollTop += Math.max(0, nextHeight - prevScrollHeight);
        }
      });
    } catch (olderErr: unknown) {
      const gateErr = extractGateFailureInput(olderErr);
      if (gateErr) {
        handleLiveGateInvalidation(gateErr, undefined, deviceUuid);
      }
    } finally {
      setIsLoadingOlder(false);
    }
  };

  // 8. Reopen Ruang Arsip oleh Dosen Pembimbing Sah
  const handleReopenArchivedRoom = async () => {
    if (!roomSummary || !deviceUuid || isReopeningRoom || onboardingGateRef.current !== 'PASSED') return;
    setIsReopeningRoom(true);
    try {
      await reopenArchivedRoom(roomSummary.room_uuid, deviceUuid);
      setShowReopenConfirm(false);
      initializeChatSession();
    } catch (err: any) {
      const gateErr = extractGateFailureInput(err);
      if (gateErr) {
        handleLiveGateInvalidation(gateErr, undefined, deviceUuid);
        return;
      }
      setSendError(err?.message || 'Gagal membuka kembali ruang arsip.');
    } finally {
      setIsReopeningRoom(false);
    }
  };

  // 9. Hapus Pesan & Multi-Select Copy / Hapus
  const handleConfirmDeleteMessage = async () => {
    if (
      !deleteConfirmTarget ||
      !roomSummary ||
      !deviceUuid ||
      !workerClientRef.current ||
      !fencingRef.current ||
      onboardingGateRef.current !== 'PASSED'
    ) {
      return;
    }
    const target = deleteConfirmTarget;
    const capturedSessionId = sessionIdRef.current;
    const activeDev = deviceUuid;
    setDeleteConfirmTarget(null);
    try {
      const ctrlPlaintext = encodeDeleteControlPayload(target.message_uuid);
      const sendRes = await sendApplicationMessageFlow({
        roomUuid: roomSummary.room_uuid,
        plaintext: ctrlPlaintext,
        deviceUuid: activeDev,
        workerRpc: workerClientRef.current,
        fencing: fencingRef.current,
        contentType: 3,
        controlAction: 'DELETE',
        targetMessageUuid: target.message_uuid,
      });

      const ctrlMsg: DecryptedMessageItem = {
        server_sequence: sendRes.messageData.server_sequence,
        message_uuid: sendRes.clientMessageUuid,
        sender_id: Number(user?.id),
        epoch: parseInt(sendRes.epoch, 10),
        generation: 0,
        content_type: 3,
        is_self: true,
        plaintext: ctrlPlaintext,
        client_sent_at: sendRes.messageData.client_sent_at,
        created_at: sendRes.messageData.created_at,
      };
      setMessages((prev) =>
        [...prev, ctrlMsg].sort((a, b) => a.server_sequence - b.server_sequence)
      );
      subscriberRef.current?.markSequenceProcessed(ctrlMsg.server_sequence);
    } catch (err: any) {
      const gateErr = extractGateFailureInput(err);
      if (gateErr) {
        handleLiveGateInvalidation(gateErr, capturedSessionId, activeDev);
        return;
      }
      setSendError(err?.message || 'Gagal menghapus pesan.');
    }
  };

  const handleMultiSelectCopy = async (resolvedPartnerName: string) => {
    const picked = transformedMessages.filter((m) => selectedMsgUuids.has(m.message_uuid));
    if (picked.length === 0) return;
    const text = formatMultiSelectCopyText(picked, (m) => (m.is_self ? 'Anda' : resolvedPartnerName));
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Abaikan
    }
    setIsMultiSelectMode(false);
    setSelectedMsgUuids(new Set());
  };

  // ---------------------------------------------------------------------------
  // MANAJEMEN LAMPIRAN E2EE (STAGE 4)
  // ---------------------------------------------------------------------------

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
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

    // Validasi tiap berkas individual + format/magic-bytes/makro (.docm/VBA) sebelum enkripsi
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

      const bytes = new Uint8Array(await file.arrayBuffer());
      const validation = validateBchatAttachmentBinary(bytes, file.name, file.type);
      if (!validation.valid) {
        setAttachmentError(
          validation.errorMessage || `Berkas "${file.name}" ditolak oleh pemeriksa keamanan.`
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
    att: BchatAttachmentItemManifest,
    options?: { previewPdfOnly?: boolean }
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

    const triggerActionOnReadyBlob = (blobUrl: string) => {
      if (options?.previewPdfOnly) {
        setPdfPreviewState({
          attachmentUuid: att.attachmentUuid,
          fileName: att.fileName,
          blobUrl,
        });
        return;
      }
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = att.fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    };

    // Jika sudah ready dengan blobUrl yang masih dimiliki sesi ini, buka / simpan langsung
    const currentStatus = downloadStateMap[key];
    if (
      currentStatus?.status === 'READY' &&
      currentStatus.blobUrl &&
      activeBlobUrlsRef.current.has(currentStatus.blobUrl)
    ) {
      triggerActionOnReadyBlob(currentStatus.blobUrl);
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

      setIsVerifyingDownloadFile(true);
      setDownloadStateMap((prev) => ({
        ...prev,
        [key]: { status: 'VERIFYING', percent: 100 },
      }));

      // Verifikasi keamanan & struktur berkas pasca-dekripsi (fail-closed)
      const binaryCheck = validateBchatAttachmentBinary(
        assembledBytes,
        att.fileName,
        att.mimeType
      );
      setIsVerifyingDownloadFile(false);

      if (!binaryCheck.valid) {
        throw new Error(
          'File tidak dapat dibuka karena verifikasi keamanan atau struktur berkas gagal.'
        );
      }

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

      triggerActionOnReadyBlob(blobUrl);
    } catch (err: any) {
      setIsVerifyingDownloadFile(false);
      if (!isCurrentDownloadSession()) return;
      const gateErr = extractGateFailureInput(err);
      if (gateErr) {
        handleLiveGateInvalidation(gateErr, undefined, deviceUuid);
        return;
      }
      setDownloadStateMap((prev) => ({
        ...prev,
        [key]: {
          status: 'ERROR',
          error: err?.message || 'Gagal mengunduh atau memverifikasi berkas.',
        },
      }));
    }
  };

  const handleDownloadAllAttachments = async (
    msg: DecryptedMessageItem,
    attachments: BchatAttachmentItemManifest[]
  ) => {
    const queue = attachments.map((att) => ({
      id: att.attachmentUuid,
      label: att.fileName,
      payload: att,
    }));
    await runSequentialDownloadQueue(queue, async (item) => {
      await handleDownloadAttachment(msg, item.payload);
    });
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
      onboardingGateRef.current !== 'PASSED' ||
      onboardingGate !== 'PASSED' ||
      !roomSummary ||
      !deviceUuid
    ) {
      return;
    }

    if (roomDetail?.status !== 'ACTIVE') {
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

    // Jika sedang mode Sunting Pesan (maks. 10 menit)
    if (editingTarget) {
      if (!isWithinEditWindow(editingTarget.created_at || editingTarget.client_sent_at)) {
        setSendError('Batas waktu sunting pesan (10 menit) sudah berakhir.');
        setEditingTarget(null);
        return;
      }
      if (!workerClientRef.current || !fencingRef.current || connectionStatus !== 'CONNECTED') {
        setSendError('Penyuntingan pesan membutuhkan koneksi aktif.');
        return;
      }
      const sendSess = sessionIdRef.current;
      setSendingSessionMap((prev) => ({ ...prev, [sendSess]: true }));
      try {
        const ctrlText = encodeEditControlPayload(editingTarget.message_uuid, text);
        const editRes = await sendApplicationMessageFlow({
          roomUuid: roomSummary.room_uuid,
          plaintext: ctrlText,
          deviceUuid,
          workerRpc: workerClientRef.current,
          fencing: fencingRef.current,
          contentType: 3,
          controlAction: 'EDIT',
          targetMessageUuid: editingTarget.message_uuid,
        });
        const ctrlMsg: DecryptedMessageItem = {
          server_sequence: editRes.messageData.server_sequence,
          message_uuid: editRes.clientMessageUuid,
          sender_id: Number(user?.id),
          epoch: parseInt(editRes.epoch, 10),
          generation: 0,
          content_type: 3,
          is_self: true,
          plaintext: ctrlText,
          client_sent_at: editRes.messageData.client_sent_at,
          created_at: editRes.messageData.created_at,
        };
        setMessages((prev) => [...prev, ctrlMsg].sort((a, b) => a.server_sequence - b.server_sequence));
        subscriberRef.current?.markSequenceProcessed(ctrlMsg.server_sequence);
        setEditingTarget(null);
        setInputText('');
      } catch (err: any) {
        const gateErr = extractGateFailureInput(err);
        if (gateErr) {
          handleLiveGateInvalidation(gateErr, sendSess, deviceUuid);
          return;
        }
        setSendError(err?.message || 'Gagal menyunting pesan.');
      } finally {
        setSendingSessionMap((prev) => {
          const next = { ...prev };
          delete next[sendSess];
          return next;
        });
      }
      return;
    }

    // Jika offline dan hanya teks: antrekan ke Offline Outbox terenkripsi lokal (Menunggu dikirim)
    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if ((connectionStatus !== 'CONNECTED' || isBrowserOffline) && !hasPendingFiles && user?.id) {
      const queued = createOfflineOutboxEntry({
        userId: Number(user.id),
        deviceUuid,
        roomUuid: roomSummary.room_uuid,
        text,
        replyTo: replyTarget || undefined,
      });
      commitOfflineOutboxMutation((latest) => [...latest, queued]);
      scheduleOutboxPersistence();
      removeEncryptedLocalDraft(Number(user.id), roomSummary.room_uuid);
      window.dispatchEvent(new Event('bchat-drafts-changed'));
      setInputText('');
      setReplyTarget(null);
      setDraftStatusText(null);
      return;
    }

    if (!workerClientRef.current || !fencingRef.current || connectionStatus !== 'CONNECTED') {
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
    const currentReplyTarget = replyTarget;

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
    subscriberRef.current?.sendTypingWhisper(false);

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
        const controller = new AbortController();
        uploadAbortRef.current = controller;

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
            signal: controller.signal,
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
        uploadAbortRef.current = null;

        attachmentUuids = manifestAttachments.map((a) => a.attachmentUuid);

        const manifest: BchatAttachmentManifest = {
          version: '1.0.0',
          type: 'ATTACHMENT_MANIFEST',
          text: text || undefined,
          attachments: manifestAttachments,
        };

        finalPlaintext = JSON.stringify(manifest);
      } else {
        const firstUrl = extractFirstSafeUrl(text);
        const linkPreview = firstUrl ? await fetchClientLinkPreviewBestEffort(firstUrl) : undefined;
        finalPlaintext = encodeChatInnerPayload({
          text,
          replyTo: currentReplyTarget || undefined,
          linkPreview,
        });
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
        ...(currentReplyTarget ? { replyToMessageUuid: currentReplyTarget.messageUuid } : {}),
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
        delivery_status: sendResult.messageData.delivery_status || 'SENT',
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

      if (user?.id) {
        removeEncryptedLocalDraft(Number(user.id), sendRoomUuid);
        window.dispatchEvent(new Event('bchat-drafts-changed'));
      }
      setInputText('');
      setReplyTarget(null);
      setDraftStatusText(null);
      setPendingFiles([]);
      setUploadProgress(null);
      setTimeout(() => {
        if (isCurrentSendSession()) {
          scrollToBottom(true);
        }
      }, 50);
    } catch (err: any) {
      uploadAbortRef.current = null;
      if (!isCurrentSendSession()) {
        return;
      }
      const gateErr = extractGateFailureInput(err);
      if (gateErr) {
        handleLiveGateInvalidation(gateErr, sendSessionId, sendDeviceUuid);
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
        fetchRoomDetailChecked(sendRoomUuid, sendDeviceUuid, sendSessionId)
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
      !isMountedRef.current ||
      onboardingGateRef.current !== 'PASSED' ||
      onboardingGate !== 'PASSED' ||
      isInitiatingSession ||
      handshakeInProgressRef.current ||
      !workerClientRef.current ||
      !fencingRef.current ||
      !deviceUuid ||
      !roomSummary
    ) {
      return;
    }

    const capturedSessionId = sessionIdRef.current;
    const activeDev = deviceUuid;
    const activeRoom = roomSummary.room_uuid;

    setIsInitiatingSession(true);
    setSessionInitError(null);
    handshakeInProgressRef.current = true;

    try {
      await initiateNextSessionHandshakeFlow(
        workerClientRef.current,
        activeRoom,
        activeDev,
        { fencing: fencingRef.current, allowSessionRotation: true }
      );

      if (
        !isMountedRef.current ||
        sessionIdRef.current !== capturedSessionId ||
        onboardingGateRef.current !== 'PASSED'
      ) {
        return;
      }

      setIsUnrecoverableActiveRoom(false);
      setUnrecoverableMode('NONE');
      setPendingWelcomeRecoveryInfo(null);
      setSessionDivergenceInfo(null);
      setShowNewSessionConfirm(false);
      initializeChatSession();
    } catch (err: unknown) {
      if (!isMountedRef.current || sessionIdRef.current !== capturedSessionId) {
        return;
      }

      const gateErr = extractGateFailureInput(err);
      if (gateErr) {
        handleLiveGateInvalidation(gateErr, capturedSessionId, activeDev);
        return;
      }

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
      } else if (
        err &&
        typeof err === 'object' &&
        'message' in err &&
        typeof (err as { message?: unknown }).message === 'string' &&
        (err as { message: string }).message
      ) {
        msg = (err as { message: string }).message;
      }
      setSessionInitError(msg);
    } finally {
      if (sessionIdRef.current === capturedSessionId) {
        handshakeInProgressRef.current = false;
        if (isMountedRef.current) {
          setIsInitiatingSession(false);
        }
      }
    }
  };

  const handleRetryRecovery = async () => {
    if (!subscriberRef.current || isRetryingRecovery || onboardingGateRef.current !== 'PASSED') return;
    setIsRetryingRecovery(true);
    try {
      await subscriberRef.current.retryRecovery();
      const updatedState = subscriberRef.current.getRecoveryState();
      setRecoveryState(updatedState);
      const subState = subscriberRef.current.getSubscriptionState();
      setConnectionStatus(mapSubscriptionStateToConnectionStatus(subState));
      setIsSubscriberReadyForFlush(subscriberRef.current.isReadyForOutboundFlush());
      const errDetail = subscriberRef.current.getLastReconcileErrorDetail();
      if (updatedState.isRecoveryRequired && updatedState.failedSequence) {
        setStatusDetail(
          `Pemulihan dibutuhkan untuk pesan urutan #${updatedState.failedSequence}. Pesan baru tetap dapat diproses.`
        );
      } else if (subState === 'ERROR' || errDetail) {
        setStatusDetail(
          errDetail || 'Pemulihan sinkronisasi pesan dengan server gagal. Coba lagi nanti.'
        );
      } else if (
        subState === 'SUBSCRIBED' &&
        subscriberRef.current.getHasCompletedInitialReconcile()
      ) {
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

  // Mode embedded mengandalkan gate Inbox induk sepenuhnya tanpa fallback mandiri
  if (embeddedInInbox && onboardingGate !== 'PASSED') {
    if (onboardingGate === 'ERROR') {
      return (
        <div className="p-8 text-center bg-white rounded-3xl border border-rose-100 shadow-sm space-y-4 max-w-lg mx-auto my-12 font-sans">
          <div className="w-14 h-14 mx-auto rounded-3xl bg-rose-50 border border-rose-100 flex items-center justify-center text-rose-600">
            <AlertCircle className="w-7 h-7" />
          </div>
          <div>
            <h3 className="font-bold text-slate-800 text-base">Verifikasi Perangkat E2EE Tertahan</h3>
            <p className="text-xs text-slate-600 mt-2 leading-relaxed">
              {gateError || initError || 'Perangkat belum terverifikasi tepercaya oleh Inbox induk.'}
            </p>
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center justify-center min-h-[420px] p-8 text-center bg-white rounded-3xl border border-slate-100 shadow-sm space-y-3 max-w-lg mx-auto my-12 font-sans">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
        <p className="text-xs font-medium text-slate-500">
          Menunggu verifikasi perangkat tepercaya dari Inbox...
        </p>
      </div>
    );
  }

  // Gate standalone: memeriksa status perangkat di server (fail-closed)
  if (!embeddedInInbox && onboardingGate === 'CHECKING') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[460px] p-8 text-center bg-white rounded-3xl border border-slate-100 shadow-sm space-y-3 max-w-lg mx-auto my-12 font-sans">
        <Loader2 className="w-7 h-7 animate-spin text-emerald-600" />
        <p className="text-xs font-medium text-slate-500">
          Memeriksa kesiapan perangkat E2EE dengan server...
        </p>
      </div>
    );
  }

  // Gate standalone: error verifikasi perangkat atau KeyPackage (fail-closed + tombol retry)
  if (!embeddedInInbox && onboardingGate === 'ERROR') {
    return (
      <div className="p-8 text-center bg-white rounded-3xl border border-rose-100 shadow-sm space-y-4 max-w-lg mx-auto my-12 font-sans">
        <div className="w-14 h-14 mx-auto rounded-3xl bg-rose-50 border border-rose-100 flex items-center justify-center text-rose-600">
          <AlertCircle className="w-7 h-7" />
        </div>
        <div>
          <h3 className="font-bold text-slate-800 text-base">Verifikasi Perangkat E2EE Tertahan</h3>
          <p className="text-xs text-slate-600 mt-2 leading-relaxed">
            {gateError || initError || 'Gagal memverifikasi status perangkat E2EE dengan server.'}
          </p>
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
            onClick={handleRetryStandaloneGate}
            className="px-4 py-2 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-700 transition flex items-center gap-1.5 shadow-sm"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Coba Lagi
          </button>
        </div>
      </div>
    );
  }

  // Gate: Tampilkan onboarding jika perangkat belum terdaftar / perlu publikasi KeyPackage
  if (
    onboardingGate === 'PENDING' ||
    onboardingGate === 'ONBOARDING' ||
    onboardingGate === 'KEY_PACKAGE_REQUIRED'
  ) {
    return (
      <BchatDeviceOnboarding
        currentUser={user ? { id: user.id, email: user.email, role: user.role } : null}
        initialPurpose={onboardingGate === 'KEY_PACKAGE_REQUIRED' ? 'keypackage' : 'onboarding'}
        onDeviceReady={(devUuid, meta) => {
          void handleStandaloneDeviceReady(devUuid, meta);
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
        onPairingApproved={handleStandalonePairingApproved}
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
            disabled={isInitiatingSession || onboardingGate !== 'PASSED'}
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
            disabled={isInitiatingSession || onboardingGate !== 'PASSED'}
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
                disabled={isInitiatingSession || onboardingGate !== 'PASSED'}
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
                    disabled={isInitiatingSession || onboardingGate !== 'PASSED'}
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
              onIncomingHandled={() => {
              setIncomingTransferRequest(null);
              void triggerMultiDeviceCommitRelayCheck();
            }}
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
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${
                  partnerOnline ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                }`}
                title="Status koneksi aktif mitra di ruang obrolan"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${partnerOnline ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                {partnerOnline ? 'Online' : 'Offline'}
              </span>
              {isRoomCurrentlyMuted(roomMuteOverride !== undefined ? roomMuteOverride : roomSummary?.mute) && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 shrink-0" title="Notifikasi ruang dibisukan">
                  <VolumeX className="w-3 h-3" />
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 truncate mt-0.5" title={judulSkripsi}>
              {partnerTyping ? (
                <span className="text-emerald-600 font-semibold italic">Sedang mengetik...</span>
              ) : (
                <>
                  {partnerRole} • <span className="text-slate-400">{judulSkripsi}</span>
                </>
              )}
            </p>
          </div>
        </div>

        {/* Status Pill & Aksi Header */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Pencarian Lokal */}
          <button
            type="button"
            onClick={() => {
              setExtrasInitialTab('search');
              setExtrasModalOpen(true);
            }}
            className="p-1.5 sm:px-2.5 sm:py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold rounded-full transition cursor-pointer inline-flex items-center gap-1"
            title="Cari Pesan Lokal Terenkripsi"
          >
            <Search className="w-3.5 h-3.5 text-slate-600" />
            <span className="hidden md:inline">Cari</span>
          </button>

          {/* Preferensi, Ekspor PDF, Keamanan */}
          <button
            type="button"
            onClick={() => {
              setExtrasInitialTab('preferences');
              setExtrasModalOpen(true);
            }}
            className="p-1.5 sm:px-2.5 sm:py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold rounded-full transition cursor-pointer inline-flex items-center gap-1"
            title="Preferensi, Bisukan Ruang, Ekspor PDF & Log Keamanan"
          >
            <Settings className="w-3.5 h-3.5 text-slate-600" />
          </button>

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
              onClick={handleSafeBack}
              className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition text-xs font-semibold cursor-pointer"
              title="Kembali ke Riwayat"
            >
              Tutup
            </button>
          )}
        </div>
      </div>

      {/* Strip Status Layanan B-CHAT (jika MAINTENANCE / DEGRADED) */}
      {serviceStatusBanner !== 'NORMAL' && (
        <div className={`px-4 py-1.5 text-[11px] font-semibold flex items-center justify-center gap-2 border-b ${
          serviceStatusBanner === 'MAINTENANCE'
            ? 'bg-amber-50 text-amber-800 border-amber-200'
            : 'bg-rose-50 text-rose-800 border-rose-200'
        }`}>
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {serviceStatusBanner === 'MAINTENANCE'
              ? 'Layanan B-CHAT sedang dalam pemeliharaan terjadwal.'
              : 'Sebagian layanan B-CHAT mengalami gangguan koneksi sementara.'}
          </span>
        </div>
      )}

      {/* In-App Toast Notification Generik */}
      {inAppToastMsg && (
        <div className="mx-4 mt-2 px-3.5 py-2 rounded-2xl bg-emerald-900 text-white text-xs flex items-center justify-between shadow-md animate-in fade-in">
          <div>
            <span className="font-bold">{inAppToastMsg.title}: </span>
            <span>{inAppToastMsg.body}</span>
          </div>
          <button
            type="button"
            onClick={() => setInAppToastMsg(null)}
            className="text-emerald-200 hover:text-white ml-2 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Toolbar Multi-Select Salin / Tutup */}
      {isMultiSelectMode && (
        <div className="px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between text-xs">
          <span className="font-bold text-emerald-900">
            {selectedMsgUuids.size} pesan dipilih
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={selectedMsgUuids.size === 0}
              onClick={() => handleMultiSelectCopy(partnerName)}
              className="inline-flex items-center gap-1 px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold disabled:opacity-40 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> Salin
            </button>
            <button
              type="button"
              onClick={() => {
                setIsMultiSelectMode(false);
                setSelectedMsgUuids(new Set());
              }}
              className="px-2.5 py-1 bg-white border border-slate-200 text-slate-700 rounded-lg font-semibold cursor-pointer"
            >
              Batal
            </button>
          </div>
        </div>
      )}

      {/* Banner Arsip Bimbingan Read-Only + Opsi Buka Kembali bagi Dosen */}
      {isArchivedRoomDetail && (
        <div className="px-4 py-2.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            <Lock className="w-4 h-4 text-slate-500 shrink-0" />
            <span>
              <strong>Arsip (Hanya-Baca):</strong> Ruang bimbingan telah selesai/diarsipkan. Riwayat pesan dan berkas tetap dapat dibaca.
            </span>
          </div>
          {roomDetail?.capabilities?.can_reopen && (
            !showReopenConfirm ? (
              <button
                type="button"
                onClick={() => setShowReopenConfirm(true)}
                className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl cursor-pointer transition text-[11px]"
              >
                Buka Kembali Ruang
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-800">Aktifkan kembali ruang ini?</span>
                <button
                  type="button"
                  disabled={isReopeningRoom}
                  onClick={handleReopenArchivedRoom}
                  className="px-2.5 py-1 bg-emerald-700 text-white rounded-lg font-bold text-[11px] cursor-pointer disabled:opacity-50"
                >
                  {isReopeningRoom ? 'Membuka...' : 'Ya, Buka'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowReopenConfirm(false)}
                  className="px-2 py-1 bg-white border border-slate-300 text-slate-700 rounded-lg text-[11px] cursor-pointer"
                >
                  Batal
                </button>
              </div>
            )
          )}
        </div>
      )}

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
                      disabled={isInitiatingSession || onboardingGate !== 'PASSED'}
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
                        disabled={isInitiatingSession || onboardingGate !== 'PASSED'}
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
                          disabled={isInitiatingSession || onboardingGate !== 'PASSED'}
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

        {/* Tombol Infinite Scroll Muat Pesan Lebih Lama */}
        {transformedMessages.length > 0 && hasMoreOlder && (
          <div className="flex justify-center pb-1">
            <button
              type="button"
              disabled={isLoadingOlder}
              onClick={handleLoadOlderMessages}
              className="px-3 py-1 bg-white hover:bg-slate-100 border border-slate-200 rounded-full text-[11px] font-semibold text-slate-600 shadow-2xs transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {isLoadingOlder && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{isLoadingOlder ? 'Memuat pesan lama...' : 'Muat pesan lebih lama'}</span>
            </button>
          </div>
        )}

        {/* Indikator Verifikasi Keamanan File Saat Download */}
        {isVerifyingDownloadFile && (
          <div className="sticky top-2 z-20 mx-auto max-w-md px-3.5 py-2 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center justify-center gap-2 shadow-sm">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Memverifikasi keamanan dan struktur file...</span>
          </div>
        )}

        {/* State Kosong — Kartu Sambutan Tahap Bimbingan */}
        {transformedMessages.length === 0 && offlineOutbox.length === 0 && (
          <div className="flex flex-col items-center justify-center h-52 text-center text-slate-500 space-y-2.5">
            <div className="w-12 h-12 rounded-2xl bg-white border border-slate-200/70 flex items-center justify-center text-emerald-600 shadow-2xs">
              <User className="w-6 h-6" />
            </div>
            <p className="text-xs font-bold text-slate-700">
              {formatWelcomeStageNotice(effectiveStageRaw, isLecturerViewer)}
            </p>
            <p className="text-[11px] text-slate-400 max-w-xs">
              Seluruh pesan dan berkas bimbingan dilindungi enkripsi End-to-End (MLS).
            </p>
            <button
              onClick={() => setIsHistoryTransferModalOpen(true)}
              className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-teal-700 hover:text-teal-800 text-xs font-semibold rounded-xl shadow-2xs transition cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-teal-600" />
              <span>Sinkronkan Riwayat dari Perangkat Lain</span>
            </button>
          </div>
        )}

        {/* Daftar Bubble Pesan (Terkelompok per Tanggal & Pengirim + Reply/Edit/Delete/Read) */}
        {transformedMessages.map((msg, idx) => {
          const isSelf = msg.is_self;
          const timeStr = formatMessageTime(msg.created_at || msg.client_sent_at);
          const hasError = !!msg.error || isHistoryTombstonePlaintext(msg.plaintext);

          const prevMsg = idx > 0 ? transformedMessages[idx - 1] : undefined;
          const currDayKey = getCalendarDayKey(msg.created_at || msg.client_sent_at);
          const prevDayKey = prevMsg
            ? getCalendarDayKey(prevMsg.created_at || prevMsg.client_sent_at)
            : null;
          const showDateDivider = idx === 0 || currDayKey !== prevDayKey;
          const isGrouped = !showDateDivider && shouldGroupConsecutiveMessages(prevMsg, msg);
          const showUnreadDivider =
            firstUnreadSeq !== null && msg.server_sequence === firstUnreadSeq && !isSelf;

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

          // Kasus 3: Pesan Terdekripsi (Teks, Reply/Edit/Delete, Link Preview, atau Lampiran Manifest)
          const isManifestCandidate =
            !msg.isDeleted &&
            (msg.content_type === 2 ||
              (typeof msg.displayPlaintext === 'string' &&
                msg.displayPlaintext.trim().startsWith('{') &&
                msg.displayPlaintext.includes('"ATTACHMENT_MANIFEST"')));
          const manifest = isManifestCandidate ? parseAttachmentManifest(msg.displayPlaintext) : null;
          const isCorruptManifest = isManifestCandidate && !manifest && !hasError;
          const textCss = getTextSizeCssClass(uiPrefs.textSize);
          const canEditThisMsg =
            isSelf &&
            !msg.isDeleted &&
            !hasError &&
            msg.content_type === 1 &&
            roomDetail?.status === 'ACTIVE' &&
            hasLocalGroupState &&
            isWithinEditWindow(msg.created_at || msg.client_sent_at);
          const canDeleteThisMsg =
            isSelf &&
            !msg.isDeleted &&
            !hasError &&
            roomDetail?.status === 'ACTIVE' &&
            hasLocalGroupState;
          const isLongBody = !msg.isDeleted && msg.displayPlaintext.length > 420;
          const isExpandedBody = expandedLongMsgUuids.has(msg.message_uuid);
          const shownBodyText =
            isLongBody && !isExpandedBody
              ? `${msg.displayPlaintext.slice(0, 420)}...`
              : msg.displayPlaintext;
          const textSegments = !isManifestCandidate ? splitTextIntoSegments(shownBodyText) : [];
          const isSelectedForMulti = selectedMsgUuids.has(msg.message_uuid);
          const isHighlighted = highlightedMsgUuid === msg.message_uuid;

          return (
            <React.Fragment key={`${msg.server_sequence}_${msg.message_uuid}`}>
              {showDateDivider && (
                <div className="flex justify-center py-2">
                  <span className="px-3 py-0.5 rounded-full bg-slate-200/80 text-slate-600 text-[10px] font-bold shadow-2xs">
                    {formatChatDateDivider(msg.created_at || msg.client_sent_at)}
                  </span>
                </div>
              )}

              {showUnreadDivider && (
                <div className="flex items-center gap-2 py-1.5">
                  <div className="flex-1 h-px bg-emerald-300" />
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold tracking-wide uppercase">
                    Pesan Belum Dibaca
                  </span>
                  <div className="flex-1 h-px bg-emerald-300" />
                </div>
              )}

              <div
                id={`bchat-msg-${msg.message_uuid}`}
                data-bchat-message-bubble="true"
                data-bchat-sequence={msg.server_sequence}
                data-bchat-is-self={isSelf ? 'true' : 'false'}
                data-bchat-status={
                  msg.isDeleted
                    ? 'deleted'
                    : hasError || isCorruptManifest
                    ? 'error'
                    : manifest
                    ? 'attachment'
                    : 'normal'
                }
                className={`group flex flex-col ${isSelf ? 'items-end' : 'items-start'} ${
                  isGrouped ? '!mt-1' : 'mt-2'
                }`}
              >
                <div className="flex items-end gap-1.5 max-w-[90%] sm:max-w-[74%]">
                  {isMultiSelectMode && (
                    <input
                      type="checkbox"
                      checked={isSelectedForMulti}
                      onChange={(e) => {
                        setSelectedMsgUuids((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(msg.message_uuid);
                          else next.delete(msg.message_uuid);
                          return next;
                        });
                      }}
                      className="mb-2 rounded border-slate-300 text-emerald-600 shrink-0 cursor-pointer"
                    />
                  )}

                  <div
                    className={`px-4 py-2.5 rounded-2xl ${textCss} transition-all shadow-xs ${
                      msg.isDeleted
                        ? 'bg-slate-100 text-slate-500 border border-slate-200 italic'
                        : isSelf
                        ? 'bg-emerald-600 text-white rounded-br-xs'
                        : 'bg-white text-slate-800 border border-slate-200/80 rounded-bl-xs'
                    } ${hasError || isCorruptManifest ? 'border-rose-400 bg-rose-50 text-rose-800' : ''} ${
                      isHighlighted ? 'ring-2 ring-amber-400 ring-offset-2' : ''
                    }`}
                  >
                    {/* Sender Tag untuk Pengirim Peer */}
                    {!isSelf && !isGrouped && (
                      <p className="text-[10px] font-bold text-emerald-700 mb-1">
                        {partnerName}
                      </p>
                    )}

                    {/* Kutipan Reply */}
                    {!msg.isDeleted && msg.replyTo && (
                      <div
                        className={`mb-2 px-2.5 py-1.5 rounded-xl border-l-2 text-[11px] ${
                          isSelf
                            ? 'bg-emerald-700/70 border-emerald-200 text-emerald-50'
                            : 'bg-slate-100 border-emerald-500 text-slate-600'
                        }`}
                      >
                        <p className="font-bold text-[10px]">
                          {msg.replyTo.senderId === Number(user?.id) ? 'Anda' : partnerName}
                        </p>
                        <p className="truncate max-w-xs">{msg.replyTo.excerpt}</p>
                      </div>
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
                        {manifest.text && (
                          <p data-bchat-message-text="true" className="whitespace-pre-wrap break-words">
                            {manifest.text}
                          </p>
                        )}

                        {manifest.attachments.length > 1 && (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => handleDownloadAllAttachments(msg, manifest.attachments)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer ${
                                isSelf
                                  ? 'bg-white/20 hover:bg-white/30 text-white'
                                  : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200'
                              }`}
                            >
                              <Download className="w-3 h-3" />
                              <span>Unduh Semua ({manifest.attachments.length})</span>
                            </button>
                          </div>
                        )}

                        <div className="space-y-1.5 pt-1">
                          {manifest.attachments.map((att) => {
                            const key = `${msg.message_uuid}_${att.attachmentUuid}`;
                            const dl = downloadStateMap[key] || { status: 'IDLE' };
                            const isPdfAttachment =
                              att.fileName.toLowerCase().endsWith('.pdf') ||
                              att.mimeType.toLowerCase() === 'application/pdf';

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
                                      className="font-semibold text-xs truncate max-w-[160px] sm:max-w-[230px]"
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

                                <div className="shrink-0 flex items-center gap-1">
                                  {isPdfAttachment && (dl.status === 'IDLE' || dl.status === 'READY') && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleDownloadAttachment(msg, att, { previewPdfOnly: true })
                                      }
                                      className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer ${
                                        isSelf
                                          ? 'bg-white/15 hover:bg-white/25 text-white'
                                          : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200'
                                      }`}
                                      title="Pratinjau PDF (Sandboxed)"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                      <span className="hidden sm:inline">Pratinjau</span>
                                    </button>
                                  )}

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

                    {/* Kasus 3C: Pesan Teks Normal + Tautan Tervalidasi + Expand */}
                    {!isManifestCandidate && (
                      <div className="space-y-1.5">
                        <p data-bchat-message-text="true" className="whitespace-pre-wrap break-words">
                          {msg.isDeleted ? (
                            'Pesan ini telah dihapus'
                          ) : (
                            textSegments.map((seg, sIdx) =>
                              seg.type === 'link' ? (
                                <button
                                  key={sIdx}
                                  type="button"
                                  onClick={() => setExternalLinkConfirmUrl(seg.value)}
                                  className={`underline font-medium inline-flex items-center gap-0.5 cursor-pointer ${
                                    isSelf ? 'text-emerald-100 hover:text-white' : 'text-emerald-700 hover:text-emerald-900'
                                  }`}
                                >
                                  <span>{seg.value}</span>
                                  <ExternalLink className="w-3 h-3 inline shrink-0" />
                                </button>
                              ) : (
                                <React.Fragment key={sIdx}>{seg.value}</React.Fragment>
                              )
                            )
                          )}
                          {hasError ? ` [Detail: ${msg.error}]` : ''}
                        </p>

                        {isLongBody && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedLongMsgUuids((prev) => {
                                const next = new Set(prev);
                                if (next.has(msg.message_uuid)) next.delete(msg.message_uuid);
                                else next.add(msg.message_uuid);
                                return next;
                              })
                            }
                            className={`text-[11px] font-bold underline cursor-pointer ${
                              isSelf ? 'text-emerald-100' : 'text-emerald-700'
                            }`}
                          >
                            {isExpandedBody ? 'Tampilkan lebih sedikit' : 'Lihat selengkapnya'}
                          </button>
                        )}

                        {/* Kartu Pratinjau Tautan Sisi Klien */}
                        {!msg.isDeleted && msg.linkPreview && (
                          <button
                            type="button"
                            onClick={() => setExternalLinkConfirmUrl(msg.linkPreview!.url)}
                            className={`w-full text-left p-2.5 rounded-xl border text-[11px] transition cursor-pointer ${
                              isSelf
                                ? 'bg-emerald-700/60 border-emerald-500/50 text-emerald-50 hover:bg-emerald-700'
                                : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <p className="font-bold truncate">{msg.linkPreview.title || msg.linkPreview.domain}</p>
                            {msg.linkPreview.description && (
                              <p className="text-[10px] opacity-85 line-clamp-2 mt-0.5">
                                {msg.linkPreview.description}
                              </p>
                            )}
                            <p className="text-[10px] opacity-75 truncate mt-1 flex items-center gap-1">
                              <ExternalLink className="w-3 h-3 shrink-0" />
                              {msg.linkPreview.domain}
                            </p>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Metadata Bawah (Diedit, Waktu & 3-Status Tanda Terima) */}
                    <div
                      className={`flex items-center justify-end gap-1 mt-1 text-[10px] ${
                        msg.isDeleted
                          ? 'text-slate-400'
                          : isSelf
                          ? 'text-emerald-100/90'
                          : 'text-slate-400'
                      }`}
                    >
                      {msg.isEdited && !msg.isDeleted && <span>Diedit •</span>}
                      <span>{timeStr}</span>
                      {isSelf && !msg.isDeleted && (
                        <span
                          title={
                            msg.delivery_status === 'READ'
                              ? 'Dibaca'
                              : msg.delivery_status === 'DELIVERED'
                              ? 'Diterima di perangkat mitra'
                              : 'Terkirim ke server'
                          }
                        >
                          {msg.delivery_status === 'READ' ? (
                            <CheckCheck className="w-3.5 h-3.5 text-sky-200" />
                          ) : msg.delivery_status === 'DELIVERED' ? (
                            <CheckCheck className="w-3.5 h-3.5 text-emerald-200/75" />
                          ) : (
                            <Check className="w-3.5 h-3.5 text-emerald-200/80" />
                          )}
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

                {/* Tombol Aksi Cepat Pesan (Balas, Sunting <= 10m, Hapus, Multi-Pilih) */}
                {!msg.isDeleted && !hasError && (
                  <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1 mt-0.5 px-1 text-[10px] text-slate-500">
                    {roomDetail?.status === 'ACTIVE' && hasLocalGroupState && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTarget(null);
                          setReplyTarget({
                            messageUuid: msg.message_uuid,
                            senderId: msg.sender_id,
                            excerpt: (msg.displayPlaintext || '[Lampiran Terenkripsi]').slice(0, 120),
                          });
                        }}
                        className="p-1 hover:text-emerald-700 rounded cursor-pointer inline-flex items-center gap-0.5"
                        title="Balas pesan"
                      >
                        <Reply className="w-3 h-3" /> Balas
                      </button>
                    )}
                    {canEditThisMsg && (
                      <button
                        type="button"
                        onClick={() => {
                          setReplyTarget(null);
                          setEditingTarget(msg);
                          setInputText(msg.displayPlaintext);
                        }}
                        className="p-1 hover:text-amber-700 rounded cursor-pointer inline-flex items-center gap-0.5"
                        title="Sunting pesan (batas 10 menit)"
                      >
                        <Pencil className="w-3 h-3" /> Sunting
                      </button>
                    )}
                    {canDeleteThisMsg && (
                      <button
                        type="button"
                        onClick={() => setDeleteConfirmTarget(msg)}
                        className="p-1 hover:text-rose-700 rounded cursor-pointer inline-flex items-center gap-0.5"
                        title="Hapus pesan"
                      >
                        <Trash2 className="w-3 h-3" /> Hapus
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setIsMultiSelectMode(true);
                        setSelectedMsgUuids((prev) => new Set(prev).add(msg.message_uuid));
                      }}
                      className="p-1 hover:text-slate-800 rounded cursor-pointer inline-flex items-center gap-0.5"
                      title="Pilih pesan untuk salin massal"
                    >
                      <CheckSquare className="w-3 h-3" /> Pilih
                    </button>
                  </div>
                )}
              </div>
            </React.Fragment>
          );
        })}

        {/* Gelembung Offline Outbox (Menunggu dikirim / Gagal + Coba lagi / Batalkan) */}
        {offlineOutbox.map((q) => (
          <div key={q.clientMessageUuid} className="flex flex-col items-end mt-2">
            <div className="max-w-[85%] sm:max-w-[70%] px-4 py-2.5 rounded-2xl rounded-br-xs text-xs bg-emerald-50 border border-emerald-200 text-emerald-950 shadow-2xs space-y-1.5">
              <p className="whitespace-pre-wrap break-words">{q.text}</p>
              <div className="flex flex-wrap items-center justify-end gap-2 text-[10px]">
                <span className={`font-semibold inline-flex items-center gap-1 ${q.status === 'FAILED' ? 'text-rose-700' : 'text-amber-700'}`}>
                  <Clock className="w-3 h-3" />
                  {q.status === 'FAILED' ? 'Gagal dikirim' : q.status === 'SENDING' ? 'Mengirim...' : 'Menunggu dikirim'}
                </span>
                {q.status === 'FAILED' && (
                  <button
                    type="button"
                    onClick={() => requestManualRetryItem(q.clientMessageUuid)}
                    className="px-2 py-0.5 rounded bg-emerald-600 text-white font-bold cursor-pointer"
                  >
                    Coba lagi
                  </button>
                )}
                {q.status !== 'SENDING' && (
                  <button
                    type="button"
                    onClick={() => void handleCancelQueuedMessage(q.clientMessageUuid)}
                    className="px-2 py-0.5 rounded bg-rose-100 text-rose-700 font-bold cursor-pointer"
                  >
                    Batalkan
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}

        <div ref={messagesEndRef} />

        {/* Floating Scroll to Bottom / X Pesan Baru Button */}
        {(showScrollBottom || unreadNewBelowCount > 0) && (
          <button
            onClick={() => {
              setUnreadNewBelowCount(0);
              scrollToBottom(true);
            }}
            className="fixed bottom-24 right-8 px-3 py-2 bg-white text-slate-700 border border-slate-200 rounded-full shadow-lg hover:bg-slate-50 transition z-20 flex items-center gap-1.5 cursor-pointer text-xs font-bold"
            title="Scroll ke pesan terbaru"
          >
            {unreadNewBelowCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px]">
                {unreadNewBelowCount} pesan baru
              </span>
            )}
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

        {/* Progress Bar Unggah Ciphertext Chunk + Pembatalan */}
        {uploadProgress && (
          <div className="mb-2.5 p-2.5 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs space-y-1.5 text-emerald-800">
            <div className="flex items-center justify-between font-semibold gap-2">
              <span className="flex items-center gap-1.5 truncate">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
                {uploadProgress.status}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <span>{uploadProgress.percent}%</span>
                <button
                  type="button"
                  onClick={() => {
                    if (
                      typeof window === 'undefined' ||
                      window.confirm('Batalkan unggahan berkas yang sedang berjalan?')
                    ) {
                      uploadAbortRef.current?.abort();
                    }
                  }}
                  className="px-2 py-0.5 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-700 text-[10px] font-bold cursor-pointer"
                >
                  Batalkan
                </button>
              </div>
            </div>
            <div className="w-full bg-emerald-200/60 rounded-full h-1.5 overflow-hidden">
              <div
                className="bg-emerald-600 h-1.5 transition-all duration-200"
                style={{ width: `${uploadProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Banner Mode Balas (Reply) / Sunting (Edit) + Indikator Draf Lokal */}
        {(replyTarget || editingTarget || draftStatusText) && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px]">
            {replyTarget ? (
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <Reply className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="font-bold text-slate-700 shrink-0">Membalas:</span>
                <span className="truncate text-slate-500">{replyTarget.excerpt}</span>
                <button
                  type="button"
                  onClick={() => setReplyTarget(null)}
                  className="text-slate-400 hover:text-rose-600 ml-auto cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : editingTarget ? (
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <Pencil className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span className="font-bold text-amber-800 shrink-0">Menyunting pesan</span>
                <span className="truncate text-slate-500">{editingTarget.displayPlaintext}</span>
                <button
                  type="button"
                  onClick={() => {
                    setEditingTarget(null);
                    setInputText('');
                  }}
                  className="text-slate-400 hover:text-rose-600 ml-auto cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <span className="text-slate-400" />
            )}

            {draftStatusText && !editingTarget && (
              <div className="flex items-center gap-2 text-[10px] text-slate-500 shrink-0">
                <span>{draftStatusText}</span>
                {inputText.trim() && (
                  <button
                    type="button"
                    onClick={handleDeleteLocalDraft}
                    className="text-rose-600 hover:underline font-semibold cursor-pointer"
                  >
                    Hapus draf
                  </button>
                )}
              </div>
            )}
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

        {/* Banner Transisi Epoch Multi-Device (Opsi B) + Aksi Pembatalan Bila Macet */}
        {isTransitioningEpoch && (
          <div
            data-bchat-transitioning-banner="true"
            className="mb-2.5 p-3 bg-blue-50/90 border border-blue-200 rounded-2xl text-xs space-y-2 text-blue-900"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-blue-800">
                <RefreshCw className="w-3.5 h-3.5 text-blue-600 shrink-0 animate-spin" />
                <span>
                  Sinkronisasi Transisi Kunci (MLS Commit Relay
                  {pendingTransitionCommit
                    ? ` • Epoch ${pendingTransitionCommit.from_epoch} → ${pendingTransitionCommit.to_epoch}`
                    : ''}
                  )
                </span>
              </div>
              {!showAbortTransitionConfirm && (
                <button
                  type="button"
                  disabled={isAbortingTransition}
                  onClick={() => {
                    setAbortTransitionError(null);
                    setShowAbortTransitionConfirm(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-rose-50 border border-blue-300 hover:border-rose-300 text-blue-900 hover:text-rose-700 text-[11px] font-semibold rounded-lg transition cursor-pointer disabled:opacity-50"
                >
                  <X className="w-3 h-3" />
                  <span>Batalkan Transisi</span>
                </button>
              )}
            </div>
            <p className="text-[11px] text-blue-700 leading-relaxed">
              Ruang obrolan sedang menyinkronkan transisi keanggotaan perangkat secara aman. Pengiriman pesan ditahan sementara hingga seluruh perangkat aktif mengonfirmasi transisi epoch. Jika ada perangkat lama yang sudah hilang dan tidak dapat mengirim ACK, batalkan transisi ini agar perangkat lama dapat dicabut.
            </p>
            {showAbortTransitionConfirm && (
              <div className="p-2.5 bg-white/90 border border-rose-200 rounded-xl space-y-2 text-[11px] text-rose-900">
                <p className="leading-relaxed">
                  <strong>Batalkan transisi PENDING_ACKS ini?</strong> Setelah dibatalkan, Anda dapat mencabut perangkat lama yang hilang di menu <strong>Perangkat</strong> lalu memulai sesi generasi baru bersama lawan bicara.
                </p>
                {abortTransitionError && (
                  <p className="text-rose-700 font-medium">{abortTransitionError}</p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isAbortingTransition}
                    onClick={() => void handleAbortPendingTransition()}
                    className="inline-flex items-center gap-1 px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg transition cursor-pointer disabled:opacity-50"
                  >
                    {isAbortingTransition ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Membatalkan...</span>
                      </>
                    ) : (
                      <span>Ya, Batalkan Transisi</span>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={isAbortingTransition}
                    onClick={() => {
                      setShowAbortTransitionConfirm(false);
                      setAbortTransitionError(null);
                    }}
                    className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg transition cursor-pointer"
                  >
                    Tutup
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Banner Khusus Perangkat Read-Only History */}
        {!isRemovedFromGroup && !hasLocalGroupState && !isTransitioningEpoch && connectionStatus === 'CONNECTED' && roomDetail?.status === 'ACTIVE' && (
          <div
            data-bchat-readonly-banner="true"
            className="mb-2.5 p-3 bg-amber-50/90 border border-amber-200 rounded-2xl text-xs space-y-2 text-amber-900"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-amber-800">
                <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>Mode Baca Riwayat (Read-Only History)</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {readOnlyDiagnostics?.code === 'AWAITING_COMMIT_ACKS' &&
                  readOnlyDiagnostics.pendingCommitUuid && (
                    <button
                      type="button"
                      disabled={isAbortingTransition}
                      onClick={() =>
                        void handleAbortPendingTransition(readOnlyDiagnostics.pendingCommitUuid)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-rose-50 border border-rose-300 text-rose-700 text-[11px] font-semibold rounded-lg transition cursor-pointer disabled:opacity-50"
                    >
                      <X className="w-3 h-3" />
                      <span>
                        {isAbortingTransition ? 'Membatalkan...' : 'Batalkan Transisi Tertunda'}
                      </span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => initializeChatSession()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-amber-100/70 border border-amber-300 text-amber-900 text-[11px] font-semibold rounded-lg transition cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Periksa Ulang Sesi</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsDeviceModalOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold rounded-lg transition cursor-pointer"
                >
                  <Smartphone className="w-3 h-3" />
                  <span>Kelola Perangkat</span>
                </button>
              </div>
            </div>
            {abortTransitionError && (
              <p className="text-[11px] font-medium text-rose-700">{abortTransitionError}</p>
            )}
            <p className="text-[11px] text-amber-800 leading-relaxed">
              {readOnlyDiagnostics?.summary ||
                'Perangkat ini hanya dapat membaca riwayat obrolan yang telah disinkronkan. Pengiriman dan dekripsi pesan baru dinonaktifkan karena perangkat belum terdaftar dalam sesi MLS aktif.'}
            </p>
            {readOnlyDiagnostics && readOnlyDiagnostics.activePeerDevices.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[10px] font-semibold text-amber-800">Perangkat Aktif Terkait:</span>
                {readOnlyDiagnostics.activePeerDevices.map((peer) => (
                  <span
                    key={peer.device_uuid}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/90 border border-amber-300/80 text-[10px] font-medium text-amber-900"
                  >
                    <Smartphone className="w-2.5 h-2.5 text-amber-600" />
                    <span>
                      {peer.device_name}
                      {peer.is_primary_candidate ? ' (Primer)' : ''}
                    </span>
                  </span>
                ))}
              </div>
            )}
            {readOnlyDiagnostics?.guidance && (
              <p className="text-[10px] text-amber-700/95 leading-relaxed bg-white/70 border border-amber-200/80 rounded-xl px-2.5 py-1.5">
                {readOnlyDiagnostics.guidance}
              </p>
            )}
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
              onboardingGate !== 'PASSED' ||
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
              onChange={(e) => {
                const nextVal = e.target.value;
                setInputText(nextVal);
                const nowMs = Date.now();
                if (
                  onboardingGate === 'PASSED' &&
                  connectionStatus === 'CONNECTED' &&
                  nextVal.trim().length > 0 &&
                  nowMs - typingThrottleRef.current > 1800
                ) {
                  typingThrottleRef.current = nowMs;
                  subscriberRef.current?.sendTypingWhisper(true);
                } else if (nextVal.trim().length === 0) {
                  subscriberRef.current?.sendTypingWhisper(false);
                }
              }}
              onKeyDown={handleKeyDown}
              disabled={
                onboardingGate !== 'PASSED' ||
                isSending ||
                isTransitioningEpoch ||
                isRemovedFromGroup ||
                Boolean(roomDetail?.eviction_gate?.has_blocking_eviction) ||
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
                  : isArchivedRoomDetail
                  ? 'Ruang obrolan berstatus arsip (hanya-baca)...'
                  : roomDetail?.status !== 'ACTIVE'
                  ? 'Ruang obrolan belum aktif...'
                  : !hasLocalGroupState
                  ? 'Perangkat dalam mode baca riwayat (belum memiliki sesi MLS aktif)...'
                  : connectionStatus !== 'CONNECTED'
                  ? 'Sedang offline — ketik pesan untuk masuk antrean kirim otomatis...'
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
              onboardingGate !== 'PASSED' ||
              (!inputText.trim() && pendingFiles.length === 0) ||
              isSending ||
              isTransitioningEpoch ||
              isRemovedFromGroup ||
              Boolean(roomDetail?.eviction_gate?.has_blocking_eviction) ||
              (pendingFiles.length > 0 && connectionStatus !== 'CONNECTED') ||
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
          if (!roomSummary || !deviceUuid || onboardingGateRef.current !== 'PASSED') return;
          const capturedSessionId = sessionIdRef.current;
          const activeDev = deviceUuid;
          const refreshed = await fetchRoomDetailChecked(
            roomSummary.room_uuid,
            activeDev,
            capturedSessionId
          );
          if (sessionIdRef.current !== capturedSessionId || onboardingGateRef.current !== 'PASSED') {
            return;
          }
          const nextDetail = refreshed?.data;
          if (nextDetail) {
            setRoomDetail(nextDetail);
          }
          const pendingRemove =
            nextDetail?.pending_evictions?.find(
              (ev) => ev.resolution_mode === 'PENDING_REMOVE_COMMIT'
            ) ??
            evictions?.find((ev) => ev.resolution_mode === 'PENDING_REMOVE_COMMIT');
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
                activeDev,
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
                const updated = await fetchRoomDetailChecked(
                  roomSummary.room_uuid,
                  activeDev,
                  capturedSessionId
                );
                if (updated?.data && sessionIdRef.current === capturedSessionId) setRoomDetail(updated.data);
              }
            } catch (removeErr: unknown) {
              const gateErr = extractGateFailureInput(removeErr);
              if (gateErr) {
                handleLiveGateInvalidation(gateErr, capturedSessionId, activeDev);
              }
            } finally {
              commitRelayInProgressRef.current = false;
            }
          }
        }}
        onDevicesChanged={() => {
          refreshTransferSourceDevices();
          void triggerMultiDeviceCommitRelayCheck();
        }}
        currentDeviceUuid={deviceUuid}
        roomUuid={roomSummary?.room_uuid ?? null}
        onCommitAborted={() => {
          setIsTransitioningEpoch(false);
          isTransitioningEpochRef.current = false;
          setPendingTransitionCommit(null);
          setShowAbortTransitionConfirm(false);
          initializeChatSession();
        }}
        onRequestHistoryTransfer={() => {
          setIsDeviceModalOpen(false);
          setIsHistoryTransferModalOpen(true);
        }}
      />

      {/* MODAL PRATINJAU PDF SANDBOXED */}
      <BchatPdfPreviewModal
        isOpen={Boolean(pdfPreviewState)}
        onClose={() => setPdfPreviewState(null)}
        attachmentUuid={pdfPreviewState?.attachmentUuid ?? null}
        fileName={pdfPreviewState?.fileName ?? 'Dokumen.pdf'}
        blobUrl={pdfPreviewState?.blobUrl ?? null}
        onDownload={() => {
          if (!pdfPreviewState) return;
          const a = document.createElement('a');
          a.href = pdfPreviewState.blobUrl;
          a.download = pdfPreviewState.fileName;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
        }}
      />

      {/* MODAL PENCARIAN LOKAL, PREFERENSI, EKSPOR PDF & KEAMANAN */}
      {roomSummary && (
        <BchatExtrasPanelModal
          isOpen={extrasModalOpen}
          initialTab={extrasInitialTab}
          onClose={() => setExtrasModalOpen(false)}
          roomUuid={roomSummary.room_uuid}
          deviceUuid={deviceUuid}
          tahapLabel={effectiveStageLabel}
          pembimbingKe={effectivePembimbingKe}
          dosenName={isLecturerViewer ? user?.name || 'Dosen Pembimbing' : partnerName}
          mahasiswaName={isLecturerViewer ? partnerName : user?.name || 'Mahasiswa'}
          partnerName={partnerName}
          judulSkripsi={judulSkripsi}
          messages={transformedMessages}
          onJumpToMessage={(msgUuid) => {
            setHighlightedMsgUuid(msgUuid);
            const el = document.getElementById(`bchat-msg-${msgUuid}`);
            el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            setTimeout(() => setHighlightedMsgUuid(null), 2600);
          }}
          uiPrefs={uiPrefs}
          onUpdateUiPrefs={(next) => {
            setUiPrefs(next);
            saveBchatUiPreferences(next);
          }}
          roomMuteState={roomMuteOverride !== undefined ? roomMuteOverride : roomSummary.mute}
          onRoomMuteChanged={(next) => setRoomMuteOverride(next)}
        />
      )}

      {/* KONFIRMASI HAPUS PESAN */}
      {deleteConfirmTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 p-5 shadow-2xl space-y-3">
            <h4 className="font-bold text-sm text-slate-900">Hapus Pesan ini?</h4>
            <p className="text-xs text-slate-600 leading-relaxed">
              Pesan akan diganti menjadi penanda <em>&ldquo;Pesan ini telah dihapus&rdquo;</em> untuk kedua pihak.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmTarget(null)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteMessage()}
                className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Hapus Pesan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* KONFIRMASI BUKA TAUTAN EKSTERNAL */}
      {externalLinkConfirmUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 p-5 shadow-2xl space-y-3">
            <h4 className="font-bold text-sm text-slate-900 flex items-center gap-2">
              <ExternalLink className="w-4 h-4 text-amber-600" />
              Konfirmasi Tautan Eksternal
            </h4>
            <p className="text-xs text-slate-600 leading-relaxed">
              Anda akan membuka situs eksternal. Pastikan tautan ini aman sebelum melanjutkan.
            </p>
            <p className="text-[11px] font-mono bg-slate-50 p-2 rounded-lg border border-slate-200 break-all text-slate-700">
              {externalLinkConfirmUrl}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setExternalLinkConfirmUrl(null)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = externalLinkConfirmUrl;
                  setExternalLinkConfirmUrl(null);
                  window.open(target, '_blank', 'noopener,noreferrer');
                }}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                Lanjutkan
              </button>
            </div>
          </div>
        </div>
      )}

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
            onIncomingHandled={() => {
              setIncomingTransferRequest(null);
              void triggerMultiDeviceCommitRelayCheck();
            }}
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
