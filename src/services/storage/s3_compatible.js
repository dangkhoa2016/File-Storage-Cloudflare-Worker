// Reusable base class for AWS SigV4-compatible object storage providers.
// Supports path-style requests against either:
//   - a provider default endpoint
//   - a caller-supplied endpoint_url

import { pick, check_required, make_object_key } from './base.js';
import { sign_aws_request, get_amz_dates, EMPTY_PAYLOAD_HASH } from './aws_sigv4.js';
import { is_debug_s3 } from '../../config/debug.js';

const CONFIG_KEYS = ['access_key_id', 'secret_access_key', 'region', 'bucket_name', 'endpoint_url'];
const REQUIRED_FIELDS = ['access_key_id', 'secret_access_key', 'region', 'bucket_name'];

// S3-compatible access keys vary across providers; accept a broad printable token.
const ACCESS_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9/+=.@:_-]{2,127}$/;
// SigV4 region scope tokens vary across providers (e.g. us-east-1, eu-central-1, auto).
const REGION_RE     = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/;
// Path-style requests tolerate dots in bucket names because the bucket stays in the path.
const BUCKET_RE     = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

function normalize_env_prefix(name) {
  return String(name).replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
}

function normalize_request_prefix(name) {
  return String(name).replace(/[^A-Za-z0-9]+/g, '_').toLowerCase();
}

function normalize_header_prefix(name) {
  return `x-${String(name).replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}`;
}

function normalize_config_value(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  return value ?? null;
}

function build_s3_compatible_config_names(provider_name, {
  env_prefix = normalize_env_prefix(provider_name),
  request_prefix = normalize_request_prefix(provider_name),
  header_prefix = normalize_header_prefix(provider_name),
  env_names = {},
  request_fields = {},
  request_headers = {},
} = {}) {
  return {
    env_names: {
      access_key_id: `${env_prefix}_ACCESS_KEY_ID`,
      secret_access_key: `${env_prefix}_SECRET_ACCESS_KEY`,
      region: `${env_prefix}_REGION`,
      bucket_name: `${env_prefix}_BUCKET_NAME`,
      endpoint_url: `${env_prefix}_ENDPOINT_URL`,
      ...env_names,
    },
    request_fields: {
      access_key_id: `${request_prefix}_access_key_id`,
      secret_access_key: `${request_prefix}_secret_access_key`,
      region: `${request_prefix}_region`,
      bucket_name: `${request_prefix}_bucket_name`,
      endpoint_url: `${request_prefix}_endpoint_url`,
      ...request_fields,
    },
    request_headers: {
      access_key_id: `${header_prefix}-access-key-id`,
      secret_access_key: `${header_prefix}-secret-access-key`,
      region: `${header_prefix}-region`,
      bucket_name: `${header_prefix}-bucket-name`,
      endpoint_url: `${header_prefix}-endpoint-url`,
      ...request_headers,
    },
  };
}

function join_path_segments(...segments) {
  const cleaned = segments
    .filter((segment) => segment != null && String(segment).length > 0)
    .map((segment) => String(segment).replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);

  return `/${cleaned.join('/')}`;
}

function parse_request_target_from_url(raw_url) {
  const url = raw_url instanceof URL ? raw_url : new URL(raw_url);
  return {
    host: url.host,
    path: url.pathname,
    query_string: url.search.startsWith('?') ? url.search.slice(1) : '',
    url: url.toString(),
  };
}

function is_redirect_status(status) {
  return status === 301 || status === 307 || status === 308;
}

function summarize_config(config = {}) {
  return {
    access_key_id_present: Boolean(config.access_key_id),
    secret_access_key_present: Boolean(config.secret_access_key),
    region: config.region ?? null,
    bucket_name: config.bucket_name ?? null,
    endpoint_url: config.endpoint_url ?? null,
  };
}

function log_s3(env, adapter_name, event, fields = {}) {
  if (!is_debug_s3(env)) return;

  const parts = [`[${adapter_name}]`, event];
  const extras = Object.entries(fields)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');

  if (extras) parts.push(extras);
  console.log(parts.join(' '));
}

class S3CompatibleStorageAdapter {
  constructor({
    name,
    service = 's3',
    default_endpoint_url = (region) => `https://s3.${region}.amazonaws.com`,
    ...config_name_options
  }) {
    this.name = name;
    this.service = service;
    this.default_endpoint_url = default_endpoint_url;
    this.config_names = build_s3_compatible_config_names(name, config_name_options);
  }

