#!/usr/bin/env bash
# tebi.sh — Test upload / download / delete with Tebi adapter.
# Usage: bash test/scripts/tebi.sh
# Override credentials:
#   TEBI_ACCESS_KEY_ID=... TEBI_SECRET_ACCESS_KEY=... TEBI_REGION=global \
#   TEBI_BUCKET_NAME=my-bucket TEBI_ENDPOINT_URL=https://s3.tebi.io bash test/scripts/tebi.sh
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

ensure_tebi_credentials() {
  local missing=0

  if [ "${TEBI_ACCESS_KEY_ID}" = "replace-with-tebi-access-key-id" ]; then
    fail "TEBI_ACCESS_KEY_ID is still the placeholder value."
    missing=1
  fi

  if [ "${TEBI_SECRET_ACCESS_KEY}" = "replace-with-tebi-secret-access-key" ]; then
    fail "TEBI_SECRET_ACCESS_KEY is still the placeholder value."
    missing=1
  fi

  if [ "${TEBI_BUCKET_NAME}" = "replace-with-tebi-bucket-name" ]; then
    fail "TEBI_BUCKET_NAME is still the placeholder value."
    missing=1
  fi

  if [ "$missing" -eq 1 ]; then
    note "Provide real Tebi credentials via environment variables before running this script."
    note "Example: TEBI_ACCESS_KEY_ID=... TEBI_SECRET_ACCESS_KEY=... TEBI_BUCKET_NAME=... bash test/scripts/tebi.sh"
    exit 1
  fi
}

ensure_tebi_credentials

TEBI_ENDPOINT_FORM_ARGS=()
TEBI_ENDPOINT_HEADER_ARGS=()
if [ -n "${TEBI_ENDPOINT_URL}" ]; then
  TEBI_ENDPOINT_FORM_ARGS=(-F "tebi_endpoint_url=${TEBI_ENDPOINT_URL}")
  TEBI_ENDPOINT_HEADER_ARGS=(-H "x-tebi-endpoint-url: ${TEBI_ENDPOINT_URL}")
fi

echo -e "${CYAN}▶ Tebi Adapter Tests${NC}"
note "Current credentials:"
note "  TEBI_ACCESS_KEY_ID = $(mask_value "${TEBI_ACCESS_KEY_ID}")"
note "  TEBI_REGION        = ${TEBI_REGION}"
note "  TEBI_BUCKET_NAME   = ${TEBI_BUCKET_NAME}"
note "  TEBI_ENDPOINT_URL  = ${TEBI_ENDPOINT_URL:-<default Tebi endpoint>}"
note "  (override via environment variables before running the script)"

# ─────────────────────────────────────────────────────────────────────────────
# 1. Upload — multipart/form-data, credentials via form fields
# ─────────────────────────────────────────────────────────────────────────────
header "1. Upload (Tebi) — multipart + form-field credentials"

TMP=$(mktemp /tmp/tebi_multipart_XXXXXX.txt)
echo "Tebi multipart upload test at $(date)" > "$TMP"

RESP=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=private" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP};type=text/plain" \
  -F "storage_type=tebi" \
  -F "tebi_access_key_id=${TEBI_ACCESS_KEY_ID}" \
  -F "tebi_secret_access_key=${TEBI_SECRET_ACCESS_KEY}" \
  -F "tebi_region=${TEBI_REGION}" \
  -F "tebi_bucket_name=${TEBI_BUCKET_NAME}" \
  "${TEBI_ENDPOINT_FORM_ARGS[@]}")
echo "$RESP"

FILE_ID=$(extract_id "$RESP")
ok "FILE_ID: ${FILE_ID}"
rm -f "$TMP"

# ─────────────────────────────────────────────────────────────────────────────
# 2. Upload — octet-stream, credentials via x-tebi-* headers
# ─────────────────────────────────────────────────────────────────────────────
header "2. Upload (Tebi) — octet-stream + header credentials"

