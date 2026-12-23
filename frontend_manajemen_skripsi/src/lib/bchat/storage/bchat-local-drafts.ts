/**
 * Penyimpanan Draf Lokal Terenkripsi B-CHAT (B-CHAT-01 §15.1–15.5, B-CHAT-09 F.2, B-CHAT-11 §8.1).
 *
 * Invarian Keamanan:
 * - Zero Server Sync: Draf TIDAK PERNAH dikirimkan ke server Laravel.
 * - Authenticated Encryption at-rest: Draf dienkripsi di browser dengan KEK non-extractable
 *   perangkat (AES-256-GCM + binary AAD) sebelum ditulis ke penyimpanan lokal peramban.
 * - Dikelola per (userId, roomUuid) agar tetap aman lintas-ruang maupun pada mode ARCHIVED_READONLY.
 */

import { BCAT_STORES } from './bchat-idb-schema';
import {
  encryptPayloadToEnvelope,
  decryptPayloadFromEnvelope,
} from './bchat-crypto-helper';
import type { BchatEncryptedEnvelope } from './bchat-storage-envelope';
import type { BchatReplyRef } from '../message/bchat-message-payload';

export interface LocalDraftPayload {
  text: string;
  replyTo?: BchatReplyRef;
  updatedAt: string;
}

interface SerializedDraftRecord {
  version: 1;
  device_uuid: string;
  envelope: {
    storage_schema_version: number;
    serializer_version: number;
    key_id: string;
    iv_b64: string;
    ciphertext_b64: string;
    created_at: number;
  };
}

const DRAFT_STORAGE_PREFIX = 'bchat_enc_draft_v1:';
const DRAFT_INDEX_KEY = 'bchat_enc_draft_index_v1';

function buildDraftKey(userId: number, roomUuid: string): string {
  return `${DRAFT_STORAGE_PREFIX}${userId}:${roomUuid.toLowerCase().trim()}`;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function serializeEncryptedDraftRecord(
  deviceUuid: string,
  envelope: BchatEncryptedEnvelope
): string {
  const rec: SerializedDraftRecord = {
    version: 1,
    device_uuid: deviceUuid.toLowerCase().trim(),
    envelope: {
      storage_schema_version: envelope.storage_schema_version,
      serializer_version: envelope.serializer_version,
      key_id: envelope.key_id,
      iv_b64: bytesToB64(envelope.iv),
      ciphertext_b64: bytesToB64(envelope.ciphertext),
      created_at: envelope.created_at,
    },
  };
  return JSON.stringify(rec);
}

export function deserializeEncryptedDraftRecord(
  rawJson: string
): { deviceUuid: string; envelope: BchatEncryptedEnvelope } | null {
  try {
    const parsed = JSON.parse(rawJson) as SerializedDraftRecord;
    if (parsed?.version !== 1 || !parsed.device_uuid || !parsed.envelope) return null;
    return {
      deviceUuid: parsed.device_uuid,
      envelope: {
        storage_schema_version: parsed.envelope.storage_schema_version,
        serializer_version: parsed.envelope.serializer_version,
        key_id: parsed.envelope.key_id,
        iv: b64ToBytes(parsed.envelope.iv_b64),
        ciphertext: b64ToBytes(parsed.envelope.ciphertext_b64),
        created_at: parsed.envelope.created_at,
      },
    };
  } catch {
    return null;
  }
}

function updateDraftIndex(userId: number, roomUuid: string, hasDraft: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const cleanRoom = roomUuid.toLowerCase().trim();
    const raw = window.localStorage.getItem(DRAFT_INDEX_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, Record<string, boolean>>) : {};
    const userKey = String(userId);
    const userRooms = map[userKey] || {};
    if (hasDraft) {
      userRooms[cleanRoom] = true;
    } else {
      delete userRooms[cleanRoom];
    }
    map[userKey] = userRooms;
    window.localStorage.setItem(DRAFT_INDEX_KEY, JSON.stringify(map));
  } catch {
    // Abaikan kesalahan indeks non-kritis
  }
}

export function getDraftRoomMapForUser(userId: number): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DRAFT_INDEX_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Record<string, boolean>>;
    return parsed[String(userId)] || {};
  } catch {
    return {};
  }
}

export async function saveEncryptedLocalDraft(
  userId: number,
  deviceUuid: string,
  roomUuid: string,
  draft: LocalDraftPayload
): Promise<void> {
  if (typeof window === 'undefined') return;
  const cleanRoom = roomUuid.toLowerCase().trim();
  const cleanDevice = deviceUuid.toLowerCase().trim();

  if (!draft.text.trim() && !draft.replyTo) {
    removeEncryptedLocalDraft(userId, cleanRoom);
    return;
  }

  const plaintextBytes = new TextEncoder().encode(JSON.stringify(draft));
  const envelope = await encryptPayloadToEnvelope(plaintextBytes, {
    storeName: BCAT_STORES.MESSAGE_HISTORY,
    recordType: 'generic_secret',
    deviceUuid: cleanDevice,
    roomUuid: cleanRoom,
    recordKey: `draft:${userId}:${cleanRoom}`,
  });

  window.localStorage.setItem(
    buildDraftKey(userId, cleanRoom),
    serializeEncryptedDraftRecord(cleanDevice, envelope)
  );
  updateDraftIndex(userId, cleanRoom, true);
}

export async function loadEncryptedLocalDraft(
  userId: number,
  deviceUuid: string,
  roomUuid: string
): Promise<LocalDraftPayload | null> {
  if (typeof window === 'undefined') return null;
  const cleanRoom = roomUuid.toLowerCase().trim();
  const cleanDevice = deviceUuid.toLowerCase().trim();
  const raw = window.localStorage.getItem(buildDraftKey(userId, cleanRoom));
  if (!raw) return null;

  const deserialized = deserializeEncryptedDraftRecord(raw);
  if (!deserialized || deserialized.deviceUuid !== cleanDevice) {
    return null;
  }

  try {
    const plainBytes = await decryptPayloadFromEnvelope(deserialized.envelope, {
      storeName: BCAT_STORES.MESSAGE_HISTORY,
      recordType: 'generic_secret',
      deviceUuid: cleanDevice,
      roomUuid: cleanRoom,
      recordKey: `draft:${userId}:${cleanRoom}`,
    });
    const parsed = JSON.parse(new TextDecoder().decode(plainBytes)) as LocalDraftPayload;
    if (typeof parsed.text !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function removeEncryptedLocalDraft(userId: number, roomUuid: string): void {
  if (typeof window === 'undefined') return;
  const cleanRoom = roomUuid.toLowerCase().trim();
  try {
    window.localStorage.removeItem(buildDraftKey(userId, cleanRoom));
  } catch {
    // Abaikan
  }
  updateDraftIndex(userId, cleanRoom, false);
}

