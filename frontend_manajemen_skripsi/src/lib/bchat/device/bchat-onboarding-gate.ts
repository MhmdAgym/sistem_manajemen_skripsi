/**
 * Pure onboarding & trust gate state transitions for B-CHAT components.
 *
 * Keeps security invariants deterministic and unit-testable without React or IndexedDB:
 * 1. Server status or KeyPackage reconciliation failure fails closed to ERROR (never PASSED).
 * 2. Local device presence or IndexedDB metadata counts alone never grant trust or readiness.
 * 3. Device UUID matching against active server devices is case-insensitive.
 * 4. Untrusted devices transition to PAIRING and must never load room metadata.
 * 5. PASSED requires server ACTIVE + is_trusted === true AND complete KeyPackage readiness
 *    reconciliation (verified local private key + active server pool + zero conflicts).
 * 6. KEY_PACKAGE_REQUIRED is reserved strictly for ACTIVE + trusted devices that have zero
 *    conflicts/corruptions and genuinely need new KeyPackages published on server.
 */

import type { DeviceKeyPackageReconciliationSummary } from '../keypackage/bchat-keypackage-service';

export type BchatOnboardingGateState =
  | 'CHECKING'
  | 'ONBOARDING'
  | 'PAIRING'
  | 'KEY_PACKAGE_REQUIRED'
  | 'PASSED'
  | 'ERROR';

export interface BchatDeviceReadyMeta {
  isTrusted: boolean;
  keyPackageReady: boolean;
  source?:
    | 'existing_active'
    | 'staged'
    | 'registered'
    | 'replaced'
    | 'keypackage_published';
}

export interface BchatGateDeviceCandidate {
  device_uuid: string;
  status?: string;
  is_trusted?: boolean;
}

export interface ResolveInitialGateStateInput {
  backendAvailable: boolean;
  localDeviceUuid: string | null;
  activeDevices: readonly BchatGateDeviceCandidate[];
  localStorageAvailable?: boolean;
  keyPackageReconciliation?: DeviceKeyPackageReconciliationSummary | null;
  keyPackageReconciliationError?: string | null;
}

export interface BchatGateDecision {
  gate: BchatOnboardingGateState;
  deviceUuid: string | null;
  canLoadRoomsMetadata: boolean;
  errorMessage: string | null;
}

export interface ResolveOnDeviceReadyDecisionInput {
  backendAvailable: boolean;
  readyDeviceUuid: string;
  meta?: BchatDeviceReadyMeta;
  activeDevices: readonly BchatGateDeviceCandidate[];
  localStorageAvailable?: boolean;
  keyPackageReconciliation?: DeviceKeyPackageReconciliationSummary | null;
  keyPackageReconciliationError?: string | null;
  requireKeyPackageReady?: boolean;
  alreadyProcessedDeviceUuid?: string | null;
  pairingLoopCount?: number;
  maxPairingLoops?: number;
  keyPackageLoopCount?: number;
  maxKeyPackageLoops?: number;
}

export interface BchatOnDeviceReadyDecision extends BchatGateDecision {
  ignored: boolean;
  shouldIncrementPairingLoop: boolean;
  shouldIncrementKeyPackageLoop: boolean;
}

export interface ResolveOnPairingApprovedDecisionInput {
  deviceUuid: string | null;
  pairingApprovedCount?: number;
  maxPairingApprovals?: number;
}

export interface BchatOnPairingApprovedDecision extends BchatGateDecision {
  shouldPublishKeyPackageViaOnboarding: boolean;
}

export interface RoomDiscoveryFailureInput {
  status?: number;
  errorCode?: string | null;
  message?: string | null;
}

