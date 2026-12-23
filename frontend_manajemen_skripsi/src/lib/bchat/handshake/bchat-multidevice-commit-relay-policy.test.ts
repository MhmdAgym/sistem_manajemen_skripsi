import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveMultiDeviceCommitAddPlan,
  evaluateMultiDeviceReadOnlyStatus,
  sortActiveDevicesOldestFirst,
  type PolicyActiveDeviceSummary,
  type PolicyCommitSummary,
} from './bchat-multidevice-commit-relay-policy';

const DEV_PRIMARY_UUID = '221e5c67-08fa-459c-b1fe-f90608650222';
const DEV_SECONDARY_UUID = '2b8c7665-e80f-4388-8384-bf9ddc5debc5';
const DEV_NEW_UUID = '57003f44-19fe-4ebe-abc8-aefac24006c6';

function makeDevices(): PolicyActiveDeviceSummary[] {
  return [
    {
      device_uuid: DEV_NEW_UUID,
      device_name: 'Chrome Device (Baru)',
      status: 'ACTIVE',
      is_trusted: true,
      registered_at: '2026-12-23T09:13:08Z',
    },
    {
      device_uuid: DEV_SECONDARY_UUID,
      device_name: 'Edge Device',
      status: 'ACTIVE',
      is_trusted: true,
      registered_at: '2026-11-18T15:28:10Z',
    },
    {
      device_uuid: DEV_PRIMARY_UUID,
      device_name: 'Chrome Device',
      status: 'ACTIVE',
      is_trusted: true,
      registered_at: '2026-11-14T13:32:28Z',
    },
  ];
}

