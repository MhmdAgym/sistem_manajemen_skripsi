/**
 * Antrean Offline Outbox Terenkripsi Lokal B-CHAT (B-CHAT-01 §13, §19.18).
 *
 * Menjamin pesan yang ditulis saat offline disimpan terenkripsi AES-256-GCM (dengan KEK perangkat)
 * sebagai status PENDING/FAILED, dapat dibatalkan sebelum terkirim (tidak membocorkan MLS ratchet),
 * serta dicoba ulang otomatis secara FIFO dan bounded saat koneksi pulih.
 */

import { BCAT_STORES } from '../storage/bchat-idb-schema';
import {
  encryptPayloadToEnvelope,
  decryptPayloadFromEnvelope,
} from '../storage/bchat-crypto-helper';
import {
  serializeEncryptedDraftRecord,
  deserializeEncryptedDraftRecord,
} from '../storage/bchat-local-drafts';
import type { BchatReplyRef } from './bchat-message-payload';

export type OfflineOutboxItemStatus = 'QUEUED' | 'SENDING' | 'FAILED';

export interface OfflineOutboxItem {
  clientMessageUuid: string;
  roomUuid: string;
  userId: number;
  deviceUuid: string;
  text: string;
  replyTo?: BchatReplyRef;
  status: OfflineOutboxItemStatus;
  retryCount: number;
  maxRetries: number;
  createdAtIso: string;
  errorMessage?: string;
}

const OFFLINE_QUEUE_PREFIX = 'bchat_enc_outbox_v1:';
export const DEFAULT_MAX_OUTBOX_RETRIES = 3;
export const OUTBOX_RETRY_BACKOFF_MS = [0, 2000, 5000] as const;
export type OutboxOrderingPolicy = 'STRICT_FIFO';
export const OUTBOX_ORDERING_POLICY: OutboxOrderingPolicy = 'STRICT_FIFO';

export interface OutboxStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type PreparedOutboxWrite =
  | { kind: 'REMOVE'; storageKey: string; revision: number }
  | { kind: 'SET'; storageKey: string; serializedPayload: string; revision: number };

function buildOutboxKey(userId: number, roomUuid: string): string {
  return `${OFFLINE_QUEUE_PREFIX}${userId}:${roomUuid.toLowerCase().trim()}`;
}

export function buildOfflineOutboxStorageKey(userId: number, roomUuid: string): string {
  return buildOutboxKey(userId, roomUuid);
}

/**
 * Menormalkan item berstatus sementara 'SENDING' menjadi 'QUEUED' tanpa mengubah urutan,
 * UUID, isi pesan, retryCount, atau metadata lain, dan tanpa menyentuh item 'FAILED'.
 */
export function normalizeOutboxStatusForDurability(
  items: readonly OfflineOutboxItem[]
): OfflineOutboxItem[] {
  return items.map((item) =>
    item.status === 'SENDING' ? { ...item, status: 'QUEUED' } : { ...item }
  );
}

/**
 * Normalisasi saat restore dari localStorage untuk memulihkan item legacy/crash yang tertinggal pada status 'SENDING'.
 */
export const normalizeRestoredOutboxItems = normalizeOutboxStatusForPersistenceAndRestore;

function normalizeOutboxStatusForPersistenceAndRestore(
  items: readonly OfflineOutboxItem[]
): OfflineOutboxItem[] {
  return normalizeOutboxStatusForDurability(items);
}

/**
 * Fase 1 (Asinkron): mengenkripsi snapshot antrean menjadi amplop siap-simpan
 * tanpa menyentuh window.localStorage. Menjamin status UI-only 'SENDING' tidak pernah dipersist.
 */
