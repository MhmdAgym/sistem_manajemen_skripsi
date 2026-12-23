import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSafeGenericNotificationBody,
  getTextSizeCssClass,
  isRoomCurrentlyMuted,
  resolveIncomingMessageUiEffects,
} from './bchat-ui-preferences';
import {
  applyMessageTimelineTransform,
  encodeDeleteControlPayload,
  encodeEditControlPayload,
} from '../message/bchat-message-payload';

test('buildSafeGenericNotificationBody never exposes plaintext or filenames', () => {
  const n = buildSafeGenericNotificationBody('Dr. Budi', 'Proposal');
  assert.equal(n.title, 'Dr. Budi — Proposal');
  assert.equal(n.body, 'Mengirim pesan baru.');
});

test('isRoomCurrentlyMuted evaluates permanent and timed mute accurately', () => {
  const now = Date.parse('2026-12-14T10:00:00.000Z');
  assert.equal(isRoomCurrentlyMuted({ is_permanent: true, muted_until: null }, now), true);
  assert.equal(
    isRoomCurrentlyMuted({ is_permanent: false, muted_until: '2026-12-14T11:00:00.000Z' }, now),
    true
  );
  assert.equal(
    isRoomCurrentlyMuted({ is_permanent: false, muted_until: '2026-12-14T09:00:00.000Z' }, now),
    false
  );
  assert.equal(getTextSizeCssClass('LARGE').includes('15px'), true);
});



test('resolveIncomingMessageUiEffects suppresses notification and counters for content_type 3 while preserving DELIVERED receipt', () => {
  const controlEffects = resolveIncomingMessageUiEffects({
    contentType: 3,
    isSelf: false,
    isRoomMuted: false,
    showScrollBottom: true,
  });
  assert.equal(controlEffects.shouldSendDeliveredReceipt, true);
  assert.equal(controlEffects.shouldTriggerNotification, false);
  assert.equal(controlEffects.shouldIncrementUnreadCounter, false);
  assert.equal(controlEffects.shouldAutoScroll, false);

  const controlAtBottom = resolveIncomingMessageUiEffects({
    contentType: 3,
    isSelf: false,
    isRoomMuted: false,
    showScrollBottom: false,
  });
  assert.equal(controlAtBottom.shouldSendDeliveredReceipt, true);
  assert.equal(controlAtBottom.shouldTriggerNotification, false);
  assert.equal(controlAtBottom.shouldIncrementUnreadCounter, false);
  assert.equal(controlAtBottom.shouldAutoScroll, false);
});

test('resolveIncomingMessageUiEffects preserves notification, counter, auto-scroll, and DELIVERED for regular text & attachment messages', () => {
  for (const contentType of [1, 2]) {
    const scrolledUp = resolveIncomingMessageUiEffects({
      contentType,
      isSelf: false,
      isRoomMuted: false,
      showScrollBottom: true,
    });
    assert.equal(scrolledUp.shouldSendDeliveredReceipt, true);
    assert.equal(scrolledUp.shouldTriggerNotification, true);
    assert.equal(scrolledUp.shouldIncrementUnreadCounter, true);
    assert.equal(scrolledUp.shouldAutoScroll, false);

    const atBottom = resolveIncomingMessageUiEffects({
      contentType,
      isSelf: false,
      isRoomMuted: false,
      showScrollBottom: false,
    });
    assert.equal(atBottom.shouldSendDeliveredReceipt, true);
    assert.equal(atBottom.shouldTriggerNotification, true);
    assert.equal(atBottom.shouldIncrementUnreadCounter, false);
    assert.equal(atBottom.shouldAutoScroll, true);

    const muted = resolveIncomingMessageUiEffects({
      contentType,
      isSelf: false,
      isRoomMuted: true,
      showScrollBottom: true,
    });
    assert.equal(muted.shouldSendDeliveredReceipt, true);
    assert.equal(muted.shouldTriggerNotification, false);
    assert.equal(muted.shouldIncrementUnreadCounter, true);
  }
});

test('EDIT and DELETE control events update timeline without triggering notification side effects', () => {
  const t0 = '2026-12-14T10:00:00.000Z';
  const t1 = '2026-12-14T10:02:00.000Z';
  const t2 = '2026-12-14T10:03:00.000Z';

  const targetUuid = '11111111-1111-4111-8111-111111111111';
  const delTargetUuid = '22222222-2222-4222-8222-222222222222';

  const editedTimeline = applyMessageTimelineTransform([
    {
      server_sequence: 1,
      message_uuid: targetUuid,
      sender_id: 1605,
      epoch: 1,
      generation: 0,
      content_type: 1,
      is_self: false,
      plaintext: 'Teks awal',
      client_sent_at: t0,
      created_at: t0,
    },
    {
      server_sequence: 2,
      message_uuid: '33333333-3333-4333-8333-333333333333',
      sender_id: 1605,
      epoch: 1,
      generation: 1,
      content_type: 3,
      is_self: false,
      plaintext: encodeEditControlPayload(targetUuid, 'Teks revisi'),
      client_sent_at: t1,
      created_at: t1,
    },
  ]);

  assert.equal(editedTimeline.length, 1);
  assert.equal(editedTimeline[0].displayPlaintext, 'Teks revisi');
  assert.equal(editedTimeline[0].isEdited, true);

  const editUi = resolveIncomingMessageUiEffects({
    contentType: 3,
    isSelf: false,
    isRoomMuted: false,
    showScrollBottom: true,
  });
  assert.equal(editUi.shouldTriggerNotification, false);
  assert.equal(editUi.shouldIncrementUnreadCounter, false);
  assert.equal(editUi.shouldSendDeliveredReceipt, true);

  const deletedTimeline = applyMessageTimelineTransform([
    {
      server_sequence: 3,
      message_uuid: delTargetUuid,
      sender_id: 1605,
      epoch: 1,
      generation: 2,
      content_type: 2,
      is_self: false,
      plaintext: 'Lampiran',
      client_sent_at: t0,
      created_at: t0,
    },
    {
      server_sequence: 4,
      message_uuid: '44444444-4444-4444-8444-444444444444',
      sender_id: 1605,
      epoch: 1,
      generation: 3,
      content_type: 3,
      is_self: false,
      plaintext: encodeDeleteControlPayload(delTargetUuid),
      client_sent_at: t2,
      created_at: t2,
    },
  ]);

  assert.equal(deletedTimeline.length, 1);
  assert.equal(deletedTimeline[0].isDeleted, true);
  assert.equal(deletedTimeline[0].displayPlaintext, 'Pesan ini telah dihapus');

  const deleteUi = resolveIncomingMessageUiEffects({
    contentType: 3,
    isSelf: false,
    isRoomMuted: false,
    showScrollBottom: true,
  });
  assert.equal(deleteUi.shouldTriggerNotification, false);
  assert.equal(deleteUi.shouldIncrementUnreadCounter, false);
  assert.equal(deleteUi.shouldSendDeliveredReceipt, true);
});
