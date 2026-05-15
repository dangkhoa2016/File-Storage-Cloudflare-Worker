import test from 'node:test';
import assert from 'node:assert/strict';
import { cors_middleware } from '../src/lib/cors.js';
import { ERROR_CODES as EC } from '../src/lib/errors.js';

// ─── Fake Hono context builder ───────────────────────────────────────────────

function build_context({ method = 'GET', headers = {}, vars = {}, body = null, status = 200 } = {}) {
  const header_map = new Headers();
  for (const [k, v] of Object.entries(headers)) {
    header_map.set(k, v);
  }

  const set_headers = new Headers();
  let response_body = body;
  let response_status = status;

  return {
    req: {
      header(name) {
        return header_map.get(name);
      },
      method,
    },
    get(key) {
      return vars[key] ?? null;
    },
    set(key, value) {
      vars[key] = value;
    },
    header(name, value) {
      set_headers.set(name, value);
    },
    newResponse(body, init = {}) {
      response_body = body;
      response_status = init.status ?? 200;
      return new Response(body, { ...init, headers: init.headers ?? set_headers });
    },
    json(payload, st) {
      response_status = st;
      response_body = JSON.stringify(payload);
      return new Response(response_body, {
        status: response_status,
        headers: { 'Content-Type': 'application/json', ...set_headers },
      });
    },
    _set_headers: set_headers,
  };
}

// ─── Basic CORS behavior tests ───────────────────────────────────────────────

test('cors_middleware skips when no Origin header', async () => {
  const c = build_context({ method: 'GET' });
  let next_called = false;

  const response = await cors_middleware(c, async () => {
    next_called = true;
    return c.json({ ok: true }, 200);
  });

  assert.equal(next_called, true);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
});

test('cors_middleware allows any origin when no config is set', async () => {
  const c = build_context({
    method: 'GET',
    headers: { origin: 'https://example.com' },
  });
  let next_called = false;

  const response = await cors_middleware(c, async () => {
    next_called = true;
    return c.json({ ok: true }, 200);
  });

  assert.equal(next_called, true);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://example.com');
});

test('cors_middleware sets all required CORS headers on response', async () => {
  const c = build_context({
    method: 'POST',
    headers: { origin: 'https://app.example.com' },
  });

  const response = await cors_middleware(c, async () => {
    return c.json({ created: true }, 201);
  });

  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://app.example.com');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'GET, POST, DELETE, OPTIONS');
  assert.equal(response.headers.get('Access-Control-Allow-Headers'), 'Content-Type, Accept, Authorization, X-Requested-With, Cache-Control, Pragma, Priority');
  assert.equal(response.headers.get('Access-Control-Max-Age'), '86400');
  assert.equal(response.headers.get('Vary'), 'Origin');
});

// ─── Preflight (OPTIONS) tests ───────────────────────────────────────────────

test('cors_middleware handles OPTIONS preflight with 204', async () => {
  const c = build_context({
    method: 'OPTIONS',
    headers: { origin: 'https://frontend.example.com' },
  });

  let next_called = false;
  const response = await cors_middleware(c, async () => {
    next_called = true;
    return c.json({}, 200);
  });

  assert.equal(next_called, false);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://frontend.example.com');
  assert.equal(response.body, null);
});

// ─── Origin restriction tests ────────────────────────────────────────────────

test('cors_middleware rejects disallowed origin when config restricts origins', async () => {
  const config = {
    is_origin_allowed(origin) {
      return origin === 'https://allowed.com';
    },
  };

  const c = build_context({
    method: 'GET',
    headers: { origin: 'https://evil.com' },
    vars: { config },
  });

  const next = () => { throw new Error('next should not be called'); };
  const response = await cors_middleware(c, next);

  assert.equal(response.status, 403);
  const payload = await response.json();
  assert.equal(payload.code, EC.ORIGIN_NOT_ALLOWED);
});

test('cors_middleware allows origin when config permits it', async () => {
  const config = {
    is_origin_allowed(origin) {
      return origin === 'https://allowed.com';
    },
  };

  const c = build_context({
    method: 'GET',
    headers: { origin: 'https://allowed.com' },
    vars: { config },
  });

  const response = await cors_middleware(c, async () => {
    return c.json({ ok: true }, 200);
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://allowed.com');
});

// ─── CORS on error responses ────────────────────────────────────────────────

test('cors_middleware adds CORS headers to error responses', async () => {
  const c = build_context({
    method: 'POST',
    headers: { origin: 'https://example.com' },
  });

  const response = await cors_middleware(c, async () => {
    return c.json({ error: 'Something broke' }, 500);
  });

  assert.equal(response.status, 500);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://example.com');
});

// ─── Edge cases ──────────────────────────────────────────────────────────────

test('cors_middleware preserves response status from next()', async () => {
  const c = build_context({
    method: 'DELETE',
    headers: { origin: 'https://example.com' },
  });

  const response = await cors_middleware(c, async () => {
    return c.json({ deleted: true }, 200);
  });

  assert.equal(response.status, 200);
  assert.ok(response.headers.get('Access-Control-Allow-Origin'));
});

test('cors_middleware handles empty origin value', async () => {
  const c = build_context({
    method: 'GET',
    headers: { origin: '' },
  });

  let next_called = false;
  await cors_middleware(c, async () => {
    next_called = true;
  });

  // Empty origin is still a truthy header value — CORS middleware processes it
  assert.equal(next_called, true);
});
