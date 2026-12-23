import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module from 'node:module';

import type {
  BchatKeyPackageStatusData,
  BchatKeyPackageStatusQuery,
  BchatSuccessResponse,
} from '../api/bchat-api-types';
import type { BchatApiError as BchatApiErrorType } from '../api/bchat-api-client';
import type {
  BchatEncryptedEnvelope,
} from '../storage/bchat-storage-envelope';
import type {
  KeyPackagePublicationStatus,
  PendingKeyPackageRecord,
} from '../storage/bchat-idb-schema';
import type {
  PendingKeyPackageLocalReadinessResult,
} from '../storage/bchat-mls-persistence';
import type {
  DeviceKeyPackageReconciliationSummary,
  KeyPackageReconciliationStatus,
} from './bchat-keypackage-service';

interface MockAxiosGetCall {
  url: string;
  config?: {
    params?: Record<string, unknown>;
    headers?: Record<string, string>;
  };
}

let mockAxiosGetHandler: (
  url: string,
  config?: { params?: Record<string, unknown>; headers?: Record<string, string> }
) => Promise<{ data: unknown }> = async () => {
  throw new Error('mockAxiosGetHandler not initialized');
};

const mockAxiosCalls: MockAxiosGetCall[] = [];

function findCompiledFrontendRoot(): string {
  return path.resolve(__dirname, '../../../..');
}

function setupPathAliasAndAxiosMock(): {
  getKeyPackageStatus: (
    query: BchatKeyPackageStatusQuery
  ) => Promise<BchatSuccessResponse<BchatKeyPackageStatusData>>;
  BchatApiError: typeof BchatApiErrorType;
  verifyPendingKeyPackageLocalReadiness: (
    deviceUuid: string,
    keyPackageHash: string,
    options?: {
      record?: PendingKeyPackageRecord;
      decryptEnvelopeFn?: (
        envelope: BchatEncryptedEnvelope,
        aadCtx: any
      ) => Promise<Uint8Array>;
    }
  ) => Promise<PendingKeyPackageLocalReadinessResult>;
  classifyKeyPackageRecordState: (params: {
    privateKeyReady: boolean;
    localStatus: 'pending' | 'consumed' | null;
    localPublicationStatus: KeyPackagePublicationStatus | null;
    hasPublishedTimestamp?: boolean;
    localReadinessReason?: string;
    chunkVerified: boolean;
    serverMatch?: { key_package_hash: string; is_consumed: boolean; created_at: string | null };
  }) => { classification: KeyPackageReconciliationStatus; reason?: string };
  reconcileDeviceKeyPackages: (
    deviceUuid: string,
    options?: any
  ) => Promise<DeviceKeyPackageReconciliationSummary>;
  buildStorageAad: (ctx: any) => Uint8Array;
  privateKeyPackageEncoder: any;
  keyPackageEncoder: any;
  keyPackageDecoder: any;
  encodeTls: (enc: any, value: any) => Uint8Array;
  decodeTls: (dec: any, bytes: Uint8Array) => any;
} {
  const compiledRoot = findCompiledFrontendRoot();
  const realWorkspaceRoot = path.resolve(process.cwd());
  const modAny = Module as unknown as {
    _resolveFilename: (
      request: string,
      parent: unknown,
      isMain: boolean,
      options: unknown
    ) => string;
  };
  const originalResolve = modAny._resolveFilename;

  const mockAxiosId = path.join(compiledRoot, 'src', 'lib', 'axios.mock.js');

  modAny._resolveFilename = function (
    request: string,
    parent: unknown,
    isMain: boolean,
    options: unknown
  ): string {
    if (request === '@/lib/axios') {
      return mockAxiosId;
    }
    if (request.startsWith('@/')) {
      const targetRel = path.join('src', request.slice(2));
      const candidate = path.join(compiledRoot, targetRel);
      return originalResolve.call(this, candidate, parent, isMain, options);
    }
    if (request.includes('node_modules/ts-mls/')) {
      const idx = request.indexOf('node_modules/ts-mls/');
      const realModulePath = path.join(realWorkspaceRoot, request.slice(idx));
      return originalResolve.call(this, realModulePath, parent, isMain, options);
    }
    return originalResolve.call(this, request, parent, isMain, options);
  };

  require.cache[mockAxiosId] = {
    id: mockAxiosId,
    filename: mockAxiosId,
    loaded: true,
    exports: {
      __esModule: true,
      default: {
        get: async (
          url: string,
          config?: { params?: Record<string, unknown>; headers?: Record<string, string> }
        ) => {
          mockAxiosCalls.push({ url, config });
          return mockAxiosGetHandler(url, config);
        },
        post: async () => {
          throw new Error('Unexpected POST call during read-only Tahap B tests');
        },
      },
    },
  } as unknown as NodeModule;

  const apiClient = require('../api/bchat-api-client');
  const persistence = require('../storage/bchat-mls-persistence');
  const keyPkgService = require('./bchat-keypackage-service');
  const aad = require('../storage/bchat-storage-aad');
  const kpCodec = require(path.join(realWorkspaceRoot, 'node_modules/ts-mls/dist/src/keyPackage.js'));
  const tlsEncoder = require(path.join(realWorkspaceRoot, 'node_modules/ts-mls/dist/src/codec/tlsEncoder.js'));
  const tlsDecoder = require(path.join(realWorkspaceRoot, 'node_modules/ts-mls/dist/src/codec/tlsDecoder.js'));

  return {
    getKeyPackageStatus: apiClient.getKeyPackageStatus,
    BchatApiError: apiClient.BchatApiError,
    verifyPendingKeyPackageLocalReadiness: persistence.verifyPendingKeyPackageLocalReadiness,
    classifyKeyPackageRecordState: keyPkgService.classifyKeyPackageRecordState,
    reconcileDeviceKeyPackages: keyPkgService.reconcileDeviceKeyPackages,
    buildStorageAad: aad.buildStorageAad,
    privateKeyPackageEncoder: kpCodec.privateKeyPackageEncoder,
    keyPackageEncoder: kpCodec.keyPackageEncoder,
    keyPackageDecoder: kpCodec.keyPackageDecoder,
    encodeTls: tlsEncoder.encode,
    decodeTls: tlsDecoder.decode,
  };
}

