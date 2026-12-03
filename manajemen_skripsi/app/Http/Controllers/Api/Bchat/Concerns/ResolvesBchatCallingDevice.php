<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Bchat\Concerns;

use App\Exceptions\BchatDeviceException;
use App\Models\BchatUserDevice;
use App\Services\BchatDeviceService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

trait ResolvesBchatCallingDevice
{
    /**
     * Validate caller's X-Bchat-Device-Uuid header strictly (fail-closed)
     * and return either the active verified device or a standardized error response.
     */
    protected function resolveCallingDeviceOrResponse(
        Request $request,
        $user,
        string $contextMessage = 'Operasi ditolak.',
        bool $requireTrusted = true,
        int $missingHeaderHttpStatus = 403,
        string $missingHeaderErrorCode = 'DEVICE_UUID_REQUIRED',
        string $inactiveErrorCode = 'DEVICE_NOT_ACTIVE'
    ): BchatUserDevice|JsonResponse {
        try {
            return BchatDeviceService::requireVerifiedDevice(
                user: $user,
                rawDeviceUuid: $request->header('X-Bchat-Device-Uuid'),
                requireTrusted: $requireTrusted,
                inactiveErrorCode: $inactiveErrorCode,
                missingHeaderHttpStatus: $missingHeaderHttpStatus,
                missingHeaderErrorCode: $missingHeaderErrorCode,
                inactiveMessagePrefix: $contextMessage
            );
        } catch (BchatDeviceException $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => $e->getMessage(),
                'error_code' => $e->getErrorCode(),
            ], $e->getHttpStatus());
        }
    }
}

