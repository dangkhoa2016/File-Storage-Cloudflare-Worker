// Cloudflare KV Storage Adapter.
// Stores file content as an ArrayBuffer in a KV namespace (binding: FILE_KV).
// Suitable for files up to 25 MB. Supports binary and text content.
// No per-request credentials required — binding-only adapter.
//
// Key format: "files/<file_id>"
// Range requests: supported via manual byte slicing (KV has no native range API).

import { make_object_key, parse_range_header } from './base.js';

const ADAPTER_NAME = 'kv';

// ── Config ────────────────────────────────────────────────────────────────────

function extract_config(_c, _form_data) {
  return {};
}

function validate_config(_config) {
  return { valid: true };
}

function validate_binding(env) {
  if (!env?.FILE_KV)
    return { valid: false, error: 'KV namespace binding (FILE_KV) is not configured.' };

  return { valid: true };
}

// ── Upload ────────────────────────────────────────────────────────────────────

// Buffers the full stream and writes it to KV as an ArrayBuffer.
async function upload(env, _config, file_id, stream, _meta) {
  const buffer = await new Response(stream).arrayBuffer();
  const key = make_object_key(file_id);

  await env.FILE_KV.put(key, buffer);

  return { external_id: key };
}

// ── Download ──────────────────────────────────────────────────────────────────

// Fetches the stored ArrayBuffer and returns a streamable response object.
// Range slicing is done in-memory since KV has no native range API.
async function get_object(env, _config, external_id, range_header) {
  const buffer = await env.FILE_KV.get(external_id, { type: 'arrayBuffer' });
  if (!buffer)
    return null;

  const range = range_header ? parse_range_header(range_header) : null;

  let slice = buffer;
  if (range) {
    const total = buffer.byteLength;
    if (range.suffix !== undefined) {
      slice = buffer.slice(Math.max(0, total - range.suffix));
    } else {
      const start = range.offset ?? 0;
      const end = range.length !== undefined ? start + range.length : total;
      slice = buffer.slice(start, Math.min(end, total));
    }
  }

  return {
    body: new Response(slice).body,
    size: slice.byteLength,
    supports_range: true,
  };
}

// ── Delete ────────────────────────────────────────────────────────────────────

async function delete_object(env, _config, external_id) {
  await env.FILE_KV.delete(external_id);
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

