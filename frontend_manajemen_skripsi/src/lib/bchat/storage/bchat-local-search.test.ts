import test from 'node:test';
import assert from 'node:assert/strict';
import { searchLocalMessages } from './bchat-local-search';
import { applyMessageTimelineTransform } from '../message/bchat-message-payload';

test('searchLocalMessages filters by text, attachment extension, and date range', () => {
  const manifestJson = JSON.stringify({
    version: '1.0.0',
    type: 'ATTACHMENT_MANIFEST',
    text: 'Berikut revisi BAB 2 untuk diseminarkan',
    attachments: [
      {
        attachmentUuid: '11111111-1111-4111-8111-111111111111',
        uploadSessionId: '22222222-2222-4222-8222-222222222222',
        fileName: 'Revisi_Bab_2.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 12000,
        totalChunks: 1,
        fileHashSha256: 'a'.repeat(64),
        cekBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      },
    ],
  });

  const timeline = applyMessageTimelineTransform([
    {
      server_sequence: 1,
      message_uuid: 'u1',
      sender_id: 1,
      epoch: 1,
      generation: 1,
      content_type: 1,
      is_self: true,
      plaintext: 'Selamat pagi Pak',
      client_sent_at: '2026-12-10T09:00:00',
      created_at: '2026-12-10T09:00:00',
    },
    {
      server_sequence: 2,
      message_uuid: 'u2',
      sender_id: 1,
      epoch: 1,
      generation: 1,
      content_type: 2,
      is_self: true,
      plaintext: manifestJson,
      client_sent_at: '2026-12-14T10:00:00',
      created_at: '2026-12-14T10:00:00',
    },
  ]);

  const byText = searchLocalMessages(timeline, { query: 'revisi bab 2' });
  assert.equal(byText.length, 1);
  assert.equal(byText[0].messageUuid, 'u2');

  const byPdf = searchLocalMessages(timeline, { query: '', attachmentFilter: 'PDF' });
  assert.equal(byPdf.length, 1);

  const byDocx = searchLocalMessages(timeline, { query: '', attachmentFilter: 'DOCX' });
  assert.equal(byDocx.length, 0);

  const byDate = searchLocalMessages(timeline, { query: '', dateFrom: '2026-12-12', dateTo: '2026-12-15' });
  assert.equal(byDate.length, 1);
  assert.equal(byDate[0].messageUuid, 'u2');
});
