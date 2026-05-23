// File duplicate orchestrator.
//
// Streams an existing file's bytes from the origin provider into a freshly
// created sibling on a target provider, then registers the new row in the
// `files` table linked to the original via replica_group_id / origin_file_id.
//
// Credential resolution mirrors the upload flow:
//   - Origin provider credentials come from user_storage_settings (the row that
//     was saved when the source file was first uploaded). When absent, env-level
//     credentials are used as a last resort.
//   - Target provider credentials:
//       * Same provider as origin → reuse the origin credentials.
//       * Different provider, stored creds present → reuse them.
//       * Different provider, no stored creds → require them in the request body
//         (validated, then persisted on success).

import { log_debug, log_error } from '../lib/logger.js';
import { ERROR_CODES as EC } from '../lib/errors.js';
import { get_adapter, IMPLEMENTED, ADAPTERS } from './storage/registry.js';
import {
  resolve_provider_config,
  load_stored_provider_config,
  persist_user_provider_config,
} from './provider_config.js';
import {
  create_file_record,
  update_file_status,
  delete_file_record,
  get_active_file,
  list_active_files_by_owner_and_name,
  list_active_files_by_owner_and_name_prefix,
} from './d1_metadata.js';

const COPY_SUFFIX = ' - copy';

function split_extension(name) {
  const dot_index = name.lastIndexOf('.');
  if (dot_index <= 0 || dot_index === name.length - 1)
    return { base: name, ext: '' };
  return { base: name.slice(0, dot_index), ext: name.slice(dot_index) };
}

// Generates a name that doesn't collide with sibling rows owned by the same user.
// Examples for "report.pdf":
//   1st copy → "report - copy.pdf"
//   2nd copy → "report - copy 2.pdf"
//   3rd copy → "report - copy 3.pdf"
//
// We probe up to 50 sibling names (LIMIT in the SQL helper). The cap keeps the
// query cheap; if a user really has more than 50 copies, fallback to a UUID
// suffix instead of risking a tight loop.
async function derive_copy_name(env, db, owner_id, original_name) {
  const { base, ext } = split_extension(original_name);
  const prefix = `${base}${COPY_SUFFIX}`;
  const siblings = await list_active_files_by_owner_and_name_prefix(env, db, owner_id, prefix);
  const taken = new Set(siblings.map((row) => row.name));

  const candidates = [`${prefix}${ext}`];
  for (let i = 2; i <= 50; i += 1) {
    candidates.push(`${prefix} ${i}${ext}`);
  }

  for (const candidate of candidates) {
    if (!taken.has(candidate))
      return candidate;
  }

  // Fallback when the user has thousands of copies; not pretty but unique.
  return `${prefix} ${crypto.randomUUID().slice(0, 8)}${ext}`;
}

// Resolves the origin file the caller wants to copy. Accepts either id or name.
// Returns { ok, origin?, status?, code?, message?, details? } so the route can
// translate the result into an HTTP response.
async function resolve_origin_file(env, db, owner_id, { file_id, file_name }) {
  if (file_id) {
    const file = await get_active_file(env, db, file_id);
    if (!file)
      return { ok: false, status: 404, code: EC.FILE_NOT_FOUND, message: 'Source file not found.' };

    if (file.owner_id !== owner_id)
      return { ok: false, status: 403, code: EC.ACCESS_DENIED, message: 'You do not own this file.' };

    return { ok: true, origin: file };
  }

  const matches = await list_active_files_by_owner_and_name(env, db, owner_id, file_name, { limit: 2 });
  if (matches.length === 0)
    return { ok: false, status: 404, code: EC.FILE_NOT_FOUND, message: 'Source file not found.' };

  if (matches.length > 1) {
    return {
      ok: false,
      status: 409,
      code: EC.FILE_NAME_AMBIGUOUS_OWNER,
      message: 'Multiple files match this name. Use file_id instead.',
      details: matches.map((row) => row.id),
    };
  }

  return { ok: true, origin: matches[0] };
}