  extract_request_config(c, form_data = null) {
    const config = {};

    for (const key of CONFIG_KEYS) {
      config[key] = normalize_config_value(
        pick(form_data, this.config_names.request_fields[key], c, this.config_names.request_headers[key])
      );
    }

    return config;
  }

  extract_config(c, form_data = null) {
    const env = c.env ?? {};
    const request_config = this.extract_request_config(c, form_data);
    const config = {};

    for (const key of CONFIG_KEYS) {
      const env_name = this.config_names.env_names[key];
      const env_value = env_name ? normalize_config_value(env[env_name]) : null;
      config[key] = env_value ?? request_config[key] ?? null;
    }

    return config;
  }

  validate_endpoint_url(endpoint_url) {
    try {
      const url = new URL(endpoint_url);
      if (url.protocol !== 'http:' && url.protocol !== 'https:')
        return { valid: false, error: '"endpoint_url" must use http:// or https://.' };

      if (url.search || url.hash)
        return { valid: false, error: '"endpoint_url" must not include a query string or fragment.' };

      return { valid: true };
    } catch {
      return { valid: false, error: '"endpoint_url" must be a valid absolute URL.' };
    }
  }

  has_default_endpoint_url() {
    return this.default_endpoint_url != null;
  }

  validate_config(config) {
    const base = check_required(config, REQUIRED_FIELDS, this.name);
    if (!base.valid) return base;

    const errors = [];

    if (!ACCESS_KEY_RE.test(config.access_key_id))
      errors.push('"access_key_id" must be 3-128 characters and contain only common S3 credential characters.');

    if (config.secret_access_key.length < 8)
      errors.push('"secret_access_key" must be at least 8 characters.');

    if (!REGION_RE.test(config.region))
      errors.push(`"region" must be a valid SigV4 region scope token (e.g. us-east-1, eu-central-1, auto). Got: "${config.region}".`);

    if (!BUCKET_RE.test(config.bucket_name))
      errors.push('"bucket_name" must be 3-63 lowercase characters and may include digits, dots, or hyphens.');

    if (config.bucket_name.includes('..'))
      errors.push('"bucket_name" must not contain consecutive dots.');

    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(config.bucket_name))
      errors.push('"bucket_name" must not be formatted like an IP address.');

    if (config.endpoint_url) {
      const endpoint_check = this.validate_endpoint_url(config.endpoint_url);
      if (!endpoint_check.valid)
        errors.push(endpoint_check.error);
    } else if (!this.has_default_endpoint_url()) {
      errors.push('"endpoint_url" is required for this storage provider.');
    }

