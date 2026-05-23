// Runtime configuration parsed from Cloudflare Worker environment bindings.

function parse_boolean(value, default_value = false) {
  if (value === undefined || value === null || value === '')
    return default_value;

  if (typeof value === 'boolean')
    return value;

  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function parse_integer(value, default_value) {
  if (value === undefined || value === null || value === '')
    return default_value;

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : default_value;
}

function parse_csv(value) {
  if (!value)
    return [];

  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function is_local_origin(origin) {
  try {
    const { hostname } = new URL(origin);
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

function get_runtime_config(env = {}) {
  const allowed_origins = parse_csv(env.ALLOWED_ORIGINS);
  const allowed_origins_set = new Set(allowed_origins);
  const storage_settings_master_key = typeof env.STORAGE_SETTINGS_MASTER_KEY === 'string' && env.STORAGE_SETTINGS_MASTER_KEY.trim()
    ? env.STORAGE_SETTINGS_MASTER_KEY.trim()
    : null;
  const max_upload_size_bytes = parse_integer(env.MAX_UPLOAD_SIZE_BYTES, 10 * 1024 * 1024);

  return {
    allowed_origins,
    log_level: env.LOG_LEVEL ?? 'info',
    structured_logging_enabled: parse_boolean(env.ENABLE_STRUCTURED_LOGGING, true),
    max_upload_size_bytes,
    // Cap for the POST /files/:id/duplicate endpoint. Defaults to the upload cap.
    max_duplicate_size_bytes: parse_integer(env.MAX_DUPLICATE_SIZE_BYTES, max_upload_size_bytes),
    // When enabled, downloads probe sibling replicas if the primary provider fails.
    replica_failover_enabled: parse_boolean(env.REPLICA_FAILOVER_ENABLED, true),
    storage_settings_master_key,

    is_origin_allowed(origin) {
      if (!origin)
        return false;

      // Always allow localhost in development.
      if (allowed_origins.length === 0 || is_local_origin(origin))
        return true;

      return allowed_origins_set.has(origin);
    }
  };
}

export { get_runtime_config };
