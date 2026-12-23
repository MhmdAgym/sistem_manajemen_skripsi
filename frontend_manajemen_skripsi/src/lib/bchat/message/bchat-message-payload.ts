/**
 * B-CHAT Encrypted Message Payload Codec & Timeline State Transformer.
 *
 * Mengenkode & mendekode fitur Reply, Edit (maks. 10 menit), Delete, dan Link Preview
 * di dalam payload terenkripsi MLS sehingga server hanya melihat ciphertext opak.
 *
 * Kompatibel penuh ke belakang: pesan plaintext lama tanpa JSON envelope tetap
 * diparse sebagai pesan teks normal.
 */

export interface BchatReplyRef {
  messageUuid: string;
  senderId: number;
  excerpt: string;
}

export interface BchatEmbeddedLinkPreview {
  url: string;
  title?: string;
  description?: string;
  domain: string;
}

export type BchatInnerMessagePayload =
  | {
      __bchat_v: 2;
      kind: 'CHAT';
      text: string;
      replyTo?: BchatReplyRef;
      linkPreview?: BchatEmbeddedLinkPreview;
    }
  | {
      __bchat_v: 2;
      kind: 'EDIT';
      targetMessageUuid: string;
      text: string;
    }
  | {
      __bchat_v: 2;
      kind: 'DELETE';
      targetMessageUuid: string;
    };

export interface TimelineSourceMessage {
  server_sequence: number;
  message_uuid: string;
  sender_id: number;
  epoch: number;
  generation: number;
  content_type: number;
  is_self: boolean;
  plaintext: string;
  client_sent_at: string | null;
  created_at: string | null;
  delivery_status?: 'SENT' | 'DELIVERED' | 'READ';
  error?: string;
}

export interface RenderedTimelineMessage extends TimelineSourceMessage {
  displayPlaintext: string;
  isEdited: boolean;
  isDeleted: boolean;
  replyTo?: BchatReplyRef;
  linkPreview?: BchatEmbeddedLinkPreview;
}

export const EDIT_WINDOW_MS = 10 * 60 * 1000;

export function encodeChatInnerPayload(params: {
  text: string;
  replyTo?: BchatReplyRef;
  linkPreview?: BchatEmbeddedLinkPreview;
}): string {
  if (!params.replyTo && !params.linkPreview) {
    return params.text;
  }

  const envelope: BchatInnerMessagePayload = {
    __bchat_v: 2,
    kind: 'CHAT',
    text: params.text,
    ...(params.replyTo ? { replyTo: params.replyTo } : {}),
    ...(params.linkPreview ? { linkPreview: params.linkPreview } : {}),
  };

  return JSON.stringify(envelope);
}

export function encodeEditControlPayload(targetMessageUuid: string, newText: string): string {
  const envelope: BchatInnerMessagePayload = {
    __bchat_v: 2,
    kind: 'EDIT',
    targetMessageUuid: targetMessageUuid.toLowerCase().trim(),
    text: newText,
  };
  return JSON.stringify(envelope);
}

export function encodeDeleteControlPayload(targetMessageUuid: string): string {
  const envelope: BchatInnerMessagePayload = {
    __bchat_v: 2,
    kind: 'DELETE',
    targetMessageUuid: targetMessageUuid.toLowerCase().trim(),
  };
  return JSON.stringify(envelope);
}

