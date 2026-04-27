// AWS S3 Storage Adapter.
// Uses AWS Signature Version 4 (SigV4) via SubtleCrypto — no external dependencies.
// Supports path-style endpoint: https://s3.<region>.amazonaws.com/<bucket>/<key>
//
// Credentials priority (highest → lowest):
//   1. Worker env vars: S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION, S3_BUCKET_NAME
//   2. Per-request form fields (multipart upload)
//   3. Per-request HTTP headers
//
// Per-request form field    │ HTTP header equivalent
// ──────────────────────────┼──────────────────────────────
// s3_access_key_id          │ x-s3-access-key-id
// s3_secret_access_key      │ x-s3-secret-access-key
// s3_region                 │ x-s3-region
// s3_bucket_name            │ x-s3-bucket-name
//
// external_id format: "<bucket_name>/<object_key>"

import { pick, check_required, make_object_key } from './base.js';
import { sign_aws_request, get_amz_dates, EMPTY_PAYLOAD_HASH } from './aws_sigv4.js';

const ADAPTER_NAME = 's3';

// ── Strict format validators ──────────────────────────────────────────────────

// AWS access key IDs are 20 uppercase alphanumeric characters (AKIA…, ASIA…, AROA…).
const ACCESS_KEY_RE = /^[A-Z0-9]{16,128}$/;
// AWS regions: lowercase, hyphen-separated (e.g. us-east-1, ap-southeast-2, eu-central-1).
const REGION_RE     = /^[a-z]{1,6}(-[a-z0-9]+){1,4}$/;
// S3 bucket names: 3-63 lowercase alphanumeric + hyphens; start and end with alphanumeric.
const BUCKET_RE     = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

// ── Config ────────────────────────────────────────────────────────────────────

function extract_request_config(c, form_data = null) {
  return {
    access_key_id: pick(form_data, 's3_access_key_id', c, 'x-s3-access-key-id') || null,
    secret_access_key: pick(form_data, 's3_secret_access_key', c, 'x-s3-secret-access-key') || null,
    region: pick(form_data, 's3_region', c, 'x-s3-region') || null,
    bucket_name: pick(form_data, 's3_bucket_name', c, 'x-s3-bucket-name') || null,
  };
}

// Credentials from env take priority over per-request values to prevent credential injection.
function extract_config(c, form_data = null) {
  const env = c.env ?? {};
  const request_config = extract_request_config(c, form_data);
  return {
    access_key_id:     env.S3_ACCESS_KEY_ID     || request_config.access_key_id || null,
    secret_access_key: env.S3_SECRET_ACCESS_KEY || request_config.secret_access_key || null,
    region:            env.S3_REGION            || request_config.region || null,
    bucket_name:       env.S3_BUCKET_NAME       || request_config.bucket_name || null,
  };
}

function validate_config(config) {
  // 1. Presence check.
  const base = check_required(config, ['access_key_id', 'secret_access_key', 'region', 'bucket_name'], ADAPTER_NAME);
  if (!base.valid) return base;

  // 2. Strict format check.
  const errors = [];

  if (!ACCESS_KEY_RE.test(config.access_key_id))
    errors.push('"access_key_id" must be a valid AWS access key ID (16-128 uppercase alphanumeric, e.g. AKIAIOSFODNN7EXAMPLE).');

  if (config.secret_access_key.length < 40)
    errors.push('"secret_access_key" must be at least 40 characters.');

  if (!REGION_RE.test(config.region))
    errors.push(`"region" must be a valid AWS region (e.g. us-east-1, ap-southeast-2). Got: "${config.region}".`);

  if (!BUCKET_RE.test(config.bucket_name))
    errors.push('"bucket_name" must be 3-63 lowercase alphanumeric characters or hyphens, starting and ending with alphanumeric.');

  return errors.length > 0 ? { valid: false, missing: errors } : { valid: true };
}

// S3 uses per-request / env credentials — no Cloudflare Worker binding needed.
function validate_binding(_env) {
  return { valid: true };
}

// ── Internal helpers ──────────────────────────────────────────────────────────

const s3_endpoint = (region) => `s3.${region}.amazonaws.com`;

const make_external_id = (bucket, key) => `${bucket}/${key}`;

function parse_external_id(external_id) {
  const idx = external_id.indexOf('/');
  return { bucket: external_id.slice(0, idx), key: external_id.slice(idx + 1) };
}

