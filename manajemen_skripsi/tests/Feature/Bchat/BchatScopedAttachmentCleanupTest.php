<?php

declare(strict_types=1);

namespace Tests\Feature\Bchat;

use App\Exceptions\BchatAttachmentException;
use App\Models\BchatAttachment;
use App\Models\BchatAttachmentChunk;
use App\Models\BchatMessage;
use App\Models\BchatRoom;
use App\Models\BchatRoomMember;
use App\Models\BchatRoomSession;
use App\Models\BchatStorageBlob;
use App\Models\BchatUploadSession;
use App\Models\Dosen;
use App\Models\Mahasiswa;
use App\Models\PenugasanPembimbing;
use App\Models\Skripsi;
use App\Models\User;
use App\Services\BchatAttachmentService;
use Illuminate\Contracts\Console\Kernel as ConsoleKernel;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Mockery;
use Symfony\Component\Console\Input\ArgvInput;
use Symfony\Component\Console\Output\BufferedOutput;
use Tests\TestCase;

/**
 * Pengujian Terisolasi Mode Scoped Pass 3 (`--attachment-id`) pada CleanupBchatExpiredAttachmentsCommand.
 *
 * Isolasi mutlak:
 * - SQLite `:memory:` dengan `foreign_key_constraints = true`
 * - `Storage::fake('local')`
 * - `CACHE_STORE = array`
 * - Tidak mengakses database MySQL (:3306 / :3307 / :3308).
 */
class BchatScopedAttachmentCleanupTest extends TestCase
{
    private const MIGRATION_PATH = 'database/migrations/2026_12_14_000034_create_bchat_storage_blobs_and_cleanup_retry.php';

    protected function setUp(): void
    {
        parent::setUp();

        Config::set('database.default', 'sqlite');
        Config::set('database.connections.sqlite.database', ':memory:');
        Config::set('database.connections.sqlite.foreign_key_constraints', true);
        Config::set('cache.default', 'array');
        DB::purge('mysql');
        DB::purge('sqlite');
        DB::setDefaultConnection('sqlite');

        $conn = DB::connection();
        $this->assertSame('sqlite', $conn->getDriverName());
        $this->assertSame(':memory:', $conn->getConfig('database'));
        $this->assertSame('array', Config::get('cache.default'));

        Storage::fake('local');
        Carbon::setTestNow();

        $this->createBaseSqliteSchema();
        (require base_path(self::MIGRATION_PATH))->up();
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        Mockery::close();
        $this->assertSame('sqlite', DB::connection()->getDriverName());
        $this->assertSame(':memory:', DB::connection()->getConfig('database'));
        parent::tearDown();
    }

    public function test_01_invalid_and_missing_attachment_ids_fail_closed_without_global_cleanup(): void
    {
        $f = $this->createRoomFixture();
        $orphan = $this->seedAttachmentWithChunks($f, 'ORPHANED', null, ['other-orphan-remains']);

        $invalidInputs = [
            '',
            null,
            '0',
            '-5',
            'abc',
            '1.5',
            '1,2',
            ' 1 ',
            '999999',
        ];

        foreach ($invalidInputs as $badInput) {
            $exitCode = Artisan::call('bchat:cleanup-attachments', [
                '--attachment-id' => $badInput,
            ]);

            $this->assertSame(1, $exitCode, 'Input invalid harus ditolak dengan exit code gagal.');
        }

        // Kombinasi --replay-exhausted dengan --attachment-id harus ditolak fail-closed
        $exitConflict = Artisan::call('bchat:cleanup-attachments', [
            '--attachment-id'    => (string) $orphan['attachment']->id,
            '--replay-exhausted' => true,
        ]);
        $this->assertSame(1, $exitConflict);

        // Tidak ada fallback ke global Pass 3: attachment ORPHANED tetap utuh beserta chunk, blob, dan filenya
        $this->assertNotNull($orphan['chunks'][0]->fresh());
        $this->assertNotNull(BchatStorageBlob::find($orphan['blobs'][0]->blob_key));
        Storage::disk('local')->assertExists($orphan['chunks'][0]->storage_path);
    }

