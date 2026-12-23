import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeQrMatrix } from './bchat-qr-encoder';

test('encodeQrMatrix generates valid square finder-bordered QR matrix for pairing payload', () => {
  const payload = JSON.stringify({
    type: 'bchat_device_pairing',
    pairing_code: 'PAIR-7890',
    pairing_uuid: '11111111-1111-4111-8111-111111111111',
    target_device_uuid: '22222222-2222-4222-8222-222222222222',
  });

  const qr = encodeQrMatrix(payload);
  assert.ok(qr.version >= 4 && qr.version <= 10);
  assert.equal(qr.size, 17 + qr.version * 4);
  assert.equal(qr.modules.length, qr.size);
  assert.equal(qr.modules[0].length, qr.size);

  // Verify top-left 7x7 finder corners & dark center
  assert.equal(qr.modules[0][0], true);
  assert.equal(qr.modules[0][6], true);
  assert.equal(qr.modules[6][0], true);
  assert.equal(qr.modules[3][3], true);
  assert.equal(qr.modules[1][1], false);

  // Verify top-right & bottom-left finder corners
  assert.equal(qr.modules[0][qr.size - 1], true);
  assert.equal(qr.modules[qr.size - 1][0], true);
});

