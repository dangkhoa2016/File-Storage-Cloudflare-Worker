// AWS Signature Version 4 utilities.
// Uses SubtleCrypto — available natively in Cloudflare Workers (no external deps).
//
// Used by: S3 adapter (s3.js).

const ENCODER = new TextEncoder();

// SHA-256 of empty string — used as payload hash for GET / DELETE requests.
const EMPTY_PAYLOAD_HASH =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

// ── Date helpers ──────────────────────────────────────────────────────────────

// Returns { date_stamp: 'YYYYMMDD', amz_date: 'YYYYMMDDTHHMMSSZ' }
function get_amz_dates(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const y  = date.getUTCFullYear();
  const mo = pad(date.getUTCMonth() + 1);
  const d  = pad(date.getUTCDate());
  const h  = pad(date.getUTCHours());
  const mi = pad(date.getUTCMinutes());
  const s  = pad(date.getUTCSeconds());
  const date_stamp = `${y}${mo}${d}`;
  const amz_date   = `${date_stamp}T${h}${mi}${s}Z`;
  return { date_stamp, amz_date };
}

// ── Crypto helpers ────────────────────────────────────────────────────────────

async function hmac_sha256(key, message) {
  const crypto_key = await crypto.subtle.importKey(
    'raw',
    key instanceof Uint8Array ? key : ENCODER.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(
    await crypto.subtle.sign('HMAC', crypto_key, ENCODER.encode(message))
  );
}

function to_hex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256_hex(data) {
  const input = typeof data === 'string' ? ENCODER.encode(data) : data;
  const hash  = await crypto.subtle.digest('SHA-256', input);
  return to_hex(new Uint8Array(hash));
}

// ── Signing key derivation ────────────────────────────────────────────────────

// Derives the SigV4 signing key via HMAC chain:
// HMAC( HMAC( HMAC( HMAC("AWS4"+secretKey, date), region), service), "aws4_request" )
async function derive_signing_key(secret_key, date_stamp, region, service) {
  const k_date    = await hmac_sha256(`AWS4${secret_key}`, date_stamp);
  const k_region  = await hmac_sha256(k_date, region);
  const k_service = await hmac_sha256(k_region, service);
  return hmac_sha256(k_service, 'aws4_request');
}

// ── Main signing function ─────────────────────────────────────────────────────

// Builds and signs a canonical AWS request.
//
// Parameters:
//   method              — HTTP verb (GET, PUT, DELETE, POST)
//   path                — URL-encoded path (e.g. '/my-bucket/files/uuid')
//   query_string        — query string WITHOUT leading '?' (use '' if none)
//   canonical_headers   — pre-built, lower-cased, alphanumerically sorted,
//                         newline-separated "key:value\n" string (trailing \n required)
//   signed_headers_list — semicolon-joined sorted header names (must match canonical_headers)
//   payload_hash        — 'UNSIGNED-PAYLOAD' for streaming, EMPTY_PAYLOAD_HASH for no-body
//   access_key_id       — AWS/compatible access key
//   secret_access_key   — AWS/compatible secret key
//   region              — AWS region string (e.g. 'us-east-1')
//   service             — AWS service name (default 's3')
//   amz_date            — x-amz-date value (YYYYMMDDTHHMMSSZ)
//   date_stamp          — date_stamp portion (YYYYMMDD)
//
// Returns { authorization }
async function sign_aws_request({
  method,
  path,
  query_string = '',
  canonical_headers,
  signed_headers_list,
  payload_hash,
  access_key_id,
  secret_access_key,
  region,
  service = 's3',
  amz_date,
  date_stamp,
}) {
  const canonical_request = [
    method.toUpperCase(),
    path,
    query_string,
    canonical_headers,       // must end with '\n'
    signed_headers_list,
    payload_hash,
  ].join('\n');

  const credential_scope = `${date_stamp}/${region}/${service}/aws4_request`;
  const string_to_sign   = [
    'AWS4-HMAC-SHA256',
    amz_date,
    credential_scope,
    await sha256_hex(canonical_request),
  ].join('\n');

  const signing_key = await derive_signing_key(secret_access_key, date_stamp, region, service);
  const signature   = to_hex(await hmac_sha256(signing_key, string_to_sign));

  return {
    authorization:
      `AWS4-HMAC-SHA256 Credential=${access_key_id}/${credential_scope}, ` +
      `SignedHeaders=${signed_headers_list}, Signature=${signature}`,
  };
}

export { sign_aws_request, get_amz_dates, sha256_hex, to_hex, EMPTY_PAYLOAD_HASH };
