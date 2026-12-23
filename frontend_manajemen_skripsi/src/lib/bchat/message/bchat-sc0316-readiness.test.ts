import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { BchatWorkerClient } from '../bchat-poc-rpc';
import {
  BchatMessageSendError,
  runOutboxFlushBatch,
  type ReconcileInboundMessagesResult,
  type UnresolvedSequenceDetail,
} from './bchat-message-coordinator';
import { applyOutboxFailure, createOfflineOutboxEntry } from './bchat-offline-outbox';
import {
  BchatRealtimeSubscriber,
  shouldFlushOfflineOutbox,
  type BchatRealtimeGateFailure,
  type SubscriptionState,
} from './bchat-realtime-listener';

const ROOM_UUID = 'aaaaaaaa-1111-4111-8111-111111111111';
const DEVICE_UUID = 'bbbbbbbb-2222-4222-8222-222222222222';
const FENCING = { ownerToken: 'tab_sc0316', generation: '1' };

const stubWorkerRpc = {
  sendRequest: async () => ({}),
} as unknown as BchatWorkerClient;

function createMockEcho(initiallySubscribed = false) {
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  let subscribedCb: (() => void) | null = null;
  let errorCb: ((err: any) => void) | null = null;
  const stateHandlers: Array<(states: { previous?: string; current?: string }) => void> = [];

  const channel: any = {
    subscription: { subscribed: initiallySubscribed },
    subscribed(cb: () => void) {
      subscribedCb = cb;
      return channel;
    },
    error(cb: (err: any) => void) {
      errorCb = cb;
      return channel;
    },
    listen(event: string, cb: (...args: any[]) => void) {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
      return channel;
    },
    listenForWhisper() {
      return channel;
    },
    stopListening() {
      return channel;
    },
    whisper() {},
  };

  const echo: any = {
    private() {
      return channel;
    },
    leave() {},
    connector: {
      pusher: {
        connection: {
          bind(evt: string, handler: (states: { previous?: string; current?: string }) => void) {
            if (evt === 'state_change') stateHandlers.push(handler);
          },
          unbind(evt: string, handler: (states: { previous?: string; current?: string }) => void) {
            if (evt === 'state_change') {
              const idx = stateHandlers.indexOf(handler);
              if (idx >= 0) stateHandlers.splice(idx, 1);
            }
          },
        },
      },
    },
  };

  return {
    echo,
    channel,
    emitSubscribed() {
      channel.subscription.subscribed = true;
      subscribedCb?.();
    },
    emitChannelError(err: any) {
      errorCb?.(err);
    },
    emitConnectionState(previous: string, current: string) {
      stateHandlers.forEach((h) => h({ previous, current }));
    },
    emitSignal(event: string, payload: unknown) {
      (listeners.get(event) ?? []).forEach((cb) => cb(payload));
    },
  };
}

function makeReconcileResult(
  overrides: Partial<ReconcileInboundMessagesResult> = {}
): ReconcileInboundMessagesResult {
  return {
    reconciledCount: 0,
    latestSequence: 5,
    contiguousSequence: 5,
    highestSeenSequence: 5,
    hasErrors: false,
    unresolvedSequences: [],
    resolvedSequences: [],
    processedItems: [],
    ...overrides,
  };
}

