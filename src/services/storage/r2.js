// R2 Storage Adapter.
// Uses Cloudflare R2 binding (env.FILE_BUCKET) — no per-request credentials needed.

import { parse_range_header, make_object_key } from './base.js';

const ADAPTER_NAME = 'r2';

// ── Config ────────────────────────────────────────────────────────────────────

// R2 is binding-only. No per-request credentials to extract.
function extract_config(_c, _form_data) {
  return {};
}

// No required credential fields.
function validate_config(_config) {
  return { valid: true };
}

// Verify that the R2 bucket binding is present in the Worker env.
function validate_binding(env) {
  if (!env?.FILE_BUCKET)
    return { valid: false, error: 'R2 bucket binding (FILE_BUCKET) is not configured.' };

  return { valid: true };
}

// ── Operations ────────────────────────────────────────────────────────────────

// Stream-upload a file into R2.
// Returns { external_id: string } on success.
async function upload(env, _provider_config, file_id, stream, { content_type, size, checksum } = {}) {
  const bucket = env.FILE_BUCKET;
  const key = make_object_key(file_id);

  const http_metadata = {};
  if (content_type)
    http_metadata.contentType = content_type;

  const put_options = { httpMetadata: http_metadata };

  if (checksum)
    put_options.sha256 = checksum;

  if (size !== undefined && size !== null)
    put_options.contentLength = size;

  await bucket.put(key, stream, put_options);

  return { external_id: key };
}

// Fetch an R2 object for streaming download.
// Returns the R2 object ({ body, size, ... }) or null if not found.
async function get_object(env, _provider_config, external_id, range_header = null) {
  const bucket = env.FILE_BUCKET;
  const options = {};

  if (range_header) {
    const parsed = parse_range_header(range_header);
    if (parsed)
      options.range = parsed;
  }

  return bucket.get(external_id, options);
}

// Permanently delete an object from R2.
async function delete_object(env, _provider_config, external_id) {
  await env.FILE_BUCKET.delete(external_id);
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
