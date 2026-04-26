// AWS S3 Storage Adapter (Phase 2 — stub).
// Credentials are supplied per-request via form fields or headers.
//
// Required fields: access_key_id, secret_access_key, region, bucket_name
//
// Form fields       │ Header equivalent
// ──────────────────┼─────────────────────────────
// s3_access_key_id  │ x-s3-access-key-id
// s3_secret_access_key │ x-s3-secret-access-key
// s3_region         │ x-s3-region
// s3_bucket_name    │ x-s3-bucket-name

import { pick, check_required, not_implemented } from './base.js';

const ADAPTER_NAME = 's3';

const REQUIRED_FIELDS = ['access_key_id', 'secret_access_key', 'region', 'bucket_name'];

// ── Config ────────────────────────────────────────────────────────────────────

function extract_config(c, form_data = null) {
  return {
    access_key_id:     pick(form_data, 's3_access_key_id',     c, 'x-s3-access-key-id'),
    secret_access_key: pick(form_data, 's3_secret_access_key', c, 'x-s3-secret-access-key'),
    region:            pick(form_data, 's3_region',             c, 'x-s3-region'),
    bucket_name:       pick(form_data, 's3_bucket_name',        c, 'x-s3-bucket-name'),
  };
}

function validate_config(config) {
  return check_required(config, REQUIRED_FIELDS, ADAPTER_NAME);
}

// S3 uses per-request credentials — no Worker binding needed.
function validate_binding(_env) {
  return { valid: true };
}

// ── Operations (Phase 2) ──────────────────────────────────────────────────────

async function upload(_env, _config, _file_id, _stream, _meta) {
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
