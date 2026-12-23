/**
 * Mesin Pencarian Lokal Terenkripsi B-CHAT (B-CHAT-01 §9, B-CHAT-05 §7).
 *
 * Seluruh indeksasi dan pencocokan berjalan 100% di memori klien atas pesan yang
 * sudah didekripsi, tanpa mengirim kata kunci ke backend.
 */

import type { RenderedTimelineMessage } from '../message/bchat-message-payload';
import { parseAttachmentManifest } from '../attachment/bchat-attachment-manifest';

export type AttachmentSearchFilter = 'ALL' | 'HAS_ATTACHMENT' | 'PDF' | 'DOCX';

export interface LocalSearchCriteria {
  query: string;
  dateFrom?: string;
  dateTo?: string;
  attachmentFilter?: AttachmentSearchFilter;
}

export interface LocalSearchHit {
  messageUuid: string;
  serverSequence: number;
  snippet: string;
  matchedAttachmentNames: string[];
  createdAt: string | null;
}

function getMessageAttachmentNames(msg: RenderedTimelineMessage): string[] {
  if (msg.isDeleted || msg.content_type !== 2) return [];
  const manifest = parseAttachmentManifest(msg.displayPlaintext);
  if (!manifest) return [];
  return manifest.attachments.map((a) => a.fileName);
}

export function searchLocalMessages(
  messages: RenderedTimelineMessage[],
  criteria: LocalSearchCriteria
): LocalSearchHit[] {
  const cleanQuery = criteria.query.trim().toLowerCase();
  const filterMode = criteria.attachmentFilter || 'ALL';
  const fromMs = criteria.dateFrom ? Date.parse(`${criteria.dateFrom}T00:00:00`) : null;
  const toMs = criteria.dateTo ? Date.parse(`${criteria.dateTo}T23:59:59.999`) : null;

  const hits: LocalSearchHit[] = [];

  for (const msg of messages) {
    if (msg.isDeleted) continue;

    const tsIso = msg.created_at || msg.client_sent_at;
    const tsMs = tsIso ? Date.parse(tsIso) : NaN;
    if (fromMs !== null && Number.isFinite(fromMs) && (!Number.isFinite(tsMs) || tsMs < fromMs)) {
      continue;
    }
    if (toMs !== null && Number.isFinite(toMs) && (!Number.isFinite(tsMs) || tsMs > toMs)) {
      continue;
    }

    const attachmentNames = getMessageAttachmentNames(msg);
    if (filterMode === 'HAS_ATTACHMENT' && attachmentNames.length === 0) continue;
    if (filterMode === 'PDF' && !attachmentNames.some((n) => n.toLowerCase().endsWith('.pdf'))) continue;
    if (filterMode === 'DOCX' && !attachmentNames.some((n) => n.toLowerCase().endsWith('.docx'))) continue;

    let bodyText = msg.displayPlaintext || '';
    if (msg.content_type === 2) {
      const manifest = parseAttachmentManifest(msg.displayPlaintext);
      if (manifest) {
        bodyText = manifest.text || '';
      }
    }

    if (cleanQuery !== '') {
      const textMatched = bodyText.toLowerCase().includes(cleanQuery);
      const matchedAtts = attachmentNames.filter((n) => n.toLowerCase().includes(cleanQuery));
      if (!textMatched && matchedAtts.length === 0) {
        continue;
      }

      hits.push({
        messageUuid: msg.message_uuid,
        serverSequence: msg.server_sequence,
        snippet: bodyText || matchedAtts.join(', '),
        matchedAttachmentNames: matchedAtts,
        createdAt: tsIso,
      });
    } else {
      hits.push({
        messageUuid: msg.message_uuid,
        serverSequence: msg.server_sequence,
        snippet: bodyText || attachmentNames.join(', '),
        matchedAttachmentNames: attachmentNames,
        createdAt: tsIso,
      });
    }
  }

  return hits.sort((a, b) => b.serverSequence - a.serverSequence);
}
