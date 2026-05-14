// Bearer-token authentication middleware.
// Validates Authorization: Bearer <token> against the `users` table in D1.
// On success: sets c.var.owner_id to the authenticated user id.
// On failure: returns 401 Unauthorized.

import { send_error, ERROR_CODES as EC } from './errors.js';
import { log_debug, log_error } from './logger.js';
import { find_active_user_by_token } from '../services/d1_users.js';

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

async function resolve_authenticated_user(c, provided_token) {
  const db = c.env?.FILE_DB;

  if (!db)
    return { error_response: send_error(c, 503, EC.DB_NOT_CONFIGURED, 'Database binding (FILE_DB) is required for authentication.') };

  try {
    const user = await find_active_user_by_token(db, provided_token);
    return { user };
  } catch (error) {
    log_error(c, 'auth.lookup_failed', { error: error.message });
    return {
      error_response: send_error(c, 503, EC.AUTH_NOT_CONFIGURED, 'Users table is not configured. Run D1 migrations for authentication.')
    };
  }
}

// Strict auth middleware — rejects unauthenticated requests.
async function require_auth(c, next) {
  const provided_token = extract_bearer_token(c.req.header('authorization'));

  if (!provided_token) {
    log_debug(c, 'auth.missing_token', { header: c.req.header('authorization') ?? '(absent)' });
    return send_error(c, 401, EC.MISSING_TOKEN, 'Authorization header with Bearer token is required.');
  }

  const { user, error_response } = await resolve_authenticated_user(c, provided_token);
  if (error_response)
    return error_response;

  if (!user) {
    log_debug(c, 'auth.invalid_token', { provided_length: provided_token.length });
    return send_error(c, 401, EC.INVALID_TOKEN, 'Invalid or expired token.');
  }

  log_debug(c, 'auth.ok', { owner_id: user.id });
  c.set('owner_id', user.id);
  c.set('user', user);
  await next();
}

// Optional auth middleware — populates owner_id when a valid token is supplied,
// but does NOT block unauthenticated requests (used for public file downloads).
async function optional_auth(c, next) {
  const provided_token = extract_bearer_token(c.req.header('authorization'));

  if (!provided_token) {
    await next();
    return;
  }

  const { user, error_response } = await resolve_authenticated_user(c, provided_token);
  if (error_response)
    return error_response;

  if (user) {
    c.set('owner_id', user.id);
    c.set('user', user);
  }

  await next();
}

export { require_auth, optional_auth, extract_bearer_token };
