// Replica failover: serves a file by picking a healthy replica at random and
// falling through to the next sibling when the chosen provider errors out.
//
// Purpose:
//   - Spread reads across providers so any one of them is less likely to be
//     rate-limited.
//   - Survive a provider outage as long as one replica is reachable.
//
// Selection strategy (phase 1):
//   - Uniform random over the candidate set (Fisher–Yates shuffle).
//   - Try-next-on-fail: if `get_object` returns null or throws, move on.

import { log_debug, log_warn } from '../lib/logger.js';
import { get_adapter } from './storage/registry.js';
import { resolve_replica_provider_config } from './provider_config.js';
import { list_replica_candidates } from './d1_metadata.js';

function shuffle(array) {
  const shuffled = array.slice();
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

// Tries one specific replica. Returns { ok: true, replica, storage_object } on
// success, { ok: false, reason } otherwise.
async function try_one_replica(c, db, replica, range_header) {
  const adapter = get_adapter(replica.storage_type);
  if (!adapter)
    return { ok: false, reason: 'adapter_not_found' };

  const binding_check = adapter.validate_binding(c.env);
  if (!binding_check.valid)
    return { ok: false, reason: 'binding_invalid', detail: binding_check.error };

  const { provider_config, config_check, config_source } = await resolve_replica_provider_config(
    c, db, adapter, replica,
  );
  if (!config_check.valid) {
    return { ok: false, reason: 'config_invalid', detail: config_check.missing };
  }

  try {
    const storage_object = await adapter.get_object(
      c.env, provider_config, replica.external_id, range_header,
    );
    if (!storage_object)
      return { ok: false, reason: 'object_missing' };

    log_debug(c, 'replica.fetch.ok', {
      replica_id: replica.id,
      storage_type: replica.storage_type,
      config_source,
    });
    return { ok: true, replica, storage_object };
  } catch (error) {
    log_warn(c, 'replica.fetch.failed', {
      replica_id: replica.id,
      storage_type: replica.storage_type,
      config_source,
      error: error.message,
    });
    return { ok: false, reason: 'fetch_threw', detail: error.message };
  }
}

// Walks the replica group in shuffled order, returning the first replica that
// successfully streams its content. The `preferred` parameter lets the caller
// nudge the random pick toward a specific row (typically the one referenced in
// the request URL), but on failure we still cycle through the rest.
//
// Returns:
//   { replica, storage_object } on success.
//   null when every candidate failed (caller surfaces 502 ALL_REPLICAS_FAILED).
async function fetch_with_failover(c, db, file, range_header, { preferred = null } = {}) {
  const config = c.get('config');
  const failover_enabled = config?.replica_failover_enabled !== false;
  const group_id = file.replica_group_id ?? file.id;

  // If failover is disabled we still go through this code path so the helper
  // remains the single source of truth; we just keep the candidate list at 1.
  let candidates = failover_enabled
    ? await list_replica_candidates(c.env, db, group_id)
    : [];

  if (candidates.length === 0)
    candidates = [file];

  const shuffled = shuffle(candidates);

  // Try the preferred file first if it's healthy and in the list.
  if (preferred) {
    const idx = shuffled.findIndex((row) => row.id === preferred.id);
    if (idx > 0) {
      const [head] = shuffled.splice(idx, 1);
      shuffled.unshift(head);
    }
  }

  log_debug(c, 'replica.failover.start', {
    file_id: file.id,
    group_id,
    candidate_count: shuffled.length,
    failover_enabled,
  });

  const attempts = [];
  for (const candidate of shuffled) {
    const result = await try_one_replica(c, db, candidate, range_header);
    if (result.ok)
      return { replica: result.replica, storage_object: result.storage_object, attempts };

    attempts.push({
      replica_id: candidate.id,
      storage_type: candidate.storage_type,
      reason: result.reason,
    });
  }

  log_warn(c, 'replica.failover.exhausted', {
    file_id: file.id,
    group_id,
    attempts,
  });
  return null;
}

export { fetch_with_failover };
