// Security headers applied to every response.

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '0',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=15552000; includeSubDomains',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin'
};

async function security_headers_middleware(c, next) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS))
    c.header(name, value);

  await next();
}

export { security_headers_middleware, SECURITY_HEADERS };
