import test from 'node:test';
import assert from 'node:assert/strict';
import { send_error, ERROR_CODES as EC } from '../src/lib/errors.js';

// ─── Fake Hono context ───────────────────────────────────────────────────────

function build_context(vars = {}) {
  return {
    get(key) {
      return vars[key] ?? null;
    },
    json(body, status) {
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
}

// ─── send_error response format tests ────────────────────────────────────────

test('send_error returns correct status code and body', () => {
  const c = build_context();
  const response = send_error(c, 404, EC.FILE_NOT_FOUND, 'File not found.');

  assert.equal(response.status, 404);
  return response.json().then((payload) => {
    assert.equal(payload.error, 'File not found.');
    assert.equal(payload.code, 'FILE_NOT_FOUND');
  });
});

test('send_error includes details array when provided', () => {
  const c = build_context();
  const response = send_error(
    c,
    400,
    EC.INVALID_QUERY,
    'Invalid query parameters.',
    ['limit must be >= 1', 'offset must be >= 0']
  );

  assert.equal(response.status, 400);
  return response.json().then((payload) => {
    assert.ok(Array.isArray(payload.details));
    assert.equal(payload.details.length, 2);
    assert.equal(payload.details[0], 'limit must be >= 1');
  });
});

test('send_error omits details when not provided', () => {
  const c = build_context();
  const response = send_error(c, 500, EC.INTERNAL_SERVER_ERROR, 'Something went wrong.');

  return response.json().then((payload) => {
    assert.equal(payload.details, undefined);
  });
});

test('send_error sets custom headers', () => {
  const c = build_context();
  const response = send_error(
    c,
    404,
    EC.FILE_NOT_FOUND,
    'Not found.',
    undefined,
    { 'X-Custom-Header': 'custom-value', 'CF-Cache-Status': 'MISS' }
  );

  assert.equal(response.headers.get('X-Custom-Header'), 'custom-value');
  assert.equal(response.headers.get('CF-Cache-Status'), 'MISS');
});

// ─── ERROR_CODES completeness tests ──────────────────────────────────────────

test('ERROR_CODES contains all auth error codes', () => {
  assert.equal(EC.MISSING_TOKEN, 'MISSING_TOKEN');
  assert.equal(EC.INVALID_TOKEN, 'INVALID_TOKEN');
  assert.equal(EC.ACCESS_DENIED, 'ACCESS_DENIED');
  assert.equal(EC.AUTH_NOT_CONFIGURED, 'AUTH_NOT_CONFIGURED');
});

test('ERROR_CODES contains all validation error codes', () => {
  assert.equal(EC.INVALID_QUERY, 'INVALID_QUERY');
  assert.equal(EC.INVALID_BODY, 'INVALID_BODY');
  assert.equal(EC.INVALID_FILE, 'INVALID_FILE');
  assert.equal(EC.INVALID_FILE_NAME, 'INVALID_FILE_NAME');
  assert.equal(EC.MISSING_FILE, 'MISSING_FILE');
  assert.equal(EC.MISSING_BODY, 'MISSING_BODY');
});

test('ERROR_CODES contains all storage error codes', () => {
  assert.equal(EC.UNSUPPORTED_STORAGE_TYPE, 'UNSUPPORTED_STORAGE_TYPE');
  assert.equal(EC.NOT_IMPLEMENTED, 'NOT_IMPLEMENTED');
  assert.equal(EC.STORAGE_NOT_CONFIGURED, 'STORAGE_NOT_CONFIGURED');
  assert.equal(EC.MISSING_PROVIDER_CONFIG, 'MISSING_PROVIDER_CONFIG');
  assert.equal(EC.UPLOAD_FAILED, 'UPLOAD_FAILED');
});

test('ERROR_CODES contains all file error codes', () => {
  assert.equal(EC.FILE_NOT_FOUND, 'FILE_NOT_FOUND');
  assert.equal(EC.FILE_TOO_LARGE, 'FILE_TOO_LARGE');
  assert.equal(EC.OBJECT_NOT_FOUND, 'OBJECT_NOT_FOUND');
  assert.equal(EC.PUBLIC_FILE_NAME_AMBIGUOUS, 'PUBLIC_FILE_NAME_AMBIGUOUS');
});

test('ERROR_CODES contains all system error codes', () => {
  assert.equal(EC.DB_NOT_CONFIGURED, 'DB_NOT_CONFIGURED');
  assert.equal(EC.ADAPTER_NOT_FOUND, 'ADAPTER_NOT_FOUND');
  assert.equal(EC.ROUTE_NOT_FOUND, 'ROUTE_NOT_FOUND');
  assert.equal(EC.INTERNAL_SERVER_ERROR, 'INTERNAL_SERVER_ERROR');
  assert.equal(EC.RATE_LIMIT_EXCEEDED, 'RATE_LIMIT_EXCEEDED');
  assert.equal(EC.ORIGIN_NOT_ALLOWED, 'ORIGIN_NOT_ALLOWED');
});

// ─── Error status code mapping tests ─────────────────────────────────────────

test('send_error with 401 status for auth errors', () => {
  const c = build_context();
  const response = send_error(c, 401, EC.MISSING_TOKEN, 'Token required.');
  assert.equal(response.status, 401);
});

test('send_error with 403 status for access denied', () => {
  const c = build_context();
  const response = send_error(c, 403, EC.ACCESS_DENIED, 'No permission.');
  assert.equal(response.status, 403);
});

test('send_error with 413 status for file too large', () => {
  const c = build_context();
  const response = send_error(c, 413, EC.FILE_TOO_LARGE, 'File too big.');
  assert.equal(response.status, 413);
});

test('send_error with 429 status for rate limit', () => {
  const c = build_context();
  const response = send_error(c, 429, EC.RATE_LIMIT_EXCEEDED, 'Too many requests.');
  assert.equal(response.status, 429);
});

test('send_error with 501 status for not implemented', () => {
  const c = build_context();
  const response = send_error(c, 501, EC.NOT_IMPLEMENTED, 'Not implemented.');
  assert.equal(response.status, 501);
});

test('send_error with 502 status for upload failed', () => {
  const c = build_context();
  const response = send_error(c, 502, EC.UPLOAD_FAILED, 'Upload failed.');
  assert.equal(response.status, 502);
});

test('send_error with 503 status for storage not configured', () => {
  const c = build_context();
  const response = send_error(c, 503, EC.STORAGE_NOT_CONFIGURED, 'Storage not configured.');
  assert.equal(response.status, 503);
});

// ─── 5xx error logging behavior tests ────────────────────────────────────────

test('send_error for 5xx logs a warn event', () => {
  const logged = [];
  const c = {
    get(key) {
      if (key === 'config') return { structured_logging_enabled: true };
      if (key === 'requestId') return 'test-req-id';
      return null;
    },
    json(body, status) {
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };

  // Override console.warn temporarily
  const original_warn = console.warn;
  console.warn = (msg) => logged.push(msg);

  try {
    send_error(c, 500, EC.INTERNAL_SERVER_ERROR, 'Server error.');
    assert.equal(logged.length, 1);
    const entry = JSON.parse(logged[0]);
    assert.equal(entry.level, 'warn');
    assert.equal(entry.event, 'error_response');
    assert.equal(entry.status_code, 500);
  } finally {
    console.warn = original_warn;
  }
});

test('send_error for 4xx does not emit warn log', () => {
  const logged = [];
  const c = {
    get(key) {
      if (key === 'config') return { structured_logging_enabled: false, log_level: 'info' };
      if (key === 'requestId') return 'test-req-id';
      return null;
    },
    json(body, status) {
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };

  const original_warn = console.warn;
  const original_info = console.info;
  console.warn = (msg) => logged.push({ level: 'warn', msg });
  console.info = (msg) => logged.push({ level: 'info', msg });

  try {
    send_error(c, 404, EC.FILE_NOT_FOUND, 'Not found.');
    // 4xx errors should NOT trigger warn logging
    const warn_entries = logged.filter((e) => e.level === 'warn');
    assert.equal(warn_entries.length, 0);
  } finally {
    console.warn = original_warn;
    console.info = original_info;
  }
});