TMP2=$(mktemp /tmp/tebi_octet_XXXXXX.txt)
echo "Tebi octet header test at $(date)" > "$TMP2"
SIZE=$(wc -c < "$TMP2" | tr -d ' ')

RESP2=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=private&storage_type=tebi" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: text/plain" \
  -H "x-filename: tebi-header-test.txt" \
  -H "Content-Length: ${SIZE}" \
  -H "x-tebi-access-key-id: ${TEBI_ACCESS_KEY_ID}" \
  -H "x-tebi-secret-access-key: ${TEBI_SECRET_ACCESS_KEY}" \
  -H "x-tebi-region: ${TEBI_REGION}" \
  -H "x-tebi-bucket-name: ${TEBI_BUCKET_NAME}" \
  "${TEBI_ENDPOINT_HEADER_ARGS[@]}" \
  --data-binary "@${TMP2}")
echo "$RESP2"

FILE_ID2=$(extract_id "$RESP2")
ok "FILE_ID (octet): ${FILE_ID2}"
rm -f "$TMP2"

# ─────────────────────────────────────────────────────────────────────────────
# 3. Content — full inline stream
# ─────────────────────────────────────────────────────────────────────────────
header "3. Content (Tebi) — full inline stream"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  OUT=$(mktemp /tmp/tebi_download_XXXXXX)
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-tebi-access-key-id: ${TEBI_ACCESS_KEY_ID}" \
    -H "x-tebi-secret-access-key: ${TEBI_SECRET_ACCESS_KEY}" \
    -H "x-tebi-region: ${TEBI_REGION}" \
    -H "x-tebi-bucket-name: ${TEBI_BUCKET_NAME}" \
    "${TEBI_ENDPOINT_HEADER_ARGS[@]}" \
    -o "$OUT" \
    "${BASE_URL}/files/${FILE_ID}/content"
  echo "Downloaded content:"
  cat "$OUT"
  rm -f "$OUT"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 4. Content — Range header (expect 206)
