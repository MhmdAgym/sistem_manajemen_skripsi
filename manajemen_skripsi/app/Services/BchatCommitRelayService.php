<?php

declare(strict_types=1);

namespace App\Services;

use App\Events\BchatCommitPublished;
use App\Exceptions\BchatCommitRelayException;
use App\Models\BchatCommit;
use App\Models\BchatCommitAck;
use App\Models\BchatDeviceEviction;
use App\Models\BchatDevicePairing;
use App\Models\BchatKeyPackage;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatUserDevice;
use App\Models\BchatWelcomeChallenge;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Throwable;

class BchatCommitRelayService
{
    /**
     * Menerbitkan pesan Commit MLS baru sebagai transisi PENDING_ACKS (Fase 1 Two-Phase Commit).
     *
     * INVARIAN DUA FASE:
     * 1. room.current_epoch TIDAK dimajukan saat commit diterbitkan.
     * 2. Pengiriman pesan diblokir pada BchatMessageService selama status PENDING_ACKS.
     * 3. KeyPackage dikunci dan dikonsumsi secara atomik di dalam transaksi database.
     * 4. Pemilik perangkat yang ditambahkan wajib anggota resmi room.
     */
    public function publishCommit(User $senderUser, array $data): array
    {
        $roomUuid = strtolower(trim((string) ($data['room_uuid'] ?? '')));
        $deviceUuid = strtolower(trim((string) ($data['device_uuid'] ?? '')));
        $fromEpoch = (int) ($data['from_epoch'] ?? 0);
        $toEpoch = (int) ($data['to_epoch'] ?? 0);
        $commitWireBase64 = $data['commit_wire_base64'] ?? '';
        $commitType = strtoupper(trim((string) ($data['commit_type'] ?? 'ADD')));
        $addedDeviceUuid = !empty($data['added_device_uuid'])
            ? strtolower(trim((string) $data['added_device_uuid']))
            : null;
        $removedDeviceUuid = !empty($data['removed_device_uuid'])
            ? strtolower(trim((string) $data['removed_device_uuid']))
            : null;
        $removedLeafIndex = array_key_exists('removed_leaf_index', $data) && $data['removed_leaf_index'] !== null
            ? (int) $data['removed_leaf_index']
            : null;
        $keyPackageHash = !empty($data['key_package_hash'])
            ? strtolower(trim((string) $data['key_package_hash']))
            : null;
        $welcomeWireBase64 = $data['welcome_wire_base64'] ?? null;
        $senderAckSignature = !empty($data['sender_ack_signature'])
            ? trim((string) $data['sender_ack_signature'])
            : null;

        if (!in_array($commitType, ['ADD', 'REMOVE'], true)) {
            throw new BchatCommitRelayException(
                "Tipe Commit [{$commitType}] tidak didukung.",
                'INVALID_COMMIT_TYPE',
                422
            );
        }

        if ($commitType === 'ADD' && ($removedDeviceUuid !== null || $removedLeafIndex !== null)) {
            throw new BchatCommitRelayException(
                'Commit ADD tidak boleh menyertakan removed_device_uuid atau removed_leaf_index.',
                'INVALID_ADD_COMMIT_FIELDS',
                422
            );
        }

        if ($commitType === 'REMOVE') {
            if ($addedDeviceUuid !== null || $keyPackageHash !== null || !empty($welcomeWireBase64)) {
                throw new BchatCommitRelayException(
                    'Commit REMOVE bersifat eksklusif dan tidak boleh menyertakan added_device_uuid, key_package_hash, maupun welcome_wire_base64.',
                    'INVALID_REMOVE_COMMIT_FIELDS',
                    422
                );
            }

            if (!$removedDeviceUuid) {
                throw new BchatCommitRelayException(
                    'removed_device_uuid wajib disertakan pada Commit REMOVE.',
                    'REMOVED_DEVICE_REQUIRED',
                    422
                );
            }

            if ($removedLeafIndex === null || $removedLeafIndex < 0) {
                throw new BchatCommitRelayException(
                    'removed_leaf_index wajib berupa bilangan bulat >= 0 pada Commit REMOVE.',
                    'REMOVED_LEAF_INDEX_REQUIRED',
                    422
                );
            }

            if ($removedLeafIndex > 4294967295) {
                throw new BchatCommitRelayException(
                    'removed_leaf_index melebihi batas maksimum INT UNSIGNED (0–4294967295).',
                    'REMOVED_LEAF_INDEX_OUT_OF_RANGE',
                    422
                );
            }
        }

        if (empty($commitWireBase64)) {
            throw new BchatCommitRelayException('commit_wire_base64 tidak boleh kosong.', 'EMPTY_COMMIT_PAYLOAD', 422);
        }

        $rawCommitBytes = base64_decode($commitWireBase64, true);
        if ($rawCommitBytes === false || strlen($rawCommitBytes) === 0) {
            throw new BchatCommitRelayException('commit_wire_base64 bukan format Base64 RFC 4648 yang valid.', 'INVALID_COMMIT_BASE64', 422);
        }

        $commitHash = hash('sha256', $rawCommitBytes);

        // Eksekusi dalam transaksi atomik dengan hierarki kunci kanonik:
        // bchat_rooms -> bchat_room_sessions -> bchat_commits -> bchat_device_evictions -> bchat_user_devices -> bchat_key_packages
        $result = DB::transaction(function () use (
            $senderUser,
            $roomUuid,
            $deviceUuid,
            $fromEpoch,
            $toEpoch,
            $rawCommitBytes,
            $commitHash,
            $commitType,
            $addedDeviceUuid,
            $removedDeviceUuid,
            $removedLeafIndex,
            $keyPackageHash,
            $welcomeWireBase64,
            $senderAckSignature,
            $data
        ) {
            // 1. Kunci Room via SELECT ... FOR UPDATE
            $room = BchatRoom::where('room_uuid', $roomUuid)->lockForUpdate()->first();
            if (!$room) {
                throw new BchatCommitRelayException('Ruang obrolan tidak ditemukan.', 'ROOM_NOT_FOUND', 404);
            }

            if ($room->status !== 'ACTIVE') {
                throw new BchatCommitRelayException('Ruang obrolan tidak dalam status aktif.', 'ROOM_NOT_ACTIVE', 422);
            }

            // 2. Verifikasi keanggotaan & keaktifan penugasan akademik pengirim
            $isMember = BchatRoomMember::where('room_id', $room->id)
                ->where('user_id', $senderUser->id)
                ->where('is_active', true)
                ->exists();
            if (!$isMember) {
                throw new BchatCommitRelayException('Pengguna bukan anggota aktif pada ruang obrolan ini.', 'NOT_ROOM_MEMBER', 403);
            }

            $penugasan = $room->penugasanPembimbing;
            if (!$penugasan || $penugasan->status_penugasan !== 'AKTIF') {
                throw new BchatCommitRelayException('Penugasan pembimbing akademik ruang obrolan tidak aktif.', 'ASSIGNMENT_INACTIVE', 403);
            }

            // 3. Kunci seluruh sesi room secara berurutan lalu pilih sesi ACTIVE & cek sesi PENDING
            $lockedSessions = BchatRoomSession::where('room_id', $room->id)
                ->orderBy('id', 'asc')
                ->lockForUpdate()
                ->get();
            $activeSession = $lockedSessions->first(fn (BchatRoomSession $s) => $s->status === 'ACTIVE');
            if (!$activeSession) {
                throw new BchatCommitRelayException('Tidak ada sesi kriptografi aktif pada ruang obrolan ini.', 'NO_ACTIVE_SESSION', 422);
            }
            $pendingSession = $lockedSessions->first(fn (BchatRoomSession $s) => $s->status === 'PENDING');

            // 4. Kunci pending commits & cek idempotensi
            $existingPending = BchatCommit::where('room_id', $room->id)
                ->where('session_id', $activeSession->id)
                ->where('status', 'PENDING_ACKS')
                ->lockForUpdate()
                ->first();

            $existingCommit = BchatCommit::where('commit_hash', $commitHash)
                ->lockForUpdate()
                ->first();

            $existingTransition = BchatCommit::where('room_id', $room->id)
                ->where('session_id', $activeSession->id)
                ->where('from_epoch', $fromEpoch)
                ->where('to_epoch', $toEpoch)
                ->lockForUpdate()
                ->first();

            // 5. Kunci bchat_device_evictions pada sesi aktif jika tabel tersedia
            $lockedEvictions = collect();
            $hasEvictionTable = Schema::hasTable('bchat_device_evictions');
            if ($hasEvictionTable) {
                $lockedEvictions = BchatDeviceEviction::where('room_id', $room->id)
                    ->where('session_id', $activeSession->id)
                    ->orderBy('id', 'asc')
                    ->lockForUpdate()
                    ->get();
            }

            // 6. Kunci perangkat yang terlibat (pengirim & target ADD/REMOVE) dalam urutan ID menaik
            $deviceUuidsToLock = array_values(array_unique(array_filter([
                $deviceUuid,
                $addedDeviceUuid,
                $removedDeviceUuid,
            ])));
            $lockedDevicesByUuid = BchatUserDevice::whereIn('device_uuid', $deviceUuidsToLock)
                ->orderBy('id', 'asc')
                ->lockForUpdate()
                ->get()
                ->keyBy(fn (BchatUserDevice $d) => strtolower((string) $d->device_uuid));

            $senderDevice = $lockedDevicesByUuid->get($deviceUuid);
            if (!$senderDevice || (int) $senderDevice->user_id !== (int) $senderUser->id || $senderDevice->status !== 'ACTIVE' || !$senderDevice->is_trusted) {
                throw new BchatCommitRelayException('Perangkat pengirim tidak aktif atau belum terverifikasi tepercaya.', 'DEVICE_NOT_TRUSTED', 403);
            }

            $addedDevice = $addedDeviceUuid ? $lockedDevicesByUuid->get($addedDeviceUuid) : null;
            $removedDevice = $removedDeviceUuid ? $lockedDevicesByUuid->get($removedDeviceUuid) : null;
            $requestedCommitUuid = !empty($data['commit_uuid']) ? strtolower(trim((string) $data['commit_uuid'])) : null;

            // 7. Evaluasi idempotensi & konkurensi PENDING_ACKS
            if ($existingPending) {
                if ($existingPending->commit_hash === $commitHash) {
                    if ($this->isSameTransitionContext(
                        $existingPending,
                        (int) $room->id,
                        (int) $activeSession->id,
                        $fromEpoch,
                        $toEpoch,
                        $commitType,
                        $addedDevice ? (int) $addedDevice->id : null,
                        $removedDevice ? (int) $removedDevice->id : null,
                        $commitType === 'REMOVE' ? $removedLeafIndex : null,
                        $requestedCommitUuid
                    )) {
                        return [
                            'commit'      => $existingPending,
                            'is_replayed' => true,
                        ];
                    }

                    throw new BchatCommitRelayException(
                        'Benturan idempotensi commit: commit_hash sudah ada dengan konteks berbeda.',
                        'COMMIT_CONFLICT',
                        409
                    );
                }

                throw new BchatCommitRelayException(
                    "Terdapat transisi epoch yang sedang berlangsung (commit: {$existingPending->commit_uuid}). Selesaikan transisi terlebih dahulu.",
                    'TRANSITION_ALREADY_PENDING',
                    409
                );
            }

            if ($existingCommit) {
                if ($this->isSameTransitionContext(
                    $existingCommit,
                    (int) $room->id,
                    (int) $activeSession->id,
                    $fromEpoch,
                    $toEpoch,
                    $commitType,
                    $addedDevice ? (int) $addedDevice->id : null,
                    $removedDevice ? (int) $removedDevice->id : null,
                    $commitType === 'REMOVE' ? $removedLeafIndex : null,
                    $requestedCommitUuid
                )) {
                    return [
                        'commit'      => $existingCommit,
                        'is_replayed' => true,
                    ];
                }
                throw new BchatCommitRelayException('Benturan idempotensi commit: commit_hash sudah ada dengan konteks berbeda.', 'COMMIT_CONFLICT', 409);
            }

            if ($requestedCommitUuid && BchatCommit::where('commit_uuid', $requestedCommitUuid)->exists()) {
                throw new BchatCommitRelayException('Benturan idempotensi commit: commit_uuid sudah terdaftar dengan payload berbeda.', 'COMMIT_CONFLICT', 409);
            }

            // 8. Validasi Monotonisitas Epoch
            if ($fromEpoch !== (int) $room->current_epoch) {
                throw new BchatCommitRelayException(
                    "from_epoch [{$fromEpoch}] tidak sesuai dengan epoch aktif room saat ini [{$room->current_epoch}].",
                    'EPOCH_MISMATCH',
                    422
                );
            }

            if ($toEpoch !== $fromEpoch + 1) {
                throw new BchatCommitRelayException(
                    "to_epoch [{$toEpoch}] wajib tepat 1 tingkat lebih tinggi dari from_epoch [{$fromEpoch}].",
                    'INVALID_TARGET_EPOCH',
                    422
                );
            }

            if ($existingTransition) {
                throw new BchatCommitRelayException(
                    "Transisi epoch [{$fromEpoch} -> {$toEpoch}] pada sesi aktif sudah ada dengan status [{$existingTransition->status}] (commit: {$existingTransition->commit_uuid}).",
                    'EPOCH_TRANSITION_ALREADY_EXISTS',
                    409
                );
            }

            // 9. Validasi Spesifik ADD vs REMOVE
            $welcomeOpUuid = null;
            $keyPackage = null;
            $targetEviction = null;

            if ($commitType === 'ADD') {
                if ($hasEvictionTable) {
                    $unresolvedEviction = $lockedEvictions->first(fn (BchatDeviceEviction $e) => $e->isUnresolved());
                    if ($unresolvedEviction) {
                        throw new BchatCommitRelayException(
                            'Ruang obrolan memiliki eviksi perangkat yang belum selesai. Selesaikan Remove Commit atau rotasi sesi sebelum menambahkan perangkat baru.',
                            'EVICTION_PENDING_BEFORE_ADD',
                            409
                        );
                    }
                }

                if ($addedDeviceUuid) {
                    if (!$addedDevice || $addedDevice->status !== 'ACTIVE' || !$addedDevice->is_trusted) {
                        throw new BchatCommitRelayException('Perangkat yang ditambahkan tidak valid atau belum berstatus tepercaya.', 'ADDED_DEVICE_INVALID', 422);
                    }

                    // INVARIAN OTORISASI: Pemilik perangkat yang ditambahkan WAJIB anggota resmi ruang obrolan
                    $isAddedUserMember = BchatRoomMember::where('room_id', $room->id)
                        ->where('user_id', $addedDevice->user_id)
                        ->where('is_active', true)
                        ->exists();
                    if (!$isAddedUserMember) {
                        throw new BchatCommitRelayException('Pemilik perangkat yang ditambahkan bukan anggota aktif ruang obrolan.', 'ADDED_DEVICE_NOT_ROOM_MEMBER', 403);
                    }

                    // INVARIAN KEYPACKAGE: Kunci & konsumsi KeyPackage atomik di dalam transaksi yang sama
                    if (empty($keyPackageHash)) {
                        throw new BchatCommitRelayException('key_package_hash wajib disertakan saat menambahkan perangkat.', 'KEY_PACKAGE_HASH_REQUIRED', 422);
                    }

                    $keyPackage = BchatKeyPackage::where('key_package_hash', $keyPackageHash)
                        ->lockForUpdate()
                        ->first();

                    if (!$keyPackage) {
                        throw new BchatCommitRelayException('KeyPackage tidak ditemukan.', 'KEY_PACKAGE_NOT_FOUND', 404);
                    }

                    if ((bool) $keyPackage->is_consumed) {
                        throw new BchatCommitRelayException('KeyPackage sudah pernah dikonsumsi.', 'KEY_PACKAGE_ALREADY_CONSUMED', 409);
                    }

                    if ((int) $keyPackage->user_id !== (int) $addedDevice->user_id || (int) $keyPackage->device_id !== (int) $addedDevice->id) {
                        throw new BchatCommitRelayException('KeyPackage tidak cocok dengan perangkat penerima.', 'KEY_PACKAGE_MISMATCH', 422);
                    }

                    // Tandai KeyPackage terkonsumsi di dalam transaksi ini
                    $keyPackage->is_consumed = true;
                    $keyPackage->consumed_at = now();
                    $keyPackage->save();

                    // Welcome Challenge untuk perangkat baru
                    if ($welcomeWireBase64) {
                        $rawWelcomeBytes = base64_decode($welcomeWireBase64, true);
                        if ($rawWelcomeBytes === false || strlen($rawWelcomeBytes) === 0) {
                            throw new BchatCommitRelayException('welcome_wire_base64 tidak valid.', 'INVALID_WELCOME_BASE64', 422);
                        }

                        $welcomeOpUuid = (string) Str::uuid();
                        $challengeUuid = (string) Str::uuid();
                        $challengeNonce = bin2hex(random_bytes(32));

                        BchatWelcomeChallenge::create([
                            'welcome_operation_uuid' => $welcomeOpUuid,
                            'room_id'                => $room->id,
                            'session_id'             => $activeSession->id,
                            'recipient_user_id'      => $addedDevice->user_id,
                            'recipient_device_id'    => $addedDevice->id,
                            'welcome_message'        => $rawWelcomeBytes,
                            'group_id_hash'          => $activeSession->group_id_hash ?? $room->group_id_hash ?? '',
                            'epoch'                  => $toEpoch,
                            'operation_status'       => 'ACTIVE',
                            'challenge_uuid'         => $challengeUuid,
                            'challenge_nonce'        => $challengeNonce,
                            'challenge_generation'   => 1,
                            'challenge_status'       => 'ISSUED',
                            'expires_at'             => now()->addMinutes(30),
                        ]);
                    }
                }
            } else {
                // Validasi khusus Commit REMOVE
                if ($pendingSession) {
                    throw new BchatCommitRelayException(
                        'Rotasi sesi generasi baru berstatus PENDING sedang berlangsung pada ruang obrolan ini.',
                        'SESSION_ROTATION_PENDING',
                        409
                    );
                }

                if (!$removedDevice) {
                    throw new BchatCommitRelayException('Perangkat target Remove Commit tidak ditemukan.', 'REMOVED_DEVICE_NOT_FOUND', 404);
                }

                if ((int) $removedDevice->id === (int) $senderDevice->id) {
                    throw new BchatCommitRelayException('Perangkat pengirim tidak diperbolehkan menghapus dirinya sendiri melalui Remove Commit.', 'CANNOT_REMOVE_SELF', 422);
                }

                $isRemovedUserMember = BchatRoomMember::where('room_id', $room->id)
                    ->where('user_id', $removedDevice->user_id)
                    ->where('is_active', true)
                    ->exists();
                if (!$isRemovedUserMember) {
                    throw new BchatCommitRelayException('Pemilik perangkat target bukan anggota aktif ruang obrolan.', 'REMOVED_DEVICE_NOT_ROOM_MEMBER', 403);
                }

                if ($removedDevice->status !== 'REVOKED') {
                    throw new BchatCommitRelayException(
                        'Target Remove Commit wajib berstatus REVOKED secara administratif sebelum dieviksi dari grup MLS.',
                        'TARGET_DEVICE_NOT_REVOKED',
                        409
                    );
                }

                $alreadyRemovedCommit = BchatCommit::where('room_id', $room->id)
                    ->where('session_id', $activeSession->id)
                    ->where('commit_type', 'REMOVE')
                    ->where('removed_device_id', $removedDevice->id)
                    ->where('status', 'ACTIVE')
                    ->lockForUpdate()
                    ->exists();
                if ($alreadyRemovedCommit) {
                    throw new BchatCommitRelayException(
                        'Perangkat target sudah dikeluarkan pada sesi MLS aktif ini.',
                        'DEVICE_ALREADY_REMOVED',
                        409
                    );
                }

                if ($hasEvictionTable) {
                    $targetEviction = $lockedEvictions->first(
                        fn (BchatDeviceEviction $e) => (int) $e->target_device_id === (int) $removedDevice->id
                    );

                    if ($targetEviction) {
                        if ($targetEviction->resolution_mode === BchatDeviceEviction::MODE_REQUIRES_DEVICE_ONBOARDING) {
                            throw new BchatCommitRelayException(
                                'Pengguna tidak memiliki perangkat tepercaya tersisa. Diperlukan pendaftaran perangkat baru dan rotasi sesi.',
                                'REQUIRES_DEVICE_ONBOARDING',
                                409
                            );
                        }

                        if (!$targetEviction->isUnresolved()) {
                            throw new BchatCommitRelayException(
                                "Eviksi perangkat target sudah terselesaikan dengan status [{$targetEviction->resolution_mode}].",
                                'DEVICE_ALREADY_EVICTED',
                                409
                            );
                        }
                    }
                }
            }

            // 10. Simpan Rekaman BchatCommit dengan status PENDING_ACKS (Two-Phase Gate)
            $commitUuid = $requestedCommitUuid ?: (string) Str::uuid();
            $commit = BchatCommit::create([
                'commit_uuid'            => $commitUuid,
                'room_id'                => $room->id,
                'session_id'             => $activeSession->id,
                'sender_user_id'         => $senderUser->id,
                'sender_device_id'       => $senderDevice->id,
                'commit_type'            => $commitType,
                'from_epoch'             => $fromEpoch,
                'to_epoch'               => $toEpoch,
                'commit_message'         => $rawCommitBytes,
                'commit_hash'            => $commitHash,
                'added_device_id'        => $addedDevice?->id,
                'removed_device_id'      => $removedDevice?->id,
                'removed_leaf_index'     => $commitType === 'REMOVE' ? $removedLeafIndex : null,
                'key_package_id'         => $keyPackage?->id,
                'welcome_operation_uuid' => $welcomeOpUuid,
                'status'                 => 'PENDING_ACKS',
            ]);

            if ($commitType === 'REMOVE' && $hasEvictionTable && $removedDevice) {
                if ($targetEviction) {
                    $targetEviction->update([
                        'resolution_mode'     => BchatDeviceEviction::MODE_COMMIT_PENDING_ACKS,
                        'remove_commit_id'    => $commit->id,
                        'removed_leaf_index'  => $removedLeafIndex,
                        'initiator_device_id' => $senderDevice->id,
                    ]);
                } else {
                    BchatDeviceEviction::create([
                        'eviction_uuid'       => (string) Str::uuid(),
                        'room_id'             => $room->id,
                        'session_id'          => $activeSession->id,
                        'target_user_id'      => $removedDevice->user_id,
                        'target_device_id'    => $removedDevice->id,
                        'resolution_mode'     => BchatDeviceEviction::MODE_COMMIT_PENDING_ACKS,
                        'remove_commit_id'    => $commit->id,
                        'removed_leaf_index'  => $removedLeafIndex,
                        'initiator_device_id' => $senderDevice->id,
                    ]);
                }
            }

            // 11. Catat COMMIT_ACK untuk pengirim/inisiator dengan konteks domain-separated
            $canonicalSenderPayload = self::buildCanonicalAckPayload(
                commitType: $commitType,
                roomUuid: $room->room_uuid,
                sessionUuid: $activeSession->session_uuid,
                commitUuid: $commit->commit_uuid,
                signingDeviceUuid: $senderDevice->device_uuid,
                ackedEpoch: $toEpoch,
                removedDeviceUuid: $removedDevice?->device_uuid,
                ackType: 'COMMIT_ACK'
            );

            $storedSenderSignature = 'INITIATOR_SELF_ACK';
            if ($senderAckSignature !== null) {
                self::verifyEd25519Signature($senderDevice, $canonicalSenderPayload, $senderAckSignature);
                $storedSenderSignature = $senderAckSignature;
            }

            BchatCommitAck::create([
                'commit_id'         => $commit->id,
                'device_id'         => $senderDevice->id,
                'user_id'           => $senderUser->id,
                'ack_type'          => 'COMMIT_ACK',
                'acked_epoch'       => $toEpoch,
                'signature'         => $storedSenderSignature,
                'canonical_payload' => $canonicalSenderPayload,
                'acked_at'          => now(),
            ]);

            // INVARIAN KRUSIAL TWO-PHASE:
            // room.current_epoch TIDAK DIMAJUKAN DI SINI!
            // Epoch hanya maju setelah seluruh ACK yang diwajibkan lengkap via evaluateAndFinalizeTransition.

            self::evaluateAndFinalizeTransition($commit, $room, $activeSession);

            return [
                'commit'      => $commit->fresh(['addedDevice:id,device_uuid', 'removedDevice:id,device_uuid']),
                'is_replayed' => false,
            ];
        }, 3);

        // 12. Siarkan sinyal realtime Reverb (After-Commit)
        if (!$result['is_replayed']) {
            try {
                $commit = $result['commit'];
                event(new BchatCommitPublished(
                    roomUuid: $roomUuid,
                    commitUuid: $commit->commit_uuid,
                    fromEpoch: (int) $commit->from_epoch,
                    toEpoch: (int) $commit->to_epoch,
                    commitHash: $commit->commit_hash,
                    addedDeviceUuid: $addedDeviceUuid,
                    createdAt: $commit->created_at?->toIso8601String() ?? now()->toIso8601String(),
                    commitType: strtoupper((string) ($commit->commit_type ?? 'ADD')),
                    removedDeviceUuid: $commit->removedDevice?->device_uuid ?? $removedDeviceUuid
                ));
            } catch (Throwable $e) {
                Log::warning('Sinyal Reverb BchatCommitPublished gagal disiarkan: ' . $e->getMessage());
            }
        }

        return $result;
    }

