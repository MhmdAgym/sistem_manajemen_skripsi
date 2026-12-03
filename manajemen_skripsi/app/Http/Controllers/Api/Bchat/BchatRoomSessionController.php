<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Bchat;

use App\Exceptions\BchatRoomSessionException;
use App\Http\Controllers\Api\Bchat\Concerns\ResolvesBchatCallingDevice;
use App\Http\Controllers\Controller;
use App\Http\Resources\Bchat\BchatRoomSessionResource;
use App\Models\BchatRoom;
use App\Models\BchatRoomSession;
use App\Services\BchatRoomSessionService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Throwable;

class BchatRoomSessionController extends Controller
{
    use ResolvesBchatCallingDevice;
    public function __construct(
        protected readonly BchatRoomSessionService $sessionService
    ) {
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/sessions/next]
     *
     * Membuat generasi sesi kriptografi MLS berikutnya.
     */
    public function createNext(Request $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Operasi sesi ditolak.');
        if ($callingDevice instanceof JsonResponse) {
            return $callingDevice;
        }

        $validated = $request->validate([
            'group_id_hash' => ['nullable', 'string', 'size:64', 'regex:/^[0-9a-f]{64}$/i'],
        ]);

        try {
            $session = $this->sessionService->createNextSession(
                creator: $user,
                roomOrUuid: $roomUuid,
                groupIdHash: $validated['group_id_hash'] ?? null,
                callerDeviceUuid: $callingDevice->device_uuid
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Generasi sesi kriptografi baru berhasil dibuat (status PENDING).',
                'data'    => new BchatRoomSessionResource($session),
            ], 201);
        } catch (BchatRoomSessionException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat membuat generasi sesi baru.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * [GET /api/bchat/rooms/{roomUuid}/sessions]
     *
     * Mengambil seluruh riwayat generasi sesi kriptografi pada ruang bimbingan.
     */
    public function index(Request $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $authorizedRoom = $this->resolveAuthorizedRoomForView($user, $roomUuid);
        if ($authorizedRoom instanceof JsonResponse) {
            return $authorizedRoom;
        }

        $deviceError = $this->validateActiveDevice($request, $user);
        if ($deviceError instanceof JsonResponse) {
            return $deviceError;
        }

        try {
            $sessions = $this->sessionService->getSessionHistory($authorizedRoom);

            return response()->json([
                'status'  => 'success',
                'message' => 'Riwayat generasi sesi berhasil diambil.',
                'data'    => BchatRoomSessionResource::collection($sessions),
            ], 200);
        } catch (BchatRoomSessionException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat mengambil riwayat sesi.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * [GET /api/bchat/rooms/{roomUuid}/sessions/active]
     *
     * Mengambil sesi aktif saat ini pada ruang obrolan.
     */
    public function active(Request $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $authorizedRoom = $this->resolveAuthorizedRoomForView($user, $roomUuid);
        if ($authorizedRoom instanceof JsonResponse) {
            return $authorizedRoom;
        }

        $deviceError = $this->validateActiveDevice($request, $user);
        if ($deviceError instanceof JsonResponse) {
            return $deviceError;
        }

        try {
            $session = $this->sessionService->getActiveSession($authorizedRoom);
            if (!$session) {
                return response()->json([
                    'status'     => 'error',
                    'message'    => 'Tidak ada sesi kriptografi yang aktif pada ruang obrolan ini.',
                    'error_code' => 'NO_ACTIVE_SESSION',
                ], 404);
            }

            return response()->json([
                'status'  => 'success',
                'message' => 'Sesi aktif berhasil diambil.',
                'data'    => new BchatRoomSessionResource($session),
            ], 200);
        } catch (BchatRoomSessionException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat mengambil sesi aktif.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * [GET /api/bchat/rooms/{roomUuid}/sessions/pending]
     *
     * Mengambil sesi pending saat ini pada ruang obrolan.
     */
    public function pending(Request $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $authorizedRoom = $this->resolveAuthorizedRoomForView($user, $roomUuid);
        if ($authorizedRoom instanceof JsonResponse) {
            return $authorizedRoom;
        }

        $deviceError = $this->validateActiveDevice($request, $user);
        if ($deviceError instanceof JsonResponse) {
            return $deviceError;
        }

        try {
            $session = $this->sessionService->getPendingSession($authorizedRoom);
            if (!$session) {
                return response()->json([
                    'status'     => 'error',
                    'message'    => 'Tidak ada sesi kriptografi yang pending pada ruang obrolan ini.',
                    'error_code' => 'NO_PENDING_SESSION',
                ], 404);
            }

            return response()->json([
                'status'  => 'success',
                'message' => 'Sesi pending berhasil diambil.',
                'data'    => new BchatRoomSessionResource($session),
            ], 200);
        } catch (BchatRoomSessionException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat mengambil sesi pending.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * Memastikan pemanggil (selain admin/non-anggota) diizinkan melihat metadata room.
     */
    protected function resolveAuthorizedRoomForView($user, string $roomUuid): BchatRoom|JsonResponse
    {
        $cleanUuid = strtolower(trim($roomUuid));
        if (!Str::isUuid($cleanUuid)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Ruang obrolan tidak ditemukan.',
                'error_code' => 'ROOM_NOT_FOUND',
            ], 404);
        }

        $room = BchatRoom::where('room_uuid', $cleanUuid)->first();
        if (!$room) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Ruang obrolan tidak ditemukan.',
                'error_code' => 'ROOM_NOT_FOUND',
            ], 404);
        }

        if (!$user->can('view', $room)) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Anda tidak memiliki akses ke ruang obrolan ini.',
                'error_code' => 'FORBIDDEN',
            ], 403);
        }

