// D1 Metadata Service.
// All functions accept the D1 database binding and operate on the `files` table.
// Matches the schema defined in migrations/0001_create_files_table.sql.

import { is_debug_sql } from '../config/debug.js';

function log_sql(env, sql, params = []) {
  if (!is_debug_sql(env)) return;
  console.log('[SQL]', sql.replace(/\s+/g, ' ').trim());
  if (params.length) console.log('[SQL params]', params);
}

// Creates a new file record with status = 'pending'.
// data: { id, name, size, mime_type, extension, access_level, storage_type, owner_id, checksum,
//         origin_file_id?, replica_group_id?, is_replica? }
//
// Replica semantics:
//   - is_replica defaults to 0 (a brand-new upload).
//   - replica_group_id defaults to the row's own id so legacy uploads form a
//     one-element group and can be treated uniformly by failover logic.
//   - origin_file_id is the immediate parent for duplicate-of-duplicate chains.
async function create_file_record(env, db, data) {
  const {
    id,
    name,
    size,
    mime_type = null,
    extension = null,
    access_level = 'private',
    storage_type = 'r2',
    owner_id,
    checksum = null,
    origin_file_id = null,
    replica_group_id = null,
    is_replica = 0,
  } = data;

  const effective_group_id = replica_group_id ?? id;
  const effective_is_replica = is_replica ? 1 : 0;

  const insertSql = `INSERT INTO files (id, name, size, mime_type, extension, status, storage_type, access_level, owner_id, checksum, origin_file_id, replica_group_id, is_replica)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`;
  const insertParams = [
    id, name, size, mime_type, extension,
    storage_type, access_level, owner_id, checksum,
    origin_file_id, effective_group_id, effective_is_replica,
  ];

  log_sql(env, insertSql, insertParams);
  await db.prepare(insertSql).bind(...insertParams).run();

  return get_file(env, db, id);
}

// Lists every ready (not deleted) row that shares a replica_group_id.
// Used by the failover layer to pick an alternate provider when serving file content.
// Rows without a replica_group_id (pre-migration data) still match because the
// backfill in 0006 set their group id to their own id.
async function list_replica_candidates(env, db, replica_group_id) {
  if (!replica_group_id) return [];
  const sql = `SELECT * FROM files
    WHERE replica_group_id = ?
      AND status = 'ready'
      AND deleted_at IS NULL
    ORDER BY created_at ASC`;
  log_sql(env, sql, [replica_group_id]);
  const results = await db.prepare(sql).bind(replica_group_id).all();
  return results.results ?? [];
}

// Looks up active files matching a given filename for a specific owner.
// Used by the duplicate endpoint when the caller supplies file_name instead of file_id.
async function list_active_files_by_owner_and_name(env, db, owner_id, name, { limit = 2 } = {}) {
  const sql = `SELECT * FROM files
    WHERE owner_id = ?
      AND name = ?
      AND deleted_at IS NULL
    ORDER BY created_at DESC
    LIMIT ?`;
  log_sql(env, sql, [owner_id, name, limit]);
  const results = await db.prepare(sql).bind(owner_id, name, limit).all();
  return results.results ?? [];
}

// Counts how many "name - copy[N]" siblings already exist for an owner.
// Used to derive a unique provider-side name when duplicating to the same provider.
async function list_active_files_by_owner_and_name_prefix(env, db, owner_id, name_prefix, { limit = 50 } = {}) {
  const sql = `SELECT name FROM files
    WHERE owner_id = ?
      AND name LIKE ?
      AND deleted_at IS NULL
    ORDER BY name ASC
    LIMIT ?`;
  const pattern = `${name_prefix}%`;
  log_sql(env, sql, [owner_id, pattern, limit]);
  const results = await db.prepare(sql).bind(owner_id, pattern, limit).all();
  return results.results ?? [];
}

// Fetches a single file record by id. Returns null when not found (including soft-deleted).
async function get_file(env, db, id) {
  const sql = 'SELECT * FROM files WHERE id = ?';
  log_sql(env, sql, [id]);
  const result = await db.prepare(sql).bind(id).first();
  return result ?? null;
}

// Fetches a single active (not deleted) file record by id.
async function get_active_file(env, db, id) {
  const sql = 'SELECT * FROM files WHERE id = ? AND deleted_at IS NULL';
  log_sql(env, sql, [id]);
  const result = await db.prepare(sql).bind(id).first();
  return result ?? null;
}

// Lists active public files by exact filename.
// Caller is responsible for handling ambiguous matches because filenames are not unique.
async function list_active_public_files_by_name(env, db, name, { limit = 2 } = {}) {
  const sql = `SELECT * FROM files
    WHERE name = ?
      AND access_level = 'public'
      AND status = 'ready'
      AND deleted_at IS NULL
    ORDER BY created_at DESC
    LIMIT ?`;
  log_sql(env, sql, [name, limit]);
  const results = await db.prepare(sql).bind(name, limit).all();
  return results.results ?? [];
}

// Updates file status and optionally sets external_id + updated_at.
// status: 'ready' | 'deleted' | 'pending'
async function update_file_status(env, db, id, status, external_id = null) {
  if (external_id !== null) {
    const sql = `UPDATE files SET status = ?, external_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`;
    log_sql(env, sql, [status, external_id, id]);
    await db.prepare(sql).bind(status, external_id, id).run();
  } else {
    const sql = `UPDATE files SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`;
    log_sql(env, sql, [status, id]);
    await db.prepare(sql).bind(status, id).run();
  }
}

// Soft-deletes a file record: sets deleted_at and status = 'deleted'.
async function soft_delete_file(env, db, id) {
  const sql = `UPDATE files SET status = 'deleted', deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`;
  log_sql(env, sql, [id]);
  await db.prepare(sql).bind(id).run();
}

// Lists active (not deleted) files for an owner, newest first.
// Returns an array of file rows.
async function list_files_for_owner(env, db, owner_id, { limit = 50, offset = 0 } = {}) {
  const sql = `SELECT * FROM files WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  log_sql(env, sql, [owner_id, limit, offset]);
  const results = await db.prepare(sql).bind(owner_id, limit, offset).all();
  return results.results ?? [];
}

// Removes a pending record created before the upload finished (rollback on failure).
async function delete_file_record(env, db, id) {
  const sql = 'DELETE FROM files WHERE id = ?';
  log_sql(env, sql, [id]);
  await db.prepare(sql).bind(id).run();
}

export {
  create_file_record,
  get_file,
  get_active_file,
  list_active_public_files_by_name,
  update_file_status,
  soft_delete_file,
  list_files_for_owner,
  delete_file_record,
  list_replica_candidates,
  list_active_files_by_owner_and_name,
  list_active_files_by_owner_and_name_prefix,
};
