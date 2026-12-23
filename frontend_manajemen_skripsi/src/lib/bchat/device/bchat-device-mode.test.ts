import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBchatStorageKeysToClear,
  getDeviceUsageMode,
} from './bchat-device-mode';

test('getDeviceUsageMode defaults safely to PRIVATE outside browser', () => {
  assert.equal(getDeviceUsageMode(), 'PRIVATE');
});

test('extractBchatStorageKeysToClear only selects B-CHAT storage keys', () => {
  const result = extractBchatStorageKeysToClear([
    'bchat_scroll_room_1',
    'unuha_bchat_local_drafts',
    'bchat:prefs',
    'unrelated_theme',
    'next_auth_state',
  ]);
  assert.deepEqual(result, [
    'bchat_scroll_room_1',
    'unuha_bchat_local_drafts',
    'bchat:prefs',
  ]);
});