async function flushAsync(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('SC-03-16 F-0314-01 — Initial subscription readiness invariants', () => {
  it('1-2. Pending initial reconcile menahan SUBSCRIBED, dan SUBSCRIBED baru dipancarkan setelah reconcile selesai', async () => {
    const mock = createMockEcho(false);
    const events: string[] = [];
    let releaseReconcile!: () => void;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onSubscriptionStatusChange: (s) => events.push(`status:${s}`),
      reconcileMessagesFn: async () => {
        events.push('reconcile:start');
        await new Promise<void>((r) => {
          releaseReconcile = r;
        });
        events.push('reconcile:resolve');
        return makeReconcileResult({ reconciledCount: 2 });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync(2);

    assert.notEqual(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.getHasCompletedInitialReconcile(), false);
    assert.equal(subscriber.isReadyForOutboundFlush(), false);
    assert.equal(events.includes('status:SUBSCRIBED'), false);

    releaseReconcile();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.getHasCompletedInitialReconcile(), true);
    assert.equal(subscriber.isReadyForOutboundFlush(), true);

    const resolveIdx = events.indexOf('reconcile:resolve');
    const subIdx = events.indexOf('status:SUBSCRIBED');
    assert.ok(resolveIdx !== -1 && subIdx !== -1 && resolveIdx < subIdx);
    assert.equal(events.filter((e) => e === 'status:SUBSCRIBED').length, 1);
    subscriber.unsubscribe();
  });

  it('3. Initial REST 503 menahan readiness di ERROR dan retryRecovery() sukses memulihkan tanpa reload', async () => {
    const mock = createMockEcho(false);
    const states: SubscriptionState[] = [];
    let calls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onSubscriptionStatusChange: (s) => states.push(s),
      reconcileMessagesFn: async () => {
        calls += 1;
        if (calls === 1) {
          return makeReconcileResult({
            hasErrors: true,
            error: 'Initial 503 Unavailable',
            errorCategory: 'TRANSIENT_ERROR',
            errorStatus: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
          });
        }
        return makeReconcileResult({ reconciledCount: 1 });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(subscriber.getHasCompletedInitialReconcile(), false);
    assert.equal(subscriber.isReadyForOutboundFlush(), false);
    assert.equal(subscriber.getLastReconcileErrorDetail(), 'Initial 503 Unavailable');
    assert.equal(states.includes('SUBSCRIBED'), false);

    const recovered = await subscriber.retryRecovery();
    assert.equal(recovered, 1);
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.getHasCompletedInitialReconcile(), true);
    assert.equal(subscriber.isReadyForOutboundFlush(), true);
    assert.equal(subscriber.getLastReconcileErrorDetail(), null);
    subscriber.unsubscribe();
  });

  it('4-5. Initial network exception & CLIENT_REJECTED_ERROR tidak dipromosikan menjadi SUBSCRIBED dan tidak memicu trust revocation', async () => {
    const failureModes = [
      async () => {
        throw new Error('Initial Network Timeout');
      },
      async () =>
        makeReconcileResult({
          hasErrors: true,
          error: 'Room tidak ditemukan',
          errorCategory: 'CLIENT_REJECTED_ERROR',
          errorStatus: 404,
          errorCode: 'ROOM_NOT_FOUND',
        }),
    ];

    for (const reconcileMessagesFn of failureModes) {
      const mock = createMockEcho(false);
      const states: SubscriptionState[] = [];
      const invalidations: BchatRealtimeGateFailure[] = [];

      const subscriber = new BchatRealtimeSubscriber({
        roomUuid: ROOM_UUID,
        deviceUuid: DEVICE_UUID,
        currentUserId: 1603,
        workerRpc: stubWorkerRpc,
        fencing: FENCING,
        getEchoFn: () => mock.echo,
        onSubscriptionStatusChange: (s) => states.push(s),
        onGateInvalidated: (f) => invalidations.push(f),
        reconcileMessagesFn,
      });

      subscriber.subscribe();
      mock.emitSubscribed();
      await flushAsync();

      assert.equal(subscriber.getSubscriptionState(), 'ERROR');
      assert.equal(subscriber.getHasCompletedInitialReconcile(), false);
      assert.equal(subscriber.isReadyForOutboundFlush(), false);
      assert.equal(states.includes('SUBSCRIBED'), false);
      assert.equal(invalidations.length, 0);
      subscriber.unsubscribe();
    }
  });

  it('6. Initial sync subscribed === true di subscribe() tetap menunggu reconcile & coalesceInFlight mencegah duplikasi', async () => {
    const mock = createMockEcho(true);
    const states: SubscriptionState[] = [];
    let reconcileCalls = 0;
    let release!: () => void;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onSubscriptionStatusChange: (s) => states.push(s),
      reconcileMessagesFn: async () => {
        reconcileCalls += 1;
        await new Promise<void>((r) => {
          release = r;
        });
        return makeReconcileResult({ reconciledCount: 1 });
      },
    });

    subscriber.subscribe();
    assert.notEqual(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.isReadyForOutboundFlush(), false);

    // Simulasi pemanggilan initializeChatSession() tepat setelah subscribe()
    const coalescePromise = subscriber.reconcileFromRest({ coalesceInFlight: true });
    assert.equal(reconcileCalls, 1);

    release();
    await coalescePromise;
    await subscriber.waitForActiveSubscriptionTransition();

    assert.equal(reconcileCalls, 1);
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.getHasCompletedInitialReconcile(), true);
    assert.deepEqual(states.filter((s) => s === 'SUBSCRIBED'), ['SUBSCRIBED']);
    subscriber.unsubscribe();
  });

  it('7-8. Initial state_change connected + subscribed tanpa duplicate SUBSCRIBED dan tanpa memanggil verifyAuthorityBeforeReconnect', async () => {
    const mock = createMockEcho(true);
    const states: SubscriptionState[] = [];
    let verifyCalls = 0;
    let reconcileCalls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => {
        verifyCalls += 1;
        return { valid: true };
      },
      onSubscriptionStatusChange: (s) => states.push(s),
      reconcileMessagesFn: async () => {
        reconcileCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return makeReconcileResult();
      },
    });

    subscriber.subscribe();
    mock.emitConnectionState('connecting', 'connected');
    mock.emitSubscribed();
    await subscriber.waitForActiveSubscriptionTransition();
    await flushAsync();

    assert.equal(verifyCalls, 0);
    assert.equal(reconcileCalls, 1);
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.deepEqual(states.filter((s) => s === 'SUBSCRIBED'), ['SUBSCRIBED']);

    // Reconnect setelah initial barulah memanggil verifyAuthorityBeforeReconnect
    mock.emitConnectionState('connected', 'unavailable');
    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();
    await subscriber.waitForActiveSubscriptionTransition();
    await flushAsync();
    assert.equal(verifyCalls, 1);
    subscriber.unsubscribe();
  });

  it('9. Initial unsubscribe() saat reconcile aktif tidak menghasilkan promosi stale ke SUBSCRIBED', async () => {
    const mock = createMockEcho(false);
    const states: SubscriptionState[] = [];
    let release!: () => void;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onSubscriptionStatusChange: (s) => states.push(s),
      reconcileMessagesFn: async () => {
        await new Promise<void>((r) => {
          release = r;
        });
        return makeReconcileResult({ reconciledCount: 1 });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync(2);

    subscriber.unsubscribe();
    assert.equal(subscriber.getSubscriptionState(), 'UNSUBSCRIBED');

    release();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'UNSUBSCRIBED');
    assert.equal(states.includes('SUBSCRIBED'), false);
    assert.equal(subscriber.getHasCompletedInitialReconcile(), false);
  });

  it('10. Realtime signal selama initial reconcile masuk catch-up loop dan selesai sebelum SUBSCRIBED', async () => {
    const mock = createMockEcho(false);
    const order: string[] = [];
    let calls = 0;
    let releaseInitial!: () => void;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onSubscriptionStatusChange: (s) => {
        if (s === 'SUBSCRIBED') order.push('SUBSCRIBED');
      },
      reconcileMessagesFn: async () => {
        calls += 1;
        if (calls === 1) {
          order.push('reconcile:1:start');
          await new Promise<void>((r) => {
            releaseInitial = r;
          });
          order.push('reconcile:1:done');
          return makeReconcileResult({ reconciledCount: 1, contiguousSequence: 6, highestSeenSequence: 6 });
        }
        order.push('reconcile:2:catchup');
        return makeReconcileResult({ reconciledCount: 1, contiguousSequence: 7, highestSeenSequence: 7 });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync(2);

    mock.emitSignal('.message.sent', {
      room_uuid: ROOM_UUID,
      server_sequence: 7,
      message_uuid: '12345678-1234-4234-8234-123456789012',
      sender_id: 99,
      created_at: '2026-12-22T10:00:00Z',
    });
    assert.equal(order.includes('SUBSCRIBED'), false);

    releaseInitial();
    await flushAsync(10);

    assert.equal(calls, 2);
    assert.deepEqual(order, [
      'reconcile:1:start',
      'reconcile:1:done',
      'reconcile:2:catchup',
      'SUBSCRIBED',
    ]);
    subscriber.unsubscribe();
  });

  it('Initial 503 gagal lalu reconnect berikutnya tetap melewati verifyAuthorityBeforeReconnect (urutan hasConfirmedSubscriptionOnce terjaga)', async () => {
    const mock = createMockEcho(false);
    let calls = 0;
    let verifyCalls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => {
        verifyCalls += 1;
        return { valid: true };
      },
      reconcileMessagesFn: async () => {
        calls += 1;
        if (calls === 1) {
          return makeReconcileResult({
            hasErrors: true,
            error: 'Initial 503',
            errorCategory: 'TRANSIENT_ERROR',
            errorStatus: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
          });
        }
        return makeReconcileResult({ reconciledCount: 1 });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(verifyCalls, 0);

    mock.emitConnectionState('connected', 'unavailable');
    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();
    await flushAsync();

    assert.equal(verifyCalls, 1);
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.getHasCompletedInitialReconcile(), true);
    subscriber.unsubscribe();
  });
});

