<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Bchat;

use App\Http\Controllers\Api\Bchat\Concerns\ResolvesBchatCallingDevice;
use App\Http\Controllers\Controller;
use App\Models\BchatRoom;
use App\Services\BchatSecurityAuditService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Throwable;

/**
 * Controller preferensi non-rahasia, log audit ekspor PDF, riwayat keamanan, dan status layanan B-CHAT.
 *
 * Invarian:
 * - Zero plaintext knowledge: Admin dilarang mencatat atau melihat log ekspor ruang pribadi.
 * - Menggunakan Schema::hasTable() agar aman pada environment UAT sebelum migrasi baru dijalankan.
 */
class BchatPreferencesController extends Controller
{
    use ResolvesBchatCallingDevice;

    public function __construct(
        protected readonly BchatSecurityAuditService $auditService
    ) {
    }

    /**
     * [GET /api/bchat/service-status]
     *
     * Mengembalikan status ketersediaan layanan B-CHAT (NORMAL | MAINTENANCE | DEGRADED).
     */
    public function serviceStatus(): JsonResponse
    {
        $configuredStatus = strtoupper((string) config('bchat.service_status', env('BCHAT_SERVICE_STATUS', 'NORMAL')));
        $status = in_array($configuredStatus, ['NORMAL', 'MAINTENANCE', 'DEGRADED'], true)
            ? $configuredStatus
            : 'NORMAL';

        $dbOk = true;
        try {
            DB::select('SELECT 1');
        } catch (Throwable $e) {
            $dbOk = false;
            $status = 'DEGRADED';
        }

        return response()->json([
            'status'  => 'success',
            'message' => 'Status layanan B-CHAT.',
            'data'    => [
                'service_status' => $status,
                'database_ok'    => $dbOk,
                'checked_at'     => now()->toIso8601String(),
            ],
        ], 200);
    }

    /**
     * [GET /api/bchat/security-logs]
     *
     * Mengambil riwayat aktivitas keamanan perangkat milik pengguna saat ini.
     */
    public function securityLogs(Request $request): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $limit = $request->has('limit') ? (int) $request->query('limit') : 50;

