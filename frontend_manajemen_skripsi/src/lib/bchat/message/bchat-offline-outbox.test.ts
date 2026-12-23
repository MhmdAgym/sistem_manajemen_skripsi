import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOutboxBatchTransition,
  applyOutboxFailure,
  buildOfflineOutboxStorageKey,
  commitOutboxEnvelope,
  computeOutboxAutoSchedulePlan,
  createOfflineOutboxEntry,
  createSerializedOutboxPersistenceExecutor,
  loadOfflineOutboxList,
  normalizeOutboxStatusForDurability,
  OUTBOX_ORDERING_POLICY,
  prepareOutboxEnvelope,
  pruneOutboxCooldownMap,
  reconstructOutboxCooldownMap,
  recordOutboxItemCooldown,
  selectAutoEligibleOutboxUuids,
  selectManualTargetOutboxUuids,
  shouldAcceptOutboxTimerFire,
  type OfflineOutboxItem,
  type OutboxStorageLike,
} from './bchat-offline-outbox';
import {
  BchatMessageSendError,
  runOutboxFlushBatch,
} from './bchat-message-coordinator';
import { shouldFlushOfflineOutbox } from './bchat-realtime-listener';
import { serializeEncryptedDraftRecord } from '../storage/bchat-local-drafts';
import type { BchatEncryptedEnvelope } from '../storage/bchat-storage-envelope';

const USER_ID = 1605;
const DEVICE_UUID = 'd3e3dcf7-2207-49d4-bf28-7403c8a29073';
const ROOM_X = 'e01e7bee-c5a4-4f82-85fa-98784dfe37fe';
const ROOM_Y = 'f12f8cff-d6b5-4f93-96eb-09895eaf48ff';

function createSpyStorage(): OutboxStorageLike & {
  store: Map<string, string>;
  setCalls: Array<{ key: string; value: string }>;
  removeCalls: string[];
} {
  const store = new Map<string, string>();
  const setCalls: Array<{ key: string; value: string }> = [];
  const removeCalls: string[] = [];
  return {
    store,
    setCalls,
    removeCalls,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
      setCalls.push({ key, value });
    },
    removeItem(key: string) {
      store.delete(key);
      removeCalls.push(key);
    },
  };
}

function makeFakeEncrypt(
  onEncrypt?: (plaintextText: string, attempt: number) => Promise<void> | void
) {
  let attempt = 0;
  return async (plaintextBytes: Uint8Array): Promise<BchatEncryptedEnvelope> => {
    attempt += 1;
    const text = new TextDecoder().decode(plaintextBytes);
    if (onEncrypt) {
      await onEncrypt(text, attempt);
    }
    return {
      storage_schema_version: 1,
      serializer_version: 1,
      key_id: `kek_test_${attempt}`,
      iv: new Uint8Array(12).fill(1),
      ciphertext: new Uint8Array(plaintextBytes),
      created_at: 1700000000000 + attempt,
    };
  };
}

function makeFakeDecrypt() {
  return async (envelope: BchatEncryptedEnvelope): Promise<Uint8Array> => {
    return new Uint8Array(envelope.ciphertext);
  };
}

function makeQueuedWithFailures(text: string, failures: number): OfflineOutboxItem {
  let list = [
    createOfflineOutboxEntry({
      userId: USER_ID,
      deviceUuid: DEVICE_UUID,
      roomUuid: ROOM_X,
      text,
    }),
  ];
  for (let i = 1; i <= failures; i += 1) {
    list = applyOutboxFailure(list, list[0].clientMessageUuid, `e${i}`);
  }
  return list[0];
}

function decodeStoredOutbox(serializedPayload: string): OfflineOutboxItem[] {
  const outer = JSON.parse(serializedPayload) as { envelope: { ciphertext_b64: string } };
  const jsonText = Buffer.from(outer.envelope.ciphertext_b64, 'base64').toString('utf8');
  return JSON.parse(jsonText) as OfflineOutboxItem[];
}

test('createOfflineOutboxEntry and applyOutboxFailure enforce bounded retries', () => {
  const entry = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Pesan offline bimbingan',
  });

  assert.equal(entry.status, 'QUEUED');
  assert.equal(entry.retryCount, 0);

  let list = applyOutboxFailure([entry], entry.clientMessageUuid, 'Timeout 1');
  assert.equal(list[0].status, 'QUEUED');
  assert.equal(list[0].retryCount, 1);

  list = applyOutboxFailure(list, entry.clientMessageUuid, 'Timeout 2');
  assert.equal(list[0].status, 'QUEUED');

  list = applyOutboxFailure(list, entry.clientMessageUuid, 'Timeout 3');
  assert.equal(list[0].status, 'FAILED');
  assert.equal(list[0].retryCount, 3);
});

