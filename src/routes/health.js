// Health check route.

function register_health_routes(app) {
  app.get('/health', (c) => c.json({ status: 'ok' }));
}

export { register_health_routes };
