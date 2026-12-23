/**
 * Preferensi UI & Notifikasi Lokal B-CHAT (B-CHAT-01 §10, §11, §19.12–19.16).
 */

export type BchatTextSizeOption = 'SMALL' | 'NORMAL' | 'LARGE';

export interface BchatNotificationSettings {
  inAppToast: boolean;
  browserNotification: boolean;
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  textSize: BchatTextSizeOption;
}

export interface BchatMuteLocalState {
  isPermanent: boolean;
  mutedUntilIso: string | null;
}

const PREFS_KEY = 'bchat_ui_preferences_v1';
const SCROLL_KEY_PREFIX = 'bchat_scroll_pos_v1:';
const PDF_VIEW_PREFIX = 'bchat_pdf_preview_v1:';

export const DEFAULT_BCHAT_PREFS: BchatNotificationSettings = {
  inAppToast: true,
  browserNotification: false,
  soundEnabled: true,
  vibrationEnabled: true,
  textSize: 'NORMAL',
};

export function loadBchatUiPreferences(): BchatNotificationSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_BCHAT_PREFS };
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_BCHAT_PREFS };
    const parsed = JSON.parse(raw) as Partial<BchatNotificationSettings>;
    return {
      inAppToast: typeof parsed.inAppToast === 'boolean' ? parsed.inAppToast : true,
      browserNotification:
        typeof parsed.browserNotification === 'boolean' ? parsed.browserNotification : false,
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      vibrationEnabled:
        typeof parsed.vibrationEnabled === 'boolean' ? parsed.vibrationEnabled : true,
      textSize:
        parsed.textSize === 'SMALL' || parsed.textSize === 'LARGE' ? parsed.textSize : 'NORMAL',
    };
  } catch {
    return { ...DEFAULT_BCHAT_PREFS };
  }
}

export function saveBchatUiPreferences(prefs: BchatNotificationSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Abaikan
  }
}

export function getTextSizeCssClass(size: BchatTextSizeOption): string {
  switch (size) {
    case 'SMALL':
      return 'text-[12px] leading-relaxed';
    case 'LARGE':
      return 'text-[15px] leading-relaxed';
    default:
      return 'text-[13px] leading-relaxed';
  }
}

export function isRoomCurrentlyMuted(
  mute: { is_permanent?: boolean; muted_until?: string | null } | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!mute) return false;
  if (mute.is_permanent) return true;
  if (!mute.muted_until) return false;
  const untilMs = Date.parse(mute.muted_until);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

export function buildSafeGenericNotificationBody(
  senderName: string,
  tahapLabel: string
): { title: string; body: string } {
  // B-CHAT-01 §10.2: DILARANG menampilkan isi pesan atau nama berkas di notifikasi!
  return {
    title: `${senderName} — ${tahapLabel}`,
    body: 'Mengirim pesan baru.',
  };
}

export interface IncomingMessageUiEffectsInput {
  contentType: number;
  isSelf: boolean;
  isRoomMuted: boolean;
  showScrollBottom: boolean;
}

export interface IncomingMessageUiEffects {
  shouldSendDeliveredReceipt: boolean;
  shouldTriggerNotification: boolean;
  shouldIncrementUnreadCounter: boolean;
  shouldAutoScroll: boolean;
}

export function resolveIncomingMessageUiEffects(
  params: IncomingMessageUiEffectsInput
): IncomingMessageUiEffects {
  const isControlMessage = params.contentType === 3;
  return {
    shouldSendDeliveredReceipt: !params.isSelf,
    shouldTriggerNotification: !isControlMessage && !params.isSelf && !params.isRoomMuted,
    shouldIncrementUnreadCounter: !isControlMessage && params.showScrollBottom,
    shouldAutoScroll: !isControlMessage && !params.showScrollBottom,
  };
}

export function saveRoomScrollOffset(userId: number, roomUuid: string, scrollTop: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      `${SCROLL_KEY_PREFIX}${userId}:${roomUuid.toLowerCase()}`,
      String(Math.max(0, Math.round(scrollTop)))
    );
  } catch {
    // Abaikan
  }
}

export function loadRoomScrollOffset(userId: number, roomUuid: string): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(
      `${SCROLL_KEY_PREFIX}${userId}:${roomUuid.toLowerCase()}`
    );
    if (!raw) return null;
    const val = Number(raw);
    return Number.isFinite(val) && val >= 0 ? val : null;
  } catch {
    return null;
  }
}

export function savePdfPreviewState(
  attachmentUuid: string,
  state: { page: number; zoom: number }
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      `${PDF_VIEW_PREFIX}${attachmentUuid.toLowerCase()}`,
      JSON.stringify(state)
    );
  } catch {
    // Abaikan
  }
}

export function loadPdfPreviewState(attachmentUuid: string): { page: number; zoom: number } {
  if (typeof window === 'undefined') return { page: 1, zoom: 100 };
  try {
    const raw = window.localStorage.getItem(`${PDF_VIEW_PREFIX}${attachmentUuid.toLowerCase()}`);
    if (!raw) return { page: 1, zoom: 100 };
    const parsed = JSON.parse(raw) as { page?: number; zoom?: number };
    return {
      page: typeof parsed.page === 'number' && parsed.page >= 1 ? parsed.page : 1,
      zoom: typeof parsed.zoom === 'number' && parsed.zoom >= 50 && parsed.zoom <= 200 ? parsed.zoom : 100,
    };
  } catch {
    return { page: 1, zoom: 100 };
  }
}

