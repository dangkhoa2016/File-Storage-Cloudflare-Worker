// D1 User Storage Settings Service.
// Stores per-user provider credentials/config for storage adapters that need them.

import { is_debug_sql } from '../config/debug.js';

const ENCRYPTION_VERSION = 1;
const ENCRYPTION_ALGORITHM = 'AES-GCM';
const ENCRYPTION_IV_BYTES = 12;
const text_encoder = new TextEncoder();
const text_decoder = new TextDecoder();

function log_sql(env, sql, params = []) {
  if (!is_debug_sql(env)) return;
  console.log('[SQL]', sql.replace(/\s+/g, ' ').trim());
  if (params.length) console.log('[SQL params]', params);
}

function normalize_storage_config(config = {}) {
  const normalized = {};

  for (const [key, value] of Object.entries(config)) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed)
        normalized[key] = trimmed;
      continue;
    }

    if (value !== null && value !== undefined)
      normalized[key] = value;
  }

  return normalized;
}

function resolve_storage_settings_master_key(env = {}, runtime_config = null) {
  const config_value = runtime_config?.storage_settings_master_key;
  if (typeof config_value === 'string' && config_value.trim())
    return config_value.trim();

  const env_value = env?.STORAGE_SETTINGS_MASTER_KEY;
  if (typeof env_value === 'string' && env_value.trim())
    return env_value.trim();

  return null;
}

function bytes_to_base64(bytes) {
  let binary = '';

  for (const byte of bytes)
    binary += String.fromCharCode(byte);

  return btoa(binary);
}

function base64_to_bytes(base64_value) {
  const binary = atob(base64_value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);

  return bytes;
}

function is_encrypted_payload(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    value.v === ENCRYPTION_VERSION &&
    value.alg === ENCRYPTION_ALGORITHM &&
    typeof value.iv === 'string' &&
    typeof value.ciphertext === 'string'
  );
}

async function import_master_key(master_key) {
  if (!globalThis.crypto?.subtle)
    throw new Error('Web Crypto API is not available.');

  const digest = await globalThis.crypto.subtle.digest('SHA-256', text_encoder.encode(master_key));
  return globalThis.crypto.subtle.importKey('raw', digest, ENCRYPTION_ALGORITHM, false, ['encrypt', 'decrypt']);
}

async function encrypt_storage_config(config, master_key) {
  const key = await import_master_key(master_key);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(ENCRYPTION_IV_BYTES));
  const plaintext = text_encoder.encode(JSON.stringify(config));
  const ciphertext = await globalThis.crypto.subtle.encrypt({ name: ENCRYPTION_ALGORITHM, iv }, key, plaintext);

  return JSON.stringify({
    v: ENCRYPTION_VERSION,
    alg: ENCRYPTION_ALGORITHM,
    iv: bytes_to_base64(iv),
    ciphertext: bytes_to_base64(new Uint8Array(ciphertext)),
  });
}

async function decrypt_storage_config(payload, master_key) {
  const key = await import_master_key(master_key);
  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: ENCRYPTION_ALGORITHM, iv: base64_to_bytes(payload.iv) },
    key,
    base64_to_bytes(payload.ciphertext)
  );

  return JSON.parse(text_decoder.decode(decrypted));
}

async function deserialize_storage_config(serialized_config, master_key, { user_id, storage_type }) {
  const parsed = JSON.parse(serialized_config);

  if (is_encrypted_payload(parsed)) {
    if (!master_key) {
      console.warn('Stored provider config is encrypted but STORAGE_SETTINGS_MASTER_KEY is not configured', { user_id, storage_type });
      return null;
    }

    const decrypted_config = await decrypt_storage_config(parsed, master_key);
    return normalize_storage_config(decrypted_config);
  }

  return normalize_storage_config(parsed);
}

function merge_storage_config(primary_config = {}, fallback_config = null) {
  const merged = { ...normalize_storage_config(fallback_config ?? {}) };

  for (const [key, value] of Object.entries(primary_config ?? {})) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed)
        merged[key] = trimmed;
      continue;
    }

    if (value !== null && value !== undefined)
      merged[key] = value;
  }

  return merged;
}

async function get_user_storage_settings(env, db, user_id, storage_type, { runtime_config = null } = {}) {
  const sql = `SELECT config_json FROM user_storage_settings WHERE user_id = ? AND storage_type = ? LIMIT 1`;
  log_sql(env, sql, [user_id, storage_type]);
  const result = await db.prepare(sql).bind(user_id, storage_type).first();

  if (!result?.config_json)
    return null;

  try {
    const master_key = resolve_storage_settings_master_key(env, runtime_config);
    return await deserialize_storage_config(result.config_json, master_key, { user_id, storage_type });
  } catch (error) {
    console.warn('Failed to parse stored provider config', { user_id, storage_type, error: error.message });
    return null;
  }
}

async function upsert_user_storage_settings(env, db, { user_id, storage_type, config }, { runtime_config = null } = {}) {
  const normalized_config = normalize_storage_config(config);

  if (Object.keys(normalized_config).length === 0)
    return false;

  const master_key = resolve_storage_settings_master_key(env, runtime_config);
  if (!master_key) {
    console.warn('Skipping provider config persistence because STORAGE_SETTINGS_MASTER_KEY is not configured', { user_id, storage_type });
    return false;
  }

  const config_json = await encrypt_storage_config(normalized_config, master_key);
  const sql = `INSERT INTO user_storage_settings (user_id, storage_type, config_json)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, storage_type)
     DO UPDATE SET config_json = excluded.config_json, updated_at = CURRENT_TIMESTAMP`;
  const params = [user_id, storage_type, config_json];
  log_sql(env, sql, params);
  await db.prepare(sql).bind(...params).run();
  return true;
}

export { get_user_storage_settings, merge_storage_config, normalize_storage_config, upsert_user_storage_settings };