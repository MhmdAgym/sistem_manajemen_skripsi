/**
 * B-CHAT E2EE Protocol Layer — Multi-Device Commit Relay Policy & Diagnostics
 *
 * Pure, dependency-free policy evaluation for multi-device MLS Commit ADD relay:
 * 1. Determines whether ANY verified active trusted device holding valid active MLS GroupState
 *    (either primary or secondary device previously added via Commit) may initiate Commit ADD
 *    for newly paired trusted devices, while avoiding simultaneous fork races.
 * 2. Produces clear human-readable diagnostics for Read-Only History devices explaining why
 *    the device is still read-only and what next step (ACK / open active device / revoke dead device)
 *    will unblock active MLS membership.
 */

export interface PolicyActiveDeviceSummary {
  device_uuid: string;
  device_name: string;
  status: string;
  is_trusted?: boolean;
  registered_at: string;
}

export interface PolicyCommitSummary {
  commit_uuid?: string;
  commit_type?: 'ADD' | 'REMOVE' | string;
  from_epoch: string | number;
  to_epoch: string | number;
  status: 'PENDING_ACKS' | 'ACTIVE' | 'ABORTED' | 'SUPERSEDED' | string;
  sender_device_uuid?: string | null;
  added_device_uuid?: string | null;
  removed_device_uuid?: string | null;
}

export interface ResolveMultiDeviceCommitAddPlanInput {
  callingDeviceUuid: string;
  activeDevices: PolicyActiveDeviceSummary[];
  allCommits: PolicyCommitSummary[];
  currentEpoch: number;
  localMlsMemberDeviceUuids?: string[];
}

export interface MultiDeviceCommitAddPlanResult {
  eligibleToInitiate: boolean;
  reason?: string;
  targetDevice?: PolicyActiveDeviceSummary;
  isPrimaryDevice: boolean;
  oldestActiveDeviceUuid?: string;
  shouldYieldBeforeCommit?: boolean;
  olderActiveMlsMemberCount?: number;
  unaddedCandidateDevices: PolicyActiveDeviceSummary[];
}

export type MultiDeviceReadOnlyReasonCode =
  | 'AWAITING_COMMIT_ACKS'
  | 'AWAITING_ADD_COMMIT_FROM_ACTIVE_DEVICES'
  | 'NO_OTHER_ACTIVE_TRUSTED_DEVICES'
  | 'KEY_PACKAGE_NOT_READY'
  | 'UNKNOWN';

export interface MultiDeviceReadOnlyDiagnosticPeer {
  device_uuid: string;
  device_name: string;
  registered_at: string;
  is_primary_candidate: boolean;
}

export interface MultiDeviceReadOnlyDiagnostics {
  code: MultiDeviceReadOnlyReasonCode;
  summary: string;
  guidance: string;
  pendingCommitUuid?: string;
  pendingCommitSenderDeviceUuid?: string | null;
  pendingCommitSenderDeviceName?: string | null;
  pendingCommitToEpoch?: string;
  activePeerDevices: MultiDeviceReadOnlyDiagnosticPeer[];
  hasMultipleOlderActiveDevices: boolean;
}

export interface EvaluateMultiDeviceReadOnlyStatusInput {
  currentDeviceUuid: string;
  activeDevices: PolicyActiveDeviceSummary[];
  roomCommits: PolicyCommitSummary[];
  hasActiveKeyPackageOnServer?: boolean;
}

