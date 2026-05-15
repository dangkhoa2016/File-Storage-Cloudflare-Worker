// KV-backed cache for public file metadata lookups.
//
// Key format:  cache:public_file:{sanitized_name}
// Value format: JSON string of the file metadata row.
// TTL default: 300 seconds (5 minutes).
//
// This reduces D1 query load for repeated public file accesses.

const CACHE_KEY_PREFIX = 'cache:public_file:';
const DEFAULT_TTL_SECONDS = 300;

function cache_key_for_name(name) {
  return `${CACHE_KEY_PREFIX}${name}`;
}

async function get_cached_public_file(kv, name) {
  if (!kv) return null;

  try {
    const raw = await kv.get(cache_key_for_name(name), 'json');
    return raw ?? null;
  } catch {
    return null;
  }
}

async function cache_public_file(kv, name, file_row, ttl = DEFAULT_TTL_SECONDS) {
  if (!kv) return;

  try {
    await kv.put(cache_key_for_name(name), JSON.stringify(file_row), { expirationTtl: ttl });
  } catch {
    // KV write failure is non-fatal — the route will still work via D1.
  }
}

async function invalidate_cached_public_file(kv, name) {
  if (!kv) return;

  try {
    await kv.delete(cache_key_for_name(name));
  } catch {
    // Non-fatal.
  }
}

async function invalidate_cached_files_by_name(kv, name) {
  if (!kv) return;

  try {
    await kv.delete(cache_key_for_name(name));
  } catch {
    // Non-fatal.
  }
}

export {
  cache_key_for_name,
  get_cached_public_file,
  cache_public_file,
  invalidate_cached_public_file,
  invalidate_cached_files_by_name,
  DEFAULT_TTL_SECONDS,
};
