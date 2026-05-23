// Provider configuration resolution helpers.
//
// Centralizes the precedence rule shared by upload, download, duplicate and failover:
//   1. Use the credentials extracted from the request (env vars + form fields + headers).
//   2. If those are incomplete, fall back to the credentials saved earlier by the
//      same owner in `user_storage_settings`.
//
// Adapters that don't accept per-request credentials (R2, KV, D1) just return the
// live config unchanged.

import { log_debug, log_warn } from '../lib/logger.js';
import {
  get_user_storage_settings,
  merge_storage_config,
  upsert_user_storage_settings,
} from './d1_user_storage_settings.js';

function adapter_supports_user_settings(adapter) {
  return typeof adapter?.extract_request_config === 'function';
}

function has_config_values(config = {}) {
  return Object.values(config).some((value) => {
    if (typeof value === 'string')
      return value.trim().length > 0;

    return value !== null && value !== undefined;
  });
}

async function load_stored_provider_config(c, db, owner_id, storage_type) {
  if (!db || owner_id == null)
    return null;

  try {
    return await get_user_storage_settings(c.env, db, owner_id, storage_type, {
      runtime_config: c.get('config'),
    });
  } catch (error) {
    log_warn(c, 'storage.config_load_failed', { owner_id, storage_type, error: error.message });
    return null;
  }
}

// Resolves the provider config to use for an operation on a single (owner, storage_type) pair.
// `form_data` is forwarded to the adapter so that multipart credentials are honored.
async function resolve_provider_config(c, db, adapter, storage_type, owner_id, form_data = null) {
  const live_config = adapter.extract_config(c, form_data);
  const live_config_check = adapter.validate_config(live_config);

  if (live_config_check.valid || !adapter_supports_user_settings(adapter)) {
    return {
      provider_config: live_config,
      config_check: live_config_check,
      config_source: 'request_or_env',
    };
  }

  const stored_config = await load_stored_provider_config(c, db, owner_id, storage_type);
  if (!stored_config) {
    return {
      provider_config: live_config,
      config_check: live_config_check,
      config_source: 'request_or_env',
    };
  }

  const merged_config = merge_storage_config(live_config, stored_config);
  return {
    provider_config: merged_config,
    config_check: adapter.validate_config(merged_config),
    config_source: 'stored_fallback',
  };
}

// Resolves a provider config for a specific replica row. Unlike `resolve_provider_config`,
// this prefers the stored credentials of the replica's owner because request-supplied
// credentials might belong to a different provider than the replica we're failing over to.
async function resolve_replica_provider_config(c, db, adapter, replica) {
  const stored_config = await load_stored_provider_config(c, db, replica.owner_id, replica.storage_type);

  // Even with stored creds, mix in env-level values so binding-only adapters (R2/KV/D1) still validate.
  const live_config = adapter.extract_config(c, null);
  const merged = merge_storage_config(live_config, stored_config ?? {});
  const config_check = adapter.validate_config(merged);
  return {
    provider_config: merged,
    config_check,
    config_source: stored_config ? 'stored' : 'env_only',
  };
}

async function persist_user_provider_config(c, db, adapter, storage_type, owner_id, form_data = null) {
  if (!db || owner_id == null || !adapter_supports_user_settings(adapter))
    return;

  const request_config = adapter.extract_request_config(c, form_data);
  if (!has_config_values(request_config))
    return;

  const request_config_check = adapter.validate_config(request_config);
  if (!request_config_check.valid)
    return;

  try {
    await upsert_user_storage_settings(c.env, db, {
      user_id: owner_id,
      storage_type,
      config: request_config,
    }, {
      runtime_config: c.get('config'),
    });
    log_debug(c, 'storage.user_config_persisted', { owner_id, storage_type });
  } catch (error) {
    log_warn(c, 'storage.config_persist_failed', { owner_id, storage_type, error: error.message });
  }
}

export {
  adapter_supports_user_settings,
  has_config_values,
  load_stored_provider_config,
  resolve_provider_config,
  resolve_replica_provider_config,
  persist_user_provider_config,
};
