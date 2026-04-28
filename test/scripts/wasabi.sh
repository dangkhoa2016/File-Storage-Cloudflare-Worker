#!/usr/bin/env bash
# wasabi.sh — Test upload / download / delete with Wasabi adapter.
# Usage: bash test/scripts/wasabi.sh
# Override credentials:
#   WASABI_ACCESS_KEY_ID=... WASABI_SECRET_ACCESS_KEY=... WASABI_REGION=ap-southeast-1 \
#   WASABI_BUCKET_NAME=my-bucket WASABI_ENDPOINT_URL=https://s3.ap-southeast-1.wasabisys.com bash test/scripts/wasabi.sh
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

ensure_wasabi_credentials() {
  local missing=0

  if [ "${WASABI_ACCESS_KEY_ID}" = "replace-with-wasabi-access-key-id" ]; then
    fail "WASABI_ACCESS_KEY_ID is still the placeholder value."
    missing=1
  fi

  if [ "${WASABI_SECRET_ACCESS_KEY}" = "replace-with-wasabi-secret-access-key" ]; then
    fail "WASABI_SECRET_ACCESS_KEY is still the placeholder value."
    missing=1
  fi

  if [ "${WASABI_BUCKET_NAME}" = "my-wasabi-test-bucket" ]; then
    fail "WASABI_BUCKET_NAME is still the placeholder value."
    missing=1
  fi

  if [ "$missing" -eq 1 ]; then
    note "Provide real Wasabi credentials via environment variables before running this script."
    note "Example: WASABI_ACCESS_KEY_ID=... WASABI_SECRET_ACCESS_KEY=... WASABI_BUCKET_NAME=... bash test/scripts/wasabi.sh"
    exit 1
  fi
}

ensure_wasabi_credentials

WASABI_ENDPOINT_FORM_ARGS=()
WASABI_ENDPOINT_HEADER_ARGS=()
if [ -n "${WASABI_ENDPOINT_URL}" ]; then
  WASABI_ENDPOINT_FORM_ARGS=(-F "wasabi_endpoint_url=${WASABI_ENDPOINT_URL}")
  WASABI_ENDPOINT_HEADER_ARGS=(-H "x-wasabi-endpoint-url: ${WASABI_ENDPOINT_URL}")
fi

echo -e "${CYAN}▶ Wasabi Adapter Tests${NC}"
note "Current credentials:"
note "  WASABI_ACCESS_KEY_ID = $(mask_value "${WASABI_ACCESS_KEY_ID}")"
note "  WASABI_REGION        = ${WASABI_REGION}"
note "  WASABI_BUCKET_NAME   = ${WASABI_BUCKET_NAME}"
note "  WASABI_ENDPOINT_URL  = ${WASABI_ENDPOINT_URL:-<default Wasabi endpoint>}"
note "  (override via environment variables before running the script)"

# ─────────────────────────────────────────────────────────────────────────────
# 1. Upload — multipart/form-data, credentials via form fields
# ─────────────────────────────────────────────────────────────────────────────
header "1. Upload (Wasabi) — multipart + form-field credentials"

TMP=$(mktemp /tmp/wasabi_multipart_XXXXXX.txt)
echo "Wasabi multipart upload test at $(date)" > "$TMP"

RESP=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=private" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP};type=text/plain" \
  -F "storage_type=wasabi" \
  -F "wasabi_access_key_id=${WASABI_ACCESS_KEY_ID}" \
  -F "wasabi_secret_access_key=${WASABI_SECRET_ACCESS_KEY}" \
  -F "wasabi_region=${WASABI_REGION}" \
  -F "wasabi_bucket_name=${WASABI_BUCKET_NAME}" \
  "${WASABI_ENDPOINT_FORM_ARGS[@]}")
echo "$RESP"

FILE_ID=$(extract_id "$RESP")
ok "FILE_ID: ${FILE_ID}"
rm -f "$TMP"

# ─────────────────────────────────────────────────────────────────────────────
# 2. Upload — octet-stream, credentials via x-wasabi-* headers
# ─────────────────────────────────────────────────────────────────────────────
header "2. Upload (Wasabi) — octet-stream + header credentials"