// Builds signed request headers for an S3 call.
//
// signing_headers: lowercase key→value pairs to include in canonical signing
//   (must include 'host' and 'x-amz-content-sha256').
//   'host' is excluded from the returned fetch headers (set automatically from URL).
//
// Returns sendable fetch headers with Authorization and x-amz-date injected.
async function build_auth_headers(method, path, signing_headers, payload_hash, config) {
  const { amz_date, date_stamp } = get_amz_dates();

  // Inject x-amz-date so it gets signed.
  const all = { ...signing_headers, 'x-amz-date': amz_date };

  const sorted_entries = Object.entries(all).sort(([a], [b]) => a.localeCompare(b));
  const canonical_headers   = sorted_entries.map(([k, v]) => `${k}:${v}`).join('\n') + '\n';
  const signed_headers_list = sorted_entries.map(([k]) => k).join(';');

  const { authorization } = await sign_aws_request({
    method,
    path,
    canonical_headers,
    signed_headers_list,
    payload_hash,
    access_key_id:     config.access_key_id,
    secret_access_key: config.secret_access_key,
    region:            config.region,
    service:           's3',
    amz_date,
    date_stamp,
  });

  // 'host' is a forbidden fetch header — strip it; set automatically from URL.
  // eslint-disable-next-line no-unused-vars
  const { host, ...sendable } = all;
  return { ...sendable, Authorization: authorization };
}

// ── Operations ────────────────────────────────────────────────────────────────

// Stream-upload to S3 PutObject. Requires Content-Length (size must be known).
async function upload(_env, config, file_id, stream, { content_type, size, checksum } = {}) {
  if (size == null)
    throw new Error('[s3] Content-Length is required for S3 uploads. Provide a Content-Length header or use multipart/form-data.');

  const { region, bucket_name } = config;
  const host       = s3_endpoint(region);
  const object_key = make_object_key(file_id);
  const path       = `/${bucket_name}/${object_key}`;
  const mime       = content_type || 'application/octet-stream';

  const signing_headers = {
    'content-type':          mime,
    'host':                  host,
    'x-amz-content-sha256':  'UNSIGNED-PAYLOAD',
  };
  if (checksum) signing_headers['x-amz-checksum-sha256'] = checksum;

  const auth_headers = await build_auth_headers('PUT', path, signing_headers, 'UNSIGNED-PAYLOAD', config);
  // Content-Length is not signed but must be sent so S3 accepts the body.
  auth_headers['Content-Length'] = String(size);

  const response = await fetch(`https://${host}${path}`, {
    method:  'PUT',
    headers: auth_headers,
    body:    stream,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '(no response body)');
    throw new Error(`[s3] PutObject failed (${response.status}): ${body}`);
  }

  return { external_id: make_external_id(bucket_name, object_key) };
}

// Download from S3 GetObject. Supports Range header for resume / video streaming.
async function get_object(_env, config, external_id, range_header = null) {
  const { region } = config;
  const { bucket, key } = parse_external_id(external_id);
  const host = s3_endpoint(region);
  const path = `/${bucket}/${key}`;

  const signing_headers = {
    'host':                 host,
    'x-amz-content-sha256': EMPTY_PAYLOAD_HASH,
  };
  if (range_header) signing_headers['range'] = range_header;

  const auth_headers = await build_auth_headers('GET', path, signing_headers, EMPTY_PAYLOAD_HASH, config);

  const response = await fetch(`https://${host}${path}`, {
    method:  'GET',
    headers: auth_headers,
  });

  if (response.status === 404) return null;

  if (!response.ok) {
    const body = await response.text().catch(() => '(no response body)');
    throw new Error(`[s3] GetObject failed (${response.status}): ${body}`);
  }

  const content_length = response.headers.get('content-length');
  return {
    body: response.body,
    size: content_length ? Number.parseInt(content_length, 10) : null,
  };
}

// Permanently delete an S3 object.
async function delete_object(_env, config, external_id) {
  const { region } = config;
  const { bucket, key } = parse_external_id(external_id);
  const host = s3_endpoint(region);
  const path = `/${bucket}/${key}`;

  const signing_headers = {
    'host':                 host,
    'x-amz-content-sha256': EMPTY_PAYLOAD_HASH,
  };

  const auth_headers = await build_auth_headers('DELETE', path, signing_headers, EMPTY_PAYLOAD_HASH, config);

  const response = await fetch(`https://${host}${path}`, {
    method:  'DELETE',
    headers: auth_headers,
  });

  // S3 DeleteObject returns 204 on success; 404 on already-deleted (treat as success).
  if (!response.ok && response.status !== 204 && response.status !== 404) {
    const body = await response.text().catch(() => '(no response body)');
    throw new Error(`[s3] DeleteObject failed (${response.status}): ${body}`);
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
