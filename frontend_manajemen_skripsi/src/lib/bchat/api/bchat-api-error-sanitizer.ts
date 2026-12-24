/**
 * B-CHAT E2EE — Public API Error Sanitizer
 *
 * Re-exports the shared public API error sanitizer while keeping B-CHAT's default fallback.
 */

import {
  GENERIC_SERVER_ERROR_MESSAGE,
  isSensitiveInternalErrorText,
  sanitizePublicApiErrorMessage as sanitizeSharedPublicApiErrorMessage,
} from '../../api-error-sanitizer';

export { GENERIC_SERVER_ERROR_MESSAGE, isSensitiveInternalErrorText };

export function sanitizePublicApiErrorMessage(
  rawMessage: unknown,
  httpStatus = 0,
  fallbackMessage = 'Terjadi kesalahan pada permintaan API B-CHAT.'
): string {
  return sanitizeSharedPublicApiErrorMessage(rawMessage, httpStatus, fallbackMessage);
}