export async function prepareOutboxEnvelope(params: {
  userId: number;
  deviceUuid: string;
  roomUuid: string;
  items: readonly OfflineOutboxItem[];
  revision?: number;
  encryptFn?: typeof encryptPayloadToEnvelope;
}): Promise<PreparedOutboxWrite> {
  const cleanRoom = params.roomUuid.toLowerCase().trim();
  const cleanDevice = params.deviceUuid.toLowerCase().trim();
  const storageKey = buildOutboxKey(params.userId, cleanRoom);
  const revision = params.revision ?? 0;
  const durableItems = normalizeOutboxStatusForDurability(params.items);

  if (durableItems.length === 0) {
    return { kind: 'REMOVE', storageKey, revision };
  }

  const plaintextBytes = new TextEncoder().encode(JSON.stringify(durableItems));
  const encryptImpl = params.encryptFn ?? encryptPayloadToEnvelope;
  const envelope = await encryptImpl(plaintextBytes, {
    storeName: BCAT_STORES.MESSAGE_OUTBOX,
    recordType: 'outbox_message',
    deviceUuid: cleanDevice,
    roomUuid: cleanRoom,
    recordKey: `outbox:${params.userId}:${cleanRoom}`,
  });

  return {
    kind: 'SET',
    storageKey,
    serializedPayload: serializeEncryptedDraftRecord(cleanDevice, envelope),
    revision,
  };
}

/**
 * Fase 2 (Sinkron): memeriksa fencing tepat sebelum menulis atau menghapus localStorage.
 * Tidak boleh ada await di antara canCommit() dan mutasi storage.
 */
export function commitOutboxEnvelope(
  prepared: PreparedOutboxWrite,
  canCommit: () => boolean,
  storage?: OutboxStorageLike
): { committed: boolean } {
  const targetStorage: OutboxStorageLike | null =
    storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!targetStorage) {
    return { committed: false };
  }
  if (!canCommit()) {
    return { committed: false };
  }
  if (prepared.kind === 'REMOVE') {
    targetStorage.removeItem(prepared.storageKey);
  } else {
    targetStorage.setItem(prepared.storageKey, prepared.serializedPayload);
  }
  return { committed: true };
}

export async function saveOfflineOutboxList(
  userId: number,
  deviceUuid: string,
  roomUuid: string,
  items: OfflineOutboxItem[]
): Promise<void> {
  if (typeof window === 'undefined') return;
  const prepared = await prepareOutboxEnvelope({
    userId,
    deviceUuid,
    roomUuid,
    items,
  });
  commitOutboxEnvelope(prepared, () => true);
}

export interface SerializedOutboxLatestState {
  items: readonly OfflineOutboxItem[];
  revision: number;
  isAuthorized: boolean;
}

export interface SerializedOutboxPersistenceExecutor {
  bumpGeneration(storageKey: string): number;
  invalidateKeyWrites(storageKey: string): number;
  getGeneration(storageKey: string): number;
  getPersistedRevision(storageKey: string): number;
  resetKeyTracking(storageKey: string): void;
  waitForKeyIdle(storageKey: string): Promise<void>;
  scheduleSave(params: {
    userId: number;
    deviceUuid: string;
    roomUuid: string;
    capturedGeneration: number;
    readLatestState: () => SerializedOutboxLatestState;
    onError?: (err: unknown) => void;
  }): Promise<{ committed: boolean; skipped?: boolean; aborted?: boolean }>;
}

/**
 * Executor persistensi serial per storageKey dengan generation-aware commit:
 * - Menserialkan prepare (async) + commit (sync) per key agar tidak terjadi out-of-order write.
 * - Membaca snapshot & revision terbaru saat giliran executor dimulai.
 * - Membatalkan commit snapshot basi jika ada revision baru atau generation berubah selama await.
 */