test('SC-03-23 #1: session switch saat prepare berlangsung menolak stale write sebelum setItem', async () => {
  const storage = createSpyStorage();
  let releaseEncrypt!: () => void;
  const encryptGate = new Promise<void>((resolve) => {
    releaseEncrypt = resolve;
  });

  const executor = createSerializedOutboxPersistenceExecutor({
    encryptFn: makeFakeEncrypt(async () => {
      await encryptGate;
    }),
    storage,
  });

  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);
  const gen1 = executor.bumpGeneration(keyX);
  const itemA = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Pesan sesi A',
  });

  let activeSessionId = 1;
  const savePromise = executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen1,
    readLatestState: () => ({
      items: [itemA],
      revision: 1,
      isAuthorized: activeSessionId === 1,
    }),
  });

  // Session berubah selama prepare masih await
  await new Promise((r) => setTimeout(r, 0));
  activeSessionId = 2;
  releaseEncrypt();
  const res = await savePromise;

  assert.equal(res.committed, false);
  assert.equal(res.aborted, true);
  assert.equal(storage.setCalls.length, 0);
  assert.equal(storage.store.has(keyX), false);
});

test('SC-03-23 #2: room switch tidak pernah menyentuh storage key room baru', async () => {
  const storage = createSpyStorage();
  let releaseRoomX!: () => void;
  const roomXGate = new Promise<void>((resolve) => {
    releaseRoomX = resolve;
  });

  const executor = createSerializedOutboxPersistenceExecutor({
    encryptFn: makeFakeEncrypt(async (txt) => {
      if (txt.includes('Room X')) {
        await roomXGate;
      }
    }),
    storage,
  });

  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);
  const keyY = buildOfflineOutboxStorageKey(USER_ID, ROOM_Y);
  const genX = executor.bumpGeneration(keyX);
  const genY = executor.bumpGeneration(keyY);

  const itemX = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Pesan Room X',
  });
  const itemY = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_Y,
    text: 'Pesan Room Y',
  });

  let activeRoom = ROOM_X;
  const saveX = executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: genX,
    readLatestState: () => ({
      items: [itemX],
      revision: 1,
      isAuthorized: activeRoom === ROOM_X,
    }),
  });

  await new Promise((r) => setTimeout(r, 0));
  activeRoom = ROOM_Y;
  const saveY = executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_Y,
    capturedGeneration: genY,
    readLatestState: () => ({
      items: [itemY],
      revision: 1,
      isAuthorized: activeRoom === ROOM_Y,
    }),
  });

  await saveY;
  releaseRoomX();
  const resX = await saveX;

  assert.equal(resX.committed, false);
  assert.equal(storage.store.has(keyX), false);
  assert.equal(storage.store.has(keyY), true);
  assert.equal(decodeStoredOutbox(storage.store.get(keyY)!)[0].text, 'Pesan Room Y');
});

test('SC-03-23 #3: roomUuid sama dengan session/generation berbeda menolak operasi lama', async () => {
  const storage = createSpyStorage();
  let releaseOld!: () => void;
  const oldGate = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });

  const executor = createSerializedOutboxPersistenceExecutor({
    encryptFn: makeFakeEncrypt(async (_txt, attempt) => {
      if (attempt === 1) await oldGate;
    }),
    storage,
  });

  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);
  const gen1 = executor.bumpGeneration(keyX);
  const oldItem = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Sesi 1',
  });
  const newItem = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Sesi 2',
  });

  let queueState = [oldItem];
  let rev = 1;
  const save1 = executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen1,
    readLatestState: () => ({ items: queueState, revision: rev, isAuthorized: true }),
  });

  await new Promise((r) => setTimeout(r, 0));
  const gen2 = executor.bumpGeneration(keyX);
  queueState = [newItem];
  rev = 1;
  const save2 = executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen2,
    readLatestState: () => ({ items: queueState, revision: rev, isAuthorized: true }),
  });

  releaseOld();
  const [res1, res2] = await Promise.all([save1, save2]);

  assert.equal(res1.committed, false);
  assert.equal(res2.committed, true);
  assert.equal(storage.setCalls.length, 1);
  assert.equal(decodeStoredOutbox(storage.store.get(keyX)!)[0].text, 'Sesi 2');
});