        try {
            $logs = $this->auditService->listForUser((int) $user->id, $limit);

            return response()->json([
                'status'  => 'success',
                'message' => 'Riwayat aktivitas keamanan B-CHAT berhasil diambil.',
                'data'    => $logs,
            ], 200);
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'securityLogs',
                'Gagal memuat riwayat aktivitas keamanan B-CHAT. Silakan coba beberapa saat lagi.',
                $e,
                (int) $user->id
            );
        }
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/mute]
     *
     * Mengatur bisukan notifikasi per ruang (1h, 8h, 1w, forever, off).
     */
    public function updateMute(Request $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $cleanRoomUuid = strtolower(trim($roomUuid));
        if (!Str::isUuid($cleanRoomUuid)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Format Room UUID tidak valid.',
                'error_code' => 'INVALID_ROOM_UUID',
            ], 422);
        }

        $room = BchatRoom::where('room_uuid', $cleanRoomUuid)->first();
        if (!$room || !$user->can('view', $room)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Anda tidak memiliki akses pada ruang obrolan ini.',
                'error_code' => 'FORBIDDEN',
            ], 403);
        }

        $validated = $request->validate([
            'duration' => ['required', 'string', 'in:off,1h,8h,1w,forever'],
        ]);

        $duration = (string) $validated['duration'];
        $isPermanent = $duration === 'forever';
        $mutedUntil = match ($duration) {
            '1h' => now()->addHour(),
            '8h' => now()->addHours(8),
            '1w' => now()->addWeek(),
            default => null,
        };

        $persisted = false;
        try {
            if (Schema::hasTable('bchat_room_mutes')) {
                if ($duration === 'off') {
                    DB::table('bchat_room_mutes')
                        ->where('user_id', $user->id)
                        ->where('room_id', $room->id)
                        ->delete();
                } else {
                    DB::table('bchat_room_mutes')->updateOrInsert(
                        ['user_id' => $user->id, 'room_id' => $room->id],
                        [
                            'muted_until'  => $mutedUntil,
                            'is_permanent' => $isPermanent,
                            'updated_at'   => now(),
                            'created_at'   => now(),
                        ]
                    );
                }
                $persisted = true;
            }
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'updateMute',
                'Gagal memperbarui preferensi notifikasi ruang. Silakan coba lagi.',
                $e,
                (int) $user->id
            );
        }

        return response()->json([
            'status'  => 'success',
            'message' => $duration === 'off' ? 'Notifikasi ruang diaktifkan kembali.' : 'Notifikasi ruang berhasil dibisukan.',
            'data'    => [
                'room_uuid'    => (string) $room->room_uuid,
                'duration'     => $duration,
                'is_permanent' => $isPermanent,
                'muted_until'  => $mutedUntil?->toIso8601String(),
                'persisted'    => $persisted,
            ],
        ], 200);
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/export-logs]
     *
     * Mencatat audit log non-konten saat anggota sah mengekspor riwayat obrolan ke PDF lokal.
     * Admin ditolak mutlak melalui policy readMessages().
     */
    public function recordExportLog(Request $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Pencatatan log ekspor ditolak.');
        if ($callingDevice instanceof JsonResponse) {
            return $callingDevice;
        }

        $cleanRoomUuid = strtolower(trim($roomUuid));
        if (!Str::isUuid($cleanRoomUuid)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Format Room UUID tidak valid.',
                'error_code' => 'INVALID_ROOM_UUID',
            ], 422);
        }

        $room = BchatRoom::where('room_uuid', $cleanRoomUuid)->first();
        if (!$room) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Ruang obrolan tidak ditemukan.',
                'error_code' => 'ROOM_NOT_FOUND',
            ], 404);
        }

        if (!$user->can('readMessages', $room)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna tidak berwenang mengekspor riwayat ruang ini.',
                'error_code' => 'FORBIDDEN',
            ], 403);
        }

        $validated = $request->validate([
            'message_count' => ['required', 'integer', 'min:0', 'max:200000'],
        ]);

        $count = (int) $validated['message_count'];
        $persisted = false;

        try {
            if (Schema::hasTable('bchat_export_logs')) {
                DB::table('bchat_export_logs')->insert([
                    'room_id'       => $room->id,
                    'user_id'       => $user->id,
                    'export_format' => 'PDF',
                    'message_count' => $count,
                    'exported_at'   => now(),
                    'created_at'    => now(),
                    'updated_at'    => now(),
                ]);
                $persisted = true;
            }
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'recordExportLog',
                'Gagal mencatat log ekspor riwayat B-CHAT. Silakan coba lagi.',
                $e,
                (int) $user->id
            );
        }

        $this->auditService->record(
            userId: (int) $user->id,
            eventType: 'EXPORT_PDF',
            deviceUuid: $callingDevice->device_uuid,
            actorUserId: (int) $user->id,
            metadata: [
                'room_uuid'     => (string) $room->room_uuid,
                'message_count' => $count,
            ]
        );

        return response()->json([
            'status'  => 'success',
            'message' => 'Log aktivitas ekspor lokal PDF berhasil dicatat.',
            'data'    => [
                'room_uuid'     => (string) $room->room_uuid,
                'export_format' => 'PDF',
                'message_count' => $count,
                'persisted'     => $persisted,
                'exported_at'   => now()->toIso8601String(),
            ],
        ], 201);
    }

    /**
     * Mengembalikan respons error HTTP 500 yang aman tanpa membocorkan detail SQL, skema, maupun stacktrace ke klien.
     */
    protected function internalErrorResponse(
        string $operation,
        string $publicMessage,
        Throwable $e,
        ?int $userId = null
    ): JsonResponse {
        Log::error("B-CHAT Preferences [{$operation}] internal failure", [
            'user_id'   => $userId,
            'exception' => get_class($e),
            'code'      => (string) $e->getCode(),
            'summary'   => mb_substr(mb_scrub($e->getMessage(), 'UTF-8'), 0, 500, 'UTF-8'),
        ]);

        return response()->json([
            'status'     => 'error',
            'message'    => $publicMessage,
            'error_code' => 'INTERNAL_SERVER_ERROR',
        ], 500);
    }
}

