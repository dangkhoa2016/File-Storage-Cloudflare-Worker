import test from 'node:test';
import assert from 'node:assert/strict';
import { build_app } from '../src/index.js';

const TEST_STORAGE_SETTINGS_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// ─── Fake D1 database ────────────────────────────────────────────────────────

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
    this.users.set(id, { id, name, token, status, created_at: created.stamp, updated_at: created.stamp });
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
    if (sql.startsWith('SELECT * FROM files') && sql.includes("access_level = 'public'")) {
      const [name, limit] = params;
      const results = [...this.files.values()]
        .filter((file) => file.name === name && file.access_level === 'public' && file.status === 'ready' && file.deleted_at === null)
        .sort((left, right) => right._created_index - left._created_index)
        .slice(0, limit)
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

// ─── Upload tests ────────────────────────────────────────────────────────────

test('POST /files uploads a file with octet-stream and returns 201', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'uploader', token: 'token-uploader' });
  const env = build_test_env(database);

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-uploader',
        'content-type': 'text/plain',
        'x-filename': 'hello.txt',
        'content-length': '13',
      },
      body: 'Hello, World!',
    }),
    env
  );

  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.data.name, 'hello.txt');
  assert.equal(payload.data.size, 13);
  assert.equal(payload.data.mime_type, 'text/plain');
  assert.equal(payload.data.access_level, 'private');
  assert.equal(payload.data.owner_id, 1);
});

test('POST /files uploads with custom access_level', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'uploader', token: 'token-uploader' });
  const env = build_test_env(database);

  const response = await app.fetch(
    new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-uploader',
        'content-type': 'text/plain',
        'x-filename': 'public.txt',
      },
      body: 'public content',
    }),
    env
  );

  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.data.access_level, 'public');
});

test('POST /files uploads with multipart/form-data', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'uploader', token: 'token-uploader' });
  const env = build_test_env(database);

  const form_data = new FormData();
  form_data.append('file', new Blob(['multipart content'], { type: 'text/plain' }), 'multipart.txt');

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-uploader' },
      body: form_data,
    }),
    env
  );

  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.data.name, 'multipart.txt');
  assert.equal(payload.data.mime_type, 'text/plain');
});

// ─── List tests ──────────────────────────────────────────────────────────────

test('GET /files returns list of files for authenticated user', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = build_test_env(database);

  // Upload 2 files
  await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-user1', 'content-type': 'text/plain', 'x-filename': 'file1.txt' },
      body: 'file 1',
    }),
    env
  );
  await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-user1', 'content-type': 'text/plain', 'x-filename': 'file2.txt' },
      body: 'file 2',
    }),
    env
  );

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'GET',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.data.length, 2);
  assert.equal(payload.limit, 50);
  assert.equal(payload.offset, 0);
});

test('GET /files with pagination params', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = build_test_env(database);

  // Upload 3 files
  for (let i = 1; i <= 3; i++) {
    await app.fetch(
      new Request(`http://local.test/files`, {
        method: 'POST',
        headers: { authorization: 'Bearer token-user1', 'content-type': 'text/plain', 'x-filename': `file-${i}.txt` },
        body: `content ${i}`,
      }),
      env
    );
  }

  const response = await app.fetch(
    new Request('http://local.test/files?limit=2&offset=1', {
      method: 'GET',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.data.length, 2);
  assert.equal(payload.limit, 2);
  assert.equal(payload.offset, 1);
});

// ─── Metadata tests ──────────────────────────────────────────────────────────

test('GET /files/:id returns metadata for owned file', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = build_test_env(database);

  const upload_response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-user1', 'content-type': 'text/plain', 'x-filename': 'meta.txt' },
      body: 'metadata test',
    }),
    env
  );
  const upload_payload = await upload_response.json();
  const file_id = upload_payload.data.id;

  const response = await app.fetch(
    new Request(`http://local.test/files/${file_id}`, {
      method: 'GET',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.data.id, file_id);
  assert.equal(payload.data.name, 'meta.txt');
});

test('GET /files/:id returns 404 for non-existent file', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = build_test_env(database);

  const response = await app.fetch(
    new Request('http://local.test/files/00000000-0000-0000-0000-000000000000', {
      method: 'GET',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );

  assert.equal(response.status, 404);
  const payload = await response.json();
  assert.equal(payload.code, 'FILE_NOT_FOUND');
});

test('GET /files/:id returns 403 for private file owned by another user', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'owner', token: 'token-owner' });
  database.seed_user({ id: 2, name: 'other', token: 'token-other' });
  const env = build_test_env(database);

  // Owner uploads a private file
  const upload_response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-owner', 'content-type': 'text/plain', 'x-filename': 'secret.txt' },
      body: 'secret',
    }),
    env
  );
  const upload_payload = await upload_response.json();
  const file_id = upload_payload.data.id;

  // Other user tries to access it
  const response = await app.fetch(
    new Request(`http://local.test/files/${file_id}`, {
      method: 'GET',
      headers: { authorization: 'Bearer token-other' },
    }),
    env
  );

  assert.equal(response.status, 403);
  const payload = await response.json();
  assert.equal(payload.code, 'ACCESS_DENIED');
});

test('GET /files/:id returns metadata for public file without auth', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'owner', token: 'token-owner' });
  const env = build_test_env(database);

  const upload_response = await app.fetch(
    new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: { authorization: 'Bearer token-owner', 'content-type': 'text/plain', 'x-filename': 'public-meta.txt' },
      body: 'public',
    }),
    env
  );
  const upload_payload = await upload_response.json();
  const file_id = upload_payload.data.id;

  const response = await app.fetch(
    new Request(`http://local.test/files/${file_id}`, {
      method: 'GET',
    }),
    env
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.data.id, file_id);
  assert.equal(payload.data.access_level, 'public');
});