test('SC-03-23 #4: dua revision berurutan selama prepare menghasilkan snapshot terbaru tanpa commit basi', async () => {
  const storage = createSpyStorage();
  let releaseRev1!: () => void;
  const rev1Gate = new Promise<void>((resolve) => {
    releaseRev1 = resolve;
  });

  const executor = createSerializedOutboxPersistenceExecutor({
    encryptFn: makeFakeEncrypt(async (_txt, attempt) => {
      if (attempt === 1) await rev1Gate;
    }),
    storage,
  });

  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);
  const gen = executor.bumpGeneration(keyX);
  const item1 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Revisi 1',
  });
  const item2 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Revisi 2',
  });

  let queue = [item1];
  let revision = 1;
  const p1 = executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen,
    readLatestState: () => ({ items: queue, revision, isAuthorized: true }),
  });

  await new Promise((r) => setTimeout(r, 0));
  queue = [item1, item2];
  revision = 2;
  const p2 = executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen,
    readLatestState: () => ({ items: queue, revision, isAuthorized: true }),
  });

  releaseRev1();
  const [r1, r2] = await Promise.all([p1, p2]);

  assert.equal(r1.committed, false);
  assert.equal(r2.committed, true);
  assert.equal(storage.setCalls.length, 1);
  const persisted = decodeStoredOutbox(storage.store.get(keyX)!);
  assert.equal(persisted.length, 2);
  assert.equal(persisted[1].text, 'Revisi 2');
});

test('SC-03-23 #5: enqueue dan cancel bersamaan dengan batch mencegah lost update dan resurrection', async () => {
  const item1 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Item 1 kirim',
  });
  const item2 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Item 2 akan dibatalkan',
  });
  const item3 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Item 3 enqueue baru',
  });

  let latestQueue: OfflineOutboxItem[] = [item1, item2];

  await runOutboxFlushBatch({
    queue: [item1, item2],
    onItemSending: (it) => {
      const m = applyOutboxBatchTransition(latestQueue, {
        type: 'SENDING',
        clientMessageUuid: it.clientMessageUuid,
      });
      if (m.itemExisted) latestQueue = m.queue;
    },
    sendItem: async (it) => {
      if (it.clientMessageUuid === item1.clientMessageUuid) {
        // User membatalkan item2 dan menambah item3 saat item1 sedang dikirim
        latestQueue = latestQueue.filter((x) => x.clientMessageUuid !== item2.clientMessageUuid);
        latestQueue = [...latestQueue, item3];
      }
    },
    onItemSent: (it) => {
      const m = applyOutboxBatchTransition(latestQueue, {
        type: 'SENT',
        clientMessageUuid: it.clientMessageUuid,
      });
      if (m.itemExisted) latestQueue = m.queue;
    },
    onItemFailed: (_q, it, err: any) => {
      const m = applyOutboxBatchTransition(latestQueue, {
        type: 'FAILED',
        clientMessageUuid: it.clientMessageUuid,
        errorMessage: err?.message ?? 'err',
      });
      if (m.itemExisted) latestQueue = m.queue;
      return latestQueue;
    },
    onGateInvalidated: () => {},
  });

  // item1 terkirim & dihapus, item2 tetap terhapus (tidak bangkit), item3 tetap ada
  assert.equal(latestQueue.length, 1);
  assert.equal(latestQueue[0].clientMessageUuid, item3.clientMessageUuid);
  assert.equal(latestQueue[0].status, 'QUEUED');
});

