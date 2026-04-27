// Base utilities shared by all storage adapters.
//
// StorageAdapter interface — every adapter must export these functions:
//
//   extract_config(c, form_data?)
//     → Extract per-request credentials from form fields / headers.
//     → Returns a plain object (may be empty for binding-only adapters).

//   extract_request_config?(c, form_data?)
//     → Extract only user-supplied credential values from form fields / headers.
//     → Used when persisting per-user provider config without copying env-level secrets.
//
//   validate_config(config)
//     → Verify all required credential fields are present.
//     → Returns { valid: true } | { valid: false, missing: string[] }
//
//   validate_binding(env)
//     → Check that the required Cloudflare binding exists in the Worker env.
//     → Returns { valid: true } | { valid: false, error: string }
//     → Binding-only adapters (r2, kv) implement this; credential adapters return { valid: true }.
//
//   upload(env, provider_config, file_id, stream, file_meta)
//     → Stream-upload a file. Returns { external_id: string }.
//     → file_meta: { content_type, size, checksum }
//
//   get_object(env, provider_config, external_id, range_header?)
//     → Fetch an object for streaming download. Returns { body, size } | null.
//
//   delete_object(env, provider_config, external_id)
//     → Permanently delete an object from storage.

// ─── Shared Utilities ────────────────────────────────────────────────────────

// Parses a Range header value into a provider-agnostic range descriptor.
// Returns { offset?, length?, suffix? } — callers adapt to their provider's format.
// Supports: "bytes=<start>-<end>", "bytes=<start>-", "bytes=-<suffix>"
function parse_range_header(range_header) {
  if (!range_header || !range_header.startsWith('bytes='))
    return null;

  const range_value = range_header.slice(6);

  if (range_value.startsWith('-')) {
    const suffix = Number.parseInt(range_value.slice(1), 10);
    return Number.isFinite(suffix) && suffix > 0 ? { suffix } : null;
  }

  const [start_str, end_str] = range_value.split('-');
  const start = Number.parseInt(start_str, 10);
  const end = end_str ? Number.parseInt(end_str, 10) : undefined;

  if (!Number.isFinite(start))
    return null;

  const result = { offset: start };
  if (Number.isFinite(end) && end >= start)
    result.length = end - start + 1;

  return result;
}

// Builds a consistent object key for any provider: "files/<uuid>"
function make_object_key(file_id) {
  return `files/${file_id}`;
}

// Helper used by credential adapters to extract a value from form field or header.
function pick(form_data, field, c, header) {
  if (form_data) {
    const v = form_data.get(field);
    if (v && typeof v === 'string' && v.trim())
      return v.trim();
  }
  return c.req.header(header) ?? null;
}

// Helper for credential adapters: check all required fields are non-empty.
function check_required(config, required_fields, type_label) {
  const missing = required_fields.filter((f) => !config[f]);
  if (missing.length > 0) {
    return {
      valid: false,
      missing: missing.map((f) => `"${f}" is required for storage type "${type_label}"`),
    };
  }
  return { valid: true };
}

// Adapter stub helper — throws a clear error for unimplemented operations.
function not_implemented(adapter_name, method_name) {
  throw new Error(`[${adapter_name}] ${method_name}() is not yet implemented.`);
}

export { parse_range_header, make_object_key, pick, check_required, not_implemented };