    /**
     * Mengambil daftar commit yang belum di-ACK atau commit sejak epoch tertentu pada sesi ACTIVE saat ini.
     * Mendukung pemulihan Welcome aktif (?include_active_welcome=true) secara read-only untuk target perangkat yang sah.
     */
    public function getPendingCommits(
        User $user,
        BchatUserDevice $device,
        string $roomUuid,
        ?int $sinceEpoch = null,
        bool $includeActiveWelcome = false
    ): array {
        $room = BchatRoom::with(['penugasanPembimbing'])
            ->where('room_uuid', $roomUuid)
            ->first();
        if (!$room) {
            throw new BchatCommitRelayException('Ruang obrolan tidak ditemukan.', 'ROOM_NOT_FOUND', 404);
        }

        $isMember = BchatRoomMember::where('room_id', $room->id)
            ->where('user_id', $user->id)
            ->where('is_active', true)
            ->exists();
        if (!$isMember) {
            throw new BchatCommitRelayException('Bukan anggota aktif ruang obrolan.', 'NOT_ROOM_MEMBER', 403);
        }

        $penugasan = $room->penugasanPembimbing;
        if (!$user->can('view', $room) || !$penugasan || $penugasan->status_penugasan === 'DIBATALKAN') {
            throw new BchatCommitRelayException(
                'Pengguna tidak memiliki izin mengakses daftar commit pada ruang obrolan ini.',
                'FORBIDDEN_ROOM_ACCESS',
                403
            );
        }

        // Room arsip (DIGANTI -> ARCHIVED_READONLY) tetap mengizinkan akses baca histori pesan,
        // namun tidak mengembalikan pending commit maupun membuka ulang transisi MLS.
        if ($room->status !== 'ACTIVE' || $penugasan->status_penugasan !== 'AKTIF') {
            return [];
        }

        $activeSession = BchatRoomSession::where('room_id', $room->id)
            ->where('status', 'ACTIVE')
            ->first();

        if (!$activeSession) {
            return [];
        }

        $query = BchatCommit::where('room_id', $room->id)
            ->where('session_id', $activeSession->id)
            ->whereIn('status', ['PENDING_ACKS', 'ACTIVE'])
            ->orderBy('to_epoch', 'asc');

        if ($sinceEpoch !== null) {
            $query->where('to_epoch', '>', $sinceEpoch);
        } else {
            $ackedCommitIds = BchatCommitAck::where('device_id', $device->id)->pluck('commit_id');
            if ($includeActiveWelcome) {
                // Sertakan commit yang belum di-ACK ATAU commit aktif pada epoch saat ini di mana perangkat ini adalah target penambahan yang sah
                $query->where(function ($q) use ($ackedCommitIds, $device, $room) {
                    $q->whereNotIn('id', $ackedCommitIds)
                      ->orWhere(function ($sub) use ($device, $room) {
                          $sub->where('added_device_id', $device->id)
                              ->where('status', 'ACTIVE')
                              ->where('to_epoch', $room->current_epoch);
                      });
                });
            } else {
                $query->whereNotIn('id', $ackedCommitIds);
            }
        }

        $commits = $query->get();

        return $commits->map(function ($c) use ($device, $activeSession) {
            $welcomeWire = null;
            if ($c->added_device_id === $device->id && $c->welcome_operation_uuid) {
                $challenge = BchatWelcomeChallenge::where('welcome_operation_uuid', $c->welcome_operation_uuid)
                    ->where('session_id', $c->session_id)
                    ->where('recipient_device_id', $device->id)
                    ->first();
                if ($challenge && $challenge->welcome_message) {
                    $welcomeWire = base64_encode($challenge->welcome_message);
                }
            }

            $commitSessionUuid = ((int) $c->session_id === (int) $activeSession->id)
                ? $activeSession->session_uuid
                : null;

            return [
                'commit_uuid'            => $c->commit_uuid,
                'session_uuid'           => $commitSessionUuid,
                'commit_type'            => $c->commit_type ?? 'ADD',
                'from_epoch'             => (string) $c->from_epoch,
                'to_epoch'               => (string) $c->to_epoch,
                'commit_wire_base64'     => base64_encode($c->commit_message),
                'welcome_wire_base64'    => $welcomeWire,
                'commit_hash'            => $c->commit_hash,
                'status'                 => $c->status,
                'sender_device_uuid'     => $c->senderDevice?->device_uuid,
                'added_device_uuid'      => $c->addedDevice?->device_uuid,
                'removed_device_uuid'    => $c->removedDevice?->device_uuid,
                'removed_leaf_index'     => $c->removed_leaf_index,
                'key_package_hash'       => $c->keyPackage?->key_package_hash,
                'welcome_operation_uuid' => $c->welcome_operation_uuid,
                'created_at'             => $c->created_at?->toIso8601String(),
            ];
        })->values()->all();
    }

