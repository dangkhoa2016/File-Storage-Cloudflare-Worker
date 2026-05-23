import test from 'node:test';
import assert from 'node:assert/strict';
import { build_app } from '../src/index.js';
import {
  get_cached_public_file,
  cache_public_file,
  invalidate_cached_public_file,
  cache_key_for_name,
  DEFAULT_TTL_SECONDS,
} from '../src/lib/cache.js';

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
    if (sql.startsWith('SELECT * FROM files WHERE replica_group_id = ?')) {
      const [group_id] = params;
      const results = [...this.files.values()]
        .filter((file) => file.replica_group_id === group_id && file.status === 'ready' && file.deleted_at === null)
        .sort((left, right) => left._created_index - right._created_index)
        .map((file) => clone_file(file));
      return { results };
    }

    if (sql.includes('WHERE name = ?') && sql.includes("access_level = 'public'")) {
      const [name, limit] = params;
      const results = [...this.files.values()]
        .filter((file) => file.name === name && file.access_level === 'public' && file.status === 'ready' && file.deleted_at === null)
        .sort((a, b) => b._created_index - a._created_index)
        .slice(0, limit)
        .map((file) => clone_file(file));
      return { results };
    }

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

class FakeKVNamespace {
  constructor() {
    this.store = new Map();
  }

  async get(key, type) {
    const value = this.store.get(key);
    if (value === undefined) return null;
    if (type === 'json') return JSON.parse(value);
    return value;
  }

  async put(key, value, options) {
    this.store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  }

  async delete(key) {
    this.store.delete(key);
  }
}

function clone_file(file) {
  if (!file) return null;
  const public_file = { ...file };
  delete public_file._created_index;
  return { ...public_file };
}

function build_test_env(database, kv = null) {
  return {
    FILE_DB: database,
    FILE_BUCKET: new FakeR2Bucket(),
    FILE_KV: kv,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
    STORAGE_SETTINGS_MASTER_KEY: TEST_STORAGE_SETTINGS_MASTER_KEY,
  };
}

// ─── Cache Utility Tests ─────────────────────────────────────────────────────

test('cache_key_for_name generates correct key format', () => {
  const key = cache_key_for_name('test.txt');
  assert.equal(key, 'cache:public_file:test.txt');
});

test('get_cached_public_file returns null when KV is not provided', async () => {
  const result = await get_cached_public_file(null, 'test.txt');
  assert.equal(result, null);
});

test('get_cached_public_file returns null for missing key', async () => {
  const kv = new FakeKVNamespace();
  const result = await get_cached_public_file(kv, 'missing.txt');
  assert.equal(result, null);
});

test('cache_public_file stores and retrieves file metadata', async () => {
  const kv = new FakeKVNamespace();
  const file_row = { id: 'uuid-1', name: 'test.txt', access_level: 'public', status: 'ready' };

  await cache_public_file(kv, 'test.txt', file_row, 300);
  const cached = await get_cached_public_file(kv, 'test.txt');

  assert.deepEqual(cached, file_row);
});

test('cache_public_file does nothing when KV is not provided', async () => {
  await cache_public_file(null, 'test.txt', { id: '1' }, 300);
  // No error expected
});

test('invalidate_cached_public_file removes cached entry', async () => {
  const kv = new FakeKVNamespace();
  const file_row = { id: 'uuid-1', name: 'test.txt', access_level: 'public' };

  await cache_public_file(kv, 'test.txt', file_row, 300);
  assert.ok(await get_cached_public_file(kv, 'test.txt'));

  await invalidate_cached_public_file(kv, 'test.txt');
  assert.equal(await get_cached_public_file(kv, 'test.txt'), null);
});

test('invalidate_cached_public_file does nothing when KV is not provided', async () => {
  await invalidate_cached_public_file(null, 'test.txt');
  // No error expected
});

test('DEFAULT_TTL_SECONDS is 300', () => {
  assert.equal(DEFAULT_TTL_SECONDS, 300);
});

// ─── Integration Tests: Public File Caching ──────────────────────────────────

test('GET /files/:name returns CF-Cache-Status: MISS on first request', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const bucket = new FakeR2Bucket();
  const kv = new FakeKVNamespace();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: bucket,
    FILE_KV: kv,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
    STORAGE_SETTINGS_MASTER_KEY: TEST_STORAGE_SETTINGS_MASTER_KEY,
  };

  // Upload a public file first
  const upload_response = await app.fetch(
    new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'cached.txt',
      },
      body: 'test content',
    }),
    env
  );
  assert.equal(upload_response.status, 201);
  const upload_payload = await upload_response.json();
  const file_id = upload_payload.data.id;
  const external_id = upload_payload.data.external_id;

  // Seed the R2 bucket with the object
  bucket.objects.set(external_id, { body: 'test content', options: {} });

  // Request public file by name — should be a cache MISS
  const response = await app.fetch(
    new Request('http://local.test/files/cached.txt'),
    env
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('CF-Cache-Status'), 'MISS');
});

