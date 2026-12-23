<?php

declare(strict_types=1);

namespace App\Services;

use App\Models\BchatDevicePairing;
use App\Models\BchatUserDevice;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Throwable;

/**
 * Pencatat riwayat aktivitas keamanan B-CHAT non-rahasia (B-CHAT-01 §14.3).
 *
 * Invarian:
 * - Tidak pernah mencatat kunci privat, token, OTP, ciphertext, atau isi pesan.
 * - Menggunakan Schema::hasTable() agar aman pada database UAT/staging sebelum migrasi bchat_security_logs berjalan.
 */
class BchatSecurityAuditService
{
    /**
     * Mencatat kejadian keamanan ke tabel bchat_security_logs (best-effort fail-safe).
     *
     * @param array<string, mixed> $metadata
     */
    public function record(
        int $userId,
        string $eventType,
        ?string $deviceUuid = null,
        ?int $actorUserId = null,
        array $metadata = []
    ): void {
        try {
            if (!Schema::hasTable('bchat_security_logs')) {
                return;
            }

            $sanitizedMeta = [];
            foreach ($metadata as $key => $val) {
                if (is_scalar($val) || $val === null) {
                    $sanitizedMeta[(string) $key] = $val;
                }
            }

            DB::table('bchat_security_logs')->insert([
                'user_id'       => $userId,
                'actor_user_id' => $actorUserId ?? $userId,
                'device_uuid'   => $deviceUuid !== null ? strtolower(trim($deviceUuid)) : null,
                'event_type'    => strtoupper(trim($eventType)),
                'metadata_json' => empty($sanitizedMeta) ? null : json_encode($sanitizedMeta, JSON_UNESCAPED_SLASHES),
                'created_at'    => now(),
            ]);
        } catch (Throwable $e) {
            Log::warning('Gagal menulis log keamanan B-CHAT non-sensitif: ' . $e->getMessage());
        }
    }

    /**
     * Mengambil riwayat aktivitas keamanan milik pengguna tanpa mengekspos rahasia.
     * Memadukan bchat_security_logs (jika tersedia) dengan jejak historis perangkat/pairing.
     *
     * @return array<int, array<string, mixed>>
     */
    public function listForUser(int $userId, int $limit = 50): array
    {
        $boundedLimit = max(1, min(100, $limit));
        $items = [];

        if (Schema::hasTable('bchat_security_logs')) {
            $rows = DB::table('bchat_security_logs')
                ->where('user_id', $userId)
                ->orderByDesc('created_at')
                ->limit($boundedLimit)
                ->get();

            foreach ($rows as $row) {
                $decoded = null;
                if (is_string($row->metadata_json) && trim($row->metadata_json) !== '') {
                    $parsed = json_decode($row->metadata_json, true);
                    $decoded = is_array($parsed) ? $parsed : null;
                }

                $items[] = [
                    'source'      => 'audit_log',
                    'event_type'  => (string) $row->event_type,
                    'device_uuid' => $row->device_uuid ? (string) $row->device_uuid : null,
                    'summary'     => $this->describeEvent((string) $row->event_type, $decoded),
                    'metadata'    => $decoded,
                    'occurred_at' => $row->created_at ? \Illuminate\Support\Carbon::parse($row->created_at)->toIso8601String() : null,
                ];
            }
        }

        if (empty($items)) {
            $devices = BchatUserDevice::where('user_id', $userId)
                ->orderByDesc('id')
                ->limit(25)
                ->get(['device_uuid', 'device_name', 'status', 'is_trusted', 'trusted_at', 'revoked_at', 'created_at']);

            foreach ($devices as $dev) {
                $deviceLabel = $dev->device_name ?: 'Browser B-CHAT';
                $items[] = [
                    'source'      => 'device_registry',
                    'event_type'  => 'DEVICE_REGISTERED',
                    'device_uuid' => (string) $dev->device_uuid,
                    'summary'     => 'Perangkat terdaftar: ' . $deviceLabel,
                    'metadata'    => ['status' => (string) $dev->status],
                    'occurred_at' => $dev->created_at?->toIso8601String(),
                ];

                if ($dev->trusted_at) {
                    $items[] = [
                        'source'      => 'device_registry',
                        'event_type'  => 'DEVICE_TRUSTED',
                        'device_uuid' => (string) $dev->device_uuid,
                        'summary'     => 'Perangkat dipercaya: ' . $deviceLabel,
                        'metadata'    => ['is_trusted' => (bool) $dev->is_trusted],
                        'occurred_at' => $dev->trusted_at->toIso8601String(),
                    ];
                }

                if ($dev->revoked_at) {
                    $items[] = [
                        'source'      => 'device_registry',
                        'event_type'  => 'DEVICE_REVOKED',
                        'device_uuid' => (string) $dev->device_uuid,
                        'summary'     => 'Akses perangkat dicabut: ' . $deviceLabel,
                        'metadata'    => ['status' => (string) $dev->status],
                        'occurred_at' => $dev->revoked_at->toIso8601String(),
                    ];
                }
            }

            if (Schema::hasTable('bchat_device_pairings')) {
                $pairings = BchatDevicePairing::where('user_id', $userId)
                    ->orderByDesc('id')
                    ->limit(20)
                    ->get(['pairing_uuid', 'status', 'approved_at', 'rejected_at', 'created_at']);

                foreach ($pairings as $pairing) {
                    $items[] = [
                        'source'      => 'pairing_registry',
                        'event_type'  => 'PAIRING_' . strtoupper((string) $pairing->status),
                        'device_uuid' => null,
                        'summary'     => 'Status pairing perangkat: ' . (string) $pairing->status,
                        'metadata'    => ['pairing_uuid' => (string) $pairing->pairing_uuid],
                        'occurred_at' => ($pairing->approved_at ?? $pairing->rejected_at ?? $pairing->created_at)?->toIso8601String(),
                    ];
                }
            }

            usort($items, fn (array $a, array $b): int => strcmp((string) ($b['occurred_at'] ?? ''), (string) ($a['occurred_at'] ?? '')));
            $items = array_slice($items, 0, $boundedLimit);
        }

        return $items;
    }

    /**
     * Ringkasan aman terbaca manusia untuk tiap tipe kejadian keamanan.
     *
     * @param array<string, mixed>|null $meta
     */
    protected function describeEvent(string $eventType, ?array $meta): string
    {
        return match ($eventType) {
            'DEVICE_REGISTERED' => 'Perangkat E2EE baru didaftarkan.',
            'DEVICE_TRUSTED'    => 'Perangkat baru selesai diotorisasi (trusted).',
            'DEVICE_REVOKED'    => 'Sesi dan kunci perangkat dicabut.',
            'PAIRING_APPROVED'  => 'Permintaan pairing perangkat disetujui.',
            'PAIRING_REJECTED'  => 'Permintaan pairing perangkat ditolak.',
            'ROOM_REOPENED'     => 'Ruang arsip bimbingan dibuka kembali oleh dosen pembimbing.',
            'EXPORT_PDF'        => 'Riwayat chat diekspor secara lokal ke PDF (' . ((int) ($meta['message_count'] ?? 0)) . ' pesan).',
            default             => 'Aktivitas keamanan B-CHAT: ' . $eventType,
        };
    }
}

