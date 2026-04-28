#!/usr/bin/env bash
# d1.sh — Test D1 inline content storage (storage_type=d1) + metadata operations.
# Files are stored as raw text directly in D1 — no R2/S3/B2 required.
# Usage: bash manual/d1.sh
# Override: BASE_URL=... TOKEN=... bash manual/d1.sh
set -euo pipefail
source "$(dirname "$0")/common.sh"

echo -e "${CYAN}▶ D1 Inline Content Tests${NC}"

# ─────────────────────────────────────────────────────────────────────────────
# Setup: upload 3 files with storage_type=d1
# ─────────────────────────────────────────────────────────────────────────────
header "Setup — Upload 3 files with storage_type=d1"

UPLOADED_IDS=()
SEED_CONTENTS=()
for i in 1 2 3; do
  CONTENT="D1 seed file #${i} content — $(date)"
  SEED_CONTENTS+=("$CONTENT")

  RESP=$(curl -s \
    -X POST "${BASE_URL}/files" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Content-Type: text/plain" \
    -H "X-Filename: d1_seed_${i}.txt" \
    -H "X-Storage-Type: d1" \
    --data-binary "$CONTENT")
  ID=$(extract_id "$RESP")
  UPLOADED_IDS+=("$ID")
  ok "Seeded file #${i}: ${ID}"
done

# ─────────────────────────────────────────────────────────────────────────────
# 1. Content — verify content matches the uploaded raw string
# ─────────────────────────────────────────────────────────────────────────────
header "1. Content — verify content matches (storage_type=d1)"

for i in "${!UPLOADED_IDS[@]}"; do
  ID="${UPLOADED_IDS[$i]}"
  EXPECTED="${SEED_CONTENTS[$i]}"
  ACTUAL=$(curl -s \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${ID}/content")

  if [ "$ACTUAL" = "$EXPECTED" ]; then
    ok "File #$((i+1)) content matches ✓"
  else
    echo -e "${RED}✗ File #$((i+1)) content mismatch!${NC}"
    echo "  expected: $EXPECTED"
    echo "  actual:   $ACTUAL"
  fi
done

# ─────────────────────────────────────────────────────────────────────────────
# 2. List all files — metadata from D1 (no content)
# ─────────────────────────────────────────────────────────────────────────────
header "2. List files — GET /files (D1 query, default limit=50)"

RESP=$(curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files")
echo "$RESP"

# Check for storage_type=d1 in results
if echo "$RESP" | grep -q '"storage_type":"d1"'; then
  ok "storage_type=d1 appears in list ✓"
else
  echo -e "${RED}✗ storage_type=d1 not found in list${NC}"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 3. List with small limit (pagination, page 1)
# ─────────────────────────────────────────────────────────────────────────────
header "3. List files — pagination (limit=2, offset=0)"

curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files?limit=2&offset=0"

# ─────────────────────────────────────────────────────────────────────────────
# 4. List with offset (page 2)
# ─────────────────────────────────────────────────────────────────────────────
header "4. List files — pagination (limit=2, offset=2)"

curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files?limit=2&offset=2"

# ─────────────────────────────────────────────────────────────────────────────
# 5. Get metadata — verify no content field in response
# ─────────────────────────────────────────────────────────────────────────────
header "5. Get metadata — GET /files/:id (content must NOT be exposed)"

TARGET_ID="${UPLOADED_IDS[0]}"
META=$(curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files/${TARGET_ID}")
echo "$META"

if echo "$META" | grep -q '"content"'; then
  echo -e "${RED}✗ Metadata response exposes 'content' field — please investigate!${NC}"
else
  ok "Metadata does not contain content field ✓"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 6. Get metadata — non-existent ID (expect 404)
# ─────────────────────────────────────────────────────────────────────────────
header "6. Get metadata — non-existent ID (expect 404)"

curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files/00000000-0000-0000-0000-000000000000"

# ─────────────────────────────────────────────────────────────────────────────
# 7. Soft-delete → content endpoint must return 404, D1 content must be removed
# ─────────────────────────────────────────────────────────────────────────────
header "7. Soft-delete + verify D1 content is removed"

DEL_ID="${UPLOADED_IDS[1]}"
note "Deleting file ${DEL_ID}..."

curl -s -w "\nHTTP %{http_code}\n" \
  -X DELETE \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files/${DEL_ID}"

note "After delete — GET metadata must return 404:"
curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files/${DEL_ID}"

note "After delete — content endpoint must return 404:"
curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files/${DEL_ID}/content"

note "List files — deleted file must not appear:"
curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files"

# ─────────────────────────────────────────────────────────────────────────────
# Cleanup — delete remaining files
# ─────────────────────────────────────────────────────────────────────────────
header "Cleanup — delete remaining files"

for ID in "${UPLOADED_IDS[@]}"; do
  curl -s -o /dev/null \
    -X DELETE \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${ID}" && ok "Deleted ${ID}" || true
done

echo -e "\n${GREEN}✓ d1.sh done.${NC}\n"
