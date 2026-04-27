// Uploadcare Storage Adapter (Phase 2 — stub).
// Credentials are supplied per-request via form fields or headers.
//
// Required fields: public_key, secret_key
//
// Form field             │ Header equivalent
// ───────────────────────┼──────────────────────────────────
// uploadcare_public_key  │ x-uploadcare-public-key
// uploadcare_secret_key  │ x-uploadcare-secret-key

import { pick, check_required, not_implemented } from './base.js';

const ADAPTER_NAME = 'uploadcare';

const REQUIRED_FIELDS = ['public_key', 'secret_key'];

// ── Config ────────────────────────────────────────────────────────────────────

function extract_request_config(c, form_data = null) {
  return {
    public_key: pick(form_data, 'uploadcare_public_key', c, 'x-uploadcare-public-key') || null,
    secret_key: pick(form_data, 'uploadcare_secret_key', c, 'x-uploadcare-secret-key') || null,
  };
}

function extract_config(c, form_data = null) {
  return extract_request_config(c, form_data);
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
  extract_request_config,
  validate_config,
  validate_binding,
  upload,
  get_object,
  delete_object,
};
