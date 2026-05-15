import test from 'node:test';
import assert from 'node:assert/strict';
import { require_auth, optional_auth, extract_bearer_token } from '../src/lib/auth.js';
import { ERROR_CODES as EC } from '../src/lib/errors.js';

// ─── extract_bearer_token unit tests ─────────────────────────────────────────

test('extract_bearer_token returns token from valid Authorization header', () => {
  const token = extract_bearer_token('Bearer abc123');
  assert.equal(token, 'abc123');
});

test('extract_bearer_token returns null for missing header', () => {
  assert.equal(extract_bearer_token(null), null);
  assert.equal(extract_bearer_token(undefined), null);
  assert.equal(extract_bearer_token(''), null);
});

test('extract_bearer_token rejects non-Bearer schemes', () => {
  assert.equal(extract_bearer_token('Basic abc'), null);
  assert.equal(extract_bearer_token('Token abc'), null);
  assert.equal(extract_bearer_token('Bearer'), null);
});

test('extract_bearer_token rejects malformed headers', () => {
  assert.equal(extract_bearer_token('Bearer'), null);
  assert.equal(extract_bearer_token('Bearer token extra'), null);
});

// ─── Fake D1 database for auth tests ─────────────────────────────────────────

class FakeD1Statement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql.replace(/\s+/g, ' ').trim();
    this.params = [];
  }

  bind(...params) {
    this.params = params;
    return this;
  }

  async run() {
    return this.database.run(this.sql, this.params);
  }

  async first() {
    return this.database.first(this.sql, this.params);
  }

  async all() {
    return this.database.all(this.sql, this.params);
  }
}

class FakeD1Database {
  constructor() {
    this.users = new Map();
  }

  prepare(sql) {
    return new FakeD1Statement(this, sql);
  }

  seed_user({ id, name, token, status = 'active' }) {
    this.users.set(token, { id, name, token, status });
  }

  async run() {
    return { success: true };
  }

  async first(sql, params) {
    if (sql.includes("SELECT id, name, status FROM users WHERE token = ?")) {
      const [token] = params;
      const user = this.users.get(token);
      if (!user || user.status !== 'active') return null;
      return { id: user.id, name: user.name, status: user.status };
    }
    return null;
  }

  async all() {
    return { results: [] };
  }
}

// ─── Fake Hono context builder ───────────────────────────────────────────────

function build_context({ headers = {}, env = {}, vars = {} } = {}) {
  const header_map = new Headers();
  for (const [k, v] of Object.entries(headers)) {
    header_map.set(k, v);
  }

  const context_vars = { ...vars };
  return {
    env,
    req: {
      header(name) {
        return header_map.get(name);
      },
    },
    get(key) {
      return context_vars[key];
    },
    set(key, value) {
      context_vars[key] = value;
    },
    json(body, status) {
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    _vars: context_vars,
  };
}

// ─── require_auth tests ──────────────────────────────────────────────────────

test('require_auth rejects request without Authorization header', async () => {
  const c = build_context({});
  const next = () => { throw new Error('next should not be called'); };

  const response = await require_auth(c, next);
  assert.equal(response.status, 401);
  const payload = await response.json();
  assert.equal(payload.code, EC.MISSING_TOKEN);
});

test('require_auth rejects request with invalid Bearer token', async () => {
  const db = new FakeD1Database();
  db.seed_user({ id: 1, name: 'test', token: 'valid-token' });

  const c = build_context({
    headers: { authorization: 'Bearer wrong-token' },
    env: { FILE_DB: db },
  });
  const next = () => { throw new Error('next should not be called'); };

  const response = await require_auth(c, next);
  assert.equal(response.status, 401);
  const payload = await response.json();
  assert.equal(payload.code, EC.INVALID_TOKEN);
});

test('require_auth rejects disabled user', async () => {
  const db = new FakeD1Database();
  db.seed_user({ id: 2, name: 'disabled', token: 'disabled-token', status: 'disabled' });

  const c = build_context({
    headers: { authorization: 'Bearer disabled-token' },
    env: { FILE_DB: db },
  });
  const next = () => { throw new Error('next should not be called'); };

  const response = await require_auth(c, next);
  assert.equal(response.status, 401);
  const payload = await response.json();
  assert.equal(payload.code, EC.INVALID_TOKEN);
});

test('require_auth sets owner_id on valid token', async () => {
  const db = new FakeD1Database();
  db.seed_user({ id: 42, name: 'alice', token: 'token-alice' });

  const c = build_context({
    headers: { authorization: 'Bearer token-alice' },
    env: { FILE_DB: db },
  });

  let next_called = false;
  const next = async () => { next_called = true; };

  await require_auth(c, next);
  assert.equal(next_called, true);
  assert.equal(c._vars.owner_id, 42);
  assert.equal(c._vars.user.id, 42);
  assert.equal(c._vars.user.name, 'alice');
});

test('require_auth returns 503 when FILE_DB is missing', async () => {
  const c = build_context({
    headers: { authorization: 'Bearer any-token' },
    env: {},
  });
  const next = () => { throw new Error('next should not be called'); };

  const response = await require_auth(c, next);
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.code, EC.DB_NOT_CONFIGURED);
});

test('require_auth rejects Basic auth scheme', async () => {
  const c = build_context({
    headers: { authorization: 'Basic dXNlcjpwYXNz' },
  });
  const next = () => { throw new Error('next should not be called'); };

  const response = await require_auth(c, next);
  assert.equal(response.status, 401);
  const payload = await response.json();
  assert.equal(payload.code, EC.MISSING_TOKEN);
});

// ─── optional_auth tests ─────────────────────────────────────────────────────

test('optional_auth allows request without token', async () => {
  const db = new FakeD1Database();
  const c = build_context({ env: { FILE_DB: db } });

  let next_called = false;
  const next = async () => { next_called = true; };

  await optional_auth(c, next);
  assert.equal(next_called, true);
  assert.equal(c._vars.owner_id, undefined);
});

test('optional_auth populates owner_id when valid token is provided', async () => {
  const db = new FakeD1Database();
  db.seed_user({ id: 7, name: 'bob', token: 'token-bob' });

  const c = build_context({
    headers: { authorization: 'Bearer token-bob' },
    env: { FILE_DB: db },
  });

  let next_called = false;
  const next = async () => { next_called = true; };

  await optional_auth(c, next);
  assert.equal(next_called, true);
  assert.equal(c._vars.owner_id, 7);
  assert.equal(c._vars.user.name, 'bob');
});

test('optional_auth skips auth on invalid token (does not reject)', async () => {
  const db = new FakeD1Database();
  db.seed_user({ id: 1, name: 'test', token: 'valid-token' });

  const c = build_context({
    headers: { authorization: 'Bearer bad-token' },
    env: { FILE_DB: db },
  });

  let next_called = false;
  const next = async () => { next_called = true; };

  await optional_auth(c, next);
  assert.equal(next_called, true);
  assert.equal(c._vars.owner_id, undefined);
});

test('optional_auth returns 503 on DB error', async () => {
  const broken_db = {
    prepare() {
      throw new Error('DB broken');
    },
  };

  const c = build_context({
    headers: { authorization: 'Bearer some-token' },
    env: { FILE_DB: broken_db },
  });
  const next = () => { throw new Error('next should not be called'); };

  const response = await optional_auth(c, next);
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.code, EC.AUTH_NOT_CONFIGURED);
});