# ─────────────────────────────────────────────────────────────────────────────
header "4. Content (Tebi) — Range: bytes=0-9 (expect 206)"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Range: bytes=0-9" \
    -H "x-tebi-access-key-id: ${TEBI_ACCESS_KEY_ID}" \
    -H "x-tebi-secret-access-key: ${TEBI_SECRET_ACCESS_KEY}" \
    -H "x-tebi-region: ${TEBI_REGION}" \
    -H "x-tebi-bucket-name: ${TEBI_BUCKET_NAME}" \
    "${TEBI_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${FILE_ID}/content"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 5. Download — /download returns attachment
# ─────────────────────────────────────────────────────────────────────────────
header "5. Download (Tebi) — /download returns Content-Disposition: attachment"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -I \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-tebi-access-key-id: ${TEBI_ACCESS_KEY_ID}" \
    -H "x-tebi-secret-access-key: ${TEBI_SECRET_ACCESS_KEY}" \
    -H "x-tebi-region: ${TEBI_REGION}" \
    -H "x-tebi-bucket-name: ${TEBI_BUCKET_NAME}" \
    "${TEBI_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${FILE_ID}/download" \
    | grep -i "content-disposition: attachment;"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 6. Delete
# ─────────────────────────────────────────────────────────────────────────────
header "6. Delete (Tebi) — DELETE /files/:id"

if [ -z "${FILE_ID:-}" ] && [ -z "${FILE_ID2:-}" ]; then
  note "Skipping: upload steps did not succeed"
else
  if [ -n "${FILE_ID:-}" ]; then
    curl -s -w "\nHTTP %{http_code}\n" \
      -X DELETE \
      -H "Authorization: Bearer ${TOKEN}" \
      -H "x-tebi-access-key-id: ${TEBI_ACCESS_KEY_ID}" \
      -H "x-tebi-secret-access-key: ${TEBI_SECRET_ACCESS_KEY}" \
      -H "x-tebi-region: ${TEBI_REGION}" \
      -H "x-tebi-bucket-name: ${TEBI_BUCKET_NAME}" \
      "${TEBI_ENDPOINT_HEADER_ARGS[@]}" \
      "${BASE_URL}/files/${FILE_ID}"
  else
    note "Skipping delete for step 1: upload did not succeed"
  fi

  if [ -n "${FILE_ID2:-}" ] && [ "${FILE_ID2}" != "${FILE_ID:-}" ]; then
    curl -s -w "\nHTTP %{http_code}\n" \
      -X DELETE \
      -H "Authorization: Bearer ${TOKEN}" \
      -H "x-tebi-access-key-id: ${TEBI_ACCESS_KEY_ID}" \
      -H "x-tebi-secret-access-key: ${TEBI_SECRET_ACCESS_KEY}" \
      -H "x-tebi-region: ${TEBI_REGION}" \
      -H "x-tebi-bucket-name: ${TEBI_BUCKET_NAME}" \
      "${TEBI_ENDPOINT_HEADER_ARGS[@]}" \
      "${BASE_URL}/files/${FILE_ID2}"
  else
    note "Skipping delete for step 2: upload did not succeed"
  fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# 7. Validation — missing per-request credentials
# ─────────────────────────────────────────────────────────────────────────────
header "7. Validation — missing per-request Tebi credentials"

note "This may still succeed if the owner already has stored Tebi config in user_storage_settings."

TMP3=$(mktemp /tmp/tebi_bad_XXXXXX.txt)
RESP3_BODY=$(mktemp /tmp/tebi_bad_resp_XXXXXX.json)
echo "bad test" > "$TMP3"

STATUS3=$(curl -s \
  -o "$RESP3_BODY" \
  -w '%{http_code}' \
  -X POST "${BASE_URL}/files?storage_type=tebi" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP3};type=text/plain" \
  -F "tebi_region=${TEBI_REGION}")

cat "$RESP3_BODY"
echo
echo "HTTP ${STATUS3}"
# Missing access_key_id, secret_access_key, bucket_name.
# Expect 400 only when no stored Tebi config fallback exists for this owner.

VALIDATION_FILE_ID=$(extract_id "$(cat "$RESP3_BODY")")
if [[ "$STATUS3" =~ ^20[0-6]$ ]] && [ -n "$VALIDATION_FILE_ID" ]; then
  note "Cleaning up validation upload: ${VALIDATION_FILE_ID}"
  curl -s -w "\nHTTP %{http_code}\n" \
    -X DELETE \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "x-tebi-access-key-id: ${TEBI_ACCESS_KEY_ID}" \
    -H "x-tebi-secret-access-key: ${TEBI_SECRET_ACCESS_KEY}" \
    -H "x-tebi-region: ${TEBI_REGION}" \
    -H "x-tebi-bucket-name: ${TEBI_BUCKET_NAME}" \
    "${TEBI_ENDPOINT_HEADER_ARGS[@]}" \
    "${BASE_URL}/files/${VALIDATION_FILE_ID}"
fi

rm -f "$TMP3"
rm -f "$RESP3_BODY"

# ─────────────────────────────────────────────────────────────────────────────
# 8. Validation — malformed endpoint_url (expect 400)
# ─────────────────────────────────────────────────────────────────────────────
header "8. Validation — malformed endpoint_url (expect 400)"

TMP4=$(mktemp /tmp/tebi_bad_fmt_XXXXXX.txt)
echo "format test" > "$TMP4"

curl -s -w "\nHTTP %{http_code}\n" \
  -X POST "${BASE_URL}/files?storage_type=tebi" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP4};type=text/plain" \
  -F "tebi_access_key_id=${TEBI_ACCESS_KEY_ID}" \
  -F "tebi_secret_access_key=${TEBI_SECRET_ACCESS_KEY}" \
  -F "tebi_region=${TEBI_REGION}" \
  -F "tebi_bucket_name=${TEBI_BUCKET_NAME}" \
  -F "tebi_endpoint_url=not-a-url"

rm -f "$TMP4"

echo -e "\n${GREEN}✓ tebi.sh done.${NC}\n"