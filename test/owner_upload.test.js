import test from 'node:test';
import assert from 'node:assert/strict';
import { build_app } from '../src/index.js';
import { ADAPTERS } from '../src/services/storage/registry.js';

const TEST_STORAGE_SETTINGS_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function format_timestamp(index) {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString().replace('T', ' ').slice(0, 19);
}

function clone_file(file) {
  if (!file)
    return null;

  const public_file = { ...file };
  delete public_file._created_index;
  return { ...public_file };
}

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
    return { stamp: format_timestamp(this.sequence), index: this.sequence };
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
        id,
        name,
        size,
        mime_type,
        extension,
        status: 'pending',
        storage_type,
        access_level,
        owner_id,
        checksum,
        external_id: null,
        created_at: created.stamp,
        updated_at: created.stamp,
        deleted_at: null,
        origin_file_id,
        replica_group_id: replica_group_id ?? id,
        is_replica,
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
        user_id,
        storage_type,
        config_json,
        created_at: existing?.created_at ?? stamp,
        updated_at: stamp,
      });

      return { success: true };
    }

    if (sql.startsWith('SELECT * FROM files WHERE replica_group_id = ?')) {
      const [group_id] = params;
      const results = [...this.files.values()]
        .filter((file) => file.replica_group_id === group_id && file.status === 'ready' && file.deleted_at === null)
        .sort((left, right) => left._created_index - right._created_index)
        .map((file) => clone_file(file));
      return { results };
    }

    if (sql.startsWith('SELECT * FROM files WHERE owner_id = ? AND name = ?')) {
      const [owner_id, name, limit] = params;
      const results = [...this.files.values()]
        .filter((file) => file.owner_id === owner_id && file.name === name && file.deleted_at === null)
        .sort((left, right) => right._created_index - left._created_index)
        .slice(0, limit)
        .map((file) => clone_file(file));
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

      if (!user)
        return null;

      return {
        id: user.id,
        name: user.name,
        status: user.status,
      };
    }

    if (sql === 'SELECT * FROM files WHERE id = ?') {
      const [id] = params;
      return clone_file(this.files.get(id));
    }

    if (sql === 'SELECT * FROM files WHERE id = ? AND deleted_at IS NULL') {
      const [id] = params;
      const file = this.files.get(id);
      return file && file.deleted_at === null ? clone_file(file) : null;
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

    if (sql === 'SELECT * FROM files WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ? OFFSET ?') {
      const [owner_id, limit, offset] = params;
      const results = [...this.files.values()]
        .filter((file) => file.owner_id === owner_id && file.deleted_at === null)
        .sort((left, right) => right._created_index - left._created_index)
        .slice(offset, offset + limit)
        .map((file) => clone_file(file));

      return { results };
    }

    if (sql === `SELECT * FROM files WHERE name = ? AND access_level = 'public' AND status = 'ready' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ?`) {
      const [name, limit] = params;
      const results = [...this.files.values()]
        .filter((file) => (
          file.name === name
          && file.access_level === 'public'
          && file.status === 'ready'
          && file.deleted_at === null
        ))
        .sort((left, right) => right._created_index - left._created_index)
        .slice(0, limit)
        .map((file) => clone_file(file));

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
    if (!object)
      return null;

    return {
      body: new Response(object.body).body,
      size: object.body.length,
      supports_range: true,
    };
  }

  async delete(key) {
    this.objects.delete(key);
  }
}

class FakeCredentialAdapter {
  constructor() {
    this.name = 's3';
    this.objects = new Map();
    this.upload_calls = [];
    this.download_calls = [];
    this.delete_calls = [];
  }

  extract_request_config(c) {
    return {
      access_key_id: c.req.header('x-s3-access-key-id') ?? null,
      secret_access_key: c.req.header('x-s3-secret-access-key') ?? null,
      region: c.req.header('x-s3-region') ?? null,
      bucket_name: c.req.header('x-s3-bucket-name') ?? null,
      endpoint_url: c.req.header('x-s3-endpoint-url') ?? null,
    };
  }

  extract_config(c) {
    return this.extract_request_config(c);
  }

  validate_config(config) {
    const missing = ['access_key_id', 'secret_access_key', 'region', 'bucket_name']
      .filter((field) => !config[field]);

    return missing.length > 0
      ? { valid: false, missing }
      : { valid: true };
  }

  validate_binding() {
    return { valid: true };
  }