function normalizeUuidLower(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

export function sortActiveDevicesOldestFirst(
  activeDevices: PolicyActiveDeviceSummary[]
): PolicyActiveDeviceSummary[] {
  return [...activeDevices].sort((a, b) => {
    const timeA = Date.parse(a.registered_at || '');
    const timeB = Date.parse(b.registered_at || '');
    const safeA = Number.isFinite(timeA) ? timeA : 0;
    const safeB = Number.isFinite(timeB) ? timeB : 0;
    if (safeA !== safeB) {
      return safeA - safeB;
    }
    return normalizeUuidLower(a.device_uuid).localeCompare(normalizeUuidLower(b.device_uuid));
  });
}

/**
 * Evaluates whether the calling device (including secondary devices that already hold an active
 * verified MLS GroupState at the server's current epoch) can initiate a Commit ADD for an unadded
 * trusted device of the same user.
 */
export function resolveMultiDeviceCommitAddPlan(
  input: ResolveMultiDeviceCommitAddPlanInput
): MultiDeviceCommitAddPlanResult {
  const cleanCallingUuid = normalizeUuidLower(input.callingDeviceUuid);
  const sortedDevices = sortActiveDevicesOldestFirst(input.activeDevices);
  const primaryDevice = sortedDevices[0];
  const oldestActiveDeviceUuid = primaryDevice
    ? normalizeUuidLower(primaryDevice.device_uuid)
    : undefined;
  const isPrimaryDevice = Boolean(oldestActiveDeviceUuid && oldestActiveDeviceUuid === cleanCallingUuid);

  const callingDeviceInfo = sortedDevices.find(
    (d) => normalizeUuidLower(d.device_uuid) === cleanCallingUuid
  );
  if (
    !callingDeviceInfo ||
    callingDeviceInfo.status?.trim().toUpperCase() !== 'ACTIVE' ||
    callingDeviceInfo.is_trusted !== true
  ) {
    return {
      eligibleToInitiate: false,
      reason: 'CALLING_DEVICE_NOT_ACTIVE_TRUSTED',
      isPrimaryDevice,
      oldestActiveDeviceUuid,
      unaddedCandidateDevices: [],
    };
  }

  const allCommits = input.allCommits || [];
  const hasPendingTransition = allCommits.some((c) => c.status === 'PENDING_ACKS');
  if (hasPendingTransition) {
    return {
      eligibleToInitiate: false,
      reason: 'TRANSITION_ALREADY_PENDING',
      isPrimaryDevice,
      oldestActiveDeviceUuid,
      unaddedCandidateDevices: [],
    };
  }

  const hasActiveCommitAtCurrentEpoch = allCommits.some(
    (c) => c.status === 'ACTIVE' && parseInt(String(c.from_epoch), 10) === input.currentEpoch
  );
  if (hasActiveCommitAtCurrentEpoch) {
    return {
      eligibleToInitiate: false,
      reason: 'ACTIVE_COMMIT_ALREADY_EXISTS_FOR_EPOCH',
      isPrimaryDevice,
      oldestActiveDeviceUuid,
      unaddedCandidateDevices: [],
    };
  }

  if (input.currentEpoch > 1 && allCommits.length === 0) {
    return {
      eligibleToInitiate: false,
      reason:
        'MEMBERSHIP_VERIFICATION_FAILED: Room telah berada pada epoch > 1 tetapi riwayat commit tidak ditemukan.',
      isPrimaryDevice,
      oldestActiveDeviceUuid,
      unaddedCandidateDevices: [],
    };
  }

  const candidateSecondaryDevices = sortedDevices.filter(
    (d) =>
      d.status?.trim().toUpperCase() === 'ACTIVE' &&
      d.is_trusted === true &&
      normalizeUuidLower(d.device_uuid) !== cleanCallingUuid
  );

  if (candidateSecondaryDevices.length === 0) {
    return {
      eligibleToInitiate: false,
      reason: 'NO_SECONDARY_TRUSTED_DEVICE',
      isPrimaryDevice,
      oldestActiveDeviceUuid,
      unaddedCandidateDevices: [],
    };
  }

  const removedUuids = new Set<string>();
  for (const c of allCommits) {
    if (
      c.status === 'ACTIVE' &&
      (c.commit_type ?? 'ADD').toUpperCase() === 'REMOVE' &&
      c.removed_device_uuid
    ) {
      removedUuids.add(normalizeUuidLower(c.removed_device_uuid));
    }
  }

  const existingMlsMemberDeviceUuids = new Set<string>();
  existingMlsMemberDeviceUuids.add(cleanCallingUuid);
  if (oldestActiveDeviceUuid && !removedUuids.has(oldestActiveDeviceUuid)) {
    existingMlsMemberDeviceUuids.add(oldestActiveDeviceUuid);
  }

  for (const c of allCommits) {
    if (c.status === 'ACTIVE') {
      if (c.sender_device_uuid) {
        const sender = normalizeUuidLower(c.sender_device_uuid);
        if (!removedUuids.has(sender)) {
          existingMlsMemberDeviceUuids.add(sender);
        }
      }
      if (c.added_device_uuid && (c.commit_type ?? 'ADD').toUpperCase() !== 'REMOVE') {
        const added = normalizeUuidLower(c.added_device_uuid);
        if (!removedUuids.has(added)) {
          existingMlsMemberDeviceUuids.add(added);
        }
      }
    }
  }

  for (const memberUuid of input.localMlsMemberDeviceUuids ?? []) {
    const clean = normalizeUuidLower(memberUuid);
    if (clean && !removedUuids.has(clean)) {
      existingMlsMemberDeviceUuids.add(clean);
    }
  }

  const unaddedCandidates = candidateSecondaryDevices.filter(
    (d) => !existingMlsMemberDeviceUuids.has(normalizeUuidLower(d.device_uuid))
  );

  if (unaddedCandidates.length === 0) {
    return {
      eligibleToInitiate: false,
      reason: 'ALL_TRUSTED_DEVICES_ALREADY_MEMBERS',
      isPrimaryDevice,
      oldestActiveDeviceUuid,
      unaddedCandidateDevices: [],
    };
  }

  const callingIdx = sortedDevices.findIndex(
    (d) => normalizeUuidLower(d.device_uuid) === cleanCallingUuid
  );
  const olderActiveMlsMemberCount =
    callingIdx > 0
      ? sortedDevices
          .slice(0, callingIdx)
          .filter(
            (d) =>
              d.status?.trim().toUpperCase() === 'ACTIVE' &&
              d.is_trusted === true &&
              existingMlsMemberDeviceUuids.has(normalizeUuidLower(d.device_uuid))
          ).length
      : 0;

  return {
    eligibleToInitiate: true,
    targetDevice: unaddedCandidates[0],
    isPrimaryDevice,
    oldestActiveDeviceUuid,
    shouldYieldBeforeCommit: olderActiveMlsMemberCount > 0,
    olderActiveMlsMemberCount,
    unaddedCandidateDevices: unaddedCandidates,
  };
}

/**
 * Produces structured human-readable diagnostics for a device currently in Read-Only History mode.
 */
export function evaluateMultiDeviceReadOnlyStatus(
  input: EvaluateMultiDeviceReadOnlyStatusInput
): MultiDeviceReadOnlyDiagnostics {
  const cleanCurrentUuid = normalizeUuidLower(input.currentDeviceUuid);
  const sortedDevices = sortActiveDevicesOldestFirst(
    (input.activeDevices || []).filter(
      (d) => d.status?.trim().toUpperCase() === 'ACTIVE' && d.is_trusted === true
    )
  );
  const primaryCandidateUuid = sortedDevices[0]
    ? normalizeUuidLower(sortedDevices[0].device_uuid)
    : undefined;

  const activePeerDevices: MultiDeviceReadOnlyDiagnosticPeer[] = sortedDevices
    .filter((d) => normalizeUuidLower(d.device_uuid) !== cleanCurrentUuid)
    .map((d) => ({
      device_uuid: d.device_uuid,
      device_name: d.device_name || 'Perangkat Terpercaya',
      registered_at: d.registered_at,
      is_primary_candidate: normalizeUuidLower(d.device_uuid) === primaryCandidateUuid,
    }));

  const hasMultipleOlderActiveDevices = activePeerDevices.length > 1;

  if (input.hasActiveKeyPackageOnServer === false) {
    return {
      code: 'KEY_PACKAGE_NOT_READY',
      summary:
        'Perangkat ini belum memiliki KeyPackage aktif di server untuk menerima MLS Welcome.',
      guidance:
        'Muat ulang halaman atau buka menu Perangkat untuk memastikan KeyPackage perangkat ini sudah dipublikasikan.',
      activePeerDevices,
      hasMultipleOlderActiveDevices,
    };
  }

  const pendingCommits = (input.roomCommits || []).filter((c) => c.status === 'PENDING_ACKS');
  const pendingAddForMe = pendingCommits.find(
    (c) => normalizeUuidLower(c.added_device_uuid) === cleanCurrentUuid
  );
  const blockingPendingCommit = pendingAddForMe ?? pendingCommits[0];

  if (blockingPendingCommit) {
    const senderUuidLower = normalizeUuidLower(blockingPendingCommit.sender_device_uuid);
    const senderInfo = (input.activeDevices || []).find(
      (d) => normalizeUuidLower(d.device_uuid) === senderUuidLower
    );
    const senderName = senderInfo?.device_name || null;
    const senderLabel = senderName ? ` oleh ${senderName}` : '';

    if (pendingAddForMe) {
      return {
        code: 'AWAITING_COMMIT_ACKS',
        summary: `Commit penambahan MLS (Epoch ${blockingPendingCommit.from_epoch} -> ${blockingPendingCommit.to_epoch}) sudah diterbitkan${senderLabel}, menunggu konfirmasi ACK dari perangkat aktif lain dan lawan bicara.`,
        guidance:
          'Buka ruang obrolan ini pada perangkat aktif Anda yang lain (dan pastikan lawan bicara juga membuka ruang ini). Jika ada perangkat lama yang sudah hilang/tidak dapat diakses, cabut perangkat tersebut melalui menu Perangkat.',
        pendingCommitUuid: blockingPendingCommit.commit_uuid,
        pendingCommitSenderDeviceUuid: blockingPendingCommit.sender_device_uuid ?? null,
        pendingCommitSenderDeviceName: senderName,
        pendingCommitToEpoch: String(blockingPendingCommit.to_epoch),
        activePeerDevices,
        hasMultipleOlderActiveDevices,
      };
    }

    return {
      code: 'AWAITING_COMMIT_ACKS',
      summary: `Terdapat transisi kunci MLS lain (Epoch ${blockingPendingCommit.from_epoch} -> ${blockingPendingCommit.to_epoch}) yang masih menunggu ACK sehingga penambahan perangkat ini sedang mengantre.`,
      guidance:
        'Selesaikan konfirmasi pada perangkat aktif yang masih terhubung, atau cabut perangkat lama yang sudah tidak dapat diakses melalui menu Perangkat.',
      pendingCommitUuid: blockingPendingCommit.commit_uuid,
      pendingCommitSenderDeviceUuid: blockingPendingCommit.sender_device_uuid ?? null,
      pendingCommitSenderDeviceName: senderName,
      pendingCommitToEpoch: String(blockingPendingCommit.to_epoch),
      activePeerDevices,
      hasMultipleOlderActiveDevices,
    };
  }

  if (activePeerDevices.length > 0) {
    const peerLabels = activePeerDevices.map((d) =>
      d.is_primary_candidate ? `${d.device_name} (Primer)` : d.device_name
    );
    return {
      code: 'AWAITING_ADD_COMMIT_FROM_ACTIVE_DEVICES',
      summary: `Belum ada MLS Commit ADD untuk perangkat ini. Menunggu perangkat aktif tepercaya Anda (${peerLabels.join(', ')}) membuka ruang obrolan atau menyelesaikan sinkronisasi otomatis.`,
      guidance:
        'Jika salah satu perangkat tersebut sedang membuka ruang chat ini, tunggu beberapa detik hingga sinkronisasi otomatis berjalan. Jika ada perangkat lama yang sudah tidak dapat diakses lagi, klik "Kelola Perangkat" untuk mencabutnya.',
      activePeerDevices,
      hasMultipleOlderActiveDevices,
    };
  }

  return {
    code: 'NO_OTHER_ACTIVE_TRUSTED_DEVICES',
    summary:
      'Tidak ditemukan perangkat tepercaya aktif lain yang memegang sesi MLS untuk ruang obrolan ini.',
    guidance:
      'Periksa status perangkat melalui menu Perangkat atau lakukan inisiasi sesi generasi baru bersama lawan bicara.',
    activePeerDevices,
    hasMultipleOlderActiveDevices,
  };
}

