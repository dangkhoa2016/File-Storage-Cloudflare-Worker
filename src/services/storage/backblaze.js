// Backblaze B2 Storage Adapter.
// Uses Backblaze B2 Native API v2.
// Every operation calls b2_authorize_account first (no cross-request caching needed).
//
// Credentials priority (highest → lowest):
//   1. Worker env vars: B2_APPLICATION_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET_ID
//   2. Per-request form fields (multipart upload)
//   3. Per-request HTTP headers
//
// Per-request form field       │ HTTP header equivalent
// ─────────────────────────────┼──────────────────────────────────
// b2_application_key_id        │ x-b2-application-key-id
// b2_application_key           │ x-b2-application-key
// b2_bucket_id                 │ x-b2-bucket-id
//
// external_id format: "<fileId>:<fileKey>"
//   fileId  — returned by B2 on upload, used for download-by-id and delete
//   fileKey — object key path (files/<uuid>), used as B2 fileName

import { pick, check_required, make_object_key } from './base.js';

const ADAPTER_NAME   = 'backblaze';
const B2_AUTH_URL    = 'https://api.backblazeb2.com/b2api/v2/b2_authorize_account';
const B2_API_VERSION = 'v2';

// ── Strict format validators ──────────────────────────────────────────────────

// B2 application key IDs: account ID prefix (12 chars) + suffix. Min 12 alphanumeric.
const B2_KEY_ID_RE  = /^[a-zA-Z0-9]{12,}$/;
// B2 application keys: base64url chars, min 25.
const B2_APP_KEY_RE = /^[A-Za-z0-9+/]{25,}$/;
// B2 bucket IDs: 24 alphanumeric chars (hex-like).
const B2_BUCKET_RE  = /^[a-zA-Z0-9]{16,32}$/;

// ── Config ────────────────────────────────────────────────────────────────────

function extract_request_config(c, form_data = null) {
  return {
    application_key_id: pick(form_data, 'b2_application_key_id', c, 'x-b2-application-key-id') || null,
    application_key: pick(form_data, 'b2_application_key', c, 'x-b2-application-key') || null,
    bucket_id: pick(form_data, 'b2_bucket_id', c, 'x-b2-bucket-id') || null,
  };
}

// Env vars take priority to prevent credential injection.
function extract_config(c, form_data = null) {
  const env = c.env ?? {};
  const request_config = extract_request_config(c, form_data);
  return {
    application_key_id: env.B2_APPLICATION_KEY_ID || request_config.application_key_id || null,
    application_key:    env.B2_APPLICATION_KEY    || request_config.application_key || null,
    bucket_id:          env.B2_BUCKET_ID          || request_config.bucket_id || null,
  };
}

function validate_config(config) {
  // 1. Presence check.
  const base = check_required(config, ['application_key_id', 'application_key', 'bucket_id'], ADAPTER_NAME);
  if (!base.valid) return base;

  // 2. Strict format check.
  const errors = [];

  if (!B2_KEY_ID_RE.test(config.application_key_id))
    errors.push('"application_key_id" must be at least 12 alphanumeric characters.');

  if (!B2_APP_KEY_RE.test(config.application_key))
    errors.push('"application_key" must be at least 25 base64 characters.');

  if (!B2_BUCKET_RE.test(config.bucket_id))
    errors.push('"bucket_id" must be 16-32 alphanumeric characters (e.g. e73ede9969c84cb682f906).');

  return errors.length > 0 ? { valid: false, missing: errors } : { valid: true };
}

// B2 uses per-request / env credentials — no Cloudflare Worker binding needed.
function validate_binding(_env) {
  return { valid: true };
}

// ── B2 API helpers ────────────────────────────────────────────────────────────

// Step 1 of every B2 operation: authorize and get endpoint URLs + token.
// Returns { auth_token, api_url, download_url }
async function b2_authorize(application_key_id, application_key) {
  const credentials = btoa(`${application_key_id}:${application_key}`);

  const response = await fetch(B2_AUTH_URL, {
    method:  'GET',
    headers: { Authorization: `Basic ${credentials}` },
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '(no body)');
    throw new Error(`[backblaze] b2_authorize_account failed (${response.status}): ${body}`);
  }

  const data = await response.json();
  return {
    auth_token:   data.authorizationToken,
    api_url:      data.apiUrl,
    download_url: data.downloadUrl,
  };
}