test('GET /files/:name returns CF-Cache-Status: HIT on second request', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const bucket = new FakeR2Bucket();
  const kv = new FakeKVNamespace();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: bucket,
    FILE_KV: kv,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
    STORAGE_SETTINGS_MASTER_KEY: TEST_STORAGE_SETTINGS_MASTER_KEY,
  };

  // Upload and prepare a public file
  const upload_response = await app.fetch(
    new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'hit-test.txt',
      },
      body: 'cache hit test',
    }),
    env
  );
  assert.equal(upload_response.status, 201);
  const upload_payload = await upload_response.json();
  const external_id = upload_payload.data.external_id;

  // Seed the R2 bucket with the object
  bucket.objects.set(external_id, { body: 'cache hit test', options: {} });

  // First request — MISS
  const first = await app.fetch(
    new Request('http://local.test/files/hit-test.txt'),
    env
  );
  assert.equal(first.headers.get('CF-Cache-Status'), 'MISS');

  // Second request — HIT (served from KV)
  const second = await app.fetch(
    new Request('http://local.test/files/hit-test.txt'),
    env
  );
  assert.equal(second.headers.get('CF-Cache-Status'), 'HIT');
});

test('DELETE /files/:id invalidates cached public file entry', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const bucket = new FakeR2Bucket();
  const kv = new FakeKVNamespace();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: bucket,
    FILE_KV: kv,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
    STORAGE_SETTINGS_MASTER_KEY: TEST_STORAGE_SETTINGS_MASTER_KEY,
  };

  // Upload and prepare a public file
  const upload_response = await app.fetch(
    new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'delete-me.txt',
      },
      body: 'will be deleted',
    }),
    env
  );
  assert.equal(upload_response.status, 201);
  const upload_payload = await upload_response.json();
  const file_id = upload_payload.data.id;
  const external_id = upload_payload.data.external_id;

  // Seed the R2 bucket with the object
  bucket.objects.set(external_id, { body: 'will be deleted', options: {} });

  // First request — MISS and cache is warmed
  const first = await app.fetch(
    new Request('http://local.test/files/delete-me.txt'),
    env
  );
  assert.equal(first.headers.get('CF-Cache-Status'), 'MISS');

  // Verify cache is populated
  const cached = await get_cached_public_file(kv, 'delete-me.txt');
  assert.ok(cached);

  // Delete the file
  const delete_response = await app.fetch(
    new Request(`http://local.test/files/${file_id}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer token-test' },
    }),
    env
  );
  assert.equal(delete_response.status, 200);

  // Cache should be invalidated after delete
  const after_delete = await get_cached_public_file(kv, 'delete-me.txt');
  assert.equal(after_delete, null);

  // Next request should be a MISS (or 404)
  const second = await app.fetch(
    new Request('http://local.test/files/delete-me.txt'),
    env
  );
  assert.equal(second.status, 404);
});

test('Public file upload invalidates any existing cache for the same name', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const kv = new FakeKVNamespace();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database, kv);

  // Pre-populate cache with a stale entry
  const stale_file = { id: 'old-uuid', name: 'overwrite.txt', access_level: 'public', status: 'ready', external_id: 'old-key' };
  await cache_public_file(kv, 'overwrite.txt', stale_file, 300);
  assert.ok(await get_cached_public_file(kv, 'overwrite.txt'));

  // Upload a new public file with the same name
  const upload_response = await app.fetch(
    new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'overwrite.txt',
      },
      body: 'new content',
    }),
    env
  );
  assert.equal(upload_response.status, 201);

  // Cache should be invalidated so the next lookup fetches fresh data
  const after_upload = await get_cached_public_file(kv, 'overwrite.txt');
  assert.equal(after_upload, null);
});

test('GET /files/:name returns CF-Cache-Status: BYPASS when KV is not configured', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const bucket = new FakeR2Bucket();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: bucket,
    FILE_KV: null,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
    STORAGE_SETTINGS_MASTER_KEY: TEST_STORAGE_SETTINGS_MASTER_KEY,
  };

  // Upload and prepare a public file
  const upload_response = await app.fetch(
    new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-test',
        'content-type': 'text/plain',
        'x-filename': 'no-kv.txt',
      },
      body: 'no kv test',
    }),
    env
  );
  assert.equal(upload_response.status, 201);
  const upload_payload = await upload_response.json();
  const external_id = upload_payload.data.external_id;

  // Seed the R2 bucket with the object
  bucket.objects.set(external_id, { body: 'no kv test', options: {} });

  // Request without KV — should bypass cache
  const response = await app.fetch(
    new Request('http://local.test/files/no-kv.txt'),
    env
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('CF-Cache-Status'), 'BYPASS');
});

test('GET /files/:name error responses include CF-Cache-Status header', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const kv = new FakeKVNamespace();
  database.seed_user({ id: 1, name: 'test-user', token: 'token-test' });
  const env = build_test_env(database, kv);

  // Request non-existent file — should include cache status on error (MISS since KV is present)
  const response = await app.fetch(
    new Request('http://local.test/files/nonexistent.txt'),
    env
  );
  assert.equal(response.status, 404);
  const cache_header = response.headers.get('CF-Cache-Status');
  assert.ok(cache_header, `Expected CF-Cache-Status header but got: ${cache_header}`);
  assert.ok(['MISS', 'BYPASS'].includes(cache_header), `Unexpected cache status: ${cache_header}`);
});
