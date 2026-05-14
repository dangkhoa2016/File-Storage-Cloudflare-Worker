// CORS middleware — reads allowed origins from config set by the config middleware.

import { send_error, ERROR_CODES as EC } from './errors.js';

const CORS_METHODS = 'GET, POST, DELETE, OPTIONS';
const CORS_HEADERS = 'Content-Type, Accept, Authorization, X-Requested-With, Cache-Control, Pragma, Priority';
const CORS_MAX_AGE = '86400';
const CORS_ALLOW_CREDENTIALS = 'false'; // 'true' if using credentials

function applyCorsToHeaders(headers, origin) {
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Methods', CORS_METHODS);
  headers.set('Access-Control-Allow-Headers', CORS_HEADERS);
  headers.set('Access-Control-Max-Age', CORS_MAX_AGE);
  headers.set('Vary', 'Origin');
  if (CORS_ALLOW_CREDENTIALS === 'true') {
    headers.set('Access-Control-Allow-Credentials', 'true');
  }
}

async function cors_middleware(c, next) {
  const origin = c.req.header('origin');

  if (!origin) {
    return await next();
  }

  const config = c.get('config');
  const allowed = config ? config.is_origin_allowed(origin) : true;
  if (!allowed) {
    return send_error(c, 403, EC.ORIGIN_NOT_ALLOWED, 'Origin not allowed.');
  }

  // Preflight
  if (c.req.method === 'OPTIONS') {
    const headers = new Headers();
    applyCorsToHeaders(headers, origin);
    return c.newResponse(null, { status: 204, headers });
  }

  // Non-OPTIONS: call next and ensure CORS headers are on the final response
  const maybeResp = await next();

  // Case A: next() returned a Response object
  if (maybeResp instanceof Response) {
    const newHeaders = new Headers(maybeResp.headers);
    applyCorsToHeaders(newHeaders, origin);
    return new Response(maybeResp.body, {
      status: maybeResp.status,
      statusText: maybeResp.statusText,
      headers: newHeaders
    });
  }

  // Case B: framework stored response in context (Hono sets c.res / c.header)
  try {
    // If framework exposes c.res or c.header API, prefer to set headers there
    if (typeof c.header === 'function') {
      // set headers on context response (works for Hono)
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Methods', CORS_METHODS);
      c.header('Access-Control-Allow-Headers', CORS_HEADERS);
      c.header('Access-Control-Max-Age', CORS_MAX_AGE);
      c.header('Vary', 'Origin');
      if (CORS_ALLOW_CREDENTIALS === 'true') {
        c.header('Access-Control-Allow-Credentials', 'true');
      }
      // return nothing because framework will send c.res
      return;
    }
  } catch (e) {
    // ignore and fallback
    console.warn('Failed to set CORS headers via context API, falling back to building Response manually:', e);
  }

  // Case C: fallback build Response from c.body / c.status
  const body = c.body ?? null;
  const status = c.status ?? 200;
  const headers = new Headers();
  applyCorsToHeaders(headers, origin);
  return new Response(body, { status, headers });
}

export { cors_middleware };
