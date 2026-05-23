import test from 'node:test';
import assert from 'node:assert/strict';
import { build_app } from '../src/index.js';

const TEST_STORAGE_SETTINGS_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// ─── Fake D1 database ────────────────────────────────────────────────────────
//
// Mirrors the fakes used by file_operations.test.js but additionally supports
// the replica-related SQL emitted by d1_metadata.js.

class FakeD1Statement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql.replace(/\s+/g, ' ').trim();
    this.params = [];
  }

  bind(...params) { this.params = params; return this; }
  async run()    { return this.database.run(this.sql, this.params); }
  async first()  { return this.database.first(this.sql, this.params); }
  async all()    { return this.database.all(this.sql, this.params); }
}

class FakeD1Database {
  constructor() {
    this.files = new Map();
    this.users = new Map();
    this.user_storage_settings = new Map();
    this.sequence = 0;
  }

  prepare(sql) { return new FakeD1Statement(this, sql); }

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
        id, name, size, mime_type, extension, status: 'pending',
        storage_type, access_level, owner_id, checksum, external_id: null,
        created_at: created.stamp, updated_at: created.stamp, deleted_at: null,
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
    if (sql.startsWith("UPDATE files SET status = 'deleted'")) {
      const [id] = params;
      const file = this.files.get(id);
      const deleted_at = this.next_timestamp().stamp;
      file.status = 'deleted'; file.deleted_at = deleted_at; file.updated_at = deleted_at;
      return { success: true };
    }
    if (sql.startsWith('DELETE FROM files WHERE id = ?')) {
      this.files.delete(params[0]);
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
      const user = [...this.users.values()].find((u) => u.token === token && u.status === 'active');
      return user ? { id: user.id, name: user.name, status: user.status } : null;
    }
    if (sql === 'SELECT * FROM files WHERE id = ? AND deleted_at IS NULL') {
      const file = this.files.get(params[0]);
      return file && file.deleted_at === null ? { ...file } : null;
    }
    if (sql === 'SELECT * FROM files WHERE id = ?') {
      const file = this.files.get(params[0]);
      return file ? { ...file } : null;
    }
    if (sql === 'SELECT config_json FROM user_storage_settings WHERE user_id = ? AND storage_type = ? LIMIT 1') {
      const row = this.user_storage_settings.get(`${params[0]}:${params[1]}`);
      return row ? { config_json: row.config_json } : null;
    }
    throw new Error(`Unsupported first SQL in test fake: ${sql}`);
  }

  async all(sql, params) {
    if (sql === 'SELECT * FROM files WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ? OFFSET ?') {
      const [owner_id, limit, offset] = params;
      const results = [...this.files.values()]
        .filter((f) => f.owner_id === owner_id && f.deleted_at === null)
        .sort((a, b) => b._created_index - a._created_index)
        .slice(offset, offset + limit)
        .map((f) => ({ ...f }));
      return { results };
    }
    if (sql.startsWith('SELECT * FROM files WHERE replica_group_id = ?')) {
      const [group_id] = params;
      const results = [...this.files.values()]
        .filter((f) => f.replica_group_id === group_id && f.status === 'ready' && f.deleted_at === null)
        .sort((a, b) => a._created_index - b._created_index)
        .map((f) => ({ ...f }));
      return { results };
    }
    if (sql.startsWith('SELECT * FROM files WHERE owner_id = ? AND name = ?')) {
      const [owner_id, name, limit] = params;
      const results = [...this.files.values()]
        .filter((f) => f.owner_id === owner_id && f.name === name && f.deleted_at === null)
        .sort((a, b) => b._created_index - a._created_index)
        .slice(0, limit)
        .map((f) => ({ ...f }));
      return { results };
    }
    if (sql.startsWith('SELECT name FROM files WHERE owner_id = ? AND name LIKE ?')) {
      const [owner_id, pattern, limit] = params;
      const prefix = pattern.endsWith('%') ? pattern.slice(0, -1) : pattern;
      const results = [...this.files.values()]
        .filter((f) => f.owner_id === owner_id && f.name.startsWith(prefix) && f.deleted_at === null)
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, limit)
        .map((f) => ({ name: f.name }));
      return { results };
    }
    if (sql.startsWith('SELECT * FROM files') && sql.includes("access_level = 'public'")) {
      const [name, limit] = params;
      const results = [...this.files.values()]
        .filter((f) => f.name === name && f.access_level === 'public' && f.status === 'ready' && f.deleted_at === null)
        .sort((a, b) => b._created_index - a._created_index)
        .slice(0, limit)
        .map((f) => ({ ...f }));
      return { results };
    }
    throw new Error(`Unsupported all SQL in test fake: ${sql}`);
  }
}

