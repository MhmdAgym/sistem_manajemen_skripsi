import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMessageTimelineTransform,
  encodeChatInnerPayload,
  encodeDeleteControlPayload,
  encodeEditControlPayload,
  formatChatDateDivider,
  formatMultiSelectCopyText,
  formatWelcomeStageNotice,
  isWithinEditWindow,
  shouldGroupConsecutiveMessages,
} from './bchat-message-payload';

test('applyMessageTimelineTransform enforces ownership & 10-minute server window for EDIT', () => {
  const baseTs = '2026-12-14T10:00:00.000Z';
  const validEditTs = '2026-12-14T10:08:00.000Z';
  const expiredEditTs = '2026-12-14T10:12:00.000Z';

  const result = applyMessageTimelineTransform([
    {
      server_sequence: 1,
      message_uuid: '11111111-1111-4111-8111-111111111111',
      sender_id: 1604,
      epoch: 1,
      generation: 1,
      content_type: 1,
      is_self: true,
      plaintext: 'Pesan awal',
      client_sent_at: baseTs,
      created_at: baseTs,
    },
    {
      server_sequence: 2,
      message_uuid: '22222222-2222-4222-8222-222222222222',
      sender_id: 1605, // Bukan pengirim!
      epoch: 1,
      generation: 1,
      content_type: 3,
      is_self: false,
      plaintext: encodeEditControlPayload('11111111-1111-4111-8111-111111111111', 'Pembajakan'),
      client_sent_at: validEditTs,
      created_at: validEditTs,
    },
    {
      server_sequence: 3,
      message_uuid: '33333333-3333-4333-8333-333333333333',
      sender_id: 1604,
      epoch: 1,
      generation: 1,
      content_type: 3,
      is_self: true,
      plaintext: encodeEditControlPayload('11111111-1111-4111-8111-111111111111', 'Revisi sah'),
      client_sent_at: validEditTs,
      created_at: validEditTs,
    },
    {
      server_sequence: 4,
      message_uuid: '44444444-4444-4444-8444-444444444444',
      sender_id: 1604,
      epoch: 1,
      generation: 1,
      content_type: 3,
      is_self: true,
      plaintext: encodeEditControlPayload('11111111-1111-4111-8111-111111111111', 'Terlambat'),
      client_sent_at: validEditTs, // Sender tried spoofing client timestamp
      created_at: expiredEditTs, // Server timestamp > 10m
    },
  ]);

  assert.equal(result.length, 1);
  assert.equal(result[0].displayPlaintext, 'Revisi sah');
  assert.equal(result[0].isEdited, true);
  assert.equal(result[0].isDeleted, false);
});

test('applyMessageTimelineTransform replaces deleted message & preserves reply metadata', () => {
  const result = applyMessageTimelineTransform([
    {
      server_sequence: 1,
      message_uuid: '11111111-1111-4111-8111-111111111111',
      sender_id: 1604,
      epoch: 1,
      generation: 1,
      content_type: 2,
      is_self: true,
      plaintext: encodeChatInnerPayload({
        text: 'Draft BAB 1',
        replyTo: { messageUuid: '0000', senderId: 1605, excerpt: 'Kirim draft' },
      }),
      client_sent_at: '2026-12-14T10:00:00.000Z',
      created_at: '2026-12-14T10:00:00.000Z',
    },
    {
      server_sequence: 2,
      message_uuid: '22222222-2222-4222-8222-222222222222',
      sender_id: 1604,
      epoch: 1,
      generation: 1,
      content_type: 3,
      is_self: true,
      plaintext: encodeDeleteControlPayload('11111111-1111-4111-8111-111111111111'),
      client_sent_at: '2026-12-14T10:05:00.000Z',
      created_at: '2026-12-14T10:05:00.000Z',
    },
  ]);

  assert.equal(result[0].isDeleted, true);
  assert.equal(result[0].content_type, 1);
  assert.equal(result[0].displayPlaintext, 'Pesan ini telah dihapus');
});

test('date dividers, grouping, copy format, and edit window behave deterministically', () => {
  const now = new Date('2026-12-14T12:00:00');
  assert.equal(formatChatDateDivider('2026-12-14T08:00:00', now), 'Hari ini');
  assert.equal(formatChatDateDivider('2026-12-13T18:00:00', now), 'Kemarin');
  assert.ok(isWithinEditWindow('2026-12-14T11:55:00.000Z', Date.parse('2026-12-14T12:00:00.000Z')));
  assert.ok(!isWithinEditWindow('2026-12-14T11:45:00.000Z', Date.parse('2026-12-14T12:00:00.000Z')));

  const [m1, m2] = applyMessageTimelineTransform([
    {
      server_sequence: 1,
      message_uuid: 'a',
      sender_id: 1,
      epoch: 1,
      generation: 1,
      content_type: 1,
      is_self: true,
      plaintext: 'Halo',
      client_sent_at: '2026-12-14T09:10:00',
      created_at: '2026-12-14T09:10:00',
    },
    {
      server_sequence: 2,
      message_uuid: 'b',
      sender_id: 1,
      epoch: 1,
      generation: 1,
      content_type: 1,
      is_self: true,
      plaintext: 'Dokumen sudah diunggah',
      client_sent_at: '2026-12-14T09:12:00',
      created_at: '2026-12-14T09:12:00',
    },
  ]);

  assert.equal(shouldGroupConsecutiveMessages(m1, m2), true);
  const copied = formatMultiSelectCopyText([m2, m1], () => 'Dosen');
  assert.equal(copied, 'Dosen (09.10): Halo\nDosen (09.12): Dokumen sudah diunggah');
  assert.match(formatWelcomeStageNotice('proposal', false), /bimbingan Proposal/);
  assert.match(formatWelcomeStageNotice('skripsi', true), /bimbingan Skripsi/);
});