function normalizeUuid(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function findMatchingActiveDevice(
  deviceUuid: string,
  activeDevices: readonly BchatGateDeviceCandidate[]
): BchatGateDeviceCandidate | undefined {
  const normalizedTarget = normalizeUuid(deviceUuid);
  if (!normalizedTarget) {
    return undefined;
  }

  return activeDevices.find((candidate) => {
    if (normalizeUuid(candidate.device_uuid) !== normalizedTarget) {
      return false;
    }
    if (typeof candidate.status !== 'string') {
      return false;
    }
    return candidate.status.trim().toUpperCase() === 'ACTIVE';
  });
}

export function evaluateKeyPackageGateProof(params: {
  deviceUuid: string;
  localStorageAvailable?: boolean;
  reconciliation?: DeviceKeyPackageReconciliationSummary | null;
  reconciliationError?: string | null;
}): BchatGateDecision {
  const normalizedDeviceUuid = normalizeUuid(params.deviceUuid);
  if (!normalizedDeviceUuid) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: 'Identitas perangkat lokal tidak valid.',
    };
  }

  if (params.localStorageAvailable === false) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        params.reconciliationError?.trim() ||
        'Penyimpanan lokal E2EE (IndexedDB) tidak tersedia atau gagal dibaca.',
    };
  }

  if (params.reconciliationError && !params.reconciliation) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: params.reconciliationError,
    };
  }

  const recon = params.reconciliation;
  if (!recon || typeof recon !== 'object') {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: 'Hasil rekonsiliasi kesiapan KeyPackage E2EE tidak tersedia.',
    };
  }

  if (normalizeUuid(recon.deviceUuid) !== normalizedDeviceUuid) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: 'Identitas perangkat hasil rekonsiliasi KeyPackage tidak sesuai.',
    };
  }

  // Tangani penolakan otorisasi perangkat oleh server saat rekonsiliasi berjalan
  const reconErrorCode = recon.error?.errorCode?.trim().toUpperCase() || '';
  if (recon.error) {
    if (reconErrorCode === 'DEVICE_NOT_TRUSTED') {
      return {
        gate: 'PAIRING',
        deviceUuid: params.deviceUuid,
        canLoadRoomsMetadata: false,
        errorMessage: null,
      };
    }
    if (reconErrorCode === 'DEVICE_NOT_ACTIVE' || reconErrorCode === 'DEVICE_NOT_FOUND') {
      return {
        gate: 'ONBOARDING',
        deviceUuid: null,
        canLoadRoomsMetadata: false,
        errorMessage:
          recon.error.message || 'Perangkat tidak lagi terdaftar aktif di server.',
      };
    }
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        recon.error.message ||
        'Gagal memverifikasi status KeyPackage perangkat dengan server.',
    };
  }

  if (!recon.serverReachable || !recon.serverCounts) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Verifikasi status KeyPackage server tidak lengkap atau gagal.',
    };
  }

  const serverStatus =
    typeof recon.serverDeviceStatus === 'string'
      ? recon.serverDeviceStatus.trim().toUpperCase()
      : '';
  if (serverStatus !== 'ACTIVE' || recon.serverIsTrusted !== true) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Metadata status atau kepercayaan perangkat tidak konsisten antara endpoint perangkat dan KeyPackage.',
    };
  }

  const { totalCount, activeCount, consumedCount } = recon.serverCounts;
  if (
    !Number.isInteger(totalCount) ||
    !Number.isInteger(activeCount) ||
    !Number.isInteger(consumedCount) ||
    totalCount < 0 ||
    activeCount < 0 ||
    consumedCount < 0 ||
    totalCount !== activeCount + consumedCount
  ) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: 'Hitungan KeyPackage dari server tidak valid atau tidak konsisten.',
    };
  }

  if (recon.hasUnresolvedUnknown) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Terdapat status KeyPackage yang belum terselesaikan atau berkonflik antara lokal dan server.',
    };
  }

  const items = Array.isArray(recon.items) ? recon.items : [];
  const hasCorruptOrMissingLocalKey = items.some(
    (item) =>
      item.classification === 'local_key_missing' ||
      (item.privateKeyReady === false && item.classification !== 'consumed')
  );
  if (hasCorruptOrMissingLocalKey) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Verifikasi private KeyPackage lokal gagal atau data kunci di browser rusak.',
    };
  }

  const hasRejectedRecord = items.some((item) => item.classification === 'rejected');
  if (hasRejectedRecord) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Ditemukan riwayat publikasi KeyPackage lokal yang ditolak server.',
    };
  }

  if (
    !Number.isInteger(recon.readyActiveCount) ||
    recon.readyActiveCount < 0 ||
    recon.readyActiveCount > activeCount
  ) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Jumlah KeyPackage aktif lokal melebihi atau tidak konsisten dengan pool server.',
    };
  }

  const verifiedMatchedActiveCount = items.filter(
    (item) =>
      item.classification === 'published' &&
      item.privateKeyReady === true &&
      item.serverMatched === true &&
      item.serverIsConsumed === false
  ).length;

  if (activeCount === 0) {
    if (recon.readyActiveCount > 0 || verifiedMatchedActiveCount > 0) {
      return {
        gate: 'ERROR',
        deviceUuid: null,
        canLoadRoomsMetadata: false,
        errorMessage:
          'Inkonsistensi status KeyPackage lokal aktif saat pool server kosong.',
      };
    }

    const hasServerPublishedRecordMissingOnServer = items.some(
      (item) =>
        item.classification === 'missing' &&
        item.reason === 'HASH_NOT_FOUND_ON_SERVER'
    );
    if (hasServerPublishedRecordMissingOnServer) {
      return {
        gate: 'ERROR',
        deviceUuid: null,
        canLoadRoomsMetadata: false,
        errorMessage:
          'KeyPackage yang sebelumnya tercatat terbit tidak lagi ditemukan di server.',
      };
    }

    return {
      gate: 'KEY_PACKAGE_REQUIRED',
      deviceUuid: params.deviceUuid,
      canLoadRoomsMetadata: false,
      errorMessage: null,
    };
  }

  // activeCount > 0 pada server, namun tidak ada private key lokal yang siap dan cocok -> FAIL-CLOSED ERROR
  if (recon.readyActiveCount < 1 || verifiedMatchedActiveCount < 1) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Server memiliki KeyPackage aktif yang tidak cocok atau tidak memiliki kunci privat lokal yang valid di perangkat ini.',
    };
  }

  return {
    gate: 'PASSED',
    deviceUuid: params.deviceUuid,
    canLoadRoomsMetadata: true,
    errorMessage: null,
  };
}

