// D1 Inline Content Adapter.
// Stores raw text file content directly in the `file_contents` D1 table.
// No external provider credentials required — only the FILE_DB binding.
//
// Limitations:
//   - Text content only (UTF-8). Binary files are stored as base64 strings.
//   - D1 row size ≈ 1 MB. Not suited for large files.
//   - Range requests are not supported (full content is always returned).

import { is_debug_d1, is_debug_sql } from '../../config/debug.js';

const ADAPTER_NAME = 'd1';

function log_d1(env, event, fields = {}) {
  if (!is_debug_d1(env)) return;
  const parts = ['[D1]', event];
  const extras = Object.entries(fields).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
  if (extras) parts.push(extras);
  console.log(parts.join(' '));
}

function log_sql(env, sql, params = []) {
  if (!is_debug_sql(env)) return;
  console.log('[SQL]', sql.replace(/\s+/g, ' ').trim());
  if (params.length) console.log('[SQL params]', params);
}

// ── Config ────────────────────────────────────────────────────────────────────

// No per-request credentials. D1 is a binding-only adapter.
function extract_config(_c, _form_data) {
  return {};
}

function validate_config(_config) {
  return { valid: true };
}

function validate_binding(env) {
  if (!env?.FILE_DB)
    return { valid: false, error: 'D1 database binding (FILE_DB) is not configured.' };

  return { valid: true };
}

// ── Upload ────────────────────────────────────────────────────────────────────

// Reads the entire stream into a UTF-8 string and writes it to file_contents.
// Binary content is encoded as base64 to survive text-only D1 storage.
async function upload(env, _config, file_id, stream, meta) {
  const content_type = meta?.content_type ?? 'application/octet-stream';
  const is_text = content_type.startsWith('text/') || content_type === 'application/json';

  log_d1(env, 'upload.start', { file_id, content_type, is_text });

  const buffer = await new Response(stream).arrayBuffer();

  let stored_content;
  if (is_text) {
    stored_content = new TextDecoder().decode(buffer);
  } else {
    // Base64-encode binary content so it survives as SQLite TEXT.
    stored_content = btoa(String.fromCharCode(...new Uint8Array(buffer)));
  }

  log_d1(env, 'upload.storing', { file_id, stored_bytes: stored_content.length });

  const upload_sql = 'INSERT OR REPLACE INTO file_contents (file_id, content) VALUES (?, ?)';
  log_sql(env, upload_sql, [file_id, `<${stored_content.length} chars>`]);
  await env.FILE_DB.prepare(upload_sql).bind(file_id, stored_content).run();

  log_d1(env, 'upload.complete', { file_id });

  // external_id = file_id — the content is located by the file's own ID.
  return { external_id: file_id };
}

// ── Download ──────────────────────────────────────────────────────────────────

// Fetches the stored content and returns a streamable object.
// `range_header` is intentionally ignored — Range is not supported for D1 content.
async function get_object(env, _config, external_id, _range_header) {
  log_d1(env, 'get_object.start', { external_id });

  const select_sql = 'SELECT content FROM file_contents WHERE file_id = ?';
  log_sql(env, select_sql, [external_id]);
  const row = await env.FILE_DB.prepare(select_sql).bind(external_id).first();

  if (!row) {
    log_d1(env, 'get_object.not_found', { external_id });
    return null;
  }

  const bytes = new TextEncoder().encode(row.content);
  log_d1(env, 'get_object.found', { external_id, size: bytes.byteLength });

  return {
    body: new Response(bytes).body,
    size: bytes.byteLength,
    // Signal the download handler that Range is not supported.
    supports_range: false,
  };
}

// ── Delete ────────────────────────────────────────────────────────────────────

async function delete_object(env, _config, external_id) {
  log_d1(env, 'delete_object.start', { external_id });

  const delete_sql = 'DELETE FROM file_contents WHERE file_id = ?';
  log_sql(env, delete_sql, [external_id]);
  await env.FILE_DB.prepare(delete_sql).bind(external_id).run();

  log_d1(env, 'delete_object.complete', { external_id });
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