    /**
     * Mencatat bukti COMMIT_ACK kriptografis Ed25519 untuk ANGGOTA LAMA yang memproses pesan Commit.
     */
    public function ackCommit(
        User $user,
        BchatUserDevice $device,
        string $commitUuid,
        string $signature,
        int $ackedEpoch,
        ?string $expectedRoomUuid = null,
        ?string $expectedRemovedDeviceUuid = null,
        ?bool $removalVerified = null
    ): array {
        return DB::transaction(function () use (
            $user,
            $device,
            $commitUuid,
            $signature,
            $ackedEpoch,
            $expectedRoomUuid,
            $expectedRemovedDeviceUuid,
            $removalVerified
        ) {
            ['commit' => $commit, 'room' => $room, 'session' => $session, 'device' => $lockedDevice] = $this->validateBaseAckPreconditions(
                $user,
                $device,
                $commitUuid,
                $expectedRoomUuid
            );

            $commitType = strtoupper((string) ($commit->commit_type ?? 'ADD'));

            // 3. Verifikasi Tipe ACK:
            // - Perangkat baru yang ditambahkan tidak boleh mengirim COMMIT_ACK
            // - Perangkat yang dicabut pada REMOVE Commit tidak boleh mengirim ACK
            if (!empty($commit->added_device_id) && (int) $lockedDevice->id === (int) $commit->added_device_id) {
                throw new BchatCommitRelayException(
                    'Perangkat yang baru ditambahkan wajib mengirimkan WELCOME_ACK setelah memproses Welcome, bukan COMMIT_ACK.',
                    'INVALID_ACK_TYPE_FOR_DEVICE',
                    422
                );
            }

            if (!empty($commit->removed_device_id) && (int) $lockedDevice->id === (int) $commit->removed_device_id) {
                throw new BchatCommitRelayException(
                    'Perangkat yang dikeluarkan oleh Remove Commit dilarang mengirimkan COMMIT_ACK.',
                    'REMOVED_DEVICE_CANNOT_ACK',
                    403
                );
            }

            $removedDeviceUuid = null;
            if ($commitType === 'REMOVE') {
                $removedDevice = $commit->removed_device_id
                    ? BchatUserDevice::find($commit->removed_device_id)
                    : null;
                if (!$removedDevice) {
                    throw new BchatCommitRelayException(
                        'Metadata perangkat target pada Remove Commit tidak lengkap.',
                        'REMOVED_DEVICE_NOT_FOUND',
                        409
                    );
                }
                $removedDeviceUuid = strtolower((string) $removedDevice->device_uuid);

                if ($expectedRemovedDeviceUuid !== null && trim($expectedRemovedDeviceUuid) !== '' && strtolower(trim($expectedRemovedDeviceUuid)) !== $removedDeviceUuid) {
                    throw new BchatCommitRelayException(
                        'removed_device_uuid ACK tidak sesuai dengan target Remove Commit.',
                        'REMOVED_DEVICE_MISMATCH',
                        422
                    );
                }

                if ($removalVerified === false) {
                    throw new BchatCommitRelayException(
                        'Pemrosesan Remove Commit harus memverifikasi pengeluaran perangkat sebelum mengirim ACK.',
                        'REMOVAL_NOT_VERIFIED',
                        422
                    );
                }
            }

            // 4. Verifikasi Epoch
            if ((int) $commit->to_epoch !== $ackedEpoch) {
                throw new BchatCommitRelayException(
                    "acked_epoch [{$ackedEpoch}] tidak sesuai dengan to_epoch commit [{$commit->to_epoch}].",
                    'EPOCH_MISMATCH',
                    422
                );
            }

            // 5. Idempotensi ACK (untuk commit PENDING_ACKS atau ACTIVE yang sudah di-ACK perangkat ini)
            $existingAck = BchatCommitAck::where('commit_id', $commit->id)
                ->where('device_id', $lockedDevice->id)
                ->first();
            if ($existingAck) {
                return [
                    'ack'         => $existingAck,
                    'is_replayed' => true,
                    'status'      => $commit->status,
                    'is_complete' => $commit->status === 'ACTIVE',
                ];
            }

            if ($commit->status !== 'PENDING_ACKS') {
                throw new BchatCommitRelayException(
                    "Commit tidak menerima ACK baru karena status saat ini adalah [{$commit->status}].",
                    'INVALID_COMMIT_STATUS',
                    409
                );
            }

            // 6. Verifikasi Signature Ed25519 Terikat Konteks Lengkap (dipisahkan domain-nya antara ADD dan REMOVE)
            $canonicalPayload = self::buildCanonicalAckPayload(
                commitType: $commitType,
                roomUuid: $room->room_uuid,
                sessionUuid: $session->session_uuid,
                commitUuid: $commit->commit_uuid,
                signingDeviceUuid: $lockedDevice->device_uuid,
                ackedEpoch: $ackedEpoch,
                removedDeviceUuid: $removedDeviceUuid,
                ackType: 'COMMIT_ACK'
            );
            self::verifyEd25519Signature($lockedDevice, $canonicalPayload, $signature);

            // 7. Simpan BchatCommitAck
            $ack = BchatCommitAck::create([
                'commit_id'         => $commit->id,
                'device_id'         => $lockedDevice->id,
                'user_id'           => $user->id,
                'ack_type'          => 'COMMIT_ACK',
                'acked_epoch'       => $ackedEpoch,
                'signature'         => $signature,
                'canonical_payload' => $canonicalPayload,
                'acked_at'          => now(),
            ]);

            // 8. Evaluasi Kuorum Transisi Dua Fase
            $finalized = self::evaluateAndFinalizeTransition($commit, $room, $session);

            return [
                'ack'         => $ack,
                'is_replayed' => false,
                'status'      => $commit->fresh()->status,
                'is_complete' => $finalized,
            ];
        }, 3);
    }