export function resolveInitialGateState(
  input: ResolveInitialGateStateInput
): BchatGateDecision {
  if (!input.backendAvailable) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Gagal memverifikasi status perangkat E2EE dengan server. Muat ulang atau coba lagi.',
    };
  }

  if (input.localStorageAvailable === false) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        input.keyPackageReconciliationError?.trim() ||
        'Penyimpanan lokal E2EE (IndexedDB) tidak dapat diakses.',
    };
  }

  const trimmedLocal = input.localDeviceUuid?.trim() || '';
  if (!trimmedLocal) {
    return {
      gate: 'ONBOARDING',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: null,
    };
  }

  const matched = findMatchingActiveDevice(trimmedLocal, input.activeDevices);
  if (!matched) {
    return {
      gate: 'ONBOARDING',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: null,
    };
  }

  const resolvedUuid = matched.device_uuid.trim() || trimmedLocal;
  if (matched.is_trusted !== true) {
    return {
      gate: 'PAIRING',
      deviceUuid: resolvedUuid,
      canLoadRoomsMetadata: false,
      errorMessage: null,
    };
  }

  return evaluateKeyPackageGateProof({
    deviceUuid: resolvedUuid,
    localStorageAvailable: input.localStorageAvailable,
    reconciliation: input.keyPackageReconciliation,
    reconciliationError: input.keyPackageReconciliationError,
  });
}

