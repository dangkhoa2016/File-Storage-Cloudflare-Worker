import test from 'node:test';
import assert from 'node:assert/strict';
import { create_rate_limit_middleware } from '../src/lib/rate_limit.js';
import { ERROR_CODES as EC } from '../src/lib/errors.js';

// ─── Fake Hono context builder ───────────────────────────────────────────────

function build_context({ headers = {}, env = {} } = {}) {
  const header_map = new Headers();
  for (const [k, v] of Object.entries(headers)) {
    header_map.set(k, v);
  }

  return {
    env,
    req: {
      header(name) {
        return header_map.get(name);
      },
    },
    json(body, status) {
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
}

// ─── Fake RateLimiter ────────────────────────────────────────────────────────

class FakeRateLimiter {
  constructor({ allow = true } = {}) {
    this.allow = allow;
    this.limit_calls = [];
  }

  async limit({ key }) {
    this.limit_calls.push(key);
    return { success: this.allow };
  }
}

// ─── Rate limit basic behavior tests ────────────────────────────────────────

test('rate limit middleware passes through when binding is absent', async () => {
  const middleware = create_rate_limit_middleware('MISSING_BINDING');
  const c = build_context({ env: {} });

  let next_called = false;
  await middleware(c, async () => {
    next_called = true;
  });

  assert.equal(next_called, true);
});

test('rate limit middleware passes through when request is allowed', async () => {
  const limiter = new FakeRateLimiter({ allow: true });
  const middleware = create_rate_limit_middleware('TEST_LIMITER', limiter);
  const c = build_context({
    headers: { 'cf-connecting-ip': '1.2.3.4' },
    env: { TEST_LIMITER: limiter },
  });

  let next_called = false;
  await middleware(c, async () => {
    next_called = true;
  });

  assert.equal(next_called, true);
  assert.equal(limiter.limit_calls.length, 1);
  assert.equal(limiter.limit_calls[0], '1.2.3.4');
});

test('rate limit middleware rejects when limit exceeded', async () => {
  const limiter = new FakeRateLimiter({ allow: false });
  const middleware = create_rate_limit_middleware('TEST_LIMITER', limiter);
  const c = build_context({
    headers: { 'cf-connecting-ip': '5.6.7.8' },
    env: { TEST_LIMITER: limiter },
  });

  const next = () => { throw new Error('next should not be called'); };
  const response = await middleware(c, next);

  assert.equal(response.status, 429);
  const payload = await response.json();
  assert.equal(payload.code, EC.RATE_LIMIT_EXCEEDED);
  assert.equal(limiter.limit_calls.length, 1);
});

// ─── IP key extraction tests ────────────────────────────────────────────────

test('rate limit uses cf-connecting-ip as primary key', async () => {
  const limiter = new FakeRateLimiter();
  const middleware = create_rate_limit_middleware('TEST_LIMITER', limiter);
  const c = build_context({
    headers: {
      'cf-connecting-ip': '10.0.0.1',
      'x-forwarded-for': '192.168.1.1',
    },
    env: { TEST_LIMITER: limiter },
  });

  await middleware(c, async () => {});
  assert.equal(limiter.limit_calls[0], '10.0.0.1');
});

test('rate limit falls back to x-forwarded-for when cf-connecting-ip is absent', async () => {
  const limiter = new FakeRateLimiter();
  const middleware = create_rate_limit_middleware('TEST_LIMITER', limiter);
  const c = build_context({
    headers: { 'x-forwarded-for': '192.168.1.1' },
    env: { TEST_LIMITER: limiter },
  });

  await middleware(c, async () => {});
  assert.equal(limiter.limit_calls[0], '192.168.1.1');
});

test('rate limit uses global key when no IP headers present', async () => {
  const limiter = new FakeRateLimiter();
  const middleware = create_rate_limit_middleware('TEST_LIMITER', limiter);
  const c = build_context({
    env: { TEST_LIMITER: limiter },
  });

  await middleware(c, async () => {});
  assert.equal(limiter.limit_calls[0], 'global');
});

// ─── Binding resolution tests ───────────────────────────────────────────────

test('rate limit reads binding from c.env by name', async () => {
  const limiter = new FakeRateLimiter();
  const middleware = create_rate_limit_middleware('MY_LIMITER');
  const c = build_context({
    env: { MY_LIMITER: limiter },
  });

  await middleware(c, async () => {});
  assert.equal(limiter.limit_calls.length, 1);
});

test('rate limit uses injected_limiter over c.env binding', async () => {
  const injected = new FakeRateLimiter();
  const env_limiter = new FakeRateLimiter();
  const middleware = create_rate_limit_middleware('ENV_LIMITER', injected);
  const c = build_context({
    env: { ENV_LIMITER: env_limiter },
  });

  await middleware(c, async () => {});
  assert.equal(injected.limit_calls.length, 1);
  assert.equal(env_limiter.limit_calls.length, 0);
});

// ─── Multiple requests tracking ─────────────────────────────────────────────

test('rate limit tracks each request key separately', async () => {
  const limiter = new FakeRateLimiter({ allow: true });
  const middleware = create_rate_limit_middleware('TEST_LIMITER', limiter);

  const c1 = build_context({
    headers: { 'cf-connecting-ip': 'user-1' },
    env: { TEST_LIMITER: limiter },
  });
  const c2 = build_context({
    headers: { 'cf-connecting-ip': 'user-2' },
    env: { TEST_LIMITER: limiter },
  });

  await middleware(c1, async () => {});
  await middleware(c2, async () => {});

  assert.deepEqual(limiter.limit_calls, ['user-1', 'user-2']);
});
