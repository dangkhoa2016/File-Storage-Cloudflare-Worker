#!/usr/bin/env bash
# s3.sh — Test upload / download / delete with AWS S3 adapter.
# Usage: bash test/scripts/s3.sh
# Override credentials:
#   S3_ACCESS_KEY_ID=AKIA... S3_SECRET_ACCESS_KEY=... S3_REGION=us-east-1 \
#   S3_BUCKET_NAME=my-bucket S3_ENDPOINT_URL=https://storage.example.com bash test/scripts/s3.sh
set -euo pipefail
source "$(dirname "$0")/common.sh"

mask_value() {
  local value="$1"

  if [ -z "$value" ]; then
    printf '<empty>'
    return
  fi

  if [ "${#value}" -le 8 ]; then
    printf '%s' "$value"
    return
  fi

  printf '%s...%s' "${value:0:4}" "${value: -4}"
}

ensure_s3_credentials() {
  local missing=0

  if [ "${S3_ACCESS_KEY_ID}" = "AKIAIOSFODNN7EXAMPLE" ]; then
    fail "S3_ACCESS_KEY_ID is still the placeholder value."
    missing=1
  fi

  if [ "${S3_SECRET_ACCESS_KEY}" = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" ]; then
    fail "S3_SECRET_ACCESS_KEY is still the placeholder value."
    missing=1
  fi

  if [ "${S3_BUCKET_NAME}" = "my-test-bucket" ]; then
    fail "S3_BUCKET_NAME is still the placeholder value."
    missing=1
  fi

  if [ "$missing" -eq 1 ]; then
    note "Provide real S3 credentials via environment variables before running this script."
    note "Example: S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... S3_BUCKET_NAME=... bash test/scripts/s3.sh"
    exit 1
  fi
}

ensure_s3_credentials

S3_ENDPOINT_FORM_ARGS=()
S3_ENDPOINT_HEADER_ARGS=()
if [ -n "${S3_ENDPOINT_URL}" ]; then
  S3_ENDPOINT_FORM_ARGS=(-F "s3_endpoint_url=${S3_ENDPOINT_URL}")
  S3_ENDPOINT_HEADER_ARGS=(-H "x-s3-endpoint-url: ${S3_ENDPOINT_URL}")
fi

echo -e "${CYAN}▶ S3 Adapter Tests${NC}"
note "Current credentials:"
note "  S3_ACCESS_KEY_ID = $(mask_value "${S3_ACCESS_KEY_ID}")"
note "  S3_REGION        = ${S3_REGION}"
note "  S3_BUCKET_NAME   = ${S3_BUCKET_NAME}"
note "  S3_ENDPOINT_URL  = ${S3_ENDPOINT_URL:-<default AWS endpoint>}"
note "  (override via environment variables before running the script)"

# ─────────────────────────────────────────────────────────────────────────────
# 1. Upload — multipart/form-data, credentials via form fields
# ─────────────────────────────────────────────────────────────────────────────
header "1. Upload (S3) — multipart + form-field credentials"

TMP=$(mktemp /tmp/s3_multipart_XXXXXX.txt)
echo "S3 multipart upload test at $(date)" > "$TMP"

RESP=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=private" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP};type=text/plain" \
  -F "storage_type=s3" \
  -F "s3_access_key_id=${S3_ACCESS_KEY_ID}" \
  -F "s3_secret_access_key=${S3_SECRET_ACCESS_KEY}" \
  -F "s3_region=${S3_REGION}" \
  -F "s3_bucket_name=${S3_BUCKET_NAME}" \
  "${S3_ENDPOINT_FORM_ARGS[@]}")
echo "$RESP"

FILE_ID=$(extract_id "$RESP")
ok "FILE_ID: ${FILE_ID}"
rm -f "$TMP"

