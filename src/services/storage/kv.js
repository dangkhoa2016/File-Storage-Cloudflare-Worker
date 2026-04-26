// Cloudflare KV Storage Adapter (Phase 2 — stub).
// Uses Cloudflare KV binding (env.FILE_KV) — no per-request credentials needed.
// Note: KV is suited for small files (< 25 MB). Not recommended for large file storage.

import { make_object_key, not_implemented } from './base.js';

const ADAPTER_NAME = 'kv';

// ── Config ────────────────────────────────────────────────────────────────────

// KV is binding-only. No per-request credentials.
function extract_config(_c, _form_data) {
  return {};
}

function validate_config(_config) {
  return { valid: true };
}

// Verify that the KV namespace binding is present.
function validate_binding(env) {
  if (!env?.FILE_KV)
    return { valid: false, error: 'KV namespace binding (FILE_KV) is not configured.' };

  return { valid: true };
}

// ── Operations (Phase 2) ──────────────────────────────────────────────────────

async function upload(_env, _config, file_id, _stream, _meta) {
  // KV does not support streaming writes natively; full buffering is required.
  // Implement in Phase 2 when explicitly targeting KV for small-file use cases.
  void make_object_key(file_id); // key format preview — used in Phase 2 implementation
  not_implemented(ADAPTER_NAME, 'upload');
}

async function get_object(_env, _config, _external_id, _range_header) {
  not_implemented(ADAPTER_NAME, 'get_object');
}

async function delete_object(_env, _config, _external_id) {
  not_implemented(ADAPTER_NAME, 'delete_object');
}

export default {
  name: ADAPTER_NAME,
  extract_config,
  validate_config,
  validate_binding,
  upload,
  get_object,
  delete_object,
};