export function resolveOnDeviceReadyDecision(
  input: ResolveOnDeviceReadyDecisionInput
): BchatOnDeviceReadyDecision {
  const trimmedReady = input.readyDeviceUuid?.trim() || '';
  if (!trimmedReady) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: 'Identitas perangkat onboarding tidak valid.',
      ignored: false,
      shouldIncrementPairingLoop: false,
      shouldIncrementKeyPackageLoop: false,
    };
  }

  const normalizedReady = normalizeUuid(trimmedReady);
  if (
    input.alreadyProcessedDeviceUuid &&
    normalizeUuid(input.alreadyProcessedDeviceUuid) === normalizedReady
  ) {
    return {
      gate: 'CHECKING',
      deviceUuid: trimmedReady,
      canLoadRoomsMetadata: false,
      errorMessage: null,
      ignored: true,
      shouldIncrementPairingLoop: false,
      shouldIncrementKeyPackageLoop: false,
    };
  }

  if (!input.backendAvailable) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Gagal memverifikasi kepercayaan perangkat ke server setelah onboarding.',
      ignored: false,
      shouldIncrementPairingLoop: false,
      shouldIncrementKeyPackageLoop: false,
    };
  }

  const matched = findMatchingActiveDevice(trimmedReady, input.activeDevices);
  if (!matched) {
    return {
      gate: 'ONBOARDING',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Perangkat belum terdaftar aktif di server. Silakan ulangi proses pendaftaran.',
      ignored: false,
      shouldIncrementPairingLoop: false,
      shouldIncrementKeyPackageLoop: false,
    };
  }

  const resolvedUuid = matched.device_uuid.trim() || trimmedReady;

  if (matched.is_trusted !== true || input.meta?.isTrusted === false) {
    const loopCount = input.pairingLoopCount ?? 0;
    const maxLoops = input.maxPairingLoops ?? 2;
    if (loopCount >= maxLoops) {
      return {
        gate: 'ERROR',
        deviceUuid: null,
        canLoadRoomsMetadata: false,
        errorMessage:
          'Verifikasi kepercayaan perangkat tidak kunjung selesai setelah beberapa kali pairing. Silakan coba lagi.',
        ignored: false,
        shouldIncrementPairingLoop: false,
        shouldIncrementKeyPackageLoop: false,
      };
    }

    return {
      gate: 'PAIRING',
      deviceUuid: resolvedUuid,
      canLoadRoomsMetadata: false,
      errorMessage: null,
      ignored: false,
      shouldIncrementPairingLoop: true,
      shouldIncrementKeyPackageLoop: false,
    };
  }

  const requireKeyPackageReady = input.requireKeyPackageReady ?? true;
  if (
    requireKeyPackageReady &&
    (input.meta?.isTrusted !== true || input.meta?.keyPackageReady !== true)
  ) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        'Kesiapan KeyPackage E2EE belum terkonfirmasi. Silakan coba unggah ulang paket kunci.',
      ignored: false,
      shouldIncrementPairingLoop: false,
      shouldIncrementKeyPackageLoop: false,
    };
  }

  const kpDecision = evaluateKeyPackageGateProof({
    deviceUuid: resolvedUuid,
    localStorageAvailable: input.localStorageAvailable,
    reconciliation: input.keyPackageReconciliation,
    reconciliationError: input.keyPackageReconciliationError,
  });

  if (kpDecision.gate === 'KEY_PACKAGE_REQUIRED') {
    const kpLoops = input.keyPackageLoopCount ?? 0;
    const maxKpLoops = input.maxKeyPackageLoops ?? 2;
    if (kpLoops >= maxKpLoops) {
      return {
        gate: 'ERROR',
        deviceUuid: null,
        canLoadRoomsMetadata: false,
        errorMessage:
          'Publikasi dan verifikasi KeyPackage tidak kunjung terkonfirmasi setelah beberapa kali percobaan.',
        ignored: false,
        shouldIncrementPairingLoop: false,
        shouldIncrementKeyPackageLoop: false,
      };
    }

    return {
      ...kpDecision,
      ignored: false,
      shouldIncrementPairingLoop: false,
      shouldIncrementKeyPackageLoop: true,
    };
  }

  return {
    ...kpDecision,
    ignored: false,
    shouldIncrementPairingLoop: false,
    shouldIncrementKeyPackageLoop: false,
  };
}

export function resolveOnPairingApprovedDecision(
  input: ResolveOnPairingApprovedDecisionInput
): BchatOnPairingApprovedDecision {
  const trimmedDeviceUuid = input.deviceUuid?.trim() || '';
  if (!trimmedDeviceUuid) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      shouldPublishKeyPackageViaOnboarding: false,
      errorMessage:
        'Identitas perangkat tidak ditemukan setelah pairing disetujui.',
    };
  }

  const approvedCount = input.pairingApprovedCount ?? 0;
  const maxApprovals = input.maxPairingApprovals ?? 2;
  if (approvedCount >= maxApprovals) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      shouldPublishKeyPackageViaOnboarding: false,
      errorMessage:
        'Alur pairing dan publikasi KeyPackage berulang melebihi batas aman. Silakan muat ulang halaman.',
    };
  }

  return {
    gate: 'KEY_PACKAGE_REQUIRED',
    deviceUuid: trimmedDeviceUuid,
    canLoadRoomsMetadata: false,
    shouldPublishKeyPackageViaOnboarding: true,
    errorMessage: null,
  };
}

