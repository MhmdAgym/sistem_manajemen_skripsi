import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GENERIC_SERVER_ERROR_MESSAGE,
  sanitizePublicApiErrorMessage,
  isSensitiveInternalErrorText,
} from './bchat-api-error-sanitizer';

describe('bchat-api-error-sanitizer', () => {
  it('masks raw Laravel/MySQL SQLSTATE error strings regardless of status code', () => {
    const leakedSql =
      "SQLSTATE[42S22]: Column not found: 1054 Unknown column 'device_label' in 'field list' (Connection: mysql, Host: 127.0.0.1, Port: 3306, Database: manajemen_skripsi, SQL: select `device_uuid`, `device_label` from `bchat_user_devices` where `user_id` = 5)";

    assert.equal(isSensitiveInternalErrorText(leakedSql), true);
    assert.equal(sanitizePublicApiErrorMessage(leakedSql, 0), GENERIC_SERVER_ERROR_MESSAGE);
    assert.equal(sanitizePublicApiErrorMessage(leakedSql, 400), GENERIC_SERVER_ERROR_MESSAGE);
  });

  it('always replaces HTTP 5xx messages with generic user-safe copy', () => {
    const sanitized = sanitizePublicApiErrorMessage('Internal Exception in App\\Services\\Foo.php', 500);
    assert.equal(sanitized, GENERIC_SERVER_ERROR_MESSAGE);
  });

  it('masks stack traces and PHP internal fatal errors', () => {
    const stackMsg =
      'Error in vendor/laravel/framework/src/Illuminate/Database/Connection.php Stack trace: #0 ...';
    assert.equal(sanitizePublicApiErrorMessage(stackMsg, 422), GENERIC_SERVER_ERROR_MESSAGE);
  });

  it('preserves normal domain validation and business messages on 4xx responses', () => {
    const domainMsg =
      'Pencabutan perangkat ditahan sementara karena terdapat transisi MLS Commit berstatus PENDING_ACKS.';
    assert.equal(sanitizePublicApiErrorMessage(domainMsg, 409), domainMsg);
    assert.equal(sanitizePublicApiErrorMessage('Format Room UUID tidak valid.', 422), 'Format Room UUID tidak valid.');
  });

  it('falls back cleanly when rawMessage is empty', () => {
    assert.equal(sanitizePublicApiErrorMessage('', 400), 'Terjadi kesalahan pada permintaan API B-CHAT.');
  });
});

