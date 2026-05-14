// Cloudflare Worker entrypoint — File Storage Gateway (Phase 1 MVP).
// Stack: Hono.js + Cloudflare R2 (storage) + Cloudflare D1 (metadata).

import { Hono } from 'hono';
import { get_runtime_config } from './config/env.js';
import { security_headers_middleware } from './lib/security_headers.js';
import { logger_middleware, log_error } from './lib/logger.js';
import { cors_middleware } from './lib/cors.js';
import { send_error, ERROR_CODES as EC } from './lib/errors.js';
import { register_health_routes } from './routes/health.js';
import { register_file_routes } from './routes/files.js';

function build_app({ config: injected_config } = {}) {
  const app = new Hono();

  // 1. Config — must run first so downstream middleware can read it.
  app.use('*', async (c, next) => {
    const config = injected_config ?? get_runtime_config(c.env ?? {});
    c.set('config', config);
    await next();
  });

  // 2. Security headers — applied to every response.
  app.use('*', security_headers_middleware);

  // 3. Request logging + X-Request-Id header.
  app.use('*', logger_middleware);

  // 4. CORS — reads config.is_origin_allowed; handles preflight.
  app.use('*', cors_middleware);

  register_health_routes(app);
  register_file_routes(app);

  app.notFound((c) => send_error(c, 404, EC.ROUTE_NOT_FOUND, '404 Route not found.'));

  app.onError((error, c) => {
    log_error(c, 'app.unhandled_error', { message: error.message, code: error.code });
    const status_code = error.statusCode >= 400 ? error.statusCode : 500;
    const code = error.code || (status_code === 500 ? 'INTERNAL_SERVER_ERROR' : 'REQUEST_ERROR');
    const message = status_code === 500 ? '500 Internal Server Error.' : error.message;
    return send_error(c, status_code, code, message);
  });

  return app;
}

const app = build_app();

export { app, build_app };
export default app;