test('SC-03-23 #6 & #7: callback batch pasca teardown ditolak dan teardown tidak menghapus antrean tersimpan', async () => {
  const storage = createSpyStorage();
  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);
  const item = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Tetap tersimpan saat teardown',
  });
  const executor = createSerializedOutboxPersistenceExecutor({
    encryptFn: makeFakeEncrypt(),
    storage,
  });
  const gen1 = executor.bumpGeneration(keyX);
  let authorized = true;
  let stateQueue: OfflineOutboxItem[] = [item];
  let revision = 1;

  const initSave = await executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen1,
    readLatestState: () => ({ items: stateQueue, revision, isAuthorized: authorized }),
  });
  assert.equal(initSave.committed, true);
  assert.equal(storage.store.has(keyX), true);

  // Teardown presentasi: reset state UI & invalidasi write sesi lama TANPA menulis [] atau removeItem
  authorized = false;
  executor.invalidateKeyWrites(keyX);
  stateQueue = [];
  revision += 1;

  // Simulasi callback stale batch lama mencoba menulis sesudah teardown
  const staleRes = await executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen1,
    readLatestState: () => ({ items: stateQueue, revision, isAuthorized: authorized }),
  });
  assert.equal(staleRes.committed, false);
  assert.equal(storage.removeCalls.length, 0);
  assert.equal(storage.store.has(keyX), true);
  assert.equal(decodeStoredOutbox(storage.store.get(keyX)!)[0].text, 'Tetap tersimpan saat teardown');
});

test('SC-03-23 #8: explicit clear queue memanggil removeItem hanya ketika fence valid', async () => {
  const storage = createSpyStorage();
  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);
  storage.setItem(keyX, 'existing-encrypted-blob');

  const prepared = await prepareOutboxEnvelope({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    items: [],
    revision: 2,
  });
  assert.equal(prepared.kind, 'REMOVE');

  const blocked = commitOutboxEnvelope(prepared, () => false, storage);
  assert.equal(blocked.committed, false);
  assert.equal(storage.removeCalls.length, 0);
  assert.equal(storage.store.has(keyX), true);

  const allowed = commitOutboxEnvelope(prepared, () => true, storage);
  assert.equal(allowed.committed, true);
  assert.deepEqual(storage.removeCalls, [keyX]);
  assert.equal(storage.store.has(keyX), false);
});

test('SC-03-23 #9 & #10: kegagalan enkripsi tidak mematahkan chain berikutnya dan revision sama tidak ditulis ulang', async () => {
  const storage = createSpyStorage();
  let encryptCalls = 0;
  let errorCount = 0;
  const executor = createSerializedOutboxPersistenceExecutor({
    encryptFn: async (bytes, ctx) => {
      encryptCalls += 1;
      if (encryptCalls === 1) {
        throw new Error('Simulasi kegagalan KEK sementara');
      }
      return makeFakeEncrypt()(bytes);
    },
    storage,
  });

  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);
  const gen = executor.bumpGeneration(keyX);
  const item = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Pesan recovery persistence',
  });
  let revision = 1;

  const failRes = await executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen,
    readLatestState: () => ({ items: [item], revision, isAuthorized: true }),
    onError: () => {
      errorCount += 1;
    },
  });
  assert.equal(failRes.committed, false);
  assert.equal(errorCount, 1);
  assert.equal(executor.getPersistedRevision(keyX), 0);

  // Operasi berikutnya pada revisi yang sama tetap berhasil karena persistedRevision masih 0
  const retryRes = await executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen,
    readLatestState: () => ({ items: [item], revision, isAuthorized: true }),
  });
  assert.equal(retryRes.committed, true);
  assert.equal(executor.getPersistedRevision(keyX), 1);

  // Panggilan ulang pada revision yang sudah tersimpan tidak melakukan enkripsi/write ulang
  const dedupRes = await executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen,
    readLatestState: () => ({ items: [item], revision, isAuthorized: true }),
  });
  assert.equal(dedupRes.committed, false);
  assert.equal(dedupRes.skipped, true);
  assert.equal(encryptCalls, 2);
});

