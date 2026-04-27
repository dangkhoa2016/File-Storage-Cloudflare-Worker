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

function normalize_auth_token(owner_id_value, token_value) {
  const owner_id = Number.parseInt(owner_id_value, 10);
  const token = typeof token_value === 'string' ? token_value.trim() : '';

  if (!Number.isInteger(owner_id) || owner_id <= 0 || !token)
    return null;

  return { owner_id, token };
}

function parse_auth_tokens(value) {
  if (!value)
    return { tokens: [], error: null };

  try {
    const parsed = JSON.parse(value);
    const tokens = [];

    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        const normalized = normalize_auth_token(entry?.owner_id, entry?.token);
        if (!normalized)
          return { tokens: [], error: 'API_TOKENS_JSON entries must include a positive integer owner_id and a non-empty token.' };

        tokens.push(normalized);
      }
    } else if (parsed && typeof parsed === 'object') {
      for (const [owner_id, token] of Object.entries(parsed)) {
        const normalized = normalize_auth_token(owner_id, token);
        if (!normalized)
          return { tokens: [], error: 'API_TOKENS_JSON object entries must map a positive integer owner id to a non-empty token.' };

        tokens.push(normalized);
      }
    } else {
      return { tokens: [], error: 'API_TOKENS_JSON must be a JSON object or array.' };
    }

    return { tokens, error: null };
  } catch {
    return { tokens: [], error: 'API_TOKENS_JSON must be valid JSON.' };
  }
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
  const api_token = typeof env.API_TOKEN === 'string' && env.API_TOKEN.trim()
    ? env.API_TOKEN.trim()
    : null;
  const parsed_auth_tokens = parse_auth_tokens(env.API_TOKENS_JSON);
  const auth_tokens = [...parsed_auth_tokens.tokens];

  if (api_token && !auth_tokens.some((entry) => entry.owner_id === 1 && entry.token === api_token))
    auth_tokens.unshift({ owner_id: 1, token: api_token });

  return {
    allowed_origins,
    log_level: env.LOG_LEVEL ?? 'info',
    structured_logging_enabled: parse_boolean(env.ENABLE_STRUCTURED_LOGGING, true),
    max_upload_size_bytes: parse_integer(env.MAX_UPLOAD_SIZE_BYTES, 10 * 1024 * 1024),
    api_token,
    auth_tokens,
    auth_config_error: auth_tokens.length > 0 ? null : parsed_auth_tokens.error,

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
