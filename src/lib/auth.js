// Bearer-token authentication middleware.
// Validates Authorization: Bearer <token> against configured auth tokens.
// On success: sets c.var.owner_id to the mapped user id.
// On failure: returns 401 Unauthorized.

import { send_error } from './errors.js';
import { log_debug } from './logger.js';

// Extracts the Bearer token from the Authorization header.
// Returns the token string or null.
function extract_bearer_token(authorization_header) {
  if (!authorization_header)
    return null;

  const parts = authorization_header.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer')
    return null;

  return parts[1] || null;
}

// Timing-safe string comparison to prevent timing attacks.
async function timing_safe_equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string')
    return false;

  // Encode both strings to Uint8Array and compare via SubtleCrypto.
  const encoder = new TextEncoder();
  const [key_a, key_b] = [encoder.encode(a), encoder.encode(b)];

  // Keys must have the same length for the HMAC trick to be meaningful.
  // We compare via HMAC(key, canonical_data) instead of raw bytes to
  // avoid leaking length via subtle timing differences.
  const hmac_key = await crypto.subtle.importKey(
    'raw',
    crypto.getRandomValues(new Uint8Array(32)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const [sig_a, sig_b] = await Promise.all([
    crypto.subtle.sign('HMAC', hmac_key, key_a),
    crypto.subtle.sign('HMAC', hmac_key, key_b)
  ]);

  const view_a = new Uint8Array(sig_a);
  const view_b = new Uint8Array(sig_b);

  if (view_a.length !== view_b.length)
    return false;

  let diff = 0;
  for (let i = 0; i < view_a.length; i++)
    diff |= view_a[i] ^ view_b[i];

  return diff === 0;
}

async function resolve_owner_id(provided_token, config) {
  const auth_tokens = config?.auth_tokens ?? [];

  for (const auth_token of auth_tokens) {
    const valid = await timing_safe_equal(provided_token, auth_token.token);
    if (valid)
      return auth_token.owner_id;
  }

  return null;
}

// Strict auth middleware — rejects unauthenticated requests.
async function require_auth(c, next) {
  const config = c.get('config');
  const auth_tokens = config?.auth_tokens ?? [];
  const auth_config_error = config?.auth_config_error ?? null;

  if (auth_config_error) {
    log_debug(c, 'auth.invalid_config', { error: auth_config_error });
    return send_error(c, 503, 'AUTH_NOT_CONFIGURED', 'Authentication is configured incorrectly on this server.');
  }

  if (auth_tokens.length === 0) {
    log_debug(c, 'auth.not_configured', { hint: 'Set API_TOKEN for a single user or API_TOKENS_JSON for multi-user auth.' });
    return send_error(c, 503, 'AUTH_NOT_CONFIGURED', 'Authentication is not configured on this server.');
  }

  const provided_token = extract_bearer_token(c.req.header('authorization'));

  if (!provided_token) {
    log_debug(c, 'auth.missing_token', { header: c.req.header('authorization') ?? '(absent)' });
    return send_error(c, 401, 'MISSING_TOKEN', 'Authorization header with Bearer token is required.');
  }

  const owner_id = await resolve_owner_id(provided_token, config);
  if (owner_id === null) {
    log_debug(c, 'auth.invalid_token', { provided_length: provided_token.length });
    return send_error(c, 401, 'INVALID_TOKEN', 'Invalid or expired token.');
  }

  log_debug(c, 'auth.ok', { owner_id });
  c.set('owner_id', owner_id);
  await next();
}

// Optional auth middleware — populates owner_id when a valid token is supplied,
// but does NOT block unauthenticated requests (used for public file downloads).
async function optional_auth(c, next) {
  const config = c.get('config');
  const provided_token = extract_bearer_token(c.req.header('authorization'));

  if (!provided_token) {
    await next();
    return;
  }

  if (config?.auth_config_error)
    return send_error(c, 503, 'AUTH_NOT_CONFIGURED', 'Authentication is configured incorrectly on this server.');

  const owner_id = await resolve_owner_id(provided_token, config);
  if (owner_id !== null)
    c.set('owner_id', owner_id);

  await next();
}

export { require_auth, optional_auth, extract_bearer_token };