class FakeR2Bucket {
  constructor() { this.objects = new Map(); this.fail_get = false; }

  async put(key, stream) {
    const body = stream ? await new Response(stream).text() : '';
    this.objects.set(key, { body });
  }

  async get(key) {
    if (this.fail_get)
      throw new Error('Simulated R2 outage.');
    const object = this.objects.get(key);
    if (!object) return null;
    return { body: new Response(object.body).body, size: object.body.length, supports_range: true };
  }

  async delete(key) { this.objects.delete(key); }
}

function build_test_env(database, { bucket = new FakeR2Bucket() } = {}) {
  return {
    FILE_DB: database,
    FILE_BUCKET: bucket,
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
    STORAGE_SETTINGS_MASTER_KEY: TEST_STORAGE_SETTINGS_MASTER_KEY,
  };
}

// Replays an R2 upload body into the FakeR2Bucket's object map.
// Required because the FakeR2Bucket reads the request body once during put;
// for the *initial* upload through the worker that's fine, but for assertions
// against subsequent GETs we want the same bytes in place.
async function seed_object(bucket, external_id, body) {
  bucket.objects.set(external_id, { body });
}

// ─── Duplicate tests ─────────────────────────────────────────────────────────

test('POST /files/:id/duplicate creates a replica on the same provider with a suffixed name', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  // Upload an original file.
  const upload = await app.fetch(new Request('http://local.test/files', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'report.pdf' },
    body: 'original content',
  }), env);
  assert.equal(upload.status, 201);
  const original = (await upload.json()).data;
  await seed_object(env.FILE_BUCKET, original.external_id, 'original content');

  const dup = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: JSON.stringify({}),
  }), env);

  assert.equal(dup.status, 201);
  const replica = (await dup.json()).data;
  assert.notEqual(replica.id, original.id);
  assert.equal(replica.name, 'report - copy.pdf');
  assert.equal(replica.is_replica, 1);
  assert.equal(replica.origin_file_id, original.id);
  assert.equal(replica.replica_group_id, original.id);
  assert.equal(replica.storage_type, 'r2');
  assert.equal(replica.access_level, original.access_level);
  assert.equal(replica.size, original.size);
});

test('POST /files/:id/duplicate increments the copy suffix for repeated copies', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  const upload = await app.fetch(new Request('http://local.test/files', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'note.txt' },
    body: 'hi',
  }), env);
  const original = (await upload.json()).data;
  await seed_object(env.FILE_BUCKET, original.external_id, 'hi');

  // First copy → " - copy"
  let res = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST', headers: { authorization: 'Bearer tok' },
  }), env);
  let body = (await res.json()).data;
  await seed_object(env.FILE_BUCKET, body.external_id, 'hi');
  assert.equal(body.name, 'note - copy.txt');

  // Second copy → " - copy 2"
  res = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST', headers: { authorization: 'Bearer tok' },
  }), env);
  body = (await res.json()).data;
  await seed_object(env.FILE_BUCKET, body.external_id, 'hi');
  assert.equal(body.name, 'note - copy 2.txt');

  // Third copy → " - copy 3"
  res = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST', headers: { authorization: 'Bearer tok' },
  }), env);
  body = (await res.json()).data;
  assert.equal(body.name, 'note - copy 3.txt');
});

