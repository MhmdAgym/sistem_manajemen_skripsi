/**
 * Mode Penggunaan Perangkat B-CHAT (B-CHAT-05A Konflik 7, B-CHAT-01 §14.1).
 *
 * - PRIVATE: Peramban pribadi; identitas perangkat dan histori terenkripsi lokal tetap
 *   dipertahankan di IndexedDB meskipun pengguna melakukan logout sesi akademik.
 * - PUBLIC: Peramban bersama/publik; saat logout, seluruh jejak riwayat chat, draf lokal,
 *   kunci sesi, dan preferensi B-CHAT dibersihkan secara menyeluruh (best-effort fail-safe).
 */

import { BCAT_DB_NAME } from '../storage/bchat-idb-schema';

export type BchatDeviceUsageMode = 'PRIVATE' | 'PUBLIC';

const SESSION_MODE_KEY = 'bchat_device_usage_mode_v1';

export function getDeviceUsageMode(): BchatDeviceUsageMode {
  if (typeof window === 'undefined') return 'PRIVATE';
  try {
    const val = window.sessionStorage.getItem(SESSION_MODE_KEY);
    return val === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE';
  } catch {
    return 'PRIVATE';
  }
}

export function setDeviceUsageMode(mode: BchatDeviceUsageMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(SESSION_MODE_KEY, mode);
  } catch {
    // Abaikan jika sessionStorage tidak tersedia
  }
}

export function extractBchatStorageKeysToClear(keys: string[]): string[] {
  return keys.filter(
    (k) =>
      k.startsWith('bchat_') ||
      k.startsWith('unuha_bchat_') ||
      k.startsWith('bchat:')
  );
}

/**
 * Membersihkan jejak penyimpanan lokal B-CHAT saat logout jika perangkat berada pada Mode Publik.
 */
export async function cleanupBchatOnLogoutIfPublic(): Promise<{
  mode: BchatDeviceUsageMode;
  cleaned: boolean;
}> {
  const mode = getDeviceUsageMode();
  if (mode !== 'PUBLIC') {
    return { mode, cleaned: false };
  }

  if (typeof window !== 'undefined') {
    try {
      const localKeys = extractBchatStorageKeysToClear(Object.keys(window.localStorage));
      for (const key of localKeys) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Abaikan
    }

    try {
      const sessionKeys = extractBchatStorageKeysToClear(Object.keys(window.sessionStorage));
      for (const key of sessionKeys) {
        window.sessionStorage.removeItem(key);
      }
    } catch {
      // Abaikan
    }

    if (typeof window.indexedDB !== 'undefined') {
      await new Promise<void>((resolve) => {
        try {
          const req = window.indexedDB.deleteDatabase(BCAT_DB_NAME);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        } catch {
          resolve();
        }
      });
    }
  }

  return { mode, cleaned: true };
}

