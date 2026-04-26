// Backblaze B2 Storage Adapter (Phase 2 — stub).
// Credentials are supplied per-request via form fields or headers.
//
// Required fields: application_key_id, application_key, bucket_id
//
// Form field              │ Header equivalent
// ────────────────────────┼─────────────────────────────
// b2_application_key_id   │ x-b2-application-key-id
// b2_application_key      │ x-b2-application-key
// b2_bucket_id            │ x-b2-bucket-id

import { pick, check_required, not_implemented } from './base.js';

const ADAPTER_NAME = 'backblaze';

const REQUIRED_FIELDS = ['application_key_id', 'application_key', 'bucket_id'];

// ── Config ────────────────────────────────────────────────────────────────────

function extract_config(c, form_data = null) {
  return {
    application_key_id: pick(form_data, 'b2_application_key_id', c, 'x-b2-application-key-id'),
    application_key:    pick(form_data, 'b2_application_key',    c, 'x-b2-application-key'),
    bucket_id:          pick(form_data, 'b2_bucket_id',          c, 'x-b2-bucket-id'),
  };
}

function validate_config(config) {
  return check_required(config, REQUIRED_FIELDS, ADAPTER_NAME);
}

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