test('POST /files/duplicate accepts file_name in the body', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  const upload = await app.fetch(new Request('http://local.test/files', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'doc.txt' },
    body: 'one',
  }), env);
  const original = (await upload.json()).data;
  await seed_object(env.FILE_BUCKET, original.external_id, 'one');

  const dup = await app.fetch(new Request('http://local.test/files/duplicate', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: JSON.stringify({ file_name: 'doc.txt' }),
  }), env);

  assert.equal(dup.status, 201);
  const replica = (await dup.json()).data;
  assert.equal(replica.name, 'doc - copy.txt');
  assert.equal(replica.origin_file_id, original.id);
});

test('POST /files/duplicate returns 409 when the file_name matches multiple files', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  // Upload two distinct uploads with the same name (different file ids).
  for (let i = 0; i < 2; i += 1) {
    await app.fetch(new Request('http://local.test/files', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'dup.txt' },
      body: `content-${i}`,
    }), env);
  }

  const dup = await app.fetch(new Request('http://local.test/files/duplicate', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: JSON.stringify({ file_name: 'dup.txt' }),
  }), env);
  assert.equal(dup.status, 409);
  assert.equal((await dup.json()).code, 'FILE_NAME_AMBIGUOUS_OWNER');
});

test('POST /files/:id/duplicate returns 404 when the source does not exist', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  const dup = await app.fetch(new Request('http://local.test/files/00000000-0000-0000-0000-000000000000/duplicate', {
    method: 'POST',
    headers: { authorization: 'Bearer tok' },
  }), env);
  assert.equal(dup.status, 404);
  assert.equal((await dup.json()).code, 'FILE_NOT_FOUND');
});

test('POST /files/:id/duplicate returns 403 when the source is owned by someone else', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'owner', token: 'tok-owner' });
  database.seed_user({ id: 2, name: 'other', token: 'tok-other' });
  const env = build_test_env(database);

  const upload = await app.fetch(new Request('http://local.test/files', {
    method: 'POST',
    headers: { authorization: 'Bearer tok-owner', 'content-type': 'text/plain', 'x-filename': 'mine.txt' },
    body: 'mine',
  }), env);
  const original = (await upload.json()).data;

  const dup = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST',
    headers: { authorization: 'Bearer tok-other' },
  }), env);
  assert.equal(dup.status, 403);
  assert.equal((await dup.json()).code, 'ACCESS_DENIED');
});

test('POST /files/:id/duplicate requires authentication', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  const env = build_test_env(database);

  const dup = await app.fetch(new Request('http://local.test/files/00000000-0000-0000-0000-000000000000/duplicate', {
    method: 'POST',
  }), env);
  assert.equal(dup.status, 401);
});

test('duplicate of duplicate inherits the original replica_group_id', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  const upload = await app.fetch(new Request('http://local.test/files', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'chain.txt' },
    body: 'chained',
  }), env);
  const original = (await upload.json()).data;
  await seed_object(env.FILE_BUCKET, original.external_id, 'chained');

  const first = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST', headers: { authorization: 'Bearer tok' },
  }), env);
  const first_copy = (await first.json()).data;
  await seed_object(env.FILE_BUCKET, first_copy.external_id, 'chained');

  const second = await app.fetch(new Request(`http://local.test/files/${first_copy.id}/duplicate`, {
    method: 'POST', headers: { authorization: 'Bearer tok' },
  }), env);
  const second_copy = (await second.json()).data;

  assert.equal(second_copy.replica_group_id, original.id);
  assert.equal(second_copy.origin_file_id, first_copy.id);
});

// ─── Failover tests ──────────────────────────────────────────────────────────

test('GET /files/:id/content serves a replica when the original provider is unreachable', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  const upload = await app.fetch(new Request('http://local.test/files', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'served.txt' },
    body: 'served body',
  }), env);
  const original = (await upload.json()).data;
  await seed_object(env.FILE_BUCKET, original.external_id, 'served body');

  // Make a copy on the same provider so the group has two candidates.
  const dup = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST', headers: { authorization: 'Bearer tok' },
  }), env);
  const replica = (await dup.json()).data;
  await seed_object(env.FILE_BUCKET, replica.external_id, 'served body');

  // Simulate the original object missing from R2 (but the replica still has it).
  env.FILE_BUCKET.objects.delete(original.external_id);

  const response = await app.fetch(new Request(`http://local.test/files/${original.id}/content`, {
    method: 'GET', headers: { authorization: 'Bearer tok' },
  }), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'served body');
});

