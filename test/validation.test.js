import test from 'node:test';
import assert from 'node:assert/strict';
import { build_app } from '../src/index.js';

const TEST_STORAGE_SETTINGS_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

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
    this.files = new Map();
    this.users = new Map();
    this.user_storage_settings = new Map();
    this.sequence = 0;
  }

  prepare(sql) {
    return new FakeD1Statement(this, sql);
  }

  seed_user({ id, name, token, status = 'active' }) {
    const created = this.next_timestamp();
    this.users.set(id, {
      id,
      name,
      token,
      status,
      created_at: created.stamp,
      updated_at: created.stamp,
    });
  }

  next_timestamp() {
    this.sequence += 1;
    return { stamp: new Date(Date.UTC(2026, 0, 1, 0, 0, this.sequence)).toISOString().replace('T', ' ').slice(0, 19), index: this.sequence };
  }

  async run(sql, params) {
    if (sql.startsWith('INSERT INTO files')) {
      const [
        id, name, size, mime_type, extension,
        storage_type, access_level, owner_id, checksum,
        origin_file_id = null, replica_group_id = null, is_replica = 0,
      ] = params;
      const created = this.next_timestamp();
      this.files.set(id, {
        id, name, size, mime_type, extension, status: 'pending', storage_type, access_level, owner_id, checksum,
        external_id: null, created_at: created.stamp, updated_at: created.stamp, deleted_at: null,
        origin_file_id, replica_group_id: replica_group_id ?? id, is_replica,
        _created_index: created.index,
      });
      return { success: true };
    }

    if (sql.startsWith('UPDATE files SET status = ?, external_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')) {
      const [status, external_id, id] = params;
      const file = this.files.get(id);
      file.status = status;
      file.external_id = external_id;
      file.updated_at = this.next_timestamp().stamp;
      return { success: true };
    }

    if (sql.startsWith('UPDATE files SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')) {
      const [status, id] = params;
      const file = this.files.get(id);
      file.status = status;
      file.updated_at = this.next_timestamp().stamp;
      return { success: true };
    }

    if (sql.startsWith("UPDATE files SET status = 'deleted', deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?")) {
      const [id] = params;
      const file = this.files.get(id);
      const deleted_at = this.next_timestamp().stamp;
      file.status = 'deleted';
      file.deleted_at = deleted_at;
      file.updated_at = deleted_at;
      return { success: true };
    }

    if (sql.startsWith('DELETE FROM files WHERE id = ?')) {
      const [id] = params;
      this.files.delete(id);
      return { success: true };
    }

    if (sql.startsWith('INSERT INTO user_storage_settings')) {
      const [user_id, storage_type, config_json] = params;
      const stamp = this.next_timestamp().stamp;
      const key = `${user_id}:${storage_type}`;
      const existing = this.user_storage_settings.get(key);
      this.user_storage_settings.set(key, {
        user_id, storage_type, config_json, created_at: existing?.created_at ?? stamp, updated_at: stamp,
      });
      return { success: true };
    }

    if (sql.startsWith('SELECT * FROM files WHERE replica_group_id = ?')) {
      const [group_id] = params;
      const results = [...this.files.values()]
        .filter((file) => file.replica_group_id === group_id && file.status === 'ready' && file.deleted_at === null)
        .sort((left, right) => left._created_index - right._created_index)
        .map((file) => ({ ...file }));
      return { results };
    }

    if (sql.startsWith('SELECT * FROM files WHERE owner_id = ? AND name = ?')) {
      const [owner_id, name, limit] = params;
      const results = [...this.files.values()]
        .filter((file) => file.owner_id === owner_id && file.name === name && file.deleted_at === null)
        .sort((left, right) => right._created_index - left._created_index)
        .slice(0, limit)
        .map((file) => ({ ...file }));
      return { results };
    }

    if (sql.startsWith('SELECT name FROM files WHERE owner_id = ? AND name LIKE ?')) {
      const [owner_id, pattern, limit] = params;
      const prefix = pattern.endsWith('%') ? pattern.slice(0, -1) : pattern;
      const results = [...this.files.values()]
        .filter((file) => file.owner_id === owner_id && file.name.startsWith(prefix) && file.deleted_at === null)
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, limit)
        .map((file) => ({ name: file.name }));
      return { results };
    }

    throw new Error(`Unsupported run SQL in test fake: ${sql}`);
  }

  async first(sql, params) {
    if (sql === "SELECT id, name, status FROM users WHERE token = ? AND status = 'active' LIMIT 1") {
      const [token] = params;
      const user = [...this.users.values()].find((entry) => entry.token === token && entry.status === 'active');
      if (!user) return null;
      return { id: user.id, name: user.name, status: user.status };
    }

    if (sql === 'SELECT * FROM files WHERE id = ? AND deleted_at IS NULL') {
      const [id] = params;
      const file = this.files.get(id);
      return file && file.deleted_at === null ? { ...file } : null;
    }

    if (sql === 'SELECT * FROM files WHERE id = ?') {
      const [id] = params;
      return clone_file(this.files.get(id));
    }

    if (sql === 'SELECT config_json FROM user_storage_settings WHERE user_id = ? AND storage_type = ? LIMIT 1') {
      const [user_id, storage_type] = params;
      const row = this.user_storage_settings.get(`${user_id}:${storage_type}`);
      return row ? { config_json: row.config_json } : null;
    }

    throw new Error(`Unsupported first SQL in test fake: ${sql}`);
  }

  async all(sql, params) {
    if (sql === 'SELECT * FROM files WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ? OFFSET ?') {
      const [owner_id, limit, offset] = params;
      const results = [...this.files.values()]
        .filter((file) => file.owner_id === owner_id && file.deleted_at === null)
        .sort((left, right) => right._created_index - left._created_index)
        .slice(offset, offset + limit)
        .map((file) => ({ ...file }));
      return { results };
    }

    throw new Error(`Unsupported all SQL in test fake: ${sql}`);
  }
}

