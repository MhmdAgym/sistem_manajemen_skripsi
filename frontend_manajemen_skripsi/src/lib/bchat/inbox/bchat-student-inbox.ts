/**
 * Pure Student-Centric Chat Inbox Utility (Gate 2B-8F-1A)
 *
 * Berisi fungsi murni (tanpa React, DOM, IndexedDB, Worker, maupun network side effect)
 * untuk mengelompokkan, memisahkan arsip, mencari, menyaring, dan mengurutkan
 * daftar BchatRoomSummary untuk tampilan Inbox Dosen Pembimbing.
 *
 * Invarian:
 * - Tidak pernah menggunakan nama mahasiswa sebagai kunci unik.
 * - Tidak pernah menggabungkan ruang Proposal dan Skripsi menjadi satu MLS room.
 * - Tidak pernah memutasi objek/array input.
 * - Tidak pernah menghitung atau menampilkan unread badge dari current_sequence / cursor lokal.
 */

import type { BchatRoomSummary } from '../api/bchat-api-types';

export type BchatInboxTab = 'ACTIVE' | 'ARCHIVED';
export type BchatInboxStageFilter = 'ALL' | 'proposal' | 'skripsi';
export type BchatInboxStatusFilter = 'ALL' | 'ACTION_REQUIRED' | 'ACTIVE' | 'WAITING_HANDSHAKE';
export type BchatInboxSortOrder = 'LATEST_ACTIVITY' | 'NAME_ASC';

export interface BchatStudentGroup {
  studentKey: string;
  userId: number | null;
  mahasiswaId: number | null;
  name: string;
  nim: string | null;
  prodi: string | null;
  rooms: BchatRoomSummary[];
  latestActivityAt: string | null;
  hasActionRequired: boolean;
  stages: string[];
}

export interface BchatInboxArchiveSplit {
  activeRooms: BchatRoomSummary[];
  archivedRooms: BchatRoomSummary[];
}

export interface BchatInboxViewOptions {
  tab?: BchatInboxTab;
  stage?: BchatInboxStageFilter;
  status?: BchatInboxStatusFilter;
  searchQuery?: string;
  sortBy?: BchatInboxSortOrder;
}

function normalizeTrimmed(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizePositiveInt(value: number | null | undefined): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }
  return null;
}

