/**
 * B-CHAT E2EE Protocol Layer — Real-Time Reverb WebSocket Listener (I-04B.5 / I-04B.5S)
 *
 * Mengimplementasikan subscriber event siaran WebSocket Reverb pada saluran privat
 * `bchat.rooms.{roomUuid}` untuk mendengarkan sinyal tipis (thin signal) `.message.sent`
 * dan merekonsiliasi pesan baru melalui REST API (Single Source of Truth) via Coordinator.
 *
 * Invarian Protokol & Keamanan:
 * 1. Thin Signal: Event WebSocket HANYA membawa metadata non-sensitif (room_uuid, server_sequence, message_uuid, sender_id, created_at).
 *    DILARANG mengharapkan atau membawa ciphertext, plaintext, atau material kriptografi pada WebSocket payload.
 * 2. REST as Single Source of Truth: Penerimaan sinyal WebSocket BUKAN bukti bahwa pesan sudah tersimpan atau valid;
 *    klien WAJIB memicu pengambilan ciphertext via REST API (`fetchMessages`).
 * 3. Coordinator Delegation: Seluruh pemrosesan pesan masuk, verifikasi SHA-256, dan operasi dekripsi Worker
 *    didelegasikan secara ketat ke `bchat-message-coordinator.ts`. Subscriber DILARANG memanggil Worker RPC `DECRYPT_MESSAGE` secara langsung.
 * 4. Deduplication & Ratchet Protection: Sinyal duplikat atau sinyal pesan yang sudah diproses diabaikan secara ketat
 *    untuk mencegah double-fetch dan mencegah kesalahan ratchet MLS ("Desired gen in the past").
 * 5. Self-Message Bypassing: Pesan yang dikirim oleh diri sendiri (sender_id === currentUserId) ditandai dan dilewati
 *    dari alur dekripsi Worker karena kunci ratchet pengirim telah dimusnahkan saat enkripsi.
 * 6. Error Isolation & Monotonic Cursor: Kegagalan dekripsi satu pesan tidak memajukan kursor sequence dan tidak memproses
 *    pesan berikutnya dalam batch demi mencegah ketidakkonsistenan ratchet MLS.
 * 7. Persistent Cursor & Reload Safety: Kursor pemrosesan dipersistenkan secara atomik bersama GroupState di IndexedDB,
 *    sehingga reload halaman (F5) memulihkan kursor yang tepat tanpa memicu re-dekripsi pesan masa lalu.
 */

import { getEcho } from '@/lib/echo';
import { isGateInvalidatingError } from '@/lib/bchat/device/bchat-onboarding-gate';
import type {
  BchatWorkerClient,
  FencingRpcInput,
} from '@/lib/bchat/bchat-poc-rpc';
import {
  reconcileInboundMessages,
  getGroupStateCursor,
  updateGroupStateCursor,
  computeContiguousResolvedSequence,
  isHistoryTombstonePlaintext,
  type DecryptedMessageItem,
  type BchatInboundErrorCategory,
  type UnresolvedSequenceDetail,
} from '@/lib/bchat/message/bchat-message-coordinator';

// -----------------------------------------------------------------------------
// SIGNAL TYPES & CONTRACTS
// -----------------------------------------------------------------------------

export interface BchatMessageSentSignal {
  room_uuid: string;
  server_sequence: number;
  message_uuid: string;
  sender_id: number;
  created_at: string;
}

export interface BchatCommitPublishedSignal {
  room_uuid: string;
  commit_uuid: string;
  commit_type?: 'ADD' | 'REMOVE';
  from_epoch: string | number;
  to_epoch: string | number;
  commit_hash: string;
  added_device_uuid: string | null;
  removed_device_uuid?: string | null;
  created_at: string;
}

export interface BchatReceiptUpdatedSignal {
  room_uuid: string;
  reader_user_id: number;
  status: 'DELIVERED' | 'READ';
  up_to_sequence: number;
  updated_at: string;
}

export interface BchatRoomStatusUpdatedSignal {
  room_uuid: string;
  status: string;
  actor_user_id: number;
  reason: string;
  updated_at: string;
}

export type SubscriptionState =
  | 'IDLE'
  | 'CONNECTING'
  | 'RECONNECTING'
  | 'SUBSCRIBED'
  | 'DISCONNECTED'
  | 'ERROR'
  | 'UNSUBSCRIBED';

export type BchatUiConnectionStatus =
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'OFFLINE'
  | 'ERROR';

export const MESSAGE_SYNC_FALLBACK_INTERVAL_MS = 12000;

/**
 * Memetakan status langganan Reverb ke status koneksi UI secara tegas:
 * Status CONNECTED HANYA berlaku ketika langganan channel benar-benar berstatus SUBSCRIBED.
 */
export function mapSubscriptionStateToConnectionStatus(
  state: SubscriptionState
): BchatUiConnectionStatus {
  if (state === 'SUBSCRIBED') {
    return 'CONNECTED';
  }
  if (state === 'CONNECTING' || state === 'RECONNECTING') {
    return 'RECONNECTING';
  }
  if (state === 'ERROR') {
    return 'ERROR';
  }
  return 'OFFLINE';
}

export interface MessageSyncFallbackGuardParams {
  isRoomActive: boolean;
  onboardingGate: string;
  hasLocalGroupState: boolean;
  isUnrecoverableActiveRoom: boolean;
  hasWaitingState: boolean;
  isDocumentVisible: boolean;
  isOnline: boolean;
  hasActiveSubscriber: boolean;
  isSubscriberUnsubscribed: boolean;
  isReconciling: boolean;
  isFallbackInFlight: boolean;
}

/**
 * Guard murni untuk menentukan apakah fallback rekonsiliasi REST berkala boleh dieksekusi:
 * - Hanya saat room ACTIVE dan onboarding PASSED dengan GroupState lokal valid.
 * - Hanya ketika tab visible dan browser online.
 * - Tidak berjalan jika rekonsiliasi sebelumnya masih berlangsung atau subscriber sudah unsubscribed.
 */
export function shouldRunMessageSyncFallback(
  params: MessageSyncFallbackGuardParams
): boolean {
  return (
    params.isRoomActive &&
    params.onboardingGate === 'PASSED' &&
    params.hasLocalGroupState &&
    !params.isUnrecoverableActiveRoom &&
    !params.hasWaitingState &&
    params.isDocumentVisible &&
    params.isOnline &&
    params.hasActiveSubscriber &&
    !params.isSubscriberUnsubscribed &&
    !params.isReconciling &&
    !params.isFallbackInFlight
  );
}

export interface OutboxFlushReadinessParams {
  onboardingGate: string;
  onboardingGateRefCurrent?: string;
  roomStatus?: string | null;
  hasLocalGroupState: boolean;
  isTransitioningEpoch: boolean;
  hasWorkerClient: boolean;
  hasFencing: boolean;
  isSubscriberReadyForFlush: boolean;
  isOfflineFlushing?: boolean;
}

/**
 * Guard kesiapan pengiriman offline outbox secara menyeluruh:
 * mewajibkan onboarding PASSED, subscriber benar-benar siap pasca initial REST reconciliation,
 * tidak ada rekonsiliasi/recovery tertunda, serta GroupState/fencing/worker aktif siap.
 */
export function shouldFlushOfflineOutbox(params: OutboxFlushReadinessParams): boolean {
  const effectiveRefGate = params.onboardingGateRefCurrent ?? params.onboardingGate;
  return (
    !params.isOfflineFlushing &&
    params.onboardingGate === 'PASSED' &&
    effectiveRefGate === 'PASSED' &&
    params.roomStatus === 'ACTIVE' &&
    params.hasLocalGroupState &&
    !params.isTransitioningEpoch &&
    params.hasWorkerClient &&
    params.hasFencing &&
    params.isSubscriberReadyForFlush
  );
}

