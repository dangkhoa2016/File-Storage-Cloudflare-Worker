// Debug flag helpers.
// Read from env vars at request time — no hardcoding.
// Set DEBUG_SQL=true in .dev.vars to log every SQL statement + bound parameters.
// Set DEBUG_D1=true  in .dev.vars to log every D1 content adapter operation.

function parse_bool(value) {
  return value === 'true' || value === '1';
}

export function is_debug_sql(env) {
  return parse_bool(env?.DEBUG_SQL);
}

export function is_debug_d1(env) {
  return parse_bool(env?.DEBUG_D1);
}
