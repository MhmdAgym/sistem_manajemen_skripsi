<?php

declare(strict_types=1);

namespace App\Services;

use App\Models\BchatCommit;
use App\Models\BchatHistoryTransfer;
use App\Models\BchatProvisioningOutbox;
use App\Models\BchatRoom;
use App\Models\BchatRoomSession;
use App\Models\BchatUploadSession;
use App\Models\BchatWelcomeChallenge;
use App\Models\PenugasanPembimbing;
use App\Models\User;
use Carbon\Carbon;
use InvalidArgumentException;
use LogicException;

/**
 * Mengelola sinkronisasi siklus hidup BchatRoom terhadap mutasi status PenugasanPembimbing.
 */
class BchatRoomLifecycleService
{
    /**
     * Mengarsipkan ruang obrolan yang terhubung dengan penugasan berstatus DIGANTI atau DIBATALKAN
     * secara transaksional, sambil mempertahankan seluruh pesan, lampiran, anggota, sesi, dan bukti MLS lama.
     *
     * @throws LogicException Jika dipanggil di luar transaksi database aktif
     * @throws InvalidArgumentException Jika status target bukan DIGANTI atau DIBATALKAN
     */
    public function archiveRoomForInactiveAssignment(
        PenugasanPembimbing $penugasan,
        string $targetAssignmentStatus
    ): ?BchatRoom {
        $connection = $penugasan->getConnection();
        $connectionName = $connection->getName();

        if ($connection->transactionLevel() === 0) {
            throw new LogicException(
                "Sinkronisasi pengarsipan ruang B-CHAT wajib dijalankan di dalam transaksi database aktif pada koneksi [{$connectionName}]."
            );
        }

        if (!in_array($targetAssignmentStatus, ['DIGANTI', 'DIBATALKAN'], true)) {
            throw new InvalidArgumentException(
                "Status penugasan tidak valid untuk pengarsipan ruang B-CHAT: [{$targetAssignmentStatus}]."
            );
        }

        // Batalkan event outbox PENDING agar worker tidak membuat room baru untuk penugasan yang sudah non-aktif
        $this->cancelPendingOutboxEvents($penugasan, $targetAssignmentStatus, $connectionName);

        /** @var BchatRoom|null $room */
        $room = BchatRoom::on($connectionName)
            ->where('penugasan_pembimbing_id', $penugasan->id)
            ->lockForUpdate()
            ->first();

        if (!$room) {
            return null;
        }

        if (!in_array($room->status, ['ARCHIVED_READONLY', 'TERMINATED', 'SUSPENDED'], true)) {
            $room->status = 'ARCHIVED_READONLY';
            $room->save();
        }

        $this->haltPendingRoomOperations($room, $targetAssignmentStatus, $connectionName);

        return $room;
    }

    /**
     * Mengarsipkan seluruh ruang obrolan B-CHAT untuk tahap akademik tertentu
     * ketika mahasiswa menyelesaikan milestone akademik (misal: Sempro lulus -> arsip proposal;
     * Ujian Skripsi lulus -> arsip skripsi), tanpa mengubah status_penugasan AKTIF.
     *
     * @return int Jumlah ruang yang berhasil diarsipkan
     */
    public function archiveRoomsForAcademicMilestone(
        int $skripsiId,
        string $tahap,
        string $reason
    ): int {
        $cleanTahap = strtolower(trim($tahap));
        if (!in_array($cleanTahap, ['proposal', 'skripsi'], true)) {
            throw new InvalidArgumentException("Tahap akademik tidak valid untuk pengarsipan B-CHAT: [{$tahap}].");
        }

        $penugasanList = PenugasanPembimbing::where('skripsi_id', $skripsiId)
            ->where('tahap', $cleanTahap)
            ->lockForUpdate()
            ->get();

        if ($penugasanList->isEmpty()) {
            return 0;
        }

        $penugasanIds = $penugasanList->pluck('id')->all();
        $rooms = BchatRoom::whereIn('penugasan_pembimbing_id', $penugasanIds)
            ->lockForUpdate()
            ->get();

        $archivedCount = 0;
        foreach ($rooms as $room) {
            if (in_array($room->status, ['PENDING_WELCOME_ACK', 'PENDING_REKEYING', 'ACTIVE'], true)) {
                $room->status = 'ARCHIVED_READONLY';
                $room->save();
                $archivedCount++;
            }

            $this->haltPendingRoomOperations($room, $reason, $room->getConnectionName());
        }

        foreach ($penugasanList as $penugasan) {
            $this->cancelPendingOutboxEvents($penugasan, $reason, $penugasan->getConnectionName());
        }

        return $archivedCount;
    }