    /**
     * Mencatat bukti WELCOME_ACK kriptografis Ed25519 untuk ANGGOTA BARU yang memproses pesan Welcome.
     */
    public function ackWelcome(
        User $user,
        BchatUserDevice $device,
        string $commitUuid,
        string $signature,
        int $ackedEpoch,
        ?string $expectedRoomUuid = null
    ): array {
        return DB::transaction(function () use ($user, $device, $commitUuid, $signature, $ackedEpoch, $expectedRoomUuid) {
            ['commit' => $commit, 'room' => $room, 'session' => $session, 'device' => $lockedDevice] = $this->validateBaseAckPreconditions(
                $user,
                $device,
                $commitUuid,
                $expectedRoomUuid
            );

            if (strtoupper((string) ($commit->commit_type ?? 'ADD')) === 'REMOVE') {
                throw new BchatCommitRelayException(
                    'Commit REMOVE tidak menghasilkan Welcome dan tidak menerima WELCOME_ACK.',
                    'INVALID_ACK_TYPE_FOR_REMOVE_COMMIT',
                    422
                );
            }

            // 3. Verifikasi Sasaran: Hanya perangkat yang ditambahkan yang boleh mengirim WELCOME_ACK
            if (empty($commit->added_device_id) || (int) $lockedDevice->id !== (int) $commit->added_device_id) {
                throw new BchatCommitRelayException(
                    'Perangkat ini bukan perangkat yang ditambahkan pada transaksi Commit ini.',
                    'DEVICE_NOT_ADDED_RECIPIENT',
                    422
                );
            }

            // 4. Verifikasi Epoch
            if ((int) $commit->to_epoch !== $ackedEpoch) {
                throw new BchatCommitRelayException(
                    "acked_epoch [{$ackedEpoch}] tidak sesuai dengan to_epoch commit [{$commit->to_epoch}].",
                    'EPOCH_MISMATCH',
                    422
                );
            }

            // 5. Idempotensi ACK
            $existingAck = BchatCommitAck::where('commit_id', $commit->id)
                ->where('device_id', $lockedDevice->id)
                ->first();
            if ($existingAck) {
                return [
                    'ack'         => $existingAck,
                    'is_replayed' => true,
                    'status'      => $commit->status,
                    'is_complete' => $commit->status === 'ACTIVE',
                ];
            }

            if ($commit->status !== 'PENDING_ACKS') {
                throw new BchatCommitRelayException(
                    "Commit tidak menerima ACK baru karena status saat ini adalah [{$commit->status}].",
                    'INVALID_COMMIT_STATUS',
                    409
                );
            }

            // 6. Verifikasi Signature Ed25519 Terikat Konteks Lengkap
            $canonicalPayload = self::buildCanonicalAckPayload(
                commitType: 'ADD',
                roomUuid: $room->room_uuid,
                sessionUuid: $session->session_uuid,
                commitUuid: $commit->commit_uuid,
                signingDeviceUuid: $lockedDevice->device_uuid,
                ackedEpoch: $ackedEpoch,
                removedDeviceUuid: null,
                ackType: 'WELCOME_ACK'
            );
            self::verifyEd25519Signature($lockedDevice, $canonicalPayload, $signature);

            // 7. Simpan BchatCommitAck
            $ack = BchatCommitAck::create([
                'commit_id'         => $commit->id,
                'device_id'         => $lockedDevice->id,
                'user_id'           => $user->id,
                'ack_type'          => 'WELCOME_ACK',
                'acked_epoch'       => $ackedEpoch,
                'signature'         => $signature,
                'canonical_payload' => $canonicalPayload,
                'acked_at'          => now(),
            ]);

            // 8. Konsumsi Welcome Challenge jika ada
            if ($commit->welcome_operation_uuid) {
                BchatWelcomeChallenge::where('welcome_operation_uuid', $commit->welcome_operation_uuid)
                    ->update([
                        'operation_status' => 'CONSUMED',
                        'challenge_status' => 'CONSUMED',
                        'consumed_at'      => now(),
                    ]);
            }

            // 9. Evaluasi Kuorum Transisi Dua Fase
            $finalized = self::evaluateAndFinalizeTransition($commit, $room, $session);

            return [
                'ack'         => $ack,
                'is_replayed' => false,
                'status'      => $commit->fresh()->status,
                'is_complete' => $finalized,
            ];
        }, 3);
    }