export function decodeInnerMessagePayload(rawPlaintext: string): BchatInnerMessagePayload | null {
  if (!rawPlaintext || rawPlaintext[0] !== '{') {
    return null;
  }

  try {
    const parsed = JSON.parse(rawPlaintext) as Record<string, unknown>;
    if (parsed.__bchat_v !== 2 || typeof parsed.kind !== 'string') {
      return null;
    }

    if (parsed.kind === 'CHAT' && typeof parsed.text === 'string') {
      const replyRaw = parsed.replyTo as Record<string, unknown> | undefined;
      const previewRaw = parsed.linkPreview as Record<string, unknown> | undefined;

      const replyTo: BchatReplyRef | undefined =
        replyRaw &&
        typeof replyRaw.messageUuid === 'string' &&
        typeof replyRaw.senderId === 'number' &&
        typeof replyRaw.excerpt === 'string'
          ? {
              messageUuid: replyRaw.messageUuid,
              senderId: replyRaw.senderId,
              excerpt: replyRaw.excerpt.slice(0, 180),
            }
          : undefined;

      const linkPreview: BchatEmbeddedLinkPreview | undefined =
        previewRaw &&
        typeof previewRaw.url === 'string' &&
        typeof previewRaw.domain === 'string'
          ? {
              url: previewRaw.url,
              domain: previewRaw.domain,
              title: typeof previewRaw.title === 'string' ? previewRaw.title : undefined,
              description:
                typeof previewRaw.description === 'string' ? previewRaw.description : undefined,
            }
          : undefined;

      return {
        __bchat_v: 2,
        kind: 'CHAT',
        text: parsed.text,
        replyTo,
        linkPreview,
      };
    }

    if (
      parsed.kind === 'EDIT' &&
      typeof parsed.targetMessageUuid === 'string' &&
      typeof parsed.text === 'string'
    ) {
      return {
        __bchat_v: 2,
        kind: 'EDIT',
        targetMessageUuid: parsed.targetMessageUuid.toLowerCase().trim(),
        text: parsed.text,
      };
    }

    if (parsed.kind === 'DELETE' && typeof parsed.targetMessageUuid === 'string') {
      return {
        __bchat_v: 2,
        kind: 'DELETE',
        targetMessageUuid: parsed.targetMessageUuid.toLowerCase().trim(),
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function isWithinEditWindow(createdAtIso: string | null | undefined, nowMs = Date.now()): boolean {
  if (!createdAtIso) return false;
  const createdMs = Date.parse(createdAtIso);
  if (!Number.isFinite(createdMs)) return false;
  const diff = nowMs - createdMs;
  return diff >= -60_000 && diff <= EDIT_WINDOW_MS;
}

/**
 * Mentransformasikan daftar pesan mentah terenkripsi/terdekripsi menjadi daftar timeline tampil:
 * - Menangani envelope CHAT/EDIT/DELETE.
 * - Verifikasi kepemilikan (sender_id) & jendela waktu server (<= 10 menit) untuk EDIT secara fail-closed.
 * - Menghapus pesan kontrol mentah dari stream bubble.
 * - Mengganti pesan yang dihapus menjadi tombstone dan membuang teks/lampiran asli.
 */
export function applyMessageTimelineTransform(
  items: TimelineSourceMessage[]
): RenderedTimelineMessage[] {
  const ordered = [...items].sort((a, b) => a.server_sequence - b.server_sequence);
  const byUuid = new Map<string, RenderedTimelineMessage>();
  const controls: Array<{ item: TimelineSourceMessage; payload: Extract<BchatInnerMessagePayload, { kind: 'EDIT' | 'DELETE' }> }> = [];

  for (const item of ordered) {
    const decoded = decodeInnerMessagePayload(item.plaintext);

    if (decoded && (decoded.kind === 'EDIT' || decoded.kind === 'DELETE')) {
      controls.push({ item, payload: decoded });
      continue;
    }

    const baseText = decoded && decoded.kind === 'CHAT' ? decoded.text : item.plaintext;
    byUuid.set(item.message_uuid.toLowerCase(), {
      ...item,
      plaintext: baseText,
      displayPlaintext: baseText,
      isEdited: false,
      isDeleted: false,
      replyTo: decoded?.kind === 'CHAT' ? decoded.replyTo : undefined,
      linkPreview: decoded?.kind === 'CHAT' ? decoded.linkPreview : undefined,
    });
  }

  for (const ctrl of controls) {
    const target = byUuid.get(ctrl.payload.targetMessageUuid);
    if (!target) continue;
    // Fail-closed: hanya pemilik asli pesan yang boleh menyunting/menghapus
    if (target.sender_id !== ctrl.item.sender_id) continue;

    if (ctrl.payload.kind === 'DELETE') {
      target.isDeleted = true;
      target.isEdited = false;
      target.content_type = 1;
      target.linkPreview = undefined;
      target.plaintext = 'Pesan ini telah dihapus';
      target.displayPlaintext = 'Pesan ini telah dihapus';
      continue;
    }

    if (ctrl.payload.kind === 'EDIT' && !target.isDeleted) {
      const targetTs = target.created_at || target.client_sent_at;
      const editTs = ctrl.item.created_at || ctrl.item.client_sent_at;
      if (!targetTs || !editTs) continue;
      const deltaMs = Date.parse(editTs) - Date.parse(targetTs);
      if (!Number.isFinite(deltaMs) || deltaMs < -60_000 || deltaMs > EDIT_WINDOW_MS) {
        continue;
      }
      target.isEdited = true;
      target.plaintext = ctrl.payload.text;
      target.displayPlaintext = ctrl.payload.text;
    }
  }

  return Array.from(byUuid.values()).sort((a, b) => a.server_sequence - b.server_sequence);
}

/**
 * Format pemisah tanggal obrolan: Hari ini, Kemarin, atau Senin, 2 November 2026 (B-CHAT-01 §5.3).
 */
export function formatChatDateDivider(isoTimestamp: string | null | undefined, now = new Date()): string {
  if (!isoTimestamp) return 'Tanggal tidak diketahui';
  const target = new Date(isoTimestamp);
  if (Number.isNaN(target.getTime())) return 'Tanggal tidak diketahui';

  const dayKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (dayKey(target) === dayKey(now)) return 'Hari ini';
  if (dayKey(target) === dayKey(yesterday)) return 'Kemarin';

  return target.toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export function getCalendarDayKey(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return 'unknown';
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return 'unknown';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function shouldGroupConsecutiveMessages(
  prev: RenderedTimelineMessage | undefined,
  curr: RenderedTimelineMessage
): boolean {
  if (!prev) return false;
  if (prev.sender_id !== curr.sender_id) return false;
  if (prev.isDeleted || curr.isDeleted) return false;

  const prevTs = prev.created_at || prev.client_sent_at;
  const currTs = curr.created_at || curr.client_sent_at;
  if (!prevTs || !currTs) return false;
  if (getCalendarDayKey(prevTs) !== getCalendarDayKey(currTs)) return false;

  const delta = Date.parse(currTs) - Date.parse(prevTs);
  return Number.isFinite(delta) && delta >= 0 && delta <= 5 * 60 * 1000;
}

export function formatMultiSelectCopyText(
  messages: RenderedTimelineMessage[],
  resolveSenderName: (msg: RenderedTimelineMessage) => string
): string {
  return [...messages]
    .sort((a, b) => a.server_sequence - b.server_sequence)
    .map((msg) => {
      const ts = msg.created_at || msg.client_sent_at;
      const d = ts ? new Date(ts) : null;
      const hhmm =
        d && !Number.isNaN(d.getTime())
          ? `${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`
          : '--.--';
      const sender = resolveSenderName(msg);
      const body = msg.isDeleted
        ? 'Pesan ini telah dihapus'
        : msg.displayPlaintext || '[Lampiran Terenkripsi]';
      return `${sender} (${hhmm}): ${body}`;
    })
    .join('\n');
}

export function formatWelcomeStageNotice(tahap: string, isLecturerViewer: boolean): string {
  const cleanTahap = tahap.trim().toLowerCase() === 'skripsi' ? 'Skripsi' : 'Proposal';
  const partnerLabel = isLecturerViewer ? 'Mahasiswa' : 'Dosen Pembimbing';
  if (cleanTahap === 'Proposal') {
    return `Selamat datang di ruang bimbingan Proposal. Anda dapat berdiskusi dengan ${partnerLabel} secara langsung di sini.`;
  }
  return `Selamat datang di ruang bimbingan Skripsi. Anda dapat berdiskusi dengan ${partnerLabel} secara langsung di sini.`;
}

