// Error response helper.
// Shape: { error: string, code: string, details?: array }
//
// Logging strategy:
//   >= 500  → always logged at WARN level (server/config problems, always worth seeing)
//   4xx     → logged at DEBUG level only (expected client errors, noisy in normal mode)

import { emit_log, log_debug } from './logger.js';

// Centralized error code definitions — use these instead of hardcoded strings.
const ERROR_CODES = {
  // Auth errors (401, 403)
  MISSING_TOKEN: 'MISSING_TOKEN',
  INVALID_TOKEN: 'INVALID_TOKEN',
  ACCESS_DENIED: 'ACCESS_DENIED',
  AUTH_NOT_CONFIGURED: 'AUTH_NOT_CONFIGURED',

  // Validation errors (400)
  INVALID_QUERY: 'INVALID_QUERY',
  INVALID_BODY: 'INVALID_BODY',
  INVALID_FILE: 'INVALID_FILE',
  INVALID_FILE_NAME: 'INVALID_FILE_NAME',
  MISSING_FILE: 'MISSING_FILE',
  MISSING_BODY: 'MISSING_BODY',

  // Storage errors (400, 501, 503)
  UNSUPPORTED_STORAGE_TYPE: 'UNSUPPORTED_STORAGE_TYPE',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  STORAGE_NOT_CONFIGURED: 'STORAGE_NOT_CONFIGURED',
  MISSING_PROVIDER_CONFIG: 'MISSING_PROVIDER_CONFIG',
  UPLOAD_FAILED: 'UPLOAD_FAILED',

  // File errors (400, 404, 409, 413)
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  OBJECT_NOT_FOUND: 'OBJECT_NOT_FOUND',
  PUBLIC_FILE_NAME_AMBIGUOUS: 'PUBLIC_FILE_NAME_AMBIGUOUS',

  // Duplicate / replica errors (400, 409, 502)
  DUPLICATE_FAILED: 'DUPLICATE_FAILED',
  ORIGIN_OBJECT_MISSING: 'ORIGIN_OBJECT_MISSING',
  ALL_REPLICAS_FAILED: 'ALL_REPLICAS_FAILED',
  FILE_NAME_AMBIGUOUS_OWNER: 'FILE_NAME_AMBIGUOUS_OWNER',
  ORIGIN_NOT_READY: 'ORIGIN_NOT_READY',

  // System errors (403, 404, 429, 500, 503)
  DB_NOT_CONFIGURED: 'DB_NOT_CONFIGURED',
  ADAPTER_NOT_FOUND: 'ADAPTER_NOT_FOUND',
  ROUTE_NOT_FOUND: 'ROUTE_NOT_FOUND',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
  ORIGIN_NOT_ALLOWED: 'ORIGIN_NOT_ALLOWED',
};

function send_error(c, status_code, code, message, details, headers = {}) {
  // 5xx errors are always logged — they indicate server-side config or infra problems.
  if (status_code >= 500) {
    const config = c.get?.('config');
    emit_log(
      {
        requestId: c.get?.('requestId') ?? 'unknown',
        level: 'warn',
        event: 'error_response',
        status_code,
        code,
        message,
      },
      {
        log_level: 'warn',
        structured_logging_enabled: config?.structured_logging_enabled ?? true,
      }
    );
  } else {
    // 4xx — only in debug mode to avoid noise.
    log_debug(c, 'error_response', { status_code, code, message });
  }

  const body = { error: message, code };

  if (details !== undefined)
    body.details = details;

  const response = c.json(body, status_code);
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }
  return response;
}

export { send_error, ERROR_CODES };
