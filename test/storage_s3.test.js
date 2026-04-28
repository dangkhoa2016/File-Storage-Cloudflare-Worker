import test from 'node:test';
import assert from 'node:assert/strict';

import s3 from '../src/services/storage/s3.js';
import wasabi from '../src/services/storage/wasabi.js';
import tebi from '../src/services/storage/tebi.js';
import filebase from '../src/services/storage/filebase.js';
import { S3CompatibleStorageAdapter } from '../src/services/storage/s3_compatible.js';
import { ADAPTERS, IMPLEMENTED } from '../src/services/storage/registry.js';

function make_config(overrides = {}) {
  return {
    access_key_id: 'minioadmin',
    secret_access_key: 'minioadmin123',
    region: 'auto',
    bucket_name: 'bucket.with.dots',
    ...overrides,
  };
}

class TebiLikeAdapter extends S3CompatibleStorageAdapter {
  constructor() {
    super({
      name: 'tebi',
      env_prefix: 'TEBI',
      request_prefix: 'tebi',
      header_prefix: 'x-tebi',
      default_endpoint_url: null,
    });
  }
}

test('validate_config accepts S3-compatible endpoint settings', () => {
  const result = s3.validate_config(make_config({
    endpoint_url: 'https://storage.example.com/internal-api/',
  }));

  assert.deepEqual(result, { valid: true });
});

test('base class can be reused by another S3-compatible provider', () => {
  const adapter = new TebiLikeAdapter();
  const request_headers = new Headers({
    'x-tebi-access-key-id': 'tebi-key',
    'x-tebi-secret-access-key': 'tebi-secret-123',
    'x-tebi-region': 'auto',
    'x-tebi-bucket-name': 'bucket.with.dots',
    'x-tebi-endpoint-url': 'https://client.tebi.example/storage',
  });
  const c = {
    env: {},
    req: {
      header(name) {
        return request_headers.get(name);
      },
    },
  };

  const config = adapter.extract_config(c);

  assert.deepEqual(config, {
    access_key_id: 'tebi-key',
    secret_access_key: 'tebi-secret-123',
    region: 'auto',
    bucket_name: 'bucket.with.dots',
    endpoint_url: 'https://client.tebi.example/storage',
  });
  assert.deepEqual(adapter.validate_config(config), { valid: true });
});

test('provider presets are registered and marked implemented', () => {
  assert.equal(ADAPTERS.wasabi, wasabi);
  assert.equal(ADAPTERS.tebi, tebi);
  assert.equal(ADAPTERS.filebase, filebase);
  assert.equal(IMPLEMENTED.has('wasabi'), true);
  assert.equal(IMPLEMENTED.has('tebi'), true);
  assert.equal(IMPLEMENTED.has('filebase'), true);
});

test('provider presets use their own credential prefixes', () => {
  const request_headers = new Headers({
    'x-wasabi-access-key-id': 'wasabi-key',
    'x-wasabi-secret-access-key': 'wasabi-secret-123',
    'x-wasabi-region': 'ap-southeast-1',
    'x-wasabi-bucket-name': 'wasabi-bucket',
    'x-filebase-access-key-id': 'filebase-key',
    'x-filebase-secret-access-key': 'filebase-secret-123',
    'x-filebase-region': 'us-east-1',
    'x-filebase-bucket-name': 'filebase-bucket',
  });
  const c = {
    env: {},
    req: {
      header(name) {
        return request_headers.get(name);
      },
    },
  };

  assert.deepEqual(wasabi.extract_config(c), {
    access_key_id: 'wasabi-key',
    secret_access_key: 'wasabi-secret-123',
    region: 'ap-southeast-1',
    bucket_name: 'wasabi-bucket',
    endpoint_url: null,
  });
  assert.deepEqual(filebase.extract_config(c), {
    access_key_id: 'filebase-key',
    secret_access_key: 'filebase-secret-123',
    region: 'us-east-1',
    bucket_name: 'filebase-bucket',
    endpoint_url: null,
  });
});