    public static function buildCanonicalAckPayload(
        string $commitType,
        string $roomUuid,
        string $sessionUuid,
        string $commitUuid,
        string $signingDeviceUuid,
        int $ackedEpoch,
        ?string $removedDeviceUuid = null,
        string $ackType = 'COMMIT_ACK'
    ): string {
        $cleanRoomUuid = strtolower(trim($roomUuid));
        $cleanSessionUuid = strtolower(trim($sessionUuid));
        $cleanCommitUuid = strtolower(trim($commitUuid));
        $cleanSignerUuid = strtolower(trim($signingDeviceUuid));

        if (strtoupper($ackType) === 'WELCOME_ACK') {
            return "WELCOME_ACK:{$cleanRoomUuid}:{$cleanSessionUuid}:{$cleanCommitUuid}:{$cleanSignerUuid}:{$ackedEpoch}";
        }

        if (strtoupper($commitType) === 'REMOVE') {
            $cleanRemovedUuid = strtolower(trim((string) $removedDeviceUuid));

            return "COMMIT_ACK_REMOVE:{$cleanRoomUuid}:{$cleanSessionUuid}:{$cleanCommitUuid}:{$cleanRemovedUuid}:{$cleanSignerUuid}:{$ackedEpoch}";
        }

        return "COMMIT_ACK:{$cleanRoomUuid}:{$cleanSessionUuid}:{$cleanCommitUuid}:{$cleanSignerUuid}:{$ackedEpoch}";
    }