test('SC-03-23 #11 & #12: STRICT_FIFO menahan item di belakang cooldown, namun FAILED tidak menghalangi QUEUED aktif', async () => {
  assert.equal(OUTBOX_ORDERING_POLICY, 'STRICT_FIFO');

  const headCooldown = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Item B cooldown',
  });
  const headFailed = applyOutboxFailure([headCooldown], headCooldown.clientMessageUuid, 'Err 1');
  const itemB = headFailed[0]; // retryCount=1, status='QUEUED'

  const itemA = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Item A baru di belakang B',
  });

  const cooldownMap = new Map<string, number>();
  const now = 10_000;
  recordOutboxItemCooldown(cooldownMap, itemB, now); // eligible pada 12_000

  // STRICT_FIFO: B di depan masih cooldown -> A di belakang wajib menunggu
  const planWait = computeOutboxAutoSchedulePlan({
    canFlush: true,
    queue: [itemB, itemA],
    cooldownMap,
    pendingManualUuids: new Set(),
    nowMs: 11_000,
  });
  assert.equal(planWait.action, 'WAIT_COOLDOWN');
  assert.equal(planWait.delayMs, 1000);
  assert.equal(selectAutoEligibleOutboxUuids([itemB, itemA], cooldownMap, 11_000).size, 0);

  // Setelah B menjadi FAILED (retryCount=3), D(FAILED) tidak di-auto-retry dan tidak menghalangi A
  let itemD = applyOutboxFailure([itemB], itemB.clientMessageUuid, 'Err 2')[0];
  itemD = applyOutboxFailure([itemD], itemD.clientMessageUuid, 'Err 3')[0];
  assert.equal(itemD.status, 'FAILED');
  pruneOutboxCooldownMap([itemD, itemA], cooldownMap);
  assert.equal(cooldownMap.has(itemD.clientMessageUuid), false);

  const eligibleAfterFailed = selectAutoEligibleOutboxUuids([itemD, itemA], cooldownMap, 11_000);
  assert.deepEqual(Array.from(eligibleAfterFailed), [itemA.clientMessageUuid]);

  const sentTexts: string[] = [];
  await runOutboxFlushBatch({
    queue: [itemD, itemA],
    isItemEligible: (it) => eligibleAfterFailed.has(it.clientMessageUuid),
    sendItem: async (it) => {
      sentTexts.push(it.text);
    },
    onItemFailed: (q, failed, err: any) =>
      applyOutboxFailure(q, failed.clientMessageUuid, err?.message ?? 'err'),
    onGateInvalidated: () => {},
  });
  assert.deepEqual(sentTexts, ['Item A baru di belakang B']);
});

test('SC-03-23 #13: manual retry hanya memproses UUID target; FAILED tidak bisa lolos tanpa manualTargetUuids', async () => {
  const mkFailed = (text: string) => {
    let list = [
      createOfflineOutboxEntry({
        userId: USER_ID,
        deviceUuid: DEVICE_UUID,
        roomUuid: ROOM_X,
        text,
      }),
    ];
    list = applyOutboxFailure(list, list[0].clientMessageUuid, 'e1');
    list = applyOutboxFailure(list, list[0].clientMessageUuid, 'e2');
    list = applyOutboxFailure(list, list[0].clientMessageUuid, 'e3');
    return list[0];
  };

  const f1 = mkFailed('FAILED 1');
  const f2 = mkFailed('FAILED 2');
  const q1Retry = makeQueuedWithFailures('QUEUED cooldown', 1);
  const cooldownMap = new Map<string, number>([[q1Retry.clientMessageUuid, 50_000]]);

  // Tanpa manualTargetUuids, bahkan isItemEligible: () => true TIDAK boleh mengirim FAILED
  let autoSent = 0;
  await runOutboxFlushBatch({
    queue: [f1, f2],
    isItemEligible: () => true,
    sendItem: async () => {
      autoSent += 1;
    },
    onItemFailed: (q, it, err: any) => applyOutboxFailure(q, it.clientMessageUuid, err?.message ?? 'e'),
    onGateInvalidated: () => {},
  });
  assert.equal(autoSent, 0);

  // Manual retry hanya untuk f1
  const manualTargets = selectManualTargetOutboxUuids(
    [f1, f2, q1Retry],
    new Set([f1.clientMessageUuid])
  );
  const sentUuids: string[] = [];
  const res = await runOutboxFlushBatch({
    queue: [f1, f2, q1Retry],
    manualTargetUuids: manualTargets,
    isItemEligible: (it) => manualTargets.has(it.clientMessageUuid),
    sendItem: async (it) => {
      sentUuids.push(it.clientMessageUuid);
    },
    onItemFailed: (q, it, err: any) => applyOutboxFailure(q, it.clientMessageUuid, err?.message ?? 'e'),
    onGateInvalidated: () => {},
  });

  assert.deepEqual(sentUuids, [f1.clientMessageUuid]);
  assert.equal(res.queue.length, 2);
  assert.equal(cooldownMap.get(q1Retry.clientMessageUuid), 50_000);
});

