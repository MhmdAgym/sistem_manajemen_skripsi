<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Bchat;

use App\Events\BchatRoomStatusUpdated;
use App\Http\Controllers\Api\Bchat\Concerns\ResolvesBchatCallingDevice;
use App\Http\Controllers\Controller;
use App\Http\Resources\Bchat\BchatRoomDetailResource;
use App\Http\Resources\Bchat\BchatRoomSummaryResource;
use App\Models\BchatRoom;
use App\Models\BchatUserDevice;
use App\Services\BchatRoomLifecycleService;
use App\Services\BchatSecurityAuditService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use InvalidArgumentException;
use Throwable;

/**
 * Controller untuk Room Discovery & Role Metadata API (B-CHAT-22B Tahap 2C.1).
 *
 * Menyediakan endpoint read-only untuk:
 * - GET /api/bchat/rooms (Daftar ruang obrolan terotorisasi)
 * - GET /api/bchat/rooms/{roomUuid} (Detail metadata dan status handshake ruang obrolan)
 */
class BchatRoomController extends Controller
{
    use ResolvesBchatCallingDevice;
    /**
     * [GET /api/bchat/rooms]
     *
     * Mengambil daftar ruang obrolan yang dimiliki oleh pengguna terautentikasi.
     * Mengeliminasi status non-aktif (PENDING_OFFICIAL_SK, SUSPENDED, TERMINATED, DIBATALKAN)
     * dan menerapkan eager-loading anti-N+1.
     */
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();

        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        if (!$user->can('viewAny', BchatRoom::class)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna tidak memiliki izin untuk melihat daftar ruang obrolan.',
                'error_code' => 'FORBIDDEN',
            ], 403);
        }

        $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Akses daftar ruang obrolan ditolak.');
        if ($callingDevice instanceof JsonResponse) {
            return $callingDevice;
        }

        try {
            // Query room dasar milik user dengan filter status database awal
            $rooms = BchatRoom::with([
                'penugasanPembimbing.skripsi.mahasiswa',
                'members.user.mahasiswa',
                'welcomeChallenges' => function ($query) {
                    $query->where('operation_status', 'ACTIVE')->orderBy('id', 'asc');
                },
            ])
            ->whereHas('members', fn ($q) => $q->where('user_id', $user->id))
            ->whereNotIn('status', ['PENDING_OFFICIAL_SK', 'SUSPENDED', 'TERMINATED'])
            ->whereHas('penugasanPembimbing', fn ($q) => $q->where('status_penugasan', '!=', 'DIBATALKAN'))
            ->orderBy('updated_at', 'desc')
            ->get();

            // Saring ketat menggunakan Policy view() dan integritas keanggotaan (fail closed)
            $filteredRooms = $rooms->filter(function ($room) use ($user) {
                if (!$user->can('view', $room)) {
                    return false;
                }

                // Struktur pairwise wajib tepat 2 anggota
                if ($room->members->count() !== 2) {
                    return false;
                }

                $roles = $room->members->pluck('role')->sort()->values()->all();
                if ($roles !== ['dosen_pembimbing', 'mahasiswa']) {
                    return false;
                }

                return true;
            })->values();

            // Kumpulkan seluruh partner user_id untuk batch query status active device (cegah N+1)
            $partnerUserIds = [];
            foreach ($filteredRooms as $room) {
                $partnerMember = $room->members->first(fn ($m) => (int) $m->user_id !== (int) $user->id);
                if ($partnerMember) {
                    $partnerUserIds[] = (int) $partnerMember->user_id;
                }
            }
            $partnerUserIds = array_values(array_unique($partnerUserIds));

            $activeDeviceUserIds = [];
            if (!empty($partnerUserIds)) {
                $activeDeviceUserIds = BchatUserDevice::whereIn('user_id', $partnerUserIds)
                    ->where('status', 'ACTIVE')
                    ->pluck('user_id')
                    ->map(fn ($id) => (int) $id)
                    ->all();
            }

            // Satu batch query ke bchat_messages untuk last_message_at dan unread_count per room (mencegah N+1)
            $lastMessageAtByRoomId = [];
            $unreadCountsByRoomId = [];
            $roomIds = $filteredRooms->pluck('id')->all();
            if (!empty($roomIds)) {
                $messageStatsRows = DB::table('bchat_messages as m')
                    ->selectRaw(
                        "m.room_id, MAX(m.created_at) as last_message_at, " .
                        "COALESCE(SUM(CASE WHEN m.sender_id != ? AND m.deleted_at IS NULL AND NOT EXISTS (" .
                        "SELECT 1 FROM bchat_message_receipts as r " .
                        "WHERE r.message_id = m.id AND r.user_id = ? AND r.status = 'READ'" .
                        ") THEN 1 ELSE 0 END), 0) as unread_count",
                        [$user->id, $user->id]
                    )
                    ->whereIn('m.room_id', $roomIds)
                    ->groupBy('m.room_id')
                    ->get();

                foreach ($messageStatsRows as $row) {
                    $rid = (int) $row->room_id;
                    $lastMessageAtByRoomId[$rid] = $row->last_message_at;
                    $unreadCountsByRoomId[$rid] = (int) $row->unread_count;
                }
            }

            // Batch query mute preference per room (aman sebelum/sesudah migrasi)
            $mutesByRoomId = [];
            if (!empty($roomIds) && Schema::hasTable('bchat_room_mutes')) {
                $muteRows = DB::table('bchat_room_mutes')
                    ->where('user_id', $user->id)
                    ->whereIn('room_id', $roomIds)
                    ->get();
                foreach ($muteRows as $muteRow) {
                    $mutesByRoomId[(int) $muteRow->room_id] = [
                        'is_permanent' => (bool) $muteRow->is_permanent,
                        'muted_until'  => $muteRow->muted_until
                            ? \Illuminate\Support\Carbon::parse($muteRow->muted_until)->toIso8601String()
                            : null,
                    ];
                }
            }

            $resourceCollection = $filteredRooms->map(function ($room) use (
                $user,
                $activeDeviceUserIds,
                $lastMessageAtByRoomId,
                $unreadCountsByRoomId,
                $mutesByRoomId
            ) {
                $rid = (int) $room->id;
                $room->setAttribute('messages_max_created_at', $lastMessageAtByRoomId[$rid] ?? null);

                return (new BchatRoomSummaryResource(
                    $room,
                    $user,
                    $activeDeviceUserIds,
                    $unreadCountsByRoomId[$rid] ?? 0,
                    $mutesByRoomId[$rid] ?? null
                ))->resolve();
            });

            return response()->json([
                'status'  => 'success',
                'message' => 'Daftar ruang obrolan berhasil diambil.',
                'data'    => $resourceCollection,
            ], 200);
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan sistem internal saat memproses daftar ruang obrolan.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * [GET /api/bchat/rooms/{roomUuid}]
     *
     * Mengambil detail metadata dan status handshake ruang obrolan spesifik.
     * Menerapkan otorisasi ketat Policy view() dan validasi struktur membership.
     */
    public function show(Request $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();

        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $cleanUuid = strtolower(trim($roomUuid));
        if (!Str::isUuid($cleanUuid)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Ruang obrolan tidak ditemukan.',
                'error_code' => 'ROOM_NOT_FOUND',
            ], 404);
        }

        try {
            $room = BchatRoom::with([
                'penugasanPembimbing.skripsi',
                'members.user',
                'activeSession',
                'pendingSession',
                'welcomeChallenges' => function ($query) {
                    $query->where('operation_status', 'ACTIVE')
                        ->with('recipientDevice:id,device_uuid')
                        ->orderBy('id', 'asc');
                },
            ])
            ->where('room_uuid', $cleanUuid)
            ->first();

            if (!$room) {
                return response()->json([
                    'status'     => 'error',
                    'message'    => 'Ruang obrolan tidak ditemukan.',
                    'error_code' => 'ROOM_NOT_FOUND',
                ], 404);
            }

            // Otorisasi via BchatRoomPolicy::view()
            if (!$user->can('view', $room)) {
                return response()->json([
                    'status'     => 'error',
                    'message'    => 'Anda tidak memiliki akses ke ruang obrolan ini.',
                    'error_code' => 'FORBIDDEN',
                ], 403);
            }

            $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Akses detail ruang obrolan ditolak.');
            if ($callingDevice instanceof JsonResponse) {
                return $callingDevice;
            }

            // Validasi integritas struktur keanggotaan (fail closed)
            $members = $room->members;
            if ($members->count() !== 2) {
                return response()->json([
                    'status'     => 'error',
                    'message'    => 'Struktur keanggotaan ruang obrolan tidak valid atau tidak konsisten.',
                    'error_code' => 'INVALID_ROOM_MEMBERSHIP',
                ], 422);
            }

            $memberRoles = $members->pluck('role')->sort()->values()->all();
            if ($memberRoles !== ['dosen_pembimbing', 'mahasiswa']) {
                return response()->json([
                    'status'     => 'error',
                    'message'    => 'Komposisi peran keanggotaan ruang obrolan tidak konsisten.',
                    'error_code' => 'INVALID_ROOM_MEMBERSHIP',
                ], 422);
            }

            $partnerMember = $members->first(fn ($m) => (int) $m->user_id !== (int) $user->id);
            if (!$partnerMember) {
                return response()->json([
                    'status'     => 'error',
                    'message'    => 'Anggota rekan ruang obrolan tidak ditemukan.',
                    'error_code' => 'INVALID_ROOM_MEMBERSHIP',
                ], 422);
            }

            // Periksa ketersediaan perangkat aktif dan kesiapan KeyPackage partner secara terisolasi
            $hasActiveDevice = BchatUserDevice::where('user_id', $partnerMember->user_id)
                ->where('status', 'ACTIVE')
                ->exists();

            $hasPartnerKeyPackage = BchatUserDevice::where('user_id', $partnerMember->user_id)
                ->where('status', 'ACTIVE')
                ->where('is_trusted', true)
                ->whereHas('keyPackages', fn ($q) => $q->where('is_consumed', false))
                ->exists();

            $data = (new BchatRoomDetailResource($room, $user, $hasActiveDevice, $hasPartnerKeyPackage))->resolve();

            return response()->json([
                'status'  => 'success',
                'message' => 'Detail metadata ruang obrolan berhasil diambil.',
                'data'    => $data,
            ], 200);
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan sistem internal saat memproses detail ruang obrolan.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/reopen]
     *
     * Membuka kembali ruang obrolan berstatus ARCHIVED_READONLY secara eksklusif
     * oleh dosen pembimbing yang masih memiliki penugasan AKTIF (B-CHAT-01 §12.1).
     */
    public function reopen(
        Request $request,
        string $roomUuid,
        BchatRoomLifecycleService $lifecycleService,
        BchatSecurityAuditService $auditService
    ): JsonResponse {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Pembukaan kembali arsip ditolak.');
        if ($callingDevice instanceof JsonResponse) {
            return $callingDevice;
        }

        $cleanUuid = strtolower(trim($roomUuid));
        if (!Str::isUuid($cleanUuid)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Ruang obrolan tidak ditemukan.',
                'error_code' => 'ROOM_NOT_FOUND',
            ], 404);
        }

        $room = BchatRoom::with(['penugasanPembimbing', 'members', 'activeSession'])
            ->where('room_uuid', $cleanUuid)
            ->first();

        if (!$room) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Ruang obrolan tidak ditemukan.',
                'error_code' => 'ROOM_NOT_FOUND',
            ], 404);
        }

        if (!$user->can('reopen', $room)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Hanya dosen pembimbing dengan penugasan aktif yang dapat membuka kembali ruang arsip ini.',
                'error_code' => 'FORBIDDEN_CANNOT_REOPEN_ROOM',
            ], 403);
        }

        try {
            $updatedRoom = DB::transaction(function () use ($lifecycleService, $room, $user): BchatRoom {
                return $lifecycleService->reopenArchivedRoom($room, $user);
            });

            $auditService->record(
                userId: (int) $user->id,
                eventType: 'ROOM_REOPENED',
                deviceUuid: $callingDevice->device_uuid,
                actorUserId: (int) $user->id,
                metadata: [
                    'room_uuid' => (string) $updatedRoom->room_uuid,
                    'status'    => (string) $updatedRoom->status,
                ]
            );

            try {
                event(new BchatRoomStatusUpdated(
                    roomUuid: (string) $updatedRoom->room_uuid,
                    status: (string) $updatedRoom->status,
                    actorUserId: (int) $user->id,
                    reason: 'REOPENED_BY_LECTURER',
                    updatedAt: now()->toIso8601String()
                ));
            } catch (Throwable $broadcastErr) {
                Log::warning('Sinyal Reverb BchatRoomStatusUpdated tidak dapat disiarkan: ' . $broadcastErr->getMessage());
            }

            return response()->json([
                'status'  => 'success',
                'message' => 'Ruang bimbingan berhasil dibuka kembali.',
                'data'    => [
                    'room_uuid' => (string) $updatedRoom->room_uuid,
                    'status'    => (string) $updatedRoom->status,
                ],
            ], 200);
        } catch (InvalidArgumentException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => 'REOPEN_NOT_ALLOWED',
            ], 422);
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat membuka kembali ruang arsip.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }
}

