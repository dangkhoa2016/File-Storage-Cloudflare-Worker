#!/usr/bin/env bash
# r2.sh — Test upload / download / delete with Cloudflare R2 storage.
# Usage: bash manual/r2.sh
# Override: BASE_URL=... TOKEN=... bash manual/r2.sh
set -euo pipefail
source "$(dirname "$0")/common.sh"

echo -e "${CYAN}▶ R2 Adapter Tests${NC}"

# ─────────────────────────────────────────────────────────────────────────────
# 1. Upload — multipart/form-data (private)
# ─────────────────────────────────────────────────────────────────────────────
header "1. Upload (R2) — multipart/form-data [private]"

TMP=$(mktemp /tmp/r2_multipart_XXXXXX.txt)
echo "R2 multipart upload test at $(date)" > "$TMP"

RESP=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=private" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP};type=text/plain" \
  -F "storage_type=r2")
echo "$RESP"

FILE_ID=$(extract_id "$RESP")
ok "FILE_ID: ${FILE_ID}"
rm -f "$TMP"

# ─────────────────────────────────────────────────────────────────────────────
# 2. Upload — octet-stream (public)
# ─────────────────────────────────────────────────────────────────────────────
header "2. Upload (R2) — octet-stream [public]"

TMP2=$(mktemp /tmp/r2_octet_XXXXXX.bin)
echo "octet-stream content $(date)" > "$TMP2"
SIZE=$(wc -c < "$TMP2" | tr -d ' ')

curl -s -w "\nHTTP %{http_code}\n" \
  -X POST "${BASE_URL}/files?access_level=public&storage_type=r2" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/octet-stream" \
  -H "x-filename: octet-test.bin" \
  -H "Content-Length: ${SIZE}" \
  --data-binary "@${TMP2}"
rm -f "$TMP2"

# ─────────────────────────────────────────────────────────────────────────────
# 3. Upload — with SHA-256 checksum
# ─────────────────────────────────────────────────────────────────────────────
header "3. Upload (R2) — multipart with checksum"

TMP3=$(mktemp /tmp/r2_checksum_XXXXXX.txt)
echo "checksum test" > "$TMP3"
CHECKSUM=$(sha256sum "$TMP3" | cut -d' ' -f1)
note "SHA-256: ${CHECKSUM}"

curl -s -w "\nHTTP %{http_code}\n" \
  -X POST "${BASE_URL}/files?access_level=private" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP3};type=text/plain" \
  -F "storage_type=r2" \
  -F "checksum=${CHECKSUM}"
rm -f "$TMP3"

# ─────────────────────────────────────────────────────────────────────────────
# 4. Content — full inline stream
# ─────────────────────────────────────────────────────────────────────────────
header "4. Content (R2) — full inline stream"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  OUT=$(mktemp /tmp/r2_download_XXXXXX)
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -o "$OUT" \
    "${BASE_URL}/files/${FILE_ID}/content"
  echo "Downloaded content:"
  cat "$OUT"
  rm -f "$OUT"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 5. Content — Range header (expect 206)
# ─────────────────────────────────────────────────────────────────────────────
header "5. Content (R2) — Range: bytes=0-9 (expect 206)"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Range: bytes=0-9" \
    "${BASE_URL}/files/${FILE_ID}/content"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 6. Download — /download returns attachment
# ─────────────────────────────────────────────────────────────────────────────
header "6. Download (R2) — /download returns Content-Disposition: attachment"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -I \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}/download" \
    | grep -i "content-disposition: attachment;"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 7. Delete — soft-delete D1 + physical removal from R2
# ─────────────────────────────────────────────────────────────────────────────
header "7. Delete (R2) — DELETE /files/:id"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    -X DELETE \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 8. Confirm deleted (expect 404)
# ─────────────────────────────────────────────────────────────────────────────
header "8. Confirm deleted (expect 404)"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}"
fi

echo -e "\n${GREEN}✓ r2.sh done.${NC}\n"
