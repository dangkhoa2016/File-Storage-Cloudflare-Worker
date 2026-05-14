// Request logger middleware. Emits structured JSON logs or plain-text lines.
// Debug logging is only active when LOG_LEVEL=debug (set in .dev.vars for local dev).

function generate_request_id() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID();

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function get_log_fn(level) {
  switch (level) {
    case 'debug': return console.debug;
    case 'warn': return console.warn;
    case 'error': return console.error;
    default: return console.info;
  }
}

function emit_log(fields, { log_level = 'info', structured_logging_enabled = true } = {}) {
  const log_fn = get_log_fn(log_level);

  if (structured_logging_enabled) {
    log_fn(JSON.stringify(fields));
  } else {
    const { requestId, method, url, statusCode, durationMs, event } = fields;
    const parts = [`[${requestId}]`, method, url];
    if (event) parts.push(`(${event})`);
    if (statusCode !== undefined) parts.push(`→ ${statusCode}`);
    if (durationMs !== undefined) parts.push(`${durationMs}ms`);
    log_fn(parts.join(' '));
  }
}

// Debug-only log helper. No-op unless LOG_LEVEL=debug.
// Usage: log_debug(c, 'auth.missing_token', { header: 'none' })
function log_debug(c, event, fields = {}) {
  const config = c.get?.('config');
  if (!config || config.log_level !== 'debug')
    return;

  emit_log(
    {
      requestId: c.get('requestId') ?? 'unknown',
      level: 'debug',
      event,
      ...fields,
    },
    { log_level: 'debug', structured_logging_enabled: config.structured_logging_enabled }
  );
}

// Warning log helper. Always emits (not gated by LOG_LEVEL).
// Usage: log_warn(c, 'storage.config_load_failed', { owner_id, error })
function log_warn(c, event, fields = {}) {
  const config = c.get?.('config');
  emit_log(
    {
      requestId: c.get('requestId') ?? 'unknown',
      level: 'warn',
      event,
      ...fields,
    },
    { log_level: 'warn', structured_logging_enabled: config?.structured_logging_enabled ?? true }
  );
}

// Error log helper. Always emits (not gated by LOG_LEVEL).
// Usage: log_error(c, 'storage.upload_failed', { file_id, error })
function log_error(c, event, fields = {}) {
  const config = c.get?.('config');
  emit_log(
    {
      requestId: c.get('requestId') ?? 'unknown',
      level: 'error',
      event,
      ...fields,
    },
    { log_level: 'error', structured_logging_enabled: config?.structured_logging_enabled ?? true }
  );
}

async function logger_middleware(c, next) {
  const request_id = generate_request_id();
  const start_ms = Date.now();
  const method = c.req.method;
  const url = c.req.path;
  const config = c.get('config');
  const log_opts = {
    log_level: config?.log_level ?? 'info',
    structured_logging_enabled: config?.structured_logging_enabled ?? true
  };

  c.set('requestId', request_id);
  c.header('X-Request-Id', request_id);

  // Debug: dump incoming headers (masked sensitive values)
  if (config?.log_level === 'debug') {
    const headers = {};
    for (const [k, v] of c.req.raw.headers.entries()) {
      const lower = k.toLowerCase();
      if (lower === 'authorization')
        headers[k] = v ? `${v.slice(0, 14)}…[masked]` : '(empty)';
      else if (lower.includes('secret') || lower.includes('key'))
        headers[k] = '…[masked]';
      else
        headers[k] = v;
    }
    emit_log({ requestId: request_id, method, url, event: 'request_headers', headers }, log_opts);
  }

  emit_log({ requestId: request_id, method, url, event: 'request_received' }, log_opts);

  await next();

  const duration_ms = Date.now() - start_ms;
  const status_code = c.res.status;
  emit_log({ requestId: request_id, method, url, statusCode: status_code, durationMs: duration_ms, event: 'request_completed' }, log_opts);
}

export { logger_middleware, emit_log, generate_request_id, log_debug, log_warn, log_error };
