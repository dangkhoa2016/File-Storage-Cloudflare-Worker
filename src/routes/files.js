// File routes — Phase 1 MVP (R2 + D1).
//
// POST   /files                  — Upload a file (multipart/form-data or octet-stream).
// POST   /files/duplicate        — Duplicate a file the caller owns. Accepts file_id or file_name.
// POST   /files/:id/duplicate    — Duplicate by UUID (sugar for POST /files/duplicate).
// GET    /files                  — List files owned by the authenticated user.
// GET    /files/:id              — Get file metadata by UUID.
// GET    /files/:name            — Stream a uniquely named public file inline.
// GET    /files/:id/content      — Stream file content inline. Range header supported.
// GET    /files/:id/download     — Download file as attachment. Range header supported.
// DELETE /files/:id              — Soft-delete a file.

import { z } from 'zod';
import { send_error, ERROR_CODES as EC } from '../lib/errors.js';
import { log_debug, log_warn, log_error } from '../lib/logger.js';
import { require_auth, optional_auth } from '../lib/auth.js';
import { create_rate_limit_middleware } from '../lib/rate_limit.js';
import { get_adapter, get_storage_type, IMPLEMENTED, ADAPTERS } from '../services/storage/registry.js';
import {
  resolve_provider_config,
  persist_user_provider_config,
} from '../services/provider_config.js';
import { fetch_with_failover } from '../services/replica_failover.js';
import { duplicate_file } from '../services/file_duplicate.js';
import {
  create_file_record,
  get_active_file,
  list_active_public_files_by_name,
  update_file_status,
  soft_delete_file,
  list_files_for_owner,
  delete_file_record
} from '../services/d1_metadata.js';
import {
  get_cached_public_file,
  cache_public_file,
  invalidate_cached_files_by_name,
  DEFAULT_TTL_SECONDS
} from '../lib/cache.js';

const UUID_PARAM_PATTERN = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}';
const FILE_ID_ROUTE = `/files/:id{${UUID_PARAM_PATTERN}}`;
const FILE_CONTENT_ROUTE = `${FILE_ID_ROUTE}/content`;
const FILE_DOWNLOAD_ROUTE = `${FILE_ID_ROUTE}/download`;
const PUBLIC_FILE_NAME_ROUTE = '/files/:name{[^/]+}';

const upload_query_schema = z.object({
  access_level: z.enum(['public', 'private']).default('private'),
  storage_type: z.string().optional(),
});

const multipart_form_schema = z.object({
  checksum: z.string().max(128).optional().nullable(),
  storage_type: z.string().max(64).optional().nullable(),
});

const octet_stream_headers_schema = z.object({
  'x-filename': z.string().max(255).optional().nullable(),
  'x-checksum': z.string().max(128).optional().nullable(),
  'x-storage-type': z.string().max(64).optional().nullable(),
});

const list_query_schema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const duplicate_body_schema = z.object({
  file_id: z.string().uuid().optional(),
  file_name: z.string().min(1).max(255).optional(),
  target_storage_type: z.string().min(1).max(64).optional(),
}).refine((value) => value.file_id || value.file_name, {
  message: 'Either file_id or file_name is required.',
});

function validation_error_response(parse_result, type = 'request') {
  const messages = parse_result.error.issues.map(e => e.message);
  return {
    code: type === 'query' ? EC.INVALID_QUERY : EC.INVALID_BODY,
    message: type === 'query'
      ? 'Invalid query parameters.'
      : `Invalid ${type} data.`,
    details: messages,
  };
}

function validate_with_schema(schema, data, type = 'request') {
  const result = schema.safeParse(data);
  if (!result.success) {
    return {
      ok: false,
      error: validation_error_response(result, type),
    };
  }
  return { ok: true, data: result.data };
}

// Derives the file extension from a filename string.
function get_extension(filename) {
  if (!filename)
    return null;

  const dot_index = filename.lastIndexOf('.');
  if (dot_index < 0 || dot_index === filename.length - 1)
    return null;

  return filename.slice(dot_index + 1).toLowerCase();
}