    /**
     * Membuka kembali ruang obrolan berstatus ARCHIVED_READONLY menjadi ACTIVE (atau PENDING_WELCOME_ACK
     * jika belum pernah menyelesaikan handshake awal) secara eksklusif oleh dosen pembimbing sah.
     * Ditolak jika penugasan pembimbing tidak AKTIF (misal DIGANTI/DIBATALKAN).
     */
    public function reopenArchivedRoom(BchatRoom $room, User $actor): BchatRoom
    {
        if ($actor->role !== 'dosen') {
            throw new InvalidArgumentException('Hanya dosen pembimbing yang berwenang membuka kembali ruang arsip.');
        }

        $connection = $room->getConnection();
        if ($connection->transactionLevel() === 0) {
            throw new LogicException('Pembukaan kembali arsip B-CHAT wajib dijalankan dalam transaksi database aktif.');
        }

        /** @var BchatRoom|null $lockedRoom */
        $lockedRoom = BchatRoom::on($connection->getName())
            ->with(['penugasanPembimbing', 'members', 'activeSession'])
            ->where('id', $room->id)
            ->lockForUpdate()
            ->first();

        if (!$lockedRoom || $lockedRoom->status !== 'ARCHIVED_READONLY') {
            throw new InvalidArgumentException('Ruang obrolan tidak berada pada status ARCHIVED_READONLY.');
        }

        $penugasan = $lockedRoom->penugasanPembimbing;
        if (!$penugasan || $penugasan->status_penugasan !== 'AKTIF') {
            throw new InvalidArgumentException('Ruang arsip dari penugasan non-aktif/diganti tidak dapat dibuka kembali.');
        }

        $member = $lockedRoom->members
            ->first(fn ($m) => (int) $m->user_id === (int) $actor->id);
        if (!$member || $member->role !== 'dosen_pembimbing' || !(bool) $member->is_active) {
            throw new InvalidArgumentException('Pengguna bukan dosen pembimbing aktif pada ruang ini.');
        }

        $hasInitializedMls = $lockedRoom->activeSession !== null || ((int) $lockedRoom->current_epoch >= 1 && $lockedRoom->group_id_hash !== null);
        $lockedRoom->status = $hasInitializedMls ? 'ACTIVE' : 'PENDING_WELCOME_ACK';
        $lockedRoom->save();

        return $lockedRoom;
    }

    /**
     * Mematikan event provisioning PENDING milik penugasan non-aktif tanpa menambah attempts.
     */
    protected function cancelPendingOutboxEvents(
        PenugasanPembimbing $penugasan,
        string $targetAssignmentStatus,
        ?string $connectionName
    ): void {
        $pendingOutboxes = BchatProvisioningOutbox::on($connectionName)
            ->where('penugasan_pembimbing_id', $penugasan->id)
            ->where('status', 'PENDING')
            ->lockForUpdate()
            ->get();

        $nowUtc = Carbon::now('UTC');
        foreach ($pendingOutboxes as $outbox) {
            $outbox->status = 'FAILED';
            $outbox->failed_at = $nowUtc;
            $outbox->next_attempt_at = null;
            $outbox->locked_at = null;
            $outbox->locked_by = null;
            $outbox->last_error_code = 'ASSIGNMENT_INACTIVE';
            $outbox->last_error = "Penugasan pembimbing berstatus {$targetAssignmentStatus}; provisioning dibatalkan.";
            $outbox->updated_at = $nowUtc;
            $outbox->save();
        }
    }

    /**
     * Menghentikan operasi tulis/handshake sementara yang masih menggantung pada room arsip,
     * tanpa menghapus anggota, pesan, lampiran, sesi historis, atau bukti MLS aktif.
     */
    protected function haltPendingRoomOperations(
        BchatRoom $room,
        string $targetAssignmentStatus,
        ?string $connectionName
    ): void {
        $now = now();

        // 1. Batalkan tantangan Welcome aktif yang belum dikonsumsi
        BchatWelcomeChallenge::on($connectionName)
            ->where('room_id', $room->id)
            ->where('operation_status', 'ACTIVE')
            ->lockForUpdate()
            ->get()
            ->each(function (BchatWelcomeChallenge $challenge): void {
                $challenge->operation_status = 'REVOKED_SUPERSEDED';
                $challenge->challenge_status = 'EXPIRED';
                $challenge->save();
            });

        // 2. Gagalkan hanya sesi generasi baru yang masih PENDING; sesi ACTIVE/ARCHIVED tetap utuh
        BchatRoomSession::on($connectionName)
            ->where('room_id', $room->id)
            ->where('status', 'PENDING')
            ->lockForUpdate()
            ->get()
            ->each(function (BchatRoomSession $session) use ($targetAssignmentStatus, $now): void {
                $session->status = 'FAILED';
                $session->failed_at = $now;
                $session->failure_reason = "Penugasan pembimbing berubah menjadi {$targetAssignmentStatus}.";
                $session->save();
            });

        // 3. Batalkan commit relay yang masih menunggu ACK; commit ACTIVE & ACK lama tetap utuh
        BchatCommit::on($connectionName)
            ->where('room_id', $room->id)
            ->where('status', 'PENDING_ACKS')
            ->lockForUpdate()
            ->get()
            ->each(function (BchatCommit $commit): void {
                $commit->status = 'ABORTED';
                $commit->save();
            });

        // 4. Hentikan sesi unggah lampiran yang belum difinalisasi; lampiran ATTACHED tetap utuh
        BchatUploadSession::on($connectionName)
            ->where('room_id', $room->id)
            ->where('status', 'UPLOADING')
            ->lockForUpdate()
            ->get()
            ->each(function (BchatUploadSession $uploadSession): void {
                $uploadSession->status = 'FAILED_ABANDONED';
                $uploadSession->save();
            });

        // 5. Batalkan transfer riwayat yang masih tertunda
        BchatHistoryTransfer::on($connectionName)
            ->where('room_id', $room->id)
            ->whereIn('status', ['REQUESTED', 'READY'])
            ->lockForUpdate()
            ->get()
            ->each(function (BchatHistoryTransfer $transfer) use ($now): void {
                $transfer->status = 'CANCELLED';
                $transfer->cancelled_at = $now;
                $transfer->save();
            });
    }
}