TMP2=$(mktemp /tmp/wasabi_octet_XXXXXX.txt)
echo "Wasabi octet header test at $(date)" > "$TMP2"
SIZE=$(wc -c < "$TMP2" | tr -d ' ')

RESP2=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=private&storage_type=wasabi" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: text/plain" \
  -H "x-filename: wasabi-header-test.txt" \
  -H "Content-Length: ${SIZE}" \
  -H "x-wasabi-access-key-id: ${WASABI_ACCESS_KEY_ID}" \
  -H "x-wasabi-secret-access-key: ${WASABI_SECRET_ACCESS_KEY}" \
  -H "x-wasabi-region: ${WASABI_REGION}" \
  -H "x-wasabi-bucket-name: ${WASABI_BUCKET_NAME}" \
  "${WASABI_ENDPOINT_HEADER_ARGS[@]}" \
  --data-binary "@${TMP2}")
echo "$RESP2"

FILE_ID2=$(extract_id "$RESP2")
ok "FILE_ID (octet): ${FILE_ID2}"
rm -f "$TMP2"

# ─────────────────────────────────────────────────────────────────────────────
# 3. Content — full inline stream
# ─────────────────────────────────────────────────────────────────────────────
header "3. Content (Wasabi) — full inline stream"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  OUT=$(mktemp /tmp/wasabi_download_XXXXXX)
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-wasabi-access-key-id: ${WASABI_ACCESS_KEY_ID}" \
    -H "x-wasabi-secret-access-key: ${WASABI_SECRET_ACCESS_KEY}" \
    -H "x-wasabi-region: ${WASABI_REGION}" \
    -H "x-wasabi-bucket-name: ${WASABI_BUCKET_NAME}" \
    "${WASABI_ENDPOINT_HEADER_ARGS[@]}" \
    -o "$OUT" \
    "${BASE_URL}/files/${FILE_ID}/content"
  echo "Downloaded content:"
  cat "$OUT"
  rm -f "$OUT"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 4. Content — Range header (expect 206)