test('SC-03-23 #14 & #15: timer stale ditolak, restore merekonstruksi cooldown, dan trust invalidation fail-closed', async () => {
  // Restore reconstruction (non-persistent across reload)
  const r0 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'r0',
  });
  const r1Item = makeQueuedWithFailures('r1', 1);
  const restoredMap = reconstructOutboxCooldownMap([r0, r1Item], 20_000);
  assert.equal(restoredMap.has(r0.clientMessageUuid), false);
  assert.equal(restoredMap.get(r1Item.clientMessageUuid), 22_000);

  // Timer fencing
  assert.equal(
    shouldAcceptOutboxTimerFire({
      isMounted: true,
      currentSessionId: 5,
      capturedSessionId: 5,
      currentRoomUuid: ROOM_X,
      capturedRoomUuid: ROOM_X,
      currentToken: 3,
      capturedToken: 3,
      onboardingGate: 'PASSED',
    }),
    true
  );
  assert.equal(
    shouldAcceptOutboxTimerFire({
      isMounted: true,
      currentSessionId: 6,
      capturedSessionId: 5,
      currentRoomUuid: ROOM_X,
      capturedRoomUuid: ROOM_X,
      currentToken: 3,
      capturedToken: 3,
      onboardingGate: 'PASSED',
    }),
    false
  );
  assert.equal(
    shouldAcceptOutboxTimerFire({
      isMounted: true,
      currentSessionId: 5,
      capturedSessionId: 5,
      currentRoomUuid: ROOM_Y,
      capturedRoomUuid: ROOM_X,
      currentToken: 3,
      capturedToken: 3,
      onboardingGate: 'PASSED',
    }),
    false
  );
  assert.equal(
    shouldAcceptOutboxTimerFire({
      isMounted: true,
      currentSessionId: 5,
      capturedSessionId: 5,
      currentRoomUuid: ROOM_X,
      capturedRoomUuid: ROOM_X,
      currentToken: 3,
      capturedToken: 3,
      onboardingGate: 'ERROR',
    }),
    false
  );

  // Trust invalidation blocks readiness & stops flush + aborts queued persistence
  assert.equal(
    shouldFlushOfflineOutbox({
      onboardingGate: 'ERROR',
      roomStatus: 'ACTIVE',
      hasLocalGroupState: true,
      isTransitioningEpoch: false,
      hasWorkerClient: true,
      hasFencing: true,
      isSubscriberReadyForFlush: false,
      isOfflineFlushing: false,
    }),
    false
  );

  let invalidatedCount = 0;
  let sendCount = 0;
  const revRes = await runOutboxFlushBatch({
    queue: [r0, r1Item],
    sendItem: async () => {
      sendCount += 1;
      throw new BchatMessageSendError('Device revoked', 403, 'DEVICE_NOT_TRUSTED');
    },
    onItemFailed: (q, it, err: any) => applyOutboxFailure(q, it.clientMessageUuid, err?.message ?? 'e'),
    onGateInvalidated: () => {
      invalidatedCount += 1;
    },
  });
  assert.equal(sendCount, 1);
  assert.equal(invalidatedCount, 1);
  assert.equal(revRes.abortedByGateInvalidation, true);
  assert.equal(revRes.queue.length, 2);
});