describe('SC-03-16 F-0314-01 — Offline outbox readiness & race guards', () => {
  it('11-13 & 17. Outbox tertahan selama initial pending & 503, baru boleh flush sesudah initial/retry sukses tanpa reload', async () => {
    const mock = createMockEcho(false);
    let calls = 0;
    let releaseInitial!: () => void;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      reconcileMessagesFn: async () => {
        calls += 1;
        if (calls === 1) {
          await new Promise<void>((r) => {
            releaseInitial = r;
          });
          return makeReconcileResult({
            hasErrors: true,
            error: 'Initial 503',
            errorCategory: 'TRANSIENT_ERROR',
            errorStatus: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
          });
        }
        return makeReconcileResult({ reconciledCount: 1 });
      },
    });

    const baseGateParams = {
      onboardingGate: 'PASSED',
      onboardingGateRefCurrent: 'PASSED',
      roomStatus: 'ACTIVE',
      hasLocalGroupState: true,
      isTransitioningEpoch: false,
      hasWorkerClient: true,
      hasFencing: true,
      isOfflineFlushing: false,
    };

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync(2);

    // 11. Selama initial reconcile pending -> diblokir
    assert.equal(
      shouldFlushOfflineOutbox({
        ...baseGateParams,
        isSubscriberReadyForFlush: subscriber.isReadyForOutboundFlush(),
      }),
      false
    );

    // 12. Setelah initial reconcile 503 -> diblokir
    releaseInitial();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(
      shouldFlushOfflineOutbox({
        ...baseGateParams,
        isSubscriberReadyForFlush: subscriber.isReadyForOutboundFlush(),
      }),
      false
    );

    // 17 & 13. Setelah retryRecovery() sukses -> siap flush & kirim batch
    await subscriber.retryRecovery();
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.isReadyForOutboundFlush(), true);
    assert.equal(
      shouldFlushOfflineOutbox({
        ...baseGateParams,
        isSubscriberReadyForFlush: subscriber.isReadyForOutboundFlush(),
      }),
      true
    );

    const queued = createOfflineOutboxEntry({
      userId: 1603,
      deviceUuid: DEVICE_UUID,
      roomUuid: ROOM_UUID,
      text: 'Pesan antrean pasca recovery',
    });
    let sent = 0;
    const flushRes = await runOutboxFlushBatch({
      queue: [queued],
      isAborted: () => !subscriber.isReadyForOutboundFlush(),
      sendItem: async () => {
        sent += 1;
      },
      onItemFailed: (q, failed, err: any) =>
        applyOutboxFailure(q, failed.clientMessageUuid, err?.message ?? 'err'),
      onGateInvalidated: () => {},
    });
    assert.equal(sent, 1);
    assert.equal(flushRes.sentCount, 1);
    assert.equal(flushRes.queue.length, 0);
    subscriber.unsubscribe();
  });

  it('14. Outbox tidak flush saat ada unresolved MLS_CRYPTO_ERROR (isRecoveryRequired === true)', async () => {
    const mock = createMockEcho(false);
    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      reconcileMessagesFn: async (params) => {
        const detail: UnresolvedSequenceDetail = {
          server_sequence: 4,
          message_uuid: '66666666-6666-4666-8666-666666666666',
          errorCategory: 'MLS_CRYPTO_ERROR',
          error: 'Dekripsi gagal',
          requiresRecovery: true,
        };
        params.unresolvedSequences?.set(4, detail);
        return makeReconcileResult({
          highestSeenSequence: 4,
          hasErrors: true,
          failedSequence: 4,
          error: 'Dekripsi gagal',
          errorCategory: 'MLS_CRYPTO_ERROR',
          requiresRecovery: true,
          unresolvedSequences: [detail],
        });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.getIsRecoveryRequired(), true);
    assert.equal(subscriber.isReadyForOutboundFlush(), false);
    assert.equal(
      shouldFlushOfflineOutbox({
        onboardingGate: 'PASSED',
        roomStatus: 'ACTIVE',
        hasLocalGroupState: true,
        isTransitioningEpoch: false,
        hasWorkerClient: true,
        hasFencing: true,
        isSubscriberReadyForFlush: subscriber.isReadyForOutboundFlush(),
      }),
      false
    );
    subscriber.unsubscribe();
  });

  it('15-16. Outbox tidak flush saat trust invalidated, parallel flush ditahan, dan aktifnya reconcile membatalkan item berikutnya tanpa hapus ciphertext', async () => {
    const mock = createMockEcho(false);
    let releaseSecondReconcile!: () => void;
    let calls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      reconcileMessagesFn: async () => {
        calls += 1;
        if (calls === 1) return makeReconcileResult();
        await new Promise<void>((r) => {
          releaseSecondReconcile = r;
        });
        return makeReconcileResult();
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.isReadyForOutboundFlush(), true);

    // Parallel flush flag wajib menolak batch kedua
    assert.equal(
      shouldFlushOfflineOutbox({
        onboardingGate: 'PASSED',
        roomStatus: 'ACTIVE',
        hasLocalGroupState: true,
        isTransitioningEpoch: false,
        hasWorkerClient: true,
        hasFencing: true,
        isSubscriberReadyForFlush: subscriber.isReadyForOutboundFlush(),
        isOfflineFlushing: true,
      }),
      false
    );

    // Item #1 mulai dikirim; di tengah jalan reconcile baru berjalan -> isReadyForOutboundFlush false -> item #2 ditahan
    const q1 = createOfflineOutboxEntry({
      userId: 1603,
      deviceUuid: DEVICE_UUID,
      roomUuid: ROOM_UUID,
      text: 'Pesan 1',
    });
    const q2 = createOfflineOutboxEntry({
      userId: 1603,
      deviceUuid: DEVICE_UUID,
      roomUuid: ROOM_UUID,
      text: 'Pesan 2',
    });
    let sentItems = 0;
    let reconcilePromise!: Promise<number>;
    const batchRes = await runOutboxFlushBatch({
      queue: [q1, q2],
      isAborted: () => !subscriber.isReadyForOutboundFlush(),
      sendItem: async () => {
        sentItems += 1;
        reconcilePromise = subscriber.reconcileFromRest();
      },
      onItemFailed: (q, failed, err: any) =>
        applyOutboxFailure(q, failed.clientMessageUuid, err?.message ?? 'err'),
      onGateInvalidated: () => {},
    });
    assert.equal(sentItems, 1);
    assert.equal(batchRes.queue.length, 1);
    assert.equal(batchRes.queue[0].text, 'Pesan 2');
    releaseSecondReconcile();
    await reconcilePromise;

    // 15. Trust invalidation pada send -> abort + ciphertext tetap utuh
    let invalidated = 0;
    const revRes = await runOutboxFlushBatch({
      queue: [q2],
      sendItem: async () => {
        throw new BchatMessageSendError('Device tidak dipercaya', 403, 'DEVICE_NOT_TRUSTED');
      },
      onItemFailed: (q, failed, err: any) =>
        applyOutboxFailure(q, failed.clientMessageUuid, err?.message ?? 'err'),
      onGateInvalidated: () => {
        invalidated += 1;
      },
    });
    assert.equal(invalidated, 1);
    assert.equal(revRes.abortedByGateInvalidation, true);
    assert.equal(revRes.queue.length, 1);
    assert.equal(revRes.queue[0].text, 'Pesan 2');
    subscriber.unsubscribe();
  });

  it('F-0317-01a. Trust invalidation (DEVICE_NOT_TRUSTED) via jalur aktual subscriber menurunkan isReadyForOutboundFlush dan menolak shouldFlushOfflineOutbox', async () => {
    const mock = createMockEcho(false);
    const gateFailures: BchatRealtimeGateFailure[] = [];
    let reconcileCalls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onGateInvalidated: (failure) => gateFailures.push(failure),
      onError: () => {},
      reconcileMessagesFn: async () => {
        reconcileCalls += 1;
        if (reconcileCalls === 1) {
          return makeReconcileResult();
        }
        return makeReconcileResult({
          hasErrors: true,
          failedSequence: 6,
          errorCategory: 'CLIENT_REJECTED_ERROR',
          errorStatus: 403,
          errorCode: 'DEVICE_NOT_TRUSTED',
          error: 'Perangkat tidak lagi dipercaya.',
        });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.isReadyForOutboundFlush(), true);
    assert.equal(
      shouldFlushOfflineOutbox({
        onboardingGate: 'PASSED',
        roomStatus: 'ACTIVE',
        hasLocalGroupState: true,
        isTransitioningEpoch: false,
        hasWorkerClient: true,
        hasFencing: true,
        isSubscriberReadyForFlush: subscriber.isReadyForOutboundFlush(),
        isOfflineFlushing: false,
      }),
      true
    );

    // Pemicu nyata melalui jalur publik reconcileFromRest() -> triggerGateInvalidation()
    await subscriber.reconcileFromRest();

    assert.equal(gateFailures.length, 1);
    assert.equal(gateFailures[0].status, 403);
    assert.equal(gateFailures[0].errorCode, 'DEVICE_NOT_TRUSTED');
    assert.equal(subscriber.getSubscriptionState(), 'UNSUBSCRIBED');
    assert.equal(subscriber.isReadyForOutboundFlush(), false);
    // Sekalipun onboardingGate di komponen belum sempat berubah, readiness subscriber menolak flush outbox
    assert.equal(
      shouldFlushOfflineOutbox({
        onboardingGate: 'PASSED',
        roomStatus: 'ACTIVE',
        hasLocalGroupState: true,
        isTransitioningEpoch: false,
        hasWorkerClient: true,
        hasFencing: true,
        isSubscriberReadyForFlush: subscriber.isReadyForOutboundFlush(),
        isOfflineFlushing: false,
      }),
      false
    );

    const queued = createOfflineOutboxEntry({
      userId: 1603,
      deviceUuid: DEVICE_UUID,
      roomUuid: ROOM_UUID,
      text: 'Pesan tertahan pasca DEVICE_NOT_TRUSTED',
    });
    let sentCount = 0;
    const batchRes = await runOutboxFlushBatch({
      queue: [queued],
      isAborted: () => !subscriber.isReadyForOutboundFlush(),
      sendItem: async () => {
        sentCount += 1;
      },
      onItemFailed: (q, failed, err: any) =>
        applyOutboxFailure(q, failed.clientMessageUuid, err?.message ?? 'err'),
      onGateInvalidated: () => {},
    });
    assert.equal(sentCount, 0);
    assert.equal(batchRes.sentCount, 0);
    assert.equal(batchRes.queue.length, 1);
    assert.equal(batchRes.queue[0].status, 'QUEUED');
    assert.equal(batchRes.queue[0].text, 'Pesan tertahan pasca DEVICE_NOT_TRUSTED');
  });
});