    public function test_02_scoped_mode_cleans_only_target_and_skips_pass1_pass2_pass4_and_other_orphans(): void
    {
        $f = $this->createRoomFixture();
        $service = app(BchatAttachmentService::class);
        $disk = Storage::disk('local');

        // Target scoped yang valid (ORPHANED, message_id NULL, 2 chunk unik)
        $target = $this->seedAttachmentWithChunks($f, 'ORPHANED', null, [
            'scoped-target-chunk-0',
            'scoped-target-chunk-1',
        ]);

        // Attachment ORPHANED lain yang TIDAK boleh disentuh
        $otherOrphan = $this->seedAttachmentWithChunks($f, 'ORPHANED', null, ['other-orphan-untouched']);

        // Artefak Pass 1: upload session UPLOADING & FAILED_ABANDONED sudah expired beserta chunk-nya
        $pass1Expired = $this->seedAttachmentWithChunks(
            $f,
            'PENDING_MESSAGE',
            null,
            ['pass1-expired-session-chunk'],
            'UPLOADING',
            now()->subMinutes(30)
        );
        $pass1Abandoned = $this->seedAttachmentWithChunks(
            $f,
            'PENDING_MESSAGE',
            null,
            ['pass1-abandoned-session-chunk'],
            'FAILED_ABANDONED',
            now()->subMinutes(15)
        );

        // Artefak Pass 2: attachment PENDING_MESSAGE > 24 jam (message_id NULL)
        $pass2Stale = $this->seedAttachmentWithChunks(
            $f,
            'PENDING_MESSAGE',
            null,
            ['pass2-stale-pending-chunk'],
            'COMPLETED',
            now()->addHours(1),
            now()->subHours(30)
        );

        // Artefak Pass 4: .bin yatim > 3 jam, .tmp/*.part > 3 jam, dan registry yatim > 3 jam
        $oldHash = hash('sha256', 'pass4-orphan-bin-over-3h');
        $oldBinPath = $service->generateStoragePath($oldHash);
        $disk->put($oldBinPath, 'pass4-orphan-bin-over-3h');

        $oldTmpPath = 'bchat_attachments/.tmp/' . $oldHash . '.' . Str::uuid()->toString() . '.part';
        $disk->put($oldTmpPath, 'pass4-tmp-part-over-3h');

        $missingBlobPath = $service->generateStoragePath(hash('sha256', 'pass4-orphan-registry-row'));
        $missingBlobKey = $service->generateBlobKey($missingBlobPath);
        DB::table('bchat_storage_blobs')->insert([
            'blob_key'     => $missingBlobKey,
            'storage_path' => $missingBlobPath,
            'status'       => BchatStorageBlob::STATUS_UNVERIFIED,
            'created_at'   => now()->subHours(5),
            'updated_at'   => now()->subHours(5),
        ]);

        // Majukan waktu 4 jam agar file Pass 4 memenuhi grace period > 3 jam, namun target tetap diizinkan
        Carbon::setTestNow(now()->addHours(4));
        @touch($disk->path($oldBinPath), now()->subHours(4)->getTimestamp());
        @touch($disk->path($oldTmpPath), now()->subHours(4)->getTimestamp());

        $exitCode = Artisan::call('bchat:cleanup-attachments', [
            '--attachment-id' => (string) $target['attachment']->id,
        ]);

        $this->assertSame(0, $exitCode);

        // 1. Target ORPHANED: semua chunk, blob, dan file fisiknya terhapus; row attachment dipertahankan
        foreach ($target['chunks'] as $i => $chunk) {
            $this->assertNull($chunk->fresh());
            $this->assertNull(BchatStorageBlob::find($target['blobs'][$i]->blob_key));
            $disk->assertMissing($chunk->storage_path);
        }
        $targetAttFresh = $target['attachment']->fresh();
        $this->assertNotNull($targetAttFresh);
        $this->assertSame('ORPHANED', $targetAttFresh->status);
        $this->assertSame(0, $targetAttFresh->cleanup_attempts);

        // 2. Attachment ORPHANED lain tidak disentuh
        $this->assertNotNull($otherOrphan['chunks'][0]->fresh());
        $this->assertNotNull(BchatStorageBlob::find($otherOrphan['blobs'][0]->blob_key));
        $disk->assertExists($otherOrphan['chunks'][0]->storage_path);

        // 3. Pass 1 tidak berjalan
        $this->assertSame('UPLOADING', $pass1Expired['session']->fresh()->status);
        $this->assertSame('PENDING_MESSAGE', $pass1Expired['attachment']->fresh()->status);
        $this->assertSame('FAILED_ABANDONED', $pass1Abandoned['session']->fresh()->status);
        $this->assertSame('PENDING_MESSAGE', $pass1Abandoned['attachment']->fresh()->status);

        // 4. Pass 2 tidak berjalan
        $this->assertSame('PENDING_MESSAGE', $pass2Stale['attachment']->fresh()->status);
        $this->assertNotNull($pass2Stale['chunks'][0]->fresh());

        // 5. Pass 4 tidak berjalan
        $disk->assertExists($oldBinPath);
        $disk->assertExists($oldTmpPath);
        $this->assertNotNull(BchatStorageBlob::find($missingBlobKey));
    }

    public function test_03_scoped_mode_preserves_shared_blob_when_referenced_by_another_chunk(): void
    {
        $f = $this->createRoomFixture();
        $sharedPayload = 'shared-ciphertext-payload-between-two-attachments';

        $msg = BchatMessage::create([
            'room_id'             => $f['room']->id,
            'session_id'          => $f['session']->id,
            'server_sequence'     => 1,
            'message_uuid'        => (string) Str::uuid(),
            'sender_id'           => $f['mhs']->id,
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 2,
            'ciphertext_payload'  => 'cipher-msg-shared',
            'payload_hash_sha256' => hash('sha256', 'cipher-msg-shared'),
            'client_sent_at'      => now(),
        ]);

        // Attachment ATTACHED dan attachment ORPHANED target memakai blob path yang sama
        $attached = $this->seedAttachmentWithChunks($f, 'ATTACHED', $msg->id, [$sharedPayload]);
        $targetOrphan = $this->seedAttachmentWithChunks($f, 'ORPHANED', null, [$sharedPayload, 'unique-chunk-of-target']);

        $sharedPath = $attached['chunks'][0]->storage_path;
        $sharedBlobKey = $attached['blobs'][0]->blob_key;
        $uniquePath = $targetOrphan['chunks'][1]->storage_path;
        $uniqueBlobKey = $targetOrphan['blobs'][1]->blob_key;

        $exitCode = Artisan::call('bchat:cleanup-attachments', [
            '--attachment-id' => (string) $targetOrphan['attachment']->id,
        ]);

        $this->assertSame(0, $exitCode);

        // Kedua chunk milik targetOrphan terhapus
        $this->assertNull($targetOrphan['chunks'][0]->fresh());
        $this->assertNull($targetOrphan['chunks'][1]->fresh());

        // Chunk unik terhapus dari disk & registry; shared blob + chunk ATTACHED tetap utuh
        Storage::disk('local')->assertMissing($uniquePath);
        $this->assertNull(BchatStorageBlob::find($uniqueBlobKey));

        $this->assertNotNull($attached['chunks'][0]->fresh());
        $this->assertNotNull(BchatStorageBlob::find($sharedBlobKey));
        Storage::disk('local')->assertExists($sharedPath);
    }

