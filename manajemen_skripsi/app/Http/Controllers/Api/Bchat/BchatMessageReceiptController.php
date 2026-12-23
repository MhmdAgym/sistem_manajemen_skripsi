<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Bchat;

use App\Events\BchatReceiptUpdated;
use App\Http\Controllers\Api\Bchat\Concerns\ResolvesBchatCallingDevice;
use App\Http\Controllers\Controller;
use App\Models\BchatMessage;
use App\Models\BchatMessageReceipt;
use App\Models\BchatRoom;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Throwable;

/**
 * Controller untuk tanda terima pesan B-CHAT (DELIVERED / READ).
 *
 * Invarian B-CHAT-01 §6:
 * - Tanda terima READ hanya boleh dikirim ketika pesan benar-benar tampil di viewport pembaca.
 * - Tidak pernah mengembalikan atau membaca plaintext.
 * - Tidak dapat memodifikasi status pesan milik diri sendiri (hanya pesan lawan bicara).
 */
class BchatMessageReceiptController extends Controller
{
    use ResolvesBchatCallingDevice;

    /**
     * [POST /api/bchat/rooms/{roomUuid}/receipts]
     *
     * Mencatat DELIVERED / READ untuk pesan lawan bicara hingga server_sequence tertentu
     * atau daftar message_uuids tertentu secara idempoten.
     */
    public function store(Request $request, string $roomUuid): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Pengguna belum terautentikasi.',
                'error_code' => 'UNAUTHENTICATED',
            ], 401);
        }

        $callingDevice = $this->resolveCallingDeviceOrResponse($request, $user, 'Operasi tanda terima pesan ditolak.');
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

        $validated = $request->validate([
            'status'          => ['required', 'string', 'in:DELIVERED,READ'],
            'up_to_sequence'  => ['nullable', 'integer', 'min:1'],
            'message_uuids'   => ['nullable', 'array', 'max:100'],
            'message_uuids.*' => ['string', 'size:36', 'regex:/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i'],
        ]);

        if (empty($validated['up_to_sequence']) && empty($validated['message_uuids'])) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Wajib menyertakan up_to_sequence atau daftar message_uuids.',
                'error_code' => 'MISSING_RECEIPT_TARGET',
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

        if (!$user->can('viewAny', [BchatMessage::class, $room])) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Anda tidak memiliki izin mengakses pesan pada ruang ini.',
                'error_code' => 'FORBIDDEN',
            ], 403);
        }

        $targetStatus = strtoupper((string) $validated['status']);

        try {
            $result = DB::transaction(function () use ($room, $user, $validated, $targetStatus): array {
                $query = BchatMessage::where('room_id', $room->id)
                    ->where('sender_id', '!=', $user->id);

                if (!empty($validated['up_to_sequence'])) {
                    $query->where('server_sequence', '<=', (int) $validated['up_to_sequence']);
                }

                if (!empty($validated['message_uuids'])) {
                    $cleanUuids = array_map(
                        fn ($u) => strtolower(trim((string) $u)),
                        $validated['message_uuids']
                    );
                    $query->whereIn('message_uuid', $cleanUuids);
                }

                $messages = $query->orderBy('server_sequence', 'asc')->get(['id', 'server_sequence']);
                if ($messages->isEmpty()) {
                    return [
                        'updated_count'  => 0,
                        'up_to_sequence' => (int) ($validated['up_to_sequence'] ?? 0),
                    ];
                }

                $now = now();
                $statusesToRecord = $targetStatus === 'READ' ? ['DELIVERED', 'READ'] : ['DELIVERED'];
                $rows = [];
                $maxSequence = 0;

                foreach ($messages as $msg) {
                    if ((int) $msg->server_sequence > $maxSequence) {
                        $maxSequence = (int) $msg->server_sequence;
                    }
                    foreach ($statusesToRecord as $st) {
                        $rows[] = [
                            'message_id' => $msg->id,
                            'user_id'    => $user->id,
                            'status'     => $st,
                            'status_at'  => $now,
                        ];
                    }
                }

                $affected = 0;
                foreach (array_chunk($rows, 200) as $chunk) {
                    // insertOrIgnore mempertahankan timestamp asli jika status sudah tercatat sebelumnya
                    $affected += BchatMessageReceipt::insertOrIgnore($chunk);
                }

                return [
                    'updated_count'  => $affected,
                    'up_to_sequence' => $maxSequence,
                ];
            });

            if ($result['updated_count'] > 0 && $result['up_to_sequence'] > 0) {
                try {
                    event(new BchatReceiptUpdated(
                        roomUuid: $room->room_uuid,
                        readerUserId: (int) $user->id,
                        receiptStatus: $targetStatus,
                        upToSequence: $result['up_to_sequence'],
                        updatedAt: now()->toIso8601String()
                    ));
                } catch (Throwable $broadcastErr) {
                    Log::warning('Sinyal Reverb BchatReceiptUpdated tidak dapat disiarkan: ' . $broadcastErr->getMessage());
                }
            }

            return response()->json([
                'status'  => 'success',
                'message' => 'Status tanda terima pesan berhasil diperbarui.',
                'data'    => [
                    'room_uuid'      => (string) $room->room_uuid,
                    'status'         => $targetStatus,
                    'up_to_sequence' => $result['up_to_sequence'],
                    'recorded_rows'  => $result['updated_count'],
                ],
            ], 200);
        } catch (Throwable $e) {
            return response()->json([
                'status'     => 'error',
                'message'    => 'Gagal memperbarui tanda terima pesan.',
                'error_code' => 'INTERNAL_SERVER_ERROR',
            ], 500);
        }
    }
}

