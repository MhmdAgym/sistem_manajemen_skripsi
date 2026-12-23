import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { BchatApiError } from '../api/bchat-api-client';
import type { BchatWorkerClient } from '../bchat-poc-rpc';
import { BchatHandshakeCoordinatorError } from '../handshake/bchat-handshake-coordinator';
import {
  isGateInvalidatingError,
  resolveRoomDiscoveryFailureDecision,
} from '../device/bchat-onboarding-gate';
import type {
  ReconcileInboundMessagesResult,
  UnresolvedSequenceDetail,
} from './bchat-message-coordinator';
import {
  BchatRealtimeSubscriber,
  extractGateInvalidatingFailure,
  type BchatRealtimeGateFailure,
  type SubscriptionState,
} from './bchat-realtime-listener';

const ROOM_UUID = '11111111-1111-4111-8111-111111111111';
const DEVICE_UUID = '22222222-2222-4222-8222-222222222222';
const FENCING = { ownerToken: 'tab_sc0311', generation: '1' };

const stubWorkerRpc = {
  sendRequest: async () => ({}),
} as unknown as BchatWorkerClient;

function createMockEcho() {
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  let subscribedCb: (() => void) | null = null;
  let errorCb: ((err: any) => void) | null = null;
  const stateHandlers: Array<(states: { previous?: string; current?: string }) => void> = [];

  const channel: any = {
    subscription: { subscribed: false },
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

async function flushAsync(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('SC-03-11 F-0310-02 — Reconnect vs reconcileFromRest consistency', () => {
  it('1. Transisi ke SUBSCRIBED terjadi saat verifyAuthorityBeforeReconnect valid dan reconcileFromRest sukses', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    const errors: Error[] = [];
    const invalidations: BchatRealtimeGateFailure[] = [];

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
      reconcileMessagesFn: async () => makeReconcileResult({ reconciledCount: 1 }),
      onSubscriptionStatusChange: (s) => states.push(s),
      onError: (e) => errors.push(e),
      onGateInvalidated: (f) => invalidations.push(f),
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');

    mock.emitConnectionState('connected', 'unavailable');
    states.length = 0;

    mock.emitSubscribed();
    await flushAsync();

    assert.equal(states[0], 'RECONNECTING');
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(errors.length, 0);
    assert.equal(invalidations.length, 0);
    subscriber.unsubscribe();
  });

  it('2. Reconnect dengan reconcileFromRest gagal HTTP 503 (TRANSIENT_ERROR) berhenti di ERROR, bukan SUBSCRIBED', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    const errors: Error[] = [];
    const invalidations: BchatRealtimeGateFailure[] = [];
    let callCount = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
      reconcileMessagesFn: async () => {
        callCount += 1;
        if (callCount === 1) return makeReconcileResult();
        return makeReconcileResult({
          hasErrors: true,
          error: 'Service Unavailable',
          errorCategory: 'TRANSIENT_ERROR',
          errorStatus: 503,
          errorCode: 'SERVICE_UNAVAILABLE',
        });
      },
      onSubscriptionStatusChange: (s) => states.push(s),
      onError: (e) => errors.push(e),
      onGateInvalidated: (f) => invalidations.push(f),
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');

    mock.emitConnectionState('connected', 'disconnected');
    states.length = 0;
    errors.length = 0;

    mock.emitSubscribed();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(states.includes('SUBSCRIBED'), false);
    assert.equal(errors.length, 1);
    assert.equal(invalidations.length, 0);
    subscriber.unsubscribe();
  });

  it('3. Reconnect dengan reconcileFromRest throw network error berhenti di ERROR dan tidak memicu onGateInvalidated', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    const errors: Error[] = [];
    const invalidations: BchatRealtimeGateFailure[] = [];
    let callCount = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
      reconcileMessagesFn: async () => {
        callCount += 1;
        if (callCount === 1) return makeReconcileResult();
        throw new Error('Network Error');
      },
      onSubscriptionStatusChange: (s) => states.push(s),
      onError: (e) => errors.push(e),
      onGateInvalidated: (f) => invalidations.push(f),
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    mock.emitConnectionState('connected', 'unavailable');
    states.length = 0;
    errors.length = 0;

    mock.emitSubscribed();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(states.includes('SUBSCRIBED'), false);
    assert.equal(errors.length, 1);
    assert.equal(invalidations.length, 0);
    subscriber.unsubscribe();
  });

  it('4. Reconnect dengan reconcileFromRest gagal non-gate ROOM_NOT_FOUND & FORBIDDEN tetap ERROR tanpa gate invalidation', async () => {
    for (const testCase of [
      { status: 404, code: 'ROOM_NOT_FOUND', msg: 'Room tidak ditemukan' },
      { status: 403, code: 'FORBIDDEN', msg: 'Bukan anggota room' },
    ]) {
      const mock = createMockEcho();
      const states: SubscriptionState[] = [];
      const errors: Error[] = [];
      const invalidations: BchatRealtimeGateFailure[] = [];
      let callCount = 0;

      const subscriber = new BchatRealtimeSubscriber({
        roomUuid: ROOM_UUID,
        deviceUuid: DEVICE_UUID,
        currentUserId: 1603,
        workerRpc: stubWorkerRpc,
        fencing: FENCING,
        getEchoFn: () => mock.echo,
        verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
        reconcileMessagesFn: async () => {
          callCount += 1;
          if (callCount === 1) return makeReconcileResult();
          return makeReconcileResult({
            hasErrors: true,
            error: testCase.msg,
            errorCategory: 'CLIENT_REJECTED_ERROR',
            errorStatus: testCase.status,
            errorCode: testCase.code,
          });
        },
        onSubscriptionStatusChange: (s) => states.push(s),
        onError: (e) => errors.push(e),
        onGateInvalidated: (f) => invalidations.push(f),
      });

      subscriber.subscribe();
      mock.emitSubscribed();
      await flushAsync();

      mock.emitConnectionState('connected', 'unavailable');
      states.length = 0;
      errors.length = 0;

      mock.emitSubscribed();
      await flushAsync();

      assert.equal(subscriber.getSubscriptionState(), 'ERROR');
      assert.equal(states.includes('SUBSCRIBED'), false);
      assert.equal(errors.length, 1);
      assert.equal(invalidations.length, 0);
      subscriber.unsubscribe();
    }
  });

  it('5. Reconnect dengan reconcileFromRest mengembalikan DEVICE_NOT_TRUSTED atau DEVICE_NOT_ACTIVE menginvalidasi gate & UNSUBSCRIBED', async () => {
    for (const errorCode of ['DEVICE_NOT_TRUSTED', 'DEVICE_NOT_ACTIVE'] as const) {
      const mock = createMockEcho();
      const states: SubscriptionState[] = [];
      const invalidations: BchatRealtimeGateFailure[] = [];
      let callCount = 0;

      const subscriber = new BchatRealtimeSubscriber({
        roomUuid: ROOM_UUID,
        deviceUuid: DEVICE_UUID,
        currentUserId: 1603,
        workerRpc: stubWorkerRpc,
        fencing: FENCING,
        getEchoFn: () => mock.echo,
        verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
        reconcileMessagesFn: async () => {
          callCount += 1;
          if (callCount === 1) return makeReconcileResult();
          return makeReconcileResult({
            hasErrors: true,
            error: `Gate invalidated (${errorCode})`,
            errorCategory: 'DEVICE_AUTH_ERROR',
            errorStatus: 403,
            errorCode,
          });
        },
        onSubscriptionStatusChange: (s) => states.push(s),
        onGateInvalidated: (f) => invalidations.push(f),
      });

      subscriber.subscribe();
      mock.emitSubscribed();
      await flushAsync();

      mock.emitConnectionState('connected', 'unavailable');
      states.length = 0;

      mock.emitSubscribed();
      await flushAsync();

      assert.equal(subscriber.getSubscriptionState(), 'UNSUBSCRIBED');
      assert.equal(states.includes('SUBSCRIBED'), false);
      assert.equal(invalidations.length, 1);
      assert.equal(invalidations[0].errorCode, errorCode);
    }
  });

  it('6. Reconnect dengan verifyAuthorityBeforeReconnect gagal transient (503) berhenti di ERROR tanpa onGateInvalidated', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    const errors: Error[] = [];
    const invalidations: BchatRealtimeGateFailure[] = [];

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => {
        throw new BchatApiError('Upstream 503', 503, 'SERVICE_UNAVAILABLE');
      },
      reconcileMessagesFn: async () => makeReconcileResult(),
      onSubscriptionStatusChange: (s) => states.push(s),
      onError: (e) => errors.push(e),
      onGateInvalidated: (f) => invalidations.push(f),
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    mock.emitConnectionState('connected', 'unavailable');
    states.length = 0;

    mock.emitSubscribed();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(states.includes('SUBSCRIBED'), false);
    assert.equal(errors.length, 1);
    assert.equal(invalidations.length, 0);
    subscriber.unsubscribe();
  });

  it('7. Reconnect dengan verifyAuthorityBeforeReconnect mengembalikan invalid DEVICE_NOT_TRUSTED langsung UNSUBSCRIBED & tidak memanggil reconcileMessagesFn', async () => {
    const mock = createMockEcho();
    const invalidations: BchatRealtimeGateFailure[] = [];
    let reconcileCalls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({
        valid: false,
        shouldInvalidateGate: true,
        failure: {
          status: 403,
          errorCode: 'DEVICE_NOT_TRUSTED',
          message: 'Device tidak trusted lagi',
        },
      }),
      reconcileMessagesFn: async () => {
        reconcileCalls += 1;
        return makeReconcileResult();
      },
      onGateInvalidated: (f) => invalidations.push(f),
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(reconcileCalls, 1);

    mock.emitConnectionState('connected', 'unavailable');
    mock.emitSubscribed();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'UNSUBSCRIBED');
    assert.equal(reconcileCalls, 1);
    assert.equal(invalidations.length, 1);
    assert.equal(invalidations[0].errorCode, 'DEVICE_NOT_TRUSTED');
  });

  it('8. Event reconnect ganda bersamaan (state_change connected + channel.subscribed) tidak menggandakan onError/onGateInvalidated', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    const errors: Error[] = [];
    const invalidations: BchatRealtimeGateFailure[] = [];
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
        await new Promise((r) => setTimeout(r, 10));
        return { valid: true };
      },
      reconcileMessagesFn: async () => {
        reconcileCalls += 1;
        if (reconcileCalls === 1) return makeReconcileResult();
        return makeReconcileResult({
          hasErrors: true,
          error: '503 Bad Gateway',
          errorCategory: 'TRANSIENT_ERROR',
          errorStatus: 503,
          errorCode: 'BAD_GATEWAY',
        });
      },
      onSubscriptionStatusChange: (s) => states.push(s),
      onError: (e) => errors.push(e),
      onGateInvalidated: (f) => invalidations.push(f),
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    mock.emitConnectionState('connected', 'unavailable');
    states.length = 0;
    errors.length = 0;

    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();
    await flushAsync(12);

    assert.equal(verifyCalls, 1);
    assert.equal(reconcileCalls, 2);
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(states.includes('SUBSCRIBED'), false);
    assert.equal(errors.length, 1);
    assert.equal(invalidations.length, 0);
    subscriber.unsubscribe();
  });

  it('9. retryRecovery() memulihkan state menjadi SUBSCRIBED tepat sekali setelah ERROR transient saat otoritas terverifikasi', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    let reconcileCalls = 0;
    const retryFlagsSeen: boolean[] = [];

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
      onSubscriptionStatusChange: (s) => states.push(s),
      reconcileMessagesFn: async (params) => {
        reconcileCalls += 1;
        retryFlagsSeen.push(Boolean(params.retryUnresolved));
        if (reconcileCalls === 2) {
          return makeReconcileResult({
            hasErrors: true,
            error: 'Temporary 503',
            errorCategory: 'TRANSIENT_ERROR',
            errorStatus: 503,
            errorCode: 'TEMPORARY_UNAVAILABLE',
          });
        }
        return makeReconcileResult({ reconciledCount: reconcileCalls === 3 ? 2 : 0 });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    mock.emitConnectionState('connected', 'unavailable');
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');

    states.length = 0;
    const recoveredCount = await subscriber.retryRecovery();
    assert.equal(recoveredCount, 2);
    assert.deepEqual(retryFlagsSeen, [false, false, true]);
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.deepEqual(states.filter((s) => s === 'SUBSCRIBED'), ['SUBSCRIBED']);
    subscriber.unsubscribe();
  });

  it('10. Error non-fetch per-pesan (MLS_CRYPTO_ERROR) tetap membuka SUBSCRIBED sambil mempertahankan status recovery required', async () => {
    const mock = createMockEcho();
    let callCount = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
      reconcileMessagesFn: async (params) => {
        callCount += 1;
        if (callCount === 1) return makeReconcileResult();
        const detail: UnresolvedSequenceDetail = {
          server_sequence: 6,
          message_uuid: '33333333-3333-4333-8333-333333333333',
          errorCategory: 'MLS_CRYPTO_ERROR',
          error: 'Gagal dekripsi MLS pada seq #6',
          requiresRecovery: true,
        };
        params.unresolvedSequences?.set(6, detail);
        return makeReconcileResult({
          highestSeenSequence: 6,
          hasErrors: true,
          failedSequence: 6,
          error: 'Gagal dekripsi MLS pada seq #6',
          errorCategory: 'MLS_CRYPTO_ERROR',
          requiresRecovery: true,
          unresolvedSequences: [detail],
        });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    mock.emitConnectionState('connected', 'unavailable');
    mock.emitSubscribed();
    await flushAsync();

    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.getIsRecoveryRequired(), true);
    assert.equal(subscriber.getLastFailedSequence(), 6);
    subscriber.unsubscribe();
  });
});