    public function test_04_scoped_mode_rejects_attached_and_p02_orphaned_with_non_null_message_id(): void
    {
        $f = $this->createRoomFixture();

        $msgActive = BchatMessage::create([
            'room_id'             => $f['room']->id,
            'session_id'          => $f['session']->id,
            'server_sequence'     => 1,
            'message_uuid'        => (string) Str::uuid(),
            'sender_id'           => $f['mhs']->id,
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 2,
            'ciphertext_payload'  => 'cipher-active-msg',
            'payload_hash_sha256' => hash('sha256', 'cipher-active-msg'),
            'client_sent_at'      => now(),
        ]);
        $msgDeleted = BchatMessage::create([
            'room_id'             => $f['room']->id,
            'session_id'          => $f['session']->id,
            'server_sequence'     => 2,
            'message_uuid'        => (string) Str::uuid(),
            'sender_id'           => $f['mhs']->id,
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 2,
            'ciphertext_payload'  => 'cipher-deleted-msg',
            'payload_hash_sha256' => hash('sha256', 'cipher-deleted-msg'),
            'deleted_at'          => now(),
            'client_sent_at'      => now(),
        ]);

        $attached = $this->seedAttachmentWithChunks($f, 'ATTACHED', $msgActive->id, ['attached-protected-chunk']);
        $p02Orphaned = $this->seedAttachmentWithChunks($f, 'ORPHANED', $msgDeleted->id, ['p02-revoked-but-retained-chunk']);
        $pending = $this->seedAttachmentWithChunks($f, 'PENDING_MESSAGE', null, ['pending-not-orphaned-chunk']);

        foreach ([$attached, $p02Orphaned, $pending] as $case) {
            $exitCode = Artisan::call('bchat:cleanup-attachments', [
                '--attachment-id' => (string) $case['attachment']->id,
            ]);

            $this->assertSame(1, $exitCode);
            $this->assertNotNull($case['attachment']->fresh());
            $this->assertNotNull($case['chunks'][0]->fresh());
            $this->assertNotNull(BchatStorageBlob::find($case['blobs'][0]->blob_key));
            Storage::disk('local')->assertExists($case['chunks'][0]->storage_path);
        }
    }

    public function test_05_scoped_mode_records_retry_backoff_on_failure_and_respects_backoff_and_exhausted(): void
    {
        $f = $this->createRoomFixture();
        $target = $this->seedAttachmentWithChunks($f, 'ORPHANED', null, [
            'scoped-fail-chunk-0',
            'scoped-fail-chunk-1',
        ]);
        $otherOrphan = $this->seedAttachmentWithChunks($f, 'ORPHANED', null, ['other-orphan-on-fail']);

        $failPath = $target['chunks'][1]->storage_path;

        // Simulasikan kegagalan delete fisik hanya pada chunk ke-1 target
        $failingService = new class('local', $failPath) extends BchatAttachmentService {
            public function __construct(string $disk, private readonly string $blockedPath)
            {
                parent::__construct($disk);
            }

            public function deleteVerifiedChunk(string $storagePath): bool
            {
                if ($this->sanitizeStoragePath($storagePath) === $this->blockedPath) {
                    throw new BchatAttachmentException('Simulated disk unlink failure', 'STORAGE_DELETE_FAILED', 500);
                }

                return parent::deleteVerifiedChunk($storagePath);
            }
        };
        $this->app->instance(BchatAttachmentService::class, $failingService);

        $exitFail = Artisan::call('bchat:cleanup-attachments', [
            '--attachment-id' => (string) $target['attachment']->id,
        ]);
        $this->assertSame(1, $exitFail);

        // Chunk 0 selesai dibersihkan, chunk 1 tertahan, metadata retry/backoff tercatat
        $this->assertNull($target['chunks'][0]->fresh());
        $this->assertNotNull($target['chunks'][1]->fresh());

        $attAfterFail = $target['attachment']->fresh();
        $this->assertSame(1, $attAfterFail->cleanup_attempts);
        $this->assertNotNull($attAfterFail->cleanup_next_attempt_at);
        $this->assertStringContainsString('Simulated disk unlink failure', (string) $attAfterFail->cleanup_last_error);
        $this->assertNull($attAfterFail->cleanup_exhausted_at);

        // Pulihkan service disk, tetapi selama masih dalam jendela backoff panggilan scoped wajib ditolak fail-closed
        $this->app->instance(BchatAttachmentService::class, new BchatAttachmentService('local'));
        $exitBackoff = Artisan::call('bchat:cleanup-attachments', [
            '--attachment-id' => (string) $target['attachment']->id,
        ]);
        $this->assertSame(1, $exitBackoff);
        $this->assertNotNull($target['chunks'][1]->fresh());

        // Simulasikan kondisi exhausted -> panggilan scoped tetap ditolak fail-closed
        $attAfterFail->update([
            'cleanup_attempts'        => 6,
            'cleanup_next_attempt_at' => null,
            'cleanup_exhausted_at'    => now(),
        ]);
        $exitExhausted = Artisan::call('bchat:cleanup-attachments', [
            '--attachment-id' => (string) $target['attachment']->id,
        ]);
        $this->assertSame(1, $exitExhausted);
        $this->assertNotNull($target['chunks'][1]->fresh());
        Storage::disk('local')->assertExists($failPath);

        // Attachment ORPHANED lain tidak pernah terpengaruh seluruh siklus kegagalan target
        $this->assertNotNull($otherOrphan['chunks'][0]->fresh());
        Storage::disk('local')->assertExists($otherOrphan['chunks'][0]->storage_path);
    }