class FakeR2Bucket {
  constructor() {
    this.objects = new Map();
  }

  async put(key, stream, options = {}) {
    const body = stream ? await new Response(stream).text() : '';
    this.objects.set(key, { body, options });
  }

  async get(key) {
    const object = this.objects.get(key);
    if (!object) return null;
    return { body: new Response(object.body).body, size: object.body.length, supports_range: true };
  }

  async delete(key) {
    this.objects.delete(key);
  }
}

function clone_file(file) {
  if (!file) return null;
  const public_file = { ...file };
  delete public_file._created_index;
  return { ...public_file };
}

function build_test_env(database) {
  return {
    FILE_DB: database,
    FILE_BUCKET: new FakeR2Bucket(),
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
    STORAGE_SETTINGS_MASTER_KEY: TEST_STORAGE_SETTINGS_MASTER_KEY,
  };
}

// ─── Query Parameter Validation Tests ────────────────────────────────────────

test('POST /files rejects invalid access_level query param', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const response = await app.fetch(
    new Request('http://local.test/files?access_level=invalid', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'test.txt',
      },
      body: 'test',
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_QUERY');
  assert.ok(Array.isArray(payload.details));
});

test('POST /files defaults access_level to private when not provided', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'test.txt',
      },
      body: 'test',
    }),
    env
  );

  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.data.access_level, 'private');
});

test('POST /files accepts valid access_level values', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  for (const level of ['public', 'private']) {
    const response = await app.fetch(
      new Request(`http://local.test/files?access_level=${level}`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer token-test',
          'content-type': 'text/plain',
          'x-filename': `test-${level}.txt`,
        },
        body: 'test',
      }),
      env
    );

    assert.equal(response.status, 201);
    const payload = await response.json();
    assert.equal(payload.data.access_level, level);
  }
});

test('GET /files validates limit query param', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  // Invalid: negative number
  const response_neg = await app.fetch(
    new Request('http://local.test/files?limit=-1', {
      method: 'GET',
      headers: { authorization: 'Bearer token-test' },
    }),
    env
  );
  assert.equal(response_neg.status, 400);
  const payload_neg = await response_neg.json();
  assert.equal(payload_neg.code, 'INVALID_QUERY');

  // Invalid: exceeds max (100)
  const response_max = await app.fetch(
    new Request('http://local.test/files?limit=101', {
      method: 'GET',
      headers: { authorization: 'Bearer token-test' },
    }),
    env
  );
  assert.equal(response_max.status, 400);

  // Invalid: non-numeric
  const response_nan = await app.fetch(
    new Request('http://local.test/files?limit=abc', {
      method: 'GET',
      headers: { authorization: 'Bearer token-test' },
    }),
    env
  );
  assert.equal(response_nan.status, 400);

  // Valid: within range
  const response_ok = await app.fetch(
    new Request('http://local.test/files?limit=10', {
      method: 'GET',
      headers: { authorization: 'Bearer token-test' },
    }),
    env
  );
  assert.equal(response_ok.status, 200);
  const payload_ok = await response_ok.json();
  assert.equal(payload_ok.limit, 10);
});