        return $room;
    }

    /**
     * [GET /api/bchat/rooms/{roomUuid}/sessions/{sessionUuid}/welcome-challenge]
     *
     * Mengambil tantangan Welcome E2EE untuk sesi generasi tertentu oleh penerima.
     */
    public function welcomeChallenge(Request $request, string $roomUuid, string $sessionUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Operasi sesi ditolak.');
        if ($callingDevice instanceof JsonResponse) {
            return $callingDevice;
        }

        $session = BchatRoomSession::with('room')
            ->where('session_uuid', strtolower(trim($sessionUuid)))
            ->first();
        if (!$session || !$session->room || strtolower((string) $session->room->room_uuid) !== strtolower(trim($roomUuid))) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Sesi kriptografi tidak ditemukan pada ruang obrolan ini.',
                'error_code' => 'SESSION_NOT_FOUND',
            ], 404);
        }

        try {
            $data = $this->sessionService->getSessionWelcomeChallenge(
                recipient: $user,
                session: $session,
                callerDeviceUuid: $callingDevice->device_uuid
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Tantangan Welcome untuk sesi berhasil diambil.',
                'data'    => $data,
            ], 200);
        } catch (BchatRoomSessionException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat mengambil tantangan Welcome sesi.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/sessions/{sessionUuid}/welcome]
     *
     * Memublikasikan paket Welcome E2EE untuk sesi generasi tertentu.
     */
    public function publishWelcome(Request $request, string $roomUuid, string $sessionUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Operasi sesi ditolak.');
        if ($callingDevice instanceof JsonResponse) {
            return $callingDevice;
        }

        $session = BchatRoomSession::with('room')
            ->where('session_uuid', strtolower(trim($sessionUuid)))
            ->first();
        if (!$session || !$session->room || strtolower((string) $session->room->room_uuid) !== strtolower(trim($roomUuid))) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Sesi kriptografi tidak ditemukan pada ruang obrolan ini.',
                'error_code' => 'SESSION_NOT_FOUND',
            ], 404);
        }

        $validated = $request->validate([
            'recipient_device_uuid' => ['required', 'uuid'],
            'key_package_hash'      => ['required', 'string', 'size:64', 'regex:/^[0-9a-f]{64}$/i'],
            'group_id_hash'         => ['nullable', 'string', 'size:64', 'regex:/^[0-9a-f]{64}$/i'],
            'welcome_message'       => ['required', 'string'],
        ]);

        try {
            $challenge = $this->sessionService->publishSessionWelcome(
                initiator: $user,
                session: $session,
                payloadData: $validated,
                callerDeviceUuid: $callingDevice->device_uuid
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Payload Welcome untuk sesi berhasil dipublikasikan.',
                'data'    => [
                    'session_uuid'           => $session->session_uuid,
                    'welcome_operation_uuid' => $challenge->welcome_operation_uuid,
                    'challenge_uuid'         => $challenge->challenge_uuid,
                    'expires_at'             => $challenge->expires_at?->toIso8601String(),
                ],
            ], 200);
        } catch (BchatRoomSessionException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat memproses publikasi Welcome.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/sessions/{sessionUuid}/ack]
     *
     * Memproses Welcome ACK untuk mengaktifkan sesi generasi baru.
     */
    public function ack(Request $request, string $roomUuid, string $sessionUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Operasi sesi ditolak.');
        if ($callingDevice instanceof JsonResponse) {
            return $callingDevice;
        }

        $session = BchatRoomSession::with('room')
            ->where('session_uuid', strtolower(trim($sessionUuid)))
            ->first();
        if (!$session || !$session->room || strtolower((string) $session->room->room_uuid) !== strtolower(trim($roomUuid))) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Sesi kriptografi tidak ditemukan pada ruang obrolan ini.',
                'error_code' => 'SESSION_NOT_FOUND',
            ], 404);
        }

        $validated = $request->validate([
            'challenge_uuid' => ['required', 'uuid'],
            'signature'      => ['required', 'string'],
        ]);

        try {
            $activatedSession = $this->sessionService->processSessionWelcomeAck(
                recipient: $user,
                session: $session,
                payloadData: $validated,
                ipAddress: $request->ip(),
                userAgent: $request->userAgent(),
                callerDeviceUuid: $callingDevice->device_uuid
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Welcome ACK berhasil diverifikasi dan sesi generasi baru kini AKTIF.',
                'data'    => new BchatRoomSessionResource($activatedSession),
            ], 200);
        } catch (BchatRoomSessionException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat memproses Welcome ACK.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * Validasi status aktif dan tepercaya perangkat pemanggil.
     */
    protected function validateActiveDevice(Request $request, $user): BchatUserDevice|JsonResponse|null
    {
        $deviceOrError = $this->resolveCallingDeviceOrResponse($request, $user, 'Operasi sesi ditolak.');

        return $deviceOrError instanceof JsonResponse ? $deviceOrError : null;
    }
}