    /**
     * Menandai bahwa eviksi perangkat pada ruang aktif memerlukan Fallback Rotasi Sesi
     * karena pemetaan leaf Remove Commit tidak tersedia atau ambigu.
     */
    public function markEvictionRequiresFallback(
        User $user,
        BchatUserDevice $callingDevice,
        string $roomUuid,
        string $evictionUuid,
        string $reason = 'DETERMINISTIC_LEAF_MAPPING_UNAVAILABLE'
    ): BchatDeviceEviction {
        $cleanRoomUuid = strtolower(trim($roomUuid));
        $cleanEvictionUuid = strtolower(trim($evictionUuid));

        return DB::transaction(function () use ($user, $callingDevice, $cleanRoomUuid, $cleanEvictionUuid, $reason) {
            $room = BchatRoom::where('room_uuid', $cleanRoomUuid)->lockForUpdate()->first();
            if (!$room || $room->status !== 'ACTIVE') {
                throw new BchatCommitRelayException('Ruang obrolan aktif tidak ditemukan.', 'ROOM_NOT_ACTIVE', 404);
            }

            $isMember = BchatRoomMember::where('room_id', $room->id)
                ->where('user_id', $user->id)
                ->where('is_active', true)
                ->exists();
            if (!$isMember) {
                throw new BchatCommitRelayException('Bukan anggota aktif ruang obrolan ini.', 'NOT_ROOM_MEMBER', 403);
            }

            $penugasan = $room->penugasanPembimbing;
            if (!$penugasan || $penugasan->status_penugasan !== 'AKTIF') {
                throw new BchatCommitRelayException('Penugasan pembimbing akademik tidak aktif.', 'ASSIGNMENT_INACTIVE', 403);
            }

            $activeSession = BchatRoomSession::where('room_id', $room->id)
                ->where('status', 'ACTIVE')
                ->lockForUpdate()
                ->first();
            if (!$activeSession) {
                throw new BchatCommitRelayException('Tidak ada sesi aktif pada ruang obrolan ini.', 'NO_ACTIVE_SESSION', 409);
            }

            $pendingCommit = BchatCommit::where('room_id', $room->id)
                ->where('session_id', $activeSession->id)
                ->where('status', 'PENDING_ACKS')
                ->lockForUpdate()
                ->first();
            if ($pendingCommit) {
                throw new BchatCommitRelayException(
                    'Tidak dapat mengalihkan eviksi ke fallback sesi baru ketika terdapat Commit berstatus PENDING_ACKS.',
                    'TRANSITION_ALREADY_PENDING',
                    409
                );
            }

            $eviction = BchatDeviceEviction::where('room_id', $room->id)
                ->where('session_id', $activeSession->id)
                ->where('eviction_uuid', $cleanEvictionUuid)
                ->lockForUpdate()
                ->first();
            if (!$eviction) {
                throw new BchatCommitRelayException('Data eviksi perangkat tidak ditemukan pada sesi aktif.', 'EVICTION_NOT_FOUND', 404);
            }

            $lockedDevice = BchatUserDevice::where('id', $callingDevice->id)->lockForUpdate()->first();
            if (!$lockedDevice || $lockedDevice->status !== 'ACTIVE' || !$lockedDevice->is_trusted) {
                throw new BchatCommitRelayException('Perangkat pemanggil tidak aktif atau belum tepercaya.', 'DEVICE_NOT_TRUSTED', 403);
            }

            if (in_array($eviction->resolution_mode, [
                BchatDeviceEviction::MODE_EVICTED_BY_REMOVE_COMMIT,
                BchatDeviceEviction::MODE_SUPERSEDED_BY_NEW_SESSION,
            ], true)) {
                throw new BchatCommitRelayException(
                    "Status eviksi saat ini [{$eviction->resolution_mode}] sudah final.",
                    'EVICTION_ALREADY_RESOLVED',
                    409
                );
            }

            if ($eviction->resolution_mode === BchatDeviceEviction::MODE_REQUIRES_DEVICE_ONBOARDING) {
                return $eviction;
            }

            $eviction->update([
                'resolution_mode' => BchatDeviceEviction::MODE_FALLBACK_SESSION_REQUIRED,
                'fallback_reason' => mb_substr(trim($reason) ?: 'DETERMINISTIC_LEAF_MAPPING_UNAVAILABLE', 0, 255),
            ]);

            return $eviction->fresh();
        }, 3);
    }

    /**
     * Membatalkan transisi Commit berstatus PENDING_ACKS secara aman (misalnya saat salah satu
     * perangkat lama yang dibutuhkan untuk kuorum ACK sudah hilang/tidak dapat diakses).
     *
     * Invarian keamanan:
     * - Commit yang sudah ACTIVE tidak dapat dibatalkan (fail-closed HTTP 409).
     * - KeyPackage yang sudah ditandai is_consumed tetap dipertahankan agar tidak pernah dipakai ulang.
     * - Welcome Challenge terkait yang masih ACTIVE ditandai REVOKED_SUPERSEDED / EXPIRED.
     * - Menyiarkan event Reverb agar seluruh perangkat terhubung segera melakukan rekonsiliasi.
     *
     * @return array{commit: BchatCommit, is_replayed: bool}
     */
    public function abortPendingCommit(
        User $user,
        BchatUserDevice $callingDevice,
        string $roomUuid,
        string $commitUuid,
        ?string $reason = null
    ): array {
        $cleanRoomUuid = strtolower(trim($roomUuid));
        $cleanCommitUuid = strtolower(trim($commitUuid));

        $result = DB::transaction(function () use ($user, $callingDevice, $cleanRoomUuid, $cleanCommitUuid) {
            ['commit' => $commit, 'room' => $room, 'session' => $session] = $this->validateBaseAckPreconditions(
                $user,
                $callingDevice,
                $cleanCommitUuid,
                $cleanRoomUuid,
                true
            );

            $lockedCommit = BchatCommit::where('id', $commit->id)->lockForUpdate()->first();
            if (!$lockedCommit) {
                throw new BchatCommitRelayException('Commit tidak ditemukan.', 'COMMIT_NOT_FOUND', 404);
            }

            if ($lockedCommit->status === 'ABORTED') {
                return [
                    'commit'      => $lockedCommit->fresh(['addedDevice:id,device_uuid', 'removedDevice:id,device_uuid']),
                    'room'        => $room,
                    'is_replayed' => true,
                ];
            }

            if ($lockedCommit->status !== 'PENDING_ACKS') {
                throw new BchatCommitRelayException(
                    "Commit tidak dapat dibatalkan karena status saat ini adalah [{$lockedCommit->status}].",
                    'COMMIT_NOT_PENDING_FOR_ABORT',
                    409
                );
            }

            $lockedCommit->status = 'ABORTED';
            $lockedCommit->save();

            if ($lockedCommit->welcome_operation_uuid) {
                BchatWelcomeChallenge::where('welcome_operation_uuid', $lockedCommit->welcome_operation_uuid)
                    ->where('operation_status', 'ACTIVE')
                    ->lockForUpdate()
                    ->get()
                    ->each(function (BchatWelcomeChallenge $challenge): void {
                        $challenge->update([
                            'operation_status' => 'REVOKED_SUPERSEDED',
                            'challenge_status' => 'EXPIRED',
                        ]);
                    });
            }

            if (strtoupper((string) ($lockedCommit->commit_type ?? 'ADD')) === 'REMOVE' && Schema::hasTable('bchat_device_evictions')) {
                BchatDeviceEviction::where('room_id', $room->id)
                    ->where('session_id', $session->id)
                    ->where('remove_commit_id', $lockedCommit->id)
                    ->where('resolution_mode', BchatDeviceEviction::MODE_COMMIT_PENDING_ACKS)
                    ->lockForUpdate()
                    ->get()
                    ->each(function (BchatDeviceEviction $eviction): void {
                        $eviction->update([
                            'resolution_mode'    => BchatDeviceEviction::MODE_PENDING_REMOVE_COMMIT,
                            'remove_commit_id'   => null,
                            'removed_leaf_index' => null,
                        ]);
                    });
            }

            return [
                'commit'      => $lockedCommit->fresh(['addedDevice:id,device_uuid', 'removedDevice:id,device_uuid']),
                'room'        => $room,
                'is_replayed' => false,
            ];
        }, 3);

        if (!$result['is_replayed']) {
            try {
                $aborted = $result['commit'];
                event(new BchatCommitPublished(
                    roomUuid: $result['room']->room_uuid,
                    commitUuid: $aborted->commit_uuid,
                    fromEpoch: (int) $aborted->from_epoch,
                    toEpoch: (int) $aborted->to_epoch,
                    commitHash: $aborted->commit_hash,
                    addedDeviceUuid: $aborted->addedDevice?->device_uuid,
                    createdAt: $aborted->updated_at?->toIso8601String() ?? now()->toIso8601String(),
                    commitType: strtoupper((string) ($aborted->commit_type ?? 'ADD')),
                    removedDeviceUuid: $aborted->removedDevice?->device_uuid
                ));
            } catch (Throwable $e) {
                Log::warning('Sinyal Reverb pembatalan Commit BchatCommitPublished gagal disiarkan: ' . $e->getMessage());
            }
        }

        return [
            'commit'      => $result['commit'],
            'is_replayed' => $result['is_replayed'],
        ];
    }