const GATE_INVALIDATING_ERROR_CODES = new Set([
  'DEVICE_NOT_TRUSTED',
  'DEVICE_NOT_ACTIVE',
  'CALLER_DEVICE_NOT_ACTIVE',
  'DEVICE_UUID_REQUIRED',
  'DEVICE_NOT_FOUND',
  'MISSING_DEVICE_UUID_HEADER',
  'KEY_PACKAGE_UNAVAILABLE',
  'NO_KEY_PACKAGE_AVAILABLE',
]);

export function isGateInvalidatingError(
  err: RoomDiscoveryFailureInput | null | undefined
): boolean {
  const errorCode =
    typeof err?.errorCode === 'string' ? err.errorCode.trim().toUpperCase() : '';
  return GATE_INVALIDATING_ERROR_CODES.has(errorCode);
}

export function resolveRoomDiscoveryFailureDecision(
  err: RoomDiscoveryFailureInput | null | undefined
): BchatGateDecision {
  const errorCode =
    typeof err?.errorCode === 'string' ? err.errorCode.trim().toUpperCase() : '';
  const msg = typeof err?.message === 'string' && err.message.trim() ? err.message.trim() : null;

  if (errorCode === 'DEVICE_NOT_TRUSTED') {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        msg ||
        'Kepercayaan perangkat E2EE berubah atau dicabut. Periksa ulang status perangkat.',
    };
  }

  if (
    errorCode === 'DEVICE_NOT_ACTIVE' ||
    errorCode === 'CALLER_DEVICE_NOT_ACTIVE' ||
    errorCode === 'DEVICE_UUID_REQUIRED' ||
    errorCode === 'DEVICE_NOT_FOUND' ||
    errorCode === 'MISSING_DEVICE_UUID_HEADER'
  ) {
    return {
      gate: 'ONBOARDING',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        msg || 'Status perangkat tidak aktif atau perlu didaftarkan ulang.',
    };
  }

  // KEY_PACKAGE_UNAVAILABLE / NO_KEY_PACKAGE_AVAILABLE dapat berasal dari KeyPackage mitra
  // atau race konsumsi; tidak boleh menyimpulkan kebutuhan publikasi caller tanpa rekonsiliasi.
  if (
    errorCode === 'KEY_PACKAGE_UNAVAILABLE' ||
    errorCode === 'NO_KEY_PACKAGE_AVAILABLE'
  ) {
    return {
      gate: 'ERROR',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage:
        msg ||
        'KeyPackage E2EE tidak tersedia atau baru dikonsumsi. Silakan verifikasi ulang kesiapan perangkat.',
    };
  }

  return {
    gate: 'ERROR',
    deviceUuid: null,
    canLoadRoomsMetadata: false,
    errorMessage:
      msg || 'Gagal memuat metadata ruang obrolan E2EE dengan status perangkat saat ini.',
  };
}

export interface EmbeddedGateInvalidationInput {
  isParentMounted: boolean;
  isVerifyingReady: boolean;
  currentParentGate: BchatOnboardingGateState;
  currentParentDeviceUuid: string | null;
  invalidatedFromDeviceUuid?: string | null;
  failureDecision: BchatGateDecision;
}

export type EmbeddedGateInvalidationResult =
  | {
      applied: false;
      reason: 'UNMOUNTED' | 'VERIFYING_IN_PROGRESS' | 'NOT_PASSED' | 'STALE_DEVICE';
    }
  | {
      applied: true;
      nextGate: BchatOnboardingGateState;
      nextDeviceUuid: string | null;
      nextErrorMessage: string | null;
      clearPreloadedRooms: true;
      clearSelectedRoom: true;
    };