# ─────────────────────────────────────────────────────────────────────────────
header "4. Content (Wasabi) — Range: bytes=0-9 (expect 206)"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Range: bytes=0-9" \
    -H "x-wasabi-access-key-id: ${WASABI_ACCESS_KEY_ID}" \
    -H "x-wasabi-secret-access-key: ${WASABI_SECRET_ACCESS_KEY}" \
    -H "x-wasabi-region: ${WASABI_REGION}" \
    -H "x-wasabi-bucket-name: ${WASABI_BUCKET_NAME}" \
    "${WASABI_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${FILE_ID}/content"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 5. Download — /download returns attachment
# ─────────────────────────────────────────────────────────────────────────────
header "5. Download (Wasabi) — /download returns Content-Disposition: attachment"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -I \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-wasabi-access-key-id: ${WASABI_ACCESS_KEY_ID}" \
    -H "x-wasabi-secret-access-key: ${WASABI_SECRET_ACCESS_KEY}" \
    -H "x-wasabi-region: ${WASABI_REGION}" \
    -H "x-wasabi-bucket-name: ${WASABI_BUCKET_NAME}" \
    "${WASABI_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${FILE_ID}/download" \
    | grep -i "content-disposition: attachment;"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 6. Delete
# ─────────────────────────────────────────────────────────────────────────────
header "6. Delete (Wasabi) — DELETE /files/:id"

if [ -z "${FILE_ID:-}" ] && [ -z "${FILE_ID2:-}" ]; then
  note "Skipping: upload steps did not succeed"
else
  if [ -n "${FILE_ID:-}" ]; then
    curl -s -w "\nHTTP %{http_code}\n" \
      -X DELETE \
      -H "Authorization: Bearer ${TOKEN}" \
      -H "x-wasabi-access-key-id: ${WASABI_ACCESS_KEY_ID}" \
      -H "x-wasabi-secret-access-key: ${WASABI_SECRET_ACCESS_KEY}" \
      -H "x-wasabi-region: ${WASABI_REGION}" \
      -H "x-wasabi-bucket-name: ${WASABI_BUCKET_NAME}" \
      "${WASABI_ENDPOINT_HEADER_ARGS[@]}" \
      "${BASE_URL}/files/${FILE_ID}"
  else
    note "Skipping delete for step 1: upload did not succeed"
  fi

  if [ -n "${FILE_ID2:-}" ] && [ "${FILE_ID2}" != "${FILE_ID:-}" ]; then
    curl -s -w "\nHTTP %{http_code}\n" \
      -X DELETE \
      -H "Authorization: Bearer ${TOKEN}" \
      -H "x-wasabi-access-key-id: ${WASABI_ACCESS_KEY_ID}" \
      -H "x-wasabi-secret-access-key: ${WASABI_SECRET_ACCESS_KEY}" \
      -H "x-wasabi-region: ${WASABI_REGION}" \
      -H "x-wasabi-bucket-name: ${WASABI_BUCKET_NAME}" \
      "${WASABI_ENDPOINT_HEADER_ARGS[@]}" \
      "${BASE_URL}/files/${FILE_ID2}"
  else
    note "Skipping delete for step 2: upload did not succeed"
  fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# 7. Validation — missing per-request credentials
# ─────────────────────────────────────────────────────────────────────────────
header "7. Validation — missing per-request Wasabi credentials"

note "This may still succeed if the owner already has stored Wasabi config in user_storage_settings."

TMP3=$(mktemp /tmp/wasabi_bad_XXXXXX.txt)
RESP3_BODY=$(mktemp /tmp/wasabi_bad_resp_XXXXXX.json)
echo "bad test" > "$TMP3"

STATUS3=$(curl -s \
  -o "$RESP3_BODY" \
  -w '%{http_code}' \
  -X POST "${BASE_URL}/files?storage_type=wasabi" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP3};type=text/plain" \
  -F "wasabi_region=${WASABI_REGION}")

cat "$RESP3_BODY"
echo
echo "HTTP ${STATUS3}"
# Missing access_key_id, secret_access_key, bucket_name.
# Expect 400 only when no stored Wasabi config fallback exists for this owner.

VALIDATION_FILE_ID=$(extract_id "$(cat "$RESP3_BODY")")
if [[ "$STATUS3" =~ ^20[0-6]$ ]] && [ -n "$VALIDATION_FILE_ID" ]; then
  note "Cleaning up validation upload: ${VALIDATION_FILE_ID}"
  curl -s -w "\nHTTP %{http_code}\n" \
    -X DELETE \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-wasabi-access-key-id: ${WASABI_ACCESS_KEY_ID}" \
    -H "x-wasabi-secret-access-key: ${WASABI_SECRET_ACCESS_KEY}" \
    -H "x-wasabi-region: ${WASABI_REGION}" \
    -H "x-wasabi-bucket-name: ${WASABI_BUCKET_NAME}" \
    "${WASABI_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${VALIDATION_FILE_ID}"
fi

rm -f "$TMP3"
rm -f "$RESP3_BODY"

# ─────────────────────────────────────────────────────────────────────────────
# 8. Validation — malformed endpoint_url (expect 400)
# ─────────────────────────────────────────────────────────────────────────────
header "8. Validation — malformed endpoint_url (expect 400)"

TMP4=$(mktemp /tmp/wasabi_bad_fmt_XXXXXX.txt)
echo "format test" > "$TMP4"

curl -s -w "\nHTTP %{http_code}\n" \
  -X POST "${BASE_URL}/files?storage_type=wasabi" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP4};type=text/plain" \
  -F "wasabi_access_key_id=${WASABI_ACCESS_KEY_ID}" \
  -F "wasabi_secret_access_key=${WASABI_SECRET_ACCESS_KEY}" \
  -F "wasabi_region=${WASABI_REGION}" \
  -F "wasabi_bucket_name=${WASABI_BUCKET_NAME}" \
  -F "wasabi_endpoint_url=not-a-url"

rm -f "$TMP4"

echo -e "\n${GREEN}✓ wasabi.sh done.${NC}\n"