    return errors.length > 0 ? { valid: false, missing: errors } : { valid: true };
  }

  validate_binding(_env) {
    return { valid: true };
  }

  resolve_default_endpoint_url(region) {
    if (typeof this.default_endpoint_url === 'function')
      return this.default_endpoint_url(region);

    return this.default_endpoint_url;
  }

  resolve_endpoint_base(region, endpoint_url = null) {
    const raw_endpoint = endpoint_url || this.resolve_default_endpoint_url(region);
    if (!raw_endpoint)
      throw new Error(`[${this.name}] "endpoint_url" is required for this storage provider.`);

    const endpoint_check = this.validate_endpoint_url(raw_endpoint);
    if (!endpoint_check.valid)
      throw new Error(`[${this.name}] ${endpoint_check.error}`);

    const url = new URL(raw_endpoint);
    return {
      origin: url.origin,
      host: url.host,
      base_path: url.pathname === '/' ? '' : url.pathname.replace(/\/+$/g, ''),
    };
  }

  resolve_request_target(config, bucket, key) {
    const endpoint = this.resolve_endpoint_base(config.region, config.endpoint_url);
    const path = join_path_segments(endpoint.base_path, bucket, key);

    return parse_request_target_from_url(`${endpoint.origin}${path}`);
  }

  make_external_id(bucket, key) {
    return `${bucket}/${key}`;
  }

  parse_external_id(external_id) {
    const idx = external_id.indexOf('/');
    return { bucket: external_id.slice(0, idx), key: external_id.slice(idx + 1) };
  }

  make_object_key(file_id) {
    return make_object_key(file_id);
  }

  async build_auth_headers(method, request_target, signing_headers, payload_hash, config) {
    const { amz_date, date_stamp } = get_amz_dates();
    const all = { ...signing_headers, 'x-amz-date': amz_date };
    const sorted_entries = Object.entries(all).sort(([a], [b]) => a.localeCompare(b));
    const canonical_headers = sorted_entries.map(([k, v]) => `${k}:${v}`).join('\n') + '\n';
    const signed_headers_list = sorted_entries.map(([k]) => k).join(';');

    const { authorization } = await sign_aws_request({
      method,
      path: request_target.path,
      query_string: request_target.query_string ?? '',
      canonical_headers,
      signed_headers_list,
      payload_hash,
      access_key_id: config.access_key_id,
      secret_access_key: config.secret_access_key,
      region: config.region,
      service: this.service,
      amz_date,
      date_stamp,
    });

    // 'host' is a forbidden fetch header — strip it; set automatically from URL.
    // eslint-disable-next-line no-unused-vars
    const { host, ...sendable } = all;
    return { ...sendable, Authorization: authorization };
  }

  async send_signed_request(method, request_target, config, {
    payload_hash,
    signing_headers,
    body = null,
    content_length = null,
  }) {
    const auth_headers = await this.build_auth_headers(
      method,
      request_target,
      signing_headers,
      payload_hash,
      config
    );

    if (content_length != null)
      auth_headers['Content-Length'] = String(content_length);

    log_s3(config._debug_env, this.name, 'request.send', {
      method,
      url: request_target.url,
      host: request_target.host,
      path: request_target.path,
      query_string: request_target.query_string,
      content_length,
      payload_hash,
    });

    return fetch(request_target.url, {
      method,
      headers: auth_headers,
      body,
      redirect: 'manual',
    });
  }

  resolve_redirect_retry(response, request_target, config, bucket, key) {
    if (!is_redirect_status(response.status))
      return null;

    const redirect_location = response.headers.get('location');
    const redirect_region = response.headers.get('x-amz-bucket-region') || config.region;
    const retry_config = { ...config, region: redirect_region };
    const retry_target = redirect_location
      ? parse_request_target_from_url(new URL(redirect_location, request_target.url))
      : this.resolve_request_target(retry_config, bucket, key);

    log_s3(config._debug_env, this.name, 'request.redirect', {
      status: response.status,
      from: request_target.url,
      to: retry_target.url,
      redirect_region,
      location_present: Boolean(redirect_location),
    });

    return { retry_config, retry_target, redirect_location };
  }

  async upload(_env, config, file_id, stream, { content_type, size, checksum } = {}) {
    if (size == null) {
      throw new Error(
        `[${this.name}] Content-Length is required for uploads. Provide a Content-Length header or use multipart/form-data.`
      );
    }

    const debug_config = { ...config, _debug_env: _env };
    const object_key = this.make_object_key(file_id);
    const request_target = this.resolve_request_target(debug_config, debug_config.bucket_name, object_key);
    const mime = content_type || 'application/octet-stream';

    log_s3(_env, this.name, 'upload.start', {
      file_id,
      object_key,
      content_type: mime,
      size,
      checksum_present: Boolean(checksum),
      config: summarize_config(debug_config),
      request_target: request_target.url,
    });

    const signing_headers = {
      'content-type': mime,
      'host': request_target.host,
      'x-amz-content-sha256': 'UNSIGNED-PAYLOAD',
    };
    if (checksum) signing_headers['x-amz-checksum-sha256'] = checksum;

    let primary_stream = stream;
    let retry_stream = null;
    if (stream && typeof stream.tee === 'function')
      [primary_stream, retry_stream] = stream.tee();

    let response = await this.send_signed_request('PUT', request_target, debug_config, {
      payload_hash: 'UNSIGNED-PAYLOAD',
      signing_headers,
      body: primary_stream,
      content_length: size,
    });

    log_s3(_env, this.name, 'upload.response', { file_id, status: response.status, request_target: request_target.url });

    const redirect_retry = this.resolve_redirect_retry(
      response,
      request_target,
      debug_config,
      debug_config.bucket_name,
      object_key
    );

    if (redirect_retry) {
      const { retry_config, retry_target, redirect_location } = redirect_retry;

      if (!retry_stream) {
        throw new Error(
          `[${this.name}] Upload redirected to ${redirect_location ?? '(unknown location)'} but the request body is not replayable. ` +
          'Check the configured region and endpoint_url.'
        );
      }

      const retry_headers = {
        ...signing_headers,
        host: retry_target.host,
      };

      response = await this.send_signed_request('PUT', retry_target, { ...retry_config, _debug_env: _env }, {
        payload_hash: 'UNSIGNED-PAYLOAD',
        signing_headers: retry_headers,
        body: retry_stream,
        content_length: size,
      });

      log_s3(_env, this.name, 'upload.retry_response', {
        file_id,
        status: response.status,
        request_target: retry_target.url,
      });
    } else if (retry_stream && typeof retry_stream.cancel === 'function') {
      retry_stream.cancel().catch(() => {});
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '(no response body)');
      throw new Error(`[${this.name}] PutObject failed (${response.status}): ${body}`);
    }

    log_s3(_env, this.name, 'upload.complete', {
      file_id,
      external_id: this.make_external_id(debug_config.bucket_name, object_key),
    });

    return { external_id: this.make_external_id(debug_config.bucket_name, object_key) };
  }

  async get_object(_env, config, external_id, range_header = null) {
    const debug_config = { ...config, _debug_env: _env };
    const { bucket, key } = this.parse_external_id(external_id);
    const request_target = this.resolve_request_target(debug_config, bucket, key);

    log_s3(_env, this.name, 'get_object.start', {
      external_id,
      range_header,
      config: summarize_config(debug_config),
      request_target: request_target.url,
    });

    const signing_headers = {
      'host': request_target.host,
      'x-amz-content-sha256': EMPTY_PAYLOAD_HASH,
    };
    if (range_header) signing_headers.range = range_header;
    let response = await this.send_signed_request('GET', request_target, debug_config, {
      payload_hash: EMPTY_PAYLOAD_HASH,
      signing_headers,
    });

    log_s3(_env, this.name, 'get_object.response', { external_id, status: response.status, request_target: request_target.url });

    const redirect_retry = this.resolve_redirect_retry(response, request_target, debug_config, bucket, key);
    if (redirect_retry) {
      const retry_headers = {
        ...signing_headers,
        host: redirect_retry.retry_target.host,
      };

      response = await this.send_signed_request('GET', redirect_retry.retry_target, { ...redirect_retry.retry_config, _debug_env: _env }, {
        payload_hash: EMPTY_PAYLOAD_HASH,
        signing_headers: retry_headers,
      });

      log_s3(_env, this.name, 'get_object.retry_response', {
        external_id,
        status: response.status,
        request_target: redirect_retry.retry_target.url,
      });
    }

    if (response.status === 404) {
      log_s3(_env, this.name, 'get_object.not_found', { external_id });
      return null;
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '(no response body)');
      throw new Error(`[${this.name}] GetObject failed (${response.status}): ${body}`);
    }

    const content_length = response.headers.get('content-length');
    log_s3(_env, this.name, 'get_object.complete', {
      external_id,
      size: content_length ? Number.parseInt(content_length, 10) : null,
    });

    return {
      body: response.body,
      size: content_length ? Number.parseInt(content_length, 10) : null,
    };
  }

  async delete_object(_env, config, external_id) {
    const debug_config = { ...config, _debug_env: _env };
    const { bucket, key } = this.parse_external_id(external_id);
    const request_target = this.resolve_request_target(debug_config, bucket, key);

    log_s3(_env, this.name, 'delete_object.start', {
      external_id,
      config: summarize_config(debug_config),
      request_target: request_target.url,
    });

    const signing_headers = {
      'host': request_target.host,
      'x-amz-content-sha256': EMPTY_PAYLOAD_HASH,
    };
    let response = await this.send_signed_request('DELETE', request_target, debug_config, {
      payload_hash: EMPTY_PAYLOAD_HASH,
      signing_headers,
    });

    log_s3(_env, this.name, 'delete_object.response', { external_id, status: response.status, request_target: request_target.url });

    const redirect_retry = this.resolve_redirect_retry(response, request_target, debug_config, bucket, key);
    if (redirect_retry) {
      const retry_headers = {
        ...signing_headers,
        host: redirect_retry.retry_target.host,
      };

      response = await this.send_signed_request('DELETE', redirect_retry.retry_target, { ...redirect_retry.retry_config, _debug_env: _env }, {
        payload_hash: EMPTY_PAYLOAD_HASH,
        signing_headers: retry_headers,
      });

      log_s3(_env, this.name, 'delete_object.retry_response', {
        external_id,
        status: response.status,
        request_target: redirect_retry.retry_target.url,
      });
    }

    if (!response.ok && response.status !== 204 && response.status !== 404) {
      const body = await response.text().catch(() => '(no response body)');
      throw new Error(`[${this.name}] DeleteObject failed (${response.status}): ${body}`);
    }

    log_s3(_env, this.name, 'delete_object.complete', { external_id, status: response.status });
  }
}

export { S3CompatibleStorageAdapter, build_s3_compatible_config_names };
