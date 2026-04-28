// Storage Adapter Registry.
// Maps storage_type string → adapter instance.
// Adding a new provider: import its adapter and add one line to ADAPTERS.

import r2 from './r2.js';
import s3 from './s3.js';
import wasabi from './wasabi.js';
import tebi from './tebi.js';
import filebase from './filebase.js';
import backblaze from './backblaze.js';
import uploadcare from './uploadcare.js';
import kv from './kv.js';
import d1_content from './d1_content.js';

// Registry: storage_type → adapter object.
const ADAPTERS = {
  r2,
  s3,
  wasabi,
  tebi,
  filebase,
  backblaze,
  uploadcare,
  kv,
  d1: d1_content,
};

// Returns the adapter for the given storage_type, or null if unknown.
function get_adapter(storage_type) {
  return ADAPTERS[storage_type] ?? null;
}

// Reads the storage type from:
//   1. ?storage_type query param
//   2. form field 'storage_type'  (multipart only)
//   3. x-storage-type header      (octet-stream)
//   4. default: 'r2'
function get_storage_type(c, form_data = null) {
  const from_query = c.req.query('storage_type');
  if (from_query)
    return from_query.toLowerCase().trim();

  if (form_data) {
    const v = form_data.get('storage_type');
    if (v && typeof v === 'string' && v.trim())
      return v.toLowerCase().trim();
  }

  return (c.req.header('x-storage-type') ?? 'r2').toLowerCase().trim();
}

// Fully-implemented adapters (not stubs). Attempting to use others → 501.
const IMPLEMENTED = new Set(['r2', 's3', 'wasabi', 'tebi', 'filebase', 'backblaze', 'd1', 'kv']);

export { get_adapter, get_storage_type, IMPLEMENTED, ADAPTERS };