    public function test_06_default_mode_without_scoped_flag_preserves_full_pass1_to_pass4_pipeline(): void
    {
        $f = $this->createRoomFixture();
        $service = app(BchatAttachmentService::class);
        $disk = Storage::disk('local');

        $msgActive = BchatMessage::create([
            'room_id'             => $f['room']->id,
            'session_id'          => $f['session']->id,
            'server_sequence'     => 1,
            'message_uuid'        => (string) Str::uuid(),
            'sender_id'           => $f['mhs']->id,
            'epoch'               => 1,
            'generation'          => 0,
            'content_type'        => 2,
            'ciphertext_payload'  => 'cipher-default-active',
            'payload_hash_sha256' => hash('sha256', 'cipher-default-active'),
            'client_sent_at'      => now(),
        ]);
        $attached = $this->seedAttachmentWithChunks($f, 'ATTACHED', $msgActive->id, ['default-attached-safe']);

        // Pass 1 -> expired session -> ORPHANED -> chunk dibersihkan Pass 3 pada eksekusi yang sama
        $pass1 = $this->seedAttachmentWithChunks(
            $f,
            'PENDING_MESSAGE',
            null,
            ['default-pass1-expired'],
            'UPLOADING',
            now()->subMinutes(10)
        );

        // Pass 2 -> stale PENDING_MESSAGE > 24 jam -> ORPHANED -> chunk dibersihkan Pass 3
        $pass2 = $this->seedAttachmentWithChunks(
            $f,
            'PENDING_MESSAGE',
            null,
            ['default-pass2-stale'],
            'COMPLETED',
            now()->addHour(),
            now()->subHours(26)
        );

        // Pass 3 -> ORPHANED siap bersih
        $pass3 = $this->seedAttachmentWithChunks($f, 'ORPHANED', null, ['default-pass3-orphan']);

        // Pass 4 -> .bin yatim & .tmp/*.part > 3 jam
        $oldHash = hash('sha256', 'default-pass4-old-bin');
        $oldBinPath = $service->generateStoragePath($oldHash);
        $disk->put($oldBinPath, 'default-pass4-old-bin');
        $oldTmpPath = 'bchat_attachments/.tmp/' . $oldHash . '.' . Str::uuid()->toString() . '.part';
        $disk->put($oldTmpPath, 'default-pass4-old-tmp');

        Carbon::setTestNow(now()->addHours(4));
        @touch($disk->path($oldBinPath), now()->subHours(4)->getTimestamp());
        @touch($disk->path($oldTmpPath), now()->subHours(4)->getTimestamp());

        // Eksekusi mode default (tanpa --attachment-id)
        $exitCode = Artisan::call('bchat:cleanup-attachments', ['--limit' => 100]);
        $this->assertSame(0, $exitCode);

        // Pass 1 -> 2 -> 3 -> 4 berjalan berurutan
        $this->assertSame('EXPIRED', $pass1['session']->fresh()->status);
        $this->assertSame('ORPHANED', $pass1['attachment']->fresh()->status);
        $this->assertNull($pass1['chunks'][0]->fresh());
        $disk->assertMissing($pass1['chunks'][0]->storage_path);

        $this->assertSame('ORPHANED', $pass2['attachment']->fresh()->status);
        $this->assertNull($pass2['chunks'][0]->fresh());
        $disk->assertMissing($pass2['chunks'][0]->storage_path);

        $this->assertNull($pass3['chunks'][0]->fresh());
        $disk->assertMissing($pass3['chunks'][0]->storage_path);

        $disk->assertMissing($oldBinPath);
        $disk->assertMissing($oldTmpPath);

        // ATTACHED tetap aman
        $this->assertSame('ATTACHED', $attached['attachment']->fresh()->status);
        $this->assertNotNull($attached['chunks'][0]->fresh());
        $disk->assertExists($attached['chunks'][0]->storage_path);
    }

