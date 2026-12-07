import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BchatRoomSummary } from '../api/bchat-api-types';
import {
  buildStudentInboxView,
  filterRoomsBySearch,
  filterRoomsByStage,
  filterRoomsByStatus,
  getRoomsForInboxTab,
  groupRoomsByStudent,
  resolveStudentGroupKey,
  sortRooms,
  sortStudentGroups,
  splitRoomsByArchiveStatus,
} from './bchat-student-inbox';

type RoomOverrides = Omit<Partial<BchatRoomSummary>, 'partner' | 'assignment' | 'action_hint'> & {
  partner?: Partial<BchatRoomSummary['partner']>;
  assignment?: Partial<BchatRoomSummary['assignment']>;
  action_hint?: Partial<BchatRoomSummary['action_hint']>;
};

function makeRoom(overrides: RoomOverrides = {}): BchatRoomSummary {
  const { partner, assignment, action_hint, ...rest } = overrides;

  return {
    room_uuid: '00000000-0000-4000-8000-000000000001',
    status: 'ACTIVE',
    tahap: 'proposal',
    pembimbing_ke: 1,
    current_epoch: '1',
    current_sequence: 0,
    my_role: 'dosen_pembimbing',
    is_active: true,
    is_initiator: false,
    last_message_at: null,
    created_at: '2026-12-01T08:00:00+07:00',
    updated_at: '2026-12-01T08:00:00+07:00',
    ...rest,
    partner: {
      user_id: 1001,
      mahasiswa_id: 2001,
      nim: '210401001',
      prodi: 'Informatika',
      name: 'Budi Santoso',
      role: 'mahasiswa',
      has_active_device: true,
      ...partner,
    },
    assignment: {
      penugasan_pembimbing_id: 500,
      status_penugasan: 'AKTIF',
      judul_skripsi: 'Implementasi Enkripsi MLS pada Bimbingan Skripsi',
      ...assignment,
    },
    action_hint: {
      action_required: false,
      action_type: 'NONE',
      ...action_hint,
    },
  };
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const key of Object.keys(obj as Record<string, unknown>)) {
      deepFreeze((obj as Record<string, unknown>)[key]);
    }
  }
  return obj;
}