# ─────────────────────────────────────────────────────────────────────────────
# 2. Upload — octet-stream, credentials via x-s3-* headers
# ─────────────────────────────────────────────────────────────────────────────
header "2. Upload (S3) — octet-stream + header credentials"

TMP2=$(mktemp /tmp/s3_octet_XXXXXX.txt)
echo "S3 octet header test at $(date)" > "$TMP2"
SIZE=$(wc -c < "$TMP2" | tr -d ' ')

RESP2=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=private&storage_type=s3" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: text/plain" \
  -H "x-filename: s3-header-test.txt" \
  -H "Content-Length: ${SIZE}" \
  -H "x-s3-access-key-id: ${S3_ACCESS_KEY_ID}" \
  -H "x-s3-secret-access-key: ${S3_SECRET_ACCESS_KEY}" \
  -H "x-s3-region: ${S3_REGION}" \
  -H "x-s3-bucket-name: ${S3_BUCKET_NAME}" \
  "${S3_ENDPOINT_HEADER_ARGS[@]}" \
  --data-binary "@${TMP2}")
echo "$RESP2"

FILE_ID2=$(extract_id "$RESP2")
ok "FILE_ID (octet): ${FILE_ID2}"
rm -f "$TMP2"

# ─────────────────────────────────────────────────────────────────────────────
# 3. Content — full inline stream
# ─────────────────────────────────────────────────────────────────────────────
header "3. Content (S3) — full inline stream"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  OUT=$(mktemp /tmp/s3_download_XXXXXX)
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-s3-access-key-id: ${S3_ACCESS_KEY_ID}" \
    -H "x-s3-secret-access-key: ${S3_SECRET_ACCESS_KEY}" \
    -H "x-s3-region: ${S3_REGION}" \
    -H "x-s3-bucket-name: ${S3_BUCKET_NAME}" \
    "${S3_ENDPOINT_HEADER_ARGS[@]}" \
    -o "$OUT" \
    "${BASE_URL}/files/${FILE_ID}/content"
  echo "Downloaded content:"
  cat "$OUT"
  rm -f "$OUT"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 4. Content — Range header (expect 206)