    public function test_07_repeated_attachment_id_cli_options_fail_closed_before_lock_and_db_queries(): void
    {
        $fixture = $this->createRoomFixture();
        $disk = Storage::disk('local');

        // Seed Pass 1/2/3/4 fixtures untuk membuktikan nol mutasi saat opsi berulang ditolak
        $pass1Expired = $this->seedAttachmentWithChunks(
            $fixture,
            'PENDING_MESSAGE',
            null,
            ['pass1-payload'],
            'UPLOADING',
            Carbon::now()->subHour()
        );
        $pass2Idle = $this->seedAttachmentWithChunks(
            $fixture,
            'PENDING_MESSAGE',
            null,
            ['pass2-payload'],
            'COMPLETED',
            Carbon::now()->addHour(),
            Carbon::now()->subHours(25)
        );
        $this->assertNull($pass2Idle['attachment']->cleanup_exhausted_at);
        $pass3Target = $this->seedAttachmentWithChunks(
            $fixture,
            'ORPHANED',
            null,
            ['pass3-payload']
        );
        $service = app(BchatAttachmentService::class);
        $oldHash = hash('sha256', 'repeated-pass4-old-bin');
        $oldBinPath = $service->generateStoragePath($oldHash);
        $oldTmpPath = 'bchat_attachments/.tmp/' . $oldHash . '.' . Str::uuid()->toString() . '.part';
        $disk->put($oldBinPath, 'repeated-pass4-old-bin');
        $disk->put($oldTmpPath, 'repeated-pass4-old-tmp');
        @touch($disk->path($oldBinPath), Carbon::now()->subHours(25)->getTimestamp());
        @touch($disk->path($oldTmpPath), Carbon::now()->subHours(4)->getTimestamp());

        // Fail-closed harus terjadi sebelum Cache::lock dan sebelum query DB apa pun
        Cache::partialMock()->shouldNotReceive('lock');

        /** @var ConsoleKernel $kernel */
        $kernel = $this->app->make(ConsoleKernel::class);

        $repeatedArgvCases = [
            'equals_equals' => ['artisan', 'bchat:cleanup-attachments', '--attachment-id=10', '--attachment-id=20'],
            'space_space' => ['artisan', 'bchat:cleanup-attachments', '--attachment-id', '10', '--attachment-id', '20'],
            'equals_space' => ['artisan', 'bchat:cleanup-attachments', '--attachment-id=10', '--attachment-id', '20'],
            'space_equals' => ['artisan', 'bchat:cleanup-attachments', '--attachment-id', '10', '--attachment-id=20'],
            'triple_mixed' => ['artisan', 'bchat:cleanup-attachments', '--attachment-id=10', '--attachment-id', '20', '--attachment-id=' . $pass3Target['attachment']->id],
        ];

        foreach ($repeatedArgvCases as $caseName => $argv) {
            DB::flushQueryLog();
            DB::enableQueryLog();
            $output = new BufferedOutput();
            $exitCode = $kernel->handle(new ArgvInput($argv), $output);
            $queries = DB::getQueryLog();
            DB::disableQueryLog();

            $this->assertSame(1, $exitCode, "Case {$caseName} must fail closed.");
            $this->assertStringContainsString('tepat satu kali', $output->fetch(), "Case {$caseName} missing clear error.");
            $this->assertSame([], $queries, "Case {$caseName} executed unexpected DB queries.");
        }

        // StringInput path (Artisan::call dengan command line string berulang)
        DB::flushQueryLog();
        DB::enableQueryLog();
        $stringExitCode = Artisan::call('bchat:cleanup-attachments --attachment-id=10 --attachment-id=20');
        $stringQueries = DB::getQueryLog();
        DB::disableQueryLog();

        $this->assertSame(1, $stringExitCode);
        $this->assertStringContainsString('tepat satu kali', Artisan::output());
        $this->assertSame([], $stringQueries);

        // Semua fixture Pass 1/2/3/4 tetap utuh
        $this->assertSame('UPLOADING', $pass1Expired['session']->fresh()->status);
        $this->assertSame('PENDING_MESSAGE', $pass1Expired['attachment']->fresh()->status);
        $this->assertSame('PENDING_MESSAGE', $pass2Idle['attachment']->fresh()->status);
        $this->assertSame('COMPLETED', $pass2Idle['session']->fresh()->status);
        $this->assertNotNull($pass2Idle['chunks'][0]->fresh());
        $disk->assertExists($pass2Idle['chunks'][0]->storage_path);
        $this->assertSame('ORPHANED', $pass3Target['attachment']->fresh()->status);
        $this->assertNotNull($pass3Target['chunks'][0]->fresh());
        $disk->assertExists($pass3Target['chunks'][0]->storage_path);
        $disk->assertExists($oldBinPath);
        $disk->assertExists($oldTmpPath);
    }

    public function test_08_single_attachment_id_cli_argv_forms_preserve_valid_and_invalid_behavior(): void
    {
        $fixture = $this->createRoomFixture();
        $disk = Storage::disk('local');

        $targetEquals = $this->seedAttachmentWithChunks($fixture, 'ORPHANED', null, ['single-equals-payload']);
        $targetSpace = $this->seedAttachmentWithChunks($fixture, 'ORPHANED', null, ['single-space-payload']);
        $untouched = $this->seedAttachmentWithChunks($fixture, 'ORPHANED', null, ['untouched-payload']);

        /** @var ConsoleKernel $kernel */
        $kernel = $this->app->make(ConsoleKernel::class);

        // Single valid (--attachment-id=ID)
        $outEquals = new BufferedOutput();
        $exitEquals = $kernel->handle(
            new ArgvInput(['artisan', 'bchat:cleanup-attachments', '--attachment-id=' . $targetEquals['attachment']->id]),
            $outEquals
        );
        $this->assertSame(0, $exitEquals);
        $this->assertNull($targetEquals['chunks'][0]->fresh());
        $disk->assertMissing($targetEquals['chunks'][0]->storage_path);

        // Single valid (--attachment-id ID)
        $outSpace = new BufferedOutput();
        $exitSpace = $kernel->handle(
            new ArgvInput(['artisan', 'bchat:cleanup-attachments', '--attachment-id', (string) $targetSpace['attachment']->id]),
            $outSpace
        );
        $this->assertSame(0, $exitSpace);
        $this->assertNull($targetSpace['chunks'][0]->fresh());
        $disk->assertMissing($targetSpace['chunks'][0]->storage_path);

        // Single invalid via ArgvInput tetap fail-closed
        foreach ([
            ['artisan', 'bchat:cleanup-attachments', '--attachment-id=abc'],
            ['artisan', 'bchat:cleanup-attachments', '--attachment-id='],
            ['artisan', 'bchat:cleanup-attachments', '--attachment-id', '0'],
        ] as $invalidArgv) {
            $outInvalid = new BufferedOutput();
            $exitInvalid = $kernel->handle(new ArgvInput($invalidArgv), $outInvalid);
            $this->assertSame(1, $exitInvalid);
            $this->assertStringContainsString('bilangan bulat positif', $outInvalid->fetch());
        }

        // Target lain tetap tidak tersentuh
        $this->assertNotNull($untouched['chunks'][0]->fresh());
        $disk->assertExists($untouched['chunks'][0]->storage_path);
    }

