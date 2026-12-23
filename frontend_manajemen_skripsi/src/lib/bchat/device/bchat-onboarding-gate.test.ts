import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateKeyPackageGateProof,
  isGateInvalidatingError,
  resolveEmbeddedGateState,
  resolveInitialGateState,
  resolveOnDeviceReadyDecision,
  resolveOnPairingApprovedDecision,
  resolveParentEmbeddedInvalidation,
  resolveRoomDiscoveryFailureDecision,
  runGuardedRoomDiscovery,
  runInitialGateCheckFlow,
  runVerifiedInboxRefresh,
} from './bchat-onboarding-gate';
import type {
  DeviceKeyPackageReconciliationSummary,
  ReconciledKeyPackageItem,
} from '../keypackage/bchat-keypackage-service';

function makeReconciledItem(
  overrides: Partial<ReconciledKeyPackageItem> = {}
): ReconciledKeyPackageItem {
  return {
    keyPackageHash: 'a'.repeat(64),
    classification: 'published',
    privateKeyReady: true,
    localStatus: 'pending',
    localPublicationStatus: 'published',
    serverMatched: true,
    serverIsConsumed: false,
    serverCreatedAt: '2026-12-20T02:32:48Z',
    ...overrides,
  };
}

function makeReconciliationSummary(
  deviceUuid: string,
  overrides: Partial<DeviceKeyPackageReconciliationSummary> = {}
): DeviceKeyPackageReconciliationSummary {
  return {
    deviceUuid,
    serverReachable: true,
    serverDeviceStatus: 'ACTIVE',
    serverIsTrusted: true,
    serverCounts: {
      totalCount: 1,
      activeCount: 1,
      consumedCount: 0,
    },
    items: [makeReconciledItem()],
    readyActiveCount: 1,
    hasUnresolvedUnknown: false,
    localOnlyPendingCount: 0,
    ...overrides,
  };
}