  async upload(_env, config, file_id, stream) {
    const body = stream ? await new Response(stream).text() : '';
    this.upload_calls.push({ config: { ...config }, file_id, body });
    this.objects.set(`fake-bucket/files/${file_id}`, body);
    return { external_id: `fake-bucket/files/${file_id}` };
  }

  async get_object(_env, config, external_id) {
    this.download_calls.push({ config: { ...config }, external_id });
    const body = this.objects.get(external_id);

    if (body == null)
      return null;

    return {
      body: new Response(body).body,
      size: body.length,
      supports_range: true,
    };
  }

  async delete_object(_env, config, external_id) {
    this.delete_calls.push({ config: { ...config }, external_id });
    this.objects.delete(external_id);
  }
}

async function upload_file(app, env, token, filename, body, access_level = 'private') {
  const response = await app.fetch(
    new Request(`http://local.test/files?access_level=${access_level}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'text/plain',
        'x-filename': filename,
      },
      body,
    }),
    env
  );

  assert.equal(response.status, 201);
  const payload = await response.json();
  return payload.data;
}

test('public files can be streamed by filename without breaking metadata lookup by id', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 21, name: 'public-owner', token: 'token-public-owner' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: new FakeR2Bucket(),
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
  };

  const uploaded_file = await upload_file(app, env, 'token-public-owner', 'test.txt', 'public body', 'public');

  const public_response = await app.fetch(
    new Request('http://local.test/files/test.txt', { method: 'GET' }),
    env
  );

  assert.equal(public_response.status, 200);
  assert.equal(await public_response.text(), 'public body');
  assert.equal(public_response.headers.get('content-disposition'), 'inline; filename="test.txt"');
  assert.equal(public_response.headers.get('cache-control'), 'public, max-age=3600');

  const metadata_response = await app.fetch(
    new Request(`http://local.test/files/${uploaded_file.id}`, { method: 'GET' }),
    env
  );

  assert.equal(metadata_response.status, 200);
  const metadata_payload = await metadata_response.json();
  assert.equal(metadata_payload.data.id, uploaded_file.id);
  assert.equal(metadata_payload.data.name, 'test.txt');
});

test('public filename route rejects ambiguous duplicate names', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 31, name: 'alpha', token: 'token-alpha' });
  database.seed_user({ id: 32, name: 'beta', token: 'token-beta' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: new FakeR2Bucket(),
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
  };

  await upload_file(app, env, 'token-alpha', 'shared.txt', 'first body', 'public');
  await upload_file(app, env, 'token-beta', 'shared.txt', 'second body', 'public');

  const response = await app.fetch(
    new Request('http://local.test/files/shared.txt', { method: 'GET' }),
    env
  );

  assert.equal(response.status, 409);
  const payload = await response.json();
  assert.equal(payload.code, 'PUBLIC_FILE_NAME_AMBIGUOUS');
});