test('GET /files validates offset query param', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  // Invalid: negative offset
  const response = await app.fetch(
    new Request('http://local.test/files?offset=-5', {
      method: 'GET',
      headers: { authorization: 'Bearer token-test' },
    }),
    env
  );
  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_QUERY');

  // Valid: zero offset (default)
  const response_ok = await app.fetch(
    new Request('http://local.test/files', {
      method: 'GET',
      headers: { authorization: 'Bearer token-test' },
    }),
    env
  );
  assert.equal(response_ok.status, 200);
  const payload_ok = await response_ok.json();
  assert.equal(payload_ok.offset, 0);
  assert.equal(payload_ok.limit, 50);
});

test('GET /files defaults limit to 50 and offset to 0', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'GET',
      headers: { authorization: 'Bearer token-test' },
    }),
    env
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.limit, 50);
  assert.equal(payload.offset, 0);
});

// ─── Header Validation Tests (Octet-Stream) ─────────────────────────────────

test('POST /files validates x-filename header length', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  // Filename exceeding 255 characters
  const long_name = 'a'.repeat(256);
  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': long_name,
      },
      body: 'test',
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_BODY');
});

test('POST /files validates x-storage-type header length', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const long_type = 'x'.repeat(65);
  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'test.txt',
        'x-storage-type': long_type,
      },
      body: 'test',
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_BODY');
});

test('POST /files validates x-checksum header length', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const long_checksum = 'h'.repeat(129);
  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'test.txt',
        'x-checksum': long_checksum,
      },
      body: 'test',
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_BODY');
});

// ─── Multipart Form Validation Tests ────────────────────────────────────────

test('POST /files validates multipart form checksum length', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const long_checksum = 'h'.repeat(129);
  const form_data = new FormData();
  form_data.append('file', new Blob(['test content']), 'test.txt');
  form_data.append('checksum', long_checksum);

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-test' },
      body: form_data,
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_BODY');
});

test('POST /files validates multipart form storage_type length', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const long_type = 'x'.repeat(65);
  const form_data = new FormData();
  form_data.append('file', new Blob(['test content']), 'test.txt');
  form_data.append('storage_type', long_type);

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-test' },
      body: form_data,
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_BODY');
});

test('POST /files accepts valid multipart form with checksum', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const form_data = new FormData();
  form_data.append('file', new Blob(['test content']), 'test.txt');
  form_data.append('checksum', 'sha256:abc123');

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-test' },
      body: form_data,
    }),
    env
  );

  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.data.checksum, 'sha256:abc123');
});

test('POST /files rejects non-File entry in file field', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const form_data = new FormData();
  form_data.append('file', 'not-a-file');

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-test' },
      body: form_data,
    }),
    env
  );

  // String entries are caught by the 'typeof file_entry === string' check → MISSING_FILE
  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'MISSING_FILE');
});

test('POST /files rejects missing file field in multipart', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const form_data = new FormData();
  form_data.append('other_field', 'value');

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-test' },
      body: form_data,
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'MISSING_FILE');
});

// ─── Combined Validation Tests ──────────────────────────────────────────────

test('POST /files validates both query and body together', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  // Valid query but invalid header
  const long_name = 'a'.repeat(256);
  const response = await app.fetch(
    new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': long_name,
      },
      body: 'test',
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_BODY');
});

test('validation error response includes details array', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database);

  const response = await app.fetch(
    new Request('http://local.test/files?access_level=bad&storage_type=' + 'x'.repeat(100), {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'test.txt',
      },
      body: 'test',
    }),
    env
  );

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.ok(Array.isArray(payload.details));
  assert.ok(payload.details.length > 0);
});
