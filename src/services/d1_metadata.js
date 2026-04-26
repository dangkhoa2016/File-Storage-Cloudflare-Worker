// D1 Metadata Service.
// All functions accept the D1 database binding and operate on the `files` table.
// Matches the schema defined in migrations/0001_create_files_table.sql.

// Creates a new file record with status = 'pending'.
// data: { id, name, size, mime_type, extension, access_level, storage_type, owner_id, checksum }
async function create_file_record(db, data) {
  const {
    id,
    name,
    size,
    mime_type = null,
    extension = null,
    access_level = 'private',
    storage_type = 'r2',
    owner_id,
    checksum = null
  } = data;

  await db.prepare(
    `INSERT INTO files (id, name, size, mime_type, extension, status, storage_type, access_level, owner_id, checksum)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
  ).bind(id, name, size, mime_type, extension, storage_type, access_level, owner_id, checksum).run();

  return get_file(db, id);
}

// Fetches a single file record by id. Returns null when not found (including soft-deleted).
async function get_file(db, id) {
  const result = await db.prepare('SELECT * FROM files WHERE id = ?').bind(id).first();
  return result ?? null;
}

// Fetches a single active (not deleted) file record by id.
async function get_active_file(db, id) {
  const result = await db
    .prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL')
    .bind(id)
    .first();
  return result ?? null;
}

// Updates file status and optionally sets external_id + updated_at.
// status: 'ready' | 'deleted' | 'pending'
async function update_file_status(db, id, status, external_id = null) {
  if (external_id !== null) {
    await db.prepare(
      `UPDATE files SET status = ?, external_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).bind(status, external_id, id).run();
  } else {
    await db.prepare(
      `UPDATE files SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).bind(status, id).run();
  }
}

// Soft-deletes a file record: sets deleted_at and status = 'deleted'.
async function soft_delete_file(db, id) {
  await db.prepare(
    `UPDATE files SET status = 'deleted', deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).bind(id).run();
}

// Lists active (not deleted) files for an owner, newest first.
// Returns an array of file rows.
async function list_files_for_owner(db, owner_id, { limit = 50, offset = 0 } = {}) {
  const results = await db.prepare(
    `SELECT * FROM files WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ? OFFSET ?`
  ).bind(owner_id, limit, offset).all();
  return results.results ?? [];
}

// Removes a pending record created before the upload finished (rollback on failure).
async function delete_file_record(db, id) {
  await db.prepare('DELETE FROM files WHERE id = ?').bind(id).run();
}

export {
  create_file_record,
  get_file,
  get_active_file,
  update_file_status,
  soft_delete_file,
  list_files_for_owner,
  delete_file_record
};