    public function test_09_scoped_mode_handles_orphaned_attachment_with_zero_chunks_safely(): void
    {
        $fixture = $this->createRoomFixture();
        $disk = Storage::disk('local');

        // Target ORPHANED tanpa chunk sama sekali + retry metadata sebelumnya
        $zeroChunkSeed = $this->seedAttachmentWithChunks(
            $fixture,
            'ORPHANED',
            null,
            []
        );
        $target = $zeroChunkSeed['attachment'];
        $target->cleanup_attempts = 2;
        $target->cleanup_next_attempt_at = Carbon::now()->subMinute();
        $target->cleanup_last_error = 'Transient error from prior run';
        $target->cleanup_exhausted_at = null;
        $target->save();

        // Fixture lain yang tidak boleh tersentuh oleh scoped mode
        $otherOrphaned = $this->seedAttachmentWithChunks($fixture, 'ORPHANED', null, ['other-orphan-payload']);
        $pass1Expired = $this->seedAttachmentWithChunks(
            $fixture,
            'PENDING_MESSAGE',
            null,
            ['pass1-zero-test'],
            'UPLOADING',
            Carbon::now()->subHour()
        );
        $pass2Stale = $this->seedAttachmentWithChunks(
            $fixture,
            'PENDING_MESSAGE',
            null,
            ['pass2-zero-test-stale'],
            'COMPLETED',
            Carbon::now()->addHour(),
            Carbon::now()->subHours(26)
        );
        $this->assertNull($pass2Stale['attachment']->cleanup_exhausted_at);
        $service = app(BchatAttachmentService::class);
        $pass4Hash = hash('sha256', 'zero-chunk-pass4-old-bin');
        $pass4BinPath = $service->generateStoragePath($pass4Hash);
        $disk->put($pass4BinPath, 'zero-chunk-pass4-old-bin');
        @touch($disk->path($pass4BinPath), Carbon::now()->subHours(25)->getTimestamp());

        $exitCode = Artisan::call('bchat:cleanup-attachments', [
            '--attachment-id' => (string) $target->id,
        ]);

        $this->assertSame(0, $exitCode);

        $freshTarget = $target->fresh();
        $this->assertNotNull($freshTarget);
        $this->assertSame('ORPHANED', $freshTarget->status);
        $this->assertNull($freshTarget->message_id);
        $this->assertSame(0, BchatAttachmentChunk::query()->where('attachment_id', $target->id)->count());
        // Saat 0 chunk bersih, resetBackoffMetadataIfClean() membersihkan retry state
        $this->assertSame(0, (int) $freshTarget->cleanup_attempts);
        $this->assertNull($freshTarget->cleanup_next_attempt_at);
        $this->assertNull($freshTarget->cleanup_last_error);
        $this->assertNull($freshTarget->cleanup_exhausted_at);

        // Target ORPHANED lain, Pass 1, Pass 2, dan Pass 4 tetap aman
        $this->assertNotNull($otherOrphaned['chunks'][0]->fresh());
        $disk->assertExists($otherOrphaned['chunks'][0]->storage_path);
        $this->assertSame('UPLOADING', $pass1Expired['session']->fresh()->status);
        $this->assertSame('PENDING_MESSAGE', $pass1Expired['attachment']->fresh()->status);
        $this->assertNotNull($pass1Expired['chunks'][0]->fresh());
        $disk->assertExists($pass1Expired['chunks'][0]->storage_path);
        $this->assertSame('PENDING_MESSAGE', $pass2Stale['attachment']->fresh()->status);
        $this->assertNull($pass2Stale['attachment']->fresh()->message_id);
        $this->assertSame('COMPLETED', $pass2Stale['session']->fresh()->status);
        $this->assertNotNull($pass2Stale['chunks'][0]->fresh());
        $disk->assertExists($pass2Stale['chunks'][0]->storage_path);
        $disk->assertExists($pass4BinPath);
    }

