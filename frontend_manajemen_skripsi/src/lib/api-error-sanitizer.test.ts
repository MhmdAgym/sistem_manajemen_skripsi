import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GENERIC_SERVER_ERROR_MESSAGE,
  sanitizePublicApiErrorMessage,
} from './api-error-sanitizer';
import { extractAxiosErrorMessage } from '../components/pembimbing/penggantian-pembimbing-types';

describe('api-error-sanitizer & penggantian pembimbing error extraction', () => {
  it('masks SQLSTATE 42S02 missing table message even when httpStatus < 500 or missing', () => {
    const rawSql =
      "SQLSTATE[42S02]: Base table or view not found: 1146 Table 'manajemen_skripsi.permohonan_penggantian_pembimbing' doesn't exist (Connection: mysql, Host: 127.0.0.1, Port: 3306, Database: manajemen_skripsi, SQL: select * from `permohonan_penggantian_pembimbing` order by `id` desc)";

    assert.equal(sanitizePublicApiErrorMessage(rawSql, 0), GENERIC_SERVER_ERROR_MESSAGE);

    const extracted = extractAxiosErrorMessage(
      { response: { status: 500, data: { message: rawSql } } },
      'Gagal memuat daftar permohonan penggantian pembimbing.'
    );
    assert.equal(extracted, GENERIC_SERVER_ERROR_MESSAGE);
    assert.equal(extracted.includes('SQLSTATE'), false);
    assert.equal(extracted.includes('3306'), false);
  });

  it('always hides raw 5xx payloads behind generic server error message', () => {
    const extracted = extractAxiosErrorMessage(
      { response: { status: 500, data: { message: 'Internal failure on App\\Http\\Controllers\\Foo' } } },
      'Fallback gagal.'
    );
    assert.equal(extracted, GENERIC_SERVER_ERROR_MESSAGE);
  });

  it('preserves user-safe domain and validation messages on 4xx responses', () => {
    const domainError = extractAxiosErrorMessage(
      { response: { status: 409, data: { message: 'Permohonan penggantian pembimbing masih aktif.' } } },
      'Fallback gagal.'
    );
    assert.equal(domainError, 'Permohonan penggantian pembimbing masih aktif.');

    const validationError = extractAxiosErrorMessage(
      {
        response: {
          status: 422,
          data: {
            message: 'The given data was invalid.',
            errors: { alasan_mahasiswa: ['Alasan permohonan minimal 10 karakter.'] },
          },
        },
      },
      'Fallback gagal.'
    );
    assert.equal(validationError, 'Alasan permohonan minimal 10 karakter.');
  });
});

