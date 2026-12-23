import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { BchatApiError } from '../api/bchat-api-client';
import type { BchatWorkerClient } from '../bchat-poc-rpc';
import {
  BchatMessageSendError,
  reconcileInboundMessages,
  runOutboxFlushBatch,
} from './bchat-message-coordinator';
import { applyOutboxFailure, createOfflineOutboxEntry } from './bchat-offline-outbox';
import {
  BchatRealtimeSubscriber,
  extractGateInvalidatingFailure,
  type BchatRealtimeGateFailure,
  type SubscriptionState,
} from './bchat-realtime-listener';

const ROOM_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DEVICE_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FENCING = { ownerToken: 'tab_test', generation: '1' };

const stubWorkerRpc = {
  sendRequest: async () => ({}),
} as unknown as BchatWorkerClient;

function createMockEcho() {
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  let subscribedCb: (() => void) | null = null;
  let errorCb: ((err: any) => void) | null = null;
  const stateHandlers: Array<(states: { previous?: string; current?: string }) => void> = [];
  const leftChannels: string[] = [];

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
    leave(name: string) {
      leftChannels.push(name);
    },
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
    leftChannels,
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

describe('F-0308-01 live trust & device invalidation during CONNECTED session', () => {
  it('1. preserves DEVICE_NOT_TRUSTED / DEVICE_NOT_ACTIVE without retries or TRANSIENT_ERROR conversion', async () => {
    for (const errorCode of ['DEVICE_NOT_TRUSTED', 'DEVICE_NOT_ACTIVE'] as const) {
      let fetchAttempts = 0;
      const res = await reconcileInboundMessages({
        roomUuid: ROOM_UUID,
        deviceUuid: DEVICE_UUID,
        currentUserId: 1603,
        workerRpc: stubWorkerRpc,
        fencing: FENCING,
        fetchMessagesFn: async () => {
          fetchAttempts += 1;
          throw new BchatApiError(
            `Ditolak server (${errorCode}).`,
            403,
            errorCode
          );
        },
      });

      assert.equal(fetchAttempts, 1, `${errorCode} must not be retried as transient`);
      assert.equal(res.hasErrors, true);
      assert.equal(res.errorCategory, 'DEVICE_AUTH_ERROR');
      assert.notEqual(res.errorCategory, 'TRANSIENT_ERROR');
      assert.equal(res.errorStatus, 403);
      assert.equal(res.errorCode, errorCode);
    }
  });

  it('2. keeps ROOM_NOT_FOUND & ordinary FORBIDDEN distinct from trust revocation while still retrying transient 503', async () => {
    let notFoundAttempts = 0;
    const notFoundRes = await reconcileInboundMessages({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      fetchMessagesFn: async () => {
        notFoundAttempts += 1;
        throw new BchatApiError('Ruang tidak ditemukan.', 404, 'ROOM_NOT_FOUND');
      },
    });
    assert.equal(notFoundAttempts, 1);
    assert.equal(notFoundRes.errorCategory, 'CLIENT_REJECTED_ERROR');
    assert.equal(notFoundRes.errorCode, 'ROOM_NOT_FOUND');

    let forbiddenAttempts = 0;
    const forbiddenRes = await reconcileInboundMessages({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      fetchMessagesFn: async () => {
        forbiddenAttempts += 1;
        throw new BchatApiError('Bukan anggota room.', 403, 'FORBIDDEN');
      },
    });
    assert.equal(forbiddenAttempts, 1);
    assert.equal(forbiddenRes.errorCategory, 'CLIENT_REJECTED_ERROR');
    assert.equal(forbiddenRes.errorCode, 'FORBIDDEN');

    let transientAttempts = 0;
    const transientRes = await reconcileInboundMessages({
      roomUuid: ROOM_UUID,
      deviceUuid: DEVICE_UUID,
      currentUserId: 1603,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      fetchMessagesFn: async () => {
        transientAttempts += 1;
        throw new BchatApiError('Server sibuk.', 503, 'SERVICE_UNAVAILABLE');
      },
    });
    assert.equal(transientAttempts, 3);
    assert.equal(transientRes.errorCategory, 'TRANSIENT_ERROR');
  });

  it('3. propagates DEVICE_NOT_TRUSTED from BchatRealtimeSubscriber reconcileFromRest once, unsubscribes, and ignores subsequent calls', async () => {
    const mock = createMockEcho();
    const states: SubscriptionState[] = [];
    const invalidations: BchatRealtimeGateFailure[] = [];
    const receivedErrors: any[] = [];
    let reconcileCalls = 0;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      currentUserId: 1603,
      deviceUuid: DEVICE_UUID,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onSubscriptionStatusChange: (s) => states.push(s),
      onError: (e) => receivedErrors.push(e),
      onGateInvalidated: (f) => invalidations.push(f),
      reconcileMessagesFn: async () => {
        reconcileCalls += 1;
        return {
          reconciledCount: 0,
          latestSequence: 0,
          contiguousSequence: 0,
          highestSeenSequence: 0,
          hasErrors: true,
          errorCategory: 'DEVICE_AUTH_ERROR',
          errorStatus: 403,
          errorCode: 'DEVICE_NOT_TRUSTED',
          error: 'Perangkat tidak lagi dipercaya.',
          unresolvedSequences: [],
          resolvedSequences: [],
          processedItems: [],
        };
      },
    });

    subscriber.subscribe();
    mock.emitSubscribed();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(reconcileCalls, 1);
    assert.equal(invalidations.length, 1);
    assert.equal(invalidations[0].errorCode, 'DEVICE_NOT_TRUSTED');
    assert.equal(invalidations[0].status, 403);
    assert.equal(subscriber.getSubscriptionState(), 'UNSUBSCRIBED');
    assert.ok(mock.leftChannels.includes(`bchat.rooms.${ROOM_UUID}`));
    assert.equal(receivedErrors[0]?.errorCode, 'DEVICE_NOT_TRUSTED');

    // Subsequent reconcile / retryRecovery / WS signals / reconnect must be no-ops
    await subscriber.reconcileFromRest();
    await subscriber.retryRecovery();
    subscriber.reconnect();
    mock.emitSignal('.message.sent', {
      room_uuid: ROOM_UUID,
      server_sequence: 5,
      message_uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      sender_id: 99,
      created_at: '2026-12-22T01:00:00Z',
    });
    assert.equal(reconcileCalls, 1);
    assert.equal(invalidations.length, 1);
    assert.ok(states.includes('UNSUBSCRIBED'));
  });

  it('4. does NOT treat ordinary channel.error() or ROOM_NOT_FOUND as trust revocation, but catches explicit device revocation in channel.error()', async () => {
    const mock = createMockEcho();
    const invalidations: BchatRealtimeGateFailure[] = [];
    const errors: Error[] = [];

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      currentUserId: 1603,
      deviceUuid: DEVICE_UUID,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onError: (e) => errors.push(e),
      onGateInvalidated: (f) => invalidations.push(f),
      reconcileMessagesFn: async () => ({
        reconciledCount: 0,
        latestSequence: 0,
        contiguousSequence: 0,
        highestSeenSequence: 0,
        hasErrors: true,
        errorCategory: 'CLIENT_REJECTED_ERROR',
        errorStatus: 404,
        errorCode: 'ROOM_NOT_FOUND',
        error: 'Room tidak ditemukan.',
        unresolvedSequences: [],
        resolvedSequences: [],
        processedItems: [],
      }),
    });

    subscriber.subscribe();
    mock.emitChannelError({ message: 'Socket timeout' });
    mock.emitChannelError({ response: { status: 403, data: { error_code: 'FORBIDDEN', message: 'Akses room ditolak' } } });
    await subscriber.reconcileFromRest();

    assert.equal(invalidations.length, 0);
    assert.equal(errors.length, 3);
    assert.equal(extractGateInvalidatingFailure({ status: 404, errorCode: 'ROOM_NOT_FOUND' }), null);

    // Explicit DEVICE_NOT_ACTIVE from channel.error must invalidate & unsubscribe
    mock.emitChannelError({
      response: {
        status: 403,
        data: { error_code: 'DEVICE_NOT_ACTIVE', message: 'Perangkat dicabut.' },
      },
    });
    assert.equal(invalidations.length, 1);
    assert.equal(invalidations[0].errorCode, 'DEVICE_NOT_ACTIVE');
    assert.equal(subscriber.getSubscriptionState(), 'UNSUBSCRIBED');
  });

  it('5. blocks reconnect from restoring SUBSCRIBED without authority verification', async () => {
    const mock = createMockEcho();
    const stateHistory: SubscriptionState[] = [];
    const invalidations: BchatRealtimeGateFailure[] = [];
    let verifyResolve!: (val: { valid: boolean; shouldInvalidateGate?: boolean; failure?: BchatRealtimeGateFailure }) => void;

    const subscriber = new BchatRealtimeSubscriber({
      roomUuid: ROOM_UUID,
      currentUserId: 1603,
      deviceUuid: DEVICE_UUID,
      workerRpc: stubWorkerRpc,
      fencing: FENCING,
      getEchoFn: () => mock.echo,
      onSubscriptionStatusChange: (s) => stateHistory.push(s),
      onGateInvalidated: (f) => invalidations.push(f),
      reconcileMessagesFn: async () => ({
        reconciledCount: 0,
        latestSequence: 0,
        contiguousSequence: 0,
        highestSeenSequence: 0,
        hasErrors: false,
        unresolvedSequences: [],
        resolvedSequences: [],
        processedItems: [],
      }),
      verifyAuthorityBeforeReconnect: () =>
        new Promise((resolve) => {
          verifyResolve = resolve;
        }),
    });

    // Initial subscribe succeeds cleanly
    subscriber.subscribe();
    mock.emitSubscribed();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(subscriber.getSubscriptionState(), 'SUBSCRIBED');

    // Transport drops and reconnects
    mock.emitConnectionState('connected', 'unavailable');
    assert.equal(subscriber.getSubscriptionState(), 'DISCONNECTED');

    stateHistory.length = 0;
    mock.emitConnectionState('unavailable', 'connected');
    mock.emitSubscribed();

    // Must remain RECONNECTING while verification is pending (never blindly SUBSCRIBED)
    assert.equal(subscriber.getSubscriptionState(), 'RECONNECTING');
    assert.equal(stateHistory.includes('SUBSCRIBED'), false);

    // Verification fails with DEVICE_NOT_TRUSTED -> invalidate & UNSUBSCRIBED
    verifyResolve({
      valid: false,
      shouldInvalidateGate: true,
      failure: {
        status: 403,
        errorCode: 'DEVICE_NOT_TRUSTED',
        message: 'Trust dicabut saat offline.',
      },
    });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(invalidations.length, 1);
    assert.equal(invalidations[0].errorCode, 'DEVICE_NOT_TRUSTED');
    assert.equal(subscriber.getSubscriptionState(), 'UNSUBSCRIBED');
    assert.equal(stateHistory.includes('SUBSCRIBED'), false);
  });

  it('6. stops offline outbox batch immediately on DEVICE_NOT_TRUSTED / DEVICE_NOT_ACTIVE without deleting ciphertext or attempting next items', async () => {
    const item1 = createOfflineOutboxEntry({
      userId: 1603,
      deviceUuid: DEVICE_UUID,
      roomUuid: ROOM_UUID,
      text: 'Pesan pertama penting',
    });
    const item2 = createOfflineOutboxEntry({
      userId: 1603,
      deviceUuid: DEVICE_UUID,
      roomUuid: ROOM_UUID,
      text: 'Pesan kedua menunggu',
    });

    let sendCalls = 0;
    let invalidatedError: unknown = null;

    const result = await runOutboxFlushBatch({
      queue: [item1, item2],
      sendItem: async () => {
        sendCalls += 1;
        throw new BchatMessageSendError(
          'Perangkat tidak tepercaya.',
          403,
          'DEVICE_NOT_TRUSTED'
        );
      },
      onItemFailed: (q, failedItem, err: any) =>
        applyOutboxFailure(q, failedItem.clientMessageUuid, err.message),
      onGateInvalidated: (err) => {
        invalidatedError = err;
      },
    });

    assert.equal(sendCalls, 1, 'Must NOT attempt second outbox item after trust invalidation');
    assert.equal(result.abortedByGateInvalidation, true);
    assert.equal(result.sentCount, 0);
    assert.ok(invalidatedError);
    assert.equal(result.queue.length, 2, 'Ciphertext/outbox items must be preserved');
    assert.equal(result.queue[0].text, 'Pesan pertama penting');
    assert.equal(result.queue[1].status, 'QUEUED');

    // Ordinary ROOM_NOT_FOUND does NOT abort as trust revocation and allows next queued item attempt
    let nonRevocationCalls = 0;
    let nonRevocationInvalidations = 0;
    const ordinaryResult = await runOutboxFlushBatch({
      queue: [item1, item2],
      sendItem: async () => {
        nonRevocationCalls += 1;
        throw new BchatMessageSendError('Room tidak ditemukan.', 404, 'ROOM_NOT_FOUND');
      },
      onItemFailed: (q, failedItem, err: any) =>
        applyOutboxFailure(q, failedItem.clientMessageUuid, err.message),
      onGateInvalidated: () => {
        nonRevocationInvalidations += 1;
      },
    });

    assert.equal(nonRevocationCalls, 2);
    assert.equal(nonRevocationInvalidations, 0);
    assert.equal(ordinaryResult.abortedByGateInvalidation, false);
  });
});