describe('bchat-onboarding-gate (Stage C)', () => {
  const legacyDeviceUuid = 'b47ea5d8-0000-4000-8000-000000001247';
  const newDeviceUuid = 'ee5b7367-496e-4171-a622-0bfbd2956f5e';

  describe('resolveInitialGateState', () => {
    it('1. passes when ACTIVE, trusted, and local-server KeyPackages match', () => {
      const decision = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid.toUpperCase(),
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: ' Active ', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(legacyDeviceUuid),
      });

      assert.equal(decision.gate, 'PASSED');
      assert.equal(decision.deviceUuid, legacyDeviceUuid);
      assert.equal(decision.canLoadRoomsMetadata, true);
      assert.equal(decision.errorMessage, null);
    });

    it('2. routes ACTIVE + trusted with 0 active KeyPackages cleanly to KEY_PACKAGE_REQUIRED', () => {
      const freshZeroSummary = makeReconciliationSummary(newDeviceUuid, {
        serverCounts: { totalCount: 0, activeCount: 0, consumedCount: 0 },
        items: [],
        readyActiveCount: 0,
      });

      const decisionFresh = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: newDeviceUuid,
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: freshZeroSummary,
      });

      assert.equal(decisionFresh.gate, 'KEY_PACKAGE_REQUIRED');
      assert.equal(decisionFresh.deviceUuid, newDeviceUuid);
      assert.equal(decisionFresh.canLoadRoomsMetadata, false);
      assert.equal(decisionFresh.errorMessage, null);

      const consumedOnlySummary = makeReconciliationSummary(newDeviceUuid, {
        serverCounts: { totalCount: 2, activeCount: 0, consumedCount: 2 },
        items: [
          makeReconciledItem({
            classification: 'consumed',
            privateKeyReady: true,
            localStatus: 'consumed',
            serverIsConsumed: true,
          }),
        ],
        readyActiveCount: 0,
      });

      const decisionReplenish = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: newDeviceUuid,
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: consumedOnlySummary,
      });

      assert.equal(decisionReplenish.gate, 'KEY_PACKAGE_REQUIRED');
      assert.equal(decisionReplenish.canLoadRoomsMetadata, false);
    });

    it('3. fails closed to ERROR when local KeyPackage is corrupt, privateKeyReady=false, or IDB unavailable', () => {
      const corruptLocal = makeReconciliationSummary(legacyDeviceUuid, {
        serverCounts: { totalCount: 1, activeCount: 1, consumedCount: 0 },
        items: [
          makeReconciledItem({
            classification: 'local_key_missing',
            privateKeyReady: false,
            reason: 'DECRYPTION_FAILED',
          }),
        ],
        readyActiveCount: 0,
      });

      const corruptDecision = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: corruptLocal,
      });
      assert.equal(corruptDecision.gate, 'ERROR');
      assert.notEqual(corruptDecision.gate, 'KEY_PACKAGE_REQUIRED');
      assert.equal(corruptDecision.canLoadRoomsMetadata, false);

      const idbUnavailableDecision = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: false,
        keyPackageReconciliationError: 'IndexedDB blocked',
      });
      assert.equal(idbUnavailableDecision.gate, 'ERROR');
      assert.equal(idbUnavailableDecision.canLoadRoomsMetadata, false);
    });

    it('4. fails closed to ERROR when backend status or KeyPackage endpoint is unavailable', () => {
      const decisionBackendDown = resolveInitialGateState({
        backendAvailable: false,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [],
      });
      assert.equal(decisionBackendDown.gate, 'ERROR');
      assert.equal(decisionBackendDown.canLoadRoomsMetadata, false);
      assert.ok(decisionBackendDown.errorMessage);

      const decisionKpDown = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(legacyDeviceUuid, {
          serverReachable: false,
          serverCounts: null,
          readyActiveCount: 0,
          hasUnresolvedUnknown: true,
          error: { message: 'Service Unavailable', status: 503 },
        }),
      });
      assert.equal(decisionKpDown.gate, 'ERROR');
      assert.equal(decisionKpDown.canLoadRoomsMetadata, false);
    });

    it('5. never passes when device is missing, REVOKED, or non-ACTIVE', () => {
      const decisionNoLocal = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: null,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
      });
      assert.equal(decisionNoLocal.gate, 'ONBOARDING');
      assert.equal(decisionNoLocal.canLoadRoomsMetadata, false);

      const decisionRevoked = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: newDeviceUuid,
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'REVOKED', is_trusted: true },
        ],
      });
      assert.equal(decisionRevoked.gate, 'ONBOARDING');
      assert.equal(decisionRevoked.canLoadRoomsMetadata, false);

      const decisionEmptyStatus = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [{ device_uuid: legacyDeviceUuid, status: '   ', is_trusted: true }],
      });
      assert.notEqual(decisionEmptyStatus.gate, 'PASSED');
      assert.equal(decisionEmptyStatus.canLoadRoomsMetadata, false);
    });

    it('6. routes untrusted device or 403 DEVICE_NOT_TRUSTED from KeyPackage endpoint to PAIRING', () => {
      const decisionUntrusted = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: newDeviceUuid,
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: false },
        ],
      });
      assert.equal(decisionUntrusted.gate, 'PAIRING');
      assert.equal(decisionUntrusted.deviceUuid, newDeviceUuid);
      assert.equal(decisionUntrusted.canLoadRoomsMetadata, false);

      const decisionTrustChanged = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: newDeviceUuid,
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(newDeviceUuid, {
          serverReachable: false,
          serverCounts: null,
          error: {
            message: 'Perangkat belum berstatus tepercaya.',
            status: 403,
            errorCode: 'DEVICE_NOT_TRUSTED',
          },
        }),
      });
      assert.equal(decisionTrustChanged.gate, 'PAIRING');
      assert.equal(decisionTrustChanged.canLoadRoomsMetadata, false);
    });

    it('7. fails closed to ERROR (not KEY_PACKAGE_REQUIRED) when server has active KeyPackages that do not match local private keys', () => {
      const emptyLocalIdbWithServerKp = makeReconciliationSummary(newDeviceUuid, {
        serverCounts: { totalCount: 3, activeCount: 3, consumedCount: 0 },
        items: [],
        readyActiveCount: 0,
      });

      const decision = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: newDeviceUuid,
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: emptyLocalIdbWithServerKp,
      });

      assert.equal(decision.gate, 'ERROR');
      assert.notEqual(decision.gate, 'KEY_PACKAGE_REQUIRED');
      assert.equal(decision.canLoadRoomsMetadata, false);
    });

    it('8. fails closed to ERROR on partial/failed multi-batch reconciliation or omitted summary', () => {
      const partialBatch = makeReconciliationSummary(legacyDeviceUuid, {
        serverReachable: false,
        serverCounts: null,
        items: [makeReconciledItem()],
        readyActiveCount: 1,
        hasUnresolvedUnknown: true,
        error: {
          message: 'Batch kedua gagal.',
          status: 502,
          errorCode: 'MALFORMED_SERVER_RESPONSE',
        },
      });

      const partialDecision = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: partialBatch,
      });
      assert.equal(partialDecision.gate, 'ERROR');
      assert.equal(partialDecision.canLoadRoomsMetadata, false);

      const omittedDecision = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
      });
      assert.equal(omittedDecision.gate, 'ERROR');
      assert.equal(omittedDecision.canLoadRoomsMetadata, false);
    });

    it('9. fails closed to ERROR when unresolved unknown or server-missing previously published record exists', () => {
      const withUnknown = makeReconciliationSummary(legacyDeviceUuid, {
        readyActiveCount: 1,
        hasUnresolvedUnknown: true,
        items: [
          makeReconciledItem(),
          makeReconciledItem({
            keyPackageHash: 'b'.repeat(64),
            classification: 'unknown',
            reason: 'UNRESOLVED_PUBLICATION_STATE',
          }),
        ],
      });

      const decisionUnknown = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: withUnknown,
      });
      assert.equal(decisionUnknown.gate, 'ERROR');
      assert.equal(decisionUnknown.canLoadRoomsMetadata, false);

      const publishedButMissingOnServer = makeReconciliationSummary(legacyDeviceUuid, {
        serverCounts: { totalCount: 0, activeCount: 0, consumedCount: 0 },
        readyActiveCount: 0,
        items: [
          makeReconciledItem({
            classification: 'missing',
            serverMatched: false,
            serverIsConsumed: null,
            reason: 'HASH_NOT_FOUND_ON_SERVER',
          }),
        ],
      });

      const decisionMissing = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: publishedButMissingOnServer,
      });
      assert.equal(decisionMissing.gate, 'ERROR');
      assert.equal(decisionMissing.canLoadRoomsMetadata, false);
    });

    it('10. fails closed to ERROR on count, deviceUuid, or trust/status metadata mismatch', () => {
      const mismatchedUuid = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: newDeviceUuid,
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(legacyDeviceUuid),
      });
      assert.equal(mismatchedUuid.gate, 'ERROR');

      const badCounts = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(legacyDeviceUuid, {
          serverCounts: { totalCount: 5, activeCount: 1, consumedCount: 1 },
        }),
      });
      assert.equal(badCounts.gate, 'ERROR');

      const readyGreaterThanActive = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(legacyDeviceUuid, {
          serverCounts: { totalCount: 1, activeCount: 1, consumedCount: 0 },
          readyActiveCount: 2,
        }),
      });
      assert.equal(readyGreaterThanActive.gate, 'ERROR');

      const untrustedMismatch = resolveInitialGateState({
        backendAvailable: true,
        localDeviceUuid: legacyDeviceUuid,
        activeDevices: [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(legacyDeviceUuid, {
          serverIsTrusted: false,
        }),
      });
      assert.equal(untrustedMismatch.gate, 'ERROR');
      assert.equal(untrustedMismatch.canLoadRoomsMetadata, false);
    });
  });

  describe('room discovery guard, embedded gate & stale handling', () => {
    it('11. blocks fetchRooms on every non-PASSED gate state', async () => {
      let fetchCalls = 0;
      const gates = ['CHECKING', 'ONBOARDING', 'PAIRING', 'KEY_PACKAGE_REQUIRED', 'ERROR'] as const;

      for (const g of gates) {
        const res = await runGuardedRoomDiscovery({
          gateDecision: {
            gate: g,
            deviceUuid: g === 'PAIRING' || g === 'KEY_PACKAGE_REQUIRED' ? newDeviceUuid : null,
            canLoadRoomsMetadata: false,
            errorMessage: null,
          },
          fetchRooms: async () => {
            fetchCalls += 1;
            return [];
          },
        });
        assert.equal(res.status, 'FAILED');
      }

      assert.equal(fetchCalls, 0);

      // Even if a caller somehow constructs PASSED with missing deviceUuid or canLoadRoomsMetadata=false
      const forged = await runGuardedRoomDiscovery({
        gateDecision: {
          gate: 'PASSED',
          deviceUuid: newDeviceUuid,
          canLoadRoomsMetadata: false,
          errorMessage: null,
        },
        fetchRooms: async () => {
          fetchCalls += 1;
          return [];
        },
      });
      assert.equal(forged.status, 'FAILED');
      assert.equal(fetchCalls, 0);
    });

    it('12. embedded ProposalChat cannot bypass parent Inbox gate', () => {
      const noParentUuid = resolveEmbeddedGateState({
        embeddedInInbox: true,
        preloadedDeviceUuid: null,
      });
      assert.notEqual(noParentUuid.gate, 'PASSED');
      assert.equal(noParentUuid.canLoadRoomsMetadata, false);
      assert.equal(noParentUuid.deviceUuid, null);

      const blankParentUuid = resolveEmbeddedGateState({
        embeddedInInbox: true,
        preloadedDeviceUuid: '   ',
      });
      assert.notEqual(blankParentUuid.gate, 'PASSED');
      assert.equal(blankParentUuid.canLoadRoomsMetadata, false);

      const validParentUuid = resolveEmbeddedGateState({
        embeddedInInbox: true,
        preloadedDeviceUuid: legacyDeviceUuid,
      });
      assert.equal(validParentUuid.gate, 'PASSED');
      assert.equal(validParentUuid.canLoadRoomsMetadata, true);
      assert.equal(validParentUuid.deviceUuid, legacyDeviceUuid);
    });

    it('13. cancels stale gate verification and stale fetchRooms results without invoking room discovery', async () => {
      let staleFlag = false;
      let fetchCalled = false;

      const decision = await runInitialGateCheckFlow({
        getActiveDevices: async () => [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        resolveLocalDeviceUuid: async () => legacyDeviceUuid,
        reconcileKeyPackages: async (devUuid) => {
          staleFlag = true;
          return makeReconciliationSummary(devUuid);
        },
        isStale: () => staleFlag,
      });
      assert.equal(decision, null);

      let fetchStale = false;
      const roomRes = await runGuardedRoomDiscovery({
        gateDecision: {
          gate: 'PASSED',
          deviceUuid: legacyDeviceUuid,
          canLoadRoomsMetadata: true,
          errorMessage: null,
        },
        fetchRooms: async () => {
          fetchCalled = true;
          fetchStale = true;
          return ['room'];
        },
        isStale: () => fetchStale,
      });
      assert.equal(fetchCalled, true);
      assert.equal(roomRes.status, 'STALE');
    });

    it('14. maps KEY_PACKAGE_UNAVAILABLE / NO_KEY_PACKAGE_AVAILABLE / trust & device rejections fail-closed (never KEY_PACKAGE_REQUIRED)', async () => {
      const kpUnavailableDecision = resolveRoomDiscoveryFailureDecision({
        status: 404,
        errorCode: 'KEY_PACKAGE_UNAVAILABLE',
        message: 'KeyPackage partner tidak tersedia.',
      });
      assert.equal(kpUnavailableDecision.gate, 'ERROR');
      assert.notEqual(kpUnavailableDecision.gate, 'KEY_PACKAGE_REQUIRED');
      assert.equal(kpUnavailableDecision.deviceUuid, null);
      assert.equal(kpUnavailableDecision.canLoadRoomsMetadata, false);

      const noKpDecision = resolveRoomDiscoveryFailureDecision({
        status: 404,
        errorCode: 'NO_KEY_PACKAGE_AVAILABLE',
        message: 'Tidak ada KeyPackage aktif.',
      });
      assert.equal(noKpDecision.gate, 'ERROR');
      assert.notEqual(noKpDecision.gate, 'KEY_PACKAGE_REQUIRED');
      assert.equal(noKpDecision.canLoadRoomsMetadata, false);

      const trustRevokedRes = await runGuardedRoomDiscovery({
        gateDecision: {
          gate: 'PASSED',
          deviceUuid: newDeviceUuid,
          canLoadRoomsMetadata: true,
          errorMessage: null,
        },
        fetchRooms: async () => {
          throw {
            status: 403,
            errorCode: 'DEVICE_NOT_TRUSTED',
            message: 'Perangkat belum berstatus tepercaya.',
          };
        },
      });
      assert.equal(trustRevokedRes.status, 'FAILED');
      if (trustRevokedRes.status === 'FAILED') {
        assert.notEqual(trustRevokedRes.failureDecision.gate, 'PASSED');
        assert.equal(trustRevokedRes.failureDecision.gate, 'ERROR');
        assert.equal(trustRevokedRes.failureDecision.canLoadRoomsMetadata, false);
      }

      const deviceRevokedDecision = resolveRoomDiscoveryFailureDecision({
        status: 403,
        errorCode: 'DEVICE_NOT_ACTIVE',
        message: 'Perangkat REVOKED.',
      });
      assert.equal(deviceRevokedDecision.gate, 'ONBOARDING');
      assert.equal(deviceRevokedDecision.canLoadRoomsMetadata, false);

      const missingHeaderDecision = resolveRoomDiscoveryFailureDecision({
        status: 403,
        errorCode: 'DEVICE_UUID_REQUIRED',
      });
      assert.equal(missingHeaderDecision.gate, 'ONBOARDING');
      assert.equal(missingHeaderDecision.canLoadRoomsMetadata, false);

      const ambiguousError = resolveRoomDiscoveryFailureDecision({
        status: 500,
        errorCode: 'INTERNAL_SERVER_ERROR',
      });
      assert.equal(ambiguousError.gate, 'ERROR');
      assert.equal(ambiguousError.canLoadRoomsMetadata, false);
    });
  });

  describe('resolveOnDeviceReadyDecision & loop prevention', () => {
    it('15. enforces reconciliation & prevents infinite pairing/KeyPackage loops', () => {
      const readyOk = resolveOnDeviceReadyDecision({
        backendAvailable: true,
        readyDeviceUuid: newDeviceUuid,
        meta: { isTrusted: true, keyPackageReady: true, source: 'keypackage_published' },
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(newDeviceUuid),
      });
      assert.equal(readyOk.gate, 'PASSED');
      assert.equal(readyOk.canLoadRoomsMetadata, true);

      const missingKeyPackageLoop = resolveOnDeviceReadyDecision({
        backendAvailable: true,
        readyDeviceUuid: newDeviceUuid,
        meta: { isTrusted: true, keyPackageReady: true, source: 'keypackage_published' },
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(newDeviceUuid, {
          serverCounts: { totalCount: 0, activeCount: 0, consumedCount: 0 },
          items: [],
          readyActiveCount: 0,
        }),
        keyPackageLoopCount: 0,
      });
      assert.equal(missingKeyPackageLoop.gate, 'KEY_PACKAGE_REQUIRED');
      assert.equal(missingKeyPackageLoop.shouldIncrementKeyPackageLoop, true);
      assert.equal(missingKeyPackageLoop.canLoadRoomsMetadata, false);

      const exceededKpLoop = resolveOnDeviceReadyDecision({
        backendAvailable: true,
        readyDeviceUuid: newDeviceUuid,
        meta: { isTrusted: true, keyPackageReady: true, source: 'keypackage_published' },
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        localStorageAvailable: true,
        keyPackageReconciliation: makeReconciliationSummary(newDeviceUuid, {
          serverCounts: { totalCount: 0, activeCount: 0, consumedCount: 0 },
          items: [],
          readyActiveCount: 0,
        }),
        keyPackageLoopCount: 2,
        maxKeyPackageLoops: 2,
      });
      assert.equal(exceededKpLoop.gate, 'ERROR');
      assert.equal(exceededKpLoop.shouldIncrementKeyPackageLoop, false);
      assert.equal(exceededKpLoop.canLoadRoomsMetadata, false);

      const exceededPairingLoop = resolveOnDeviceReadyDecision({
        backendAvailable: true,
        readyDeviceUuid: newDeviceUuid,
        meta: { isTrusted: false, keyPackageReady: false, source: 'existing_active' },
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: false },
        ],
        pairingLoopCount: 2,
        maxPairingLoops: 2,
      });
      assert.equal(exceededPairingLoop.gate, 'ERROR');
      assert.equal(exceededPairingLoop.canLoadRoomsMetadata, false);

      const duplicateIgnored = resolveOnDeviceReadyDecision({
        backendAvailable: true,
        readyDeviceUuid: newDeviceUuid.toUpperCase(),
        meta: { isTrusted: true, keyPackageReady: true, source: 'keypackage_published' },
        activeDevices: [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        alreadyProcessedDeviceUuid: newDeviceUuid,
      });
      assert.equal(duplicateIgnored.ignored, true);
      assert.equal(duplicateIgnored.canLoadRoomsMetadata, false);
    });

    it('routes pairing approval strictly to KEY_PACKAGE_REQUIRED (never PASSED) and bounds approvals', () => {
      const approved = resolveOnPairingApprovedDecision({
        deviceUuid: newDeviceUuid,
        pairingApprovedCount: 0,
      });
      assert.equal(approved.gate, 'KEY_PACKAGE_REQUIRED');
      assert.equal(approved.canLoadRoomsMetadata, false);
      assert.equal(approved.shouldPublishKeyPackageViaOnboarding, true);

      const exceeded = resolveOnPairingApprovedDecision({
        deviceUuid: newDeviceUuid,
        pairingApprovedCount: 2,
        maxPairingApprovals: 2,
      });
      assert.equal(exceeded.gate, 'ERROR');
      assert.equal(exceeded.canLoadRoomsMetadata, false);
      assert.equal(exceeded.shouldPublishKeyPackageViaOnboarding, false);
    });
  });

  describe('SC-03-06 remediation helpers (F-0305-01, 02, 04, 05)', () => {
    it('distinguishes gate-invalidating errors from ordinary room-detail errors & enforces parent invalidation guards', () => {
      assert.equal(isGateInvalidatingError({ errorCode: 'DEVICE_NOT_TRUSTED' }), true);
      assert.equal(isGateInvalidatingError({ errorCode: 'DEVICE_NOT_ACTIVE' }), true);
      assert.equal(isGateInvalidatingError({ errorCode: 'KEY_PACKAGE_UNAVAILABLE' }), true);
      assert.equal(isGateInvalidatingError({ errorCode: 'NO_KEY_PACKAGE_AVAILABLE' }), true);

      // Ordinary room detail errors must NOT revoke device trust or invalidate parent gate
      assert.equal(isGateInvalidatingError({ status: 404, errorCode: 'ROOM_NOT_FOUND' }), false);
      assert.equal(isGateInvalidatingError({ status: 403, errorCode: 'FORBIDDEN' }), false);
      assert.equal(isGateInvalidatingError({ status: 422, errorCode: 'INVALID_ROOM_MEMBERSHIP' }), false);
      assert.equal(isGateInvalidatingError({ status: 500, errorCode: 'INTERNAL_SERVER_ERROR' }), false);

      // Valid child invalidation clears parent preloaded state & leaves PASSED
      const applied = resolveParentEmbeddedInvalidation({
        isParentMounted: true,
        isVerifyingReady: false,
        currentParentGate: 'PASSED',
        currentParentDeviceUuid: legacyDeviceUuid,
        invalidatedFromDeviceUuid: legacyDeviceUuid.toUpperCase(),
        failureDecision: resolveRoomDiscoveryFailureDecision({
          status: 403,
          errorCode: 'DEVICE_NOT_TRUSTED',
        }),
      });
      assert.equal(applied.applied, true);
      if (applied.applied) {
        assert.equal(applied.nextGate, 'ERROR');
        assert.equal(applied.nextDeviceUuid, null);
        assert.equal(applied.clearPreloadedRooms, true);
        assert.equal(applied.clearSelectedRoom, true);
      }

      // Stale device callback cannot invalidate a newer active device session
      const staleDevice = resolveParentEmbeddedInvalidation({
        isParentMounted: true,
        isVerifyingReady: false,
        currentParentGate: 'PASSED',
        currentParentDeviceUuid: newDeviceUuid,
        invalidatedFromDeviceUuid: legacyDeviceUuid,
        failureDecision: resolveRoomDiscoveryFailureDecision({
          status: 403,
          errorCode: 'DEVICE_NOT_ACTIVE',
        }),
      });
      assert.deepEqual(staleDevice, { applied: false, reason: 'STALE_DEVICE' });

      // Unmounted parent ignores late callback
      const unmounted = resolveParentEmbeddedInvalidation({
        isParentMounted: false,
        isVerifyingReady: false,
        currentParentGate: 'PASSED',
        currentParentDeviceUuid: legacyDeviceUuid,
        invalidatedFromDeviceUuid: legacyDeviceUuid,
        failureDecision: resolveRoomDiscoveryFailureDecision({
          status: 403,
          errorCode: 'DEVICE_NOT_TRUSTED',
        }),
      });
      assert.deepEqual(unmounted, { applied: false, reason: 'UNMOUNTED' });
    });

    it('re-verifies readiness before fetchRooms during refresh & cancels stale/failed refresh without calling fetchRooms', async () => {
      let callSequence: string[] = [];

      // 1. Healthy refresh checks status & keypackages BEFORE fetchRooms
      const okRefresh = await runVerifiedInboxRefresh({
        getActiveDevices: async () => {
          callSequence.push('status');
          return [{ device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true }];
        },
        resolveLocalDeviceUuid: async (uuids) => {
          callSequence.push(`local:${uuids.length}`);
          return legacyDeviceUuid;
        },
        reconcileKeyPackages: async (devUuid) => {
          callSequence.push('reconcile');
          return makeReconciliationSummary(devUuid);
        },
        fetchRooms: async (devUuid) => {
          callSequence.push(`fetchRooms:${devUuid}`);
          return ['room-1'];
        },
      });
      assert.equal(okRefresh.status, 'OK');
      assert.deepEqual(callSequence, [
        'status',
        'local:1',
        'reconcile',
        `fetchRooms:${legacyDeviceUuid}`,
      ]);

      // 2. Failed gate during refresh (e.g. KeyPackage consumed -> activeCount=0) never invokes fetchRooms
      let fetchCalledOnFailedGate = 0;
      const failedRefresh = await runVerifiedInboxRefresh({
        getActiveDevices: async () => [
          { device_uuid: newDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        resolveLocalDeviceUuid: async () => newDeviceUuid,
        reconcileKeyPackages: async (devUuid) =>
          makeReconciliationSummary(devUuid, {
            serverCounts: { totalCount: 1, activeCount: 0, consumedCount: 1 },
            items: [],
            readyActiveCount: 0,
          }),
        fetchRooms: async () => {
          fetchCalledOnFailedGate += 1;
          return [];
        },
      });
      assert.equal(failedRefresh.status, 'GATE_FAILED');
      assert.equal(fetchCalledOnFailedGate, 0);
      if (failedRefresh.status === 'GATE_FAILED') {
        assert.equal(failedRefresh.gateDecision.gate, 'KEY_PACKAGE_REQUIRED');
        assert.equal(failedRefresh.gateDecision.canLoadRoomsMetadata, false);
      }

      // 3. Stale/overlapping refresh is discarded before fetchRooms runs
      let currentSeq = 1;
      const mySeq = currentSeq;
      let staleFetchCalls = 0;
      const staleRefresh = await runVerifiedInboxRefresh({
        getActiveDevices: async () => [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        resolveLocalDeviceUuid: async () => {
          currentSeq = 2; // Simulate newer refresh/gate check taking over
          return legacyDeviceUuid;
        },
        reconcileKeyPackages: async (devUuid) => makeReconciliationSummary(devUuid),
        fetchRooms: async () => {
          staleFetchCalls += 1;
          return [];
        },
        isStale: () => mySeq !== currentSeq,
      });
      assert.equal(staleRefresh.status, 'STALE');
      assert.equal(staleFetchCalls, 0);
    });

    it('filters backendActiveDeviceUuids strictly to ACTIVE devices & fails closed when local UUID is absent/revoked or backend list unavailable', async () => {
      let receivedBackendUuids: string[] = [];
      let reconcileCalled = 0;

      // Only ACTIVE UUID is forwarded to resolveLocalDeviceUuid (REVOKED excluded)
      const activePass = await runInitialGateCheckFlow({
        getActiveDevices: async () => [
          { device_uuid: newDeviceUuid, status: 'REVOKED', is_trusted: true },
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        resolveLocalDeviceUuid: async (backendActiveUuids) => {
          receivedBackendUuids = backendActiveUuids;
          return backendActiveUuids.includes(legacyDeviceUuid) ? legacyDeviceUuid : null;
        },
        reconcileKeyPackages: async (devUuid) => makeReconciliationSummary(devUuid),
      });
      assert.deepEqual(receivedBackendUuids, [legacyDeviceUuid]);
      assert.equal(activePass?.gate, 'PASSED');

      // Local UUID is NOT in backend ACTIVE list -> rejected fail-closed (no reconcile)
      const localMissingFromBackend = await runInitialGateCheckFlow({
        getActiveDevices: async () => [
          { device_uuid: legacyDeviceUuid, status: 'ACTIVE', is_trusted: true },
        ],
        resolveLocalDeviceUuid: async () => newDeviceUuid,
        reconcileKeyPackages: async (devUuid) => {
          reconcileCalled += 1;
          return makeReconciliationSummary(devUuid);
        },
      });
      assert.equal(localMissingFromBackend?.gate, 'ONBOARDING');
      assert.equal(localMissingFromBackend?.deviceUuid, null);
      assert.equal(localMissingFromBackend?.canLoadRoomsMetadata, false);
      assert.equal(reconcileCalled, 0);

      // Empty backend ACTIVE list -> fail-closed
      const emptyBackend = await runInitialGateCheckFlow({
        getActiveDevices: async () => [],
        resolveLocalDeviceUuid: async (uuids) => (uuids.length > 0 ? uuids[0] : null),
        reconcileKeyPackages: async (devUuid) => makeReconciliationSummary(devUuid),
      });
      assert.equal(emptyBackend?.gate, 'ONBOARDING');
      assert.equal(emptyBackend?.canLoadRoomsMetadata, false);

      // Reconcile endpoint reports DEVICE_NOT_ACTIVE -> ONBOARDING (never PASSED)
      const proofRevoked = evaluateKeyPackageGateProof({
        deviceUuid: legacyDeviceUuid,
        localStorageAvailable: true,
        reconciliation: makeReconciliationSummary(legacyDeviceUuid, {
          serverReachable: false,
          serverCounts: null,
          error: {
            message: 'Perangkat tidak aktif.',
            status: 403,
            errorCode: 'DEVICE_NOT_ACTIVE',
          },
        }),
      });
      assert.equal(proofRevoked.gate, 'ONBOARDING');
      assert.equal(proofRevoked.canLoadRoomsMetadata, false);
    });
  });
});