export interface BchatRealtimeGateFailure {
  status?: number;
  errorCode?: string;
  message: string;
}

export interface BchatReconnectVerifyResult {
  valid: boolean;
  shouldInvalidateGate?: boolean;
  failure?: BchatRealtimeGateFailure;
}

export function extractGateInvalidatingFailure(
  err: unknown
): BchatRealtimeGateFailure | null {
  if (!err || typeof err !== 'object') {
    return null;
  }
  const obj = err as {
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
  const rawMsg =
    typeof obj.message === 'string' && obj.message.trim()
      ? obj.message.trim()
      : typeof obj.response?.data?.message === 'string' && obj.response.data.message.trim()
        ? obj.response.data.message.trim()
        : typeof obj.data?.message === 'string' && obj.data.message.trim()
          ? obj.data.message.trim()
          : 'Otoritas perangkat E2EE tidak lagi valid.';

  if (!isGateInvalidatingError({ status, errorCode, message: rawMsg })) {
    return null;
  }
  return {
    status,
    errorCode,
    message: rawMsg,
  };
}

export interface BchatRecoveryState {
  isRecoveryRequired: boolean;
  failedSequence: number | null;
  unresolvedSequences: UnresolvedSequenceDetail[];
  sequenceGaps: number[];
  contiguousSequence: number;
  highestObservedSequence: number;
  detail: string | null;
}

export interface BchatRealtimeSubscriberOptions {
  roomUuid: string;
  currentUserId: number;
  deviceUuid: string;
  workerRpc: BchatWorkerClient;
  fencing: FencingRpcInput;
  /** Contiguous verified cursor awal (seluruh 1..initialSequence sudah sah tanpa celah). */
  initialSequence?: number;
  /** Batas bawah sequence sesi aktif: Math.max(0, (active_session.start_sequence ?? 1) - 1). */
  sessionFloor?: number;
  /** UUID sesi aktif agar rekonsiliasi REST selalu memfilter pesan sesi aktif. */
  sessionUuid?: string | null;
  /** Daftar sequence individual valid yang sudah tersimpan lokal (termasuk di atas celah). */
  knownProcessedSequences?: Iterable<number>;
  /** Daftar sequence yang sudah diketahui gagal (tombstone) dari penyimpanan lokal. */
  knownUnresolvedSequences?: Iterable<UnresolvedSequenceDetail>;
  batchLimit?: number;
  onSubscriptionStatusChange?: (status: SubscriptionState, detail?: string) => void;
  onSignalReceived?: (signal: BchatMessageSentSignal, isDuplicate: boolean) => void;
  onCommitPublished?: (signal: BchatCommitPublishedSignal) => void;
  onMessageDecrypted?: (message: DecryptedMessageItem) => void;
  onReconciled?: (reconciledCount: number, latestSequence: number) => void;
  onReconcileSettled?: () => void;
  onRecoveryRequired?: (failedSequence: number, error: string, category?: BchatInboundErrorCategory) => void;
  onRecoveryStateChange?: (state: BchatRecoveryState) => void;
  onReceiptUpdated?: (signal: BchatReceiptUpdatedSignal) => void;
  onRoomStatusUpdated?: (signal: BchatRoomStatusUpdatedSignal) => void;
  onPartnerTyping?: (isTyping: boolean, senderUserId: number) => void;
  onPartnerPresence?: (isOnline: boolean, senderUserId: number) => void;
  onError?: (error: Error) => void;
  onGateInvalidated?: (failure: BchatRealtimeGateFailure) => void;
  verifyAuthorityBeforeReconnect?: () => Promise<BchatReconnectVerifyResult>;
  reconcileMessagesFn?: typeof reconcileInboundMessages;
  getEchoFn?: typeof getEcho;
}

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validasi ketat format dan metadata sinyal WebSocket BchatMessageSent.
 * Mengembalikan objek typed BchatMessageSentSignal jika sah, atau null jika tidak valid.
 */
export function validateMessageSentSignal(data: unknown): BchatMessageSentSignal | null {
  if (!data || typeof data !== 'object') {
    return null;
  }

  const d = data as Record<string, unknown>;

  if (typeof d.room_uuid !== 'string' || !UUID_V4_REGEX.test(d.room_uuid)) {
    return null;
  }

  if (
    typeof d.server_sequence !== 'number' ||
    !Number.isInteger(d.server_sequence) ||
    d.server_sequence <= 0
  ) {
    return null;
  }

  if (typeof d.message_uuid !== 'string' || !UUID_V4_REGEX.test(d.message_uuid)) {
    return null;
  }

  if (
    typeof d.sender_id !== 'number' ||
    !Number.isInteger(d.sender_id) ||
    d.sender_id <= 0
  ) {
    return null;
  }

  if (typeof d.created_at !== 'string' || Number.isNaN(Date.parse(d.created_at))) {
    return null;
  }

  return {
    room_uuid: d.room_uuid.toLowerCase(),
    server_sequence: d.server_sequence,
    message_uuid: d.message_uuid.toLowerCase(),
    sender_id: d.sender_id,
    created_at: d.created_at,
  };
}

// -----------------------------------------------------------------------------
// REAL-TIME SUBSCRIBER CLASS
// -----------------------------------------------------------------------------

export class BchatRealtimeSubscriber {
  private readonly options: BchatRealtimeSubscriberOptions;
  private readonly sessionFloor: number;
  private readonly sessionUuid: string | null;
  private echoChannel: any = null;
  private boundPusherConnection: any = null;
  private connectionStateHandler: ((states: { previous?: string; current?: string }) => void) | null = null;
  private hasConfirmedSubscriptionOnce: boolean = false;
  /** Contiguous verified cursor: seluruh sequence 1..contiguousSequence telah selesai sah tanpa celah. */
  private contiguousSequence: number;
  /** Sequence tertinggi yang pernah diamati dari server/WS/outbound untuk mendeteksi celah secara eksplisit. */
  private highestObservedSequence: number;
  /** Himpunan sequence individual yang benar-benar telah diproses secara valid (inbound/outbound). */
  private readonly processedSequences: Set<number> = new Set();
  /** Peta sequence yang gagal secara kriptografis/integritas dan membutuhkan tindakan recovery. */
  private readonly unresolvedSequences: Map<number, UnresolvedSequenceDetail> = new Map();
  private readonly hasExplicitLocalKnowledge: boolean;
  private isReconciling: boolean = false;
  private hasPendingReconcileRequest: boolean = false;
  private isRecoveryRequired: boolean = false;
  private recoveryErrorDetail: string | null = null;
  private lastFailedSequence: number | null = null;
  private subscriptionState: SubscriptionState = 'IDLE';
  private isGateInvalidated: boolean = false;
  private hasEmittedGateInvalidation: boolean = false;
  private isTransportConnected: boolean = false;
  private hasVerifiedAuthorityForConnection: boolean = false;
  private hasCompletedInitialReconcile: boolean = false;
  private connectionTransitionGeneration: number = 0;
  private lastReconcileStartGen: number = -1;
  private initialSubscribePromise: Promise<void> | null = null;
  private initialSubscribeGeneration: number | null = null;
  private reconnectVerifyPromise: Promise<void> | null = null;
  private reconnectVerifyGeneration: number | null = null;
  private inFlightReconcilePromise: Promise<number> | null = null;
  private pendingReconcileRetryUnresolved: boolean = false;
  private lastReconcileFailure: {
    errorCategory?: BchatInboundErrorCategory;
    errorStatus?: number;
    errorCode?: string;
    message: string;
  } | null = null;

  constructor(options: BchatRealtimeSubscriberOptions) {
    this.options = options;
    this.sessionFloor =
      typeof options.sessionFloor === 'number' &&
      Number.isInteger(options.sessionFloor) &&
      options.sessionFloor > 0
        ? options.sessionFloor
        : 0;
    this.sessionUuid =
      typeof options.sessionUuid === 'string' && options.sessionUuid.trim() !== ''
        ? options.sessionUuid.trim().toLowerCase()
        : null;

    const rawInitial =
      typeof options.initialSequence === 'number' && options.initialSequence > 0
        ? options.initialSequence
        : 0;
    const baseInitial = Math.max(this.sessionFloor, rawInitial);
    this.contiguousSequence = baseInitial;
    this.highestObservedSequence = baseInitial;
    this.hasExplicitLocalKnowledge =
      options.knownProcessedSequences !== undefined ||
      options.knownUnresolvedSequences !== undefined;

    if (baseInitial > 0) {
      for (let s = 1; s <= baseInitial; s++) {
        this.processedSequences.add(s);
      }
    }

    if (options.knownProcessedSequences) {
      for (const seq of Array.from(options.knownProcessedSequences)) {
        if (typeof seq === 'number' && Number.isInteger(seq) && seq > 0) {
          this.processedSequences.add(seq);
          this.highestObservedSequence = Math.max(this.highestObservedSequence, seq);
        }
      }
    }

    if (options.knownUnresolvedSequences) {
      for (const detail of Array.from(options.knownUnresolvedSequences)) {
        if (
          detail &&
          typeof detail.server_sequence === 'number' &&
          Number.isInteger(detail.server_sequence) &&
          detail.server_sequence > this.sessionFloor
        ) {
          this.processedSequences.delete(detail.server_sequence);
          this.unresolvedSequences.set(detail.server_sequence, detail);
          this.highestObservedSequence = Math.max(
            this.highestObservedSequence,
            detail.server_sequence
          );
        }
      }
    }

    this.contiguousSequence = computeContiguousResolvedSequence(
      this.processedSequences,
      Math.max(this.sessionFloor, this.contiguousSequence)
    );

    if (this.unresolvedSequences.size > 0) {
      const sortedUnresolved = this.getUnresolvedSequences();
      const first = sortedUnresolved[0];
      this.isRecoveryRequired = sortedUnresolved.some((u) => u.requiresRecovery);
      this.lastFailedSequence = first?.server_sequence ?? null;
      this.recoveryErrorDetail = first?.error ?? null;
    }
  }

  public getSubscriptionState(): SubscriptionState {
    return this.subscriptionState;
  }

  public getIsReconciling(): boolean {
    return this.isReconciling;
  }

  public getSessionFloor(): number {
    return this.sessionFloor;
  }

  public getSessionUuid(): string | null {
    return this.sessionUuid;
  }

  /** Mengembalikan contiguous verified cursor (tidak pernah melompati celah/pesan gagal). */
  public getLatestSequence(): number {
    return this.contiguousSequence;
  }

  public getContiguousSequence(): number {
    return this.contiguousSequence;
  }

  public getHighestObservedSequence(): number {
    return this.highestObservedSequence;
  }

  public getProcessedSequences(): number[] {
    return Array.from(this.processedSequences).sort((a, b) => a - b);
  }

  public getUnresolvedSequences(): UnresolvedSequenceDetail[] {
    return Array.from(this.unresolvedSequences.values()).sort(
      (a, b) => a.server_sequence - b.server_sequence
    );
  }

  /**
   * Mendeteksi secara eksplisit seluruh sequence gap di rentang (contiguousSequence + 1 .. highestObservedSequence)
   * yang belum berhasil diproses (mencakup pesan yang belum diterima maupun pesan gagal/unresolved).
   */
  public getSequenceGaps(): number[] {
    const gaps: number[] = [];
    for (let s = this.contiguousSequence + 1; s <= this.highestObservedSequence; s++) {
      if (!this.processedSequences.has(s)) {
        gaps.push(s);
      }
    }
    return gaps;
  }

  public getRecoveryState(): BchatRecoveryState {
    return {
      isRecoveryRequired: this.isRecoveryRequired,
      failedSequence: this.lastFailedSequence,
      unresolvedSequences: this.getUnresolvedSequences(),
      sequenceGaps: this.getSequenceGaps(),
      contiguousSequence: this.contiguousSequence,
      highestObservedSequence: this.highestObservedSequence,
      detail: this.recoveryErrorDetail,
    };
  }

  /**
   * Menandai sequence tertentu (misalnya pesan outbound sendiri) telah selesai diproses oleh klien
   * agar tidak direkonsiliasi/didekripsi ulang.
   *
   * INVARIAN KRITIS:
   * Outbound message TIDAK BOLEH memajukan contiguousSequence atau persistent cursor melewati
   * inbound sequence gap atau pesan yang belum terselesaikan!
   */
  public markSequenceProcessed(sequence: number): void {
    if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence <= 0) {
      return;
    }

    this.unresolvedSequences.delete(sequence);
    this.processedSequences.add(sequence);
    this.highestObservedSequence = Math.max(this.highestObservedSequence, sequence);

    const prevContiguous = this.contiguousSequence;
    this.contiguousSequence = computeContiguousResolvedSequence(
      this.processedSequences,
      this.contiguousSequence
    );

    if (this.contiguousSequence > prevContiguous) {
      updateGroupStateCursor({
        deviceUuid: this.options.deviceUuid,
        roomUuid: this.options.roomUuid,
        sequence: this.contiguousSequence,
        fencing: {
          ownerToken: this.options.fencing.ownerToken,
          generation: this.options.fencing.generation,
        },
      }).catch((_err) => {
        // noop: safe fail
      });
    }

    // Jika outbound baru berada di atas contiguousSequence + 1 (ada celah inbound tertunda),
    // picu rekonsiliasi REST secara aman agar pesan inbound yang tertinggal segera diproses.
    if (
      sequence > this.contiguousSequence + 1 &&
      this.subscriptionState === 'SUBSCRIBED' &&
      !this.isReconciling
    ) {
      this.reconcileFromRest().catch((_err) => {});
    }

    this.emitRecoveryState();
  }

  /**
   * Menyinkronkan state subscriber dari daftar riwayat lokal yang baru diperbarui
   * (misalnya pasca History Transfer yang sah), menutup celah yang sudah pulih,
   * dan memajukan contiguous cursor secara atomik jika tidak ada lagi celah di bawahnya.
   */
  public async syncFromLocalHistory(items: DecryptedMessageItem[]): Promise<void> {
    for (const item of items) {
      const seq = item.server_sequence;
      if (!Number.isInteger(seq) || seq <= 0) continue;
      this.highestObservedSequence = Math.max(this.highestObservedSequence, seq);

      if (isHistoryTombstonePlaintext(item.plaintext)) {
        if (
          seq > this.sessionFloor &&
          !this.processedSequences.has(seq) &&
          !this.unresolvedSequences.has(seq)
        ) {
          this.unresolvedSequences.set(seq, {
            server_sequence: seq,
            message_uuid: item.message_uuid,
            errorCategory:
              item.plaintext === '[Integritas Gagal]' || item.plaintext === '[Format Corrupt]'
                ? 'PAYLOAD_INTEGRITY_ERROR'
                : 'MLS_CRYPTO_ERROR',
            error: item.error || `Pesan urutan #${seq} belum dapat didekripsi secara kriptografis.`,
            requiresRecovery: true,
          });
        }
      } else {
        this.unresolvedSequences.delete(seq);
        this.processedSequences.add(seq);
      }
    }

    const prevContiguous = this.contiguousSequence;
    this.contiguousSequence = computeContiguousResolvedSequence(
      this.processedSequences,
      this.contiguousSequence
    );

    if (this.contiguousSequence > prevContiguous) {
      await updateGroupStateCursor({
        deviceUuid: this.options.deviceUuid,
        roomUuid: this.options.roomUuid,
        sequence: this.contiguousSequence,
        fencing: {
          ownerToken: this.options.fencing.ownerToken,
          generation: this.options.fencing.generation,
        },
      }).catch(() => {});
    }

    this.refreshRecoveryFlags();
    this.emitRecoveryState();
  }

  /**
   * Menginisialisasi kursor dari IndexedDB GroupState secara asinkron.
   * Tidak akan melompati sequence unresolved atau celah yang sudah terdeteksi dari riwayat lokal.
   */
  public async initializeFromPersistence(): Promise<number> {
    try {
      const persistentCursor = await getGroupStateCursor(
        this.options.deviceUuid,
        this.options.roomUuid
      );
      if (this.contiguousSequence < this.sessionFloor) {
        this.contiguousSequence = this.sessionFloor;
      }
      if (persistentCursor > this.contiguousSequence) {
        const minUnresolved = this.getUnresolvedSequences()[0]?.server_sequence;
        const hasBlockingUnresolved =
          minUnresolved !== undefined &&
          minUnresolved > this.sessionFloor &&
          minUnresolved <= persistentCursor;

        // Jika konstruktor membawa peta riwayat lokal secara eksplisit dan ada gap/unresolved
        // di bawah persistentCursor pada sesi aktif (rentang sessionFloor+1..persistentCursor),
        // jangan lompati gap; namun sequence sesi ARCHIVED (<= sessionFloor) tidak pernah dianggap gap.
        if (!hasBlockingUnresolved && !this.hasExplicitLocalKnowledge) {
          this.contiguousSequence = persistentCursor;
          this.highestObservedSequence = Math.max(this.highestObservedSequence, persistentCursor);
          for (let s = 1; s <= persistentCursor; s++) {
            this.processedSequences.add(s);
          }
        } else if (!hasBlockingUnresolved && this.hasExplicitLocalKnowledge) {
          // Maju dari batas bawah sesi aktif sejauh tidak ada celah pada knownProcessedSequences
          let safeTarget = Math.max(this.contiguousSequence, this.sessionFloor);
          while (safeTarget < persistentCursor && this.processedSequences.has(safeTarget + 1)) {
            safeTarget++;
          }
          this.contiguousSequence = safeTarget;
          this.highestObservedSequence = Math.max(this.highestObservedSequence, persistentCursor);
        } else {
          this.highestObservedSequence = Math.max(this.highestObservedSequence, persistentCursor);
        }
      }
      this.emitRecoveryState();
      return this.contiguousSequence;
    } catch (_err) {
      return this.contiguousSequence;
    }
  }

  /**
   * Berlangganan ke saluran privat Reverb `bchat.rooms.{roomUuid}`.
   * Dilengkapi idempotency guard untuk mencegah pendaftaran listener berulang.
   * Status SUBSCRIBED hanya ditetapkan setelah library mengonfirmasi langganan channel.
   */
  public subscribe(): void {
    if (
      this.isGateInvalidated ||
      this.subscriptionState === 'SUBSCRIBED' ||
      this.subscriptionState === 'CONNECTING' ||
      this.subscriptionState === 'RECONNECTING'
    ) {
      return;
    }

    const echo = (this.options.getEchoFn ?? getEcho)(this.options.deviceUuid);
    if (!echo) {
      this.updateStatus('ERROR', 'Instance Laravel Echo tidak tersedia.');
      this.options.onError?.(new Error('Instance Laravel Echo tidak tersedia.'));
      return;
    }

    this.isTransportConnected = false;
    this.hasVerifiedAuthorityForConnection = false;
    this.connectionTransitionGeneration += 1;

    this.updateStatus(
      this.hasConfirmedSubscriptionOnce ? 'RECONNECTING' : 'CONNECTING',
      'Menghubungkan saluran Reverb...'
    );
    const channelName = `bchat.rooms.${this.options.roomUuid}`;

    try {
      const channel = echo.private(channelName);
      this.echoChannel = channel;

      // Pantau transisi koneksi transport Pusher/Reverb secara aman (disconnected, reconnecting, failed)
      // tanpa mengubah mekanisme autentikasi WebSocket yang sudah berjalan.
      const pusherConnection = (echo as any)?.connector?.pusher?.connection;
      if (pusherConnection && typeof pusherConnection.bind === 'function') {
        this.detachConnectionListeners();
        this.boundPusherConnection = pusherConnection;
        this.connectionStateHandler = (states: { previous?: string; current?: string }) => {
          if (this.subscriptionState === 'UNSUBSCRIBED' || this.isGateInvalidated) return;
          const current = states?.current;
          if (current === 'connecting') {
            this.isTransportConnected = false;
            this.hasVerifiedAuthorityForConnection = false;
            this.connectionTransitionGeneration += 1;
            this.updateStatus(
              this.hasConfirmedSubscriptionOnce ? 'RECONNECTING' : 'CONNECTING',
              this.hasConfirmedSubscriptionOnce
                ? 'Menghubungkan kembali ke saluran Reverb...'
                : 'Menghubungkan saluran Reverb...'
            );
          } else if (current === 'unavailable' || current === 'disconnected') {
            this.isTransportConnected = false;
            this.hasVerifiedAuthorityForConnection = false;
            this.connectionTransitionGeneration += 1;
            this.updateStatus(
              'DISCONNECTED',
              'Saluran WebSocket terputus. Menunggu sambungan kembali...'
            );
          } else if (current === 'failed') {
            this.isTransportConnected = false;
            this.hasVerifiedAuthorityForConnection = false;
            this.connectionTransitionGeneration += 1;
            this.updateStatus('ERROR', 'Koneksi WebSocket Reverb gagal.');
          } else if (current === 'connected') {
            // Transport terhubung tidak otomatis berarti private channel sudah terotorisasi & subscribed.
            // Pada reconnect, jangan pulihkan status menjadi SUBSCRIBED sebelum otoritas perangkat terverifikasi ulang.
            if (!this.isTransportConnected) {
              this.isTransportConnected = true;
              this.connectionTransitionGeneration += 1;
            }
            if (this.echoChannel?.subscription?.subscribed === true) {
              void this.completeSubscribedTransition(this.hasConfirmedSubscriptionOnce);
            } else {
              this.updateStatus(
                this.hasConfirmedSubscriptionOnce ? 'RECONNECTING' : 'CONNECTING',
                'Mengonfirmasi langganan saluran privat...'
              );
            }
          }
        };
        pusherConnection.bind('state_change', this.connectionStateHandler);
      }

      channel.subscribed(() => {
        if (this.subscriptionState === 'UNSUBSCRIBED' || this.isGateInvalidated) return;
        if (!this.isTransportConnected) {
          this.isTransportConnected = true;
          this.connectionTransitionGeneration += 1;
        }
        void this.completeSubscribedTransition(this.hasConfirmedSubscriptionOnce);
      });

      channel.error((err: any) => {
        if (this.subscriptionState === 'UNSUBSCRIBED' || this.isGateInvalidated) return;
        this.hasVerifiedAuthorityForConnection = false;
        this.connectionTransitionGeneration += 1;
        const gateFailure = extractGateInvalidatingFailure(err);
        if (gateFailure) {
          this.triggerGateInvalidation(gateFailure);
          return;
        }
        const errMsg = err?.message || JSON.stringify(err) || 'Autentikasi private channel ditolak.';
        this.updateStatus('ERROR', errMsg);
        this.options.onError?.(new Error(`Otorisasi saluran privat gagal: ${errMsg}`));
      });

      // Dengarkan event siaran tipis (Thin Signal) .message.sent
      channel.listen('.message.sent', (rawPayload: unknown) => {
        this.handleSignal(rawPayload);
      });

      // Dengarkan event siaran Commit MLS baru (.bchat.commit.published)
      channel.listen('.bchat.commit.published', (rawPayload: unknown) => {
        if (this.subscriptionState === 'UNSUBSCRIBED') return;
        if (typeof this.options.onCommitPublished === 'function') {
          this.options.onCommitPublished(rawPayload as BchatCommitPublishedSignal);
        }
      });

      // Dengarkan tanda terima DELIVERED/READ (.receipt.updated)
      channel.listen('.receipt.updated', (rawPayload: unknown) => {
        if (this.subscriptionState === 'UNSUBSCRIBED') return;
        const payload = rawPayload as Partial<BchatReceiptUpdatedSignal> | null;
        if (
          payload &&
          typeof payload.reader_user_id === 'number' &&
          typeof payload.up_to_sequence === 'number' &&
          (payload.status === 'DELIVERED' || payload.status === 'READ')
        ) {
          this.options.onReceiptUpdated?.(payload as BchatReceiptUpdatedSignal);
        }
      });

      // Dengarkan pembaruan status ruang arsip/buka kembali (.room.status_updated)
      channel.listen('.room.status_updated', (rawPayload: unknown) => {
        if (this.subscriptionState === 'UNSUBSCRIBED') return;
        const payload = rawPayload as Partial<BchatRoomStatusUpdatedSignal> | null;
        if (payload && typeof payload.status === 'string') {
          this.options.onRoomStatusUpdated?.(payload as BchatRoomStatusUpdatedSignal);
        }
      });

      // Dengarkan client-whisper typing & presence ephemera (tanpa menyentuh server/DB)
      if (typeof channel.listenForWhisper === 'function') {
        channel.listenForWhisper('typing', (raw: unknown) => {
          if (this.subscriptionState === 'UNSUBSCRIBED') return;
          const d = raw as { user_id?: number; is_typing?: boolean } | null;
          if (d && typeof d.user_id === 'number' && d.user_id !== this.options.currentUserId) {
            this.options.onPartnerTyping?.(Boolean(d.is_typing), d.user_id);
          }
        });
        channel.listenForWhisper('presence', (raw: unknown) => {
          if (this.subscriptionState === 'UNSUBSCRIBED') return;
          const d = raw as { user_id?: number; online?: boolean } | null;
          if (d && typeof d.user_id === 'number' && d.user_id !== this.options.currentUserId) {
            this.options.onPartnerPresence?.(Boolean(d.online), d.user_id);
          }
        });
      }

      // Jika library melaporkan channel sudah dalam status subscribed secara eksplisit
      if (channel?.subscription?.subscribed === true) {
        if (!this.isTransportConnected) {
          this.isTransportConnected = true;
          this.connectionTransitionGeneration += 1;
        }
        void this.completeSubscribedTransition(this.hasConfirmedSubscriptionOnce);
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Gagal memulai koneksi WebSocket.';
      this.updateStatus('ERROR', errMsg);
      this.options.onError?.(new Error(errMsg));
    }
  }

  /**
   * Melakukan reconnect bersih: membersihkan listener dan saluran lama sebelum berlangganan kembali.
   */
  public reconnect(): void {
    if (this.isGateInvalidated) {
      return;
    }
    this.unsubscribe();
    this.subscribe();
  }

  /**
   * Mengirim sinyal mengetik ephemera melalui Reverb Whisper (tidak disimpan ke DB/Admin).
   */
  public sendTypingWhisper(isTyping: boolean): void {
    try {
      if (this.echoChannel && typeof this.echoChannel.whisper === 'function' && this.subscriptionState === 'SUBSCRIBED') {
        this.echoChannel.whisper('typing', {
          user_id: this.options.currentUserId,
          is_typing: isTyping,
        });
      }
    } catch {
      // Abaikan kegagalan whisper non-kritis
    }
  }

  /**
   * Mengirim sinyal kehadiran Online/Offline ephemera melalui Reverb Whisper (tanpa Last Seen).
   */
  public sendPresenceWhisper(online: boolean): void {
    try {
      if (this.echoChannel && typeof this.echoChannel.whisper === 'function' && this.subscriptionState === 'SUBSCRIBED') {
        this.echoChannel.whisper('presence', {
          user_id: this.options.currentUserId,
          online,
        });
      }
    } catch {
      // Abaikan kegagalan whisper non-kritis
    }
  }

  /**
   * Menangani sinyal yang masuk dari WebSocket Reverb secara defensif.
   *
   * INVARIAN KRITIS:
   * - Sinyal baru (mis. Seq #13) TIDAK BOLEH dibuang diam-diam hanya karena sequence lebih lama
   *   (mis. Seq #11) sedang dalam status recovery!
   * - Self-message echo TIDAK BOLEH memajukan persistent cursor melampaui celah inbound.
   */
  public handleSignal(rawPayload: unknown): void {
    if (this.subscriptionState === 'UNSUBSCRIBED') {
      return;
    }

    const signal = validateMessageSentSignal(rawPayload);
    if (!signal) {
      // Sinyal tidak valid atau rusak: abaikan demi keamanan
      return;
    }

    if (signal.room_uuid !== this.options.roomUuid.toLowerCase()) {
      return;
    }

    this.highestObservedSequence = Math.max(
      this.highestObservedSequence,
      signal.server_sequence
    );

    // Deteksi duplikasi event:
    // Sudah diproses secara valid, berada di <= contiguousSequence, atau merupakan sinyal ulang
    // untuk sequence gagal permanen yang sudah tercatat di unresolvedSequences.
    const isDuplicate =
      this.processedSequences.has(signal.server_sequence) ||
      signal.server_sequence <= this.contiguousSequence ||
      this.unresolvedSequences.has(signal.server_sequence);

    this.options.onSignalReceived?.(signal, isDuplicate);

    if (isDuplicate) {
      // Jika ini self-message yang sudah diproses lokal, pastikan contiguous cursor ikut tersinkron
      // HANYA bila tidak ada celah di bawahnya (TIDAK melompati gap!).
      if (
        signal.sender_id === this.options.currentUserId &&
        this.processedSequences.has(signal.server_sequence)
      ) {
        const prevContiguous = this.contiguousSequence;
        this.contiguousSequence = computeContiguousResolvedSequence(
          this.processedSequences,
          this.contiguousSequence
        );
        if (this.contiguousSequence > prevContiguous) {
          updateGroupStateCursor({
            deviceUuid: this.options.deviceUuid,
            roomUuid: this.options.roomUuid,
            sequence: this.contiguousSequence,
            fencing: {
              ownerToken: this.options.fencing.ownerToken,
              generation: this.options.fencing.generation,
            },
          }).catch((_err) => {
            // noop: safe fail
          });
        }
      }
      return;
    }

    // Sinyal sah baru (termasuk ketika pesan sebelumnya sedang dalam status recovery):
    // Pemicu untuk rekonsiliasi REST via coordinator agar pesan baru tidak hilang!
    this.reconcileFromRest({ retryUnresolved: false }).catch((_err) => {
      // Error ditangani melalui onError callback di dalam reconcileFromRest
    });
  }

  public getHasCompletedInitialReconcile(): boolean {
    return this.hasCompletedInitialReconcile;
  }

  public getLastReconcileErrorDetail(): string | null {
    return this.lastReconcileFailure?.message ?? null;
  }

  /**
   * Menentukan apakah subscriber siap mengirim pesan antrean outbox secara aman:
   * - Langganan SUBSCRIBED, transport aktif, otoritas terverifikasi, tidak terinvalidasi.
   * - Initial REST reconciliation sudah selesai sukses.
   * - Tidak ada rekonsiliasi aktif, pending catch-up, kegagalan REST, atau recovery tertunda.
   */
  public isReadyForOutboundFlush(): boolean {
    return (
      this.subscriptionState === 'SUBSCRIBED' &&
      this.hasCompletedInitialReconcile &&
      !this.isReconciling &&
      !this.hasPendingReconcileRequest &&
      !this.isRecoveryRequired &&
      this.lastReconcileFailure === null &&
      this.isChannelReadyForSubscribed()
    );
  }

  public async waitForActiveSubscriptionTransition(): Promise<void> {
    if (this.initialSubscribePromise) {
      await this.initialSubscribePromise.catch(() => {});
    }
    if (this.reconnectVerifyPromise) {
      await this.reconnectVerifyPromise.catch(() => {});
    }
  }

  /**
   * Mengambil pesan baru dari REST API (Single Source of Truth) dan memproses dekripsi inbound melalui coordinator.
   * - Tetap memproses pesan baru meskipun ada sequence lama di unresolvedSequences.
   * - Mempertahankan contiguousSequence agar tidak pernah melompati pesan gagal/celah.
   * - Dilengkapi pencegahan race condition konkurensi (single-flight + pending catch-up).
   */
  public async reconcileFromRest(options?: {
    retryUnresolved?: boolean;
    coalesceInFlight?: boolean;
  }): Promise<number> {
    if (this.subscriptionState === 'UNSUBSCRIBED' || this.isGateInvalidated) {
      return 0;
    }

    const retryUnresolved = Boolean(options?.retryUnresolved);
    const coalesceInFlight = Boolean(options?.coalesceInFlight);

    if (this.inFlightReconcilePromise) {
      // Hindari konkurensi ganda: pemanggil rutin/sinyal menandai catch-up pada loop single-flight aktif,
      // sedangkan coalesceInFlight (mis. initial bootstrap yang sinkron) bergabung tanpa duplikasi fetch.
      if (!coalesceInFlight) {
        this.hasPendingReconcileRequest = true;
        if (retryUnresolved) {
          this.pendingReconcileRetryUnresolved = true;
        }
      }
      return this.inFlightReconcilePromise;
    }

    const capturedStartGen = this.connectionTransitionGeneration;
    this.isReconciling = true;
    this.lastReconcileFailure = null;

    let runPromise: Promise<number> | null = null;
    runPromise = (async (): Promise<number> => {
      let currentRetryUnresolved = retryUnresolved;
      let totalReconciled = 0;

      try {
        let keepRunning = true;
        while (keepRunning) {
          if (this.getSubscriptionState() === 'UNSUBSCRIBED' || this.isGateInvalidated) {
            keepRunning = false;
            break;
          }

          this.hasPendingReconcileRequest = false;
          this.pendingReconcileRetryUnresolved = false;
          this.lastReconcileFailure = null;
          this.lastReconcileStartGen = this.connectionTransitionGeneration;

          let iterReconciled = 0;
          let shouldAbortCatchUp = false;

          try {
            const reconcileFn = this.options.reconcileMessagesFn ?? reconcileInboundMessages;
            const reconcileRes = await reconcileFn({
              roomUuid: this.options.roomUuid,
              deviceUuid: this.options.deviceUuid,
              currentUserId: this.options.currentUserId,
              workerRpc: this.options.workerRpc,
              fencing: this.options.fencing,
              afterSequence: Math.max(this.sessionFloor, this.contiguousSequence),
              sessionFloor: this.sessionFloor,
              sessionUuid: this.sessionUuid ?? undefined,
              batchLimit: this.options.batchLimit,
              processedSequences: this.processedSequences,
              unresolvedSequences: this.unresolvedSequences,
              retryUnresolved: currentRetryUnresolved,
              onMessageDecrypted: this.options.onMessageDecrypted,
            });

            iterReconciled = reconcileRes.reconciledCount;
            totalReconciled += iterReconciled;
            this.contiguousSequence = reconcileRes.contiguousSequence;
            this.highestObservedSequence = Math.max(
              this.highestObservedSequence,
              reconcileRes.highestSeenSequence
            );

            this.refreshRecoveryFlags();

            if (reconcileRes.hasErrors) {
              const errorMsg =
                reconcileRes.error ||
                `Sebagian pesan membutuhkan pemulihan pada sequence #${reconcileRes.failedSequence}.`;

              const gateFailure = isGateInvalidatingError({
                status: reconcileRes.errorStatus,
                errorCode: reconcileRes.errorCode,
                message: errorMsg,
              })
                ? {
                    status: reconcileRes.errorStatus,
                    errorCode: reconcileRes.errorCode,
                    message: errorMsg,
                  }
                : null;

              if (gateFailure) {
                this.lastReconcileFailure = {
                  errorCategory: reconcileRes.errorCategory,
                  errorStatus: gateFailure.status,
                  errorCode: gateFailure.errorCode,
                  message: errorMsg,
                };
                const fatalErr = Object.assign(new Error(errorMsg), {
                  status: gateFailure.status,
                  errorCode: gateFailure.errorCode,
                });
                this.triggerGateInvalidation(gateFailure);
                this.options.onError?.(fatalErr);
                shouldAbortCatchUp = true;
                break;
              }

              if (
                reconcileRes.errorCategory === 'TRANSIENT_ERROR' ||
                reconcileRes.errorCategory === 'CLIENT_REJECTED_ERROR'
              ) {
                this.lastReconcileFailure = {
                  errorCategory: reconcileRes.errorCategory,
                  errorStatus: reconcileRes.errorStatus,
                  errorCode: reconcileRes.errorCode,
                  message: errorMsg,
                };
                shouldAbortCatchUp = true;
              }

              if (this.isRecoveryRequired) {
                this.recoveryErrorDetail = errorMsg;
                this.options.onRecoveryRequired?.(
                  this.lastFailedSequence ?? reconcileRes.failedSequence ?? 0,
                  errorMsg,
                  reconcileRes.errorCategory
                );
              }

              const enrichedError =
                reconcileRes.errorCode || reconcileRes.errorStatus !== undefined
                  ? Object.assign(new Error(errorMsg), {
                      status: reconcileRes.errorStatus,
                      errorCode: reconcileRes.errorCode,
                    })
                  : new Error(errorMsg);
              this.options.onError?.(enrichedError);
            }

            this.emitRecoveryState();
            this.options.onReconciled?.(iterReconciled, this.contiguousSequence);
          } catch (err: any) {
            const gateFailure = extractGateInvalidatingFailure(err);
            const errorObj = err instanceof Error ? err : new Error(String(err));
            this.lastReconcileFailure = {
              errorStatus:
                gateFailure?.status ?? (typeof err?.status === 'number' ? err.status : undefined),
              errorCode:
                gateFailure?.errorCode ??
                (typeof err?.errorCode === 'string' ? err.errorCode : undefined),
              message: errorObj.message,
            };
            if (gateFailure) {
              this.triggerGateInvalidation(gateFailure);
            }
            this.options.onError?.(errorObj);
            shouldAbortCatchUp = true;
            break;
          }

          if (
            shouldAbortCatchUp ||
            !this.hasPendingReconcileRequest ||
            this.isGateInvalidated ||
            this.getSubscriptionState() === 'UNSUBSCRIBED'
          ) {
            this.hasPendingReconcileRequest = false;
            this.pendingReconcileRetryUnresolved = false;
            break;
          }

          currentRetryUnresolved = this.pendingReconcileRetryUnresolved;
        }

        return totalReconciled;
      } finally {
        this.isReconciling = false;
        this.hasPendingReconcileRequest = false;
        this.pendingReconcileRetryUnresolved = false;
        if (this.inFlightReconcilePromise === runPromise) {
          this.inFlightReconcilePromise = null;
        }
        this.tryPromoteReadyAfterReconcile(capturedStartGen);
        this.options.onReconcileSettled?.();
      }
    })();

    this.inFlightReconcilePromise = runPromise;
    return runPromise;
  }

  private tryPromoteReadyAfterReconcile(expectedGen: number): void {
    if (
      this.subscriptionState === 'ERROR' &&
      this.lastReconcileFailure === null &&
      this.connectionTransitionGeneration === expectedGen &&
      !this.reconnectVerifyPromise &&
      !this.initialSubscribePromise &&
      this.isChannelReadyForSubscribed()
    ) {
      this.hasConfirmedSubscriptionOnce = true;
      this.hasCompletedInitialReconcile = true;
      this.updateStatus('SUBSCRIBED', 'Terhubung aman via E2EE');
    }
  }

  /**
   * Mekanisme recovery eksplisit: memeriksa ulang sequence yang gagal secara aman
   * (memulihkan jika riwayat lokal sudah terisi atau ratchet valid tersedia, tanpa memaksakan decrypt ilegal).
   */
  public async retryRecovery(): Promise<number> {
    const capturedGen = this.connectionTransitionGeneration;
    const recoveredCount = await this.reconcileFromRest({ retryUnresolved: true });

    if (
      this.subscriptionState === 'ERROR' &&
      this.lastReconcileFailure === null &&
      this.connectionTransitionGeneration === capturedGen &&
      !this.reconnectVerifyPromise &&
      !this.initialSubscribePromise &&
      this.isChannelReadyForSubscribed()
    ) {
      this.hasConfirmedSubscriptionOnce = true;
      this.hasCompletedInitialReconcile = true;
      this.updateStatus('SUBSCRIBED', 'Terhubung aman via E2EE');
    }

    return recoveredCount;
  }

  /**
   * Mengatur ulang status pemulihan (misalnya setelah re-onboarding atau sesi baru).
   */
  public resetRecoveryState(): void {
    this.unresolvedSequences.clear();
    this.isRecoveryRequired = false;
    this.recoveryErrorDetail = null;
    this.lastFailedSequence = null;
    this.hasPendingReconcileRequest = false;
    this.emitRecoveryState();
  }

  private refreshRecoveryFlags(): void {
    const unresolvedList = this.getUnresolvedSequences();
    const blocking = unresolvedList.filter((u) => u.requiresRecovery);
    if (blocking.length > 0) {
      this.isRecoveryRequired = true;
      this.lastFailedSequence = blocking[0].server_sequence;
      this.recoveryErrorDetail = blocking[0].error;
    } else {
      this.isRecoveryRequired = false;
      this.lastFailedSequence = null;
      this.recoveryErrorDetail = null;
    }
  }

  private emitRecoveryState(): void {
    this.options.onRecoveryStateChange?.(this.getRecoveryState());
  }

  public getIsRecoveryRequired(): boolean {
    return this.isRecoveryRequired;
  }

  public getRecoveryErrorDetail(): string | null {
    return this.recoveryErrorDetail;
  }

  public getLastFailedSequence(): number | null {
    return this.lastFailedSequence;
  }

  private detachConnectionListeners(): void {
    if (this.boundPusherConnection && this.connectionStateHandler) {
      try {
        if (typeof this.boundPusherConnection.unbind === 'function') {
          this.boundPusherConnection.unbind('state_change', this.connectionStateHandler);
        }
      } catch (_err) {
        // noop
      }
    }
    this.boundPusherConnection = null;
    this.connectionStateHandler = null;
  }

  /**
   * Berhenti berlangganan dan membersihkan saluran WebSocket.
   */
  public unsubscribe(): void {
    const wasUnsubscribed = this.subscriptionState === 'UNSUBSCRIBED';
    this.isTransportConnected = false;
    this.hasVerifiedAuthorityForConnection = false;
    this.hasPendingReconcileRequest = false;
    this.pendingReconcileRetryUnresolved = false;
    this.connectionTransitionGeneration += 1;
    if (!wasUnsubscribed) {
      this.updateStatus('UNSUBSCRIBED');
    }
    this.detachConnectionListeners();
    if (this.echoChannel) {
      try {
        if (typeof this.echoChannel.stopListening === 'function') {
          this.echoChannel.stopListening('.message.sent');
          this.echoChannel.stopListening('.bchat.commit.published');
        }
      } catch (_err) {
        // noop
      }
      const echo = (this.options.getEchoFn ?? getEcho)(this.options.deviceUuid);
      if (echo) {
        try {
          echo.leave(`bchat.rooms.${this.options.roomUuid}`);
        } catch (_err) {
          // noop: abaikan error pelepasan channel jika koneksi sudah terputus
        }
      }
      this.echoChannel = null;
    }
  }

  private isChannelReadyForSubscribed(): boolean {
    return (
      !this.isGateInvalidated &&
      this.subscriptionState !== 'UNSUBSCRIBED' &&
      this.isTransportConnected &&
      this.echoChannel !== null &&
      this.echoChannel?.subscription?.subscribed !== false &&
      this.hasVerifiedAuthorityForConnection
    );
  }

  private async completeSubscribedTransition(isReconnect: boolean): Promise<void> {
    if (this.subscriptionState === 'UNSUBSCRIBED' || this.isGateInvalidated) {
      return;
    }

    const capturedGen = this.connectionTransitionGeneration;

    // Jika transisi initial pada generasi koneksi ini masih berjalan, deduplikasikan pemanggil konkuren
    // (termasuk bila event ke-2 tiba sesaat setelah hasConfirmedSubscriptionOnce menjadi true).
    if (this.initialSubscribePromise && this.initialSubscribeGeneration === capturedGen) {
      return this.initialSubscribePromise;
    }

    if (!isReconnect) {
      if (this.initialSubscribePromise) {
        await this.initialSubscribePromise.catch(() => {});
        if (
          this.getSubscriptionState() === 'UNSUBSCRIBED' ||
          this.isGateInvalidated ||
          this.connectionTransitionGeneration !== capturedGen ||
          !this.isTransportConnected
        ) {
          return;
        }
      }

      // Pastikan koneksi berikutnya setelah initial subscribe tetap melewati alur reconnect penuh.
      this.hasConfirmedSubscriptionOnce = true;
      this.hasCompletedInitialReconcile = false;
      this.updateStatus('CONNECTING', 'Menyelaraskan riwayat pesan awal E2EE...');

      const initialRun = (async () => {
        if (
          this.getSubscriptionState() === 'UNSUBSCRIBED' ||
          this.isGateInvalidated ||
          this.connectionTransitionGeneration !== capturedGen ||
          !this.isTransportConnected
        ) {
          return;
        }

        // Initial onboarding gate + fetchRoomDetail sudah diverifikasi sebelum subscribe().
        this.hasVerifiedAuthorityForConnection = true;

        if (this.inFlightReconcilePromise) {
          const startedDuringCurrentGen = this.lastReconcileStartGen === capturedGen;
          await this.inFlightReconcilePromise.catch(() => 0);
          if (
            this.getSubscriptionState() === 'UNSUBSCRIBED' ||
            this.isGateInvalidated ||
            this.connectionTransitionGeneration !== capturedGen ||
            !this.isTransportConnected
          ) {
            return;
          }
          if (!startedDuringCurrentGen || this.lastReconcileFailure !== null) {
            await this.reconcileFromRest();
          }
        } else {
          await this.reconcileFromRest();
        }

        const postReconcileState = this.getSubscriptionState();
        if (
          postReconcileState === 'UNSUBSCRIBED' ||
          this.isGateInvalidated ||
          this.connectionTransitionGeneration !== capturedGen ||
          !this.isTransportConnected
        ) {
          return;
        }

        if (postReconcileState === 'ERROR' || this.lastReconcileFailure !== null) {
          if (postReconcileState !== 'ERROR') {
            this.updateStatus(
              'ERROR',
              this.lastReconcileFailure?.message ||
                'Sinkronisasi pesan awal dari server gagal.'
            );
          }
          return;
        }

        if (!this.isChannelReadyForSubscribed()) {
          return;
        }

        this.hasCompletedInitialReconcile = true;
        if (this.subscriptionState !== 'SUBSCRIBED') {
          this.updateStatus('SUBSCRIBED', 'Terhubung aman via E2EE');
        }
      })();

      this.initialSubscribeGeneration = capturedGen;
      let guardedInitialPromise: Promise<void> | null = null;
      guardedInitialPromise = initialRun.finally(() => {
        if (this.initialSubscribePromise === guardedInitialPromise) {
          this.initialSubscribePromise = null;
          this.initialSubscribeGeneration = null;
        }
      });
      this.initialSubscribePromise = guardedInitialPromise;
      return guardedInitialPromise;
    }

    if (this.initialSubscribePromise) {
      await this.initialSubscribePromise.catch(() => {});
      if (
        this.getSubscriptionState() === 'UNSUBSCRIBED' ||
        this.isGateInvalidated ||
        this.connectionTransitionGeneration !== capturedGen ||
        !this.isTransportConnected
      ) {
        return;
      }
    }

    // Reconnect: jangan langsung pulihkan SUBSCRIBED/CONNECTED sebelum verifikasi otoritas & reconcile wajib selesai.
    if (this.reconnectVerifyPromise && this.reconnectVerifyGeneration === capturedGen) {
      return this.reconnectVerifyPromise;
    }
    if (this.reconnectVerifyPromise) {
      await this.reconnectVerifyPromise.catch(() => {});
      if (
        this.getSubscriptionState() === 'UNSUBSCRIBED' ||
        this.isGateInvalidated ||
        this.connectionTransitionGeneration !== capturedGen ||
        !this.isTransportConnected
      ) {
        return;
      }
    }

    this.hasVerifiedAuthorityForConnection = false;
    this.updateStatus('RECONNECTING', 'Memverifikasi ulang otoritas perangkat E2EE...');
    const verifyRun = (async () => {
      if (this.options.verifyAuthorityBeforeReconnect) {
        try {
          const check = await this.options.verifyAuthorityBeforeReconnect();
          if (this.subscriptionState === 'UNSUBSCRIBED' || this.isGateInvalidated) {
            return;
          }
          if (!check.valid) {
            if (check.shouldInvalidateGate && check.failure) {
              this.triggerGateInvalidation(check.failure);
            } else if (
              this.connectionTransitionGeneration === capturedGen &&
              this.isTransportConnected
            ) {
              const errMsg =
                check.failure?.message ||
                'Gagal memverifikasi ulang otoritas perangkat setelah reconnect.';
              this.updateStatus('ERROR', errMsg);
              this.options.onError?.(new Error(errMsg));
            }
            return;
          }
        } catch (verifyErr: any) {
          if (this.subscriptionState === 'UNSUBSCRIBED' || this.isGateInvalidated) {
            return;
          }
          const gateFailure = extractGateInvalidatingFailure(verifyErr);
          if (gateFailure) {
            this.triggerGateInvalidation(gateFailure);
            return;
          }
          if (
            this.connectionTransitionGeneration === capturedGen &&
            this.isTransportConnected
          ) {
            const errMsg =
              verifyErr?.message ||
              'Gagal memverifikasi ulang otoritas perangkat setelah reconnect.';
            this.updateStatus('ERROR', errMsg);
            this.options.onError?.(new Error(errMsg));
          }
          return;
        }
      }

      if (
        this.subscriptionState === 'UNSUBSCRIBED' ||
        this.isGateInvalidated ||
        this.connectionTransitionGeneration !== capturedGen ||
        !this.isTransportConnected
      ) {
        return;
      }

      this.hasVerifiedAuthorityForConnection = true;

      if (this.inFlightReconcilePromise) {
        const startedDuringCurrentGen = this.lastReconcileStartGen === capturedGen;
        await this.inFlightReconcilePromise.catch(() => 0);
        if (
          this.getSubscriptionState() === 'UNSUBSCRIBED' ||
          this.isGateInvalidated ||
          this.connectionTransitionGeneration !== capturedGen ||
          !this.isTransportConnected
        ) {
          return;
        }
        // Jika reconcile aktif dimulai pada generasi koneksi sebelum reconnect ini (atau gagal sebelumnya),
        // jalankan 1 rekonsiliasi pasca-verifikasi; jika sudah berjalan pada generasi reconnect ini,
        // gunakan hasilnya tanpa duplikasi REST fetch.
        if (!startedDuringCurrentGen || this.lastReconcileFailure !== null) {
          await this.reconcileFromRest();
        }
      } else {
        await this.reconcileFromRest();
      }

      const postReconcileState = this.getSubscriptionState();
      if (
        postReconcileState === 'UNSUBSCRIBED' ||
        this.isGateInvalidated ||
        this.connectionTransitionGeneration !== capturedGen ||
        !this.isTransportConnected
      ) {
        return;
      }
      if (postReconcileState === 'ERROR' || this.lastReconcileFailure !== null) {
        if (postReconcileState !== 'ERROR') {
          this.updateStatus(
            'ERROR',
            this.lastReconcileFailure?.message ||
              'Rekonsiliasi pesan gagal setelah reconnect.'
          );
        }
        return;
      }

      if (!this.isChannelReadyForSubscribed()) {
        return;
      }

      this.hasConfirmedSubscriptionOnce = true;
      this.hasCompletedInitialReconcile = true;
      if (this.subscriptionState !== 'SUBSCRIBED') {
        this.updateStatus('SUBSCRIBED', 'Terhubung aman via E2EE');
      }
    })();

    this.reconnectVerifyGeneration = capturedGen;
    let guardedVerifyPromise: Promise<void> | null = null;
    guardedVerifyPromise = verifyRun.finally(() => {
      if (this.reconnectVerifyPromise === guardedVerifyPromise) {
        this.reconnectVerifyPromise = null;
        this.reconnectVerifyGeneration = null;
      }
    });
    this.reconnectVerifyPromise = guardedVerifyPromise;
    return guardedVerifyPromise;
  }

  private triggerGateInvalidation(failure: BchatRealtimeGateFailure): void {
    this.isGateInvalidated = true;
    this.hasVerifiedAuthorityForConnection = false;
    this.hasPendingReconcileRequest = false;
    this.pendingReconcileRetryUnresolved = false;
    this.unsubscribe();
    if (!this.hasEmittedGateInvalidation) {
      this.hasEmittedGateInvalidation = true;
      this.options.onGateInvalidated?.(failure);
    }
  }

  private updateStatus(state: SubscriptionState, detail?: string): void {
    this.subscriptionState = state;
    this.options.onSubscriptionStatusChange?.(state, detail);
  }
}