    /**
     * @param array<int, string> $chunkPayloads
     * @return array{
     *   session: BchatUploadSession,
     *   attachment: BchatAttachment,
     *   chunks: array<int, BchatAttachmentChunk>,
     *   blobs: array<int, BchatStorageBlob>
     * }
     */
    private function seedAttachmentWithChunks(
        array $fixture,
        string $attachmentStatus,
        ?int $messageId,
        array $chunkPayloads,
        string $uploadSessionStatus = 'COMPLETED',
        ?\Carbon\CarbonInterface $expiresAt = null,
        ?\Carbon\CarbonInterface $createdAt = null
    ): array {
        $service = app(BchatAttachmentService::class);
        $totalBytes = array_sum(array_map('strlen', $chunkPayloads));

        $uploadSession = BchatUploadSession::create([
            'session_uuid' => (string) Str::uuid(),
            'room_id'      => $fixture['room']->id,
            'user_id'      => $fixture['mhs']->id,
            'total_bytes'  => $totalBytes,
            'total_chunks' => count($chunkPayloads),
            'status'       => $uploadSessionStatus,
            'expires_at'   => $expiresAt ?? now()->addMinutes(120),
        ]);

        $attachment = BchatAttachment::create([
            'attachment_uuid'   => (string) Str::uuid(),
            'upload_session_id' => $uploadSession->id,
            'room_id'           => $fixture['room']->id,
            'session_id'        => $fixture['session']->id,
            'message_id'        => $messageId,
            'plaintext_bytes'   => max(1, $totalBytes - 28),
            'ciphertext_bytes'  => $totalBytes,
            'total_chunks'      => count($chunkPayloads),
            'file_hash_sha256'  => hash('sha256', implode('', $chunkPayloads)),
            'status'            => $attachmentStatus,
        ]);

        if ($createdAt !== null) {
            DB::table('bchat_attachments')
                ->where('id', $attachment->id)
                ->update([
                    'created_at' => $createdAt,
                    'updated_at' => $createdAt,
                ]);
            $attachment->refresh();
        }

        $chunks = [];
        $blobs = [];
        foreach ($chunkPayloads as $idx => $payload) {
            $stored = $service->storeCiphertextChunk($payload);
            $chunks[] = BchatAttachmentChunk::create([
                'attachment_id'       => $attachment->id,
                'chunk_index'         => $idx,
                'payload_length'      => $stored['payload_length'],
                'storage_path'        => $stored['storage_path'],
                'storage_hash_sha256' => $stored['storage_hash_sha256'],
            ]);

            $blobKey = $service->generateBlobKey($stored['storage_path']);
            $blob = BchatStorageBlob::updateOrCreate(
                ['blob_key' => $blobKey],
                [
                    'storage_path'        => $stored['storage_path'],
                    'storage_hash_sha256' => $stored['storage_hash_sha256'],
                    'payload_length'      => $stored['payload_length'],
                    'status'              => BchatStorageBlob::STATUS_ACTIVE,
                    'last_verified_at'    => now(),
                ]
            );
            $blobs[] = $blob;
        }

        return [
            'session'    => $uploadSession,
            'attachment' => $attachment,
            'chunks'     => $chunks,
            'blobs'      => $blobs,
        ];
    }

    /**
     * @return array{room: BchatRoom, session: BchatRoomSession, mhs: User, dos: User}
     */
    private function createRoomFixture(): array
    {
        $suffix = substr((string) Str::uuid(), 0, 8);
        $mhs = User::factory()->create(['role' => 'mahasiswa', 'nomor_induk' => '21' . $suffix]);
        $dos = User::factory()->create(['role' => 'dosen', 'nomor_induk' => '01' . $suffix]);

        $mhsProfile = Mahasiswa::create([
            'user_id'        => $mhs->id,
            'NIM'            => 'NIM-' . $suffix,
            'nama_mahasiswa' => 'Mhs Scoped ' . $suffix,
            'prodi'          => 'Informatika',
        ]);
        $dosProfile = Dosen::create([
            'user_id'    => $dos->id,
            'NIDN'       => 'NIDN-' . $suffix,
            'nama_dosen' => 'Dosen Scoped ' . $suffix,
            'prodi'      => 'Informatika',
        ]);
        $skripsi = Skripsi::create([
            'id_mahasiswa' => $mhsProfile->id_mahasiswa,
            'judul'        => 'Skripsi Scoped Cleanup Test',
            'status_judul' => 'diajukan',
        ]);
        $penugasan = PenugasanPembimbing::create([
            'skripsi_id'       => $skripsi->id_skripsi,
            'tahap'            => 'proposal',
            'pembimbing_ke'    => 1,
            'dosen_id'         => $dosProfile->id_dosen,
            'status_penugasan' => 'AKTIF',
            'tanggal_mulai'    => now()->toDateString(),
        ]);

        $room = BchatRoom::create([
            'room_uuid'               => (string) Str::uuid(),
            'penugasan_pembimbing_id' => $penugasan->id,
            'tahap'                   => 'proposal',
            'pembimbing_ke'           => 1,
            'current_sequence'        => 0,
            'status'                  => 'ACTIVE',
            'current_epoch'           => 1,
            'group_id_hash'           => hash('sha256', 'group_scoped_' . $suffix),
        ]);

        BchatRoomMember::create([
            'room_id' => $room->id, 'user_id' => $mhs->id, 'role' => 'mahasiswa',
            'is_initiator' => true, 'is_active' => true, 'joined_at_epoch' => 1,
        ]);
        BchatRoomMember::create([
            'room_id' => $room->id, 'user_id' => $dos->id, 'role' => 'dosen_pembimbing',
            'is_initiator' => false, 'is_active' => true, 'joined_at_epoch' => 1,
        ]);

        $session = BchatRoomSession::create([
            'session_uuid'      => (string) Str::uuid(),
            'room_id'           => $room->id,
            'generation_number' => 1,
            'status'            => 'ACTIVE',
            'group_id_hash'     => $room->group_id_hash,
            'start_epoch'       => 1,
            'start_sequence'    => 1,
            'current_sequence'  => 0,
            'activated_at'      => now(),
        ]);

        return compact('room', 'session', 'mhs', 'dos');
    }