export function createSerializedOutboxPersistenceExecutor(deps?: {
  encryptFn?: typeof encryptPayloadToEnvelope;
  storage?: OutboxStorageLike;
}): SerializedOutboxPersistenceExecutor {
  const persistChainByKey = new Map<string, Promise<unknown>>();
  const keyGenerationByKey = new Map<string, number>();
  const requestedRevByKey = new Map<string, number>();
  const persistedRevByKey = new Map<string, number>();
  const pendingTurnsByKey = new Map<string, number>();

  const getGen = (storageKey: string): number => keyGenerationByKey.get(storageKey) ?? 0;

  const bumpGeneration = (storageKey: string): number => {
    const next = getGen(storageKey) + 1;
    keyGenerationByKey.set(storageKey, next);
    return next;
  };

  const scheduleSave = (params: {
    userId: number;
    deviceUuid: string;
    roomUuid: string;
    capturedGeneration: number;
    readLatestState: () => SerializedOutboxLatestState;
    onError?: (err: unknown) => void;
  }): Promise<{ committed: boolean; skipped?: boolean; aborted?: boolean }> => {
    const storageKey = buildOutboxKey(params.userId, params.roomUuid);
    const initialState = params.readLatestState();
    const prevReq = requestedRevByKey.get(storageKey) ?? 0;
    requestedRevByKey.set(storageKey, Math.max(prevReq, initialState.revision));
    pendingTurnsByKey.set(storageKey, (pendingTurnsByKey.get(storageKey) ?? 0) + 1);

    const prevTail = persistChainByKey.get(storageKey) ?? Promise.resolve();
    const runPromise = prevTail
      .catch(() => {})
      .then(async (): Promise<{ committed: boolean; skipped?: boolean; aborted?: boolean }> => {
        pendingTurnsByKey.set(
          storageKey,
          Math.max(0, (pendingTurnsByKey.get(storageKey) ?? 1) - 1)
        );
        try {
          if (getGen(storageKey) !== params.capturedGeneration) {
            return { committed: false, aborted: true };
          }
          const current = params.readLatestState();
          if (!current.isAuthorized) {
            return { committed: false, aborted: true };
          }
          const latestReq = Math.max(
            requestedRevByKey.get(storageKey) ?? 0,
            current.revision
          );
          requestedRevByKey.set(storageKey, latestReq);
          const alreadyPersisted = persistedRevByKey.get(storageKey) ?? 0;
          if (alreadyPersisted >= latestReq && latestReq > 0) {
            return { committed: false, skipped: true };
          }

          const snapshotRevision = current.revision;
          const snapshotItems = [...current.items];
          const prepared = await prepareOutboxEnvelope({
            userId: params.userId,
            deviceUuid: params.deviceUuid,
            roomUuid: params.roomUuid,
            items: snapshotItems,
            revision: snapshotRevision,
            encryptFn: deps?.encryptFn,
          });

          let staleByNewerRevision = false;
          const res = commitOutboxEnvelope(
            prepared,
            () => {
              if (getGen(storageKey) !== params.capturedGeneration) {
                return false;
              }
              const latest = params.readLatestState();
              if (!latest.isAuthorized) {
                return false;
              }
              if (latest.revision > prepared.revision) {
                staleByNewerRevision = true;
                return false;
              }
              return true;
            },
            deps?.storage
          );

          if (res.committed) {
            persistedRevByKey.set(
              storageKey,
              Math.max(persistedRevByKey.get(storageKey) ?? 0, prepared.revision)
            );
            return { committed: true };
          }

          if (
            staleByNewerRevision &&
            getGen(storageKey) === params.capturedGeneration &&
            params.readLatestState().isAuthorized &&
            (pendingTurnsByKey.get(storageKey) ?? 0) === 0
          ) {
            // Pastikan revision terbaru tetap mendapat kesempatan persist bila belum ada turn penerus
            return scheduleSave(params);
          }

          return { committed: false, aborted: true };
        } catch (err) {
          params.onError?.(err);
          return { committed: false, aborted: true };
        }
      });

    persistChainByKey.set(storageKey, runPromise);
    return runPromise;
  };

  return {
    bumpGeneration,
    invalidateKeyWrites: bumpGeneration,
    getGeneration: getGen,
    getPersistedRevision: (storageKey: string) => persistedRevByKey.get(storageKey) ?? 0,
    resetKeyTracking: (storageKey: string) => {
      requestedRevByKey.delete(storageKey);
      persistedRevByKey.delete(storageKey);
    },
    waitForKeyIdle: async (storageKey: string) => {
      const tail = persistChainByKey.get(storageKey);
      if (tail) {
        await tail.catch(() => {});
      }
    },
    scheduleSave,
  };
}

