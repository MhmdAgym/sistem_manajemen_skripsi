import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExportPdfFilename,
  generateChatHistoryPdfBytes,
} from './bchat-pdf-export';
import { applyMessageTimelineTransform } from '../message/bchat-message-payload';

test('generateChatHistoryPdfBytes produces a valid PDF 1.4 document with watermark & footer', async () => {
  const timeline = applyMessageTimelineTransform([
    {
      server_sequence: 1,
      message_uuid: '11111111-1111-4111-8111-111111111111',
      sender_id: 1604,
      epoch: 1,
      generation: 1,
      content_type: 1,
      is_self: true,
      plaintext: 'Silakan perbaiki metode pada BAB III.',
      client_sent_at: '2026-12-14T10:00:00',
      created_at: '2026-12-14T10:00:00',
    },
  ]);

  const bytes = await generateChatHistoryPdfBytes({
    tahap: 'proposal',
    pembimbingKe: 1,
    dosenName: 'Dr. Budi Santoso',
    mahasiswaName: 'Ahmad Hidayat',
    judulSkripsi: 'Analisis Sistem Kriptografi E2EE',
    messages: timeline,
    exportedAt: new Date('2026-12-14T11:00:00'),
  });

  const text = new TextDecoder().decode(bytes);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.ok(text.includes('DOKUMEN PRIVAT - B-CHAT UNUHA'));
  assert.ok(text.includes('Halaman 1 dari 1'));
  assert.ok(text.includes('Silakan perbaiki metode pada BAB III.'));

  const fname = buildExportPdfFilename('proposal', 'Dr. Budi Santoso', new Date('2026-12-14T11:00:00'));
  assert.equal(fname, 'Riwayat_Chat_Proposal_Dr_Budi_Santoso_20261214.pdf');
});

test('generateChatHistoryPdfBytes respects AbortSignal cancellation', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      generateChatHistoryPdfBytes({
        tahap: 'skripsi',
        dosenName: 'Dosen',
        mahasiswaName: 'Mahasiswa',
        judulSkripsi: 'Judul',
        messages: [],
        signal: controller.signal,
      }),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );
});

