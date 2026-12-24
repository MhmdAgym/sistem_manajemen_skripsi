/**
 * Public API Error Sanitizer
 *
 * Ensures raw database/SQL errors, connection parameters, schema names,
 * stack traces, or HTTP 5xx internal exception payloads never reach the user UI.
 */

export const GENERIC_SERVER_ERROR_MESSAGE =
  'Terjadi gangguan sementara pada layanan server. Silakan coba lagi beberapa saat lagi.';

const SENSITIVE_INTERNAL_ERROR_PATTERNS: RegExp[] = [
  /SQLSTATE\[/i,
  /PDOException/i,
  /QueryException/i,
  /Unknown column\b/i,
  /Base table or view not found/i,
  /syntax error or access violation/i,
  /\(Connection:\s*\w+,\s*Host:/i,
  /\(Connection:\s*[^)]*\bDatabase:/i,
  /\bSQL:\s*(select|insert|update|delete|alter|create|drop)\b/i,
  /vendor\/laravel\/framework/i,
  /vendor\\laravel\\framework/i,
  /Stack trace:/i,
  /UnhandledPromiseRejection/i,
  /Call to undefined (method|function)/i,
];

export function isSensitiveInternalErrorText(message: string): boolean {
  return SENSITIVE_INTERNAL_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export function sanitizePublicApiErrorMessage(
  rawMessage: unknown,
  httpStatus = 0,
  fallbackMessage = 'Terjadi kesalahan saat memproses permintaan.'
): string {
  const normalized = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  if (httpStatus >= 500) {
    return GENERIC_SERVER_ERROR_MESSAGE;
  }
  if (normalized && isSensitiveInternalErrorText(normalized)) {
    return GENERIC_SERVER_ERROR_MESSAGE;
  }
  return normalized || fallbackMessage;
}