export async function loadOfflineOutboxList(
  userId: number,
  deviceUuid: string,
  roomUuid: string,
  deps?: {
    decryptFn?: typeof decryptPayloadFromEnvelope;
    storage?: OutboxStorageLike;
  }
): Promise<OfflineOutboxItem[]> {
  const targetStorage: OutboxStorageLike | null =
    deps?.storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!targetStorage) return [];
  const cleanRoom = roomUuid.toLowerCase().trim();
  const cleanDevice = deviceUuid.toLowerCase().trim();
  const raw = targetStorage.getItem(buildOutboxKey(userId, cleanRoom));
  if (!raw) return [];

  const parsedRec = deserializeEncryptedDraftRecord(raw);
  if (!parsedRec || parsedRec.deviceUuid !== cleanDevice) {
    return [];
  }

  try {
    const decryptImpl = deps?.decryptFn ?? decryptPayloadFromEnvelope;
    const plainBytes = await decryptImpl(parsedRec.envelope, {
      storeName: BCAT_STORES.MESSAGE_OUTBOX,
      recordType: 'outbox_message',
      deviceUuid: cleanDevice,
      roomUuid: cleanRoom,
      recordKey: `outbox:${userId}:${cleanRoom}`,
    });
    const parsed = JSON.parse(new TextDecoder().decode(plainBytes));
    return Array.isArray(parsed)
      ? normalizeRestoredOutboxItems(parsed as OfflineOutboxItem[])
      : [];
  } catch {
    return [];
  }
}