    /**
     * Memeriksa kesesuaian identitas transisi (room, session, epoch, commit_type, target device, commit_uuid)
     * untuk jalur idempoten publishCommit.
     */
    private function isSameTransitionContext(
        BchatCommit $commit,
        int $roomId,
        int $sessionId,
        int $fromEpoch,
        int $toEpoch,
        string $commitType = 'ADD',
        ?int $addedDeviceId = null,
        ?int $removedDeviceId = null,
        ?int $removedLeafIndex = null,
        ?string $requestedCommitUuid = null
    ): bool {
        $existingType = strtoupper((string) ($commit->commit_type ?? 'ADD'));

        if ((int) $commit->room_id !== $roomId ||
            (int) $commit->session_id !== $sessionId ||
            (int) $commit->from_epoch !== $fromEpoch ||
            (int) $commit->to_epoch !== $toEpoch ||
            $existingType !== strtoupper($commitType) ||
            ($commit->added_device_id !== null ? (int) $commit->added_device_id : null) !== $addedDeviceId ||
            ($commit->removed_device_id !== null ? (int) $commit->removed_device_id : null) !== $removedDeviceId ||
            ($commit->removed_leaf_index !== null ? (int) $commit->removed_leaf_index : null) !== $removedLeafIndex) {
            return false;
        }

        if ($requestedCommitUuid !== null && trim($requestedCommitUuid) !== '') {
            return strtolower(trim($commit->commit_uuid)) === strtolower(trim($requestedCommitUuid));
        }

        return true;
    }

    /**
     * Memvalidasi eksistensi commit, kecocokan room/sesi aktif, status commit, dan otorisasi perangkat
     * secara fail-closed sebelum mencatat COMMIT_ACK atau WELCOME_ACK.
     *
     * @return array{commit: BchatCommit, room: BchatRoom, session: BchatRoomSession, device: BchatUserDevice}
     */
    private function validateBaseAckPreconditions(
        User $user,
        BchatUserDevice $device,
        string $commitUuid,
        ?string $expectedRoomUuid,
        bool $allowAbortedStatus = false
    ): array {
        // Discovery unlocked metadata commit agar penguncian tetap mengikuti hierarki global:
        // bchat_rooms -> bchat_room_sessions -> bchat_commits -> bchat_device_evictions -> bchat_user_devices
        $commitMeta = BchatCommit::where('commit_uuid', $commitUuid)->first(['id', 'room_id', 'session_id']);
        if (!$commitMeta) {
            throw new BchatCommitRelayException('Commit tidak ditemukan.', 'COMMIT_NOT_FOUND', 404);
        }

        $room = BchatRoom::where('id', $commitMeta->room_id)->lockForUpdate()->first();
        if (!$room || ($expectedRoomUuid !== null && strtolower(trim($room->room_uuid)) !== strtolower(trim($expectedRoomUuid)))) {
            throw new BchatCommitRelayException('Commit tidak ditemukan pada ruang obrolan ini.', 'COMMIT_NOT_FOUND', 404);
        }

        $session = BchatRoomSession::where('id', $commitMeta->session_id)->lockForUpdate()->first();

        $commit = BchatCommit::where('id', $commitMeta->id)->lockForUpdate()->first();
        if (!$commit) {
            throw new BchatCommitRelayException('Commit tidak ditemukan.', 'COMMIT_NOT_FOUND', 404);
        }

        if (Schema::hasTable('bchat_device_evictions')) {
            BchatDeviceEviction::where('room_id', $room->id)
                ->where('session_id', $commit->session_id)
                ->orderBy('id', 'asc')
                ->lockForUpdate()
                ->get();
        }

        // 1. Verifikasi Keanggotaan User pada Room & Keaktifan Ruang/Penugasan
        $isMember = BchatRoomMember::where('room_id', $room->id)
            ->where('user_id', $user->id)
            ->where('is_active', true)
            ->exists();
        if (!$isMember) {
            throw new BchatCommitRelayException('Pengguna bukan anggota aktif ruang obrolan ini.', 'NOT_ROOM_MEMBER', 403);
        }

        $penugasan = $room->penugasanPembimbing;
        if (!$penugasan || $penugasan->status_penugasan !== 'AKTIF') {
            throw new BchatCommitRelayException('Penugasan pembimbing akademik ruang obrolan tidak aktif.', 'ASSIGNMENT_INACTIVE', 403);
        }

        if ($room->status !== 'ACTIVE') {
            throw new BchatCommitRelayException('Ruang obrolan tidak berada dalam status aktif untuk memproses ACK commit.', 'ROOM_NOT_ACTIVE', 409);
        }

        if (!$session || $session->status !== 'ACTIVE') {
            throw new BchatCommitRelayException('Sesi kriptografi untuk commit ini sudah tidak aktif.', 'SESSION_NOT_ACTIVE', 409);
        }

        if (
            in_array($commit->status, ['ABORTED', 'SUPERSEDED'], true) &&
            !($allowAbortedStatus && $commit->status === 'ABORTED')
        ) {
            throw new BchatCommitRelayException(
                "Commit tidak lagi aktif untuk ACK (status: {$commit->status}).",
                'COMMIT_NOT_ACTIVE_FOR_ACK',
                409
            );
        }

        // 2. Kunci & Verifikasi Perangkat Pengirim secara atomik di dalam transaksi
        $lockedDevice = BchatUserDevice::where('id', $device->id)->lockForUpdate()->first();
        if (!$lockedDevice || (int) $lockedDevice->user_id !== (int) $user->id || $lockedDevice->status !== 'ACTIVE' || !$lockedDevice->is_trusted) {
            throw new BchatCommitRelayException('Perangkat tidak valid atau belum berstatus tepercaya.', 'DEVICE_NOT_TRUSTED', 403);
        }

        return [
            'commit'  => $commit,
            'room'    => $room,
            'session' => $session,
            'device'  => $lockedDevice,
        ];
    }