export function resolveParentEmbeddedInvalidation(
  input: EmbeddedGateInvalidationInput
): EmbeddedGateInvalidationResult {
  if (!input.isParentMounted) {
    return { applied: false, reason: 'UNMOUNTED' };
  }
  if (input.isVerifyingReady) {
    return { applied: false, reason: 'VERIFYING_IN_PROGRESS' };
  }
  if (input.currentParentGate !== 'PASSED') {
    return { applied: false, reason: 'NOT_PASSED' };
  }

  const currentUuid = normalizeUuid(input.currentParentDeviceUuid);
  const invalidatedUuid = normalizeUuid(input.invalidatedFromDeviceUuid);
  if (invalidatedUuid && currentUuid && invalidatedUuid !== currentUuid) {
    return { applied: false, reason: 'STALE_DEVICE' };
  }

  const nextGate: BchatOnboardingGateState =
    input.failureDecision.gate === 'PASSED' ? 'ERROR' : input.failureDecision.gate;

  return {
    applied: true,
    nextGate,
    nextDeviceUuid: null,
    nextErrorMessage:
      input.failureDecision.errorMessage ||
      'Sesi perangkat E2EE tidak lagi valid. Silakan verifikasi ulang.',
    clearPreloadedRooms: true,
    clearSelectedRoom: true,
  };
}

export function resolveEmbeddedGateState(params: {
  embeddedInInbox: boolean;
  preloadedDeviceUuid: string | null | undefined;
}): BchatGateDecision {
  if (!params.embeddedInInbox) {
    return {
      gate: 'CHECKING',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: null,
    };
  }

  const trimmed = params.preloadedDeviceUuid?.trim() || '';
  if (!trimmed) {
    return {
      gate: 'CHECKING',
      deviceUuid: null,
      canLoadRoomsMetadata: false,
      errorMessage: null,
    };
  }

  return {
    gate: 'PASSED',
    deviceUuid: trimmed,
    canLoadRoomsMetadata: true,
    errorMessage: null,
  };
}

export interface RunInitialGateCheckFlowDeps {
  getActiveDevices: () => Promise<readonly BchatGateDeviceCandidate[]>;
  resolveLocalDeviceUuid: (
    backendActiveDeviceUuids: string[]
  ) => Promise<string | null>;
  reconcileKeyPackages: (
    deviceUuid: string
  ) => Promise<DeviceKeyPackageReconciliationSummary>;
  isStale?: () => boolean;
}

export async function runInitialGateCheckFlow(
  deps: RunInitialGateCheckFlowDeps
): Promise<BchatGateDecision | null> {
  const isStale = deps.isStale ?? (() => false);
  let activeList: readonly BchatGateDeviceCandidate[] = [];

  try {
    activeList = await deps.getActiveDevices();
  } catch {
    if (isStale()) return null;
    return resolveInitialGateState({
      backendAvailable: false,
      localDeviceUuid: null,
      activeDevices: [],
    });
  }
  if (isStale()) return null;

  const backendActiveDeviceUuids = activeList
    .filter(
      (d) =>
        typeof d.status === 'string' &&
        d.status.trim().toUpperCase() === 'ACTIVE' &&
        typeof d.device_uuid === 'string' &&
        d.device_uuid.trim() !== ''
    )
    .map((d) => d.device_uuid.trim());

  let localDeviceUuid: string | null = null;
  try {
    localDeviceUuid = await deps.resolveLocalDeviceUuid(backendActiveDeviceUuids);
  } catch (idbErr) {
    if (isStale()) return null;
    return resolveInitialGateState({
      backendAvailable: true,
      localDeviceUuid: null,
      activeDevices: activeList,
      localStorageAvailable: false,
      keyPackageReconciliationError:
        idbErr instanceof Error
          ? `Gagal membaca identitas perangkat lokal (IndexedDB): ${idbErr.message}`
          : 'Gagal membaca identitas perangkat lokal dari IndexedDB.',
    });
  }
  if (isStale()) return null;

  const trimmedLocal = localDeviceUuid?.trim() || '';
  const matched = trimmedLocal
    ? findMatchingActiveDevice(trimmedLocal, activeList)
    : undefined;

  if (!trimmedLocal || !matched || matched.is_trusted !== true) {
    return resolveInitialGateState({
      backendAvailable: true,
      localDeviceUuid,
      activeDevices: activeList,
    });
  }

  const resolvedUuid = matched.device_uuid.trim() || trimmedLocal;
  let reconciliation: DeviceKeyPackageReconciliationSummary | null = null;
  let reconciliationError: string | null = null;
  let localStorageAvailable = true;

  try {
    reconciliation = await deps.reconcileKeyPackages(resolvedUuid);
  } catch (err) {
    localStorageAvailable = false;
    reconciliationError =
      err instanceof Error
        ? `Gagal memeriksa kesiapan KeyPackage perangkat: ${err.message}`
        : 'Gagal memeriksa kesiapan KeyPackage perangkat.';
  }
  if (isStale()) return null;

  return resolveInitialGateState({
    backendAvailable: true,
    localDeviceUuid,
    activeDevices: activeList,
    localStorageAvailable,
    keyPackageReconciliation: reconciliation,
    keyPackageReconciliationError: reconciliationError,
  });
}

