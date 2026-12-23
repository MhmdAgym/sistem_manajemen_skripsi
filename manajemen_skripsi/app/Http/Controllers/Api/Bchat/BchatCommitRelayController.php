<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Bchat;

use App\Exceptions\BchatCommitRelayException;
use App\Http\Controllers\Controller;
use App\Models\BchatUserDevice;
use App\Services\BchatCommitRelayService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Throwable;

class BchatCommitRelayController extends Controller
{
    public function __construct(
        protected BchatCommitRelayService $commitRelayService
    ) {
    }

    /**
     * POST /api/bchat/rooms/{roomUuid}/commits
     * Menerbitkan Commit baru untuk di-relay (Two-Phase Commit).
     */
    public function publish(Request $request, string $roomUuid): JsonResponse
    {
        $validated = $request->validate([
            'device_uuid'            => ['required', 'string', 'size:36'],
            'commit_type'            => ['nullable', 'string', 'in:ADD,REMOVE'],
            'from_epoch'             => ['required', 'integer', 'min:0'],
            'to_epoch'               => ['required', 'integer', 'min:1'],
            'commit_wire_base64'     => ['required', 'string'],
            'commit_uuid'            => ['nullable', 'string', 'size:36'],
            'added_device_uuid'      => ['nullable', 'string', 'size:36'],
            'removed_device_uuid'    => ['nullable', 'string', 'size:36'],
            'removed_leaf_index'     => ['nullable', 'integer', 'min:0', 'max:4294967295'],
            'key_package_hash'       => ['nullable', 'string', 'size:64'],
            'welcome_wire_base64'    => ['nullable', 'string'],
            'sender_ack_signature'   => ['nullable', 'string'],
        ]);

        $validated['room_uuid'] = $roomUuid;

        $headerDeviceUuid = $request->header('X-Bchat-Device-Uuid') ?: $request->header('X-Device-UUID');
        if ($headerDeviceUuid !== null && trim((string) $headerDeviceUuid) !== '' && strtolower(trim((string) $headerDeviceUuid)) !== strtolower(trim((string) $validated['device_uuid']))) {
            return response()->json([
                'success'    => false,
                'message'    => 'Header perangkat tidak cocok dengan device_uuid pada payload.',
                'error_code' => 'DEVICE_UUID_MISMATCH',
            ], 403);
        }

        try {
            $result = $this->commitRelayService->publishCommit($request->user(), $validated);
            $commit = $result['commit'];

            return response()->json([
                'success'     => true,
                'is_replayed' => $result['is_replayed'],
                'data'        => [
                    'commit_uuid'            => $commit->commit_uuid,
                    'room_uuid'              => $roomUuid,
                    'commit_type'            => strtoupper((string) ($commit->commit_type ?? 'ADD')),
                    'from_epoch'             => (string) $commit->from_epoch,
                    'to_epoch'               => (string) $commit->to_epoch,
                    'commit_hash'            => $commit->commit_hash,
                    'status'                 => $commit->status,
                    'added_device_uuid'      => $commit->addedDevice?->device_uuid,
                    'removed_device_uuid'    => $commit->removedDevice?->device_uuid,
                    'removed_leaf_index'     => $commit->removed_leaf_index !== null ? (int) $commit->removed_leaf_index : null,
                    'welcome_operation_uuid' => $commit->welcome_operation_uuid,
                    'created_at'             => $commit->created_at?->toIso8601String(),
                ],
            ], $result['is_replayed'] ? 200 : 201);
        } catch (BchatCommitRelayException $e) {
            return $e->render();
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'publish',
                'Terjadi kesalahan sistem saat mempublikasikan Commit.',
                'INTERNAL_COMMIT_ERROR',
                $e
            );
        }
    }

    /**
     * GET /api/bchat/rooms/{roomUuid}/commits
     * Mengambil daftar Commit yang perlu diproses perangkat ini.
     */
    public function index(Request $request, string $roomUuid): JsonResponse
    {
        $headerUuid = $request->header('X-Device-UUID') ?: $request->header('X-Bchat-Device-Uuid');
        $queryUuid = $request->query('device_uuid');

        if ($headerUuid !== null && trim((string) $headerUuid) !== '' && $queryUuid !== null && trim((string) $queryUuid) !== '') {
            if (strtolower(trim((string) $headerUuid)) !== strtolower(trim((string) $queryUuid))) {
                return response()->json([
                    'success'    => false,
                    'message'    => 'Header perangkat tidak cocok dengan parameter query device_uuid.',
                    'error_code' => 'DEVICE_UUID_MISMATCH',
                ], 403);
            }
        }

        $deviceUuid = strtolower(trim((string) ($headerUuid ?: ($queryUuid ?? ''))));

        if (empty($deviceUuid)) {
            return response()->json([
                'success'    => false,
                'message'    => 'Header X-Device-UUID / X-Bchat-Device-Uuid atau query device_uuid wajib disertakan.',
                'error_code' => 'DEVICE_UUID_REQUIRED',
            ], 422);
        }

        $device = BchatUserDevice::where('device_uuid', $deviceUuid)
            ->where('user_id', $request->user()->id)
            ->first();

        if (!$device || $device->status !== 'ACTIVE' || !$device->is_trusted) {
            return response()->json([
                'success'    => false,
                'message'    => 'Perangkat tidak valid atau belum terverifikasi tepercaya.',
                'error_code' => 'DEVICE_NOT_TRUSTED',
            ], 403);
        }

        $sinceEpoch = $request->query('since_epoch') !== null ? (int) $request->query('since_epoch') : null;
        $includeActiveWelcome = filter_var($request->query('include_active_welcome', false), FILTER_VALIDATE_BOOLEAN);

        try {
            $commits = $this->commitRelayService->getPendingCommits(
                $request->user(),
                $device,
                $roomUuid,
                $sinceEpoch,
                $includeActiveWelcome
            );

            return response()->json([
                'success' => true,
                'data'    => $commits,
            ]);
        } catch (BchatCommitRelayException $e) {
            return $e->render();
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'index',
                'Gagal mengambil daftar Commit.',
                'FETCH_COMMITS_ERROR',
                $e
            );
        }
    }

    /**
     * POST /api/bchat/rooms/{roomUuid}/commits/{commitUuid}/ack
     * Mengirim bukti penerimaan dan pemrosesan Commit untuk ANGGOTA LAMA.
     */
    public function ack(Request $request, string $roomUuid, string $commitUuid): JsonResponse
    {
        $validated = $request->validate([
            'device_uuid'         => ['required', 'string', 'size:36'],
            'signature'           => ['required', 'string'],
            'acked_epoch'         => ['required', 'integer', 'min:1'],
            'removed_device_uuid' => ['nullable', 'string', 'size:36'],
            'removal_verified'    => ['nullable', 'boolean'],
        ]);

        $headerDeviceUuid = $request->header('X-Bchat-Device-Uuid') ?: $request->header('X-Device-UUID');
        if ($headerDeviceUuid !== null && trim((string) $headerDeviceUuid) !== '' && strtolower(trim((string) $headerDeviceUuid)) !== strtolower(trim((string) $validated['device_uuid']))) {
            return response()->json([
                'success'    => false,
                'message'    => 'Header perangkat tidak cocok dengan device_uuid pada payload.',
                'error_code' => 'DEVICE_UUID_MISMATCH',
            ], 403);
        }

        $device = BchatUserDevice::where('device_uuid', strtolower(trim($validated['device_uuid'])))
            ->where('user_id', $request->user()->id)
            ->first();

        if (!$device || $device->status !== 'ACTIVE' || !$device->is_trusted) {
            return response()->json([
                'success'    => false,
                'message'    => 'Perangkat tidak valid atau belum terverifikasi tepercaya.',
                'error_code' => 'DEVICE_NOT_TRUSTED',
            ], 403);
        }

        try {
            $result = $this->commitRelayService->ackCommit(
                $request->user(),
                $device,
                $commitUuid,
                $validated['signature'],
                (int) $validated['acked_epoch'],
                $roomUuid,
                $validated['removed_device_uuid'] ?? null,
                array_key_exists('removal_verified', $validated) && $validated['removal_verified'] !== null
                    ? (bool) $validated['removal_verified']
                    : null
            );

            return response()->json([
                'success'     => true,
                'is_replayed' => $result['is_replayed'],
                'status'      => $result['status'],
                'is_complete' => $result['is_complete'] ?? false,
                'message'     => 'Commit berhasil di-ACK.',
            ], 200);
        } catch (BchatCommitRelayException $e) {
            return $e->render();
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'ack',
                'Gagal memproses ACK Commit.',
                'COMMIT_ACK_ERROR',
                $e
            );
        }
    }

    /**
     * POST /api/bchat/rooms/{roomUuid}/evictions/{evictionUuid}/fallback-session
     * Mengalihkan eviksi ke jalur fallback rotasi session baru secara eksplisit.
     */
    public function markEvictionFallback(Request $request, string $roomUuid, string $evictionUuid): JsonResponse
    {
        $validated = $request->validate([
            'device_uuid' => ['required', 'string', 'size:36'],
            'reason'      => ['nullable', 'string', 'max:255'],
        ]);

        $headerDeviceUuid = $request->header('X-Bchat-Device-Uuid') ?: $request->header('X-Device-UUID');
        if ($headerDeviceUuid !== null && trim((string) $headerDeviceUuid) !== '' && strtolower(trim((string) $headerDeviceUuid)) !== strtolower(trim((string) $validated['device_uuid']))) {
            return response()->json([
                'success'    => false,
                'message'    => 'Header perangkat tidak cocok dengan device_uuid pada payload.',
                'error_code' => 'DEVICE_UUID_MISMATCH',
            ], 403);
        }

        $device = BchatUserDevice::where('device_uuid', strtolower(trim($validated['device_uuid'])))
            ->where('user_id', $request->user()->id)
            ->first();

        if (!$device || $device->status !== 'ACTIVE' || !$device->is_trusted) {
            return response()->json([
                'success'    => false,
                'message'    => 'Perangkat tidak valid atau belum terverifikasi tepercaya.',
                'error_code' => 'DEVICE_NOT_TRUSTED',
            ], 403);
        }

        try {
            $eviction = $this->commitRelayService->markEvictionRequiresFallback(
                $request->user(),
                $device,
                $roomUuid,
                $evictionUuid,
                $validated['reason'] ?? 'DETERMINISTIC_LEAF_MAPPING_UNAVAILABLE'
            );

            return response()->json([
                'success' => true,
                'data'    => [
                    'eviction_uuid'   => $eviction->eviction_uuid,
                    'resolution_mode' => $eviction->resolution_mode,
                    'fallback_reason' => $eviction->fallback_reason,
                ],
                'message' => 'Status eviksi dialihkan ke fallback rotasi session.',
            ], 200);
        } catch (BchatCommitRelayException $e) {
            return $e->render();
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'markEvictionFallback',
                'Gagal mengalihkan eviksi ke fallback rotasi sesi.',
                'EVICTION_FALLBACK_ERROR',
                $e
            );
        }
    }

    /**
     * POST /api/bchat/rooms/{roomUuid}/commits/{commitUuid}/welcome-ack
     * Mengirim bukti penerimaan dan pemrosesan Welcome untuk ANGGOTA BARU.
     */
    public function welcomeAck(Request $request, string $roomUuid, string $commitUuid): JsonResponse
    {
        $validated = $request->validate([
            'device_uuid' => ['required', 'string', 'size:36'],
            'signature'   => ['required', 'string'],
            'acked_epoch' => ['required', 'integer', 'min:1'],
        ]);

        $headerDeviceUuid = $request->header('X-Bchat-Device-Uuid') ?: $request->header('X-Device-UUID');
        if ($headerDeviceUuid !== null && trim((string) $headerDeviceUuid) !== '' && strtolower(trim((string) $headerDeviceUuid)) !== strtolower(trim((string) $validated['device_uuid']))) {
            return response()->json([
                'success'    => false,
                'message'    => 'Header perangkat tidak cocok dengan device_uuid pada payload.',
                'error_code' => 'DEVICE_UUID_MISMATCH',
            ], 403);
        }

        $device = BchatUserDevice::where('device_uuid', strtolower(trim($validated['device_uuid'])))
            ->where('user_id', $request->user()->id)
            ->first();

        if (!$device || $device->status !== 'ACTIVE' || !$device->is_trusted) {
            return response()->json([
                'success'    => false,
                'message'    => 'Perangkat tidak valid atau belum terverifikasi tepercaya.',
                'error_code' => 'DEVICE_NOT_TRUSTED',
            ], 403);
        }

        try {
            $result = $this->commitRelayService->ackWelcome(
                $request->user(),
                $device,
                $commitUuid,
                $validated['signature'],
                (int) $validated['acked_epoch'],
                $roomUuid
            );

            return response()->json([
                'success'     => true,
                'is_replayed' => $result['is_replayed'],
                'status'      => $result['status'],
                'is_complete' => $result['is_complete'] ?? false,
                'message'     => 'Welcome berhasil di-ACK oleh perangkat baru.',
            ], 200);
        } catch (BchatCommitRelayException $e) {
            return $e->render();
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'welcomeAck',
                'Gagal memproses Welcome ACK.',
                'WELCOME_ACK_ERROR',
                $e
            );
        }
    }

    /**
     * POST /api/bchat/rooms/{roomUuid}/commits/{commitUuid}/abort
     * Membatalkan transisi Commit berstatus PENDING_ACKS yang macet agar pencabutan perangkat / rotasi sesi dapat berjalan.
     */
    public function abort(Request $request, string $roomUuid, string $commitUuid): JsonResponse
    {
        $validated = $request->validate([
            'device_uuid' => ['required', 'string', 'size:36'],
            'reason'      => ['nullable', 'string', 'max:255'],
        ]);

        $headerDeviceUuid = $request->header('X-Bchat-Device-Uuid') ?: $request->header('X-Device-UUID');
        if (
            $headerDeviceUuid !== null &&
            trim((string) $headerDeviceUuid) !== '' &&
            strtolower(trim((string) $headerDeviceUuid)) !== strtolower(trim((string) $validated['device_uuid']))
        ) {
            return response()->json([
                'success'    => false,
                'message'    => 'Header perangkat tidak cocok dengan device_uuid pada payload.',
                'error_code' => 'DEVICE_UUID_MISMATCH',
            ], 403);
        }

        $device = BchatUserDevice::where('device_uuid', strtolower(trim($validated['device_uuid'])))
            ->where('user_id', $request->user()->id)
            ->first();

        if (!$device || $device->status !== 'ACTIVE' || !$device->is_trusted) {
            return response()->json([
                'success'    => false,
                'message'    => 'Perangkat tidak valid atau belum terverifikasi tepercaya.',
                'error_code' => 'DEVICE_NOT_TRUSTED',
            ], 403);
        }

        try {
            $result = $this->commitRelayService->abortPendingCommit(
                $request->user(),
                $device,
                $roomUuid,
                $commitUuid,
                $validated['reason'] ?? null
            );

            $commit = $result['commit'];

            return response()->json([
                'success'     => true,
                'is_replayed' => $result['is_replayed'],
                'data'        => [
                    'commit_uuid' => $commit->commit_uuid,
                    'room_uuid'   => $roomUuid,
                    'status'      => $commit->status,
                    'updated_at'  => $commit->updated_at?->toIso8601String(),
                ],
                'message' => $result['is_replayed']
                    ? 'Transisi Commit sudah dibatalkan sebelumnya.'
                    : 'Transisi Commit PENDING_ACKS berhasil dibatalkan (ABORTED).',
            ], 200);
        } catch (BchatCommitRelayException $e) {
            return $e->render();
        } catch (Throwable $e) {
            return $this->internalErrorResponse(
                'abort',
                'Gagal membatalkan transisi Commit tertunda.',
                'COMMIT_ABORT_ERROR',
                $e
            );
        }
    }

    /**
     * Mencatat error tak terduga dengan sanitasi UTF-8 & redaksi klausa SQL/material kriptografis
     * lalu mengembalikan respons JSON HTTP 500 yang aman tanpa kebocoran byte biner.
     */
    protected function internalErrorResponse(
        string $operation,
        string $publicMessage,
        string $errorCode,
        Throwable $e
    ): JsonResponse {
        $scrubbed = mb_scrub($e->getMessage(), 'UTF-8');
        $withoutSqlBindings = (string) preg_replace('/\(Connection:.*$/s', '(SQL: [REDACTED])', $scrubbed);
        $redacted = (string) preg_replace('/[A-Fa-f0-9+\/=]{40,}/', '[REDACTED]', $withoutSqlBindings);

        Log::error("B-CHAT CommitRelay [{$operation}] internal failure", [
            'error_code' => $errorCode,
            'exception'  => get_class($e),
            'code'       => (string) $e->getCode(),
            'summary'    => mb_substr($redacted, 0, 500, 'UTF-8'),
        ]);

        return response()->json([
            'success'    => false,
            'message'    => $publicMessage,
            'error_code' => $errorCode,
        ], 500);
    }
}