async function list_files(app, env, token) {
  const response = await app.fetch(
    new Request('http://local.test/files', {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    }),
    env
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  return payload.data;
}

test('uploads are isolated by authenticated owner_id', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 1, name: 'alpha', token: 'token-user-1' });
  database.seed_user({ id: 2, name: 'beta', token: 'token-user-2' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: new FakeR2Bucket(),
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
  };

  const user_one_file = await upload_file(app, env, 'token-user-1', 'alpha.txt', 'alpha');
  const user_two_file = await upload_file(app, env, 'token-user-2', 'beta.txt', 'beta');

  assert.equal(user_one_file.owner_id, 1);
  assert.equal(user_two_file.owner_id, 2);
  assert.match(user_one_file.external_id, /^files\//);
  assert.match(user_two_file.external_id, /^files\//);

  const user_one_files = await list_files(app, env, 'token-user-1');
  const user_two_files = await list_files(app, env, 'token-user-2');

  assert.deepEqual(user_one_files.map((file) => file.id), [user_one_file.id]);
  assert.deepEqual(user_two_files.map((file) => file.id), [user_two_file.id]);

  const metadata_response = await app.fetch(
    new Request(`http://local.test/files/${user_one_file.id}`, {
      method: 'GET',
      headers: { authorization: 'Bearer token-user-2' },
    }),
    env
  );

  assert.equal(metadata_response.status, 403);
});

test('disabled users cannot upload files', async () => {
  const app = build_app();
  const database = new FakeD1Database();
  database.seed_user({ id: 7, name: 'disabled-user', token: 'disabled-token', status: 'disabled' });
  const env = {
    FILE_DB: database,
    FILE_BUCKET: new FakeR2Bucket(),
    LOG_LEVEL: 'error',
    ENABLE_STRUCTURED_LOGGING: 'false',
  };

  const response = await app.fetch(
    new Request('http://local.test/files?access_level=private', {
      method: 'POST',
      headers: {
        authorization: 'Bearer disabled-token',
        'content-type': 'text/plain',
        'x-filename': 'disabled.txt',
      },
      body: 'disabled',
    }),
    env
  );

  assert.equal(response.status, 401);
  const payload = await response.json();
  assert.equal(payload.code, 'INVALID_TOKEN');
  assert.equal(database.files.size, 0);
});

test('stored provider credentials are reused for download without resending headers', async () => {
  const original_s3_adapter = ADAPTERS.s3;
  const fake_s3_adapter = new FakeCredentialAdapter();
  ADAPTERS.s3 = fake_s3_adapter;

  try {
    const app = build_app();
    const database = new FakeD1Database();
    database.seed_user({ id: 11, name: 's3-user', token: 'token-s3-user' });
    const env = {
      FILE_DB: database,
      FILE_BUCKET: new FakeR2Bucket(),
      LOG_LEVEL: 'error',
      ENABLE_STRUCTURED_LOGGING: 'false',
      STORAGE_SETTINGS_MASTER_KEY: TEST_STORAGE_SETTINGS_MASTER_KEY,
    };

    const upload_response = await app.fetch(
      new Request('http://local.test/files?access_level=private&storage_type=s3', {
        method: 'POST',
        headers: {
          authorization: 'Bearer token-s3-user',
          'content-type': 'text/plain',
          'x-filename': 's3-owned.txt',
          'x-s3-access-key-id': 'AKIAIOSFODNN7EXAMPLE',
          'x-s3-secret-access-key': 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
          'x-s3-region': 'us-east-1',
          'x-s3-bucket-name': 'fake-bucket',
          'x-s3-endpoint-url': 'https://storage.example.com/custom-api',
        },
        body: 'hello persisted credentials',
      }),
      env
    );

    assert.equal(upload_response.status, 201);
    const upload_payload = await upload_response.json();
    const persisted_settings = database.user_storage_settings.get('11:s3');

    assert.ok(persisted_settings);
    assert.ok(!persisted_settings.config_json.includes('AKIAIOSFODNN7EXAMPLE'));
    assert.ok(!persisted_settings.config_json.includes('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'));

    const encrypted_payload = JSON.parse(persisted_settings.config_json);
    assert.equal(encrypted_payload.v, 1);
    assert.equal(encrypted_payload.alg, 'AES-GCM');
    assert.equal(typeof encrypted_payload.iv, 'string');
    assert.equal(typeof encrypted_payload.ciphertext, 'string');

    const download_response = await app.fetch(
      new Request(`http://local.test/files/${upload_payload.data.id}/download`, {
        method: 'GET',
        headers: {
          authorization: 'Bearer token-s3-user',
        },
      }),
      env
    );

    assert.equal(download_response.status, 200);
    assert.equal(await download_response.text(), 'hello persisted credentials');
    assert.equal(fake_s3_adapter.download_calls.length, 1);
    assert.equal(fake_s3_adapter.download_calls[0].config.bucket_name, 'fake-bucket');
    assert.equal(fake_s3_adapter.download_calls[0].config.region, 'us-east-1');
    assert.equal(fake_s3_adapter.download_calls[0].config.endpoint_url, 'https://storage.example.com/custom-api');

    const delete_response = await app.fetch(
      new Request(`http://local.test/files/${upload_payload.data.id}`, {
        method: 'DELETE',
        headers: {
          authorization: 'Bearer token-s3-user',
        },
      }),
      env
    );

    assert.equal(delete_response.status, 200);
    assert.equal(fake_s3_adapter.delete_calls.length, 1);
    assert.equal(fake_s3_adapter.delete_calls[0].config.bucket_name, 'fake-bucket');
    assert.equal(fake_s3_adapter.delete_calls[0].config.region, 'us-east-1');
    assert.equal(fake_s3_adapter.delete_calls[0].config.endpoint_url, 'https://storage.example.com/custom-api');
  } finally {
    ADAPTERS.s3 = original_s3_adapter;
  }
});