describe('bchat-student-inbox pure utility (Gate 2B-8F-1A)', () => {
  it('1. groups multiple rooms sharing the same partner.user_id into one student group', () => {
    const r1 = makeRoom({
      room_uuid: '11111111-1111-4111-8111-111111111111',
      tahap: 'proposal',
      pembimbing_ke: 1,
      partner: { user_id: 1605, mahasiswa_id: 120, nim: '210401005', prodi: 'Informatika', name: 'Andi Pratama' },
      assignment: { penugasan_pembimbing_id: 564, judul_skripsi: 'Judul A' },
    });
    const r2 = makeRoom({
      room_uuid: '22222222-2222-4222-8222-222222222222',
      tahap: 'skripsi',
      pembimbing_ke: 2,
      partner: { user_id: 1605, mahasiswa_id: 120, nim: '210401005', prodi: 'Informatika', name: 'Andi Pratama' },
      assignment: { penugasan_pembimbing_id: 584, judul_skripsi: 'Judul A' },
    });

    const groups = groupRoomsByStudent([r1, r2]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].studentKey, 'user:1605');
    assert.equal(groups[0].userId, 1605);
    assert.equal(groups[0].mahasiswaId, 120);
    assert.equal(groups[0].nim, '210401005');
    assert.equal(groups[0].prodi, 'Informatika');
    assert.equal(groups[0].rooms.length, 2);
  });

  it('2. keeps two distinct students with identical names in separate groups', () => {
    const r1 = makeRoom({
      room_uuid: '11111111-1111-4111-8111-111111111111',
      partner: { user_id: 101, mahasiswa_id: 201, nim: '210401005', name: 'Budi Santoso' },
    });
    const r2 = makeRoom({
      room_uuid: '22222222-2222-4222-8222-222222222222',
      partner: { user_id: 102, mahasiswa_id: 202, nim: '210401099', name: 'Budi Santoso' },
    });

    const groups = groupRoomsByStudent([r1, r2]);
    assert.equal(groups.length, 2);
    assert.notEqual(groups[0].studentKey, groups[1].studentKey);
  });

  it('3. falls back to prefixed mahasiswa_id when partner.user_id is null', () => {
    const r = makeRoom({
      room_uuid: '11111111-1111-4111-8111-111111111111',
      partner: { user_id: null, mahasiswa_id: 55, nim: '210401055' },
    });

    assert.equal(resolveStudentGroupKey(r), 'mhs:55');
    const groups = groupRoomsByStudent([r]);
    assert.equal(groups[0].studentKey, 'mhs:55');
    assert.equal(groups[0].mahasiswaId, 55);
  });

  it('4. falls back to prefixed nim when user_id and mahasiswa_id are null', () => {
    const r = makeRoom({
      room_uuid: '11111111-1111-4111-8111-111111111111',
      partner: { user_id: null, mahasiswa_id: null, nim: ' 210401088 ' },
    });

    assert.equal(resolveStudentGroupKey(r), 'nim:210401088');
  });

  it('5. falls back to prefixed room_uuid when user_id, mahasiswa_id, and nim are null without key collisions', () => {
    const rNoId = makeRoom({
      room_uuid: 'AAAA1111-1111-4111-8111-111111111111',
      partner: { user_id: null, mahasiswa_id: null, nim: null, name: 'Nama Tanpa ID' },
    });
    const rUser55 = makeRoom({
      room_uuid: 'BBBB1111-1111-4111-8111-111111111111',
      partner: { user_id: 55, mahasiswa_id: null, nim: null },
    });
    const rMhs55 = makeRoom({
      room_uuid: 'CCCC1111-1111-4111-8111-111111111111',
      partner: { user_id: null, mahasiswa_id: 55, nim: null },
    });
    const rNim55 = makeRoom({
      room_uuid: 'DDDD1111-1111-4111-8111-111111111111',
      partner: { user_id: null, mahasiswa_id: null, nim: '55' },
    });

    assert.equal(resolveStudentGroupKey(rNoId), 'room:aaaa1111-1111-4111-8111-111111111111');
    const groups = groupRoomsByStudent([rNoId, rUser55, rMhs55, rNim55]);
    assert.equal(groups.length, 4);
  });

  it('6. keeps Proposal and Skripsi rooms separate inside the same student group', () => {
    const prop = makeRoom({
      room_uuid: 'aaaa0001-0000-4000-8000-000000000001',
      tahap: 'proposal',
      pembimbing_ke: 1,
      partner: { user_id: 1605 },
      assignment: { penugasan_pembimbing_id: 564 },
    });
    const skrip = makeRoom({
      room_uuid: 'aaaa0002-0000-4000-8000-000000000002',
      tahap: 'skripsi',
      pembimbing_ke: 1,
      partner: { user_id: 1605 },
      assignment: { penugasan_pembimbing_id: 583 },
    });

    const groups = groupRoomsByStudent([prop, skrip]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].rooms.length, 2);
    assert.deepEqual(
      groups[0].rooms.map((r) => r.room_uuid).sort(),
      ['aaaa0001-0000-4000-8000-000000000001', 'aaaa0002-0000-4000-8000-000000000002']
    );
    assert.deepEqual(groups[0].stages, ['proposal', 'skripsi']);
  });

  it('7. separates active rooms and ARCHIVED_READONLY rooms without mutating status', () => {
    const active = makeRoom({ room_uuid: 'a1', status: 'ACTIVE' });
    const pending = makeRoom({ room_uuid: 'a2', status: 'PENDING_WELCOME_ACK' });
    const archived = makeRoom({ room_uuid: 'a3', status: 'ARCHIVED_READONLY' });

    const split = splitRoomsByArchiveStatus([active, pending, archived]);
    assert.deepEqual(split.activeRooms.map((r) => r.room_uuid), ['a1', 'a2']);
    assert.deepEqual(split.archivedRooms.map((r) => r.room_uuid), ['a3']);
    assert.equal(archived.status, 'ARCHIVED_READONLY');
  });

  it('8. allows a student with both active and archived rooms to appear in both Active and Archived views', () => {
    const activeSkripsi = makeRoom({
      room_uuid: 'b1',
      status: 'ACTIVE',
      tahap: 'skripsi',
      partner: { user_id: 1605, name: 'Mahasiswa Transisi' },
    });
    const archivedProposal = makeRoom({
      room_uuid: 'b2',
      status: 'ARCHIVED_READONLY',
      tahap: 'proposal',
      partner: { user_id: 1605, name: 'Mahasiswa Transisi' },
      assignment: { status_penugasan: 'DIGANTI' },
    });

    const activeGroups = buildStudentInboxView([activeSkripsi, archivedProposal], { tab: 'ACTIVE' });
    const archivedGroups = buildStudentInboxView([activeSkripsi, archivedProposal], { tab: 'ARCHIVED' });

    assert.equal(activeGroups.length, 1);
    assert.equal(activeGroups[0].rooms[0].room_uuid, 'b1');
    assert.equal(archivedGroups.length, 1);
    assert.equal(archivedGroups[0].rooms[0].room_uuid, 'b2');
    assert.equal(getRoomsForInboxTab([activeSkripsi, archivedProposal], 'ARCHIVED').length, 1);
  });

  it('9-13. searches across name, NIM, and judul case-insensitively with trim and null safety', () => {
    const r1 = makeRoom({
      room_uuid: 's1',
      partner: { user_id: 1, name: 'Siti Rahmawati', nim: '210401123' },
      assignment: { judul_skripsi: 'Analisis Keamanan Protokol MLS' },
    });
    const r2 = makeRoom({
      room_uuid: 's2',
      partner: { user_id: 2, name: null as unknown as string, nim: null, prodi: null },
      assignment: { judul_skripsi: null as unknown as string },
    });

    assert.deepEqual(filterRoomsBySearch([r1, r2], '  rahmaWATI ').map((r) => r.room_uuid), ['s1']);
    assert.deepEqual(filterRoomsBySearch([r1, r2], '  0401123  ').map((r) => r.room_uuid), ['s1']);
    assert.deepEqual(filterRoomsBySearch([r1, r2], ' protokol mls ').map((r) => r.room_uuid), ['s1']);
    assert.deepEqual(filterRoomsBySearch([r1, r2], '   ').map((r) => r.room_uuid), ['s1', 's2']);
    assert.deepEqual(filterRoomsBySearch([r1, r2], 'tidak-ada').map((r) => r.room_uuid), []);
  });

  it('14-16. filters by stage, action_hint.action_required, and PENDING_WELCOME_ACK handshake status', () => {
    const rPropActive = makeRoom({
      room_uuid: 'f1',
      tahap: 'proposal',
      status: 'ACTIVE',
      action_hint: { action_required: false, action_type: 'NONE' },
    });
    const rSkripHandshakeReq = makeRoom({
      room_uuid: 'f2',
      tahap: 'skripsi',
      status: 'PENDING_WELCOME_ACK',
      action_hint: { action_required: true, action_type: 'FETCH_CHALLENGE_AND_ACK' },
    });
    const rPropHandshakeWait = makeRoom({
      room_uuid: 'f3',
      tahap: 'proposal',
      status: 'PENDING_WELCOME_ACK',
      action_hint: { action_required: false, action_type: 'AWAIT_PARTNER_WELCOME' },
    });

    const all = [rPropActive, rSkripHandshakeReq, rPropHandshakeWait];

    assert.deepEqual(filterRoomsByStage(all, 'ALL').map((r) => r.room_uuid), ['f1', 'f2', 'f3']);
    assert.deepEqual(filterRoomsByStage(all, 'proposal').map((r) => r.room_uuid), ['f1', 'f3']);
    assert.deepEqual(filterRoomsByStage(all, 'skripsi').map((r) => r.room_uuid), ['f2']);

    assert.deepEqual(filterRoomsByStatus(all, 'ALL').map((r) => r.room_uuid), ['f1', 'f2', 'f3']);
    assert.deepEqual(filterRoomsByStatus(all, 'ACTION_REQUIRED').map((r) => r.room_uuid), ['f2']);
    assert.deepEqual(filterRoomsByStatus(all, 'ACTIVE').map((r) => r.room_uuid), ['f1']);
    assert.deepEqual(filterRoomsByStatus(all, 'WAITING_HANDSHAKE').map((r) => r.room_uuid), ['f2', 'f3']);
  });

  it('17-19. sorts deterministically by last_message_at, falling back to updated_at, and placing null timestamps last', () => {
    const rLatestMsg = makeRoom({
      room_uuid: 't1',
      partner: { user_id: 1, name: 'Zaki' },
      last_message_at: '2026-12-07T10:00:00+07:00',
      updated_at: '2026-12-01T10:00:00+07:00',
    });
    const rUpdatedFallback = makeRoom({
      room_uuid: 't2',
      partner: { user_id: 2, name: 'Andi' },
      last_message_at: null,
      updated_at: '2026-12-07T09:00:00+07:00',
    });
    const rBothNullA = makeRoom({
      room_uuid: 't3',
      partner: { user_id: 3, name: 'Bima' },
      last_message_at: null,
      updated_at: null,
    });
    const rBothNullB = makeRoom({
      room_uuid: 't4',
      partner: { user_id: 4, name: 'Citra' },
      last_message_at: null,
      updated_at: null,
    });

    const sortedRooms = sortRooms([rBothNullB, rUpdatedFallback, rBothNullA, rLatestMsg], 'LATEST_ACTIVITY');
    assert.deepEqual(sortedRooms.map((r) => r.room_uuid), ['t1', 't2', 't3', 't4']);

    const groups = groupRoomsByStudent([rBothNullB, rUpdatedFallback, rBothNullA, rLatestMsg]);
    assert.deepEqual(groups.map((g) => g.studentKey), ['user:1', 'user:2', 'user:3', 'user:4']);

    const byName = sortStudentGroups(groups, 'NAME_ASC');
    assert.deepEqual(byName.map((g) => g.name), ['Andi', 'Bima', 'Citra', 'Zaki']);
  });

  it('20. never mutates input arrays or room objects across grouping, filtering, and sorting', () => {
    const r1 = deepFreeze(
      makeRoom({
        room_uuid: 'm1',
        tahap: 'proposal',
        partner: { user_id: 50, name: 'Dewi' },
        last_message_at: '2026-12-07T08:00:00+07:00',
      })
    );
    const r2 = deepFreeze(
      makeRoom({
        room_uuid: 'm2',
        tahap: 'skripsi',
        status: 'ARCHIVED_READONLY',
        partner: { user_id: 50, name: 'Dewi' },
        last_message_at: null,
      })
    );
    const input = Object.freeze([r2, r1]);

    const split = splitRoomsByArchiveStatus(input);
    const viewActive = buildStudentInboxView(input, { tab: 'ACTIVE', sortBy: 'NAME_ASC' });
    const viewArchived = buildStudentInboxView(input, { tab: 'ARCHIVED' });

    assert.equal(split.activeRooms.length, 1);
    assert.equal(split.archivedRooms.length, 1);
    assert.equal(viewActive.length, 1);
    assert.equal(viewArchived.length, 1);
    assert.equal(input[0].room_uuid, 'm2');
    assert.equal(input[1].room_uuid, 'm1');
  });
});
