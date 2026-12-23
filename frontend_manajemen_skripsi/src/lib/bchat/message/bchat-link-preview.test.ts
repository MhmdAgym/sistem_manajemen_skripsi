import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFirstSafeUrl,
  sanitizeExternalUrl,
  splitTextIntoSegments,
} from './bchat-link-preview';

test('sanitizeExternalUrl blocks non-http schemes and private/loopback hosts', () => {
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeExternalUrl('http://localhost:8001/secret'), null);
  assert.equal(sanitizeExternalUrl('http://127.0.0.1/admin'), null);
  assert.equal(sanitizeExternalUrl('http://192.168.1.10/router'), null);
  assert.equal(sanitizeExternalUrl('https://169.254.169.254/latest/meta-data'), null);
  assert.equal(sanitizeExternalUrl('https://scholar.google.com/paper?id=1'), 'https://scholar.google.com/paper?id=1');
});

test('splitTextIntoSegments isolates safe external links cleanly', () => {
  const input = 'Lihat referensi https://unuha.ac.id/panduan dan jangan buka http://127.0.0.1/test ya.';
  const segs = splitTextIntoSegments(input);
  assert.equal(segs.some((s) => s.type === 'link' && s.value === 'https://unuha.ac.id/panduan'), true);
  assert.equal(segs.some((s) => s.type === 'link' && s.value.includes('127.0.0.1')), false);
  assert.equal(extractFirstSafeUrl(input), 'https://unuha.ac.id/panduan');
});