// Sanitises a filename: strips directory traversal characters.
function sanitize_filename(filename) {
  if (!filename)
    return 'upload';

  // Remove path separators and null bytes.
  return filename.replace(/[/\\?%*:|"<>\0]/g, '_').slice(0, 255) || 'upload';
}

// POST /files
async function handle_upload(c) {
  const config = c.get('config');
  const db = c.env?.FILE_DB;
  const owner_id = c.get('owner_id');

  if (!db)
    return send_error(c, 503, EC.DB_NOT_CONFIGURED, 'Database binding (FILE_DB) is not configured.');

  // Validate query parameters
  const query_validation = validate_with_schema(upload_query_schema, {
    access_level: c.req.query('access_level'),
    storage_type: c.req.query('storage_type'),
  }, 'query');

  if (!query_validation.ok) {
    return send_error(c, 400, query_validation.error.code, query_validation.error.message, query_validation.error.details);
  }

  const { access_level } = query_validation.data;
  const content_type_header = c.req.header('content-type') ?? '';
  const max_size = config?.max_upload_size_bytes ?? 10 * 1024 * 1024;

  // ── 1. Parse request body ──────────────────────────────────────────────────
  let stream, filename, content_type, declared_size, checksum, form_data = null;

  if (content_type_header.includes('multipart/form-data')) {
    try {
      form_data = await c.req.formData();
    } catch {
      return send_error(c, 400, EC.INVALID_BODY, 'Failed to parse multipart/form-data body.');
    }

    const file_entry = form_data.get('file');
    if (!file_entry || typeof file_entry === 'string')
      return send_error(c, 400, EC.MISSING_FILE, 'A "file" field is required in the form data.');

    if (!(file_entry instanceof File))
      return send_error(c, 400, EC.INVALID_FILE, 'The "file" field must contain a valid file.');

    // Validate non-file form fields with Zod
    const form_validation = validate_with_schema(multipart_form_schema, {
      checksum: form_data.get('checksum') ?? null,
      storage_type: form_data.get('storage_type') ?? null,
    }, 'form');

    if (!form_validation.ok) {
      return send_error(c, 400, form_validation.error.code, form_validation.error.message, form_validation.error.details);
    }

    filename      = sanitize_filename(file_entry.name || 'upload');
    content_type  = file_entry.type || 'application/octet-stream';
    declared_size = file_entry.size;
    stream        = file_entry.stream();
    checksum      = form_validation.data.checksum;

    if (declared_size > max_size)
      return send_error(c, 413, EC.FILE_TOO_LARGE, `File exceeds maximum allowed size of ${max_size} bytes.`);
  } else {
    // Validate octet-stream headers with Zod
    const headers_validation = validate_with_schema(octet_stream_headers_schema, {
      'x-filename': c.req.header('x-filename') ?? null,
      'x-checksum': c.req.header('x-checksum') ?? null,
      'x-storage-type': c.req.header('x-storage-type') ?? null,
    }, 'headers');

    if (!headers_validation.ok) {
      return send_error(c, 400, headers_validation.error.code, headers_validation.error.message, headers_validation.error.details);
    }

    const content_length = Number.parseInt(c.req.header('content-length') ?? '0', 10);

    if (Number.isFinite(content_length) && content_length > max_size)
      return send_error(c, 413, EC.FILE_TOO_LARGE, `File exceeds maximum allowed size of ${max_size} bytes.`);

    filename      = sanitize_filename(headers_validation.data['x-filename'] || 'upload');
    content_type  = content_type_header || 'application/octet-stream';
    declared_size = Number.isFinite(content_length) && content_length > 0 ? content_length : null;
    stream        = c.req.raw.body;
    checksum      = headers_validation.data['x-checksum'];

    if (!stream)
      return send_error(c, 400, EC.MISSING_BODY, 'Request body is required for octet-stream upload.');
  }

  // ── 2. Resolve adapter ────────────────────────────────────────────────────
  const storage_type = get_storage_type(c, form_data);
  log_debug(c, 'upload.storage_type_resolved', { storage_type });

  const adapter = get_adapter(storage_type);
  log_debug(c, 'upload.adapter_resolved', { adapter_name: adapter ? adapter.name : null });

  if (!adapter)
    return send_error(c, 400, EC.UNSUPPORTED_STORAGE_TYPE,
      `Unsupported storage type "${storage_type}". Supported: ${Object.keys(ADAPTERS).join(', ')}.`);

  if (!IMPLEMENTED.has(storage_type))
    return send_error(c, 501, EC.NOT_IMPLEMENTED,
      `Storage type "${storage_type}" is not yet implemented. Currently available: ${[...IMPLEMENTED].join(', ')}.`);

  // ── 3. Validate adapter config (binding + credentials) ───────────────────
  const binding_check = adapter.validate_binding(c.env);
  log_debug(c, 'upload.binding_check', { valid: binding_check.valid, error: binding_check.error ?? null });
  if (!binding_check.valid)
    return send_error(c, 503, EC.STORAGE_NOT_CONFIGURED, binding_check.error);

  const { provider_config, config_check, config_source } = await resolve_provider_config(
    c,
    db,
    adapter,
    storage_type,
    owner_id,
    form_data
  );
  log_debug(c, 'upload.config_check', { valid: config_check.valid, missing: config_check.missing ?? null, source: config_source });
  if (!config_check.valid)
    return send_error(c, 400, EC.MISSING_PROVIDER_CONFIG,
      'Missing required provider configuration.', config_check.missing);

  // ── 4. Insert pending record into D1 ─────────────────────────────────────
  const file_id  = crypto.randomUUID();
  const extension = get_extension(filename);

  await create_file_record(c.env, db, {
    id: file_id,
    name: filename,
    size: declared_size ?? 0,
    mime_type: content_type,
    extension,
    access_level,
    storage_type,
    owner_id,
    checksum,
  });
  log_debug(c, 'upload.db_record_created', { file_id, status: 'pending', storage_type });

  // ── 5. Stream upload via adapter ──────────────────────────────────────────
  let upload_result;
  try {
    upload_result = await adapter.upload(c.env, provider_config, file_id, stream, {
      content_type,
      size: declared_size,
      checksum,
    });
  } catch (err) {
    await delete_file_record(c.env, db, file_id).catch(() => {});
    log_error(c, 'storage.upload_failed', { file_id, storage_type, owner_id, error: err.message });
    return send_error(c, 502, EC.UPLOAD_FAILED, 'Failed to upload file to storage provider.');
  }
  log_debug(c, 'upload.complete', { file_id, storage_type, external_id: upload_result.external_id });

  await persist_user_provider_config(c, db, adapter, storage_type, owner_id, form_data);

  // ── 6. Mark record ready ──────────────────────────────────────────────────
  await update_file_status(c.env, db, file_id, 'ready', upload_result.external_id);

  // Invalidate any cached entry for this filename (new upload may shadow or create ambiguity).
  if (access_level === 'public') {
    const kv = c.env?.FILE_KV;
    if (kv) {
      await invalidate_cached_files_by_name(kv, filename);
    }
  }

  const file = await get_active_file(c.env, db, file_id);
  return c.json({ data: file }, 201);
}

// GET /files
async function handle_list(c) {
  const db = c.env?.FILE_DB;
  const owner_id = c.get('owner_id');

  if (!db)
    return send_error(c, 503, EC.DB_NOT_CONFIGURED, 'Database binding (FILE_DB) is not configured.');

  const list_validation = validate_with_schema(list_query_schema, {
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
  }, 'query');

  if (!list_validation.ok) {
    return send_error(c, 400, list_validation.error.code, list_validation.error.message, list_validation.error.details);
  }

  const { limit, offset } = list_validation.data;

  const files = await list_files_for_owner(c.env, db, owner_id, { limit, offset });
  return c.json({ data: files, limit, offset });
}

// GET /files/:id
async function handle_get_metadata(c) {
  const db = c.env?.FILE_DB;
  const id = c.req.param('id');
  const owner_id = c.get('owner_id');

  if (!db)
    return send_error(c, 503, EC.DB_NOT_CONFIGURED, 'Database binding (FILE_DB) is not configured.');

  const file = await get_active_file(c.env, db, id);
  if (!file)
    return send_error(c, 404, EC.FILE_NOT_FOUND, 'File not found.');

  // Private files are only visible to their owner.
  if (file.access_level === 'private' && file.owner_id !== owner_id)
    return send_error(c, 403, EC.ACCESS_DENIED, 'You do not have permission to access this file.');

  return c.json({ data: file });
}

async function build_file_content_response(c, db, file, disposition) {
  const range_header = c.req.header('range') ?? null;
  log_debug(c, 'download.fetching_object', { file_id: file.id, range: range_header ?? 'none' });

  // Failover picks a healthy replica from the group; if none exist it falls
  // back to the original file row. On total failure the helper returns null.
  const fetched = await fetch_with_failover(c, db, file, range_header, { preferred: file });

  if (!fetched) {
    return send_error(c, 502, EC.ALL_REPLICAS_FAILED,
      'All replicas of this file are currently unreachable.');
  }

  const { storage_object, replica } = fetched;
  log_debug(c, 'download.served_via_replica', {
    file_id: file.id,
    replica_id: replica.id,
    storage_type: replica.storage_type,
  });

  // Build clean response headers — never forward provider-internal headers.
  // Use the requested file's metadata for the visible name; replicas share
  // mime_type/size by construction so falling back to `file` is safe.
  const headers = new Headers();
  headers.set('Content-Type', file.mime_type || replica.mime_type || 'application/octet-stream');
  headers.set('X-Content-Type-Options', 'nosniff');

  if (storage_object.size)
    headers.set('Content-Length', String(storage_object.size));

  headers.set('Content-Disposition', `${disposition}; filename="${file.name}"`);

  if (range_header && storage_object.supports_range !== false)
    return new Response(storage_object.body, { status: 206, headers });

  headers.set('Cache-Control', file.access_level === 'public' ? 'public, max-age=3600' : 'no-store');
  return new Response(storage_object.body, { status: 200, headers });
}

// GET /files/:id/content and GET /files/:id/download
async function handle_file_content(c, disposition) {
  const db = c.env?.FILE_DB;
  const id = c.req.param('id');
  const owner_id = c.get('owner_id');

  if (!db)
    return send_error(c, 503, EC.DB_NOT_CONFIGURED, 'Database binding (FILE_DB) is not configured.');

  const file = await get_active_file(c.env, db, id);
  if (!file || file.status !== 'ready')
    return send_error(c, 404, EC.FILE_NOT_FOUND, 'File not found.');

  log_debug(c, 'download.file_found', { file_id: id, storage_type: file.storage_type, access_level: file.access_level });

  if (file.access_level === 'private' && file.owner_id !== owner_id)
    return send_error(c, 403, EC.ACCESS_DENIED, 'Invalid access token or insufficient permissions to download this file.');

  return build_file_content_response(c, db, file, disposition);
}

async function handle_public_file_by_name(c) {
  const db = c.env?.FILE_DB;
  const kv = c.env?.FILE_KV;
  const requested_name = c.req.param('name');
  const file_name = sanitize_filename(requested_name);

  if (!db)
    return send_error(c, 503, EC.DB_NOT_CONFIGURED, 'Database binding (FILE_DB) is not configured.');

  if (!requested_name || file_name !== requested_name)
    return send_error(c, 400, EC.INVALID_FILE_NAME, 'Invalid file name.');

  let cache_status = 'BYPASS';
  let file = null;

  // ── 1. Check KV cache ────────────────────────────────────────────────────
  if (kv) {
    cache_status = 'MISS';
    const cached = await get_cached_public_file(kv, file_name);
    if (cached) {
      cache_status = 'HIT';
      file = cached;
      log_debug(c, 'public_file.cache_hit', { file_name });
    }
  }

  // ── 2. Cache miss — query D1 ─────────────────────────────────────────────
  if (!file) {
    const matches = await list_active_public_files_by_name(c.env, db, file_name, { limit: 2 });
    if (matches.length === 0)
      return send_error(c, 404, EC.FILE_NOT_FOUND, 'File not found.', undefined, { 'CF-Cache-Status': cache_status });

    if (matches.length > 1) {
      // Replicas in the same group share the filename; treat them as one logical file.
      const first_group = matches[0].replica_group_id ?? matches[0].id;
      const all_same_group = matches.every((row) => (row.replica_group_id ?? row.id) === first_group);
      if (!all_same_group)
        return send_error(c, 409, EC.PUBLIC_FILE_NAME_AMBIGUOUS, 'More than one public file uses this name. Use the file id route instead.', undefined, { 'CF-Cache-Status': cache_status });
    }

    [file] = matches;

    // Warm the cache for next request.
    if (kv) {
      await cache_public_file(kv, file_name, file, DEFAULT_TTL_SECONDS);
    }
  }

  log_debug(c, 'download.file_found_by_name', {
    file_name,
    file_id: file.id,
    storage_type: file.storage_type,
    cache_status,
  });

  const response = await build_file_content_response(c, db, file, 'inline');
  if (response instanceof Response) {
    response.headers.set('CF-Cache-Status', cache_status);
  }
  return response;
}

async function handle_inline_content(c) {
  return handle_file_content(c, 'inline');
}

async function handle_download(c) {
  return handle_file_content(c, 'attachment');
}

// DELETE /files/:id
async function handle_delete(c) {
  const db = c.env?.FILE_DB;
  const id = c.req.param('id');
  const owner_id = c.get('owner_id');

  if (!db)
    return send_error(c, 503, EC.DB_NOT_CONFIGURED, 'Database binding (FILE_DB) is not configured.');

  const file = await get_active_file(c.env, db, id);
  if (!file)
    return send_error(c, 404, EC.FILE_NOT_FOUND, 'File not found.');

  log_debug(c, 'delete.file_found', { file_id: id, storage_type: file.storage_type });

  if (file.owner_id !== owner_id)
    return send_error(c, 403, EC.ACCESS_DENIED, 'You do not have permission to delete this file.');

  // Soft-delete metadata first so the file is inaccessible even if physical delete fails.
  await soft_delete_file(c.env, db, id);
  log_debug(c, 'delete.soft_deleted', { file_id: id });

  // Invalidate cache if the deleted file was public (could have been cached by name).
  if (file.access_level === 'public') {
    const kv = c.env?.FILE_KV;
    if (kv) {
      await invalidate_cached_files_by_name(kv, file.name);
    }
  }

  // Best-effort physical delete via the correct adapter.
  if (file.external_id) {
    const adapter = get_adapter(file.storage_type);
    if (adapter) {
      const binding_ok = adapter.validate_binding(c.env);
      if (binding_ok.valid) {
        const { provider_config, config_check: config_ok } = await resolve_provider_config(
          c,
          db,
          adapter,
          file.storage_type,
          file.owner_id,
          null
        );
        if (config_ok.valid) {
          await adapter.delete_object(c.env, provider_config, file.external_id).catch((err) => {
            log_warn(c, 'storage.physical_delete_failed', { id, storage_type: file.storage_type, owner_id: file.owner_id, error: err.message });
          });
        }
      }
    }
  }

  return c.json({ data: { id, deleted: true } });
}

// POST /files/duplicate (body-based) and POST /files/:id/duplicate (path-based).
async function handle_duplicate(c) {
  const owner_id = c.get('owner_id');
  const path_id = c.req.param('id') ?? null;

  // Both multipart (when target needs new credentials) and JSON are supported.
  let body = {};
  let form_data = null;
  const content_type = c.req.header('content-type') ?? '';

  if (content_type.includes('multipart/form-data')) {
    try {
      form_data = await c.req.formData();
    } catch {
      return send_error(c, 400, EC.INVALID_BODY, 'Failed to parse multipart/form-data body.');
    }
    body = {
      file_id: form_data.get('file_id') ?? undefined,
      file_name: form_data.get('file_name') ?? undefined,
      target_storage_type: form_data.get('target_storage_type') ?? undefined,
    };
  } else if (content_type.includes('application/json')) {
    try {
      body = await c.req.json();
    } catch {
      return send_error(c, 400, EC.INVALID_BODY, 'Invalid JSON body.');
    }
  }

  // Path id wins over body id (it's the more specific reference).
  if (path_id) body.file_id = path_id;

  const validation = validate_with_schema(duplicate_body_schema, body, 'body');
  if (!validation.ok)
    return send_error(c, 400, validation.error.code, validation.error.message, validation.error.details);

  const { file_id, file_name, target_storage_type } = validation.data;

  const result = await duplicate_file(c, {
    owner_id,
    file_id: file_id ?? null,
    file_name: file_name ? sanitize_filename(file_name) : null,
    target_storage_type: target_storage_type ?? null,
    form_data,
  });

  if (!result.ok)
    return send_error(c, result.status, result.code, result.message, result.details);

  // A new public replica shares the original filename → invalidate KV cache so
  // future GET /files/:name lookups see the larger candidate set.
  if (result.file?.access_level === 'public') {
    const kv = c.env?.FILE_KV;
    if (kv)
      await invalidate_cached_files_by_name(kv, result.file.name);
  }

  return c.json({ data: result.file }, 201);
}

function register_file_routes(app) {
  const upload_limiter = create_rate_limit_middleware('UPLOAD_RATE_LIMITER');
  const download_limiter = create_rate_limit_middleware('DOWNLOAD_RATE_LIMITER');

  // Authenticated write routes.
  app.post('/files', require_auth, upload_limiter, handle_upload);
  app.post('/files/duplicate', require_auth, upload_limiter, handle_duplicate);
  app.post(`${FILE_ID_ROUTE}/duplicate`, require_auth, upload_limiter, handle_duplicate);
  app.get('/files', require_auth, handle_list);
  app.delete(FILE_ID_ROUTE, require_auth, handle_delete);

  // GET metadata — optional auth (owner sees private, anyone sees public).
  app.get(FILE_ID_ROUTE, optional_auth, handle_get_metadata);

  // Public file lookup by exact filename.
  app.get(PUBLIC_FILE_NAME_ROUTE, optional_auth, download_limiter, handle_public_file_by_name);

  // File content routes — optional auth + dedicated rate limiter.
  app.get(FILE_CONTENT_ROUTE, optional_auth, download_limiter, handle_inline_content);
  app.get(FILE_DOWNLOAD_ROUTE, optional_auth, download_limiter, handle_download);
}

export { register_file_routes };