# ─────────────────────────────────────────────────────────────────────────────
header "4. Content (S3) — Range: bytes=0-9 (expect 206)"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Range: bytes=0-9" \
    -H "x-s3-access-key-id: ${S3_ACCESS_KEY_ID}" \
    -H "x-s3-secret-access-key: ${S3_SECRET_ACCESS_KEY}" \
    -H "x-s3-region: ${S3_REGION}" \
    -H "x-s3-bucket-name: ${S3_BUCKET_NAME}" \
    "${S3_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${FILE_ID}/content"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 5. Download — /download returns attachment
# ─────────────────────────────────────────────────────────────────────────────
header "5. Download (S3) — /download returns Content-Disposition: attachment"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -I \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-s3-access-key-id: ${S3_ACCESS_KEY_ID}" \
    -H "x-s3-secret-access-key: ${S3_SECRET_ACCESS_KEY}" \
    -H "x-s3-region: ${S3_REGION}" \
    -H "x-s3-bucket-name: ${S3_BUCKET_NAME}" \
    "${S3_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${FILE_ID}/download" \
    | grep -i "content-disposition: attachment;"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 6. Delete
# ─────────────────────────────────────────────────────────────────────────────
header "6. Delete (S3) — DELETE /files/:id"

if [ -z "${FILE_ID:-}" ] && [ -z "${FILE_ID2:-}" ]; then
  note "Skipping: upload steps did not succeed"
else
  if [ -n "${FILE_ID:-}" ]; then
    curl -s -w "\nHTTP %{http_code}\n" \
      -X DELETE \
      -H "Authorization: Bearer ${TOKEN}" \
      -H "x-s3-access-key-id: ${S3_ACCESS_KEY_ID}" \
      -H "x-s3-secret-access-key: ${S3_SECRET_ACCESS_KEY}" \
      -H "x-s3-region: ${S3_REGION}" \
      -H "x-s3-bucket-name: ${S3_BUCKET_NAME}" \
      "${S3_ENDPOINT_HEADER_ARGS[@]}" \
      "${BASE_URL}/files/${FILE_ID}"
  else
    note "Skipping delete for step 1: upload did not succeed"
  fi

  if [ -n "${FILE_ID2:-}" ] && [ "${FILE_ID2}" != "${FILE_ID:-}" ]; then
    curl -s -w "\nHTTP %{http_code}\n" \
      -X DELETE \
      -H "Authorization: Bearer ${TOKEN}" \
      -H "x-s3-access-key-id: ${S3_ACCESS_KEY_ID}" \
      -H "x-s3-secret-access-key: ${S3_SECRET_ACCESS_KEY}" \
      -H "x-s3-region: ${S3_REGION}" \
      -H "x-s3-bucket-name: ${S3_BUCKET_NAME}" \
      "${S3_ENDPOINT_HEADER_ARGS[@]}" \
      "${BASE_URL}/files/${FILE_ID2}"
  else
    note "Skipping delete for step 2: upload did not succeed"
  fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# 7. Validation — missing per-request credentials
# ─────────────────────────────────────────────────────────────────────────────
header "7. Validation — missing per-request S3 credentials"

note "This may still succeed if the owner already has stored S3 config in user_storage_settings."

TMP3=$(mktemp /tmp/s3_bad_XXXXXX.txt)
RESP3_BODY=$(mktemp /tmp/s3_bad_resp_XXXXXX.json)
echo "bad test" > "$TMP3"

STATUS3=$(curl -s \
  -o "$RESP3_BODY" \
  -w '%{http_code}' \
  -X POST "${BASE_URL}/files?storage_type=s3" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP3};type=text/plain" \
  -F "s3_region=${S3_REGION}")

cat "$RESP3_BODY"
echo
echo "HTTP ${STATUS3}"
# Missing access_key_id, secret_access_key, bucket_name.
# Expect 400 only when no stored S3 config fallback exists for this owner.

VALIDATION_FILE_ID=$(extract_id "$(cat "$RESP3_BODY")")
if [[ "$STATUS3" =~ ^20[0-6]$ ]] && [ -n "$VALIDATION_FILE_ID" ]; then
  note "Cleaning up validation upload: ${VALIDATION_FILE_ID}"
  curl -s -w "\nHTTP %{http_code}\n" \
    -X DELETE \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-s3-access-key-id: ${S3_ACCESS_KEY_ID}" \
    -H "x-s3-secret-access-key: ${S3_SECRET_ACCESS_KEY}" \
    -H "x-s3-region: ${S3_REGION}" \
    -H "x-s3-bucket-name: ${S3_BUCKET_NAME}" \
    "${S3_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${VALIDATION_FILE_ID}"
fi

rm -f "$TMP3"
rm -f "$RESP3_BODY"

# ─────────────────────────────────────────────────────────────────────────────
# 8. Validation — malformed endpoint_url (expect 400)
# ─────────────────────────────────────────────────────────────────────────────
header "8. Validation — malformed endpoint_url (expect 400)"

TMP4=$(mktemp /tmp/s3_bad_fmt_XXXXXX.txt)
echo "format test" > "$TMP4"

curl -s -w "\nHTTP %{http_code}\n" \
  -X POST "${BASE_URL}/files?storage_type=s3" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP4};type=text/plain" \
  -F "s3_access_key_id=${S3_ACCESS_KEY_ID}" \
  -F "s3_secret_access_key=${S3_SECRET_ACCESS_KEY}" \
  -F "s3_region=${S3_REGION}" \
  -F "s3_bucket_name=${S3_BUCKET_NAME}" \
  -F "s3_endpoint_url=not-a-url"

rm -f "$TMP4"

echo -e "\n${GREEN}✓ s3.sh done.${NC}\n"