function parseTimestampMs(value: string | null | undefined): number | null {
  const normalized = normalizeTrimmed(value);
  if (!normalized) return null;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Menghasilkan kunci identitas mahasiswa yang deterministik dan berprefiks
 * agar tidak terjadi benturan antar domain ID dan tidak pernah memakai nama.
 */
export function resolveStudentGroupKey(room: BchatRoomSummary): string {
  const partner = room?.partner;
  const userId = normalizePositiveInt(partner?.user_id);
  if (userId !== null) {
    return `user:${userId}`;
  }

  const mahasiswaId = normalizePositiveInt(partner?.mahasiswa_id);
  if (mahasiswaId !== null) {
    return `mhs:${mahasiswaId}`;
  }

  const nim = normalizeTrimmed(partner?.nim);
  if (nim !== null) {
    return `nim:${nim}`;
  }

  const roomUuid = normalizeTrimmed(room?.room_uuid)?.toLowerCase() ?? 'unknown';
  return `room:${roomUuid}`;
}

/**
 * Mengambil timestamp aktivitas utama suatu room (`last_message_at ?? updated_at`).
 */
export function getRoomActivityTimestamp(room: BchatRoomSummary): string | null {
  if (parseTimestampMs(room?.last_message_at) !== null) {
    return room.last_message_at ?? null;
  }
  if (parseTimestampMs(room?.updated_at) !== null) {
    return room.updated_at ?? null;
  }
  return null;
}

function compareTimestampDesc(a: string | null | undefined, b: string | null | undefined): number {
  const aMs = parseTimestampMs(a);
  const bMs = parseTimestampMs(b);
  if (aMs !== null && bMs !== null) {
    return bMs - aMs;
  }
  if (aMs !== null) return -1;
  if (bMs !== null) return 1;
  return 0;
}

function compareRoomsWithinGroup(a: BchatRoomSummary, b: BchatRoomSummary): number {
  const byActivity = compareTimestampDesc(getRoomActivityTimestamp(a), getRoomActivityTimestamp(b));
  if (byActivity !== 0) return byActivity;

  const byUpdated = compareTimestampDesc(a?.updated_at, b?.updated_at);
  if (byUpdated !== 0) return byUpdated;

  const stageA = (a?.tahap ?? '').trim().toLowerCase();
  const stageB = (b?.tahap ?? '').trim().toLowerCase();
  if (stageA !== stageB) {
    return stageA.localeCompare(stageB);
  }

  const keA = typeof a?.pembimbing_ke === 'number' ? a.pembimbing_ke : 0;
  const keB = typeof b?.pembimbing_ke === 'number' ? b.pembimbing_ke : 0;
  if (keA !== keB) return keA - keB;

  return (a?.room_uuid ?? '').localeCompare(b?.room_uuid ?? '');
}

/**
 * Menentukan apakah room termasuk kategori arsip read-only sesuai kontrak backend.
 */
export function isArchivedRoom(room: BchatRoomSummary): boolean {
  return room?.status === 'ARCHIVED_READONLY';
}

/**
 * Memisahkan daftar room menjadi tab Aktif (status !== 'ARCHIVED_READONLY')
 * dan tab Arsip (status === 'ARCHIVED_READONLY') tanpa memutasi input.
 */
export function splitRoomsByArchiveStatus(
  rooms: readonly BchatRoomSummary[]
): BchatInboxArchiveSplit {
  const activeRooms: BchatRoomSummary[] = [];
  const archivedRooms: BchatRoomSummary[] = [];

  for (const room of rooms) {
    if (isArchivedRoom(room)) {
      archivedRooms.push(room);
    } else {
      activeRooms.push(room);
    }
  }

  return { activeRooms, archivedRooms };
}

/**
 * Memilih daftar room sesuai tab aktif atau arsip.
 */
export function getRoomsForInboxTab(
  rooms: readonly BchatRoomSummary[],
  tab: BchatInboxTab
): BchatRoomSummary[] {
  const { activeRooms, archivedRooms } = splitRoomsByArchiveStatus(rooms);
  return tab === 'ARCHIVED' ? archivedRooms : activeRooms;
}

/**
 * Pencarian case-insensitive dan trim atas nama mahasiswa, NIM, dan judul skripsi.
 */
export function matchesInboxSearch(room: BchatRoomSummary, query: string | null | undefined): boolean {
  const normalizedQuery = normalizeTrimmed(query)?.toLowerCase();
  if (!normalizedQuery) return true;

  const name = normalizeTrimmed(room?.partner?.name)?.toLowerCase() ?? '';
  const nim = normalizeTrimmed(room?.partner?.nim)?.toLowerCase() ?? '';
  const judul = normalizeTrimmed(room?.assignment?.judul_skripsi)?.toLowerCase() ?? '';

  return (
    name.includes(normalizedQuery) ||
    nim.includes(normalizedQuery) ||
    judul.includes(normalizedQuery)
  );
}

/**
 * Menyaring daftar room berdasarkan kata kunci pencarian tanpa memutasi input.
 */
export function filterRoomsBySearch(
  rooms: readonly BchatRoomSummary[],
  query: string | null | undefined
): BchatRoomSummary[] {
  const normalizedQuery = normalizeTrimmed(query);
  if (!normalizedQuery) return [...rooms];
  return rooms.filter((room) => matchesInboxSearch(room, normalizedQuery));
}

/**
 * Menyaring daftar room berdasarkan tahap bimbingan ('ALL' | 'proposal' | 'skripsi').
 */
export function filterRoomsByStage(
  rooms: readonly BchatRoomSummary[],
  stage: BchatInboxStageFilter = 'ALL'
): BchatRoomSummary[] {
  if (stage === 'ALL') return [...rooms];
  const targetStage = stage.toLowerCase();
  return rooms.filter((room) => (room?.tahap ?? '').trim().toLowerCase() === targetStage);
}

/**
 * Menyaring daftar room berdasarkan status / action_hint kontrak API:
 * - 'ALL': semua status
 * - 'ACTION_REQUIRED': action_hint.action_required === true
 * - 'ACTIVE': status === 'ACTIVE'
 * - 'WAITING_HANDSHAKE': status === 'PENDING_WELCOME_ACK'
 */
export function filterRoomsByStatus(
  rooms: readonly BchatRoomSummary[],
  statusFilter: BchatInboxStatusFilter = 'ALL'
): BchatRoomSummary[] {
  if (statusFilter === 'ALL') return [...rooms];
  if (statusFilter === 'ACTION_REQUIRED') {
    return rooms.filter((room) => room?.action_hint?.action_required === true);
  }
  if (statusFilter === 'ACTIVE') {
    return rooms.filter((room) => room?.status === 'ACTIVE');
  }
  if (statusFilter === 'WAITING_HANDSHAKE') {
    return rooms.filter((room) => room?.status === 'PENDING_WELCOME_ACK');
  }
  return [...rooms];
}

/**
 * Mengurutkan daftar room secara deterministik tanpa memutasi input.
 */
export function sortRooms(
  rooms: readonly BchatRoomSummary[],
  sortBy: BchatInboxSortOrder = 'LATEST_ACTIVITY'
): BchatRoomSummary[] {
  const copy = [...rooms];
  if (sortBy === 'NAME_ASC') {
    return copy.sort((a, b) => {
      const nameA = normalizeTrimmed(a?.partner?.name) ?? 'Mitra Bimbingan';
      const nameB = normalizeTrimmed(b?.partner?.name) ?? 'Mitra Bimbingan';
      const byName = nameA.localeCompare(nameB, 'id', { sensitivity: 'base' });
      if (byName !== 0) return byName;
      return compareRoomsWithinGroup(a, b);
    });
  }
  return copy.sort(compareRoomsWithinGroup);
}

/**
 * Mengelompokkan daftar room berdasarkan identitas mahasiswa tanpa menggabungkan
 * ruang Proposal dan Skripsi maupun memutasi objek/array input.
 */
export function groupRoomsByStudent(
  rooms: readonly BchatRoomSummary[]
): BchatStudentGroup[] {
  const groupMap = new Map<string, BchatRoomSummary[]>();

  for (const room of rooms) {
    const key = resolveStudentGroupKey(room);
    const existing = groupMap.get(key);
    if (existing) {
      existing.push(room);
    } else {
      groupMap.set(key, [room]);
    }
  }

  const groups: BchatStudentGroup[] = [];

  for (const [studentKey, groupedRooms] of Array.from(groupMap.entries())) {
    const sortedGroupRooms = [...groupedRooms].sort(compareRoomsWithinGroup);

    let userId: number | null = null;
    let mahasiswaId: number | null = null;
    let name: string | null = null;
    let nim: string | null = null;
    let prodi: string | null = null;
    let latestActivityAt: string | null = null;
    let hasActionRequired = false;
    const stageSet = new Set<string>();

    for (const room of sortedGroupRooms) {
      if (userId === null) {
        userId = normalizePositiveInt(room?.partner?.user_id);
      }
      if (mahasiswaId === null) {
        mahasiswaId = normalizePositiveInt(room?.partner?.mahasiswa_id);
      }
      if (name === null) {
        const candidateName = normalizeTrimmed(room?.partner?.name);
        if (candidateName && candidateName !== 'Mitra Bimbingan') {
          name = candidateName;
        }
      }
      if (nim === null) {
        nim = normalizeTrimmed(room?.partner?.nim);
      }
      if (prodi === null) {
        prodi = normalizeTrimmed(room?.partner?.prodi);
      }
      if (room?.action_hint?.action_required === true) {
        hasActionRequired = true;
      }
      const normalizedStage = normalizeTrimmed(room?.tahap)?.toLowerCase();
      if (normalizedStage) {
        stageSet.add(normalizedStage);
      }
      const activity = getRoomActivityTimestamp(room);
      if (activity !== null) {
        if (latestActivityAt === null || compareTimestampDesc(activity, latestActivityAt) < 0) {
          latestActivityAt = activity;
        }
      }
    }

    groups.push({
      studentKey,
      userId,
      mahasiswaId,
      name: name ?? normalizeTrimmed(sortedGroupRooms[0]?.partner?.name) ?? 'Mitra Bimbingan',
      nim,
      prodi,
      rooms: sortedGroupRooms,
      latestActivityAt,
      hasActionRequired,
      stages: Array.from(stageSet).sort(),
    });
  }

  return sortStudentGroups(groups, 'LATEST_ACTIVITY');
}

/**
 * Mengurutkan grup mahasiswa secara deterministik tanpa memutasi input.
 */
export function sortStudentGroups(
  groups: readonly BchatStudentGroup[],
  sortBy: BchatInboxSortOrder = 'LATEST_ACTIVITY'
): BchatStudentGroup[] {
  const copy = [...groups];

  if (sortBy === 'NAME_ASC') {
    return copy.sort((a, b) => {
      const byName = a.name.localeCompare(b.name, 'id', { sensitivity: 'base' });
      if (byName !== 0) return byName;

      const byNim = (a.nim ?? '').localeCompare(b.nim ?? '');
      if (byNim !== 0) return byNim;

      return a.studentKey.localeCompare(b.studentKey);
    });
  }

  return copy.sort((a, b) => {
    const byActivity = compareTimestampDesc(a.latestActivityAt, b.latestActivityAt);
    if (byActivity !== 0) return byActivity;

    const byName = a.name.localeCompare(b.name, 'id', { sensitivity: 'base' });
    if (byName !== 0) return byName;

    return a.studentKey.localeCompare(b.studentKey);
  });
}

/**
 * Pipeline utama tampilan inbox mahasiswa:
 * tab Aktif/Arsip -> filter tahap -> filter status -> search -> group per mahasiswa -> sort.
 */
export function buildStudentInboxView(
  rooms: readonly BchatRoomSummary[],
  options: BchatInboxViewOptions = {}
): BchatStudentGroup[] {
  const {
    tab = 'ACTIVE',
    stage = 'ALL',
    status = 'ALL',
    searchQuery = '',
    sortBy = 'LATEST_ACTIVITY',
  } = options;

  const tabRooms = getRoomsForInboxTab(rooms, tab);
  const stageFiltered = filterRoomsByStage(tabRooms, stage);
  const statusFiltered = filterRoomsByStatus(stageFiltered, status);
  const searched = filterRoomsBySearch(statusFiltered, searchQuery);
  const grouped = groupRoomsByStudent(searched);

  return sortStudentGroups(grouped, sortBy);
}