test('provider presets apply their default endpoints', async () => {
  const original_fetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (input, init) => {
    calls.push({
      url: typeof input === 'string' ? input : input.url,
      init,
    });
    return new Response(null, { status: 200 });
  };

  try {
    await wasabi.upload({}, {
      access_key_id: 'wasabi-key',
      secret_access_key: 'wasabi-secret-123',
      region: 'ap-southeast-1',
      bucket_name: 'wasabi-bucket',
      endpoint_url: null,
    }, 'file-1', new Response('hello').body, { size: 5 });

    await tebi.upload({}, {
      access_key_id: 'tebi-key',
      secret_access_key: 'tebi-secret-123',
      region: 'global',
      bucket_name: 'tebi-bucket',
      endpoint_url: null,
    }, 'file-2', new Response('world').body, { size: 5 });

    await filebase.upload({}, {
      access_key_id: 'filebase-key',
      secret_access_key: 'filebase-secret-123',
      region: 'us-east-1',
      bucket_name: 'filebase-bucket',
      endpoint_url: null,
    }, 'file-3', new Response('again').body, { size: 5 });
  } finally {
    globalThis.fetch = original_fetch;
  }

  assert.equal(calls[0].url, 'https://s3.ap-southeast-1.wasabisys.com/wasabi-bucket/files/file-1');
  assert.equal(calls[1].url, 'https://s3.tebi.io/tebi-bucket/files/file-2');
  assert.equal(calls[2].url, 'https://s3.filebase.com/filebase-bucket/files/file-3');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[1].init.redirect, 'manual');
  assert.equal(calls[2].init.redirect, 'manual');
});

test('upload retries once when the provider redirects to a corrected endpoint', async () => {
  const original_fetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (input, init) => {
    calls.push({
      url: typeof input === 'string' ? input : input.url,
      init,
    });

    if (calls.length === 1) {
      return new Response(null, {
        status: 307,
        headers: {
          location: 'https://redirected-bucket.s3.us-east-1.wasabisys.com/files/file-redirect',
          'x-amz-bucket-region': 'us-east-1',
        },
      });
    }

    return new Response(null, { status: 200 });
  };

  try {
    await wasabi.upload({}, {
      access_key_id: 'wasabi-key',
      secret_access_key: 'wasabi-secret-123',
      region: 'ap-southeast-1',
      bucket_name: 'redirected-bucket',
      endpoint_url: null,
    }, 'file-redirect', new Response('retry me').body, { size: 8 });
  } finally {
    globalThis.fetch = original_fetch;
  }

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://s3.ap-southeast-1.wasabisys.com/redirected-bucket/files/file-redirect');
  assert.equal(calls[1].url, 'https://redirected-bucket.s3.us-east-1.wasabisys.com/files/file-redirect');
  assert.match(calls[1].init.headers.Authorization, /\/us-east-1\/s3\/aws4_request/);
});

test('download retries once when the provider redirects to a corrected endpoint', async () => {
  const original_fetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (input, init) => {
    calls.push({
      url: typeof input === 'string' ? input : input.url,
      init,
    });

    if (calls.length === 1) {
      return new Response(null, {
        status: 301,
        headers: {
          location: 'https://redirected-bucket.s3.us-east-1.wasabisys.com/files/file-redirect',
          'x-amz-bucket-region': 'us-east-1',
        },
      });
    }

    return new Response('download ok', {
      status: 200,
      headers: { 'content-length': '11' },
    });
  };

  try {
    const result = await wasabi.get_object({}, {
      access_key_id: 'wasabi-key',
      secret_access_key: 'wasabi-secret-123',
      region: 'ap-southeast-1',
      bucket_name: 'redirected-bucket',
      endpoint_url: null,
    }, 'redirected-bucket/files/file-redirect');

    assert.equal(result.size, 11);
    assert.equal(await new Response(result.body).text(), 'download ok');
  } finally {
    globalThis.fetch = original_fetch;
  }

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://s3.ap-southeast-1.wasabisys.com/redirected-bucket/files/file-redirect');
  assert.equal(calls[1].url, 'https://redirected-bucket.s3.us-east-1.wasabisys.com/files/file-redirect');
  assert.match(calls[1].init.headers.Authorization, /\/us-east-1\/s3\/aws4_request/);
});

test('upload uses a custom endpoint url for path-style requests', async () => {
  const original_fetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (input, init) => {
    calls.push({
      url: typeof input === 'string' ? input : input.url,
      init,
    });
    return new Response(null, { status: 200 });
  };

  try {
    await s3.upload(
      {},
      make_config({ endpoint_url: 'https://storage.example.com/internal-api/' }),
      'file-123',
      new Response('hello').body,
      { content_type: 'text/plain', size: 5 }
    );
  } finally {
    globalThis.fetch = original_fetch;
  }

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://storage.example.com/internal-api/bucket.with.dots/files/file-123');
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].init.headers['Content-Length'], '5');
  assert.equal(calls[0].init.headers['content-type'], 'text/plain');
  assert.equal(calls[0].init.headers['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
  assert.match(calls[0].init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=minioadmin\//);
  assert.ok(calls[0].init.headers['x-amz-date']);
  assert.equal(calls[0].init.headers.host, undefined);
});