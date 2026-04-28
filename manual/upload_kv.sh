#!/usr/bin/env bash

set -euo pipefail

# API base URL for manual upload testing.
BASE_URL="${BASE_URL:-http://localhost:8787}"
# Bearer token of the file owner.
TOKEN="${TOKEN:-dev-token-user-1-change-me}"
# Optional access level for the uploaded file.
ACCESS_LEVEL="${ACCESS_LEVEL:-private}"
# Optional filename stored in metadata.
FILE_NAME="${FILE_NAME:-kv_test.txt}"
# Plain-text content uploaded directly to KV.
CONTENT="${CONTENT:-KV upload test at $(date)}"

echo "Uploading to KV..."
echo "BASE_URL=${BASE_URL}"
echo "ACCESS_LEVEL=${ACCESS_LEVEL}"
echo "FILE_NAME=${FILE_NAME}"

curl -s \
  -X POST "${BASE_URL}/files?access_level=${ACCESS_LEVEL}" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: text/plain" \
  -H "X-Filename: ${FILE_NAME}" \
  -H "X-Storage-Type: kv" \
  --data-binary "${CONTENT}"

echo