test('SC-03-25 F-0324-01: transisi UI-only SENDING tidak membatalkan enqueue, tidak tersimpan di storage, dan pulih sebagai QUEUED', async () => {
  const storage = createSpyStorage();
  let releaseFirstEncrypt!: () => void;
  const firstEncryptGate = new Promise<void>((resolve) => {
    releaseFirstEncrypt = resolve;
  });

  const executor = createSerializedOutboxPersistenceExecutor({
    encryptFn: makeFakeEncrypt(async (_txt, attempt) => {
      if (attempt === 1) {
        await firstEncryptGate;
      }
    }),
    storage,
  });

  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);
  const gen = executor.bumpGeneration(keyX);
  const item1 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Pesan enqueue saat SENDING overlap',
  });

  let inMemoryQueue: OfflineOutboxItem[] = [item1];
  let durableRevision = 1;
  let uiRevision = 1;

  const readLatestState = () => ({
    items: normalizeOutboxStatusForDurability(inMemoryQueue),
    revision: durableRevision,
    isAuthorized: true,
  });

  // 1. Enqueue memulai persistensi asynchronous (durableRevision = 1)
  const enqueueSavePromise = executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen,
    readLatestState,
  });

  // 2. Sebelum persist selesai, batch mengubah status di memori ke SENDING (UI-only: durableRevision tetap 1)
  await new Promise((r) => setTimeout(r, 0));
  const sendingTransition = applyOutboxBatchTransition(inMemoryQueue, {
    type: 'SENDING',
    clientMessageUuid: item1.clientMessageUuid,
  });
  inMemoryQueue = sendingTransition.queue;
  uiRevision += 1;
  assert.equal(inMemoryQueue[0].status, 'SENDING');
  assert.equal(durableRevision, 1);
  assert.equal(uiRevision, 2);

  // 3. Persistensi enqueue harus tetap berhasil tanpa terbatalkan oleh UI revision SENDING
  releaseFirstEncrypt();
  const enqueueSaveRes = await enqueueSavePromise;
  assert.equal(enqueueSaveRes.committed, true);
  assert.equal(storage.setCalls.length, 1);

  // 4. Isi storage aktual tidak boleh mengandung SENDING
  const storedAfterEnqueue = decodeStoredOutbox(storage.store.get(keyX)!);
  assert.equal(storedAfterEnqueue.length, 1);
  assert.equal(storedAfterEnqueue[0].status, 'QUEUED');

  // Tambahan: jika ada enqueue kedua saat item1 masih SENDING di memori, snapshot tetap menyimpan item1 sebagai QUEUED
  const item2 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'Pesan kedua',
  });
  inMemoryQueue = [...inMemoryQueue, item2];
  durableRevision += 1;
  const secondSaveRes = await executor.scheduleSave({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    capturedGeneration: gen,
    readLatestState,
  });
  assert.equal(secondSaveRes.committed, true);
  const storedBoth = decodeStoredOutbox(storage.store.get(keyX)!);
  assert.deepEqual(
    storedBoth.map((it) => it.status),
    ['QUEUED', 'QUEUED']
  );

  // 5-6. Simulasi reload/restore penuh dari storage: item kembali tersedia sebagai QUEUED dan eligible
  const restored = await loadOfflineOutboxList(USER_ID, DEVICE_UUID, ROOM_X, {
    decryptFn: makeFakeDecrypt(),
    storage,
  });
  assert.equal(restored.length, 2);
  assert.deepEqual(
    restored.map((it) => it.status),
    ['QUEUED', 'QUEUED']
  );
  const cooldownMap = reconstructOutboxCooldownMap(restored, 10_000);
  const eligible = selectAutoEligibleOutboxUuids(restored, cooldownMap, 10_000);
  assert.deepEqual(Array.from(eligible), [item1.clientMessageUuid, item2.clientMessageUuid]);
});

test('SC-03-25 F-0324-01: restore menormalkan data legacy SENDING menjadi QUEUED tanpa duplikasi atau overwrite storage', async () => {
  const storage = createSpyStorage();
  const keyX = buildOfflineOutboxStorageKey(USER_ID, ROOM_X);

  const sendingLegacy: OfflineOutboxItem = {
    ...makeQueuedWithFailures('Legacy SENDING crash item', 1),
    status: 'SENDING',
    replyTo: {
      messageUuid: '99999999-9999-4999-8999-999999999999',
      senderId: 1604,
      excerpt: 'Konteks balasan',
    },
    errorMessage: 'Error sebelumnya',
  };
  const failedExisting = makeQueuedWithFailures('Legacy FAILED item', 3);
  assert.equal(failedExisting.status, 'FAILED');

  const envelope = await makeFakeEncrypt()(
    new TextEncoder().encode(JSON.stringify([sendingLegacy, failedExisting]))
  );
  const rawBlob = serializeEncryptedDraftRecord(DEVICE_UUID, envelope);
  storage.store.set(keyX, rawBlob);

  const restored = await loadOfflineOutboxList(USER_ID, DEVICE_UUID, ROOM_X, {
    decryptFn: makeFakeDecrypt(),
    storage,
  });

  // Tidak menulis/menghapus storage saat restore dan tidak ada duplikasi
  assert.equal(storage.setCalls.length, 0);
  assert.equal(storage.removeCalls.length, 0);
  assert.equal(restored.length, 2);

  // Item SENDING pulih sebagai QUEUED dengan metadata utuh
  assert.equal(restored[0].clientMessageUuid, sendingLegacy.clientMessageUuid);
  assert.equal(restored[0].status, 'QUEUED');
  assert.equal(restored[0].retryCount, 1);
  assert.equal(restored[0].createdAtIso, sendingLegacy.createdAtIso);
  assert.equal(restored[0].errorMessage, 'Error sebelumnya');
  assert.deepEqual(restored[0].replyTo, sendingLegacy.replyTo);

  // Item FAILED tetap FAILED
  assert.equal(restored[1].clientMessageUuid, failedExisting.clientMessageUuid);
  assert.equal(restored[1].status, 'FAILED');
  assert.equal(restored[1].retryCount, 3);

  const restoredMap = reconstructOutboxCooldownMap(restored, 25_000);
  assert.equal(restoredMap.get(sendingLegacy.clientMessageUuid), 27_000);
  assert.equal(restoredMap.has(failedExisting.clientMessageUuid), false);
});