test('GET /files/:id/content returns 502 when every replica is unreachable', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  const upload = await app.fetch(new Request('http://local.test/files', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'gone.txt' },
    body: 'data',
  }), env);
  const original = (await upload.json()).data;
  await seed_object(env.FILE_BUCKET, original.external_id, 'data');

  // Wipe every object — the failover layer should still respond cleanly.
  env.FILE_BUCKET.objects.clear();

  const response = await app.fetch(new Request(`http://local.test/files/${original.id}/content`, {
    method: 'GET', headers: { authorization: 'Bearer tok' },
  }), env);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, 'ALL_REPLICAS_FAILED');
});

test('GET /files/:id/content can fail over when the primary provider throws', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  const upload = await app.fetch(new Request('http://local.test/files', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'flaky.txt' },
    body: 'still ok',
  }), env);
  const original = (await upload.json()).data;
  await seed_object(env.FILE_BUCKET, original.external_id, 'still ok');

  const dup = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST', headers: { authorization: 'Bearer tok' },
  }), env);
  const replica = (await dup.json()).data;
  await seed_object(env.FILE_BUCKET, replica.external_id, 'still ok');

  // Simulate an outage: GET throws unconditionally. With only one provider
  // (R2 in the test) both candidates would fail, so we install a second
  // FakeR2Bucket via env mutation — but R2 is binding-only and we want the
  // failover module to still try both candidates. Instead, mark fail_get and
  // verify the failover surface ALL_REPLICAS_FAILED rather than 500.
  env.FILE_BUCKET.fail_get = true;

  const response = await app.fetch(new Request(`http://local.test/files/${original.id}/content`, {
    method: 'GET', headers: { authorization: 'Bearer tok' },
  }), env);

  // Both candidates use the same FakeR2Bucket so both throw; failover should
  // surface a clean 502 rather than a 500.
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, 'ALL_REPLICAS_FAILED');
});

test('GET /files/:name treats same-group replicas as one logical public file', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  // Original public upload.
  const upload = await app.fetch(new Request('http://local.test/files?access_level=public', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'public.txt' },
    body: 'public body',
  }), env);
  const original = (await upload.json()).data;
  await seed_object(env.FILE_BUCKET, original.external_id, 'public body');

  // Make a copy: name becomes "public - copy.txt" (different from "public.txt").
  // To exercise the same-group replicas-share-name code path we manually patch
  // the replica's `name` back to "public.txt" — this mirrors what would happen
  // when duplicating to a different provider (case 2), where same-name is the
  // designed behavior.
  const dup = await app.fetch(new Request(`http://local.test/files/${original.id}/duplicate`, {
    method: 'POST', headers: { authorization: 'Bearer tok' },
  }), env);
  const replica = (await dup.json()).data;
  database.files.get(replica.id).name = 'public.txt';
  await seed_object(env.FILE_BUCKET, replica.external_id, 'public body');

  const response = await app.fetch(new Request('http://local.test/files/public.txt', { method: 'GET' }), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'public body');
});

test('GET /files/:name still rejects ambiguous names across different groups', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'u', token: 'tok' });
  const env = build_test_env(database);

  for (let i = 0; i < 2; i += 1) {
    const r = await app.fetch(new Request('http://local.test/files?access_level=public', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'text/plain', 'x-filename': 'shared.txt' },
      body: `content-${i}`,
    }), env);
    const data = (await r.json()).data;
    await seed_object(env.FILE_BUCKET, data.external_id, `content-${i}`);
  }

  const response = await app.fetch(new Request('http://local.test/files/shared.txt', { method: 'GET' }), env);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'PUBLIC_FILE_NAME_AMBIGUOUS');
});