    /**
     * Evaluasi kuorum transisi: Majukan epoch room HANYA jika seluruh ACK lengkap.
     */
    private static function evaluateAndFinalizeTransition(BchatCommit $commit, BchatRoom $room, BchatRoomSession $session): bool
    {
        if ($commit->status !== 'PENDING_ACKS' || $session->status !== 'ACTIVE') {
            return $commit->status === 'ACTIVE';
        }

        // 1. Ambil seluruh anggota resmi room
        $memberUserIds = BchatRoomMember::where('room_id', $room->id)
            ->where('is_active', true)
            ->pluck('user_id');

        // 2. Daftar perangkat eksisting yang secara kriptografis berada di dalam grup sesi ini
        //    (tidak termasuk target ADD/REMOVE dan tidak termasuk perangkat sekunder baru yang belum bergabung ke sesi)
        $requiredCommitDeviceIds = self::resolveRequiredCommitDeviceIds($commit, $room, $session, $memberUserIds);

        $ackedCommitDeviceIds = BchatCommitAck::where('commit_id', $commit->id)
            ->where('ack_type', 'COMMIT_ACK')
            ->pluck('device_id')
            ->all();

        $missingCommitAcks = array_diff($requiredCommitDeviceIds, $ackedCommitDeviceIds);
        $hasAllCommitAcks = !empty($requiredCommitDeviceIds) && empty($missingCommitAcks);

        // 3. Verifikasi WELCOME_ACK untuk perangkat baru hanya pada Commit ADD
        $hasWelcomeAck = true;
        if (strtoupper((string) ($commit->commit_type ?? 'ADD')) === 'ADD' && $commit->added_device_id) {
            $hasWelcomeAck = BchatCommitAck::where('commit_id', $commit->id)
                ->where('device_id', $commit->added_device_id)
                ->where('ack_type', 'WELCOME_ACK')
                ->exists();
        }

        // 4. Jika seluruh syarat terpenuhi, FINALISASI TRANSISI (Fase 2)
        if ($hasAllCommitAcks && $hasWelcomeAck) {
            if ((int) $room->current_epoch !== (int) $commit->from_epoch) {
                throw new BchatCommitRelayException(
                    "Epoch room saat ini [{$room->current_epoch}] tidak cocok dengan from_epoch commit [{$commit->from_epoch}].",
                    'EPOCH_MISMATCH',
                    409
                );
            }

            $now = now();
            $commit->status = 'ACTIVE';
            $commit->transition_completed_at = $now;
            $commit->save();

            // Secara resmi majukan epoch room
            $room->current_epoch = $commit->to_epoch;
            $room->save();

            if (strtoupper((string) ($commit->commit_type ?? 'ADD')) === 'REMOVE'
                && $commit->removed_device_id
                && Schema::hasTable('bchat_device_evictions')) {
                BchatDeviceEviction::where('room_id', $room->id)
                    ->where('session_id', $session->id)
                    ->where('target_device_id', $commit->removed_device_id)
                    ->update([
                        'resolution_mode'  => BchatDeviceEviction::MODE_EVICTED_BY_REMOVE_COMMIT,
                        'remove_commit_id' => $commit->id,
                        'resolved_at'      => $now,
                    ]);
            }

            return true;
        }

        return false;
    }

    /**
     * Menentukan daftar ID perangkat aktif & tepercaya yang benar-benar berada di dalam grup MLS
     * untuk sesi ini sehingga wajib memberikan COMMIT_ACK (mencegah deadlock dari perangkat baru
     * yang baru saja di-pair/didaftarkan namun belum ditambahkan via ADD Commit).
     *
     * @param \Illuminate\Support\Collection<int, int> $memberUserIds
     * @return array<int, int>
     */
    private static function resolveRequiredCommitDeviceIds(
        BchatCommit $commit,
        BchatRoom $room,
        BchatRoomSession $session,
        \Illuminate\Support\Collection $memberUserIds
    ): array {
        $candidateQuery = BchatUserDevice::whereIn('user_id', $memberUserIds)
            ->where('status', 'ACTIVE')
            ->where('is_trusted', 1)
            ->orderBy('id', 'asc');

        if ($commit->added_device_id) {
            $candidateQuery->where('id', '!=', $commit->added_device_id);
        }

        if ($commit->removed_device_id) {
            $candidateQuery->where('id', '!=', $commit->removed_device_id);
        }

        $candidates = $candidateQuery->get();
        if ($candidates->isEmpty()) {
            return [];
        }

        $candidateIds = $candidates->pluck('id')->all();

        $removedInSessionIds = BchatCommit::where('room_id', $room->id)
            ->where('session_id', $session->id)
            ->where('commit_type', 'REMOVE')
            ->where('status', 'ACTIVE')
            ->whereNotNull('removed_device_id')
            ->pluck('removed_device_id')
            ->map(fn ($id) => (int) $id)
            ->all();

        $activeCommits = BchatCommit::where('room_id', $room->id)
            ->where('session_id', $session->id)
            ->whereIn('status', ['ACTIVE', 'PENDING_ACKS'])
            ->get(['id', 'commit_type', 'sender_device_id', 'added_device_id', 'status']);

        $participatedIds = [];
        foreach ($activeCommits as $c) {
            if ($c->sender_device_id) {
                $participatedIds[] = (int) $c->sender_device_id;
            }
            if ($c->status === 'ACTIVE' && $c->added_device_id && strtoupper((string) ($c->commit_type ?? 'ADD')) === 'ADD') {
                $participatedIds[] = (int) $c->added_device_id;
            }
        }

        $ackDeviceIds = BchatCommitAck::whereIn('commit_id', $activeCommits->pluck('id')->all())
            ->pluck('device_id')
            ->map(fn ($id) => (int) $id)
            ->all();

        $consumedWelcomeIds = BchatWelcomeChallenge::where('session_id', $session->id)
            ->where('operation_status', 'CONSUMED')
            ->pluck('recipient_device_id')
            ->map(fn ($id) => (int) $id)
            ->all();

        $explicitSessionIds = array_flip(array_values(array_unique(array_merge(
            $participatedIds,
            $ackDeviceIds,
            $consumedWelcomeIds
        ))));

        $pairedDeviceIds = Schema::hasTable('bchat_device_pairings')
            ? array_flip(
                BchatDevicePairing::whereIn('target_device_id', $candidateIds)
                    ->where('status', 'APPROVED')
                    ->pluck('target_device_id')
                    ->map(fn ($id) => (int) $id)
                    ->all()
            )
            : [];

        $removedSet = array_flip($removedInSessionIds);
        $requiredIds = [];

        foreach ($candidates->groupBy('user_id') as $userDevices) {
            $eligible = $userDevices->reject(fn (BchatUserDevice $d) => isset($removedSet[(int) $d->id]))->values();
            if ($eligible->isEmpty()) {
                continue;
            }

            $confirmedForUser = [];
            foreach ($eligible as $dev) {
                $devId = (int) $dev->id;
                if ($devId === (int) $commit->sender_device_id || isset($explicitSessionIds[$devId])) {
                    $confirmedForUser[] = $devId;
                    continue;
                }

                // Perangkat yang baru di-pair tidak memegang kunci sesi sebelum menerima Welcome / ADD Commit
                if (isset($pairedDeviceIds[$devId])) {
                    continue;
                }

                if ($session->activated_at !== null && $dev->created_at !== null && $dev->created_at->lte($session->activated_at)) {
                    $confirmedForUser[] = $devId;
                }
            }

            if (!empty($confirmedForUser)) {
                array_push($requiredIds, ...$confirmedForUser);
                continue;
            }

            // Fallback untuk perangkat primer non-pairing saat fixture/aktivasi sesi tanpa jeda timestamp
            $firstUnpaired = $eligible->first(fn (BchatUserDevice $d) => !isset($pairedDeviceIds[(int) $d->id]));
            if ($firstUnpaired) {
                $requiredIds[] = (int) $firstUnpaired->id;
            }
        }

        return array_values(array_unique($requiredIds));
    }

    /**
     * Memverifikasi tanda tangan Ed25519 dengan aman via libsodium.
     */
    private static function verifyEd25519Signature(BchatUserDevice $device, string $canonicalPayload, string $signature): void
    {
        $rawPubKey = hex2bin($device->public_key);
        if ($rawPubKey === false || strlen($rawPubKey) !== 32) {
            throw new BchatCommitRelayException('Kunci publik perangkat tidak valid.', 'INVALID_DEVICE_PUBKEY', 422);
        }

        $rawSig = ctype_xdigit($signature) ? hex2bin($signature) : base64_decode($signature, true);
        if ($rawSig === false || strlen($rawSig) !== 64) {
            throw new BchatCommitRelayException('Format tanda tangan Ed25519 tidak valid (wajib 64 byte).', 'INVALID_SIGNATURE_FORMAT', 422);
        }

        if (!function_exists('sodium_crypto_sign_verify_detached')) {
            throw new BchatCommitRelayException('Ekstensi Sodium tidak tersedia di server.', 'SODIUM_UNAVAILABLE', 500);
        }

        $isValid = @sodium_crypto_sign_verify_detached($rawSig, $canonicalPayload, $rawPubKey);
        if (!$isValid) {
            throw new BchatCommitRelayException('Tanda tangan Ed25519 tidak valid untuk ACK ini.', 'INVALID_COMMIT_ACK_SIGNATURE', 422);
        }
    }
}
