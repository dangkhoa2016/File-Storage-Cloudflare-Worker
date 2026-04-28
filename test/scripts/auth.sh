#!/usr/bin/env bash
# auth.sh — Test Bearer token authentication (401, 403, wrong token, correct token).
# Usage: bash manual/auth.sh
set -euo pipefail
source "$(dirname "$0")/common.sh"

echo -e "${CYAN}▶ Auth Tests${NC}"

# ─────────────────────────────────────────────────────────────────────────────
# 1. No Authorization header (expect 401)
# ─────────────────────────────────────────────────────────────────────────────
header "1. No token — GET /files (expect 401)"

curl -s -w "\nHTTP %{http_code}\n" "${BASE_URL}/files"

# ─────────────────────────────────────────────────────────────────────────────
# 2. Wrong token (expect 401)
# ─────────────────────────────────────────────────────────────────────────────
header "2. Wrong token — GET /files (expect 401)"

curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer wrong-token-12345" \
  "${BASE_URL}/files"

# ─────────────────────────────────────────────────────────────────────────────
# 3. Malformed Authorization header: missing "Bearer " prefix (expect 401)
# ─────────────────────────────────────────────────────────────────────────────
header "3. Malformed Authorization — Basic scheme (expect 401)"

curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Basic ${TOKEN}" \
  "${BASE_URL}/files"

# ─────────────────────────────────────────────────────────────────────────────
# 4. Valid token — must return 200
# ─────────────────────────────────────────────────────────────────────────────
header "4. Valid token — GET /files (expect 200)"

curl -s -w "\nHTTP %{http_code}\n" \
  -H "Authorization: Bearer ${TOKEN}" \
  "${BASE_URL}/files"

# ─────────────────────────────────────────────────────────────────────────────
# 5. Upload without token (expect 401)
# ─────────────────────────────────────────────────────────────────────────────
header "5. Upload without token — POST /files (expect 401)"

TMP=$(mktemp /tmp/auth_test_XXXXXX.txt)
echo "auth test" > "$TMP"

curl -s -w "\nHTTP %{http_code}\n" \
  -X POST "${BASE_URL}/files" \
  -F "file=@${TMP};type=text/plain"

rm -f "$TMP"

# ─────────────────────────────────────────────────────────────────────────────
# 6. Delete without token (expect 401)
# ─────────────────────────────────────────────────────────────────────────────
header "6. Delete without token — DELETE /files/fake-id (expect 401)"

curl -s -w "\nHTTP %{http_code}\n" \
  -X DELETE \
  "${BASE_URL}/files/00000000-0000-0000-0000-000000000000"

# ─────────────────────────────────────────────────────────────────────────────
# 7. /health does not require auth (expect 200)
# ─────────────────────────────────────────────────────────────────────────────
header "7. /health does not require auth (expect 200)"

curl -s -w "\nHTTP %{http_code}\n" "${BASE_URL}/health"

# ─────────────────────────────────────────────────────────────────────────────
# 8. Access public content by filename — no auth needed (optional_auth)
#    Upload a public file, then fetch inline content without token via /files/:name → expect 200
# ─────────────────────────────────────────────────────────────────────────────
header "8. Access public content by filename without token (expect 200)"

TMP2=$(mktemp /tmp/auth_public_XXXXXX.txt)
echo "public file test" > "$TMP2"
PUB_NAME="auth-public-${RANDOM}.txt"

RESP=$(curl -s \
  -X POST "${BASE_URL}/files?access_level=public&storage_type=r2" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${TMP2};filename=${PUB_NAME};type=text/plain")
echo "Upload response: $RESP"
PUB_ID=$(extract_id "$RESP")
rm -f "$TMP2"

if [ -n "${PUB_ID:-}" ]; then
  note "Fetching public inline content ${PUB_NAME} without token..."
  curl -s -w "\nHTTP %{http_code}\n" \
    "${BASE_URL}/files/${PUB_NAME}"

  # Cleanup
  curl -s -o /dev/null -X DELETE \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${PUB_ID}"
  ok "Cleaned up ${PUB_ID}"
fi

echo -e "\n${GREEN}✓ auth.sh done.${NC}\n"