describe('SC-03-13 F-0312-01 — Subscriber recovery & catch-up concurrency invariants', () => {
  it('11. retryRecovery() gagal kembali mempertahankan state ERROR tanpa gate invalidation atau SUBSCRIBED', async () => {
    const mock = createMockEcho();
    const invalidations: BchatRealtimeGateFailure[] = [];
    let calls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
      onGateInvalidated: (f) => invalidations.push(f),
      reconcileMessagesFn: async () => {
        calls += 1;
        if (calls === 1) return makeReconcileResult();
        return makeReconcileResult({
          hasErrors: true,
          error: 'Still 503',
          errorCategory: 'TRANSIENT_ERROR',
          errorStatus: 503,
          errorCode: 'SERVICE_UNAVAILABLE',
        });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    mock.emitConnectionState('connected', 'unavailable');
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');

    const retryCount = await subscriber.retryRecovery();
    assert.equal(retryCount, 0);
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(invalidations.length, 0);
    subscriber.unsubscribe();
  });

  it('12. retryRecovery() tidak boleh mempromosikan ke SUBSCRIBED bila otoritas koneksi aktif belum terverifikasi', async () => {
    const mock = createMockEcho();
    let reconcileCalls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => {
        throw new BchatApiError('Auth check timeout', 503, 'SERVICE_UNAVAILABLE');
      },
      reconcileMessagesFn: async () => {
        reconcileCalls += 1;
        return makeReconcileResult({ reconciledCount: 1 });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');

    mock.emitConnectionState('connected', 'unavailable');
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');

    const retryCount = await subscriber.retryRecovery();
    assert.equal(retryCount, 1);
    assert.equal(reconcileCalls, 2);
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    subscriber.unsubscribe();
  });

  it('13. Catch-up sinyal yang tiba saat reconcile aktif selesai sebelum SUBSCRIBED dan kegagalan catch-up menghentikan di ERROR', async () => {
    for (const catchUpFails of [false, true]) {
      const mock = createMockEcho();
      const states: SubscriptionState[] = [];
      let calls = 0;
      let releaseFirst!: () => void;

      const subscriber = new BchatRealtimeSubscriber({
        roomUuid: ROOM_UUID,
        deviceUuid: DEVICE_UUID,
        currentUserId: 1603,
        workerRpc: stubWorkerRpc,
        fencing: FENCING,
        getEchoFn: () => mock.echo,
        verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
        onSubscriptionStatusChange: (s) => states.push(s),
        reconcileMessagesFn: async () => {
          calls += 1;
          if (calls === 1) return makeReconcileResult();
          if (calls === 2) {
            await new Promise<void>((r) => {
              releaseFirst = r;
            });
            return makeReconcileResult({ reconciledCount: 1, contiguousSequence: 6, highestSeenSequence: 6 });
          }
          if (catchUpFails) {
            return makeReconcileResult({
              hasErrors: true,
              error: 'Catch-up 503',
              errorCategory: 'TRANSIENT_ERROR',
              errorStatus: 503,
              errorCode: 'SERVICE_UNAVAILABLE',
            });
          }
          return makeReconcileResult({ reconciledCount: 2, contiguousSequence: 8, highestSeenSequence: 8 });
        },
      });

      subscriber.subscribe();
      mock.emitSubscribed();
      await flushAsync();

      mock.emitConnectionState('connected', 'unavailable');
      states.length = 0;

      // Reconnect mulai & menjalankan reconcile #2, sementara sinyal baru datang di tengah proses
      mock.emitConnectionState('unavailable', 'connected');
      mock.emitSubscribed();
      await flushAsync(2);

      // Saat pass #2 masih berlangsung, sinyal seq #8 memicu catch-up #3
      mock.emitSignal('.message.sent', {
        room_uuid: ROOM_UUID,
        server_sequence: 8,
        message_uuid: '44444444-4444-4444-8444-444444444444',
        sender_id: 99,
        created_at: '2026-12-22T02:00:00Z',
      });
      assert.equal(states.includes('SUBSCRIBED'), false);

      releaseFirst();
      await flushAsync(10);

      assert.equal(calls, 3);
      assert.equal(
        subscriber.getSubscriptionState(),
        catchUpFails ? 'ERROR' : 'SUBSCRIBED'
      );
      if (catchUpFails) {
        assert.equal(states.includes('SUBSCRIBED'), false);
      }
      subscriber.unsubscribe();
    }
  });

  it('14. Tanpa catch-up diperlukan saat reconnect, hanya ada 1 reconcile pada generasi reconnect (tanpa duplikasi)', async () => {
    const mock = createMockEcho();
    let reconcileCalls = 0;
    let releaseVerify!: (v: { valid: boolean }) => void;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: () =>
        new Promise((resolve) => {
          releaseVerify = resolve;
        }),
      reconcileMessagesFn: async () => {
        reconcileCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return makeReconcileResult({ reconciledCount: 1 });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync(6);
    assert.equal(reconcileCalls, 1);

    mock.emitConnectionState('connected', 'unavailable');
    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();
    // Reconcile dipicu pada generasi reconnect saat verify masih berjalan, tanpa pending signal tambahan
    const activeWait = subscriber.reconcileFromRest();
    releaseVerify({ valid: true });
    await activeWait;
    await flushAsync(8);

    assert.equal(reconcileCalls, 2);
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    subscriber.unsubscribe();
  });

  it('15. Reconnect pertama gagal (503) lalu reconnect kedua berhasil pada instance sama tanpa polusi lastReconcileFailure', async () => {
    const mock = createMockEcho();
    const errors: Error[] = [];
    let calls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
      onError: (e) => errors.push(e),
      reconcileMessagesFn: async () => {
        calls += 1;
        if (calls === 2) {
          return makeReconcileResult({
            hasErrors: true,
            error: 'Reconnect 1 503',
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

    // Reconnect #1 -> ERROR
    mock.emitConnectionState('connected', 'unavailable');
    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');
    assert.equal(errors.length, 1);

    // Reconnect #2 -> reset lastReconcileFailure -> SUBSCRIBED
    mock.emitConnectionState('connected', 'unavailable');
    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(errors.length, 1);
    subscriber.unsubscribe();
  });

  it('16. Stale response saat disconnect di tengah verifyAuthorityBeforeReconnect tidak mempromosikan ke SUBSCRIBED atau menimpa sesi baru', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    let verifyTurn = 0;
    let resolveStaleVerify!: (v: { valid: boolean }) => void;
    let resolveFreshVerify!: (v: { valid: boolean }) => void;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onSubscriptionStatusChange: (s) => states.push(s),
      verifyAuthorityBeforeReconnect: () => {
        verifyTurn += 1;
        if (verifyTurn === 1) {
          return new Promise((resolve) => {
            resolveStaleVerify = resolve;
          });
        }
        return new Promise((resolve) => {
          resolveFreshVerify = resolve;
        });
      },
      reconcileMessagesFn: async () => makeReconcileResult(),
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    // Reconnect lama mulai
    mock.emitConnectionState('connected', 'unavailable');
    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();
    assert.equal(subscriber.getSubscriptionState(), 'RECONNECTING');

    // Terputus lagi sebelum verify lama selesai
    mock.emitConnectionState('connected', 'unavailable');
    assert.equal(subscriber.getSubscriptionState(), 'DISCONNECTED');
    states.length = 0;

    // Resolve stale verify -> dilarang memicu SUBSCRIBED
    resolveStaleVerify({ valid: true });
    await flushAsync();
    assert.equal(states.includes('SUBSCRIBED'), false);
    assert.equal(subscriber.getSubscriptionState(), 'DISCONNECTED');

    // Reconnect baru selesai cleanly -> baru SUBSCRIBED
    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();
    await flushAsync(2);
    resolveFreshVerify({ valid: true });
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    subscriber.unsubscribe();
  });

  it('17. retryRecovery() mempertahankan isRecoveryRequired pada MLS_CRYPTO_ERROR & unsubscribe() berulang bersifat idempoten', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    let calls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      verifyAuthorityBeforeReconnect: async () => ({ valid: true }),
      onSubscriptionStatusChange: (s) => states.push(s),
      reconcileMessagesFn: async (params) => {
        calls += 1;
        if (calls === 1) return makeReconcileResult();
        if (calls === 2) {
          return makeReconcileResult({
            hasErrors: true,
            error: 'Transient 503',
            errorCategory: 'TRANSIENT_ERROR',
            errorStatus: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
          });
        }
        const detail: UnresolvedSequenceDetail = {
          server_sequence: 9,
          message_uuid: '55555555-5555-4555-8555-555555555555',
          errorCategory: 'MLS_CRYPTO_ERROR',
          error: 'Gagal dekripsi seq #9',
          requiresRecovery: true,
        };
        params.unresolvedSequences?.set(9, detail);
        return makeReconcileResult({
          highestSeenSequence: 9,
          hasErrors: true,
          failedSequence: 9,
          error: 'Gagal dekripsi seq #9',
          errorCategory: 'MLS_CRYPTO_ERROR',
          requiresRecovery: true,
          unresolvedSequences: [detail],
        });
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await flushAsync();

    mock.emitConnectionState('connected', 'unavailable');
    mock.emitSubscribed();
    await flushAsync();
    assert.equal(subscriber.getSubscriptionState(), 'ERROR');

    states.length = 0;
    await subscriber.retryRecovery();
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');
    assert.equal(subscriber.getIsRecoveryRequired(), true);
    assert.equal(subscriber.getLastFailedSequence(), 9);
    assert.deepEqual(states.filter((s) => s === 'SUBSCRIBED'), ['SUBSCRIBED']);

    states.length = 0;
    subscriber.unsubscribe();
    subscriber.unsubscribe();
    assert.deepEqual(states, ['UNSUBSCRIBED']);
  });
});

describe('SC-03-11 F-0310-03 — Handshake gate failure classification helpers', () => {
  it('BchatHandshakeCoordinatorError menyimpan originalError API dengan kode DEVICE_NOT_TRUSTED / DEVICE_NOT_ACTIVE', () => {
    const revokedApiErr = new BchatApiError(
      'Device tidak trusted',
      403,
      'DEVICE_NOT_TRUSTED'
    );
    const wrappedRevoked = new BchatHandshakeCoordinatorError(
      'Gagal membuat sesi baru',
      'CREATE_NEXT_SESSION_FAILED',
      revokedApiErr
    );
    assert.equal(wrappedRevoked.originalError, revokedApiErr);

    const extracted = extractGateInvalidatingFailure(wrappedRevoked.originalError);
    assert.ok(extracted);
    assert.equal(extracted.errorCode, 'DEVICE_NOT_TRUSTED');
    assert.equal(resolveRoomDiscoveryFailureDecision(extracted).gate, 'ERROR');

    const inactiveApiErr = new BchatApiError(
      'Device revoked',
      403,
      'DEVICE_NOT_ACTIVE'
    );
    const wrappedInactive = new BchatHandshakeCoordinatorError(
      'Gagal mengambil KeyPackage partner',
      'FETCH_PARTNER_KEY_PACKAGE_FAILED',
      inactiveApiErr
    );
    const extractedInactive = extractGateInvalidatingFailure(wrappedInactive.originalError);
    assert.ok(extractedInactive);
    assert.equal(extractedInactive.errorCode, 'DEVICE_NOT_ACTIVE');
    assert.equal(resolveRoomDiscoveryFailureDecision(extractedInactive).gate, 'ONBOARDING');
  });

  it('Error partner 404 KEY_PACKAGE_UNAVAILABLE di dalam FETCH_PARTNER_KEY_PACKAGE_FAILED dibedakan dari caller revocation', () => {
    const partnerMissingErr = new BchatApiError(
      'KeyPackage partner tidak tersedia',
      404,
      'KEY_PACKAGE_UNAVAILABLE'
    );
    const wrappedPartnerErr = new BchatHandshakeCoordinatorError(
      'Partner tidak memiliki KeyPackage aktif',
      'FETCH_PARTNER_KEY_PACKAGE_FAILED',
      partnerMissingErr
    );

    assert.equal(wrappedPartnerErr.errorCode, 'FETCH_PARTNER_KEY_PACKAGE_FAILED');
    assert.equal(wrappedPartnerErr.originalError, partnerMissingErr);
    assert.equal(isGateInvalidatingError({ errorCode: 'FETCH_PARTNER_KEY_PACKAGE_FAILED' }), false);
    assert.equal(extractGateInvalidatingFailure(new BchatApiError('Timeout', 503, 'SERVICE_UNAVAILABLE')), null);
  });
});