function makeHash(seed: string): string {
  const buf = new Uint8Array(32);
  for (let i = 0; i < seed.length; i++) {
    buf[i % 32] = (buf[i % 32] + seed.charCodeAt(i) * (i + 1)) & 0xff;
  }
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function makeDummyPublicKeyPackageBytes(
  encodeTls: (enc: any, value: any) => Uint8Array,
  keyPackageEncoder: any,
  cipherSuite = 1,
  seed = 7
): Uint8Array {
  const dummy32 = new Uint8Array(32).fill(seed & 0xff);
  const dummy64 = new Uint8Array(64).fill((seed + 2) & 0xff);
  const minimalKeyPackage = {
    version: 1,
    cipherSuite,
    initKey: dummy32,
    leafNode: {
      hpkePublicKey: dummy32,
      signaturePublicKey: dummy32,
      credential: {
        credentialType: 1,
        identity: new TextEncoder().encode('test@unuha.ac.id'),
      },
      capabilities: {
        versions: [1],
        ciphersuites: [cipherSuite],
        extensions: [],
        proposals: [],
        credentials: [1],
      },
      leafNodeSource: 1,
      lifetime: {
        notBefore: BigInt(1000),
        notAfter: BigInt(9999999999),
      },
      extensions: [],
      signature: dummy64,
    },
    extensions: [],
    signature: dummy64,
  };
  return encodeTls(keyPackageEncoder, minimalKeyPackage);
}

describe('B-CHAT Tahap B — KeyPackage Status API Client, Local Proof & Reconciliation (Post-D1250-29A)', () => {
  const DEVICE_UUID = 'ee5b7367-1111-4444-8888-000000006f5e';
  let mods: ReturnType<typeof setupPathAliasAndAxiosMock>;

  before(() => {
    mods = setupPathAliasAndAxiosMock();
  });

  async function buildRealEncryptedFixture(opts?: {
    seed?: number;
    cipherSuite?: number;
    overrideHash?: string;
    omitPublicBytes?: boolean;
    overrideDeviceUuidOnRecord?: string;
    tamperPrivateBytes?: boolean;
    corruptCiphertext?: boolean;
    status?: 'pending' | 'consumed' | null;
    publicationStatus?: KeyPackagePublicationStatus;
    publishedAt?: number;
    dropEnvelope?: boolean;
  }): Promise<{
    record: PendingKeyPackageRecord;
    hash: string;
    decryptFn: (env: BchatEncryptedEnvelope, aadCtx: any) => Promise<Uint8Array>;
  }> {
    const publicBytes = makeDummyPublicKeyPackageBytes(
      mods.encodeTls,
      mods.keyPackageEncoder,
      opts?.cipherSuite ?? 1,
      opts?.seed ?? 7
    );
    const realHash = await sha256Hex(publicBytes);
    const targetHash = opts?.overrideHash ?? realHash;
    const keyId = `kek_${DEVICE_UUID}_v1_test`;

    const kek = await globalThis.crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    const plaintextBytes = opts?.tamperPrivateBytes
      ? new Uint8Array([0xff, 0x01, 0x02])
      : mods.encodeTls(mods.privateKeyPackageEncoder, {
          initPrivateKey: new Uint8Array(32).fill(11),
          hpkePrivateKey: new Uint8Array(32).fill(22),
          signaturePrivateKey: new Uint8Array(32).fill(33),
        });

    const aadBytes = mods.buildStorageAad({
      storageSchemaVersion: 1,
      serializerVersion: 1,
      storeName: 'pending_key_packages',
      recordType: 'private_key_package',
      deviceUuid: DEVICE_UUID,
      roomUuid: null,
      recordKey: [DEVICE_UUID, targetHash],
      keyId,
    });

    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ivCopy = new Uint8Array(iv);
    const aadCopy = new Uint8Array(aadBytes);
    const ptCopy = new Uint8Array(plaintextBytes);
    const ctBuf = await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: ivCopy.buffer, additionalData: aadCopy.buffer, tagLength: 128 },
      kek,
      ptCopy.buffer
    );
    const ciphertext = new Uint8Array(ctBuf);
    if (opts?.corruptCiphertext) {
      ciphertext[0] ^= 0xff;
    }

    const envelope: BchatEncryptedEnvelope = {
      storage_schema_version: 1,
      serializer_version: 1,
      key_id: keyId,
      iv,
      ciphertext,
      created_at: Date.now(),
    };

    const metadata: Record<string, unknown> = {
      publication_status: opts?.publicationStatus ?? 'local_only',
    };
    if (opts?.status !== null) {
      metadata.status = opts?.status ?? 'pending';
    }
    if (opts?.publishedAt !== undefined) {
      metadata.published_at = opts.publishedAt;
    }
    if (!opts?.dropEnvelope) {
      metadata.envelope = envelope;
    }

    const record: PendingKeyPackageRecord = {
      device_uuid: opts?.overrideDeviceUuidOnRecord ?? DEVICE_UUID,
      key_package_hash: targetHash,
      private_key_package_bytes: envelope.ciphertext,
      ...(opts?.omitPublicBytes ? {} : { public_key_package_bytes: publicBytes }),
      created_at: Date.now(),
      metadata: metadata as PendingKeyPackageRecord['metadata'],
    };

    const decryptFn = async (env: BchatEncryptedEnvelope, aadCtx: any): Promise<Uint8Array> => {
      const expectedAad = mods.buildStorageAad({
        ...aadCtx,
        keyId: env.key_id,
        storageSchemaVersion: env.storage_schema_version,
        serializerVersion: env.serializer_version,
      });
      const ivBuf = new Uint8Array(env.iv).buffer;
      const aadBuf = new Uint8Array(expectedAad).buffer;
      const ctBufLocal = new Uint8Array(env.ciphertext).buffer;
      const dec = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: ivBuf, additionalData: aadBuf, tagLength: 128 },
        kek,
        ctBufLocal
      );
      return new Uint8Array(dec);
    };

    return { record, hash: targetHash, decryptFn };
  }

  // =========================================================================
  // 1. UNIT TEST API CLIENT (getKeyPackageStatus)
  // =========================================================================

  describe('getKeyPackageStatus API client', () => {
    it('mengirim UUID kanonis, header X-Bchat-Device-Uuid, dan hashes[] terdeduplikasi', async () => {
      mockAxiosCalls.length = 0;
      const h1 = makeHash('kp-1');
      const h2 = makeHash('kp-2');

      mockAxiosGetHandler = async () => ({
        data: {
          status: 'success',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 2,
            active_count: 2,
            consumed_count: 0,
            matched_hashes: [
              { key_package_hash: h1, is_consumed: false, created_at: '2026-12-20T02:00:00+00:00' },
            ],
          },
        },
      });

      const res = await mods.getKeyPackageStatus({
        device_uuid: `  ${DEVICE_UUID.toUpperCase()}  `,
        hashes: [h1, h1, h2],
      });

      assert.equal(res.status, 'success');
      assert.equal(res.data.device_uuid, DEVICE_UUID);
      assert.equal(mockAxiosCalls.length, 1);
      assert.equal(mockAxiosCalls[0].url, '/api/bchat/key-packages/status');
      assert.deepEqual(mockAxiosCalls[0].config?.params, {
        device_uuid: DEVICE_UUID,
        hashes: [h1, h2],
      });
      assert.deepEqual(mockAxiosCalls[0].config?.headers, {
        'X-Bchat-Device-Uuid': DEVICE_UUID,
      });
    });

    it('menolak device_uuid tidak valid, hash tidak valid, dan >25 hash sebelum memanggil jaringan', async () => {
      mockAxiosCalls.length = 0;

      await assert.rejects(
        () => mods.getKeyPackageStatus({ device_uuid: 'invalid-uuid' }),
        (err: unknown) =>
          err instanceof mods.BchatApiError &&
          err.status === 422 &&
          err.errorCode === 'INVALID_DEVICE_UUID'
      );

      await assert.rejects(
        () =>
          mods.getKeyPackageStatus({
            device_uuid: DEVICE_UUID,
            hashes: [makeHash('ok').toUpperCase()],
          }),
        (err: unknown) =>
          err instanceof mods.BchatApiError &&
          err.status === 422 &&
          err.errorCode === 'INVALID_HASH_FORMAT'
      );

      const hashes26 = Array.from({ length: 26 }, (_, i) => makeHash(`overflow-${i}`));
      await assert.rejects(
        () =>
          mods.getKeyPackageStatus({
            device_uuid: DEVICE_UUID,
            hashes: hashes26,
          }),
        (err: unknown) =>
          err instanceof mods.BchatApiError &&
          err.status === 422 &&
          err.errorCode === 'HASH_COUNT_EXCEEDED'
      );

      assert.equal(mockAxiosCalls.length, 0);

      const hashes25 = Array.from({ length: 25 }, (_, i) => makeHash(`exact-${i}`));
      mockAxiosGetHandler = async () => ({
        data: {
          status: 'success',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 25,
            active_count: 25,
            consumed_count: 0,
            matched_hashes: [],
          },
        },
      });
      const ok25 = await mods.getKeyPackageStatus({ device_uuid: DEVICE_UUID, hashes: hashes25 });
      assert.equal(ok25.data.total_count, 25);
      assert.equal(mockAxiosCalls.length, 1);
    });

    it('memetakan HTTP 401, 403, 404, 422 (tanpa error_code), 429, 5xx, dan network error', async () => {
      const cases = [
        {
          name: '401',
          errObj: { response: { status: 401, data: { message: 'Unauthenticated.' } } },
          verify: (e: BchatApiErrorType) => e.status === 401 && e.errorCode === undefined,
        },
        {
          name: '403 DEVICE_NOT_TRUSTED',
          errObj: {
            response: {
              status: 403,
              data: { status: 'error', message: 'Belum trusted.', error_code: 'DEVICE_NOT_TRUSTED' },
            },
          },
          verify: (e: BchatApiErrorType) => e.status === 403 && e.errorCode === 'DEVICE_NOT_TRUSTED',
        },
        {
          name: '404 DEVICE_NOT_FOUND',
          errObj: {
            response: {
              status: 404,
              data: { status: 'error', message: 'Tidak ditemukan.', error_code: 'DEVICE_NOT_FOUND' },
            },
          },
          verify: (e: BchatApiErrorType) => e.status === 404 && e.errorCode === 'DEVICE_NOT_FOUND',
        },
        {
          name: '422 Laravel validation tanpa error_code',
          errObj: {
            response: {
              status: 422,
              data: {
                message: 'The device uuid field must be a valid UUID.',
                errors: { device_uuid: ['Format tidak valid.'] },
              },
            },
          },
          verify: (e: BchatApiErrorType) =>
            e.status === 422 &&
            e.errorCode === undefined &&
            Boolean(e.errors?.device_uuid?.length === 1),
        },
        {
          name: '429 with Retry-After',
          errObj: {
            response: {
              status: 429,
              headers: { 'Retry-After': '42' },
              data: { message: 'Too Many Attempts.' },
            },
          },
          verify: (e: BchatApiErrorType) => e.status === 429 && e.retryAfterSeconds === 42,
        },
        {
          name: '503',
          errObj: { response: { status: 503, data: { message: 'Service Unavailable' } } },
          verify: (e: BchatApiErrorType) => e.status === 503,
        },
        {
          name: 'network status 0',
          errObj: new Error('Network Error'),
          verify: (e: BchatApiErrorType) => e.status === 0,
        },
      ];

      for (const tc of cases) {
        mockAxiosGetHandler = async () => {
          throw tc.errObj;
        };
        await assert.rejects(
          () => mods.getKeyPackageStatus({ device_uuid: DEVICE_UUID }),
          (err: unknown) => err instanceof mods.BchatApiError && tc.verify(err),
          `Kasus gagal: ${tc.name}`
        );
      }
    });
  });

  // =========================================================================
  // 2. UNIT TEST HELPER KESIAPAN PRIVATE KEY LOKAL (F-01 & F-04)
  // =========================================================================

  describe('verifyPendingKeyPackageLocalReadiness', () => {
    it('memvalidasi record pending & consumed dengan envelope valid tanpa mutasi buffer record maupun leak', async () => {
      const fxPending = await buildRealEncryptedFixture({ status: 'pending' });
      const origCipherCopy = Array.from(fxPending.record.private_key_package_bytes);

      const resPending = await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, fxPending.hash, {
        record: fxPending.record,
        decryptEnvelopeFn: fxPending.decryptFn,
      });
      assert.deepEqual(resPending, { privateKeyReady: true, cryptoStatus: 'pending' });
      assert.deepEqual(Object.keys(resPending), ['privateKeyReady', 'cryptoStatus']);
      // Pastikan F-04 wipe tidak merusak buffer milik record asli
      assert.deepEqual(Array.from(fxPending.record.private_key_package_bytes), origCipherCopy);

      // Kasus #5: local consumed + envelope valid -> integritas private key tetap terverifikasi!
      const fxConsumed = await buildRealEncryptedFixture({ status: 'consumed' });
      const resConsumed = await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, fxConsumed.hash, {
        record: fxConsumed.record,
        decryptEnvelopeFn: fxConsumed.decryptFn,
      });
      assert.deepEqual(resConsumed, { privateKeyReady: true, cryptoStatus: 'consumed' });
    });

    it('menerima record valid ketika public_key_package_bytes opsional tidak tersedia', async () => {
      const fx = await buildRealEncryptedFixture({ omitPublicBytes: true });
      const res = await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, fx.hash, {
        record: fx.record,
        decryptEnvelopeFn: fx.decryptFn,
      });
      assert.deepEqual(res, { privateKeyReady: true, cryptoStatus: 'pending' });
    });

    it('menolak local consumed + envelope invalid, status null, device mismatch, dekripsi gagal, decode gagal, hash mismatch, ciphersuite mismatch', async () => {
      // Kasus #6: local consumed + envelope invalid
      const consumedNoEnv = await buildRealEncryptedFixture({ status: 'consumed', dropEnvelope: true });
      assert.deepEqual(
        await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, consumedNoEnv.hash, {
          record: consumedNoEnv.record,
          decryptEnvelopeFn: consumedNoEnv.decryptFn,
        }),
        { privateKeyReady: false, cryptoStatus: 'consumed', reason: 'INVALID_ENVELOPE' }
      );

      // Status null / invalid
      const nullStatus = await buildRealEncryptedFixture({ status: null });
      assert.deepEqual(
        await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, nullStatus.hash, {
          record: nullStatus.record,
          decryptEnvelopeFn: nullStatus.decryptFn,
        }),
        { privateKeyReady: false, cryptoStatus: null, reason: 'INVALID_RECORD_STATUS' }
      );

      // Device UUID mismatch
      const wrongDev = await buildRealEncryptedFixture({
        overrideDeviceUuidOnRecord: 'b47ea5d8-0000-4000-8000-000000001247',
      });
      assert.deepEqual(
        await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, wrongDev.hash, {
          record: wrongDev.record,
          decryptEnvelopeFn: wrongDev.decryptFn,
        }),
        { privateKeyReady: false, cryptoStatus: null, reason: 'DEVICE_UUID_MISMATCH' }
      );

      // Dekripsi gagal (corrupt ciphertext)
      const corruptCt = await buildRealEncryptedFixture({ corruptCiphertext: true });
      assert.deepEqual(
        await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, corruptCt.hash, {
          record: corruptCt.record,
          decryptEnvelopeFn: corruptCt.decryptFn,
        }),
        { privateKeyReady: false, cryptoStatus: 'pending', reason: 'DECRYPTION_FAILED' }
      );

      // Decoder gagal (plaintext corrupt)
      const badTls = await buildRealEncryptedFixture({ tamperPrivateBytes: true });
      assert.deepEqual(
        await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, badTls.hash, {
          record: badTls.record,
          decryptEnvelopeFn: badTls.decryptFn,
        }),
        { privateKeyReady: false, cryptoStatus: 'pending', reason: 'PRIVATE_KEY_DECODE_FAILED' }
      );

      // Public hash mismatch
      const wrongHash = await buildRealEncryptedFixture({ overrideHash: makeHash('wrong-hash') });
      assert.deepEqual(
        await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, wrongHash.hash, {
          record: wrongHash.record,
          decryptEnvelopeFn: wrongHash.decryptFn,
        }),
        { privateKeyReady: false, cryptoStatus: 'pending', reason: 'PUBLIC_KEY_HASH_MISMATCH' }
      );

      // Ciphersuite mismatch
      const wrongSuite = await buildRealEncryptedFixture({ cipherSuite: 2 });
      assert.deepEqual(
        await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, wrongSuite.hash, {
          record: wrongSuite.record,
          decryptEnvelopeFn: wrongSuite.decryptFn,
        }),
        { privateKeyReady: false, cryptoStatus: 'pending', reason: 'CIPHERSUITE_MISMATCH' }
      );
    });

    it('F-37A-03: melakukan zeroization buffer plaintext hasil dekripsi pada jalur sukses maupun PRIVATE_KEY_DECODE_FAILED tanpa memutasi ciphertext record', async () => {
      // Jalur sukses (pending)
      const fxOk = await buildRealEncryptedFixture({ status: 'pending' });
      const origCipherOk = Array.from(fxOk.record.private_key_package_bytes);
      const capturedOk: { buf?: Uint8Array } = {};
      let sawNonZeroBeforeReturnOk = false;

      const resOk = await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, fxOk.hash, {
        record: fxOk.record,
        decryptEnvelopeFn: async (env: BchatEncryptedEnvelope, aadCtx: any) => {
          const pt = await fxOk.decryptFn(env, aadCtx);
          sawNonZeroBeforeReturnOk = pt.some((b) => b !== 0);
          capturedOk.buf = pt;
          return pt;
        },
      });
      assert.deepEqual(resOk, { privateKeyReady: true, cryptoStatus: 'pending' });
      assert.equal(sawNonZeroBeforeReturnOk, true);
      assert.ok(capturedOk.buf instanceof Uint8Array && capturedOk.buf.byteLength > 0);
      assert.equal(capturedOk.buf.every((b) => b === 0), true);
      assert.deepEqual(Array.from(fxOk.record.private_key_package_bytes), origCipherOk);

      // Jalur gagal decode (PRIVATE_KEY_DECODE_FAILED tetap menjalankan finally wipe)
      const fxFail = await buildRealEncryptedFixture({ status: 'consumed', tamperPrivateBytes: true });
      const origCipherFail = Array.from(fxFail.record.private_key_package_bytes);
      const capturedFail: { buf?: Uint8Array } = {};
      let sawNonZeroBeforeReturnFail = false;

      const resFail = await mods.verifyPendingKeyPackageLocalReadiness(DEVICE_UUID, fxFail.hash, {
        record: fxFail.record,
        decryptEnvelopeFn: async (env: BchatEncryptedEnvelope, aadCtx: any) => {
          const pt = await fxFail.decryptFn(env, aadCtx);
          sawNonZeroBeforeReturnFail = pt.some((b) => b !== 0);
          capturedFail.buf = pt;
          return pt;
        },
      });
      assert.deepEqual(resFail, {
        privateKeyReady: false,
        cryptoStatus: 'consumed',
        reason: 'PRIVATE_KEY_DECODE_FAILED',
      });
      assert.equal(sawNonZeroBeforeReturnFail, true);
      assert.ok(capturedFail.buf instanceof Uint8Array && capturedFail.buf.byteLength > 0);
      assert.equal(capturedFail.buf.every((b) => b === 0), true);
      assert.deepEqual(Array.from(fxFail.record.private_key_package_bytes), origCipherFail);
    });
  });

  // =========================================================================
  // 3. UNIT TEST REKONSILIASI LENGKAP (A, B, C, D)
  // =========================================================================

  describe('reconcileDeviceKeyPackages — Klasifikasi, Validasi Server & Regresi', () => {
    it('A (#1-#6): memprioritaskan local_key_missing di atas server consumed & memverifikasi integritas consumed nyata', async () => {
      // Gunakan verifyPendingKeyPackageLocalReadiness NYATA (bukan mock privateKeyReady) + getKeyPackageStatus NYATA via mock Axios!
      const fxPublished = await buildRealEncryptedFixture({ seed: 11, status: 'pending', publicationStatus: 'published', publishedAt: 1700000000000 });
      const fxConsumedValid = await buildRealEncryptedFixture({ seed: 22, status: 'consumed', publicationStatus: 'published', publishedAt: 1700000000000 });
      const fxConsumedCorrupt = await buildRealEncryptedFixture({ seed: 33, status: 'consumed', publicationStatus: 'published', dropEnvelope: true });
      const fxServerConsumedLocalCorrupt = await buildRealEncryptedFixture({ seed: 44, status: 'pending', publicationStatus: 'published', corruptCiphertext: true });
      const fxServerPublishedLocalCorrupt = await buildRealEncryptedFixture({ seed: 55, status: 'pending', publicationStatus: 'published', tamperPrivateBytes: true });

      const allFixtures = [
        fxPublished,
        fxConsumedValid,
        fxConsumedCorrupt,
        fxServerConsumedLocalCorrupt,
        fxServerPublishedLocalCorrupt,
      ];
      const records = allFixtures.map((f) => f.record);
      const decryptMap = new Map(allFixtures.map((f) => [f.hash, f.decryptFn]));

      mockAxiosCalls.length = 0;
      mockAxiosGetHandler = async () => ({
        data: {
          status: 'success',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 5,
            active_count: 2,
            consumed_count: 3,
            matched_hashes: [
              { key_package_hash: fxPublished.hash, is_consumed: false, created_at: '2026-12-20T01:00:00+00:00' },
              { key_package_hash: fxConsumedValid.hash, is_consumed: true, created_at: '2026-12-20T01:00:00+00:00' },
              { key_package_hash: fxConsumedCorrupt.hash, is_consumed: true, created_at: '2026-12-20T01:00:00+00:00' },
              { key_package_hash: fxServerConsumedLocalCorrupt.hash, is_consumed: true, created_at: '2026-12-20T01:00:00+00:00' },
              { key_package_hash: fxServerPublishedLocalCorrupt.hash, is_consumed: false, created_at: '2026-12-20T01:00:00+00:00' },
            ],
          },
        },
      });

      const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => records,
        verifyLocalReadinessFn: async (devUuid: string, hash: string, rec: PendingKeyPackageRecord) =>
          mods.verifyPendingKeyPackageLocalReadiness(devUuid, hash, {
            record: rec,
            decryptEnvelopeFn: decryptMap.get(hash),
          }),
        fetchStatusFn: mods.getKeyPackageStatus,
      });

      const byHash = new Map(summary.items.map((it) => [it.keyPackageHash, it]));

      // #4: privateKeyReady true + server published + local pending -> published
      assert.equal(byHash.get(fxPublished.hash)?.classification, 'published');
      assert.equal(byHash.get(fxPublished.hash)?.privateKeyReady, true);

      // #2 & #5: local consumed + envelope valid -> privateKeyReady true & consumed
      assert.equal(byHash.get(fxConsumedValid.hash)?.classification, 'consumed');
      assert.equal(byHash.get(fxConsumedValid.hash)?.privateKeyReady, true);

      // #1 & #6: local consumed + envelope invalid -> local_key_missing (WALAU server is_consumed=true)
      assert.equal(byHash.get(fxConsumedCorrupt.hash)?.classification, 'local_key_missing');
      assert.equal(byHash.get(fxConsumedCorrupt.hash)?.privateKeyReady, false);

      // #1: privateKeyReady false (corrupt ciphertext) + server consumed -> local_key_missing!
      assert.equal(byHash.get(fxServerConsumedLocalCorrupt.hash)?.classification, 'local_key_missing');
      assert.equal(byHash.get(fxServerConsumedLocalCorrupt.hash)?.privateKeyReady, false);

      // #3: privateKeyReady false + server published -> local_key_missing
      assert.equal(byHash.get(fxServerPublishedLocalCorrupt.hash)?.classification, 'local_key_missing');
      assert.equal(summary.readyActiveCount, 1);
    });

    it('B (#7-#13): menolak seluruh varian respons server malformed tanpa menghasilkan missing', async () => {
      const h1 = makeHash('mal-1');
      const h2 = makeHash('mal-2');
      const records: PendingKeyPackageRecord[] = [
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: h1,
          private_key_package_bytes: new Uint8Array([1, 2]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: h2,
          private_key_package_bytes: new Uint8Array([1, 2]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
      ];

      const malformedPayloads: Array<{ name: string; data: unknown }> = [
        {
          name: '#7 matched_hashes: null',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 2,
            active_count: 2,
            consumed_count: 0,
            matched_hashes: null,
          },
        },
        {
          name: '#8 matched_hashes bukan array',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 2,
            active_count: 2,
            consumed_count: 0,
            matched_hashes: {},
          },
        },
        {
          name: '#9 device_uuid mismatch',
          data: {
            device_uuid: 'b47ea5d8-0000-4000-8000-000000001247',
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 0,
            active_count: 0,
            consumed_count: 0,
            matched_hashes: [],
          },
        },
        {
          name: '#10 is_consumed bukan boolean',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 1,
            active_count: 1,
            consumed_count: 0,
            matched_hashes: [{ key_package_hash: h1, is_consumed: 'false', created_at: null }],
          },
        },
        {
          name: '#11 hash malformed',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 1,
            active_count: 1,
            consumed_count: 0,
            matched_hashes: [{ key_package_hash: 'not-a-hex-hash', is_consumed: false, created_at: null }],
          },
        },
        {
          name: '#12 hash tidak diminta',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 1,
            active_count: 1,
            consumed_count: 0,
            matched_hashes: [{ key_package_hash: makeHash('unrequested'), is_consumed: false, created_at: null }],
          },
        },
        {
          name: '#13 duplicate hash ambigu',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 1,
            active_count: 1,
            consumed_count: 0,
            matched_hashes: [
              { key_package_hash: h1, is_consumed: false, created_at: null },
              { key_package_hash: h1, is_consumed: true, created_at: null },
            ],
          },
        },
      ];

      for (const tc of malformedPayloads) {
        const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
          listPendingFn: async () => records,
          verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
          fetchStatusFn: async () => ({ status: 'success', message: 'ok', data: tc.data as BchatKeyPackageStatusData }),
        });

        assert.equal(summary.serverReachable, false, `${tc.name} wajib serverReachable=false`);
        assert.equal(summary.error?.errorCode, 'MALFORMED_SERVER_RESPONSE', tc.name);
        assert.equal(summary.hasUnresolvedUnknown, true, tc.name);
        for (const item of summary.items) {
          assert.equal(item.classification, 'unknown', `${tc.name} tidak boleh menghasilkan missing`);
        }
      }
    });

    it('C (#14-#19): memisahkan local_only, status null, uploading, rejected, missing published, & konflik local consumed vs server pending', async () => {
      const hLocalOnlyAbsent = makeHash('loc-absent');
      const hLocalOnlyPresent = makeHash('loc-present');
      const hPublishedMissing = makeHash('pub-missing');
      const hNullStatus = makeHash('null-status');
      const hUploading = makeHash('uploading');
      const hRejected = makeHash('rejected');
      const hLocalConsumedServerActive = makeHash('conflict');

      const records: PendingKeyPackageRecord[] = [
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hLocalOnlyAbsent,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'local_only' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hLocalOnlyPresent,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'local_only' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hPublishedMissing,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hNullStatus,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { publication_status: 'published' } as PendingKeyPackageRecord['metadata'],
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hUploading,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'uploading' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hRejected,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'rejected' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hLocalConsumedServerActive,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'consumed', publication_status: 'published', published_at: 1700000000000 },
        },
      ];

      const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => records,
        verifyLocalReadinessFn: async (_dev: string, _hash: string, rec: PendingKeyPackageRecord) => ({
          privateKeyReady: true,
          cryptoStatus:
            rec.metadata?.status === 'pending' || rec.metadata?.status === 'consumed'
              ? rec.metadata.status
              : null,
        }),
        fetchStatusFn: async () => ({
          status: 'success',
          message: 'ok',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 3,
            active_count: 3,
            consumed_count: 0,
            matched_hashes: [
              { key_package_hash: hLocalOnlyPresent, is_consumed: false, created_at: '2026-12-20T01:00:00+00:00' },
              { key_package_hash: hNullStatus, is_consumed: false, created_at: '2026-12-20T01:00:00+00:00' },
              { key_package_hash: hLocalConsumedServerActive, is_consumed: false, created_at: '2026-12-20T01:00:00+00:00' },
            ],
          },
        }),
      });

      const byHash = new Map(summary.items.map((it) => [it.keyPackageHash, it]));

      // #14: local_only tanpa server match -> reason LOCAL_ONLY_NOT_PUBLISHED (bukan HASH_NOT_FOUND_ON_SERVER)
      assert.equal(byHash.get(hLocalOnlyAbsent)?.classification, 'missing');
      assert.equal(byHash.get(hLocalOnlyAbsent)?.reason, 'LOCAL_ONLY_NOT_PUBLISHED');
      assert.equal(summary.localOnlyPendingCount, 1);

      // published yg hilang -> HASH_NOT_FOUND_ON_SERVER
      assert.equal(byHash.get(hPublishedMissing)?.classification, 'missing');
      assert.equal(byHash.get(hPublishedMissing)?.reason, 'HASH_NOT_FOUND_ON_SERVER');

      // #15: local_only dengan server match aktif -> published
      assert.equal(byHash.get(hLocalOnlyPresent)?.classification, 'published');

      // #16: localStatus null -> unknown dengan INVALID_LOCAL_STATUS (bukan missing)
      assert.equal(byHash.get(hNullStatus)?.classification, 'unknown');
      assert.equal(byHash.get(hNullStatus)?.reason, 'INVALID_LOCAL_STATUS');

      // #17: uploading -> unknown
      assert.equal(byHash.get(hUploading)?.classification, 'unknown');

      // #18: rejected -> rejected
      assert.equal(byHash.get(hRejected)?.classification, 'rejected');

      // #19: local consumed + server active -> konflik unknown (tidak pernah jadi published)
      assert.equal(byHash.get(hLocalConsumedServerActive)?.classification, 'unknown');
      assert.equal(byHash.get(hLocalConsumedServerActive)?.reason, 'LOCAL_CONSUMED_SERVER_ACTIVE_CONFLICT');
      assert.equal(summary.hasUnresolvedUnknown, true);
    });

    it('D (#20-#24): batch 25+3, kegagalan batch 2 menjaga batch 1, zero records, zero POST, dan nol mutasi lokal', async () => {
      const records = Array.from({ length: 28 }, (_, i) => ({
        device_uuid: DEVICE_UUID,
        key_package_hash: makeHash(`reg-${i}`),
        private_key_package_bytes: new Uint8Array([1, 2, 3]),
        created_at: 1700000000000,
        metadata: { status: 'pending' as const, publication_status: 'published' as const, published_at: 1700000000000 },
      }));
      const beforeSnapshot = JSON.stringify(
        records.map((r) => ({ ...r, private_key_package_bytes: Array.from(r.private_key_package_bytes) }))
      );

      mockAxiosCalls.length = 0;
      let callCount = 0;
      mockAxiosGetHandler = async (_url, cfg) => {
        callCount += 1;
        const reqHashes = (cfg?.params?.hashes as string[]) ?? [];
        if (callCount === 2) {
          throw { response: { status: 503, data: { message: 'Unavailable' } } };
        }
        return {
          data: {
            status: 'success',
            data: {
              device_uuid: DEVICE_UUID,
              device_status: 'ACTIVE',
              is_trusted: true,
              total_count: 25,
              active_count: 25,
              consumed_count: 0,
              matched_hashes: reqHashes.map((h: string) => ({
                key_package_hash: h,
                is_consumed: false,
                created_at: '2026-12-20T01:00:00+00:00',
              })),
            },
          },
        };
      };

      const summary28 = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => records,
        verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
        fetchStatusFn: mods.getKeyPackageStatus,
      });

      assert.equal(mockAxiosCalls.length, 2);
      assert.equal((mockAxiosCalls[0].config?.params?.hashes as string[]).length, 25);
      assert.equal((mockAxiosCalls[1].config?.params?.hashes as string[]).length, 3);
      assert.equal(summary28.serverReachable, false);
      assert.equal(summary28.readyActiveCount, 25);
      assert.equal(summary28.items.length, 28);
      for (const item of summary28.items.slice(0, 25)) {
        assert.equal(item.classification, 'published');
      }
      for (const item of summary28.items.slice(25)) {
        assert.equal(item.classification, 'unknown');
      }

      const afterSnapshot = JSON.stringify(
        records.map((r) => ({ ...r, private_key_package_bytes: Array.from(r.private_key_package_bytes) }))
      );
      assert.equal(afterSnapshot, beforeSnapshot);

      // #22: Zero local records -> tidak mengirim parameter hashes
      mockAxiosCalls.length = 0;
      mockAxiosGetHandler = async () => ({
        data: {
          status: 'success',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 4,
            active_count: 2,
            consumed_count: 2,
            matched_hashes: [],
          },
        },
      });
      const summaryZero = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => [],
        fetchStatusFn: mods.getKeyPackageStatus,
      });
      assert.equal(mockAxiosCalls.length, 1);
      assert.deepEqual(mockAxiosCalls[0].config?.params, { device_uuid: DEVICE_UUID });
      assert.equal(summaryZero.readyActiveCount, 0);
      assert.equal(summaryZero.items.length, 0);
    });

    it('F-30A-01 (Aggregate Count): menerima count konsisten dan menolak inkonsisten, negatif, atau non-integer sebagai unknown', async () => {
      const hPublished = makeHash('f30a01-cnt-pub');
      const hConsumed = makeHash('f30a01-cnt-con');
      const hAbsent = makeHash('f30a01-cnt-abs');

      const records: PendingKeyPackageRecord[] = [
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hPublished,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hConsumed,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'consumed', publication_status: 'published', published_at: 1700000000000 },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hAbsent,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
      ];

      // 1. Count konsisten (total = active + consumed) diterima
      const validSummary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => records,
        verifyLocalReadinessFn: async (_d: string, _h: string, rec: PendingKeyPackageRecord) => ({
          privateKeyReady: true,
          cryptoStatus: rec.metadata?.status === 'consumed' ? 'consumed' : 'pending',
        }),
        fetchStatusFn: async () => ({
          status: 'success',
          message: 'ok',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 3,
            active_count: 2,
            consumed_count: 1,
            matched_hashes: [
              { key_package_hash: hPublished, is_consumed: false, created_at: '2026-12-20T01:00:00+00:00' },
              { key_package_hash: hConsumed, is_consumed: true, created_at: null },
            ],
          },
        }),
      });
      assert.equal(validSummary.serverReachable, true);
      assert.deepEqual(validSummary.serverCounts, { totalCount: 3, activeCount: 2, consumedCount: 1 });
      const validByHash = new Map(validSummary.items.map((it) => [it.keyPackageHash, it]));
      assert.equal(validByHash.get(hPublished)?.classification, 'published');
      assert.equal(validByHash.get(hConsumed)?.classification, 'consumed');
      assert.equal(validByHash.get(hAbsent)?.classification, 'missing');

      // 2-5. Total < sum, total > sum, negatif, dan non-integer ditolak fail-closed
      const invalidCountCases: Array<{ name: string; total_count: unknown; active_count: unknown; consumed_count: unknown }> = [
        { name: 'total_count < active + consumed', total_count: 2, active_count: 2, consumed_count: 1 },
        { name: 'total_count > active + consumed', total_count: 5, active_count: 2, consumed_count: 1 },
        { name: 'total_count negatif', total_count: -1, active_count: 0, consumed_count: 0 },
        { name: 'active_count negatif', total_count: 0, active_count: -1, consumed_count: 1 },
        { name: 'consumed_count negatif', total_count: 0, active_count: 1, consumed_count: -1 },
        { name: 'active_count non-integer', total_count: 2.5, active_count: 1.5, consumed_count: 1 },
        { name: 'total_count NaN', total_count: Number.NaN, active_count: 1, consumed_count: 0 },
      ];

      for (const tc of invalidCountCases) {
        const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
          listPendingFn: async () => records,
          verifyLocalReadinessFn: async (_d: string, _h: string, rec: PendingKeyPackageRecord) => ({
            privateKeyReady: true,
            cryptoStatus: rec.metadata?.status === 'consumed' ? 'consumed' : 'pending',
          }),
          fetchStatusFn: async () => ({
            status: 'success',
            message: 'ok',
            data: {
              device_uuid: DEVICE_UUID,
              device_status: 'ACTIVE',
              is_trusted: true,
              total_count: tc.total_count as number,
              active_count: tc.active_count as number,
              consumed_count: tc.consumed_count as number,
              matched_hashes: [
                { key_package_hash: hPublished, is_consumed: false, created_at: '2026-12-20T01:00:00+00:00' },
                { key_package_hash: hConsumed, is_consumed: true, created_at: null },
              ],
            },
          }),
        });

        assert.equal(summary.serverReachable, false, `${tc.name} wajib serverReachable=false`);
        assert.equal(summary.error?.errorCode, 'MALFORMED_SERVER_RESPONSE', tc.name);
        assert.equal(summary.hasUnresolvedUnknown, true, tc.name);
        assert.equal(summary.serverCounts, null, `${tc.name} tidak boleh mengisi serverCounts`);
        assert.equal(summary.readyActiveCount, 0, `${tc.name} tidak boleh menambah readyActiveCount`);
        for (const item of summary.items) {
          assert.equal(item.classification, 'unknown', `${tc.name} wajib memetakan seluruh item menjadi unknown`);
          assert.equal(item.serverMatched, false, `${tc.name} tidak boleh menandai serverMatched=true`);
        }
      }
    });

    it('F-30A-01 (created_at): menerima null & ISO-8601 valid apa adanya, serta menolak undefined, kosong, non-string, & invalid date sebagai unknown', async () => {
      const hTarget = makeHash('f30a01-ts-target');
      const hAbsent = makeHash('f30a01-ts-absent');

      const records: PendingKeyPackageRecord[] = [
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hTarget,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hAbsent,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
      ];

      const validCreatedAtValues: Array<{ name: string; value: string | null }> = [
        { name: 'null', value: null },
        { name: 'ISO-8601 offset +00:00 (Laravel)', value: '2026-12-20T01:00:00+00:00' },
        { name: 'ISO-8601 offset +07:00', value: '2026-12-20T08:00:00+07:00' },
        { name: 'ISO-8601 offset tanpa titik dua +0700', value: '2026-12-20T08:00:00+0700' },
        { name: 'ISO-8601 offset tanpa titik dua -0500', value: '2026-12-20T01:00:00-0500' },
        { name: 'ISO-8601 Z', value: '2026-12-20T01:00:00Z' },
        { name: 'ISO-8601 fractional seconds Z', value: '2026-12-20T01:00:00.123456Z' },
        { name: 'ISO-8601 fractional seconds + offset', value: '2026-12-20T08:00:00.987654+07:00' },
        { name: 'ISO-8601 tahun kabisat 29 Feb', value: '2024-02-29T12:00:00Z' },
      ];

      for (const tc of validCreatedAtValues) {
        const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
          listPendingFn: async () => records,
          verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
          fetchStatusFn: async () => ({
            status: 'success',
            message: 'ok',
            data: {
              device_uuid: DEVICE_UUID,
              device_status: 'ACTIVE',
              is_trusted: true,
              total_count: 1,
              active_count: 1,
              consumed_count: 0,
              matched_hashes: [{ key_package_hash: hTarget, is_consumed: false, created_at: tc.value }],
            },
          }),
        });

        assert.equal(summary.serverReachable, true, `${tc.name} harus diterima`);
        const byHash = new Map(summary.items.map((it) => [it.keyPackageHash, it]));
        assert.equal(byHash.get(hTarget)?.classification, 'published', tc.name);
        assert.equal(byHash.get(hTarget)?.serverCreatedAt, tc.value, `${tc.name} wajib dipertahankan apa adanya`);
        assert.equal(byHash.get(hAbsent)?.classification, 'missing', tc.name);
      }

      const invalidCreatedAtValues: Array<{ name: string; value: unknown; isConsumed?: boolean }> = [
        { name: 'undefined', value: undefined, isConsumed: false },
        { name: 'string kosong', value: '', isConsumed: false },
        { name: 'string whitespace', value: '   ', isConsumed: true },
        { name: 'angka', value: 1700000000, isConsumed: false },
        { name: 'boolean', value: true, isConsumed: false },
        { name: 'object', value: {}, isConsumed: true },
        { name: 'array', value: [], isConsumed: false },
        { name: 'tanpa timezone', value: '2026-12-20T01:00:00', isConsumed: false },
        { name: 'fractional tanpa timezone', value: '2026-12-20T01:00:00.123', isConsumed: false },
        { name: '30 Februari tidak valid', value: '2026-02-30T01:00:00Z', isConsumed: false },
        { name: '29 Februari bukan kabisat', value: '2025-02-29T01:00:00Z', isConsumed: false },
        { name: '31 April tidak valid', value: '2026-04-31T01:00:00Z', isConsumed: false },
        { name: 'tanggal nol tidak valid', value: '2026-12-00T01:00:00Z', isConsumed: false },
        { name: 'bulan 13 tidak valid', value: '2026-13-01T00:00:00Z', isConsumed: true },
        { name: 'bulan 00 tidak valid', value: '2026-00-01T00:00:00Z', isConsumed: false },
        { name: 'jam 24 tidak valid', value: '2026-12-20T24:00:00Z', isConsumed: false },
        { name: 'jam 25 tidak valid', value: '2026-12-20T25:00:00Z', isConsumed: false },
        { name: 'menit 60 tidak valid', value: '2026-12-20T01:60:00Z', isConsumed: false },
        { name: 'detik 60 tidak valid', value: '2026-12-20T01:00:60Z', isConsumed: false },
        { name: 'offset +25:00 di luar rentang', value: '2026-12-20T01:00:00+25:00', isConsumed: false },
        { name: 'offset +24:00 di luar rentang', value: '2026-12-20T01:00:00+24:00', isConsumed: false },
        { name: 'offset -24:00 di luar rentang', value: '2026-12-20T01:00:00-24:00', isConsumed: false },
        { name: 'offset menit +07:60 di luar rentang', value: '2026-12-20T01:00:00+07:60', isConsumed: false },
        { name: 'string tanggal invalid', value: 'not-a-date', isConsumed: false },
        { name: 'string numerik non-ISO', value: '12345', isConsumed: false },
        { name: 'trailing dot tanpa pecahan', value: '2026-12-20T01:00:00.Z', isConsumed: false },
        { name: 'tanggal dengan padding spasi', value: ' 2026-12-20T01:00:00Z ', isConsumed: false },
      ];

      for (const tc of invalidCreatedAtValues) {
        const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
          listPendingFn: async () => records,
          verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
          fetchStatusFn: async () => ({
            status: 'success',
            message: 'ok',
            data: {
              device_uuid: DEVICE_UUID,
              device_status: 'ACTIVE',
              is_trusted: true,
              total_count: 1,
              active_count: tc.isConsumed ? 0 : 1,
              consumed_count: tc.isConsumed ? 1 : 0,
              matched_hashes: [
                {
                  key_package_hash: hTarget,
                  is_consumed: Boolean(tc.isConsumed),
                  created_at: tc.value as string | null,
                },
              ],
            },
          }),
        });

        assert.equal(summary.serverReachable, false, `${tc.name} wajib gagal fail-closed`);
        assert.equal(summary.error?.errorCode, 'MALFORMED_SERVER_RESPONSE', tc.name);
        assert.equal(summary.hasUnresolvedUnknown, true, tc.name);
        assert.equal(summary.serverCounts, null, `${tc.name} tidak boleh mengisi serverCounts`);
        assert.equal(summary.readyActiveCount, 0, `${tc.name} tidak boleh dianggap published`);
        const byHash = new Map(summary.items.map((it) => [it.keyPackageHash, it]));
        assert.equal(byHash.get(hTarget)?.classification, 'unknown', `${tc.name} tidak boleh published/consumed`);
        assert.equal(byHash.get(hTarget)?.reason, 'SERVER_VERIFICATION_INCOMPLETE', tc.name);
        assert.equal(byHash.get(hAbsent)?.classification, 'unknown', `${tc.name} tidak boleh memicu missing`);
        assert.equal(byHash.get(hAbsent)?.reason, 'SERVER_VERIFICATION_INCOMPLETE', tc.name);
      }
    });

    it('F-32A-02 & F-32A-03 (Multi-batch A — HTTP/network): batch ke-2 gagal mempertahankan batch ke-1 namun menyembunyikan metadata parsial', async () => {
      const records = Array.from({ length: 28 }, (_, i) => ({
        device_uuid: DEVICE_UUID,
        key_package_hash: makeHash(`f32a-mb-http-${i}`),
        private_key_package_bytes: new Uint8Array([1, 2, 3]),
        created_at: 1700000000000,
        metadata: { status: 'pending' as const, publication_status: 'published' as const, published_at: 1700000000000 },
      }));

      let callCount = 0;
      const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => records,
        verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
        fetchStatusFn: async (query: BchatKeyPackageStatusQuery) => {
          callCount += 1;
          const reqHashes = query.hashes ?? [];
          if (callCount === 2) {
            throw new mods.BchatApiError('Service Unavailable', 503, 'SERVICE_UNAVAILABLE');
          }
          return {
            status: 'success',
            message: 'ok',
            data: {
              device_uuid: DEVICE_UUID,
              device_status: 'ACTIVE',
              is_trusted: true,
              total_count: 28,
              active_count: 28,
              consumed_count: 0,
              matched_hashes: reqHashes.map((h: string) => ({
                key_package_hash: h,
                is_consumed: false,
                created_at: '2026-12-20T01:00:00+00:00',
              })),
            },
          };
        },
      });

      assert.equal(callCount, 2);
      assert.equal(summary.serverReachable, false);
      assert.equal(summary.hasUnresolvedUnknown, true);
      assert.equal(summary.error?.status, 503);
      assert.equal(summary.error?.errorCode, 'SERVICE_UNAVAILABLE');
      assert.equal(summary.serverCounts, null);
      assert.equal(summary.serverDeviceStatus, null);
      assert.equal(summary.serverIsTrusted, null);
      assert.equal(summary.readyActiveCount, 25);
      assert.equal(summary.items.length, 28);
      for (const item of summary.items.slice(0, 25)) {
        assert.equal(item.classification, 'published');
        assert.equal(item.serverMatched, true);
      }
      for (const item of summary.items.slice(25)) {
        assert.equal(item.classification, 'unknown');
        assert.equal(item.reason, 'SERVER_VERIFICATION_INCOMPLETE');
        assert.equal(item.serverMatched, false);
      }
    });

    it('F-32A-02 & F-32A-03 (Multi-batch B — Aggregate Count): batch ke-2 gagal hanya karena count inkonsisten', async () => {
      const records = Array.from({ length: 28 }, (_, i) => ({
        device_uuid: DEVICE_UUID,
        key_package_hash: makeHash(`f32a-mb-cnt-${i}`),
        private_key_package_bytes: new Uint8Array([1, 2, 3]),
        created_at: 1700000000000,
        metadata: { status: 'pending' as const, publication_status: 'published' as const, published_at: 1700000000000 },
      }));

      let callCount = 0;
      const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => records,
        verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
        fetchStatusFn: async (query: BchatKeyPackageStatusQuery) => {
          callCount += 1;
          const reqHashes = query.hashes ?? [];
          if (callCount === 2) {
            return {
              status: 'success',
              message: 'ok',
              data: {
                device_uuid: DEVICE_UUID,
                device_status: 'ACTIVE',
                is_trusted: true,
                total_count: 99,
                active_count: 28,
                consumed_count: 0,
                matched_hashes: reqHashes.map((h: string) => ({
                  key_package_hash: h,
                  is_consumed: false,
                  created_at: '2026-12-20T01:00:00+00:00',
                })),
              },
            };
          }
          return {
            status: 'success',
            message: 'ok',
            data: {
              device_uuid: DEVICE_UUID,
              device_status: 'ACTIVE',
              is_trusted: true,
              total_count: 28,
              active_count: 28,
              consumed_count: 0,
              matched_hashes: reqHashes.map((h: string) => ({
                key_package_hash: h,
                is_consumed: false,
                created_at: '2026-12-20T01:00:00+00:00',
              })),
            },
          };
        },
      });

      assert.equal(callCount, 2);
      assert.equal(summary.serverReachable, false);
      assert.equal(summary.hasUnresolvedUnknown, true);
      assert.equal(summary.error?.errorCode, 'MALFORMED_SERVER_RESPONSE');
      assert.equal(summary.serverCounts, null);
      assert.equal(summary.serverDeviceStatus, null);
      assert.equal(summary.serverIsTrusted, null);
      assert.equal(summary.readyActiveCount, 25);
      assert.equal(summary.items.length, 28);
      for (const item of summary.items.slice(0, 25)) {
        assert.equal(item.classification, 'published');
      }
      for (const item of summary.items.slice(25)) {
        assert.equal(item.classification, 'unknown');
        assert.equal(item.reason, 'SERVER_VERIFICATION_INCOMPLETE');
        assert.equal(item.serverMatched, false);
      }
    });

    it('F-32A-02 & F-32A-03 (Multi-batch C — Timestamp Malformed): batch ke-2 gagal hanya karena created_at tidak valid', async () => {
      const records = Array.from({ length: 28 }, (_, i) => ({
        device_uuid: DEVICE_UUID,
        key_package_hash: makeHash(`f32a-mb-ts-${i}`),
        private_key_package_bytes: new Uint8Array([1, 2, 3]),
        created_at: 1700000000000,
        metadata: { status: 'pending' as const, publication_status: 'published' as const, published_at: 1700000000000 },
      }));

      let callCount = 0;
      const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => records,
        verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
        fetchStatusFn: async (query: BchatKeyPackageStatusQuery) => {
          callCount += 1;
          const reqHashes = query.hashes ?? [];
          if (callCount === 2) {
            return {
              status: 'success',
              message: 'ok',
              data: {
                device_uuid: DEVICE_UUID,
                device_status: 'ACTIVE',
                is_trusted: true,
                total_count: 28,
                active_count: 28,
                consumed_count: 0,
                matched_hashes: reqHashes.map((h: string) => ({
                  key_package_hash: h,
                  is_consumed: false,
                  created_at: '2026-02-30T01:00:00Z',
                })),
              },
            };
          }
          return {
            status: 'success',
            message: 'ok',
            data: {
              device_uuid: DEVICE_UUID,
              device_status: 'ACTIVE',
              is_trusted: true,
              total_count: 28,
              active_count: 28,
              consumed_count: 0,
              matched_hashes: reqHashes.map((h: string) => ({
                key_package_hash: h,
                is_consumed: false,
                created_at: '2026-12-20T01:00:00+00:00',
              })),
            },
          };
        },
      });

      assert.equal(callCount, 2);
      assert.equal(summary.serverReachable, false);
      assert.equal(summary.hasUnresolvedUnknown, true);
      assert.equal(summary.error?.errorCode, 'MALFORMED_SERVER_RESPONSE');
      assert.equal(summary.serverCounts, null);
      assert.equal(summary.serverDeviceStatus, null);
      assert.equal(summary.serverIsTrusted, null);
      assert.equal(summary.readyActiveCount, 25);
      assert.equal(summary.items.length, 28);
      for (const item of summary.items.slice(0, 25)) {
        assert.equal(item.classification, 'published');
      }
      for (const item of summary.items.slice(25)) {
        assert.equal(item.classification, 'unknown');
        assert.equal(item.reason, 'SERVER_VERIFICATION_INCOMPLETE');
        assert.equal(item.serverMatched, false);
      }
    });

    async function runMultiBatchMetadataInconsistencyScenario(params: {
      seedPrefix: string;
      batch2DeviceStatus: string;
      batch2IsTrusted: boolean;
      batch2TotalCount: number;
      batch2ActiveCount: number;
      batch2ConsumedCount: number;
    }): Promise<void> {
      const records = Array.from({ length: 28 }, (_, i) => ({
        device_uuid: DEVICE_UUID,
        key_package_hash: makeHash(`${params.seedPrefix}-${i}`),
        private_key_package_bytes: new Uint8Array([1, 2, 3]),
        created_at: 1700000000000,
        metadata: { status: 'pending' as const, publication_status: 'published' as const, published_at: 1700000000000 },
      }));

      let callCount = 0;
      const summary = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => records,
        verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
        fetchStatusFn: async (query: BchatKeyPackageStatusQuery) => {
          callCount += 1;
          const reqHashes = query.hashes ?? [];
          if (callCount === 2) {
            return {
              status: 'success',
              message: 'ok',
              data: {
                device_uuid: DEVICE_UUID,
                device_status: params.batch2DeviceStatus,
                is_trusted: params.batch2IsTrusted,
                total_count: params.batch2TotalCount,
                active_count: params.batch2ActiveCount,
                consumed_count: params.batch2ConsumedCount,
                matched_hashes: reqHashes.map((h: string) => ({
                  key_package_hash: h,
                  is_consumed: false,
                  created_at: '2026-12-20T01:00:00+00:00',
                })),
              },
            };
          }
          return {
            status: 'success',
            message: 'ok',
            data: {
              device_uuid: DEVICE_UUID,
              device_status: 'ACTIVE',
              is_trusted: true,
              total_count: 28,
              active_count: 28,
              consumed_count: 0,
              matched_hashes: reqHashes.map((h: string) => ({
                key_package_hash: h,
                is_consumed: false,
                created_at: '2026-12-20T01:00:00+00:00',
              })),
            },
          };
        },
      });

      assert.equal(callCount, 2);
      assert.equal(summary.serverReachable, false);
      assert.equal(summary.hasUnresolvedUnknown, true);
      assert.equal(summary.serverDeviceStatus, null);
      assert.equal(summary.serverIsTrusted, null);
      assert.equal(summary.serverCounts, null);
      assert.equal(summary.error?.status, 502);
      assert.equal(summary.error?.errorCode, 'MALFORMED_SERVER_RESPONSE');
      assert.equal(summary.readyActiveCount, 25);
      assert.equal(summary.items.length, 28);

      for (const item of summary.items.slice(0, 25)) {
        assert.equal(item.classification, 'published');
        assert.equal(item.serverMatched, true);
      }
      for (const item of summary.items.slice(25)) {
        assert.equal(item.classification, 'unknown');
        assert.notEqual(item.classification, 'missing');
        assert.notEqual(item.classification, 'published');
        assert.notEqual(item.classification, 'consumed');
        assert.equal(item.reason, 'SERVER_VERIFICATION_INCOMPLETE');
        assert.equal(item.serverMatched, false);
      }
    }

    it('F-34A-02 (Multi-batch D1 — device_status berubah saja): ACTIVE vs REVOKED antar-batch ditolak fail-closed', async () => {
      await runMultiBatchMetadataInconsistencyScenario({
        seedPrefix: 'f34a02-d1',
        batch2DeviceStatus: 'REVOKED',
        batch2IsTrusted: true,
        batch2TotalCount: 28,
        batch2ActiveCount: 28,
        batch2ConsumedCount: 0,
      });
    });

    it('F-34A-02 (Multi-batch D2 — is_trusted berubah saja): true vs false antar-batch ditolak fail-closed', async () => {
      await runMultiBatchMetadataInconsistencyScenario({
        seedPrefix: 'f34a02-d2',
        batch2DeviceStatus: 'ACTIVE',
        batch2IsTrusted: false,
        batch2TotalCount: 28,
        batch2ActiveCount: 28,
        batch2ConsumedCount: 0,
      });
    });

    it('F-34A-02 (Multi-batch D3 — serverCounts berubah saja): total=active+consumed konsisten individual namun berbeda antar-batch ditolak fail-closed', async () => {
      await runMultiBatchMetadataInconsistencyScenario({
        seedPrefix: 'f34a02-d3',
        batch2DeviceStatus: 'ACTIVE',
        batch2IsTrusted: true,
        batch2TotalCount: 29,
        batch2ActiveCount: 27,
        batch2ConsumedCount: 2,
      });
    });

    it('F-37A-01 (Kasus A & B): LOCAL_CONSUMED_NOT_FOUND_ON_SERVER hanya muncul saat chunkVerified=true dan tetap SERVER_VERIFICATION_INCOMPLETE saat server gagal', async () => {
      const fxConsumed = await buildRealEncryptedFixture({
        seed: 91,
        status: 'consumed',
        publicationStatus: 'published',
        publishedAt: 1700000000000,
      });
      const origCipherCopy = Array.from(fxConsumed.record.private_key_package_bytes);

      // Kasus A: privateKeyReady=true, localStatus='consumed', absen di server, chunkVerified=true
      mockAxiosCalls.length = 0;
      mockAxiosGetHandler = async () => ({
        data: {
          status: 'success',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 0,
            active_count: 0,
            consumed_count: 0,
            matched_hashes: [],
          },
        },
      });

      const summaryVerified = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => [fxConsumed.record],
        verifyLocalReadinessFn: async (devUuid: string, hash: string, rec: PendingKeyPackageRecord) =>
          mods.verifyPendingKeyPackageLocalReadiness(devUuid, hash, {
            record: rec,
            decryptEnvelopeFn: fxConsumed.decryptFn,
          }),
        fetchStatusFn: mods.getKeyPackageStatus,
      });

      assert.equal(mockAxiosCalls.length, 1);
      assert.equal(summaryVerified.serverReachable, true);
      assert.equal(summaryVerified.hasUnresolvedUnknown, true);
      assert.equal(summaryVerified.readyActiveCount, 0);
      assert.equal(summaryVerified.items.length, 1);
      assert.equal(summaryVerified.items[0].keyPackageHash, fxConsumed.hash);
      assert.equal(summaryVerified.items[0].classification, 'unknown');
      assert.equal(summaryVerified.items[0].reason, 'LOCAL_CONSUMED_NOT_FOUND_ON_SERVER');
      assert.equal(summaryVerified.items[0].privateKeyReady, true);
      assert.equal(summaryVerified.items[0].localStatus, 'consumed');
      assert.equal(summaryVerified.items[0].serverMatched, false);
      assert.equal(fxConsumed.record.metadata?.status, 'consumed');
      assert.equal(fxConsumed.record.metadata?.publication_status, 'published');
      assert.deepEqual(Array.from(fxConsumed.record.private_key_package_bytes), origCipherCopy);

      // Kasus B: kondisi lokal identik namun verifikasi server gagal (HTTP 503 & malformed)
      const failurePayloads: Array<{ name: string; handler: () => Promise<{ data: unknown }> }> = [
        {
          name: 'HTTP 503',
          handler: async () => {
            throw { response: { status: 503, data: { message: 'Unavailable' } } };
          },
        },
        {
          name: 'Malformed response',
          handler: async () => ({
            data: {
              status: 'success',
              data: {
                device_uuid: DEVICE_UUID,
                device_status: 'ACTIVE',
                is_trusted: true,
                total_count: 5,
                active_count: 1,
                consumed_count: 0,
                matched_hashes: [],
              },
            },
          }),
        },
      ];

      for (const tc of failurePayloads) {
        mockAxiosGetHandler = tc.handler;
        const summaryUnverified = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
          listPendingFn: async () => [fxConsumed.record],
          verifyLocalReadinessFn: async (devUuid: string, hash: string, rec: PendingKeyPackageRecord) =>
            mods.verifyPendingKeyPackageLocalReadiness(devUuid, hash, {
              record: rec,
              decryptEnvelopeFn: fxConsumed.decryptFn,
            }),
          fetchStatusFn: mods.getKeyPackageStatus,
        });

        assert.equal(summaryUnverified.serverReachable, false, tc.name);
        assert.equal(summaryUnverified.hasUnresolvedUnknown, true, tc.name);
        assert.equal(summaryUnverified.items.length, 1, tc.name);
        assert.equal(summaryUnverified.items[0].classification, 'unknown', tc.name);
        assert.equal(summaryUnverified.items[0].reason, 'SERVER_VERIFICATION_INCOMPLETE', tc.name);
        assert.notEqual(summaryUnverified.items[0].reason, 'LOCAL_CONSUMED_NOT_FOUND_ON_SERVER', tc.name);
        assert.equal(summaryUnverified.items[0].serverMatched, false, tc.name);
      }
    });

    it('F-37A-02 (Kasus A & B): record lokal dengan hash invalid dilewati sebelum API call tanpa 422 dan tanpa mencemari record valid', async () => {
      const invalidHashRecords: PendingKeyPackageRecord[] = [
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: 'g'.repeat(64),
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: '',
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: '   ',
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: 'a'.repeat(63),
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: 'b'.repeat(65),
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: 12345 as unknown as string,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published' },
        },
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: null as unknown as string,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published' },
        },
      ];

      // Kasus A: semua record lokal invalid -> tidak mengirim parameter hashes, tidak memicu 422
      mockAxiosCalls.length = 0;
      mockAxiosGetHandler = async () => ({
        data: {
          status: 'success',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 1,
            active_count: 1,
            consumed_count: 0,
            matched_hashes: [],
          },
        },
      });

      const summaryAllInvalid = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => invalidHashRecords,
        verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
        fetchStatusFn: mods.getKeyPackageStatus,
      });

      assert.equal(mockAxiosCalls.length, 1);
      assert.deepEqual(mockAxiosCalls[0].config?.params, { device_uuid: DEVICE_UUID });
      assert.equal(summaryAllInvalid.serverReachable, true);
      assert.equal(summaryAllInvalid.error, undefined);
      assert.equal(summaryAllInvalid.hasUnresolvedUnknown, false);
      assert.equal(summaryAllInvalid.readyActiveCount, 0);
      assert.equal(summaryAllInvalid.items.length, 0);

      // Kasus B: record invalid bercampur dengan record valid
      const hValidPub = makeHash('f37a02-valid-pub');
      const hValidMissing = makeHash('f37a02-valid-missing');
      const mixedRecords: PendingKeyPackageRecord[] = [
        invalidHashRecords[0],
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hValidPub,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
        ...invalidHashRecords.slice(1),
        {
          device_uuid: DEVICE_UUID,
          key_package_hash: hValidMissing,
          private_key_package_bytes: new Uint8Array([1]),
          created_at: 1700000000000,
          metadata: { status: 'pending', publication_status: 'published', published_at: 1700000000000 },
        },
      ];

      mockAxiosCalls.length = 0;
      mockAxiosGetHandler = async () => ({
        data: {
          status: 'success',
          data: {
            device_uuid: DEVICE_UUID,
            device_status: 'ACTIVE',
            is_trusted: true,
            total_count: 1,
            active_count: 1,
            consumed_count: 0,
            matched_hashes: [
              { key_package_hash: hValidPub, is_consumed: false, created_at: '2026-12-20T01:00:00+00:00' },
            ],
          },
        },
      });

      const summaryMixed = await mods.reconcileDeviceKeyPackages(DEVICE_UUID, {
        listPendingFn: async () => mixedRecords,
        verifyLocalReadinessFn: async () => ({ privateKeyReady: true, cryptoStatus: 'pending' }),
        fetchStatusFn: mods.getKeyPackageStatus,
      });

      assert.equal(mockAxiosCalls.length, 1);
      assert.deepEqual(mockAxiosCalls[0].config?.params, {
        device_uuid: DEVICE_UUID,
        hashes: [hValidPub, hValidMissing],
      });
      assert.equal(summaryMixed.serverReachable, true);
      assert.equal(summaryMixed.error, undefined);
      assert.equal(summaryMixed.hasUnresolvedUnknown, false);
      assert.equal(summaryMixed.items.length, 2);
      assert.equal(summaryMixed.readyActiveCount, 1);

      const byHash = new Map(summaryMixed.items.map((it) => [it.keyPackageHash, it]));
      assert.equal(byHash.get(hValidPub)?.classification, 'published');
      assert.equal(byHash.get(hValidPub)?.serverMatched, true);
      assert.equal(byHash.get(hValidMissing)?.classification, 'missing');
      assert.equal(byHash.get(hValidMissing)?.reason, 'HASH_NOT_FOUND_ON_SERVER');
    });
  });
});