export function createOfflineOutboxEntry(params: {
  userId: number;
  deviceUuid: string;
  roomUuid: string;
  text: string;
  replyTo?: BchatReplyRef;
  status?: OfflineOutboxItemStatus;
  errorMessage?: string;
}): OfflineOutboxItem {
  const clientMessageUuid =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `q-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

  return {
    clientMessageUuid,
    roomUuid: params.roomUuid.toLowerCase().trim(),
    userId: params.userId,
    deviceUuid: params.deviceUuid.toLowerCase().trim(),
    text: params.text,
    replyTo: params.replyTo,
    status: params.status || 'QUEUED',
    retryCount: 0,
    maxRetries: DEFAULT_MAX_OUTBOX_RETRIES,
    createdAtIso: new Date().toISOString(),
    errorMessage: params.errorMessage,
  };
}

export function applyOutboxFailure(
  items: OfflineOutboxItem[],
  clientMessageUuid: string,
  errorMessage: string
): OfflineOutboxItem[] {
  return items.map((item) => {
    if (item.clientMessageUuid !== clientMessageUuid) return item;
    const nextRetry = item.retryCount + 1;
    return {
      ...item,
      retryCount: nextRetry,
      status: nextRetry >= item.maxRetries ? 'FAILED' : 'QUEUED',
      errorMessage,
    };
  });
}

export function getOutboxRetryDelayMs(retryCount: number): number {
  if (!Number.isFinite(retryCount) || retryCount <= 0) {
    return 0;
  }
  const idx = Math.min(Math.floor(retryCount), OUTBOX_RETRY_BACKOFF_MS.length - 1);
  return OUTBOX_RETRY_BACKOFF_MS[idx];
}

/**
 * Merekonstruksi cooldown in-memory saat restore dari localStorage berdasarkan retryCount dan waktu restore.
 * Cooldown TIDAK disimpan persisten di OfflineOutboxItem (schema tetap utuh); pada reload berulang,
 * item QUEUED dengan retryCount > 0 memulai jendela cooldown baru sejak restoreNowMs.
 */
export function reconstructOutboxCooldownMap(
  restoredItems: readonly OfflineOutboxItem[],
  restoreNowMs: number
): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of restoredItems) {
    if (item.status === 'QUEUED' && item.retryCount > 0) {
      const delay = getOutboxRetryDelayMs(item.retryCount);
      if (delay > 0) {
        map.set(item.clientMessageUuid, restoreNowMs + delay);
      }
    }
  }
  return map;
}

export function recordOutboxItemCooldown(
  cooldownMap: Map<string, number>,
  updatedItem: OfflineOutboxItem | undefined,
  failedAtMs: number
): void {
  if (!updatedItem) {
    return;
  }
  if (updatedItem.status !== 'QUEUED') {
    cooldownMap.delete(updatedItem.clientMessageUuid);
    return;
  }
  const delay = getOutboxRetryDelayMs(updatedItem.retryCount);
  if (delay > 0) {
    cooldownMap.set(updatedItem.clientMessageUuid, failedAtMs + delay);
  } else {
    cooldownMap.delete(updatedItem.clientMessageUuid);
  }
}

export function pruneOutboxCooldownMap(
  items: readonly OfflineOutboxItem[],
  cooldownMap: Map<string, number>
): void {
  const activeQueuedUuids = new Set<string>();
  for (const item of items) {
    if (item.status === 'QUEUED') {
      activeQueuedUuids.add(item.clientMessageUuid);
    }
  }
  cooldownMap.forEach((_val, uuid) => {
    if (!activeQueuedUuids.has(uuid)) {
      cooldownMap.delete(uuid);
    }
  });
}

/**
 * Seleksi item otomatis dengan kebijakan produk terkunci STRICT_FIFO:
 * - Item FAILED dikecualikan dari auto-retry dan tidak menghalangi item QUEUED berikutnya.
 * - Jika item QUEUED terdepan masih cooldown (eligibleAt > nowMs), item QUEUED setelahnya menunggu.
 */
export function selectAutoEligibleOutboxUuids(
  queue: readonly OfflineOutboxItem[],
  cooldownMap: ReadonlyMap<string, number>,
  nowMs: number
): Set<string> {
  const selected = new Set<string>();
  for (const item of queue) {
    if (item.status !== 'QUEUED') {
      continue;
    }
    const eligibleAt = cooldownMap.get(item.clientMessageUuid) ?? 0;
    if (eligibleAt > nowMs) {
      break;
    }
    selected.add(item.clientMessageUuid);
  }
  return selected;
}

export function selectManualTargetOutboxUuids(
  queue: readonly OfflineOutboxItem[],
  requestedUuids: ReadonlySet<string>
): Set<string> {
  const selected = new Set<string>();
  if (requestedUuids.size === 0) {
    return selected;
  }
  for (const item of queue) {
    if (
      requestedUuids.has(item.clientMessageUuid) &&
      (item.status === 'FAILED' || item.status === 'QUEUED')
    ) {
      selected.add(item.clientMessageUuid);
    }
  }
  return selected;
}

export type OutboxSchedulePlan =
  | { action: 'NONE'; targetUuids: Set<string>; delayMs: number }
  | { action: 'FLUSH_MANUAL_PENDING'; targetUuids: Set<string>; delayMs: 0 }
  | { action: 'FLUSH_AUTO_NOW'; targetUuids: Set<string>; delayMs: 0 }
  | { action: 'WAIT_COOLDOWN'; targetUuids: Set<string>; delayMs: number };

export function computeOutboxAutoSchedulePlan(params: {
  canFlush: boolean;
  queue: readonly OfflineOutboxItem[];
  cooldownMap: ReadonlyMap<string, number>;
  pendingManualUuids: ReadonlySet<string>;
  nowMs: number;
}): OutboxSchedulePlan {
  if (!params.canFlush) {
    return { action: 'NONE', targetUuids: new Set(), delayMs: 0 };
  }

  const manualTargets = selectManualTargetOutboxUuids(
    params.queue,
    params.pendingManualUuids
  );
  if (manualTargets.size > 0) {
    return { action: 'FLUSH_MANUAL_PENDING', targetUuids: manualTargets, delayMs: 0 };
  }

  const autoTargets = selectAutoEligibleOutboxUuids(
    params.queue,
    params.cooldownMap,
    params.nowMs
  );
  if (autoTargets.size > 0) {
    return { action: 'FLUSH_AUTO_NOW', targetUuids: autoTargets, delayMs: 0 };
  }

  // STRICT_FIFO: item QUEUED pertama yang masih cooldown menentukan sisa tunggu antrean
  for (const item of params.queue) {
    if (item.status !== 'QUEUED') {
      continue;
    }
    const eligibleAt = params.cooldownMap.get(item.clientMessageUuid) ?? 0;
    if (eligibleAt > params.nowMs) {
      return {
        action: 'WAIT_COOLDOWN',
        targetUuids: new Set(),
        delayMs: Math.max(1, eligibleAt - params.nowMs),
      };
    }
    break;
  }

  return { action: 'NONE', targetUuids: new Set(), delayMs: 0 };
}

export function shouldAcceptOutboxTimerFire(params: {
  isMounted: boolean;
  currentSessionId: number;
  capturedSessionId: number;
  currentRoomUuid: string | null;
  capturedRoomUuid: string | null;
  currentToken: number;
  capturedToken: number;
  onboardingGate: string;
}): boolean {
  if (!params.isMounted) return false;
  if (params.currentSessionId !== params.capturedSessionId) return false;
  if ((params.currentRoomUuid ?? null) !== (params.capturedRoomUuid ?? null)) return false;
  if (params.currentToken !== params.capturedToken) return false;
  if (params.onboardingGate !== 'PASSED') return false;
  return true;
}

export type OutboxBatchTransition =
  | { type: 'SENDING'; clientMessageUuid: string }
  | { type: 'SENT'; clientMessageUuid: string }
  | { type: 'FAILED'; clientMessageUuid: string; errorMessage: string };

/**
 * Menggabungkan transisi satu item dari batch ke antrean terbaru tanpa menimpa enqueue baru
 * ataupun membangkitkan kembali item yang sudah dibatalkan pengguna.
 */
export function applyOutboxBatchTransition(
  latestQueue: readonly OfflineOutboxItem[],
  transition: OutboxBatchTransition
): {
  queue: OfflineOutboxItem[];
  updatedItem?: OfflineOutboxItem;
  itemExisted: boolean;
} {
  const existing = latestQueue.find(
    (item) => item.clientMessageUuid === transition.clientMessageUuid
  );
  if (!existing) {
    return {
      queue: [...latestQueue],
      itemExisted: false,
    };
  }

  if (transition.type === 'SENT') {
    return {
      queue: latestQueue.filter(
        (item) => item.clientMessageUuid !== transition.clientMessageUuid
      ),
      itemExisted: true,
    };
  }

  if (transition.type === 'SENDING') {
    let updatedItem: OfflineOutboxItem | undefined;
    const queue = latestQueue.map((item) => {
      if (item.clientMessageUuid !== transition.clientMessageUuid) {
        return item;
      }
      updatedItem = { ...item, status: 'SENDING' };
      return updatedItem;
    });
    return {
      queue,
      updatedItem,
      itemExisted: true,
    };
  }

  const queue = applyOutboxFailure(
    [...latestQueue],
    transition.clientMessageUuid,
    transition.errorMessage
  );
  const updatedItem = queue.find(
    (item) => item.clientMessageUuid === transition.clientMessageUuid
  );
  return {
    queue,
    updatedItem,
    itemExisted: true,
  };
}

