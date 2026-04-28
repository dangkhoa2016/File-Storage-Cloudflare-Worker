#!/usr/bin/env bash
# kv.sh — Test upload / download / delete with Cloudflare KV storage.
# KV is binding-only — no credentials needed, only FILE_KV namespace in wrangler.dev.jsonc.
# Suitable for small files (< 25 MB). Range requests supported via in-memory buffer slice.
# Usage: bash manual/kv.sh
# Override: BASE_URL=... TOKEN=... bash manual/kv.sh
set -euo pipefail
source "$(dirname "$0")/common.sh"

echo -e "${CYAN}▶ KV Adapter Tests${NC}"

# ─────────────────────────────────────────────────────────────────────────────
# 1. Upload — octet-stream (text content)
# ─────────────────────────────────────────────────────────────────────────────
header "1. Upload (KV) — octet-stream text [private]"

CONTENT="KV upload test at $(date)"

RESP=$(curl -s \
  -X POST "${BASE_URL}/files" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: text/plain" \
  -H "X-Filename: kv_test.txt" \
  -H "X-Storage-Type: kv" \
  --data-binary "$CONTENT")
echo "$RESP"

FILE_ID=$(extract_id "$RESP")
ok "FILE_ID: ${FILE_ID}"

# ─────────────────────────────────────────────────────────────────────────────
# 2. Upload — multipart/form-data (public)
# ─────────────────────────────────────────────────────────────────────────────
header "2. Upload (KV) — multipart/form-data [public]"

TMP=$(mktemp /tmp/kv_multipart_XXXXXX.txt)
echo "KV multipart upload at $(date)" > "$TMP"

RESP2=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=public" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP};type=text/plain" \
  -F "storage_type=kv")
echo "$RESP2"

FILE_ID2=$(extract_id "$RESP2")
ok "FILE_ID2: ${FILE_ID2}"
rm -f "$TMP"

# ─────────────────────────────────────────────────────────────────────────────
# 3. Content — verify content matches the uploaded raw string
# ─────────────────────────────────────────────────────────────────────────────
header "3. Content (KV) — verify content round-trip"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  ACTUAL=$(curl -s \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}/content")

  if [ "$ACTUAL" = "$CONTENT" ]; then
    ok "Content matches ✓"
  else
    echo -e "${RED}✗ Content mismatch!${NC}"
    echo "  expected: $CONTENT"
    echo "  actual:   $ACTUAL"
  fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# 4. Content — Range header (expect 206, KV slice in-memory)
# ─────────────────────────────────────────────────────────────────────────────
header "4. Content (KV) — Range: bytes=0-9 (expect 206)"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Range: bytes=0-9" \
    "${BASE_URL}/files/${FILE_ID}/content"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 5. Download — /download returns attachment
# ─────────────────────────────────────────────────────────────────────────────
header "5. Download (KV) — /download returns Content-Disposition: attachment"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -I \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}/download" \
    | grep -i "content-disposition: attachment;"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 6. Public file — access inline content without auth
# ─────────────────────────────────────────────────────────────────────────────
header "6. Content (KV) — public file, no Authorization needed (expect 200)"

if [ -z "${FILE_ID2:-}" ]; then
  note "Skipping: step 2 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    "${BASE_URL}/files/${FILE_ID2}/content"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 7. Metadata — storage_type must be "kv", no content field exposed
# ─────────────────────────────────────────────────────────────────────────────
header "7. Get metadata (KV) — verify storage_type and no content field leaked"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  META=$(curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}")
  echo "$META"

  if echo "$META" | grep -q '"storage_type":"kv"'; then
    ok "storage_type=kv ✓"
  else
    echo -e "${RED}✗ storage_type is not kv${NC}"
  fi

  if echo "$META" | grep -q '"content"'; then
    echo -e "${RED}✗ Metadata exposes content field — please investigate!${NC}"
  else
    ok "Metadata does not contain content field ✓"
  fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# 8. Delete — remove KV object + soft-delete D1
# ─────────────────────────────────────────────────────────────────────────────
header "8. Delete (KV) — DELETE /files/:id"

if [ -z "${FILE_ID:-}" ]; then
  note "Skipping: step 1 did not succeed"
else
  curl -s -w "\nHTTP %{http_code}\n" \
    -X DELETE \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}"

  note "After delete — content endpoint must return 404:"
  curl -s -w "\nHTTP %{http_code}\n" \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}/content"
fi

# ─────────────────────────────────────────────────────────────────────────────
# Cleanup — remove remaining files
# ─────────────────────────────────────────────────────────────────────────────
header "Cleanup — remove remaining files"

for ID in "${FILE_ID:-}" "${FILE_ID2:-}"; do
  [ -z "$ID" ] && continue
  curl -s -o /dev/null \
    -X DELETE \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${ID}" && ok "Deleted ${ID}" || true
done

echo -e "\n${GREEN}✓ kv.sh done.${NC}\n"
