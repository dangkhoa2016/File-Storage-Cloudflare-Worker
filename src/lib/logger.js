// Request logger middleware. Emits structured JSON logs or plain-text lines.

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

  emit_log({ requestId: request_id, method, url, event: 'request_received' }, log_opts);

  await next();

  const duration_ms = Date.now() - start_ms;
  const status_code = c.res.status;
  emit_log({ requestId: request_id, method, url, statusCode: status_code, durationMs: duration_ms, event: 'request_completed' }, log_opts);
}

export { logger_middleware, emit_log, generate_request_id };