// Step 2 of upload: get an upload URL specific to the bucket.
// Returns { upload_url, upload_auth_token }
async function b2_get_upload_url(api_url, auth_token, bucket_id) {
  const response = await fetch(`${api_url}/b2api/${B2_API_VERSION}/b2_get_upload_url`, {
    method:  'POST',
    headers: {
      Authorization:  auth_token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ bucketId: bucket_id }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '(no body)');
    throw new Error(`[backblaze] b2_get_upload_url failed (${response.status}): ${body}`);
  }

  const data = await response.json();
  return { upload_url: data.uploadUrl, upload_auth_token: data.authorizationToken };
}

// external_id = "<fileId>:<fileKey>"
function make_external_id(file_id, file_key) {
  return `${file_id}:${file_key}`;
}

function parse_external_id(external_id) {
  const colon_idx = external_id.indexOf(':');
  return {
    file_id:  external_id.slice(0, colon_idx),
    file_key: external_id.slice(colon_idx + 1),
  };
}

// ── Operations ────────────────────────────────────────────────────────────────

// Stream-upload to B2. Content-Length must be known (B2 requirement).
// Uses X-Bz-Content-Sha1: do_not_verify for streaming without pre-computed SHA1.
// If a SHA-256 checksum is supplied by the client, it is forwarded as X-Bz-Info-sha256.
async function upload(_env, config, file_id, stream, { content_type, size, checksum } = {}) {
  if (size == null)
    throw new Error('[backblaze] Content-Length is required for Backblaze B2 uploads. Provide a Content-Length header or use multipart/form-data.');

  const { application_key_id, application_key, bucket_id } = config;

  // 1. Authorize.
  const { auth_token, api_url } = await b2_authorize(application_key_id, application_key);

  // 2. Get upload URL.
  const { upload_url, upload_auth_token } = await b2_get_upload_url(api_url, auth_token, bucket_id);

  // 3. Upload file via stream.
  const file_key      = make_object_key(file_id);
  const encoded_name  = encodeURIComponent(file_key);
  const mime          = content_type || 'application/octet-stream';

  const upload_headers = {
    Authorization:        upload_auth_token,
    'X-Bz-File-Name':     encoded_name,
    'Content-Type':       mime,
    'Content-Length':     String(size),
    'X-Bz-Content-Sha1':  'do_not_verify',
  };
  // Forward client-supplied SHA-256 checksum as custom B2 file info.
  if (checksum) upload_headers['X-Bz-Info-sha256'] = checksum;

  const response = await fetch(upload_url, {
    method:  'POST',
    headers: upload_headers,
    body:    stream,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '(no body)');
    throw new Error(`[backblaze] b2_upload_file failed (${response.status}): ${body}`);
  }

  const result = await response.json();
  return { external_id: make_external_id(result.fileId, file_key) };
}

// Download a B2 file by fileId. Supports Range header.
async function get_object(_env, config, external_id, range_header = null) {
  const { application_key_id, application_key } = config;
  const { file_id } = parse_external_id(external_id);

  // Authorize to obtain downloadUrl + valid auth token.
  const { auth_token, download_url } = await b2_authorize(application_key_id, application_key);

  const url = `${download_url}/b2api/${B2_API_VERSION}/b2_download_file_by_id?fileId=${encodeURIComponent(file_id)}`;

  const headers = { Authorization: auth_token };
  if (range_header) headers['Range'] = range_header;

  const response = await fetch(url, { method: 'GET', headers });

  if (response.status === 404) return null;

  if (!response.ok) {
    const body = await response.text().catch(() => '(no body)');
    throw new Error(`[backblaze] b2_download_file_by_id failed (${response.status}): ${body}`);
  }

  // B2 may send content-length or x-bz-content-length.
  const content_length =
    response.headers.get('content-length') ??
    response.headers.get('x-bz-content-length');

  return {
    body: response.body,
    size: content_length ? Number.parseInt(content_length, 10) : null,
  };
}

// Delete a B2 file version. Requires both fileId and fileName per B2 API.
async function delete_object(_env, config, external_id) {
  const { application_key_id, application_key } = config;
  const { file_id, file_key } = parse_external_id(external_id);

  const { auth_token, api_url } = await b2_authorize(application_key_id, application_key);

  const response = await fetch(`${api_url}/b2api/${B2_API_VERSION}/b2_delete_file_version`, {
    method:  'POST',
    headers: {
      Authorization:  auth_token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fileId: file_id, fileName: file_key }),
  });

  // 404 means the file is already gone — treat as success.
  if (!response.ok && response.status !== 404) {
    const body = await response.text().catch(() => '(no body)');
    throw new Error(`[backblaze] b2_delete_file_version failed (${response.status}): ${body}`);
  }
}

export default {
  name: ADAPTER_NAME,
  extract_config,
  extract_request_config,
  validate_config,
  validate_binding,
  upload,
  get_object,
  delete_object,
};