describe('bchat-multidevice-commit-relay-policy', () => {
  it('sorts active devices strictly oldest-first regardless of API array order', () => {
    const sorted = sortActiveDevicesOldestFirst(makeDevices());
    assert.deepEqual(
      sorted.map((d) => d.device_uuid),
      [DEV_PRIMARY_UUID, DEV_SECONDARY_UUID, DEV_NEW_UUID]
    );
  });

  it('allows an active trusted secondary device (previously added via Commit ADD) to initiate Commit ADD for a newly paired device', () => {
    const commits: PolicyCommitSummary[] = [
      {
        commit_uuid: 'cb28f5a4-df01-4f89-986a-e39c9c8868dc',
        commit_type: 'ADD',
        from_epoch: '1',
        to_epoch: '2',
        status: 'ACTIVE',
        sender_device_uuid: DEV_PRIMARY_UUID,
        added_device_uuid: DEV_SECONDARY_UUID,
      },
    ];

    const plan = resolveMultiDeviceCommitAddPlan({
      callingDeviceUuid: DEV_SECONDARY_UUID,
      activeDevices: makeDevices(),
      allCommits: commits,
      currentEpoch: 2,
      localMlsMemberDeviceUuids: [DEV_SECONDARY_UUID],
    });

    assert.equal(plan.eligibleToInitiate, true);
    assert.equal(plan.targetDevice?.device_uuid, DEV_NEW_UUID);
    assert.equal(plan.isPrimaryDevice, false);
    assert.equal(plan.shouldYieldBeforeCommit, true);
    assert.equal(plan.olderActiveMlsMemberCount, 1);
    assert.equal(plan.unaddedCandidateDevices.length, 1);
  });

  it('gives zero yield when the oldest primary device initiates Commit ADD', () => {
    const plan = resolveMultiDeviceCommitAddPlan({
      callingDeviceUuid: DEV_PRIMARY_UUID,
      activeDevices: makeDevices(),
      allCommits: [
        {
          commit_uuid: 'cb28f5a4-df01-4f89-986a-e39c9c8868dc',
          commit_type: 'ADD',
          from_epoch: '1',
          to_epoch: '2',
          status: 'ACTIVE',
          sender_device_uuid: DEV_PRIMARY_UUID,
          added_device_uuid: DEV_SECONDARY_UUID,
        },
      ],
      currentEpoch: 2,
    });

    assert.equal(plan.eligibleToInitiate, true);
    assert.equal(plan.targetDevice?.device_uuid, DEV_NEW_UUID);
    assert.equal(plan.isPrimaryDevice, true);
    assert.equal(plan.shouldYieldBeforeCommit, false);
    assert.equal(plan.olderActiveMlsMemberCount, 0);
  });

  it('does not re-add a device already present via ratchet-tree localMlsMemberDeviceUuids', () => {
    const plan = resolveMultiDeviceCommitAddPlan({
      callingDeviceUuid: DEV_SECONDARY_UUID,
      activeDevices: makeDevices(),
      allCommits: [
        {
          commit_uuid: 'cb28f5a4-df01-4f89-986a-e39c9c8868dc',
          commit_type: 'ADD',
          from_epoch: '1',
          to_epoch: '2',
          status: 'ACTIVE',
          sender_device_uuid: DEV_PRIMARY_UUID,
          added_device_uuid: DEV_SECONDARY_UUID,
        },
      ],
      currentEpoch: 2,
      localMlsMemberDeviceUuids: [DEV_SECONDARY_UUID, DEV_PRIMARY_UUID, DEV_NEW_UUID],
    });

    assert.equal(plan.eligibleToInitiate, false);
    if (plan.eligibleToInitiate) return;
    assert.equal(plan.reason, 'ALL_TRUSTED_DEVICES_ALREADY_MEMBERS');
  });

  it('fails closed when calling device is not ACTIVE or not trusted', () => {
    const devices = makeDevices().map((d) =>
      d.device_uuid === DEV_SECONDARY_UUID ? { ...d, is_trusted: false } : d
    );
    const plan = resolveMultiDeviceCommitAddPlan({
      callingDeviceUuid: DEV_SECONDARY_UUID,
      activeDevices: devices,
      allCommits: [],
      currentEpoch: 1,
    });

    assert.equal(plan.eligibleToInitiate, false);
    if (plan.eligibleToInitiate) return;
    assert.equal(plan.reason, 'CALLING_DEVICE_NOT_ACTIVE_TRUSTED');
  });

  it('blocks duplicate initiation cleanly when PENDING_ACKS transition already exists', () => {
    const plan = resolveMultiDeviceCommitAddPlan({
      callingDeviceUuid: DEV_SECONDARY_UUID,
      activeDevices: makeDevices(),
      allCommits: [
        {
          commit_uuid: '11111111-1111-4111-8111-111111111111',
          commit_type: 'ADD',
          from_epoch: '2',
          to_epoch: '3',
          status: 'PENDING_ACKS',
          sender_device_uuid: DEV_PRIMARY_UUID,
          added_device_uuid: DEV_NEW_UUID,
        },
      ],
      currentEpoch: 2,
    });

    assert.equal(plan.eligibleToInitiate, false);
    if (plan.eligibleToInitiate) return;
    assert.equal(plan.reason, 'TRANSITION_ALREADY_PENDING');
  });

  it('diagnoses AWAITING_ADD_COMMIT_FROM_ACTIVE_DEVICES with primary marker & revoke guidance when no commit exists', () => {
    const diag = evaluateMultiDeviceReadOnlyStatus({
      currentDeviceUuid: DEV_NEW_UUID,
      activeDevices: makeDevices(),
      roomCommits: [
        {
          commit_uuid: 'cb28f5a4-df01-4f89-986a-e39c9c8868dc',
          commit_type: 'ADD',
          from_epoch: '1',
          to_epoch: '2',
          status: 'ACTIVE',
          sender_device_uuid: DEV_PRIMARY_UUID,
          added_device_uuid: DEV_SECONDARY_UUID,
        },
      ],
    });

    assert.equal(diag.code, 'AWAITING_ADD_COMMIT_FROM_ACTIVE_DEVICES');
    assert.match(diag.summary, /Chrome Device \(Primer\)/);
    assert.match(diag.summary, /Edge Device/);
    assert.match(diag.guidance, /Kelola Perangkat/);
    assert.equal(diag.activePeerDevices.length, 2);
    assert.equal(diag.hasMultipleOlderActiveDevices, true);
  });

  it('diagnoses AWAITING_COMMIT_ACKS when a PENDING_ACKS Commit ADD exists for the new device', () => {
    const diag = evaluateMultiDeviceReadOnlyStatus({
      currentDeviceUuid: DEV_NEW_UUID,
      activeDevices: makeDevices(),
      roomCommits: [
        {
          commit_uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          commit_type: 'ADD',
          from_epoch: '2',
          to_epoch: '3',
          status: 'PENDING_ACKS',
          sender_device_uuid: DEV_SECONDARY_UUID,
          added_device_uuid: DEV_NEW_UUID,
        },
      ],
    });

    assert.equal(diag.code, 'AWAITING_COMMIT_ACKS');
    assert.equal(diag.pendingCommitUuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    assert.equal(diag.pendingCommitSenderDeviceName, 'Edge Device');
    assert.match(diag.summary, /Edge Device/);
    assert.match(diag.summary, /Epoch 2 -> 3/);
    assert.match(diag.guidance, /Perangkat/);
  });

  it('diagnoses NO_OTHER_ACTIVE_TRUSTED_DEVICES when no other active trusted device remains', () => {
    const diag = evaluateMultiDeviceReadOnlyStatus({
      currentDeviceUuid: DEV_NEW_UUID,
      activeDevices: [makeDevices()[0]],
      roomCommits: [],
    });

    assert.equal(diag.code, 'NO_OTHER_ACTIVE_TRUSTED_DEVICES');
    assert.equal(diag.activePeerDevices.length, 0);
  });
});

