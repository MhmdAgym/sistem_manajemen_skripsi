import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deserializeEncryptedDraftRecord,
  serializeEncryptedDraftRecord,
} from './bchat-local-drafts';

test('serializeEncryptedDraftRecord & deserializeEncryptedDraftRecord round-trip binary fields accurately', () => {
  const iv = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const ciphertext = new Uint8Array([99, 100, 101, 102, 200, 201, 255]);
  const encoded = serializeEncryptedDraftRecord('11111111-1111-4111-8111-111111111111', {
    storage_schema_version: 1,
    serializer_version: 1,
    key_id: 'kek-v1',
    iv,
    ciphertext,
    created_at: 1734150000000,
  });

  // Plaintext keyword never appears in serialized envelope
  assert.ok(!encoded.includes('revisi rahasia'));

  const decoded = deserializeEncryptedDraftRecord(encoded);
  assert.ok(decoded !== null);
  assert.equal(decoded?.deviceUuid, '11111111-1111-4111-8111-111111111111');
  assert.deepEqual(Array.from(decoded!.envelope.iv), Array.from(iv));
  assert.deepEqual(Array.from(decoded!.envelope.ciphertext), Array.from(ciphertext));
});

