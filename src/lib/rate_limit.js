// Rate limiting middleware backed by Cloudflare Workers native RateLimiter bindings.
// Pass the binding name as a string; the middleware reads it from c.env at runtime.
// No-op when the binding is absent (local dev without CF proxy).

import { send_error, ERROR_CODES as EC } from './errors.js';

// Creates a rate-limit middleware for a specific RateLimiter binding.
// binding_name — key on c.env that holds the RateLimiter (e.g. 'UPLOAD_RATE_LIMITER').
// injected_limiter — optional mock for tests.
function create_rate_limit_middleware(binding_name, injected_limiter = null) {
  return async function rate_limit_middleware(c, next) {
    const limiter = injected_limiter ?? c.env?.[binding_name] ?? null;

    if (!limiter) {
      await next();
      return;
    }

    const key =
      c.req.header('cf-connecting-ip') ??
      c.req.header('x-forwarded-for') ??
      'global';

    const { success } = await limiter.limit({ key });

    if (!success)
      return send_error(c, 429, EC.RATE_LIMIT_EXCEEDED, 'Too many requests. Please try again later.');

    await next();
  };
}

export { create_rate_limit_middleware };
