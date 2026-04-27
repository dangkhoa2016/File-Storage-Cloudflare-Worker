// D1 User Service.
// All functions accept the D1 database binding and operate on the `users` table.

const DEBUG_SQL = true;

function log_sql(sql, params = []) {
  if (!DEBUG_SQL) return;
  console.log('[SQL]', sql.replace(/\s+/g, ' ').trim());
  if (params.length) console.log('[SQL params]', params);
}

// Finds an active user by bearer token.
// Returns { id, name, status } or null when not found.
async function find_active_user_by_token(db, token) {
  const sql = `SELECT id, name, status FROM users WHERE token = ? AND status = 'active' LIMIT 1`;
  log_sql(sql, [token]);
  const result = await db.prepare(sql).bind(token).first();
  return result ?? null;
}

export { find_active_user_by_token };