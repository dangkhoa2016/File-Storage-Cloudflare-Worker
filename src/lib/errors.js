// Error response helper.
// Shape: { error: string, code: string, details?: array }
//
// Logging strategy:
//   >= 500  → always logged at WARN level (server/config problems, always worth seeing)
//   4xx     → logged at DEBUG level only (expected client errors, noisy in normal mode)

import { emit_log, log_debug } from './logger.js';

function send_error(c, status_code, code, message, details) {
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

  return c.json(body, status_code);
}

export { send_error };