// ─── Content / Download tests ────────────────────────────────────────────────

test('GET /files/:id/content returns file content inline', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const bucket = new FakeR2Bucket();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: bucket,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
  };

  const upload_response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-user1', 'content-type': 'text/plain', 'x-filename': 'content.txt' },
      body: 'file content here',
    }),
    env
  );
  const upload_payload = await upload_response.json();
  bucket.objects.set(upload_payload.data.external_id, { body: 'file content here', options: {} });

  const response = await app.fetch(
    new Request(`http://local.test/files/${upload_payload.data.id}/content`, {
      method: 'GET',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );

  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'file content here');
  assert.ok(response.headers.get('Content-Disposition').includes('inline'));
});

test('GET /files/:id/download returns file as attachment', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const bucket = new FakeR2Bucket();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: bucket,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
  };

  const upload_response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-user1', 'content-type': 'text/plain', 'x-filename': 'download.txt' },
      body: 'download me',
    }),
    env
  );
  const upload_payload = await upload_response.json();
  bucket.objects.set(upload_payload.data.external_id, { body: 'download me', options: {} });

  const response = await app.fetch(
    new Request(`http://local.test/files/${upload_payload.data.id}/download`, {
      method: 'GET',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );

  assert.equal(response.status, 200);
  assert.ok(response.headers.get('Content-Disposition').includes('attachment'));
});

// ─── Delete tests ────────────────────────────────────────────────────────────

test('DELETE /files/:id soft-deletes file and returns 200', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const bucket = new FakeR2Bucket();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: bucket,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
  };

  const upload_response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-user1', 'content-type': 'text/plain', 'x-filename': 'delete-me.txt' },
      body: 'to be deleted',
    }),
    env
  );
  const upload_payload = await upload_response.json();
  bucket.objects.set(upload_payload.data.external_id, { body: 'to be deleted', options: {} });
  const file_id = upload_payload.data.id;

  const delete_response = await app.fetch(
    new Request(`http://local.test/files/${file_id}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );

  assert.equal(delete_response.status, 200);
  const delete_payload = await delete_response.json();
  assert.equal(delete_payload.data.id, file_id);
  assert.equal(delete_payload.data.deleted, true);

  // File should no longer be accessible
  const get_response = await app.fetch(
    new Request(`http://local.test/files/${file_id}`, {
      method: 'GET',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );
  assert.equal(get_response.status, 404);
});

test('DELETE /files/:id returns 403 when not owner', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'owner', token: 'token-owner' });
  database.seed_user({ id: 2, name: 'other', token: 'token-other' });
  const env = build_test_env(database);

  const upload_response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer token-owner', 'content-type': 'text/plain', 'x-filename': 'owned.txt' },
      body: 'owned content',
    }),
    env
  );
  const upload_payload = await upload_response.json();
  const file_id = upload_payload.data.id;

  const response = await app.fetch(
    new Request(`http://local.test/files/${file_id}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer token-other' },
    }),
    env
  );

  assert.equal(response.status, 403);
  const payload = await response.json();
  assert.equal(payload.code, 'ACCESS_DENIED');
});

test('DELETE /files/:id returns 404 for non-existent file', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = build_test_env(database);

  const response = await app.fetch(
    new Request('http://local.test/files/00000000-0000-0000-0000-000000000000', {
      method: 'DELETE',
      headers: { authorization: 'Bearer token-user1' },
    }),
    env
  );

  assert.equal(response.status, 404);
  const payload = await response.json();
  assert.equal(payload.code, 'FILE_NOT_FOUND');
});

// ─── Health endpoint tests ───────────────────────────────────────────────────

test('GET /health returns 200', async () => {
  const app = build_app();
  const response = await app.fetch(new Request('http://local.test/health'));
  assert.equal(response.status, 200);
});

test('GET /health/ready returns 404 (not implemented)', async () => {
  const app = build_app();
  const response = await app.fetch(new Request('http://local.test/health/ready'));
  assert.equal(response.status, 404);
});

// ─── File size limit tests ───────────────────────────────────────────────────

test('POST /files rejects file exceeding max size', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: new FakeR2Bucket(),
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
    MAX_UPLOAD_SIZE_BYTES: 10,
  };

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-user1',
        'content-type': 'text/plain',
        'x-filename': 'too-large.txt',
        'content-length': '100',
      },
      body: 'x'.repeat(100),
    }),
    env
  );

  assert.equal(response.status, 413);
  const payload = await response.json();
  assert.equal(payload.code, 'FILE_TOO_LARGE');
});

// ─── Filename sanitization tests ─────────────────────────────────────────────

test('POST /files sanitizes filename with path traversal', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'user1', token: 'token-user1' });
  const env = build_test_env(database);

  const fd = new FormData();
  fd.append('file', new Blob(['malicious'], { type: 'text/plain' }), '../../../etc/passwd');

  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token-user1',
      },
      body: fd,
    }),
    env
  );

  assert.equal(response.status, 201);
  const payload = await response.json();
  // sanitize_filename replaces / with _ so path traversal is neutralized
  assert.ok(!payload.data.name.includes('/'));
  assert.ok(!payload.data.name.includes('\\'));
  assert.equal(payload.data.name, '.._.._.._etc_passwd');
});