test('SC-03-25 F-0324-02: pendingManualUuids, disconnect-reconnect cooldown preservation, dan reconstruct retryCount=2 (5000ms)', () => {
  // 1. reconstructOutboxCooldownMap untuk retryCount = 0, 1, 2, 3(FAILED)
  const r0 = createOfflineOutboxEntry({
    userId: USER_ID,
    deviceUuid: DEVICE_UUID,
    roomUuid: ROOM_X,
    text: 'r0',
  });
  const r1 = makeQueuedWithFailures('r1', 1);
  const r2 = makeQueuedWithFailures('r2', 2);
  const fFailed = makeQueuedWithFailures('f3', 3);

  const reconstructed = reconstructOutboxCooldownMap([r0, r1, r2, fFailed], 30_000);
  assert.equal(reconstructed.has(r0.clientMessageUuid), false);
  assert.equal(reconstructed.get(r1.clientMessageUuid), 32_000);
  assert.equal(reconstructed.get(r2.clientMessageUuid), 35_000);
  assert.equal(reconstructed.has(fFailed.clientMessageUuid), false);

  // 2. Disconnect (canFlush: false) -> Reconnect sebelum & sesudah cooldown berakhir
  const cooldownMap = new Map<string, number>();
  recordOutboxItemCooldown(cooldownMap, r1, 10_000); // eligible 12_000

  const disconnectedPlan = computeOutboxAutoSchedulePlan({
    canFlush: false,
    queue: [r1],
    cooldownMap,
    pendingManualUuids: new Set(),
    nowMs: 10_500,
  });
  assert.equal(disconnectedPlan.action, 'NONE');
  assert.equal(cooldownMap.get(r1.clientMessageUuid), 12_000);

  const reconnectTooEarlyPlan = computeOutboxAutoSchedulePlan({
    canFlush: true,
    queue: [r1],
    cooldownMap,
    pendingManualUuids: new Set(),
    nowMs: 11_200,
  });
  assert.equal(reconnectTooEarlyPlan.action, 'WAIT_COOLDOWN');
  assert.equal(reconnectTooEarlyPlan.delayMs, 800);

  const reconnectReadyPlan = computeOutboxAutoSchedulePlan({
    canFlush: true,
    queue: [r1],
    cooldownMap,
    pendingManualUuids: new Set(),
    nowMs: 12_000,
  });
  assert.equal(reconnectReadyPlan.action, 'FLUSH_AUTO_NOW');
  assert.deepEqual(Array.from(reconnectReadyPlan.targetUuids), [r1.clientMessageUuid]);

  // 3. computeOutboxAutoSchedulePlan dengan pendingManualUuids hanya menargetkan UUID diminta
  const fOther = makeQueuedWithFailures('f-other', 3);
  const manualPendingPlan = computeOutboxAutoSchedulePlan({
    canFlush: true,
    queue: [fFailed, fOther, r1],
    cooldownMap,
    pendingManualUuids: new Set([fOther.clientMessageUuid]),
    nowMs: 11_200,
  });
  assert.equal(manualPendingPlan.action, 'FLUSH_MANUAL_PENDING');
  assert.deepEqual(Array.from(manualPendingPlan.targetUuids), [fOther.clientMessageUuid]);

  // Jika pendingManualUuids hanya berisi UUID yang sudah dicancel, fallback ke jadwal antrean aktual
  const cancelledManualPlan = computeOutboxAutoSchedulePlan({
    canFlush: true,
    queue: [r1],
    cooldownMap,
    pendingManualUuids: new Set(['00000000-0000-4000-8000-000000000000']),
    nowMs: 11_200,
  });
  assert.equal(cancelledManualPlan.action, 'WAIT_COOLDOWN');
  assert.equal(cancelledManualPlan.delayMs, 800);
});