// Validates an adapter is implemented and its binding is present.
function check_adapter(adapter, storage_type, env) {
  if (!adapter) {
    return {
      ok: false,
      status: 400,
      code: EC.UNSUPPORTED_STORAGE_TYPE,
      message: `Unsupported storage type "${storage_type}". Supported: ${Object.keys(ADAPTERS).join(', ')}.`,
    };
  }
  if (!IMPLEMENTED.has(storage_type)) {
    return {
      ok: false,
      status: 501,
      code: EC.NOT_IMPLEMENTED,
      message: `Storage type "${storage_type}" is not yet implemented. Currently available: ${[...IMPLEMENTED].join(', ')}.`,
    };
  }
  const binding_check = adapter.validate_binding(env);
  if (!binding_check.valid) {
    return { ok: false, status: 503, code: EC.STORAGE_NOT_CONFIGURED, message: binding_check.error };
  }
  return { ok: true };
}

// Top-level entry. The route handler is responsible for HTTP plumbing; this
// function returns a structured result.
async function duplicate_file(c, {
  owner_id,
  file_id = null,
  file_name = null,
  target_storage_type = null,
  form_data = null,
}) {
  const db = c.env?.FILE_DB;
  if (!db)
    return { ok: false, status: 503, code: EC.DB_NOT_CONFIGURED, message: 'Database binding (FILE_DB) is not configured.' };

  if (!file_id && !file_name)
    return { ok: false, status: 400, code: EC.INVALID_BODY, message: 'Either file_id or file_name is required.' };

  // 1. Resolve origin and authorize.
  const origin_result = await resolve_origin_file(c.env, db, owner_id, { file_id, file_name });
  if (!origin_result.ok) return origin_result;
  const origin = origin_result.origin;

  if (origin.status !== 'ready')
    return { ok: false, status: 409, code: EC.ORIGIN_NOT_READY, message: 'Source file is not ready to be duplicated.' };

  // 2. Validate size against the duplicate cap.
  const config = c.get('config');
  const max_size = config?.max_duplicate_size_bytes ?? config?.max_upload_size_bytes ?? 10 * 1024 * 1024;
  if (origin.size && origin.size > max_size) {
    return {
      ok: false,
      status: 413,
      code: EC.FILE_TOO_LARGE,
      message: `Source file exceeds maximum duplicate size of ${max_size} bytes.`,
    };
  }

  // 3. Resolve origin adapter + credentials (for downloading the source bytes).
  const origin_adapter = get_adapter(origin.storage_type);
  const origin_check = check_adapter(origin_adapter, origin.storage_type, c.env);
  if (!origin_check.ok) return origin_check;

  const origin_creds = await resolve_provider_config(
    c, db, origin_adapter, origin.storage_type, origin.owner_id, null,
  );
  if (!origin_creds.config_check.valid) {
    return {
      ok: false,
      status: 503,
      code: EC.MISSING_PROVIDER_CONFIG,
      message: 'Origin provider credentials are not available to read the source file.',
      details: origin_creds.config_check.missing,
    };
  }

  // 4. Resolve target adapter + credentials.
  const target_type = (target_storage_type ?? origin.storage_type).toLowerCase();
  const target_adapter = get_adapter(target_type);
  const target_check = check_adapter(target_adapter, target_type, c.env);
  if (!target_check.ok) return target_check;

  const same_provider = target_type === origin.storage_type;

  let target_provider_config;
  let target_config_source;
  let persist_target_creds = false;

  if (same_provider) {
    // Case 1: same provider as origin → reuse origin credentials.
    target_provider_config = origin_creds.provider_config;
    target_config_source = `same_as_origin:${origin_creds.config_source}`;
  } else {
    // Case 2: different provider. Prefer stored creds, fall back to request creds (form/headers/env).
    const stored = await load_stored_provider_config(c, db, owner_id, target_type);
    if (stored) {
      // Case 2a: stored creds present.
      target_provider_config = stored;
      const live_check = target_adapter.validate_config(stored);
      if (!live_check.valid) {
        // Stored creds are incomplete — try mixing in request creds (case 2b path).
        const fallback = await resolve_provider_config(c, db, target_adapter, target_type, owner_id, form_data);
        target_provider_config = fallback.provider_config;
        target_config_source = `stored_then_request:${fallback.config_source}`;
        persist_target_creds = true;
      } else {
        target_config_source = 'stored';
      }
    } else {
      // Case 2b: no stored creds — require them in the request, then persist on success.
      const live = await resolve_provider_config(c, db, target_adapter, target_type, owner_id, form_data);
      target_provider_config = live.provider_config;
      target_config_source = live.config_source;
      persist_target_creds = true;
    }
  }

  const target_check_final = target_adapter.validate_config(target_provider_config);
  if (!target_check_final.valid) {
    return {
      ok: false,
      status: 400,
      code: EC.MISSING_PROVIDER_CONFIG,
      message: 'Missing required provider configuration for the duplicate target.',
      details: target_check_final.missing,
    };
  }

  // 5. Pick the name for the new file row.
  //    Same provider → suffix with " - copy" to avoid colliding on the provider side
  //    (object_key is keyed off the new uuid so technically it's already unique,
  //    but the user-facing name must differ so listings stay readable).
  //    Different provider → keep the original name (no collision risk).
  const new_name = same_provider
    ? await derive_copy_name(c.env, db, owner_id, origin.name)
    : origin.name;

  // 6. Insert the pending row.
  const new_id = crypto.randomUUID();
  const replica_group_id = origin.replica_group_id ?? origin.id;
  await create_file_record(c.env, db, {
    id: new_id,
    name: new_name,
    size: origin.size,
    mime_type: origin.mime_type,
    extension: origin.extension,
    // Inherit access_level from the origin per product decision.
    access_level: origin.access_level,
    storage_type: target_type,
    owner_id,
    checksum: origin.checksum,
    origin_file_id: origin.id,
    replica_group_id,
    is_replica: 1,
  });
  log_debug(c, 'duplicate.db_record_created', {
    new_id, origin_id: origin.id, target_type, replica_group_id,
  });

  // 7. Stream the bytes from origin → target.
  let storage_object;
  try {
    storage_object = await origin_adapter.get_object(
      c.env, origin_creds.provider_config, origin.external_id, null,
    );
  } catch (error) {
    await delete_file_record(c.env, db, new_id).catch(() => {});
    log_error(c, 'duplicate.origin_fetch_failed', {
      new_id, origin_id: origin.id, error: error.message,
    });
    return { ok: false, status: 502, code: EC.ORIGIN_OBJECT_MISSING, message: 'Failed to read source file from its provider.' };
  }

  if (!storage_object) {
    await delete_file_record(c.env, db, new_id).catch(() => {});
    return { ok: false, status: 502, code: EC.ORIGIN_OBJECT_MISSING, message: 'Source file is missing on its provider.' };
  }

  let upload_result;
  try {
    upload_result = await target_adapter.upload(
      c.env, target_provider_config, new_id, storage_object.body,
      { content_type: origin.mime_type, size: origin.size, checksum: origin.checksum },
    );
  } catch (error) {
    await delete_file_record(c.env, db, new_id).catch(() => {});
    log_error(c, 'duplicate.upload_failed', {
      new_id, origin_id: origin.id, target_type, error: error.message,
    });
    return { ok: false, status: 502, code: EC.DUPLICATE_FAILED, message: 'Failed to upload the duplicate to the target provider.' };
  }

  // 8. Persist target creds (case 2b succeeded).
  if (persist_target_creds) {
    await persist_user_provider_config(c, db, target_adapter, target_type, owner_id, form_data);
  }

  // 9. Flip the row to ready.
  await update_file_status(c.env, db, new_id, 'ready', upload_result.external_id);

  const created = await get_active_file(c.env, db, new_id);
  log_debug(c, 'duplicate.complete', {
    new_id, origin_id: origin.id, target_type, target_config_source,
  });
  return { ok: true, status: 201, file: created };
}

export { duplicate_file, derive_copy_name };