export interface RunGuardedRoomDiscoveryDeps<TRooms> {
  gateDecision: BchatGateDecision;
  fetchRooms: (deviceUuid: string) => Promise<TRooms>;
  isStale?: () => boolean;
}

export type GuardedRoomDiscoveryResult<TRooms> =
  | { status: 'OK'; data: TRooms }
  | { status: 'STALE' }
  | { status: 'FAILED'; failureDecision: BchatGateDecision };

export async function runGuardedRoomDiscovery<TRooms>(
  deps: RunGuardedRoomDiscoveryDeps<TRooms>
): Promise<GuardedRoomDiscoveryResult<TRooms>> {
  const isStale = deps.isStale ?? (() => false);
  const { gateDecision } = deps;

  if (
    gateDecision.gate !== 'PASSED' ||
    !gateDecision.canLoadRoomsMetadata ||
    !gateDecision.deviceUuid?.trim()
  ) {
    return {
      status: 'FAILED',
      failureDecision: {
        gate: gateDecision.gate === 'PASSED' ? 'ERROR' : gateDecision.gate,
        deviceUuid: null,
        canLoadRoomsMetadata: false,
        errorMessage:
          gateDecision.errorMessage ||
          'Akses metadata ruang obrolan ditolak sebelum gate kesiapan perangkat terpenuhi.',
      },
    };
  }

  try {
    const data = await deps.fetchRooms(gateDecision.deviceUuid.trim());
    if (isStale()) {
      return { status: 'STALE' };
    }
    return { status: 'OK', data };
  } catch (err) {
    if (isStale()) {
      return { status: 'STALE' };
    }
    const typedErr = err as RoomDiscoveryFailureInput | undefined;
    return {
      status: 'FAILED',
      failureDecision: resolveRoomDiscoveryFailureDecision(typedErr),
    };
  }
}

export interface RunVerifiedInboxRefreshDeps<TRooms>
  extends RunInitialGateCheckFlowDeps {
  fetchRooms: (deviceUuid: string) => Promise<TRooms>;
}

export type VerifiedInboxRefreshResult<TRooms> =
  | { status: 'OK'; gateDecision: BchatGateDecision; data: TRooms }
  | { status: 'STALE' }
  | { status: 'GATE_FAILED'; gateDecision: BchatGateDecision };

export async function runVerifiedInboxRefresh<TRooms>(
  deps: RunVerifiedInboxRefreshDeps<TRooms>
): Promise<VerifiedInboxRefreshResult<TRooms>> {
  const isStale = deps.isStale ?? (() => false);
  const gateDecision = await runInitialGateCheckFlow({
    getActiveDevices: deps.getActiveDevices,
    resolveLocalDeviceUuid: deps.resolveLocalDeviceUuid,
    reconcileKeyPackages: deps.reconcileKeyPackages,
    isStale,
  });

  if (!gateDecision || isStale()) {
    return { status: 'STALE' };
  }

  if (
    gateDecision.gate !== 'PASSED' ||
    !gateDecision.canLoadRoomsMetadata ||
    !gateDecision.deviceUuid?.trim()
  ) {
    return { status: 'GATE_FAILED', gateDecision };
  }

  const discovery = await runGuardedRoomDiscovery({
    gateDecision,
    fetchRooms: deps.fetchRooms,
    isStale,
  });

  if (discovery.status === 'STALE') {
    return { status: 'STALE' };
  }
  if (discovery.status === 'FAILED') {
    return { status: 'GATE_FAILED', gateDecision: discovery.failureDecision };
  }

  return {
    status: 'OK',
    gateDecision,
    data: discovery.data,
  };
}

