<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Bchat;

use App\Exceptions\BchatMessageException;
use App\Http\Controllers\Api\Bchat\Concerns\ResolvesBchatCallingDevice;
use App\Http\Controllers\Controller;
use App\Http\Requests\Bchat\BchatSendMessageRequest;
use App\Http\Resources\Bchat\BchatMessageResource;
use App\Services\BchatMessageService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Throwable;

/**
 * Controller untuk Transport Pesan Aplikasi E2EE (B-CHAT-09 / I-04B.4R).
 *
 * Menyediakan endpoint REST API:
 * - POST /api/bchat/rooms/{roomUuid}/messages (Pengiriman ciphertext terenkripsi)
 * - GET /api/bchat/rooms/{roomUuid}/messages (Pengambilan ciphertext dengan cursor pagination)
 */
class BchatMessageController extends Controller
{
    use ResolvesBchatCallingDevice;
    public function __construct(
        protected readonly BchatMessageService $messageService
    ) {
    }

    /**
     * [POST /api/bchat/rooms/{roomUuid}/messages]
     *
     * Menyimpan ciphertext pesan aplikasi E2EE secara atomik dan idempoten.
     */
    public function store(BchatSendMessageRequest $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $deviceError = $this->validateActiveDevice($request, $user);
        if ($deviceError instanceof JsonResponse) {
            return $deviceError;
        }

        try {
            $result = $this->messageService->sendMessage(
                sender: $user,
                roomUuid: $roomUuid,
                payload: $request->validated()
            );

            $httpStatus = $result['is_replayed'] ? 200 : 201;
            $messageText = $result['is_replayed']
                ? 'Pesan sudah pernah diterima sebelumnya (idempoten).'
                : 'Pesan E2EE berhasil dikirim dan disimpan.';

            return response()->json([
                'status'  => 'success',
                'message' => $messageText,
                'data'    => new BchatMessageResource($result['message']),
            ], $httpStatus);
        } catch (BchatMessageException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat memproses pengiriman pesan.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * [GET /api/bchat/rooms/{roomUuid}/messages]
     *
     * Mengambil daftar pesan ciphertext dengan cursor pagination (after_sequence).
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

        $deviceError = $this->validateActiveDevice($request, $user);
        if ($deviceError instanceof JsonResponse) {
            return $deviceError;
        }

        $afterSequence = $request->has('after_sequence') ? (int) $request->query('after_sequence') : null;
        $beforeSequence = $request->has('before_sequence') ? (int) $request->query('before_sequence') : null;
        $limit = $request->has('limit') ? (int) $request->query('limit') : 50;
        $sessionUuid = $request->has('session_uuid') ? (string) $request->query('session_uuid') : null;
        $generationNumber = $request->has('generation_number') ? (int) $request->query('generation_number') : null;

        try {
            $messages = $this->messageService->getMessages(
                user: $user,
                roomUuid: $roomUuid,
                afterSequence: $afterSequence,
                limit: $limit,
                sessionUuid: $sessionUuid,
                generationNumber: $generationNumber,
                beforeSequence: $beforeSequence
            );

            return response()->json([
                'status'  => 'success',
                'message' => 'Daftar pesan berhasil diambil.',
                'data'    => BchatMessageResource::collection($messages),
            ], 200);
        } catch (BchatMessageException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Terjadi kesalahan internal saat mengambil histori pesan.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }

    /**
     * Memvalidasi bahwa perangkat pemanggil teridentifikasi via X-Bchat-Device-Uuid,
     * berstatus ACTIVE, dan terverifikasi is_trusted = true (fail-closed).
     */
    protected function validateActiveDevice(Request $request, $user): ?JsonResponse
    {
        $deviceOrError = $this->resolveCallingDeviceOrResponse($request, $user, 'Operasi pesan ditolak.');

        return $deviceOrError instanceof JsonResponse ? $deviceOrError : null;
    }
}