    private function createBaseSqliteSchema(): void
    {
        Schema::create('users', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('email')->unique();
            $table->timestamp('email_verified_at')->nullable();
            $table->string('password');
            $table->string('role')->default('mahasiswa');
            $table->string('nomor_induk')->nullable();
            $table->rememberToken();
            $table->timestamps();
        });

        Schema::create('mahasiswa', function (Blueprint $table) {
            $table->id('id_mahasiswa');
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('NIM')->nullable();
            $table->string('nama_mahasiswa')->nullable();
            $table->string('prodi')->nullable();
            $table->timestamps();
        });

        Schema::create('dosen', function (Blueprint $table) {
            $table->id('id_dosen');
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('NIDN')->nullable();
            $table->string('nama_dosen')->nullable();
            $table->string('prodi')->nullable();
            $table->timestamps();
        });

        Schema::create('skripsi', function (Blueprint $table) {
            $table->id('id_skripsi');
            $table->unsignedBigInteger('id_mahasiswa');
            $table->string('judul')->nullable();
            $table->string('status_judul')->default('diajukan');
            $table->timestamps();
        });

        Schema::create('penugasan_pembimbing', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('skripsi_id');
            $table->string('tahap')->default('proposal');
            $table->unsignedTinyInteger('pembimbing_ke')->default(1);
            $table->unsignedBigInteger('dosen_id');
            $table->string('status_penugasan')->default('AKTIF');
            $table->date('tanggal_mulai');
            $table->timestamps();
        });

        Schema::create('bchat_rooms', function (Blueprint $table) {
            $table->id();
            $table->string('room_uuid', 36)->unique();
            $table->unsignedBigInteger('penugasan_pembimbing_id')->unique();
            $table->string('tahap')->default('proposal');
            $table->unsignedTinyInteger('pembimbing_ke')->default(1);
            $table->unsignedBigInteger('current_sequence')->default(0);
            $table->string('status')->default('ACTIVE');
            $table->unsignedBigInteger('current_epoch')->default(1);
            $table->string('group_id_hash', 64)->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_room_members', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->unsignedBigInteger('user_id');
            $table->string('role');
            $table->boolean('is_initiator')->default(false);
            $table->boolean('is_active')->default(true);
            $table->unsignedBigInteger('joined_at_epoch')->default(1);
            $table->timestamp('welcome_ack_at')->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_room_sessions', function (Blueprint $table) {
            $table->id();
            $table->string('session_uuid', 36)->unique();
            $table->unsignedBigInteger('room_id');
            $table->unsignedInteger('generation_number')->default(1);
            $table->string('status')->default('ACTIVE');
            $table->string('group_id_hash', 64)->nullable();
            $table->unsignedBigInteger('start_epoch')->default(1);
            $table->unsignedBigInteger('start_sequence')->default(1);
            $table->unsignedBigInteger('current_sequence')->default(0);
            $table->timestamp('activated_at')->nullable();
            $table->timestamp('archived_at')->nullable();
            $table->timestamps();
        });

        Schema::create('bchat_messages', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('room_id');
            $table->unsignedBigInteger('session_id')->nullable();
            $table->unsignedBigInteger('server_sequence');
            $table->string('message_uuid', 36);
            $table->unsignedBigInteger('sender_id');
            $table->unsignedBigInteger('epoch');
            $table->unsignedInteger('generation');
            $table->unsignedTinyInteger('content_type')->default(1);
            $table->binary('ciphertext_payload');
            $table->string('payload_hash_sha256', 64);
            $table->string('reply_to_message_uuid', 36)->nullable();
            $table->timestamp('edited_at')->nullable();
            $table->timestamp('deleted_at')->nullable();
            $table->timestamp('client_sent_at');
            $table->timestamps();
            $table->unique(['room_id', 'server_sequence']);
            $table->unique(['room_id', 'sender_id', 'message_uuid']);
        });

        Schema::create('bchat_upload_sessions', function (Blueprint $table) {
            $table->id();
            $table->string('session_uuid', 36)->unique();
            $table->unsignedBigInteger('room_id');
            $table->unsignedBigInteger('user_id');
            $table->unsignedBigInteger('total_bytes');
            $table->unsignedInteger('total_chunks');
            $table->string('status')->default('UPLOADING');
            $table->timestamp('expires_at');
            $table->timestamps();
        });

        Schema::create('bchat_attachments', function (Blueprint $table) {
            $table->id();
            $table->string('attachment_uuid', 36)->unique();
            $table->unsignedBigInteger('upload_session_id');
            $table->unsignedBigInteger('room_id');
            $table->unsignedBigInteger('session_id')->nullable();
            $table->unsignedBigInteger('message_id')->nullable();
            $table->unsignedBigInteger('plaintext_bytes');
            $table->unsignedBigInteger('ciphertext_bytes');
            $table->unsignedInteger('total_chunks');
            $table->string('file_hash_sha256', 64);
            $table->string('status')->default('PENDING_MESSAGE');
            $table->timestamps();
        });

        Schema::create('bchat_attachment_chunks', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('attachment_id');
            $table->unsignedInteger('chunk_index');
            $table->unsignedInteger('payload_length');
            $table->string('storage_path', 255);
            $table->string('storage_hash_sha256', 64);
            $table->timestamps();
            $table->unique(['attachment_id', 'chunk_index']);
        });
    }
}
